import type { FunctionReturnType } from "convex/server";
import Link from "next/link";
import { type FormEvent, type MouseEvent } from "react";
import { Building2, Link2, ShieldCheck, UserRound } from "lucide-react";
import { api } from "@convex-generated-api";
import { buttonVariants, Button } from "@/components/ui/button";
import { Field, FieldText, Input, Select } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { cn } from "@/lib/cn";
import { type DiscordVerifyStatus } from "@/lib/profile-claim";
import { type ClaimMethod, type ClaimProfile, type Status, type ClaimOptions } from "./claim-options";

function MethodCard({
  active,
  children,
  disabled,
  title,
  onClick,
}: {
  active: boolean;
  children: React.ReactNode;
  disabled?: boolean;
  title: string;
  onClick: () => void;
}) {
  return (
    <button
      aria-disabled={disabled || undefined}
      aria-pressed={active}
      className={cn(
        "min-h-28 rounded-card border p-4 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus",
        active ? "border-accent bg-accent/8" : "border-border bg-surface hover:border-border-strong",
        disabled ? "cursor-not-allowed opacity-55" : undefined,
      )}
      type="button"
      onClick={() => {
        if (!disabled) onClick();
      }}
    >
      <span className="block font-semibold">{title}</span>
      <span className="mt-2 block text-sm leading-6 text-muted">{children}</span>
    </button>
  );
}

const CONTROL_LEVEL_LABELS: Record<string, string> = {
  owner: "Owner",
  administrator: "Administrator",
  manager: "Manage Server",
  self: "You",
};

type ClaimMethodProps = {
  options: ClaimOptions;
  profile: ClaimProfile;
  method: ClaimMethod;
  status: Status;
  hasVerifiedVrchatConnection: boolean;
  verifiedGuilds: NonNullable<FunctionReturnType<typeof api.discordVerification.getManageableGuilds>>;
  discordAnalyticsHref: string;
  discordVerifyState: DiscordVerifyStatus;
  prepareDiscordVerification: (event: MouseEvent<HTMLAnchorElement>) => void;
  selectMethod: (nextMethod: ClaimMethod) => void;
  submit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
};

function DiscordMethodCard({
  method,
  profile,
  selectMethod,
  discordMethodBlocked,
}: {
  method: ClaimMethod;
  profile: ClaimProfile;
  selectMethod: (nextMethod: ClaimMethod) => void;
  discordMethodBlocked: boolean;
}) {
  return (
    <MethodCard
      active={method === "discord"}
      disabled={discordMethodBlocked}
      title={profile.profileType === "person" ? "Use linked Discord" : "Verify Discord admin"}
      onClick={() => {
        if (!discordMethodBlocked) selectMethod("discord");
      }}
    >
      {profile.profileType === "person" ? (
        <UserRound aria-hidden="true" className="mb-2 size-5 text-accent" />
      ) : (
        <Building2 aria-hidden="true" className="mb-2 size-5 text-accent" />
      )}
      {profile.profileType === "person"
        ? "Quick access with your linked Discord. Claims the profile, but does not prove it is you."
        : "Confirm you own or manage the community’s Discord server. Gives you ownership."}
      {discordMethodBlocked ? " Verify your Discord account first." : ""}
    </MethodCard>
  );
}

function MethodGrid({ method, profile, selectMethod, options }: ClaimMethodProps) {
  const { discordMethodBlocked, vrclinkingMethodBlocked, isOwnerUpgradeBranch, vrclinkingAvailable } = options;
  const vrchatMethodCard = (
    <MethodCard active={method === "vrchat"} title="Verify with VRChat" onClick={() => selectMethod("vrchat")}>
      <ShieldCheck aria-hidden="true" className="mb-2 size-5 text-accent" />
      Post a one-time code on your VRChat {profile.profileType === "person" ? "profile" : "group"}. Gives you
      ownership.
    </MethodCard>
  );
  const vrclinkingMethodCard = (
    <MethodCard
      active={method === "vrclinking"}
      disabled={vrclinkingMethodBlocked}
      title="Use VRCLinking"
      onClick={() => {
        if (!vrclinkingMethodBlocked) selectMethod("vrclinking");
      }}
    >
      <Link2 aria-hidden="true" className="mb-2 size-5 text-accent" />
      Ask a community that already links your Discord and VRChat accounts, instead of posting a code. Gives you
      ownership.
      {vrclinkingMethodBlocked ? " Verify your Discord account first." : ""}
    </MethodCard>
  );
  const discordMethodCard = (
    <DiscordMethodCard
      method={method}
      profile={profile}
      selectMethod={selectMethod}
      discordMethodBlocked={discordMethodBlocked}
    />
  );

  return (
    <div
      className={cn(
        "mt-4 grid gap-3",
        isOwnerUpgradeBranch && !vrclinkingAvailable ? undefined : "sm:grid-cols-2",
      )}
    >
      {isOwnerUpgradeBranch ? (
        <>
          {vrchatMethodCard}
          {vrclinkingAvailable ? vrclinkingMethodCard : null}
        </>
      ) : (
        <>
          {profile.profileType === "person" ? vrchatMethodCard : discordMethodCard}
          {profile.profileType === "person" ? discordMethodCard : vrchatMethodCard}
          {vrclinkingAvailable ? vrclinkingMethodCard : null}
        </>
      )}
    </div>
  );
}

function MethodChoices(props: ClaimMethodProps) {
  const {
    options,
    hasVerifiedVrchatConnection,
    profile,
    discordAnalyticsHref,
    discordVerifyState,
    prepareDiscordVerification,
  } = props;
  const {
    discordMethodBlocked,
    vrclinkingMethodBlocked,
    isOwnerUpgradeBranch,
    vrclinkingAvailable,
    isVerifiedViewer,
    isUnverifiedViewer,
  } = options;
  return (
    <fieldset>
      <legend className="text-xl font-semibold">
        {isVerifiedViewer || hasVerifiedVrchatConnection
          ? "Prove control of another server, group, or account"
          : isUnverifiedViewer
            ? profile.profileType === "person"
              ? "Verify this profile with VRChat"
              : "Verify this community"
            : "Choose how to confirm ownership"}
      </legend>
      {/* An unverified community owner (created through the no-match
          path) can upgrade to verified by proving Discord server
          control, so both methods must stay reachable for them. For
          an existing person owner the Discord claim is the one
          method with nothing to offer — it would just report the
          ownership they already hold — while VRChat and VRCLinking
          both prove control and both count as an upgrade. Leaving
          VRCLinking out of this branch stranded exactly the owners
          the quick-claim path creates unverified. */}
      <MethodGrid {...props} />
      {/* Points at the purpose-scoped round-trip, not `/account`.
          `hasDiscord` is a VRDex verification watermark now, and the
          only thing that writes one is this OAuth flow. `/account`
          opens Clerk's profile, where linking Discord as a sign-in
          method writes nothing VRDex reads — so sending a blocked
          claimant there left them looping: link Discord, come back,
          still blocked, no other affordance on the page.

          Each term is gated on its card actually being rendered.
          The owner-upgrade branch omits the Discord card entirely,
          so `discordMethodBlocked` alone would offer verification
          that unlocks nothing visible — which is what happens for an
          existing owner wherever VRCLinking is unconfigured, the
          repository default. */}
      {(!isOwnerUpgradeBranch && discordMethodBlocked) || (vrclinkingAvailable && vrclinkingMethodBlocked) ? (
        <Link
          className={cn(buttonVariants({ variant: "secondary" }), "mt-3")}
          href={discordAnalyticsHref}
          onClick={prepareDiscordVerification}
        >
          {discordVerifyState === "verified" ? "Check Discord again" : "Verify with Discord"}
        </Link>
      ) : null}
    </fieldset>
  );
}

function DiscordGuildField({
  verifiedGuilds,
  discordAnalyticsHref,
  discordVerifyState,
  prepareDiscordVerification,
}: ClaimMethodProps) {
  return verifiedGuilds.length > 0 ? (
    <Field>
      Discord server
      <Select name="discordGuildId" required>
        {verifiedGuilds.map((guild) => (
          <option key={guild.guildId} value={guild.guildId}>
            {guild.guildName ?? guild.guildId} ({CONTROL_LEVEL_LABELS[guild.controlLevel]})
          </option>
        ))}
      </Select>
      <FieldText>
        Only servers you own or administer appear here. VRDex reads your server list and permissions once, then
        discards the access token. It never reads message content.
      </FieldText>
    </Field>
  ) : (
    <Notice>
      <p className="font-semibold">Verify your Discord servers first.</p>
      <p className="mt-1">
        VRDex checks which servers you own, administer, or manage. You will return here to finish the claim.
      </p>
      <Link
        className={cn(buttonVariants({ variant: "primary" }), "mt-4")}
        href={discordAnalyticsHref}
        onClick={prepareDiscordVerification}
      >
        {discordVerifyState === "verified" ? "Check Discord servers again" : "Verify with Discord"}
      </Link>
      {discordVerifyState === "verified" ? (
        <p className="mt-3 text-sm">Discord did not report any server you own, administer, or manage.</p>
      ) : null}
      {discordVerifyState === "failed" || discordVerifyState === "unavailable" ? (
        <p className="mt-3 text-sm">That check could not finish. Nothing changed; try again.</p>
      ) : null}
    </Notice>
  );
}

function ClaimTarget(props: ClaimMethodProps) {
  const { method, profile } = props;
  if (method === "vrclinking") {
    return (
      <Field>
        VRChat profile URL or user ID
        <Input
          autoComplete="off"
          name="targetExternalId"
          placeholder="https://vrchat.com/home/user/usr_…"
          required
        />
        <FieldText>
          VRDex asks the communities that have delegated a VRCLinking credential whether your Discord account is
          linked to this VRChat account and verified. It receives a yes or no and which server answered, nothing
          else.
        </FieldText>
      </Field>
    );
  }
  if (method === "vrchat") {
    return (
      <Field>
        {profile.profileType === "person" ? "VRChat profile URL or user ID" : "VRChat group URL or group ID"}
        <Input
          autoComplete="off"
          name="targetExternalId"
          placeholder={
            profile.profileType === "person"
              ? "https://vrchat.com/home/user/usr_…"
              : "https://vrchat.com/home/group/grp_…"
          }
          required
        />
        <FieldText>We only use this to look for your code.</FieldText>
      </Field>
    );
  }
  if (profile.profileType === "community") return <DiscordGuildField {...props} />;
  return (
    <Notice>
      This grants profile controls using your linked Discord account. It does not add a verified-owner badge.
    </Notice>
  );
}

function ClaimSubmitButton({ method, options, profile, status, verifiedGuilds }: ClaimMethodProps) {
  const { discordMethodBlocked, vrclinkingMethodBlocked } = options;
  if (method === "discord" && profile.profileType === "community" && verifiedGuilds.length === 0) return null;
  return (
    <Button
      className="mt-5"
      disabled={
        status.kind === "working" ||
        (method === "discord" && discordMethodBlocked) ||
        (method === "vrclinking" && vrclinkingMethodBlocked)
      }
      size="lg"
      type="submit"
      variant="primary"
    >
      {method === "vrclinking"
        ? "Check VRCLinking"
        : method === "vrchat"
          ? "Create proof code"
          : profile.profileType === "community"
            ? "Claim with this server"
            : "Claim with Discord"}
    </Button>
  );
}

export function ClaimMethods(props: ClaimMethodProps) {
  return (
    <form className="mt-8" onSubmit={props.submit}>
      <MethodChoices {...props} />
      <div className="mt-6 border-t border-border pt-6">
        <ClaimTarget {...props} />
        <ClaimSubmitButton {...props} />
      </div>
    </form>
  );
}
