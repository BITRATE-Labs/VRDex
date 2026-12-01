import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type DatabaseReader, type MutationCtx, type QueryCtx } from "./_generated/server";
import { isAccountFeatureGrantActive } from "./_accountFeatureModel";
import { browserSessionId } from "./_identity";
import { activeBrowserSessionOrNull } from "./_browserSessionAuthority";
import { requireClaimSession, requireVerifiedActiveBrowserSession } from "./_claimSession";

const lifetimeMs = 60 * 60_000;

async function activeSuperAdminGrant(db: DatabaseReader, userId: Id<"users">, now: number) {
  return await db.query("accountFeatureGrants")
    .withIndex("by_userId_feature_state", q =>
      q.eq("userId", userId).eq("feature", "super_admin").eq("state", "active"))
    .filter(q => q.or(q.eq(q.field("expiresAt"), undefined), q.gt(q.field("expiresAt"), now)))
    .first();
}

async function openActivation(db: DatabaseReader, userId: Id<"users">, sessionId: string) {
  return await db.query("adminModeActivations")
    .withIndex("by_user_session_ended", q =>
      q.eq("userId", userId).eq("sessionId", sessionId).eq("endedAt", undefined))
    .unique();
}

export async function validAdminModeActivation(
  db: DatabaseReader, activation: Doc<"adminModeActivations"> | null, userId: Id<"users">, now = Date.now(),
) {
  if (!activation || activation.userId !== userId || activation.endedAt !== undefined || activation.expiresAt <= now)
    return false;
  const grant = await db.get(activation.grantId);
  return grant?.userId === userId && grant.feature === "super_admin" && isAccountFeatureGrantActive(grant, now);
}

export async function getBrowserAdminMode(ctx: QueryCtx | MutationCtx, userId: Id<"users">) {
  const sessionId = await browserSessionId(ctx);
  if (!sessionId) return null;
  const activation = await openActivation(ctx.db, userId, sessionId);
  return await validAdminModeActivation(ctx.db, activation, userId) ? activation : null;
}

export const status = query({
  args: {},
  handler: async ctx => {
    const session = await activeBrowserSessionOrNull(ctx);
    if (!session) return null;
    const grant = await activeSuperAdminGrant(ctx.db, session.userId, Date.now());
    if (!grant) return null;
    const activation = await getBrowserAdminMode(ctx, session.userId);
    return { available: Boolean(await browserSessionId(ctx)), expiresAt: activation?.expiresAt ?? null };
  },
});

export const setEnabled = mutation({
  args: { enabled: v.boolean() },
  handler: async (ctx, { enabled }) => {
    const { userId } = enabled
      ? await requireVerifiedActiveBrowserSession(ctx)
      : await requireClaimSession(ctx);
    const sessionId = await browserSessionId(ctx);
    if (!sessionId) {
      if (!enabled) return;
      throw new ConvexError({ code: "ADMIN_MODE_SESSION_REQUIRED" });
    }

    const now = Date.now();
    const previous = await openActivation(ctx.db, userId, sessionId);
    if (!enabled) {
      if (previous) await ctx.db.patch(previous._id, { endedAt: now });
      return;
    }

    const grant = await activeSuperAdminGrant(ctx.db, userId, now);
    if (!grant) throw new ConvexError({ code: "ADMIN_MODE_GRANT_REQUIRED" });
    if (previous && await validAdminModeActivation(ctx.db, previous, userId, now)) return;
    if (previous) await ctx.db.patch(previous._id, { endedAt: now });
    const expiresAt = Math.min(now + lifetimeMs, grant.expiresAt ?? Infinity);
    const id = await ctx.db.insert("adminModeActivations", {
      userId, sessionId, grantId: grant._id, startedAt: now, expiresAt,
    });
    await ctx.scheduler.runAt(expiresAt, internal.adminMode.expire, { id });
  },
});

export const expire = internalMutation({
  args: { id: v.id("adminModeActivations") },
  handler: async (ctx, { id }) => {
    const activation = await ctx.db.get(id);
    if (activation && activation.endedAt === undefined && activation.expiresAt <= Date.now())
      await ctx.db.patch(id, { endedAt: activation.expiresAt });
  },
});
