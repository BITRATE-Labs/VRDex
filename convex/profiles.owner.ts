import { apiWriteAuditActorKindValidator, recordApiWriteAuditEvent } from "./_apiWriteAuditEvents";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { mcpWriteAttributionArgs, type McpProfileWriteResult } from "./_mcpWriteReceipts";
import { prepareProfileWrite, recordProfileWrite } from "./profiles.receipts";
import { activeOwnedProfiles, userOwnsProfile } from "./_profileOwnership";

import { profileAtRoute } from "./_profileSlugs";
import { applyProfileEdit, requireProfileForEdit } from "./profiles.edits";
import {
  apiOwnerAuthSubject,
  apiProfileUpdateArgs,
  asMcpProfileWriteError,
  boundedLimit,
  profileType,
  resolveProfileEditSubject,
  toApiOwnedProfileSummary,
  toApiProfileWriteResponse,
} from "./profiles.inputs";
import { ConvexError, v } from "convex/values";

export const listProfilesForApiOwner = internalQuery({
  args: {
    ownerUserId: v.id("users"),
    profileType: v.optional(profileType),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = boundedLimit(args.limit, 50, 100);
    const profiles = await activeOwnedProfiles(ctx.db, args.ownerUserId);

    return profiles
      .filter((profile): profile is Doc<"profiles"> => profile !== null)
      .filter((profile) => args.profileType === undefined || profile.profileType === args.profileType)
      .sort((first, second) => first.displayName.localeCompare(second.displayName))
      .slice(0, limit)
      .map(toApiOwnedProfileSummary);
  },
});

export const getProfileForApiOwnerBySlug = internalQuery({
  args: {
    ownerUserId: v.id("users"),
    slug: v.string(),
  },
  handler: async (ctx, args) => {
    const profile = await profileAtRoute(ctx.db, { slug: args.slug });

    if (profile === null || !(await userOwnsProfile(ctx.db, profile._id, args.ownerUserId))) {
      return null;
    }

    return toApiOwnedProfileSummary(profile);
  },
});

async function recordEditHistory(
  ctx: MutationCtx,
  profile: Doc<"profiles">,
  ownerUserId: Doc<"users">["_id"],
  owns: boolean,
  changedFields: string[],
  surface: "Public API" | "Hosted MCP",
  now: number,
) {
  // Same rule as the browser path, and it needs stating here too now that
  // `changedFields` is a diff: a PATCH that re-sent what the profile already
  // held used to be impossible to distinguish and now reads as
  // "Public API profile update: ." -- a history row saying nothing happened.
  if (changedFields.length > 0) {
    await ctx.db.insert("profileAuditEvents", {
      profileId: profile._id,
      action: "api_profile_updated",
      actor: apiOwnerAuthSubject(ownerUserId),
      // The history says who this was, not which transport carried it. A
      // contributor correcting an unclaimed profile through a token is the
      // same act as doing it in the browser, and a claiming owner reading
      // their history back should see that distinction rather than "owner"
      // on every row because the write happened to arrive over the API.
      sourceType: owns ? "owner" : "community",
      note: `${surface} profile update: ${changedFields.join(", ")}.`,
      createdAt: now,
    });
  }
}

export const updateProfileForApiOwner = internalMutation({
  args: {
    actorKind: apiWriteAuditActorKindValidator,
    ownerUserId: v.id("users"),
    currentSlug: v.string(),
    contributeGranted: v.boolean(),
    expectedUpdatedAt: v.number(),
    ...apiProfileUpdateArgs,
  },
  handler: async (ctx, args) => {
    const profile = await requireProfileForEdit(ctx.db, args.currentSlug);

    const { owns, editSubject } = await resolveProfileEditSubject(
      ctx.db,
      profile,
      args.ownerUserId,
      args.contributeGranted,
    );

    const {
      changedFields,
      profile: updatedProfile,
      now,
    } = await applyProfileEdit(ctx, profile, args, editSubject, args.ownerUserId);

    await recordEditHistory(ctx, profile, args.ownerUserId, owns, changedFields, "Public API", now);

    // Recorded regardless: this is the API rate-and-abuse ledger, and a write
    // request that changed nothing is still a write request that was made.
    await recordApiWriteAuditEvent(ctx.db, {
      action: "profile_updated",
      actorKind: args.actorKind,
      ownerUserId: args.ownerUserId,
      resourceType: "profile",
      routeClass: "public_write",
      targetProfileId: profile._id,
      now,
    });

    return toApiProfileWriteResponse(updatedProfile);
  },
});

/**
 * Edit a profile from a hosted MCP session.
 *
 * Same permission model as the browser and API-token paths -- own it, or it is
 * unclaimed and you are correcting it as the community. What this adds is the
 * replay guard the transport needs: an agent that retries a tool call after a
 * timeout must not append the same link twice, so the first result is returned
 * again rather than re-applied.
 */
export const updateProfileForMcpActor = internalMutation({
  args: {
    ...mcpWriteAttributionArgs,
    currentSlug: v.string(),
    contributeGranted: v.boolean(),
    expectedUpdatedAt: v.number(),
    ...apiProfileUpdateArgs,
  },
  handler: async (ctx, args) => {
    const { key, previous } = await prepareProfileWrite(ctx.db, args, "vrdex_profile_update");
    if (previous !== null) return previous;

    const profile = await profileAtRoute(ctx.db, { slug: args.currentSlug });

    if (profile === null) {
      throw new ConvexError({ code: "MCP_WRITE_DENIED" });
    }

    let owns: boolean;
    let result: McpProfileWriteResult;
    let changedFields: string[];

    try {
      const authorization = await resolveProfileEditSubject(ctx.db, profile, args.ownerUserId, args.contributeGranted);
      owns = authorization.owns;
      const applied = await applyProfileEdit(ctx, profile, args, authorization.editSubject, args.ownerUserId);

      changedFields = applied.changedFields;
      result = toApiProfileWriteResponse(applied.profile);
    } catch (error) {
      throw asMcpProfileWriteError(error);
    }

    const now = Date.now();

    await recordEditHistory(ctx, profile, args.ownerUserId, owns, changedFields, "Hosted MCP", now);

    await recordProfileWrite(ctx.db, args, key, profile._id, result, now);

    return result;
  },
});
