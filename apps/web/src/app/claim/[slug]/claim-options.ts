import type { FunctionReturnType } from "convex/server";
import { api } from "@convex-generated-api";
import type { PublicVerifiedConnection } from "@vrdex/api-contracts";
import type { AvatarAppearance } from "@/lib/avatar-appearance";
import { type ClaimAnalyticsMethod } from "@/lib/posthog";
import { ownerProfileDestinationPath, type ClaimEntrySource, type DiscordVerifyStatus } from "@/lib/profile-claim";

type ProfileType = "person" | "community";
/**
 * `vrclinking` is person-only: it attests that the claimant's Discord identity
 * is linked to the VRChat account being claimed, which is a statement about a
 * person rather than about a community. `requireCompatibleProofTarget` enforces
 * the same rule server-side.
 */
export type ClaimMethod = "discord" | "vrchat" | "vrclinking";
export type ClaimProfile = {
  avatarImageUrl?: string;
  avatarAppearance?: AvatarAppearance;
  displayName: string;
  hasPublicProfile: boolean;
  profileId?: string;
  profileType: ProfileType;
  slug: string;
};
export type CompletedTarget = {
  targetType: "vrclinking" | "vrchat_user" | "vrchat_group";
  targetExternalId: string;
  at?: number;
};

export type Status =
  | { kind: "idle" }
  | { kind: "working"; message: string }
  | { kind: "notice"; message: string }
  | { kind: "error"; message: string }
  | { kind: "complete"; message: string; verified: boolean; completedTarget?: CompletedTarget };

export type ClaimFlowProps = {
  discordJourneyRestored?: boolean;
  initialAnalyticsJourneyId: string;
  reservedAnalyticsJourneyId: string;
  discordVerify?: DiscordVerifyStatus;
  previewContext?: {
    verifiedConnections?: PublicVerifiedConnection[];
    viewerContextKey?: string | null;
    emailVerified: boolean;
    hasDiscord: boolean;
    vrclinkingConfigured?: boolean;
    ownership: "available" | "viewer" | "other";
    verified: boolean;
    pendingClaimRequest: null;
    pendingProof: NonNullable<FunctionReturnType<typeof api.profileClaims.getClaimJourneyContext>>["pendingProof"];
    lastVerifiedProof?: {
      at: number;
      connectionOnly: boolean;
      targetType: "vrclinking" | "vrchat_user" | "vrchat_group";
      targetExternalId: string;
      analyticsJourneyId?: string;
    } | null;
  };
  profile: ClaimProfile;
  source: ClaimEntrySource;
};

export type ClaimContext =
  | ClaimFlowProps["previewContext"]
  | FunctionReturnType<typeof api.profileClaims.getClaimJourneyContext>;

export type CollectorCompletion = {
  verified: boolean;
  connectionOnly: boolean;
  method: ClaimAnalyticsMethod;
  journeyId?: string;
  completedTarget: CompletedTarget;
};

export function initialClaimMethod(
  profile: ClaimProfile,
  preview: ClaimFlowProps["previewContext"],
): ClaimMethod | null {
  if (!preview) return null;
  return profile.profileType === "community" ? "discord" : "vrchat";
}

function viewerOptions(context: ClaimContext, profile: ClaimProfile) {
  const isUnverifiedViewer = context?.ownership === "viewer" && !context.verified;
  // A verified owner still needs this journey: it is the only surface that
  // creates a control proof, and `/account/connections` sends them here to make
  // one for a second VRChat group or account. Excluding them left that
  // instruction pointing at a page that rendered nothing but "already managed".
  const isVerifiedViewer = context?.ownership === "viewer" && context.verified;
  // The existing-owner upgrade branch renders VRChat and, when configured,
  // VRCLinking — never the Discord quick-claim, which has nothing to offer
  // someone who already owns the profile. The card grid below keys off the same
  // condition, so it also decides whether a Discord affordance is reachable.
  const isOwnerUpgradeBranch = (isUnverifiedViewer || isVerifiedViewer) && profile.profileType === "person";
  const canUseClaimJourney = context?.ownership === "available" || isUnverifiedViewer || isVerifiedViewer;
  return { isVerifiedViewer, isUnverifiedViewer, isOwnerUpgradeBranch, canUseClaimJourney };
}

export function claimOptions(context: ClaimContext, profile: ClaimProfile) {
  // Only the person quick-claim needs Discord as a linked sign-in provider.
  // The community path claims against a control proof recorded by the
  // purpose-scoped OAuth round-trip, which a Google or email/password account
  // can complete just as well — gating it on `hasDiscord` let such a user
  // verify a server, see it in the picker, and then be unable to submit.
  const discordNeedsLinkedAccount = profile.profileType === "person";
  const discordMethodBlocked = discordNeedsLinkedAccount && !context?.hasDiscord;
  // VRCLinking answers from the claimant's Discord identity, so a linked
  // Discord account is not optional here the way it is for the community path.
  const vrclinkingMethodBlocked = !context?.hasDiscord;
  // Hidden, not disabled, where the deployment has no adapter: a disabled card
  // reads as "you are missing something" when the answer is that this
  // environment cannot consult VRCLinking at all.
  const vrclinkingAvailable = profile.profileType === "person" && context?.vrclinkingConfigured === true;
  return {
    ...viewerOptions(context, profile),
    discordMethodBlocked,
    vrclinkingMethodBlocked,
    vrclinkingAvailable,
  };
}

export type ClaimOptions = ReturnType<typeof claimOptions>;

export function defaultClaimMethod(
  context: ClaimContext,
  profile: ClaimProfile,
  discordVerify: DiscordVerifyStatus,
): ClaimMethod {
  // The OAuth round-trip remounts this component with no selection, so the
  // fallback is what an owner returning from Discord verification lands on. An
  // existing unverified owner picked Discord to get here; dropping them back on
  // the VRChat proof hides the server picker they just verified a server for.
  return profile.profileType === "community" &&
    (context?.ownership === "available" || discordVerify === "verified")
    ? "discord"
    : "vrchat";
}

export function claimPaths(profile: ClaimProfile) {
  const publicProfilePath = `/${profile.slug}`;
  const backPath = ownerProfileDestinationPath(profile, "/account");
  const appearancePath = profile.profileId
    ? `/account/appearance?profileId=${encodeURIComponent(profile.profileId)}`
    : "/account/appearance";
  const completionPath = ownerProfileDestinationPath(profile, appearancePath);
  return { publicProfilePath, backPath, appearancePath, completionPath };
}

export function showClaimOptions(
  context: ClaimContext,
  options: ClaimOptions,
  preview: boolean,
  loadingConnections: boolean,
  status: Status,
): context is NonNullable<ClaimContext> {
  return !!(
    options.canUseClaimJourney &&
    context?.emailVerified &&
    status.kind !== "complete" &&
    !(options.isUnverifiedViewer && !preview && loadingConnections)
  );
}
