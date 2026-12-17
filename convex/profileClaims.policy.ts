import { newProfileIdentity, newPersonDetails, newCommunityDetails } from "./profiles.creation";
import { claimError } from "./_claimErrors";
import type { Doc, Id } from "./_generated/dataModel";
import { getActiveProfileOwner } from "./_profileOwnership";
import { canReadProfile } from "./_profilePermissions";
import type { getProfileBySlug } from "./_profileSlugs";
import { requireProfileFromSlug } from "./profileClaims.lookup";
import { getLinkedProviderAccount } from "./accounts";
import { v } from "convex/values";

export const DAY_MS = 86_400_000;

// Minimum gap between adapter-backed checks of one attempt, whatever the
// target type: they all spend somebody's provider quota.
export const ADAPTER_CHECK_COOLDOWN_MS = 60_000;

// Bounds provider spend that the per-attempt cooldown alone cannot: one
// claimant creating many attempts and having each consulted once. Applies to
// every proof target — the collector fleet polls `vrchat_user`/`vrchat_group`
// attempts against a shared service-account budget just as delegated VRC
// Linking credentials are spent, so an unbounded backlog is the same abuse
// either way.
export const MAX_OPEN_PROOF_ATTEMPTS = 3;

// Everything a VRCLinking attempt needs before it can reach the adapter. Each
// is required at a different depth — the endpoint in `proofAdapterUrl`, the
// token in `proofAdapterHeaders`, the signing key in `signDelegation` — so
// checking only the first still offers the claimant a method that throws.
export const VRCLINKING_ADAPTER_ENV = [
  "VRCLINKING_PROOF_ADAPTER_URL",
  "VRCHAT_PROOF_ADAPTER_BEARER_TOKEN",
  "VRCLINKING_ADAPTER_CAPABILITY_KEY",
] as const;

export const DISCORD_ADMINISTRATOR_PERMISSION = BigInt(8);

export const DISCORD_GUILD_ID_PATTERN = /^\d{17,20}$/;

const noSuitableMatchConfirmed = v.boolean();

export const vrchatTargetType = v.union(v.literal("vrchat_user"), v.literal("vrchat_group"), v.literal("vrclinking"));

export const claimedPersonProfileArgs = {
  noSuitableMatchConfirmed,
  ...newProfileIdentity,
  person: newPersonDetails,
};

export const claimedCommunityProfileArgs = {
  noSuitableMatchConfirmed,
  ...newProfileIdentity,
  community: newCommunityDetails,
};

export type VrchatTargetType = Doc<"profileVerificationAttempts">["targetType"];

export type VerificationAttemptAdapterContext = {
  attempt: Doc<"profileVerificationAttempts">;
  profile: {
    id: Id<"profiles">;
    slug: string;
    profileType: Doc<"profiles">["profileType"];
    displayName: string;
  };
};

export type DiscordCommunityClaimAdapterContext = {
  claimRequest: Doc<"profileClaimRequests">;
  discordUserId: string;
};

export type VerifyAdapterResult =
  | {
      state: Doc<"profileVerificationAttempts">["state"];
      completedTarget?: {
        targetType: Doc<"profileVerificationAttempts">["targetType"];
        targetExternalId: string;
        at?: number;
      };
    }
  | { state: "unavailable" }
  // No adapter configured for this target: the collector fleet reads it on its
  // own schedule, so nothing was checked just now. Distinct from `pending`,
  // which means we asked and the code was not there.
  | { state: "queued" }
  | {
      // Absent when the proof only added a connection to a profile the caller
      // already owns — no claim was requested, so no claim request exists.
      claimRequestId: Id<"profileClaimRequests"> | undefined;
      profileId: Id<"profiles">;
      claimState: Doc<"profiles">["claimState"];
      // The backend's own classification, rather than something the caller
      // reconstructs. A missing claim request is one symptom of it, but a proof
      // replayed after the collector already settled it has no request either.
      connectionOnly: boolean;
      completedTarget: {
        targetType: Doc<"profileVerificationAttempts">["targetType"];
        targetExternalId: string;
        at?: number;
      };
    };

export type DiscordAdminAdapterResult =
  | {
      state: Doc<"profileClaimRequests">["state"];
      // Why it was refused, when it was not "we checked Discord and you are not
      // an administrator". The claimant can act on the difference.
      reason?: "not_claimable" | "already_owned";
    }
  | {
      profileId: Id<"profiles">;
      claimState: Doc<"profiles">["claimState"];
    };

export type DiscordGuild = {
  id: string;
  name?: string;
  owner_id?: string;
};

export type DiscordGuildMember = {
  user?: { id?: string };
  roles?: string[];
};

export type DiscordRole = {
  id: string;
  name?: string;
  permissions: string;
};

export type ProofAdapterResponse = {
  verified?: boolean;
  evidenceSource?: "vrchat_api" | "vrclinking" | "manual";
  evidenceSummary?: string;
  /** Set by the VRC Linking adapter to name the delegation that answered. */
  matchedGuildId?: string;
  /** Index into the delegations sent; unambiguous when guilds repeat. */
  matchedDelegationIndex?: number;
  /**
   * Indexes the adapter actually put a provider question to. Not the same as
   * the delegations sent: it stops at the first match, and a credential whose
   * secret would not resolve was never asked.
   */
  consultedDelegationIndexes?: number[];
};

export function optionalEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();

  return value || undefined;
}

export function requiredEnv(name: string): string {
  const value = optionalEnv(name);

  if (!value) {
    // Surfaces as "this method is not available yet" rather than a redacted
    // server error, which is what made the missing production adapter
    // configuration so hard to diagnose.
    throw claimError("ADAPTER_NOT_CONFIGURED", name);
  }

  return value;
}

export async function requireLinkedDiscordAccount(
  ctx: Parameters<typeof getLinkedProviderAccount>[0],
  userId: Parameters<typeof getLinkedProviderAccount>[1],
) {
  const account = await getLinkedProviderAccount(ctx, userId, "discord");

  if (account === null) {
    throw claimError("DISCORD_NOT_LINKED");
  }

  return account;
}

/**
 * A hidden listing must not be claimable by slug.
 *
 * Every claim *query* gates on `canReadProfile`, but the mutations resolved the
 * profile without it, so knowing or guessing the slug of an unowned draft,
 * opted-out, or safety-suppressed profile was enough to take ownership of it —
 * past the UI's not-found boundary and past the moderation state that hid it.
 * An existing owner still passes: they can already see their own profile.
 */
export function requireClaimableVisibility(
  profile: Doc<"profiles">,
  activeOwner: { userId: Id<"users"> } | null,
  userId: Id<"users">,
) {
  if (activeOwner?.userId === userId) {
    return;
  }

  if (!canReadProfile("public", profile)) {
    throw claimError("PROFILE_NOT_FOUND");
  }
}

/**
 * Resolve a slug the caller may claim, or refuse in a way that says nothing.
 *
 * Takes the viewer because the visibility gate has to run before anything else
 * can answer a question about the profile — including its type. Returns the
 * owner it had to read anyway, so callers do not read it twice.
 */
export async function getClaimableProfileBySlug(
  ctx: Parameters<typeof getProfileBySlug>[0],
  slug: string,
  expectedProfileType: "person" | "community",
  userId: Id<"users">,
) {
  const profile = await requireProfileFromSlug(ctx, slug);

  // Before the type check, not after. `WRONG_PROFILE_TYPE` for a mismatched
  // method and `PROFILE_NOT_FOUND` for a matching one told a prober both that a
  // hidden listing exists and what type it is — which the public query refuses
  // to answer. An owner still gets through; they can already see their own.
  const activeOwner = await getActiveProfileOwner(ctx, profile._id);
  requireClaimableVisibility(profile, activeOwner, userId);

  if (profile.profileType !== expectedProfileType) {
    throw claimError("WRONG_PROFILE_TYPE", expectedProfileType);
  }

  return { profile, activeOwner };
}

export function requireNoSuitableMatchConfirmed(confirmed: boolean) {
  if (confirmed !== true) {
    throw new Error("Confirm that no suitable unclaimed profile match exists before creating a new claimed profile.");
  }
}

export function proofMethodForTarget(targetType: VrchatTargetType): Doc<"profileVerificationAttempts">["method"] {
  if (targetType === "vrchat_user") {
    return "vrchat_user_proof";
  }

  if (targetType === "vrchat_group") {
    return "vrchat_group_proof";
  }

  return "vrclinking_attestation";
}

export function proofEvidenceSourceForTarget(targetType: VrchatTargetType): "vrchat_api" | "vrclinking" {
  return targetType === "vrclinking" ? "vrclinking" : "vrchat_api";
}

export function requireCompatibleProofTarget(profile: Doc<"profiles">, targetType: VrchatTargetType) {
  if (targetType === "vrchat_user" && profile.profileType !== "person") {
    throw claimError("WRONG_PROFILE_TYPE", "person");
  }

  if (targetType === "vrchat_group" && profile.profileType !== "community") {
    throw claimError("WRONG_PROFILE_TYPE", "community");
  }

  // A VRC Linking attestation names a VRChat *account*, so it belongs to a
  // person profile. The caller's lookup already resolves `vrclinking` against
  // `"person"` and throws before reaching here, but stating it locally means the
  // constraint survives someone editing that ternary — otherwise a community
  // attempt would persist a `vrchat_user` asset on a community profile and
  // violate `assetTypeAllowedForProfile`.
  if (targetType === "vrclinking" && profile.profileType !== "person") {
    throw claimError("WRONG_PROFILE_TYPE", "person");
  }
}

/**
 * Audit provenance for a verified proof.
 *
 * One fixed string claimed a proof code was read by the VRChat proof adapter,
 * which is wrong for both other paths now reaching this mutation: VRC Linking
 * never uses the proof code, and collector reads involve no adapter. Support
 * and audit consumers should not have to know that.
 */
export function proofAuditNote(
  targetType: VrchatTargetType,
  evidenceSource: Doc<"profileVerificationAttempts">["evidenceSource"],
): string {
  if (targetType === "vrclinking") {
    return "VRC Linking reported a verified Discord-to-VRChat link for this claimant.";
  }

  return evidenceSource === "vrchat_api"
    ? "The proof code was found on the VRChat target by the collector fleet."
    : "The proof code was found on the VRChat target by the configured proof adapter.";
}

export function createProofCode(): string {
  return `VRDEX-${crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
}
