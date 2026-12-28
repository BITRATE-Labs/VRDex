import { credentialListLimit, personalCredentialListArgs } from "./_apiTokens";
import type { Doc } from "./_generated/dataModel";
import { internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { requireUser } from "./_identity";
import { normalizeOAuthRevokeReason } from "./_oauth";
import { userOwnsProfile } from "./_profileOwnership";
import { getProfileBySlug, validateProfileSlug } from "./_profileSlugs";
import { getCurrentUser } from "./accounts";
import { recordOAuthClientEvent } from "./oauthApps.secrets";
import { v } from "convex/values";

export function normalizeOAuthClientSecretLabel(value: string | undefined) {
  const label = value?.trim().replace(/\s+/g, " ");

  if (!label) {
    return undefined;
  }

  if (label.length > 80) {
    throw new Error("OAuth client secret label must be 80 characters or fewer.");
  }

  return label;
}

export function toApplicationSummary(
  application: Doc<"oauthApplications">,
  activeSecrets: Doc<"oauthApplicationSecrets">[],
) {
  return {
    id: application._id,
    clientId: application.clientId,
    ownerKind: application.ownerKind,
    ownerUserId: application.ownerUserId,
    ownerCommunityProfileId: application.ownerCommunityProfileId,
    clientType: application.clientType,
    displayName: application.displayName,
    description: application.description,
    logoUrl: application.logoUrl,
    docsUrl: application.docsUrl,
    privacyUrl: application.privacyUrl,
    termsUrl: application.termsUrl,
    redirectUris: application.redirectUris,
    allowedGrants: application.allowedGrants,
    allowedScopes: application.allowedScopes,
    status: application.status,
    trustTier: application.trustTier,
    createdAt: application.createdAt,
    updatedAt: application.updatedAt,
    lastUsedAt: application.lastUsedAt,
    reviewedAt: application.reviewedAt,
    revokedAt: application.revokedAt,
    revokeReason: application.revokeReason,
    activeSecretPrefixes: activeSecrets.map((secret) => secret.secretPrefix),
  };
}

export async function activeSecretsForApplication(
  ctx: QueryCtx | MutationCtx,
  applicationId: Doc<"oauthApplications">["_id"],
) {
  return await ctx.db
    .query("oauthApplicationSecrets")
    .withIndex("by_applicationId_status_createdAt", (index) =>
      index.eq("applicationId", applicationId).eq("status", "active"),
    )
    .collect();
}

async function applicationSummaries(ctx: QueryCtx | MutationCtx, applications: Doc<"oauthApplications">[]) {
  const summaries: ReturnType<typeof toApplicationSummary>[] = [];

  for (const application of applications) {
    const activeSecrets = await activeSecretsForApplication(ctx, application._id);

    summaries.push(toApplicationSummary(application, activeSecrets));
  }

  return summaries;
}

async function communityProfilesOwnedByUser(ctx: QueryCtx | MutationCtx, ownerUserId: Doc<"users">["_id"]) {
  const owners = await ctx.db
    .query("profileOwners")
    .withIndex("by_userId_state", (index) => index.eq("userId", ownerUserId).eq("state", "active"))
    .collect();
  const profiles = await Promise.all(owners.map((owner) => ctx.db.get(owner.profileId)));

  return profiles.filter(
    (profile): profile is Doc<"profiles"> =>
      profile !== null && profile.profileType === "community" && profile.claimState !== "unclaimed",
  );
}

async function listDeveloperApplicationSummaries(
  ctx: QueryCtx,
  args: {
    includeRevoked?: boolean;
    limit?: number;
    ownerUserId: Doc<"users">["_id"];
  },
) {
  const limit = credentialListLimit(args.limit);
  const visibleDirectApplications =
    args.includeRevoked === true
      ? await ctx.db
          .query("oauthApplications")
          .withIndex("by_ownerKind_ownerUserId_createdAt", (index) =>
            index.eq("ownerKind", "user").eq("ownerUserId", args.ownerUserId),
          )
          .order("desc")
          .take(limit)
      : await ctx.db
          .query("oauthApplications")
          .withIndex("by_ownerKind_ownerUserId_status_createdAt", (index) =>
            index.eq("ownerKind", "user").eq("ownerUserId", args.ownerUserId).eq("status", "active"),
          )
          .order("desc")
          .take(limit);
  const ownedCommunities = await communityProfilesOwnedByUser(ctx, args.ownerUserId);
  const communityApplications: Doc<"oauthApplications">[] = [];

  for (const community of ownedCommunities) {
    const applications =
      args.includeRevoked === true
        ? await ctx.db
            .query("oauthApplications")
            .withIndex("by_ownerCommunityProfileId_createdAt", (index) =>
              index.eq("ownerCommunityProfileId", community._id),
            )
            .order("desc")
            .take(limit)
        : await ctx.db
            .query("oauthApplications")
            .withIndex("by_ownerCommunityProfileId_status_createdAt", (index) =>
              index.eq("ownerCommunityProfileId", community._id).eq("status", "active"),
            )
            .order("desc")
            .take(limit);

    communityApplications.push(...applications);
  }

  const seenApplicationIds = new Set<Doc<"oauthApplications">["_id"]>();
  const visibleApplications = [...visibleDirectApplications, ...communityApplications]
    .filter((application) => {
      if (seenApplicationIds.has(application._id)) {
        return false;
      }

      seenApplicationIds.add(application._id);
      return true;
    })
    .sort((first, second) => second.createdAt - first.createdAt || second.updatedAt - first.updatedAt)
    .slice(0, limit);

  return await applicationSummaries(ctx, visibleApplications);
}

export async function requireOwnedCommunityProfileBySlug(
  ctx: QueryCtx | MutationCtx,
  args: {
    ownerCommunitySlug: string;
    ownerUserId: Doc<"users">["_id"];
  },
) {
  const validation = validateProfileSlug(args.ownerCommunitySlug);

  if (!validation.ok) {
    throw new Error("Community slug is invalid.");
  }

  const profile = await getProfileBySlug(ctx.db, validation.slug);

  if (profile === null || profile.profileType !== "community") {
    throw new Error("Community profile was not found.");
  }

  if (profile.claimState === "unclaimed") {
    throw new Error("Only claimed community profiles can own OAuth apps.");
  }

  if (!(await userOwnsProfile(ctx.db, profile._id, args.ownerUserId))) {
    throw new Error("Only the community owner can manage community OAuth apps.");
  }

  return profile;
}

export async function canManageApplication(
  ctx: QueryCtx | MutationCtx,
  application: Doc<"oauthApplications">,
  ownerUserId: Doc<"users">["_id"],
) {
  if (application.ownerKind === "user") {
    return application.ownerUserId === ownerUserId;
  }

  if (application.ownerCommunityProfileId === undefined) {
    return false;
  }

  return await userOwnsProfile(ctx.db, application.ownerCommunityProfileId, ownerUserId);
}

export async function revokeManageableApplication(
  ctx: MutationCtx,
  args: {
    application: Doc<"oauthApplications"> | null;
    ownerUserId: Doc<"users">["_id"];
    reason?: string;
  },
) {
  const application = args.application;

  if (application === null || !(await canManageApplication(ctx, application, args.ownerUserId))) {
    return { ok: false as const, reason: "not_found" as const };
  }

  if (application.status === "revoked") {
    return { ok: true as const, application: toApplicationSummary(application, []) };
  }

  const now = Date.now();
  const revokeReason = normalizeOAuthRevokeReason(args.reason);
  const patch = {
    status: "revoked" as const,
    revokedAt: now,
    revokedByUserId: args.ownerUserId,
    updatedAt: now,
    ...(revokeReason === undefined ? {} : { revokeReason }),
  };
  const activeSecrets = await activeSecretsForApplication(ctx, application._id);

  await ctx.db.patch(application._id, patch);

  for (const secret of activeSecrets) {
    await ctx.db.patch(secret._id, {
      status: "revoked",
      revokedAt: now,
      revokedByUserId: args.ownerUserId,
      updatedAt: now,
    });

    await recordOAuthClientEvent(ctx, {
      application,
      secretPrefix: secret.secretPrefix,
      eventType: "secret_revoked",
      result: "accepted",
      now,
    });
  }

  const updatedApplication = { ...application, ...patch };

  await recordOAuthClientEvent(ctx, {
    application: updatedApplication,
    eventType: "application_revoked",
    result: "accepted",
    now,
  });

  return { ok: true as const, application: toApplicationSummary(updatedApplication, []) };
}

export const listPersonalApplications = query({
  args: personalCredentialListArgs,
  handler: async (ctx, args) => {
    const user = await getCurrentUser(ctx);

    if (user === null) {
      return null;
    }

    return await listDeveloperApplicationSummaries(ctx, { ...args, ownerUserId: user._id });
  },
});

export const listPersonalApplicationOwnershipOptions = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);

    if (user === null) {
      return null;
    }

    const communities = await communityProfilesOwnedByUser(ctx, user._id);

    return {
      communities: communities
        .sort((first, second) => first.displayName.localeCompare(second.displayName))
        .map((community) => ({
          id: community._id,
          slug: community.slug,
          displayName: community.displayName,
        })),
    };
  },
});

export const listDeveloperApplicationsForApiOwner = internalQuery({
  args: {
    ownerUserId: v.id("users"),
    includeRevoked: v.optional(v.boolean()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    return await listDeveloperApplicationSummaries(ctx, args);
  },
});

export const revokePersonalApplication = mutation({
  args: {
    applicationId: v.id("oauthApplications"),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUser(ctx);
    const application = await ctx.db.get(args.applicationId);
    const result = await revokeManageableApplication(ctx, {
      application,
      ownerUserId: user._id,
      reason: args.reason,
    });

    if (!result.ok) {
      throw new Error("OAuth application was not found for the current account.");
    }

    return result.application;
  },
});
