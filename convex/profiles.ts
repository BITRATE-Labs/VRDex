import { PublicProfileReadInputSchema } from "../packages/api-contracts/src/schemas";
import { profileAtRoute, communityStatistics, publicEvents, publicPageImages } from "./profiles.public";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type MutationCtx } from "./_generated/server";
import { getWorldBySlug as getGlobalWorldBySlug } from "./_globalSlugs";
import { toPublicProfileAppearance } from "./_profileAppearance";
import { getProfileAssetDisplayPreference, getPublicProfileMediaKit } from "./_profileAssets";
import { getPublicVerifiedConnections } from "./_profileConnectionVerification";
import { projectProfileLinkDestinations } from "./_profileLinkDestinationCache";
import { canReadProfile } from "./_profilePermissions";
import { toPublicProfile } from "./_profilePublic";
import { toPublicProfileShareCard } from "./_profileShareCard";
import { getProfileBySlug, validateProfileSlug } from "./_profileSlugs";
import {
  appendCommunityProfileLinks,
  assertProfileEditNotSuppressed,
  assertSubmittedFieldsEditable,
} from "./_profileUpdates";
import { getPublicProfileWorldCredits } from "./_profileWorldCredits";
import { searchPublicDocuments } from "./_publicSearch";
import {
  PROFILE_LOOKUP_RESULT_LIMIT,
  apiOwnerAuthSubject,
  assertProfileRevision,
  boundedLimit,
  profileType,
  resolveProfileEditSubject,
} from "./profiles.inputs";
import { ConvexError, v } from "convex/values";

export {
  listProfilesForApiOwner,
  getProfileForApiOwnerBySlug,
  updateProfileForApiOwner,
  updateProfileForMcpActor,
} from "./profiles.owner";
export { editableProfile, previewProfileFromBrowser, updateProfileFromBrowser } from "./profiles.browser";
export {
  createCommunityProfileRecord,
  submitCommunityProfile,
  submitCommunityProfileForMcpActor,
  submitCommunityProfileForApiUser,
} from "./profiles.submissions";

export const getPublicBySlug = query({
  args: {
    slug: v.string(),
    statisticsStartAt: v.optional(v.number()),
    statisticsEndAt: v.optional(v.number()),
    profileType: v.optional(profileType),
    now: v.optional(v.number()),
    includeTelemetry: v.optional(v.boolean()),
    includeShareCard: v.optional(v.boolean()),
    includeClubPage: v.optional(v.boolean()),
    includeRecentSets: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const profile = await profileAtRoute(ctx.db, args);
    if (!profile || !canReadProfile("public", profile)) return null;

    const parsed = PublicProfileReadInputSchema.safeParse({ ...args, profileType: profile.profileType });
    if (!parsed.success)
      throw new ConvexError({
        code: "STATISTICS_RANGE_INVALID",
        message: "Invalid statistics range. Ranges require a community profile.",
      });
    const range =
      args.statisticsStartAt !== undefined && args.statisticsEndAt !== undefined
        ? { startAt: args.statisticsStartAt, endAt: args.statisticsEndAt }
        : undefined;
    const now = args.now ?? Date.now();
    const eventContext = await publicEvents(ctx.db, profile, now, args);

    const baseProfile = toPublicProfile(profile);
    const publicProfile = {
      ...baseProfile,
      outboundLinks: await projectProfileLinkDestinations(ctx.db, baseProfile.outboundLinks, profile._id),
    };
    const preference = await getProfileAssetDisplayPreference(ctx.db, profile._id);
    const mediaKit = await getPublicProfileMediaKit(ctx.db, profile, { preference });
    const shareCardMediaKit = args.includeShareCard
      ? await getPublicProfileMediaKit(ctx.db, profile, {
          preference,
          surface: "discovery",
        })
      : mediaKit;
    const appearance = toPublicProfileAppearance(preference);
    const { telemetry, groupMembership } = await communityStatistics(
      ctx.db,
      profile,
      now,
      range,
      args.includeTelemetry,
      args.includeClubPage,
    );

    return {
      ...publicProfile,
      verifiedConnections: await getPublicVerifiedConnections(ctx.db, profile, "profile_page"),
      appearance,
      mediaKit,
      ...(await publicPageImages(ctx.db, profile, publicProfile, mediaKit, args.includeClubPage)),
      ...(args.includeShareCard ? { shareCard: toPublicProfileShareCard(profile, shareCardMediaKit) } : {}),
      worldCredits: await getPublicProfileWorldCredits(ctx.db, {
        profileType: profile.profileType,
        slug: profile.slug,
      }),
      ...eventContext,
      ...(telemetry ? { telemetry } : {}),
      ...(groupMembership ? { groupMembership } : {}),
    };
  },
});

export const getPublicShareCardBySlug = query({
  args: {
    slug: v.string(),
  },
  handler: async (ctx, args) => {
    const validation = validateProfileSlug(args.slug);

    if (!validation.ok) {
      return null;
    }

    const [profile, world] = await Promise.all([
      getProfileBySlug(ctx.db, validation.slug),
      getGlobalWorldBySlug(ctx.db, validation.slug),
    ]);

    if (profile !== null && canReadProfile("public", profile)) {
      return {
        entityType: "profile" as const,
        profile: toPublicProfileShareCard(
          profile,
          await getPublicProfileMediaKit(ctx.db, profile, { surface: "discovery" }),
        ),
      };
    }

    if (world?.publicationState === "published") {
      return { entityType: "world" as const, profile: null };
    }

    return null;
  },
});

export const lookupPeople = query({
  args: {
    query: v.string(),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = boundedLimit(args.limit, PROFILE_LOOKUP_RESULT_LIMIT, 25);
    const rankedPeople = await searchPublicDocuments(
      ctx,
      {
        entityType: "profile",
        limit,
        profileType: "person",
        query: args.query,
      },
      {
        defaultLimit: PROFILE_LOOKUP_RESULT_LIMIT,
        maxLimit: 25,
      },
    );
    return rankedPeople.flatMap((result) => result.person ?? []);
  },
});

/** Contributor collections add destinations without replacing stored provenance. */
export async function applyContributionLinks(
  ctx: MutationCtx,
  profile: Doc<"profiles">,
  actor: Id<"users">,
  expectedUpdatedAt: number,
  additions: unknown,
) {
  if (!canReadProfile("public", profile) || profile.claimState !== "unclaimed")
    throw new Error("BATCH_TARGET_UNAVAILABLE");
  const authorization = await resolveProfileEditSubject(ctx.db, profile, actor, true);
  assertProfileRevision(profile, expectedUpdatedAt);
  const input = { outboundLinks: additions };
  assertSubmittedFieldsEditable(profile, input, authorization.editSubject);
  await assertProfileEditNotSuppressed(ctx.db, profile, {});
  const applied = await appendCommunityProfileLinks(ctx, profile, additions, Date.now(), actor);
  if (applied.changedFields.length)
    await ctx.db.insert("profileAuditEvents", {
      profileId: profile._id,
      action: "api_profile_updated",
      actor: apiOwnerAuthSubject(actor),
      sourceType: "community",
      note: "Contributor collection links updated.",
      createdAt: Date.now(),
    });
  return applied.profile;
}
