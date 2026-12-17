import type { convexTest } from "convex-test";
import { internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { MutationCtx } from "../../convex/_generated/server";
import { newClerkUserId } from "./_clerkTestIdentity";

export const HOUR = 3_600_000;

export function readyProofCollector(
  now: number,
  account: { accountAlias: string; vrchatUserId: string; secretRef: string },
) {
  return {
    ...account,
    state: "ready" as const,
    capacity: 100,
    reservedHeadroom: 15,
    assignedGroupCount: 0,
    requestsPerMinute: 30,
    workerKeyHash: "a".repeat(64),
    credentialGeneration: 1,
    killSwitchEnabled: false,
    createdAt: now,
    updatedAt: now,
  };
}

export async function seedCollector({ db }: Pick<MutationCtx, "db">, alias: string, now: number) {
  return db.insert("collectorAccounts", {
    ...readyProofCollector(now, {
      vrchatUserId: `usr_${alias}`,
      accountAlias: alias,
      secretRef: `secret://${alias}`,
    }),
    lastWorkerReleaseSha: "a".repeat(40),
  });
}

export async function seedAttempt(
  { db }: Pick<MutationCtx, "db">,
  { targetType, now, lastCheckedAt }: { targetType: "vrchat_user" | "vrclinking"; now: number; lastCheckedAt?: number },
) {
  const clerkUserId = newClerkUserId();
  const userId = await db.insert("users", {
    clerkUserId: clerkUserId,
    email: `${targetType}-${Math.round(now)}-${Math.random()}@example.test`,
    emailVerificationTime: now,
  });
  const profileId = await db.insert("profiles", {
    profileType: "person",
    slug: `p-${Math.random().toString(36).slice(2, 12)}`,
    displayName: "Proof Target",
    sortName: "proof target",
    aliases: [],
    tags: [],
    claimState: "unclaimed",
    publicationState: "published",
    publicSurfacingState: "public",
    creationSource: "concierge",
    person: { roleTags: [] },
    updatedAt: now,
  });

  return await db.insert("profileVerificationAttempts", {
    profileId,
    userId,
    method: targetType === "vrclinking" ? "vrclinking_attestation" : "vrchat_user_proof",
    targetType,
    targetExternalId: `target-${Math.random().toString(36).slice(2, 10)}`,
    proofCode: "VRDEX-AAAAAAAAAAAA",
    state: "pending",
    createdAt: now,
    updatedAt: now,
    expiresAt: now + 24 * HOUR,
    ...(lastCheckedAt === undefined ? {} : { lastCheckedAt }),
  });
}

export function claimProofBatch(
  t: ReturnType<typeof convexTest>,
  collectorAccountId: Id<"collectorAccounts">,
  workerId: string,
  limit: number,
  now: number,
) {
  return t.mutation(internal.communityTelemetry.claimPendingProofChecks, {
    collectorAccountId, workerId, limit, now,
  });
}
