import { apiWriteAuditActorKindValidator, recordApiWriteAuditEvent } from "./_apiWriteAuditEvents";
import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import type { AuthSubject } from "./_communityAuthority";
import type { Id } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { primaryGroupSelection } from "./_groupObservationPolicy";
import {
  findMcpWriteReceipt,
  mcpWriteAttributionArgs,
  recordMcpWriteReceipt,
  requireSha256Hex,
  type McpProfileWriteResult,
} from "./_mcpWriteReceipts";
import { normalizeOAuthClientId } from "./_oauth";
import { consumeProfileAssetUploads } from "./_profileAssets";
import { parseProfileLinkDestination } from "./_profileLinkDestination";
import { queueProfileLinkDestinations } from "./_profileLinkDestinationCache";
import { newProfileIdentity, newPersonDetails, newCommunityDetails } from "./profiles.creation";
import { prepareProfileWrite, recordProfileWrite, replayProfileWrite } from "./profiles.receipts";
import { createProfileSlugBase, findAvailableProfileSlug } from "./_profileSlugs";
import { sanitizeCommunitySubmissionProfileInput, submittedProfileFields } from "./_profileSubmissions";
import { createProfileSearchDocument, upsertSearchDocument, vocabularyForProfile } from "./_searchDocuments";
import { ensureShortLinkForTarget } from "./_shortLinks";
import { assertIdentityNotSuppressed } from "./_suppressions";
import { recordVocabularyTerms } from "./_vocabulary";
import {
  apiOwnerAuthSubject,
  asMcpProfileWriteError,
  profileLinkArgs,
  profileAssetUploadInput,
  profileType,
} from "./profiles.inputs";
import { ConvexError, type Infer, v } from "convex/values";

const communityProfileSubmissionArgs = {
  profileType,
  ...newProfileIdentity,
  person: newPersonDetails,
  community: newCommunityDetails,
  ...profileLinkArgs,
};

// Inferred from the validators rather than restated, so a field added to the
// submission surface cannot compile here while silently missing from one caller.
type CommunityProfileSubmissionInput = Infer<ReturnType<typeof communityProfileSubmissionObject>> & {
  assets?: Infer<typeof profileAssetUploadInput>[];
};

function communityProfileSubmissionObject() {
  return v.object(communityProfileSubmissionArgs);
}

/**
 * Create a community-submitted profile, having already established who is
 * submitting it.
 *
 * Split from the browser mutation so the hosted-MCP path creates profiles the
 * same way rather than a similar way: the suppression check, the immediate
 * publication, the `community_submitted` link provenance and the audit row are
 * the parts that must not differ by transport.
 */
export async function createCommunityProfileRecord(
  ctx: MutationCtx,
  args: CommunityProfileSubmissionInput,
  submitter: AuthSubject,
  contributorUserId?: Id<"users">,
) {
  // Community-submitted: the signed-in submitter is adding a profile for
  // someone else, so these links are not owner-authored.
  const input = sanitizeCommunitySubmissionProfileInput(args, {
    linkSource: "community_submitted",
  });
  const now = Date.now();

  const slug = await findAvailableProfileSlug(ctx.db, input.displayName);

  // Community submissions publish immediately, so they are the other way an
  // accepted suppression request can be bypassed: someone can submit an identity
  // that asked not to be listed. Both the base slug the name would naturally take
  // and the slug actually allocated are checked, because a request may have been
  // filed with only a slug and no display name, and because the base slug being
  // taken pushes the allocation to a suffixed variant.
  await assertIdentityNotSuppressed(ctx.db, {
    slugs: [createProfileSlugBase(input.displayName), slug],
    // Aliases too: a submission can carry an unrelated display name and put the
    // suppressed one in aliases, which toPublicProfile exposes and search indexes.
    displayNames: [input.displayName, ...input.aliases],
    profileType: input.profileType,
  });
  const sourceAttribution = {
    submittedAt: now,
    submitter,
  };

  if (input.primaryGroupUrl && !contributorUserId) throw new Error("Authenticated contributor is required.");
  const sharedFields = {
    ...(input.primaryGroupUrl && contributorUserId
      ? {
          primaryGroupReference: {
            url: input.primaryGroupUrl,
            key: parseProfileLinkDestination(input.primaryGroupUrl)!.key,
            contributorUserId,
          },
        }
      : {}),
    ...submittedProfileFields(input, slug, now),
    creationSource: "community" as const,
    // New community-submitted profiles start with coarse location unlisted
    // and exact timezone private. The values are usually absent at creation,
    // but writing the defaults now prevents a later community correction from
    // silently turning them into discovery data.
    fieldVisibility: {
      region: "unlisted" as const,
      timezone: "private" as const,
    },
    publishedAt: now,
    updatedAt: now,
    sourceAttribution,
  };

  async function insertProfile() {
    if (input.profileType === "person") {
      return ctx.db.insert("profiles", {
        ...sharedFields,
        profileType: "person",
        person: {
          roleTags: input.person.roleTags,
        },
      });
    }
    const selection = primaryGroupSelection({
      ...sharedFields,
      profileType: "community",
      primaryGroupSelectionDisabled: args.primaryGroupUrl === null,
    });
    return ctx.db.insert("profiles", {
      ...sharedFields,
      profileType: "community",
      primaryGroupReference: selection ? { ...selection, contributorUserId } : undefined,
      inferredGroupContributorUserId: contributorUserId,
      primaryGroupSelectionDisabled: args.primaryGroupUrl === null,
      community: input.community,
    });
  }
  const profileId = await insertProfile();
  const shortLink = await ensureShortLinkForTarget(ctx.db, { targetType: "profile", targetId: profileId }, now);

  const profile = await ctx.db.get(profileId);
  if (profile !== null) {
    await queueProfileLinkDestinations(ctx, profile, now);
    await consumeProfileAssetUploads(ctx.db, {
      profileId,
      requestedBy: sourceAttribution.submitter,
      uploads: args.assets ?? [],
      source: "community_submitted",
      now,
    });
    await Promise.all([
      upsertSearchDocument(ctx.db, createProfileSearchDocument(profile)),
      recordVocabularyTerms(ctx.db, vocabularyForProfile(profile), now),
      ctx.db.insert("profileAuditEvents", {
        profileId,
        action: "community_profile_submitted",
        actor: sourceAttribution.submitter,
        sourceType: "community",
        note: `Community-submitted ${input.profileType} profile created.`,
        createdAt: now,
      }),
    ]);
  }

  return {
    profileId,
    profileType: input.profileType,
    slug,
    profilePath: `/${slug}`,
    shortLinkCode: shortLink.code,
    shortLinkPath: shortLink.shortLinkPath,
  };
}

function submittedProfileResult(
  created: Awaited<ReturnType<typeof createCommunityProfileRecord>>,
): McpProfileWriteResult {
  return {
    profileId: created.profileId,
    slug: created.slug,
    profileType: created.profileType,
    profilePath: created.profilePath,
    // Community submissions publish immediately, so this is always true here.
    // Stated rather than hardcoded so a future draft-submission path cannot
    // quietly claim public visibility it does not have.
    publiclyViewable: true,
  };
}

export const submitCommunityProfile = mutation({
  args: {
    ...communityProfileSubmissionArgs,
    assets: v.optional(v.array(profileAssetUploadInput)),
  },
  handler: async (ctx, args) => {
    const { subject, user } = await requireActiveBrowserSessionSubject(ctx);

    return await createCommunityProfileRecord(ctx, args, subject, user._id);
  },
});

/**
 * Create a community-sourced profile from a hosted MCP session.
 *
 * No `assets` argument, matching the browser submission form: an upload intent
 * needs ownership of a claimed profile, so there is no sequence by which an
 * agent could satisfy one here.
 */
export const submitCommunityProfileForMcpActor = internalMutation({
  args: {
    ...mcpWriteAttributionArgs,
    ...communityProfileSubmissionArgs,
  },
  handler: async (ctx, args) => {
    // Load-bearing here in a way it is not for edits: without it a retried
    // submission creates a second profile for the same person under a suffixed
    // slug, and nothing later merges them.
    const { key, previous } = await prepareProfileWrite(ctx.db, args, "vrdex_profile_submit");
    if (previous !== null) return previous;

    let created: Awaited<ReturnType<typeof createCommunityProfileRecord>>;

    try {
      created = await createCommunityProfileRecord(ctx, args, apiOwnerAuthSubject(args.ownerUserId), args.ownerUserId);
    } catch (error) {
      throw asMcpProfileWriteError(error);
    }

    const now = Date.now();
    const result = submittedProfileResult(created);

    await recordProfileWrite(ctx.db, args, key, created.profileId, result, now);

    return { ...result, shortLinkCode: created.shortLinkCode, shortLinkPath: created.shortLinkPath };
  },
});

/**
 * Create a community-sourced profile from an API credential.
 *
 * No idempotency key, unlike the MCP tool: a hand-written HTTP call is not a
 * tool loop retrying on a timeout, and inventing a key the caller never sent
 * would silently coalesce two deliberate submissions.
 */
export const submitCommunityProfileForApiUser = internalMutation({
  args: {
    actorKind: apiWriteAuditActorKindValidator,
    ownerUserId: v.id("users"),
    /**
     * Optional, and the reason it exists is retries rather than tidiness.
     *
     * A create has no natural replay guard: `findAvailableProfileSlug` suffixes
     * on collision, so a resubmission after a lost response publishes a second
     * profile for the same person under a second slug, and nothing merges them.
     * A caller that cannot lose its response can omit the key; the local stdio
     * MCP tool always sends one, because a tool loop retrying on timeout is
     * exactly the case this guards.
     */
    idempotencyKeyHash: v.optional(v.string()),
    requestFingerprint: v.optional(v.string()),
    /**
     * The OAuth client the credential belongs to, when it is one.
     *
     * Receipts key on it because two applications one user has authorized are
     * two different callers: sharing a namespace let the second app replaying
     * the same key receive the first app's profile, or take a 409 for a key it
     * had never used. Personal tokens share one namespace deliberately, since
     * a user's own tokens replaying a key is not worth splitting and merging
     * them errs toward fewer duplicate profiles.
     */
    oauthClientId: v.optional(v.string()),
    ...communityProfileSubmissionArgs,
  },
  handler: async (ctx, args) => {
    const toolName = "vrdex_profile_submit" as const;
    const receiptClientRef =
      args.oauthClientId === undefined
        ? `api:${args.actorKind}`
        : `api:oauth:${normalizeOAuthClientId(args.oauthClientId)}`;
    const idempotencyKeyHash =
      args.idempotencyKeyHash === undefined
        ? undefined
        : requireSha256Hex(args.idempotencyKeyHash, "Idempotency key hash");
    const requestFingerprint =
      args.requestFingerprint === undefined
        ? undefined
        : requireSha256Hex(args.requestFingerprint, "Request fingerprint");

    if (idempotencyKeyHash !== undefined && requestFingerprint !== undefined) {
      let existing;

      try {
        existing = await findMcpWriteReceipt(ctx.db, {
          ownerUserId: args.ownerUserId,
          oauthClientId: receiptClientRef,
          toolName,
          idempotencyKeyHash,
          requestFingerprint,
        });
      } catch {
        // The stored receipt holds a different request. Reusing one key for two
        // different profiles is a caller bug, and answering it with the first
        // profile would be worse than refusing.
        throw new ConvexError({
          code: "IDEMPOTENCY_KEY_REUSED",
          message: "This key was already used for a different profile submission.",
        });
      }

      if (existing !== null) {
        return replayProfileWrite(ctx.db, args.ownerUserId, existing.result as McpProfileWriteResult);
      }
    }

    const created = await createCommunityProfileRecord(
      ctx,
      args,
      apiOwnerAuthSubject(args.ownerUserId),
      args.ownerUserId,
    );
    const now = Date.now();
    const result = submittedProfileResult(created);

    await recordApiWriteAuditEvent(ctx.db, {
      action: "profile_created",
      actorKind: args.actorKind,
      ownerUserId: args.ownerUserId,
      resourceType: "profile",
      routeClass: "public_write",
      targetProfileId: created.profileId,
      ...(idempotencyKeyHash === undefined ? {} : { idempotencyKeyHash }),
      now,
    });

    if (idempotencyKeyHash !== undefined && requestFingerprint !== undefined) {
      await recordMcpWriteReceipt(ctx.db, {
        ownerUserId: args.ownerUserId,
        oauthClientId: receiptClientRef,
        toolName,
        idempotencyKeyHash,
        requestFingerprint,
        result,
        now,
      });
    }

    return result;
  },
});
