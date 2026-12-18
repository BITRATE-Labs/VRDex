import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import { schema } from "./_convexTestSchema";

import { newClerkUserId } from "./_clerkTestIdentity";
import { publishedCommunity } from "./_communityRecords";

export const modules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/_communityAuthority.ts": () => import("../../convex/_communityAuthority"),
  "../../convex/_communityTelemetry.ts": () => import("../../convex/_communityTelemetry"),
  "../../convex/communityTelemetry.ts": () => import("../../convex/communityTelemetry"),
  "../../convex/clubConnection.ts": () => import("../../convex/clubConnection"),
  "../../convex/clubAnalytics.ts": () => import("../../convex/clubAnalytics"),
  "../../convex/profiles.ts": () => import("../../convex/profiles"),
  "../../convex/events.ts": () => import("../../convex/events"),
};
export { schema };
export const NOW = Date.parse("2026-07-21T12:00:00.000Z");
export const identity = { subject: "telemetry-operator", issuer: "test", tokenIdentifier: "test|telemetry-operator" };

export async function seedCommunity(t: ReturnType<typeof convexTest>, slug = "faceless") {
  return t.run(async (ctx) => {
    const existingUser = await ctx.db.query("users").withIndex("clerkUserId", q=>q.eq("clerkUserId",identity.subject)).unique();
    const clerkUserId = existingUser?.clerkUserId ?? newClerkUserId();
    if (!existingUser) {
      await ctx.db.insert("users", {
        clerkUserId,
        email: `${slug}@example.test`,
        emailVerificationTime: NOW,
      });
    }
    identity.subject = clerkUserId;
    const communityProfileId = await ctx.db.insert("profiles", publishedCommunity(slug, slug === "faceless" ? "The Faceless" : "Second Community", slug === "faceless" ? "the faceless" : "second community", NOW));
    await ctx.db.insert("communityAuthorities", {
      communityProfileId,
      subjectTokenIdentifier: identity.tokenIdentifier,
      subject: identity,
      roleKey: "admin",
      roleLabel: "Admin",
      capabilities: ["manage_integrations"],
      state: "active",
      grantedAt: NOW,
      updatedAt: NOW,
    });
    return communityProfileId;
  });
}

const defaultGroup = {
  communitySlug: "faceless",
  vrchatGroupId: "grp_00000000-0000-4000-8000-000000000001",
};

type GroupConnection = {
  operator?: typeof identity;
  communitySlug?: string;
  vrchatGroupId?: string;
};

export function connectPublicGroup(
  t: ReturnType<typeof convexTest>,
  { operator = identity, ...group }: GroupConnection = {},
) {
  return t.withIdentity(operator).mutation(api.communityTelemetry.connectGroup, {
    ...defaultGroup,
    ...group,
    groupVisibility: "public",
    joinPolicy: "free",
  });
}

export function connectPrivateGroup(
  t: ReturnType<typeof convexTest>,
  { operator = identity, joinPolicy = "request", ...group }: GroupConnection & {
    joinPolicy?: "free" | "request" | "invite";
  } = {},
) {
  return t.withIdentity(operator).mutation(api.communityTelemetry.connectGroup, {
    ...defaultGroup,
    ...group,
    groupVisibility: "private",
    joinPolicy,
  });
}

export async function grantVisibilityOwner(t: ReturnType<typeof convexTest>, operator = identity) {
  await t.run(async ctx => {
    const profile = await ctx.db.query("profiles").withIndex("by_slug", q => q.eq("slug", "faceless")).unique();
    const user = await ctx.db.query("users").withIndex("clerkUserId", q => q.eq("clerkUserId", operator.subject)).unique();
    const existing = await ctx.db.query("profileOwners").withIndex("by_profileId_roleKey_state", q => q.eq("profileId",profile!._id).eq("roleKey","owner").eq("state","active")).first();
    if(!existing) await ctx.db.insert("profileOwners", {profileId:profile!._id,userId:user!._id,roleKey:"owner",state:"active",grantedAt:Date.now(),updatedAt:Date.now()});
  });
}

export async function registerAccount(t: ReturnType<typeof convexTest>, capacity = 3, sequence = 1) {
  const suffix = String(sequence).padStart(12, "0");
  return t.mutation(internal.communityTelemetry.registerCollectorAccount, {
    vrchatUserId: `usr_00000000-0000-4000-8000-${suffix}`,
    accountAlias: `proof-${sequence}`,
    secretRef: `arn:aws:secretsmanager:us-east-1:000000000000:secret:telemetry-${sequence}`,
    workerKeyHash: (sequence === 1 ? "a" : "b").repeat(64),
    capacity,
    reservedHeadroom: 1,
    requestsPerMinute: 30,
    now: NOW,
  });
}

export async function finishImmediateSchedules(t: ReturnType<typeof convexTest>, iterations = 20) {
  for (let index = 0; index < iterations; index += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await t.finishInProgressScheduledFunctions();
  }
}
