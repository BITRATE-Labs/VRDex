import { claimError } from "./_claimErrors";
import { requireVerifiedActiveBrowserSession } from "./_claimSession";
import { MINIMUM_COMMUNITY_CONTROL_LEVEL, requireControlProof } from "./_externalControl";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { requireOwnedProfileFromSlug } from "./profileClaims.lookup";
import { vrclinkingSecretName, vrclinkingSecretNameForRow, vrclinkingSecretRef } from "./_vrclinkingSecretRef";

// Mirrors the collector account rule: credentials live in the operator secret
// store and Convex only ever holds a reference to them.
const DISCORD_GUILD_ID_PATTERN = /^\d{17,20}$/;

export function optionalEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();

  return value ? value : undefined;
}

/**
 * The one secret name a delegation for `guildId` may point at.
 *
 * Reference syntax is not authorization. The adapter resolves whatever it is
 * given through its own IAM role, so accepting any well-formed name let a
 * verified owner of guild A register another tenant's guessable reference and
 * have VRDex send that tenant's key to VRCLinking on their behalf — cross-tenant
 * credential use, quota burn, and disclosure of any non-JSON secret the task
 * role happens to read. Binding the name to the guild the caller has just proved
 * control of removes the choice: the only reference they can register is the one
 * an operator provisioned for their own server.
 */
export const secretNameFor = vrclinkingSecretName;

export const secretRefFor = vrclinkingSecretRef;

/**
 * Resolve a community profile the caller owns.
 *
 * Ownership and public readability are settled before the type check, and
 * before anything is returned. Answering `WRONG_PROFILE_TYPE` for a hidden
 * person and `NOT_PROFILE_OWNER` for a hidden community, while an unused slug
 * answered `PROFILE_NOT_FOUND`, told a prober both that a draft, opted-out, or
 * suppressed listing exists and what type it is. A publicly readable profile is
 * different: its existence is not a secret, so a non-owner still gets the
 * accurate refusal there.
 */
export async function requireOwnedCommunityProfile(
  db: Parameters<typeof requireOwnedProfileFromSlug>[0],
  slug: string,
  userId: Id<"users">,
) {
  const profile = await requireOwnedProfileFromSlug(db, slug, userId);

  if (profile.profileType !== "community") {
    throw claimError("WRONG_PROFILE_TYPE", "community");
  }

  return profile;
}

/**
 * Both checks a delegation needs, in one place.
 *
 * Profile ownership is not enough on its own: the delegation is only as
 * trustworthy as the delegator's control of the guild whose member links it
 * opens up.
 */
export async function requireDelegationAuthority(ctx: QueryCtx, profileSlug: string, rawGuildId: string) {
  const { user } = await requireVerifiedActiveBrowserSession(ctx);
  const profile = await requireOwnedCommunityProfile(ctx.db, profileSlug, user._id);
  const guildId = rawGuildId.trim();

  if (!DISCORD_GUILD_ID_PATTERN.test(guildId)) {
    throw claimError("INVALID_DISCORD_GUILD_ID");
  }

  await requireControlProof(ctx.db, user._id, "discord_guild", guildId, MINIMUM_COMMUNITY_CONTROL_LEVEL);

  return { guildId, profile, user };
}

/**
 * Whether a row's key might still be arriving.
 *
 * Only ever true of a cancelled reservation: a revoke can retire a name moments
 * before the POST that reserved it finishes writing, and deleting a
 * not-yet-created secret succeeds, so the retirement would be recorded against
 * a key that then comes into existence. Until the writer is presumed gone —
 * which is what the reservation TTL means — that row stays unretired and the
 * sweep keeps offering it.
 *
 * A genuine revocation is settled the moment it happens: its key was written
 * long before, so there is no writer to wait for.
 */
export function writerMayStillBeRunning(row: Doc<"communityVrclinkingCredentials">, now: number): boolean {
  return row.revokedReason === ABANDONED_RESERVATION_REASON && row.createdAt + PENDING_DELEGATION_TTL_MS > now;
}

/**
 * The names among `retiring` that no other live delegation still resolves
 * through.
 *
 * Only legacy rows raise the question: their name is guild-scoped, so it is
 * shared by every pre-naming row for that guild — across profiles. A
 * per-credential name cannot be shared, because nothing else can derive it.
 *
 * This lives in one place because it was needed in four: activation's
 * supersession, the abandoned-reservation sweep, the revoke path, and the retry
 * that reports unretired rows. Fixing them one at a time is how three separate
 * rounds each retired a name another profile was still using.
 */
export async function retirableSecretNames(
  ctx: QueryCtx,
  guildId: string,
  retiring: Doc<"communityVrclinkingCredentials">[],
): Promise<string[]> {
  const names = retiring.map((row) => vrclinkingSecretNameForRow(row));

  const live = await ctx.db
    .query("communityVrclinkingCredentials")
    .withIndex("by_guildId_state", (q) => q.eq("guildId", guildId).eq("state", "active"))
    .collect();
  const stillLive = new Set(
    live
      .filter((row) => !retiring.some((retired) => retired._id === row._id))
      .map((row) => vrclinkingSecretNameForRow(row)),
  );

  return [...new Set(names.filter((name) => !stillLive.has(name)))];
}

/**
 * A pending row that has plainly been abandoned.
 *
 * Long enough that a slow Secrets Manager write is never swept out from under
 * the route holding it; short enough that a crashed request does not leave a
 * name reserved for the rest of the day.
 */
export const PENDING_DELEGATION_TTL_MS = 10 * 60 * 1000;

/**
 * Marks a row that was reserved and never activated, as against one an owner
 * actually delegated and later revoked. The first is noise in an audit list and
 * is deleted once its key is gone; the second is history and is kept.
 */
export const ABANDONED_RESERVATION_REASON = "Reservation abandoned before activation.";

/**
 * Replacements one owner may make for one guild inside that same window.
 *
 * Every reservation creates a Secrets Manager object, and a deleted one holds
 * its name for a seven-day recovery window, so an unbounded loop costs both
 * money and the account's secret quota. High enough that correcting a mistyped
 * key is never refused.
 */
export const MAX_RECENT_DELEGATION_WRITES = 10;

/** One sweep's worth. A backlog drains over runs rather than in one action. */
export const OVERDUE_CLEANUP_SCAN_LIMIT = 50;

/**
 * How many rows one sweep will look at.
 *
 * Bounds the read, not the result: the batch is still
 * `OVERDUE_CLEANUP_SCAN_LIMIT`. A cap alone was never enough, because rows the
 * legacy-name liveness guard withholds never settle — so an age-ordered scan
 * restarted into the same ones daily and this number was just where the wall
 * sat. Every row a pass looks at is stamped and the next scan resumes behind it,
 * which is what makes a bounded read still make progress.
 */
export const OVERDUE_CLEANUP_MAX_EXAMINED = 500;
