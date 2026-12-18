import { api } from "../../convex/_generated/api";
import { convexTest } from "convex-test";
import { schema } from "./_convexTestSchema";
import { activeOwner, privateMetrics, publishedCommunity } from "./_communityRecords";

const summaryModules = {
  "../../convex/clubAnalytics.ts": () => import("../../convex/clubAnalytics"),
  "../../convex/clubStaff.ts": () => import("../../convex/clubStaff"),
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
};
const analyticsModules = {
  ...summaryModules,
  "../../convex/communityTelemetry.ts": () => import("../../convex/communityTelemetry"),
};

export const epoch = Date.UTC(2026, 2, 1);

export function setup() {
  return seedAnalyticsClub(convexTest({ schema, modules: analyticsModules }));
}

export function setupInstanceSummary() {
  return seedAnalyticsClub(convexTest({ schema, modules: summaryModules }));
}

async function seedAnalyticsClub(t: ReturnType<typeof convexTest>) {
  const owner = {
      subject: "user_owner",
      issuer: "https://test.clerk.accounts.dev",
      tokenIdentifier: "https://test.clerk.accounts.dev|user_owner",
    },
    staff = {
      subject: "user_staff",
      issuer: "https://test.clerk.accounts.dev",
      tokenIdentifier: "https://test.clerk.accounts.dev|user_staff",
    };
  const seeded = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { clerkUserId: owner.subject });
    await ctx.db.insert("users", { clerkUserId: staff.subject });
    const communityProfileId = await ctx.db.insert("profiles", publishedCommunity("analytics", "Analytics club", "analytics club", epoch));
    await ctx.db.insert("profileOwners", activeOwner(communityProfileId, userId, epoch));
    const integrationId = await ctx.db.insert("communityVrchatIntegrations", {
      communityProfileId,
      vrchatGroupId: "grp_example",
      groupVisibility: "public",
      joinPolicy: "free",
      state: "active",
      killSwitchEnabled: false,
      requestsPerMinute: 30,
      leaseGeneration: 0,
      publicMetrics: privateMetrics(),
      consecutiveFailures: 0,
      telemetryEpochStartedAt: epoch,
      createdAt: epoch - 86400_000,
      updatedAt: epoch,
    });
    await ctx.db.insert("communityAuthorities", {
      communityProfileId,
      subjectTokenIdentifier: staff.tokenIdentifier,
      subject: staff,
      capabilities: ["manage_events"],
      roleKey: "legacy",
      roleLabel: "Staff",
      state: "active",
      grantedAt: epoch,
      updatedAt: epoch,
    });
    return { communityProfileId, integrationId };
  });
  return {
    t,
    owner: t.withIdentity(owner),
    staff: t.withIdentity(staff),
    ...seeded,
  };
}

type AnalyticsOwner = Awaited<ReturnType<typeof setup>>["owner"];

export function restrictToOwner(
  owner: AnalyticsOwner,
  category: "instance_history" | "population_history" | "group_size" | "membership_movement",
) {
  return owner.mutation(api.clubStaff.setCategoryVisibility, {
    communitySlug: "analytics",
    category,
    audience: "owner",
    staffRoleIds: null,
    expected: { audience: "staff", staffRoleIds: null },
  });
}
