import Link from "next/link";
import { BadgeCheck } from "lucide-react";
import type { Id } from "../../../../../../convex/_generated/dataModel";
import { buttonVariants, Button } from "@/components/ui/button";
import { CopyValueRow } from "@/components/ui/copy-value-row";
import { ViewerLocalEventDateTime } from "../../_components/viewer-local-event-times";
import { Notice } from "@/components/ui/notice";
import type { PublicVerifiedConnection } from "@vrdex/api-contracts";
import { ProfileVerificationStatus } from "../../account/profile-verification-status";
import { type ClaimAnalyticsMethod } from "@/lib/posthog";
import { cn } from "@/lib/cn";
import { profileClaimPath, type ClaimEntrySource } from "@/lib/profile-claim";
import {
  type ClaimProfile,
  type Status,
  type ClaimContext,
  type CollectorCompletion,
  type ClaimOptions,
  claimPaths,
} from "./claim-options";
import { verifiedTargetMessage, completedConnection } from "./claim-proof";

function completionMessage(status: Status, activeCollectorCompletion: CollectorCompletion | null) {
  if (status.kind === "complete") return status.message;
  if (activeCollectorCompletion) return verifiedTargetMessage(activeCollectorCompletion.completedTarget);
  return "You already manage this profile.";
}

type ClaimNoticesProps = {
  profile: ClaimProfile;
  source: ClaimEntrySource;
  context: ClaimContext;
  options: ClaimOptions;
  status: Status;
  verifiedConnections: PublicVerifiedConnection[];
  activeCollectorCompletion: CollectorCompletion | null;
  completionRef: React.Ref<HTMLDivElement>;
};

function ClaimSuccess({
  profile,
  options,
  status,
  completionRef,
  activeCollectorCompletion,
  verifiedConnections,
}: ClaimNoticesProps) {
  if (!options.isVerifiedViewer && status.kind !== "complete" && activeCollectorCompletion === null) return null;
  const { completionPath, appearancePath } = claimPaths(profile);
  const completionConnection = completedConnection(status, activeCollectorCompletion, verifiedConnections);
  return (
    <div aria-live="polite" className="outline-none" ref={completionRef} role="status" tabIndex={-1}>
      <Notice className="mt-8" variant="success">
        <div className="flex gap-3">
          <BadgeCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
          <div>
            <p className="font-semibold">{completionMessage(status, activeCollectorCompletion)}</p>
            {completionConnection ? (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <ProfileVerificationStatus
                  slug={profile.slug}
                  connections={[completionConnection]}
                  showVerifyAction={false}
                />
              </div>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              <Link className={buttonVariants({ variant: "primary" })} href={completionPath}>
                {profile.hasPublicProfile ? "View profile" : "Manage profile"}
              </Link>
              {profile.hasPublicProfile ? (
                <Link className={buttonVariants({ variant: "secondary" })} href={appearancePath}>
                  Edit appearance
                </Link>
              ) : null}
            </div>
          </div>
        </div>
      </Notice>
    </div>
  );
}

function OwnerNotices({
  profile,
  context,
  options,
  status,
  verifiedConnections,
  activeCollectorCompletion,
}: ClaimNoticesProps) {
  const { isVerifiedViewer, isUnverifiedViewer, canUseClaimJourney } = options;
  return (
    <>
      {context?.ownership === "other" ? (
        <Notice className="mt-8" variant="warning">
          <p className="font-semibold">This profile already has an owner.</p>
          <p className="mt-1">
            If ownership changed or this looks wrong, contact support rather than creating another claim.
          </p>
        </Notice>
      ) : null}
      {isUnverifiedViewer && status.kind !== "complete" && activeCollectorCompletion === null ? (
        <Notice className="mt-8">
          <p className="font-semibold">You already manage this profile.</p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <ProfileVerificationStatus
              slug={profile.slug}
              connections={verifiedConnections}
              showVerifyAction={false}
            />
          </div>
        </Notice>
      ) : null}
      {isVerifiedViewer && status.kind !== "complete" ? (
        <Notice className="mt-8">
          <p className="font-semibold">Adding another connection?</p>
          <p className="mt-1">
            This profile is already verified. Proving control of another server, group, or account below adds it to
            the list you can connect from your account page.
          </p>
        </Notice>
      ) : null}
      {canUseClaimJourney && !context?.emailVerified ? (
        <Notice className="mt-8" variant="warning">
          Verify your email before claiming. This protects profile ownership and recovery.
        </Notice>
      ) : null}
    </>
  );
}

export function ClaimNotices(props: ClaimNoticesProps) {
  const { context, profile, source } = props;
  return (
    <>
      {context === undefined ? <p className="mt-8 text-sm text-muted">Loading claim options…</p> : null}
      {context?.ownership === "signed_out" ? (
        <Notice className="mt-8" variant="warning">
          <p className="font-semibold">Sign in to continue this claim.</p>
          <Link
            className={cn(buttonVariants({ variant: "primary" }), "mt-4")}
            href={`/sign-in?returnTo=${encodeURIComponent(profileClaimPath(profile.slug, source))}`}
          >
            Sign in
          </Link>
        </Notice>
      ) : null}
      <ClaimSuccess {...props} />
      <OwnerNotices {...props} />
    </>
  );
}

type PendingClaimProps = {
  children: React.ReactNode;
  context: NonNullable<ClaimContext>;
  options: ClaimOptions;
  status: Status;
  checkProof: (id: Id<"profileVerificationAttempts">, method?: ClaimAnalyticsMethod) => Promise<void>;
  checkDiscord: (requestId: Id<"profileClaimRequests">) => Promise<void>;
  startOver: (pendingType: "claim_request" | "proof") => Promise<void>;
};

function PendingProof({
  proof,
  status,
  checkProof,
  startOver,
}: PendingClaimProps & { proof: NonNullable<NonNullable<ClaimContext>["pendingProof"]> }) {
  if (proof.targetType === "vrclinking") {
    // No proof code to show: this attempt is answered by a delegated
    // credential, not by something the claimant posts. Showing the
    // code panel would hand them a task that does nothing.
    return (
      <div className="mt-8 rounded-card border border-border bg-surface p-5">
        <h2 className="text-xl font-semibold">Waiting on VRCLinking</h2>
        <p className="mt-2 text-sm leading-6 text-muted">
          No community that has delegated a credential reported your Discord account as linked to this VRChat
          account yet. If you have just linked it, check again in a minute.
        </p>
        <p className="mt-2 break-all text-sm text-muted">{proof.targetExternalId}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            disabled={status.kind === "working"}
            variant="primary"
            onClick={() => void checkProof(proof.id, "vrclinking")}
          >
            Check again
          </Button>
          <Button disabled={status.kind === "working"} variant="ghost" onClick={() => void startOver("proof")}>
            Start over
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="mt-8 rounded-card border border-border bg-surface p-5">
      <h2 className="text-xl font-semibold">
        Add this code to your VRChat {proof.targetType === "vrchat_group" ? "group" : "profile"}
      </h2>
      <p className="mt-2 text-sm leading-6 text-muted">
        {proof.targetType === "vrchat_group"
          ? "Paste it anywhere in the group’s description and save, then check below. Once we find it you can take it back out."
          : "Paste it anywhere in your profile bio and save, then check below. Once we find it you can take it back out."}
      </p>
      <CopyValueRow className="mt-4" label="Proof code" value={proof.proofCode} />
      <dl className="mt-4 grid gap-1 text-sm text-muted">
        <div className="flex flex-wrap gap-x-2">
          <dt>{proof.targetType === "vrchat_group" ? "Group" : "Account"}</dt>
          <dd className="break-all text-foreground">{proof.targetExternalId}</dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt>Code expires</dt>
          <dd className="text-foreground">
            <ViewerLocalEventDateTime timestamp={proof.expiresAt} />
          </dd>
        </div>
      </dl>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button disabled={status.kind === "working"} variant="primary" onClick={() => void checkProof(proof.id)}>
          I&apos;ve added it - check now
        </Button>
        <Button disabled={status.kind === "working"} variant="ghost" onClick={() => void startOver("proof")}>
          Start over
        </Button>
      </div>
    </div>
  );
}

export function PendingClaim(props: PendingClaimProps) {
  const { context, status, options, startOver, checkDiscord, children } = props;
  if (context.pendingProof && !context.pendingProof.expired) {
    return <PendingProof {...props} proof={context.pendingProof} />;
  }
  if (context.pendingClaimRequest && !options.isUnverifiedViewer && !options.isVerifiedViewer) {
    return (
      <div className="mt-8 rounded-card border border-border bg-surface p-5">
        <h2 className="text-xl font-semibold">One more step</h2>
        <p className="mt-2 text-sm leading-6 text-muted">
          We will check that your Discord account has Administrator in that server.
        </p>
        {context.pendingClaimRequest.discordGuildId ? (
          <p className="mt-2 break-all text-sm text-muted">
            Server ID: {context.pendingClaimRequest.discordGuildId}
          </p>
        ) : null}
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            disabled={status.kind === "working"}
            variant="primary"
            onClick={() => void checkDiscord(context.pendingClaimRequest!.id)}
          >
            Check Discord access
          </Button>
          <Button
            disabled={status.kind === "working"}
            variant="ghost"
            onClick={() => void startOver("claim_request")}
          >
            Start over
          </Button>
        </div>
      </div>
    );
  }
  return children;
}

export function ClaimFeedback({
  status,
  statusRef,
  activeCollectorCompletion,
}: {
  status: Status;
  statusRef: React.Ref<HTMLDivElement>;
  activeCollectorCompletion: CollectorCompletion | null;
}) {
  return (
    <div aria-live="polite" className="mt-5 outline-none" ref={statusRef} tabIndex={-1}>
      {activeCollectorCompletion === null && (status.kind === "working" || status.kind === "notice") ? (
        <p className="text-sm text-muted">{status.message}</p>
      ) : null}
      {activeCollectorCompletion === null && status.kind === "error" ? (
        <Notice variant="error">{status.message}</Notice>
      ) : null}
    </div>
  );
}
