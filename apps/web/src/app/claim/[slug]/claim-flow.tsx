"use client";

import { useAnalyticsPreferences } from "../../_components/analytics-preferences";
import { useAuth } from "@clerk/nextjs";
import { useAction, useMutation, useQuery } from "convex/react";
import Link from "next/link";
import { usePostHog } from "posthog-js/react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from "react";
import { api } from "@convex-generated-api";
import type { Id } from "../../../../../../convex/_generated/dataModel";
import { ProfileAvatarImage } from "@/components/ui/profile-avatar-image";
import { verifiedVrchatConnections } from "../../account/profile-verification-status";
import { captureProductEvent, type ClaimAnalyticsMethod } from "@/lib/posthog";
import { claimErrorMessage, claimFailureOutcome } from "@/lib/claim-errors";
import { claimJourneyForAction, validClaimJourneyId } from "@/lib/claim-analytics";
import { profileClaimPath } from "@/lib/profile-claim";
import {
  type ClaimMethod,
  type ClaimProfile,
  type Status,
  type ClaimFlowProps,
  type ClaimContext,
  type CollectorCompletion,
  initialClaimMethod,
  claimOptions,
  showClaimOptions,
  defaultClaimMethod,
  claimPaths,
} from "./claim-options";
import { proofFeedback, type SeenProof, proofUpdate } from "./claim-proof";
import { ClaimMethods } from "./claim-methods";
import { ClaimNotices, PendingClaim, ClaimFeedback } from "./claim-status";

// Claim failures arrive as structured ConvexError codes; matching on message
// text no longer works because Convex redacts plain Error messages in
// production. See apps/web/src/lib/claim-errors.ts.
const errorMessage = claimErrorMessage;
const outcomeForError = claimFailureOutcome;

function useClaimData(profile: ClaimProfile, previewContext: ClaimFlowProps["previewContext"]) {
  const queriedContext = useQuery(
    api.profileClaims.getClaimJourneyContext,
    previewContext ? "skip" : { profileSlug: profile.slug },
  );
  const context = previewContext ?? queriedContext;
  const connectionResult = useQuery(
    api.profileConnections.listProfileConnections,
    !previewContext && context?.ownership === "viewer" ? { profileSlug: profile.slug } : "skip",
  );
  const verifiedConnections = previewContext?.verifiedConnections ?? verifiedVrchatConnections(connectionResult);
  const hasVerifiedVrchatConnection = verifiedConnections.length > 0;
  const manageableGuilds = useQuery(
    api.discordVerification.getManageableGuilds,
    previewContext ? "skip" : {},
  );
  const claimPerson = useMutation(api.profileClaims.claimExistingPersonWithDiscord);
  const claimWithVerifiedGuild = useMutation(
    api.profileConnections.claimCommunityWithVerifiedGuild,
  );
  const startVrchatProof = useMutation(api.profileClaims.startVrchatProof);
  const cancelPending = useMutation(api.profileClaims.cancelClaimJourneyPending);
  const verifyDiscord = useAction(api.profileClaims.verifyDiscordCommunityAdminClaim);
  const verifyVrchat = useAction(api.profileClaims.verifyVrchatProofViaAdapter);
  return {
    context, connectionResult, verifiedConnections, hasVerifiedVrchatConnection, manageableGuilds,
    claimPerson, claimWithVerifiedGuild, startVrchatProof, cancelPending, verifyDiscord, verifyVrchat,
  };
}

function pendingJourney(
  context: ClaimContext,
  analyticsJourneyId: string,
  submittedAnalyticsJourneyId: string | null,
  setAnalyticsJourneyId: (value: string) => void,
  setSubmittedAnalyticsJourneyId: (value: string) => void,
) {
  const pendingAnalyticsJourneyId =
    context?.pendingProof?.analyticsJourneyId ??
    context?.pendingClaimRequest?.analyticsJourneyId;
  if (
    validClaimJourneyId(pendingAnalyticsJourneyId) &&
    submittedAnalyticsJourneyId !== pendingAnalyticsJourneyId
  ) {
    // A backend pending row proves this journey was already submitted, even if
    // it settles before this mount's check handler runs.
    setAnalyticsJourneyId(pendingAnalyticsJourneyId);
    setSubmittedAnalyticsJourneyId(pendingAnalyticsJourneyId);
  }
  const currentAnalyticsJourneyId = pendingAnalyticsJourneyId ?? analyticsJourneyId;
  return { pendingAnalyticsJourneyId, currentAnalyticsJourneyId };
}

function observeProof(
  context: ClaimContext,
  seenVerifiedProof: SeenProof | null,
  setSeenVerifiedProof: (seen: SeenProof) => void,
  setCollectorCompletion: (completion: CollectorCompletion) => void,
  setAnalyticsJourneyFinished: (finished: boolean) => void,
) {
  const update = proofUpdate(context, seenVerifiedProof);
  if (!update) return;
  setSeenVerifiedProof(update.seen);
  if (update.proof) {
    setCollectorCompletion({
      completedTarget: update.proof,
      verified: context?.verified === true,
      connectionOnly: update.proof.connectionOnly === true,
      method: update.proof.targetType === "vrclinking" ? "vrclinking" : "vrchat",
      journeyId: update.proof.analyticsJourneyId,
    });
    setAnalyticsJourneyFinished(true);
  }
}

export function ClaimFlow(props: ClaimFlowProps) {
  const { isLoaded, sessionId } = useAuth();
  const analyticsSessionScope = sessionId ?? "signed-out";
  const [scopedJourneys, setScopedJourneys] = useState<{
    current: string;
    reserved: string;
    sessionScope: string;
  } | null>(null);

  if (!isLoaded) return null;

  if (scopedJourneys === null) {
    setScopedJourneys({
      current: props.initialAnalyticsJourneyId,
      reserved: props.reservedAnalyticsJourneyId,
      sessionScope: analyticsSessionScope,
    });
    return null;
  }

  if (scopedJourneys.sessionScope !== analyticsSessionScope) {
    setScopedJourneys({
      current: crypto.randomUUID(),
      reserved: crypto.randomUUID(),
      sessionScope: analyticsSessionScope,
    });
    return null;
  }

  return (
    <ClaimFlowContent
      key={analyticsSessionScope}
      {...props}
      initialAnalyticsJourneyId={scopedJourneys.current}
      reservedAnalyticsJourneyId={scopedJourneys.reserved}
    />
  );
}

export function ClaimFlowContent({
  discordJourneyRestored = false,
  initialAnalyticsJourneyId,
  reservedAnalyticsJourneyId: initialReservedAnalyticsJourneyId,
  discordVerify = null,
  previewContext,
  profile,
  source,
}: ClaimFlowProps) {
  const {
    context, connectionResult, verifiedConnections, hasVerifiedVrchatConnection, manageableGuilds,
    claimPerson, claimWithVerifiedGuild, startVrchatProof, cancelPending, verifyDiscord, verifyVrchat,
  } = useClaimData(profile, previewContext);
  const posthog = usePostHog();
  const { mode: analyticsMode } = useAnalyticsPreferences();
  const [analyticsJourneyId, setAnalyticsJourneyId] = useState(initialAnalyticsJourneyId);
  const [reservedAnalyticsJourneyId, setReservedAnalyticsJourneyId] = useState(
    initialReservedAnalyticsJourneyId,
  );
  const viewedJourneyRef = useRef<string | null>(null);
  const selectedMethodKeysRef = useRef(new Set<string>());
  const [submittedAnalyticsJourneyId, setSubmittedAnalyticsJourneyId] = useState<string | null>(
    null,
  );
  const [analyticsJourneyFinished, setAnalyticsJourneyFinished] = useState(false);
  const [discordReturnJourneyActive, setDiscordReturnJourneyActive] = useState(
    discordJourneyRestored || discordVerify !== null,
  );
  const [selectedMethod, setMethod] = useState(initialClaimMethod(profile, previewContext));
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const statusRef = useRef<HTMLDivElement>(null);
  const completionRef = useRef<HTMLDivElement>(null);
  // A claim can complete without any handler running: the collector resolves a
  // VRChat attempt on its own schedule and the reactive context updates under a
  // user who never clicks again. Tracking completion only in the click handlers
  // therefore dropped the successful claims on the default production path.
  // `undefined` means no snapshot has been observed yet, which is a different
  // thing from `null` ("observed, and this account has no verified proof").
  // Collapsing the two suppressed the announcement for the case that matters
  // most: an account whose *first* collector proof resolves goes null → stamp.
  const [seenVerifiedProof, setSeenVerifiedProof] = useState<SeenProof | null>(null);
  const [activeCollectorCompletion, setCollectorCompletion] = useState<CollectorCompletion | null>(null);
  const options = claimOptions(context, profile);
  const { isVerifiedViewer, canUseClaimJourney } = options;
  const { publicProfilePath, backPath } = claimPaths(profile);
  const method = selectedMethod ?? defaultClaimMethod(context, profile, discordVerify);
  const vrchatTargetType = profile.profileType === "person" ? "vrchat_user" : "vrchat_group";
  const analyticsBrowserRestriction = analyticsMode === "full" ? "on" : analyticsMode === "off" ? "off" : undefined;
  const verifiedGuilds = manageableGuilds ?? [];
  const discordVerifyState = discordVerify;
  const discordVerifyHref = `/api/discord/verify/start?returnTo=${encodeURIComponent(
    profileClaimPath(profile.slug, source),
  )}`;

  const { pendingAnalyticsJourneyId, currentAnalyticsJourneyId } = pendingJourney(
    context, analyticsJourneyId, submittedAnalyticsJourneyId, setAnalyticsJourneyId, setSubmittedAnalyticsJourneyId,
  );
  const nextActionAnalyticsJourneyId = claimJourneyForAction({
    currentJourneyId: analyticsJourneyId,
    pendingJourneyId: pendingAnalyticsJourneyId,
    previousJourneyFinished: analyticsJourneyFinished,
    currentJourneySubmitted: submittedAnalyticsJourneyId === analyticsJourneyId,
    reservedJourneyId: reservedAnalyticsJourneyId,
  });

  const clearAnalyticsJourneySelections = useCallback(() => {
    selectedMethodKeysRef.current.clear();
  }, []);

  const finishAnalyticsJourney = useCallback(() => {
    clearAnalyticsJourneySelections();
    setAnalyticsJourneyFinished(true);
  }, [clearAnalyticsJourneySelections]);

  const beginAnalyticsJourney = useCallback((nextMethod: ClaimMethod) => {
    const journeyId = claimJourneyForAction({
      currentJourneyId: analyticsJourneyId,
      pendingJourneyId: pendingAnalyticsJourneyId,
      previousJourneyFinished: analyticsJourneyFinished,
      currentJourneySubmitted: submittedAnalyticsJourneyId === analyticsJourneyId,
      reservedJourneyId: reservedAnalyticsJourneyId,
      forceRotate: discordReturnJourneyActive && nextMethod !== "discord",
    });
    if (journeyId !== analyticsJourneyId) setAnalyticsJourneyId(journeyId);
    if (journeyId === reservedAnalyticsJourneyId) {
      setReservedAnalyticsJourneyId(crypto.randomUUID());
      setDiscordReturnJourneyActive(false);
    }
    setSubmittedAnalyticsJourneyId(null);
    setAnalyticsJourneyFinished(false);
    return journeyId;
  }, [analyticsJourneyFinished, analyticsJourneyId, discordReturnJourneyActive, pendingAnalyticsJourneyId, reservedAnalyticsJourneyId, submittedAnalyticsJourneyId]);

  const captureJourneyView = useCallback(
    (journeyId: string) => {
      if (isVerifiedViewer) return;
      if (viewedJourneyRef.current === journeyId) return;
      viewedJourneyRef.current = journeyId;
      captureProductEvent(posthog, "claim_journey_viewed", {
        journey_id: journeyId,
        profile_type: profile.profileType,
        source,
      });
    },
    [isVerifiedViewer, posthog, profile.profileType, source],
  );

  const captureMethodSelection = useCallback(
    (journeyId: string, selectedMethod: ClaimMethod) => {
      if (isVerifiedViewer) return;
      const selectionKey = `${journeyId}:${selectedMethod}`;
      if (selectedMethodKeysRef.current.has(selectionKey)) return;
      selectedMethodKeysRef.current.add(selectionKey);
      captureProductEvent(posthog, "claim_method_selected", {
        journey_id: journeyId,
        method: selectedMethod,
        profile_type: profile.profileType,
      });
    },
    [isVerifiedViewer, posthog, profile.profileType],
  );

  function discordVerificationHref(journeyId: string) {
    const destination = new URL(discordVerifyHref, "https://vrdex.invalid");
    destination.searchParams.set("analyticsJourneyId", journeyId);
    destination.searchParams.set("analyticsEntrySource", source);
    if (analyticsMode === "full" || analyticsMode === "off") destination.searchParams.set("analyticsBrowserRestriction", analyticsMode === "full" ? "on" : "off");
    destination.searchParams.set("analyticsProfileType", profile.profileType);
    return `${destination.pathname}${destination.search}`;
  }

  const discordAnalyticsHref = discordVerificationHref(nextActionAnalyticsJourneyId);

  function prepareDiscordVerification(event: MouseEvent<HTMLAnchorElement>) {
    const journeyId = beginAnalyticsJourney("discord");
    captureJourneyView(journeyId);
    captureMethodSelection(journeyId, method);
    event.currentTarget.href = discordVerificationHref(journeyId);
  }

  useEffect(() => {
    if (
      context === undefined ||
      !canUseClaimJourney ||
      isVerifiedViewer ||
      analyticsJourneyFinished ||
      activeCollectorCompletion !== null
    ) return;
    captureJourneyView(currentAnalyticsJourneyId);
  }, [activeCollectorCompletion, analyticsJourneyFinished, canUseClaimJourney, captureJourneyView, context, currentAnalyticsJourneyId, isVerifiedViewer]);

  useEffect(() => {
    if (status.kind === "error") statusRef.current?.focus();
    if (status.kind === "complete" || activeCollectorCompletion !== null) completionRef.current?.focus();
  }, [status, activeCollectorCompletion]);

  observeProof(context, seenVerifiedProof, setSeenVerifiedProof, setCollectorCompletion, setAnalyticsJourneyFinished);

  useEffect(() => {
    if (activeCollectorCompletion === null) {
      return;
    }

    if (activeCollectorCompletion.connectionOnly) {
      // A connection-only proof changed no ownership, so counting it as a
      // completed claim would inflate the funnel with connection additions.
      clearAnalyticsJourneySelections();
      return;
    }

    const journeyId = activeCollectorCompletion.journeyId ?? currentAnalyticsJourneyId;
    captureProductEvent(posthog, "claim_completed", {
      journey_id: journeyId,
      method: activeCollectorCompletion.method,
      outcome: activeCollectorCompletion.verified ? "claimed_verified" : "claimed_unverified",
      profile_type: profile.profileType,
    });
    clearAnalyticsJourneySelections();
  }, [activeCollectorCompletion, clearAnalyticsJourneySelections, currentAnalyticsJourneyId, posthog, profile.profileType]);

  function selectMethod(nextMethod: ClaimMethod) {
    const journeyId = beginAnalyticsJourney(nextMethod);
    captureJourneyView(journeyId);
    setMethod(nextMethod);
    setStatus({ kind: "idle" });
    // The form stays mounted after a collector-resolved completion, so without
    // this the latch from the first proof rejects every later transition: a
    // second proof would keep showing the first result and emit no event.
    setCollectorCompletion(null);
    captureMethodSelection(journeyId, nextMethod);
  }

  async function claimDiscordPerson(journeyId: string) {
    const result = await claimPerson({
      profileSlug: profile.slug,
      analyticsJourneyId: journeyId,
      analyticsEntrySource: source,
      analyticsBrowserRestriction,
    });
    const alreadyOwned = "state" in result && result.state === "already_owned";
    setStatus({
      kind: "complete",
      message: alreadyOwned ? "This profile is already yours." : "Done. This profile is yours to manage.",
      verified: false,
    });
    captureProductEvent(posthog, "claim_completed", {
      journey_id: journeyId,
      method,
      outcome: alreadyOwned ? "already_owned" : "claimed_unverified",
      profile_type: profile.profileType,
    });
    finishAnalyticsJourney();
  }

  async function claimDiscordCommunity(journeyId: string, form: FormData) {
    // Control was already proved during the Discord OAuth round-trip, so
    // claiming is a single step: pair the existing proof with this profile.
    const result = await claimWithVerifiedGuild({
      profileSlug: profile.slug,
      guildId: String(form.get("discordGuildId") ?? ""),
      analyticsJourneyId: journeyId,
      analyticsEntrySource: source,
      analyticsBrowserRestriction,
    });
    // Server control is proved either way. Whether it verifies *this listing*
    // depends on the server already being on record for it, so report what the
    // claim actually produced rather than assuming the stronger outcome.
    const verified = result.claimState === "claimed_verified";
    // A null claim request means the mutation attached the server and changed
    // no ownership — this caller already owned the profile. Counting that as a
    // completed claim inflates the funnel with connection additions.
    const connectionOnly = result.claimRequestId === null;

    setStatus({
      kind: "complete",
      message: connectionOnly
        ? "That server is now connected to this profile."
        : verified
          ? "Verified. This community is yours."
          : "This community is yours. You can manage it now.",
      verified,
    });

    if (!connectionOnly) {
      captureProductEvent(posthog, "claim_completed", {
        journey_id: journeyId,
        method,
        outcome: verified ? "claimed_verified" : "claimed_unverified",
        profile_type: profile.profileType,
      });
    }
    finishAnalyticsJourney();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    let journeyId = beginAnalyticsJourney(method);
    captureJourneyView(journeyId);
    captureMethodSelection(journeyId, method);
    const captureSubmission = () => {
      if (isVerifiedViewer) return;
      setSubmittedAnalyticsJourneyId(journeyId);
      captureProductEvent(posthog, "claim_submitted", {
        journey_id: journeyId,
        method,
        profile_type: profile.profileType,
      });
    };
    setCollectorCompletion(null);
    setStatus({
      kind: "working",
      message:
        method === "vrchat"
          ? "Creating your code…"
          : method === "vrclinking"
            ? "Asking VRCLinking…"
            : "Checking Discord access…",
    });

    try {
      if (method !== "discord") {
        const started = await startVrchatProof({
          profileSlug: profile.slug,
          targetType: method === "vrclinking" ? "vrclinking" : vrchatTargetType,
          targetExternalId: String(form.get("targetExternalId") ?? ""),
          analyticsJourneyId: journeyId,
          analyticsEntrySource: source,
          analyticsBrowserRestriction,
        });
        journeyId = started.analyticsJourneyId;
        setAnalyticsJourneyId(journeyId);
        captureJourneyView(journeyId);
        captureMethodSelection(journeyId, method);
        captureSubmission();
        if (method === "vrclinking") {
          // No code to post: the answer comes from a community's delegated key, so
          // the attempt is opened and consulted in one step rather than handing the
          // claimant something to go and do.
          await checkProof(started.attemptId, "vrclinking", started.analyticsJourneyId);
        } else {
          setStatus({ kind: "notice", message: "Your code is ready. Add it to VRChat below." });
        }
        return;
      }

      captureSubmission();
      if (profile.profileType === "person") {
        await claimDiscordPerson(journeyId);
      } else {
        await claimDiscordCommunity(journeyId, form);
      }
    } catch (error) {
      setStatus({ kind: "error", message: errorMessage(error) });
      captureProductEvent(posthog, "claim_failed", {
        journey_id: journeyId,
        method,
        outcome: outcomeForError(error),
        profile_type: profile.profileType,
      });
    }
  }

  // `proofMethod`, not the `method` state: this runs from the pending panel
  // after a reload, where nothing has been selected, and it settles the same
  // journey whose selected/submitted events already carry a method. Reporting
  // every terminal event as `vrchat` split each VRCLinking journey across two
  // methods and made method-level funnels wrong for both.
  async function checkProof(
    attemptId: Id<"profileVerificationAttempts">,
    proofMethod: ClaimAnalyticsMethod = "vrchat",
    knownJourneyId?: string,
  ) {
    const viaVrclinking = proofMethod === "vrclinking";
    const journeyId =
      knownJourneyId ?? context?.pendingProof?.analyticsJourneyId ?? analyticsJourneyId;
    setAnalyticsJourneyId(journeyId);

    // A different proof may have completed while this one remained pending.
    // An explicit check starts fresh feedback, like submit and start-over.
    setCollectorCompletion(null);
    setStatus({
      kind: "working",
      message: viaVrclinking ? "Asking VRCLinking…" : "Looking for your code…",
    });
    try {
      captureJourneyView(journeyId);
      captureMethodSelection(journeyId, proofMethod);
      const result = await verifyVrchat({ attemptId, analyticsBrowserRestriction });
      const feedback = proofFeedback(result, viaVrclinking, context);
      setStatus(feedback.status);
      if (feedback.outcome) {
        captureProductEvent(posthog, "claim_failed", {
          journey_id: journeyId,
          method: proofMethod,
          outcome: feedback.outcome,
          profile_type: profile.profileType,
        });
      }
      if (feedback.finished) finishAnalyticsJourney();
    } catch (error) {
      setStatus({ kind: "error", message: errorMessage(error) });
      captureProductEvent(posthog, "claim_failed", {
        journey_id: journeyId,
        method: proofMethod,
        outcome: outcomeForError(error),
        profile_type: profile.profileType,
      });
    }
  }

  async function checkDiscord(requestId: Id<"profileClaimRequests">) {
    const journeyId = context?.pendingClaimRequest?.analyticsJourneyId ?? analyticsJourneyId;
    setAnalyticsJourneyId(journeyId);
    setCollectorCompletion(null);
    setStatus({ kind: "working", message: "Checking your Discord server permissions…" });
    try {
      captureJourneyView(journeyId);
      captureMethodSelection(journeyId, "discord");
      const result = await verifyDiscord({ claimRequestId: requestId, analyticsBrowserRestriction });
      if ("claimState" in result) {
        const verified = result.claimState === "claimed_verified";
        setStatus({
          kind: "complete",
          message: verified
            ? "Verified. This community is yours."
            : "This community is yours. You can manage it now.",
          verified,
        });
        captureProductEvent(posthog, "claim_completed", {
          journey_id: journeyId,
          method: "discord",
          outcome: verified ? "claimed_verified" : "claimed_unverified",
          profile_type: profile.profileType,
        });
        finishAnalyticsJourney();
      } else {
        setStatus({
          kind: "error",
          message:
            result.reason === "already_owned"
              ? "Someone else claimed this community while the check was running."
              : result.reason === "not_claimable"
                ? "This listing is no longer available to claim."
                : "We did not find Administrator access for you in that server. Check your role, then start over.",
        });
        if (result.state === "rejected") {
          captureProductEvent(posthog, "claim_failed", {
            journey_id: journeyId,
            method: "discord",
            outcome: "not_verified",
            profile_type: profile.profileType,
          });
          finishAnalyticsJourney();
        }
      }
    } catch (error) {
      setStatus({ kind: "error", message: errorMessage(error) });
      captureProductEvent(posthog, "claim_failed", {
        journey_id: journeyId,
        method: "discord",
        outcome: outcomeForError(error),
        profile_type: profile.profileType,
      });
    }
  }

  async function startOver(pendingType: "claim_request" | "proof") {
    setCollectorCompletion(null);
    setStatus({ kind: "working", message: "Canceling…" });
    try {
      const result = await cancelPending({ profileSlug: profile.slug, pendingType, analyticsBrowserRestriction });

      // Nothing was cancelled, so the collector resolved the proof between the
      // click and this mutation. Say nothing and let the completion observer
      // report the real outcome; "Attempt canceled" would assert something that
      // did not happen.
      if (!result.canceled) {
        setStatus({ kind: "idle" });
        finishAnalyticsJourney();

        return;
      }

      setStatus({ kind: "notice", message: "Canceled. Pick a method to start again." });
      finishAnalyticsJourney();
    } catch (error) {
      setStatus({ kind: "error", message: errorMessage(error) });
    }
  }

  return (
    // The whole page, not the claim section alone. A claim page carries the
    // proof code, the target ids, and — for a draft, opted-out, or suppressed
    // profile — an identity nobody outside the account can see. Blocking one
    // region left the summary aside recording that identity, and the next
    // surface added outside the region would have leaked the same way.
    <div
      className="grid gap-8 py-4 ph-no-capture sm:py-8 lg:grid-cols-[minmax(0,0.72fr)_minmax(0,1.28fr)] lg:gap-12"
      data-ph-no-capture
    >
      <aside className="lg:sticky lg:top-24 lg:self-start">
        <Link className="text-sm text-muted underline underline-offset-4" href={backPath}>
          {profile.hasPublicProfile ? "Back to profile" : "Back to account"}
        </Link>
        <div className="mt-5 rounded-card border border-border bg-surface p-5">
          <ProfileAvatarImage
            alt=""
            appearance={profile.avatarAppearance}
            className="size-16 rounded-card"
            label={profile.displayName}
            src={profile.avatarImageUrl}
          />
          <p className="mt-4 text-xs font-medium uppercase tracking-wide text-muted">
            {profile.profileType}
          </p>
          <h2 className="mt-1 break-words text-2xl font-semibold">{profile.displayName}</h2>
          {profile.hasPublicProfile ? (
            <p className="mt-2 text-sm text-muted">vrdex.net{publicProfilePath}</p>
          ) : null}
        </div>
      </aside>

      <section aria-labelledby="claim-heading">
        <h1 className="text-3xl font-semibold sm:text-4xl" id="claim-heading">
          Claim {profile.displayName}
        </h1>

        <ClaimNotices
          profile={profile}
          source={source}
          context={context}
          options={options}
          status={status}
          verifiedConnections={verifiedConnections}
          activeCollectorCompletion={activeCollectorCompletion}
          completionRef={completionRef}
        />

        {showClaimOptions(context, options, !!previewContext, connectionResult === undefined, status) ? (
          <PendingClaim
            context={context}
            options={options}
            status={status}
            checkProof={checkProof}
            checkDiscord={checkDiscord}
            startOver={startOver}
          >
            <ClaimMethods
              options={options}
              profile={profile}
              method={method}
              status={status}
              hasVerifiedVrchatConnection={hasVerifiedVrchatConnection}
              verifiedGuilds={verifiedGuilds}
              discordAnalyticsHref={discordAnalyticsHref}
              discordVerifyState={discordVerifyState}
              prepareDiscordVerification={prepareDiscordVerification}
              selectMethod={selectMethod}
              submit={submit}
            />
          </PendingClaim>
        ) : null}

        <ClaimFeedback status={status} statusRef={statusRef} activeCollectorCompletion={activeCollectorCompletion} />

        {/* Was a `mailto:`, which asked for none of the identifiers any of these
            three need and required a mail client, on a headset. No `?topic=`:
            this sentence offers three, so preselecting any one of them files
            the other two under the wrong heading. The form opens unchosen and
            asks. */}
        <p className="mt-8 border-t border-border pt-5 text-sm leading-6 text-muted">
          Transferring, recovering, or disputing ownership?{" "}
          <Link className="underline underline-offset-4" href="/support">
            Contact support
          </Link>
          .
        </p>
      </section>
    </div>
  );
}
