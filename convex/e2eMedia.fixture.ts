import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { v } from "convex/values";

export type FixtureSubmission = Doc<"profileMediaSubmissions">;

export type FixtureIntent = Doc<"profileAssetUploadIntents">;

export type FixtureReservation = Doc<"contributionUploadReservations">;

// Deliberately pinned: this fixture has no production override.
const STAGING_URL = "https://scrupulous-corgi-247.convex.cloud";

// The S3 POST policy can outlive the Convex intent by clock skew.
export const SIGNED_TRANSFER_SKEW_MS = 60_000;

export function signedTransferSafeAfter(intents: { issuer?: string; expiresAt: number }[]) {
  return intents.reduce(
    (safeAfter, intent) =>
      intent.issuer === "mcp_local" ? Math.max(safeAfter, intent.expiresAt + SIGNED_TRANSFER_SKEW_MS) : safeAfter,
    0,
  );
}

export const fixtureArgs = {
  secret: v.string(),
  runId: v.string(),
  profileId: v.id("profiles"),
};

export function guard(secret: string) {
  if (
    process.env.CONVEX_CLOUD_URL !== STAGING_URL ||
    process.env.VRDEX_ENABLE_E2E_HELPERS !== "true" ||
    process.env.VRDEX_ENABLE_E2E_AUTH_HELPERS !== "true" ||
    !process.env.VRDEX_E2E_CONVEX_SECRET?.trim() ||
    secret !== process.env.VRDEX_E2E_CONVEX_SECRET.trim()
  ) {
    throw new Error("Staging media fixture is unavailable.");
  }
}

export async function fixture(ctx: QueryCtx, args: { secret: string; runId: string; profileId: Id<"profiles"> }) {
  guard(args.secret);
  if (!/^media-[a-z0-9-]{1,32}$/.test(args.runId)) throw new Error("Invalid media run ID.");
  const profile = await ctx.db.get(args.profileId);
  if (
    !profile ||
    profile.profileType !== "person" ||
    profile.creationSource !== "community" ||
    profile.sourceAttribution?.submitter.tokenIdentifier !== `e2e:${args.runId}` ||
    profile.sourceAttribution.submitter.subject !== args.runId ||
    profile.sourceAttribution.submitter.issuer !== "vrdex:e2e"
  ) {
    throw new Error("Exact media fixture profile required.");
  }
  return profile;
}

export async function rows(ctx: QueryCtx, profileId: Id<"profiles">) {
  const [intents, submissions, assets, placements, owners] = await Promise.all([
    ctx.db
      .query("profileAssetUploadIntents")
      .withIndex("by_targetProfileId_state_expiresAt", (q) => q.eq("targetProfileId", profileId))
      .take(21),
    ctx.db
      .query("profileMediaSubmissions")
      .withIndex("by_profileId_createdAt", (q) => q.eq("profileId", profileId))
      .take(21),
    ctx.db
      .query("profileAssets")
      .withIndex("by_profileId", (q) => q.eq("profileId", profileId))
      .take(21),
    ctx.db
      .query("profileAssetPlacements")
      .withIndex("by_profileId_state", (q) => q.eq("profileId", profileId))
      .take(21),
    ctx.db
      .query("profileOwners")
      .withIndex("by_profileId_state", (q) => q.eq("profileId", profileId))
      .take(21),
  ]);
  if ([intents, submissions, assets, placements, owners].some((list) => list.length > 20))
    throw new Error("Media fixture bound exceeded.");
  const reservations = (
    await Promise.all(
      intents.map((intent) =>
        ctx.db
          .query("contributionUploadReservations")
          .withIndex("by_intentId", (q) => q.eq("intentId", intent._id))
          .unique(),
      ),
    )
  ).filter((row) => row !== null);
  return { intents, submissions, assets, placements, owners, reservations };
}

export function pendingFixtureUpload(
  data: Awaited<ReturnType<typeof rows>>,
  row: Awaited<ReturnType<typeof rows>>["reservations"][number],
) {
  return (
    row.state === "pending" &&
    row.processing &&
    row.processingToken === undefined &&
    row.signingToken === undefined &&
    row.cleanupToken === undefined &&
    row.cleanupLeaseUntil === undefined &&
    data.intents.some((intent) => intent._id === row.intentId && intent.issuer === "mcp_local")
  );
}

export function committedUploadWithLegacyToken(
  data: Awaited<ReturnType<typeof rows>>,
  row: Awaited<ReturnType<typeof rows>>["reservations"][number],
) {
  return (
    row.state === "committed" &&
    !row.processing &&
    row.receipt?.operationState === "committed" &&
    row.receipt.operationId === String(row.intentId) &&
    data.intents.some((intent) => intent._id === row.intentId && intent.processingToken === undefined)
  );
}
