"use client";

import Link from "next/link";
import { Component, type ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Card, SectionTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { cn } from "@/lib/cn";
import { type TelemetryDashboardData, formatTime } from "./telemetry-data";
import { useTelemetryDashboard, type TelemetryState } from "./use-telemetry-dashboard";
import { TelemetrySummary, TelemetryCharts } from "./telemetry-charts";
import { TelemetryHistory } from "./telemetry-history";
import { EventAssociations } from "./event-associations";

export type { TelemetryDashboardData } from "./telemetry-data";

function CollectionNotices({ data, message }: { data: TelemetryDashboardData; message: string | null }) {
  return (
    <>
      {message ? <Notice>{message}</Notice> : null}
      {data.integration.freshness === "stale" ? (
        <Notice variant="warning">
          Collection is stale. Missing time remains a gap and is not reported as zero attendance.
        </Notice>
      ) : null}
      {data.integration.state === "awaiting_approval" ? (
        <Notice variant="warning">
          Approve the VRDex bot&apos;s join request in VRChat to begin collection.
        </Notice>
      ) : null}
      {data.integration.state === "awaiting_invite" ? (
        <Notice variant="warning">
          Invite the VRDex bot {data.integration.collector?.vrchatUserId ?? "shown below"} to this VRChat group.
        </Notice>
      ) : null}
      {data.integration.state === "auth_required" ? (
        <Notice variant="warning">
          Collection is stopped while a VRDex operator reconnects the VRDex bot.
        </Notice>
      ) : null}
      {data.integration.state === "degraded" ? (
        <Notice variant="warning">
          Collection is retrying with backoff. Coverage remains marked as degraded until a successful poll.
        </Notice>
      ) : null}
      {data.integration.state === "disconnecting" ? (
        <Notice>Collection and public stats are off. The VRDex bot is leaving the VRChat group.</Notice>
      ) : null}
    </>
  );
}

function CommunityTelemetryDashboardContent({
  communitySlug,
  fixtureData,
  canManageIntegrations = false,
  canManageEvents = false,
}: {
  communitySlug: string;
  fixtureData?: TelemetryDashboardData;
  canManageIntegrations?: boolean;
  canManageEvents?: boolean;
}) {
  const state = useTelemetryDashboard(communitySlug, fixtureData);

  const { isAuthenticated, isAuthLoading, data, mounted } = state;

  if (!fixtureData && !isAuthLoading && !isAuthenticated) {
    return <CommunityTelemetryAccessNotice kind="signed-out" />;
  }
  if (!mounted || isAuthLoading || data === undefined) return <Notice>Loading telemetry…</Notice>;
  if (data === null)
    return (
      <div className="grid gap-5">
        <h1 className="text-3xl font-semibold">Home</h1>
        <Notice>No telemetry yet.</Notice>
        {canManageIntegrations ? (
          <Link
            className={buttonVariants()}
            href={`/account/communities/${encodeURIComponent(communitySlug)}/connection`}
          >
            Group connection
          </Link>
        ) : null}
      </div>
    );

  return <TelemetryOutput state={state} data={data} canManageEvents={canManageEvents} />;
}

function TelemetryOutput({
  state,
  data,
  canManageEvents,
}: {
  state: TelemetryState;
  data: TelemetryDashboardData;
  canManageEvents: boolean;
}) {
  const { message, rangeHours, setRangeHours } = state;

  const canRead = (category: string) => data.readableCategories?.includes(category) ?? true;

  // Owner-only operational data end to end: the collector service-account
  // identity, VRChat group and world ids, instance session ids, and per-session
  // population. `maskAllInputs` covers input values, not rendered text, so with
  // replay on every route this whole surface is blocked from capture rather
  // than masked field by field — nothing here is worth recording.
  return (
    <div className="grid gap-8 ph-no-capture" data-ph-no-capture>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="mt-1 text-4xl font-semibold tracking-tight">Home</h1>
          <p className="mt-3 text-sm text-muted">
            Last observed {formatTime(data.integration.lastSuccessfulObservationAt)}
          </p>
        </div>
        <div className="flex gap-2">
          <Link className={buttonVariants({ variant: "secondary" })} href={`/${data.community.slug}`}>
            Public profile
          </Link>
          <Select
            aria-label="Chart range"
            onChange={(event) => setRangeHours(Number(event.target.value))}
            value={rangeHours}
          >
            <option value={24}>24 hours</option>
            <option value={168}>7 days</option>
            <option value={720}>30 days</option>
          </Select>
        </div>
      </div>

      <CollectionNotices data={data} message={message} />

      <TelemetrySummary data={data} canRead={canRead} />

      <TelemetryCharts charts={state.charts} canRead={canRead} />

      <TelemetryHistory data={data} inspection={state.inspection} canRead={canRead} />

      {canRead("event_recaps") && canManageEvents ? (
        <EventAssociations data={data} association={state.association} />
      ) : null}
    </div>
  );
}

export function CommunityTelemetryAccessNotice({ kind }: { kind: "forbidden" | "signed-out" | "unavailable" }) {
  if (kind === "signed-out") {
    return (
      <Card padding="lg" surface="strong">
        <SectionTitle>Sign in to view telemetry</SectionTitle>
        <p className="mt-3 text-sm leading-7 text-muted">
          This private dashboard is available to authorized community staff.
        </p>
        <Link className={cn(buttonVariants({ size: "lg", variant: "primary" }), "mt-5")} href="/sign-in">
          Sign in
        </Link>
      </Card>
    );
  }
  return (
    <Card padding="lg" surface="strong">
      <SectionTitle>
        {kind === "forbidden" ? "Telemetry access required" : "Telemetry is temporarily unavailable"}
      </SectionTitle>
      <p className="mt-3 text-sm leading-7 text-muted">
        {kind === "forbidden"
          ? "You do not have access to this page."
          : "Try loading this dashboard again shortly."}
      </p>
      <Link className={cn(buttonVariants({ size: "lg", variant: "secondary" }), "mt-5")} href="/account">
        Back to account
      </Link>
    </Card>
  );
}

class CommunityTelemetryDashboardErrorBoundary extends Component<
  { children: ReactNode; communitySlug: string },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return {
      error: error instanceof Error ? error : new Error("Telemetry query failed."),
    };
  }

  componentDidUpdate(previousProps: { children: ReactNode; communitySlug: string }) {
    if (previousProps.communitySlug !== this.props.communitySlug && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      const forbidden = this.state.error.message.includes("permission to manage this community integration");
      return <CommunityTelemetryAccessNotice kind={forbidden ? "forbidden" : "unavailable"} />;
    }
    return this.props.children;
  }
}

export function CommunityTelemetryDashboard({
  communitySlug,
  fixtureData,
  canManageIntegrations = false,
  canManageEvents = false,
}: {
  communitySlug: string;
  fixtureData?: TelemetryDashboardData;
  canManageIntegrations?: boolean;
  canManageEvents?: boolean;
}) {
  return (
    <CommunityTelemetryDashboardErrorBoundary communitySlug={communitySlug}>
      <CommunityTelemetryDashboardContent
        communitySlug={communitySlug}
        fixtureData={fixtureData}
        canManageIntegrations={canManageIntegrations}
        canManageEvents={canManageEvents}
      />
    </CommunityTelemetryDashboardErrorBoundary>
  );
}
