import type { Doc, Id } from "../../convex/_generated/dataModel";
import type { ClubIntegrationFeature } from "../../convex/_clubOperationPolicy";
import type { DatabaseWriter } from "../../convex/_generated/server";
import type { convexTest } from "convex-test";
import { activeOwner, privateMetrics, publishedCommunity } from "./_communityRecords";

type ClubIntegrationSeed = {
  communityProfileId: Id<"profiles">;
  vrchatUserId: string;
  vrchatGroupId: string;
  now: number;
  enabledFeatures?: ClubIntegrationFeature[];
  assigned?: boolean;
};

export async function seedClubIntegration(
  db: DatabaseWriter,
  { communityProfileId, vrchatUserId, vrchatGroupId, now, enabledFeatures, assigned = true }: ClubIntegrationSeed,
) {
  const collectorAccountId = await db.insert("collectorAccounts", {
    vrchatUserId,
    accountAlias: "bot",
    state: "ready",
    capacity: 10,
    reservedHeadroom: 0,
    assignedGroupCount: 1,
    requestsPerMinute: 30,
    secretRef: "secret",
    workerKeyHash: "hash",
    credentialGeneration: 1,
    killSwitchEnabled: false,
    createdAt: now,
    updatedAt: now,
  });
  const integrationId = await db.insert("communityVrchatIntegrations", {
    communityProfileId,
    vrchatGroupId,
    ...(enabledFeatures ? { enabledFeatures } : {}),
    groupVisibility: "public",
    joinPolicy: "free",
    state: "active",
    ...(assigned ? { assignedCollectorAccountId: collectorAccountId } : {}),
    killSwitchEnabled: false,
    requestsPerMinute: 10,
    leaseGeneration: 1,
    publicMetrics: privateMetrics(),
    consecutiveFailures: 0,
    telemetryEpochStartedAt: now - 1000,
    createdAt: now - 1000,
    updatedAt: now,
  });
  return { collectorAccountId, integrationId };
}

type ClubConnection = {
  vrchatUserId?: string;
  vrchatGroupId?: string;
  enabledFeatures?: Array<"membership_management" | "posts">;
  permissions?: string[];
  verifiedOwner?: boolean;
};

export function insertActiveClubRole(
  db: DatabaseWriter,
  now: number,
  role: Pick<Doc<"communityRoles">, "communityProfileId" | "key" | "label" | "permissions">,
) {
  return db.insert("communityRoles", {
    ...role,
    assignableRoleIds: [],
    state: "active",
    createdAt: now,
    updatedAt: now,
  });
}

export async function seedConnectedClub<T extends ReturnType<typeof convexTest>>(
  t: T,
  {
    vrchatUserId = "usr_bot",
    vrchatGroupId = "grp_test",
    enabledFeatures,
    permissions = ["group-members-manage"],
    verifiedOwner = false,
  }: ClubConnection = {},
) {
  const now = Date.now();
  const identity = {
    subject: "owner",
    ...(verifiedOwner ? { emailVerified: true } : {}),
    issuer: "https://test.clerk.accounts.dev",
    tokenIdentifier: "https://test.clerk.accounts.dev|owner",
  };
  const ids = await t.run(async (ctx) => {
    const user = await ctx.db.insert("users", {
      clerkUserId: "owner",
      ...(verifiedOwner ? { emailVerificationTime: now } : {}),
    });
    const communityProfileId = await ctx.db.insert("profiles", publishedCommunity("connection-club", "Club", "club", now));
    await ctx.db.insert("profileOwners", activeOwner(communityProfileId, user, now));
    const { collectorAccountId, integrationId } = await seedClubIntegration(ctx.db, {
      communityProfileId,
      vrchatUserId,
      vrchatGroupId,
      now,
      enabledFeatures,
    });
    const leaseId = await ctx.db.insert("collectorAccountLeases", {
      integrationId,
      collectorAccountId,
      workerId: "worker",
      fencingToken: 1,
      state: "active",
      claimedAt: now,
      expiresAt: now + 60000,
      updatedAt: now,
    });
    const roleId = await insertActiveClubRole(ctx.db, now, {
      communityProfileId,
      key: "staff",
      label: "Staff",
      permissions: ["manage_integrations"],
    });
    return {
      communityProfileId,
      collectorAccountId,
      integrationId,
      leaseId,
      roleId,
    };
  });
  return {
    t,
    owner: t.withIdentity(identity),
    ...ids,
    snapshot: {
      collectorAccountId: ids.collectorAccountId,
      integrationId: ids.integrationId,
      workerKeyHash: "hash",
      workerId: "worker",
      fencingToken: 1,
      epochStartedAt: now - 1000,
      authority: {
        groupId: vrchatGroupId,
        userId: vrchatUserId,
        membershipStatus: "member",
        permissions,
        observedAt: now,
      },
    },
  };
}

type ConnectedClub = Awaited<ReturnType<typeof seedConnectedClub>>;
type ClubActor = { subject: string; issuer: string; tokenIdentifier: string };

export function staffSubject(subject = "staff"): ClubActor {
  const issuer = "https://test.clerk.accounts.dev";
  return { subject, issuer, tokenIdentifier: `${issuer}|${subject}` };
}

export async function insertStaffAuthority(
  db: DatabaseWriter,
  club: Pick<ConnectedClub, "communityProfileId" | "roleId">,
  subject: ClubActor,
  permissions?: Array<"publish_posts" | "manage_instances" | "manage_scheduled_actions">,
) {
  await db.insert("users", { clerkUserId: subject.subject });
  if (permissions) await db.patch(club.roleId, { permissions });
  await db.insert("communityAuthorities", {
    communityProfileId: club.communityProfileId,
    subject,
    subjectTokenIdentifier: subject.tokenIdentifier,
    roleId: club.roleId,
    state: "active",
    grantedAt: Date.now(),
    updatedAt: Date.now(),
  });
}

export async function publishingStaff(club: ConnectedClub) {
  const subject = staffSubject();
  await club.t.run(({ db }) => insertStaffAuthority(db, club, subject, ["publish_posts"]));
  return { staff: club.t.withIdentity(subject), subject };
}

export function publishedClubEvent(communityProfileId: ConnectedClub["communityProfileId"]) {
  return {
    communityProfileId,
    sourceType: "manual" as const,
    sourceLabel: "test",
    eventStatus: "scheduled" as const,
    publicationState: "published" as const,
    publishedAt: Date.now(),
    updatedAt: Date.now(),
  };
}
