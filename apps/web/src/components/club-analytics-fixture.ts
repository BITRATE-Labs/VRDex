import { getFunctionName, type FunctionReference } from "convex/server";
import { ClubStoryClient, clubWorkspaceFixture } from "./club-story-fixture";

export type ChartScenario = "paired" | "paged" | "legacy" | "noQueue" | "partial" | "multiDay";
const page = (values: unknown[]) => ({
  page: values,
  isDone: true,
  continueCursor: "",
  before: null,
  after: null,
});
// Storybook-only transport. Every query is resolved here; no server is contacted.
export class AnalyticsFixtureClient extends ClubStoryClient {
  private readonly now = Date.now();
  private preferences = {
    widgets: ["current", "activity", "membership", "instances", "recaps"],
    rangeDays: 30,
  };
  private clubDefaults = this.preferences;
  private personal = false;
  private associatedEvent = false;
  private recapEndAt: number | null = null;
  private suggestions = [
    {
      id: "fixture-suggestion-1",
      eventTitle: "Afterhours 043",
      sessionId: "fixture-session-2",
      worldName: "Afterhours Lounge",
      openedAt: this.now - 3 * 86400_000,
      confidence: 0.75,
      canConfirm: true,
    },
    {
      id: "fixture-suggestion-2",
      eventTitle: "Afterhours 043",
      sessionId: null,
      worldName: null,
      openedAt: null,
      confidence: 0.75,
      canConfirm: false,
    },
  ];
  constructor(
    private readonly repaired = false,
    private readonly canManageEvents = true,
    invalidRecapRange = false,
    private readonly chartScenario?: ChartScenario,
  ) {
    super();
    if (invalidRecapRange) this.recapEndAt = Infinity;
  }
  private queueSize(index: number) {
    if (this.chartScenario === "noQueue") return 0;
    if (this.chartScenario === "paged") return index === 501 ? 28 : 0;
    return index === 4 ? 135 : 0;
  }
  private chartRows() {
    const start = Date.UTC(2026, 10, 7, 20);
    return Array.from({ length: this.chartScenario === "paged" ? 502 : 9 }, (_, index) => {
      const at =
        start +
        (this.chartScenario === "multiDay" && index > 4 ? 24 * 3600000 : 0) +
        index * 180000;
      const value = index === 4 ? 110 : 18 + index;
      return {
        at,
        value,
        coverage: "observed",
        ...(index === 3 ? { breakBefore: true } : {}),
        ...(this.chartScenario === "legacy"
          ? {}
          : {
              userCount: index === 4 ? 78 : value,
              queueSize: this.queueSize(index),
              platforms:
                this.chartScenario === "partial"
                  ? { android: 0 }
                  : { standalonewindows: index === 4 ? 58 : 14, android: index === 4 ? 18 : 4 },
            }),
      };
    });
  }

  private session(index: number, live = false) {
    return {
      id: `fixture-session-${index}`,
      worldId: `wrld_fixture_${index}`,
      worldName: ["Midnight Atrium", "The Observatory", "Afterhours Lounge"][index % 3],
      providerInstanceId: `${10000 + index}~group(grp_fixture)`,
      openedAt: this.now - (index + 1) * 86400_000,
      closedAt: live ? null : this.now - (index + 1) * 86400_000 + 4 * 3600_000,
      lastObservedAt: live ? this.now : this.now - (index + 1) * 86400_000 + 4 * 3600_000,
      state: live ? "open" : "closed",
      now: Date.now(),
      liveObservedAt: live ? this.now : null,
    };
  }
  private context() {
    return {
      now: Date.now(),
      epochStartedAt: this.now - 100 * 86400_000,
      current: {
        population: 112,
        activeInstances: 2,
        groupMemberCount: 2430,
        groupMemberObservedAt: this.now - 6 * 3600_000,
        observedAt: this.now,
      },
      readableCategories: workspace.readableCategories,
      preferences: this.preferences,
      clubDefaults: this.clubDefaults,
      savedPersonal: this.personal,
    };
  }
  private bucket(start: number, end: number) {
    const index = new Date(start).getDate();
    const peak = [23, 41, 0, 18, 154, 0, 87][index % 7]!;
    return {
      startAt: start,
      endAt: end,
      now: Date.now(),
      complete: true,
      population: {
        peak,
        average: peak * 0.58,
        playerHours: peak * 3.1,
        coverageRatio: 0.97,
        lastValue: peak / 2,
      },
      membership: {
        lastValue: 2360 + index * 3,
        observedAt: end - 300_000,
        netChange: 3,
        continuous: index % 7 !== 3,
        continuousUntil: null,
      },
    };
  }
  private series(name: string, args: Record<string, unknown>, start: number, end: number) {
    if (name === "clubAnalytics:getInstanceSeries" && this.chartScenario) {
      const opts = args.paginationOpts;
      const cursor =
        opts && typeof opts === "object" && "cursor" in opts ? Number(opts.cursor ?? 0) : 0;
      const rows = this.chartRows();
      return {
        ...page(rows.slice(cursor, cursor + 500)),
        isDone: cursor + 500 >= rows.length,
        continueCursor: String(cursor + 500),
      };
    }
    return page(
      Array.from({ length: Math.min(288, Math.ceil((end - start) / 300_000)) }, (_, index) => ({
        at: start + index * 300_000,
        value:
          args.kind === "members"
            ? 2420 + Math.floor(index / 20)
            : Math.round(30 + 90 * Math.sin(index / 30) ** 2),
        coverage: index > 90 && index < 104 ? "unknown" : "observed",
      })),
    );
  }
  private listInstances(live: boolean) {
    if (this.repaired)
      return page(live ? [] : [{ ...this.session(2), state: "open", closedAt: null }]);
    return page(
      live
        ? [this.session(0, true), this.session(1, true)]
        : [this.session(2), this.session(3), this.session(4)],
    );
  }
  private instanceDetail(args: Record<string, unknown>) {
    const index = Number(String(args.sessionId).split("-").at(-1));
    if (!this.chartScenario) return this.session(index, index < 2);
    const session = this.session(2);
    const rows = this.chartRows();
    const openedAt = rows[0]!.at;
    return {
      ...session,
      openedAt,
      lastObservedAt: rows.at(-1)!.at,
      closedAt:
        this.chartScenario === "multiDay"
          ? openedAt + 24 * 3600000 + 16.5 * 60000
          : openedAt + 13.5 * 60000,
    };
  }
  private recaps() {
    return page([
      {
        id: "fixture-recap",
        eventId: "fixture-event",
        title: "Afterhours 043",
        slug: "afterhours-043",
        startAt: this.now - 3 * 86400_000,
        endAt: this.now - 3 * 86400_000 + 4 * 3600_000,
        peak: 154,
        playerHours: 602,
        scheduledStartAt: this.now - 3 * 86400_000,
        scheduledEndAt: this.now - 3 * 86400_000 + 4 * 3600_000,
        effectiveEndAt:
          this.recapEndAt !== null &&
          (!Number.isFinite(this.recapEndAt) || this.recapEndAt <= this.now - 3 * 86400_000)
            ? null
            : (this.recapEndAt ?? this.now - 3 * 86400_000 + 6 * 3600_000),
        recapEndAt: this.recapEndAt,
        canEdit: this.canManageEvents,
        coverageRatio: 0.97,
      },
    ]);
  }
  private workspaceQuery(name: string) {
    if (name === "clubMembership:getMovementBucket")
      return { joins: 4, departures: 2, complete: true };
    if (name === "clubAnalytics:listAssociationSuggestions") return page(this.suggestions);
    else if (name === "clubProviderReads:context")
      return {
        enabledFeatures: ["instances"],
        permittedProviderRoleIds: [],
        protectedUserIds: [],
      };
    else if (name === "communityTelemetry:getInstanceEventAssociation")
      return this.associatedEvent ? { eventId: "fixture-event", title: "Afterhours 043" } : null;
    else if (name === "clubProviderReads:get")
      return {
        state: "succeeded",
        fresh: true,
        remainingFreshMs: 60_000,
        result: { items: [], nextOffset: null, observedAt: this.now },
        errorCode: null,
      };
    else if (name === "clubProviderReads:listEvents")
      return page([
        {
          id: "fixture-event",
          title: "Afterhours 043",
          startAt: this.now,
          status: "scheduled",
        },
      ]);
    else if (name === "clubOperations:list") return page([]);
    else throw new Error(`Unmocked fixture query ${name}`);
  }
  protected override result(name: string, args: Record<string, unknown>) {
    // Repaired detail reads synthesize a new open session on every evaluation.
    if (name === "clubAnalytics:getInstance" && this.repaired) return this.readFixture(name, args);
    return super.result(name, args);
  }

  protected readFixture(name: string, args: Record<string, unknown>) {
    const start = Number(args.startAt),
      end = Number(args.endAt);
    switch (name) {
      case "clubAnalytics:getContext":
        return this.context();
      case "clubAnalytics:getBucket":
        return this.bucket(start, end);
      case "clubAnalytics:getMembershipCoverage":
        return {
          complete: true,
          intervals: [
            { startAt: start, endAt: start + 91 * 300_000 },
            { startAt: start + 104 * 300_000, endAt: end },
          ],
        };
      case "clubAnalytics:getSeries":
      case "clubAnalytics:getInstanceSeries":
        return this.series(name, args, start, end);
      case "clubAnalytics:getInstanceListClock":
        return Date.now();
      case "clubAnalytics:listInstances":
        return this.listInstances(args.kind === "live");
      case "clubAnalytics:getInstance":
        if (args.sessionId === "foo") return null;
        if (args.sessionId === "unreadable") throw new Error("Instance not found.");
        if (this.repaired) return { ...this.session(2), state: "open", closedAt: null };
        return this.instanceDetail(args);

      case "clubAnalytics:getInstanceSummaryPage":
        return page([
          {
            peak: 154,
            area: 87.2 * (end - start) * 0.97,
            observedDuration: (end - start) * 0.97,
            first: null,
            last: null,
          },
        ]);
      case "clubAnalytics:listEventRecaps":
        return this.recaps();
      default:
        return this.workspaceQuery(name);
    }
  }
  private setRecapEnd(value: Record<string, unknown> | undefined) {
    if (value?.endAt === Date.parse("2026-01-01T00:00:00Z")) throw new Error("Fixture failure");
    this.recapEndAt = value?.endAt as number | null;
  }
  private savePreferences(value: Record<string, unknown>) {
    const prefs = {
      widgets: value.widgets as string[],
      rangeDays: value.rangeDays as number,
    };
    if (value.scope === "club") this.clubDefaults = prefs;
    else {
      this.preferences = prefs;
      this.personal = true;
    }
  }
  protected async runFixtureMutation(
    mutation: FunctionReference<"mutation">,
    value: Record<string, unknown> | undefined,
  ) {
    const name = getFunctionName(mutation);
    if (name === "clubProviderReads:request") return "fixture-read";
    if (name === "communityTelemetry:setEventRecapEnd") {
      this.setRecapEnd(value);
    }
    if (
      name === "clubOperations:enqueue" &&
      (value?.schedule as { kind: string })?.kind !== "immediate"
    )
      throw new Error("Expected immediate schedule");
    if (name === "communityTelemetry:associateEventInstance") this.associatedEvent = true;
    if (name === "communityTelemetry:reviewAssociationSuggestion" && value) {
      this.suggestions = this.suggestions.filter(
        (suggestion) => suggestion.id !== value.associationId,
      );
    }
    if (name === "clubAnalytics:savePreferences" && value) this.savePreferences(value);
    if (name === "clubAnalytics:resetPersonalPreferences") {
      this.preferences = this.clubDefaults;
      this.personal = false;
    }
    this.notify();
    return null;
  }
}
export const workspace = clubWorkspaceFixture("fixture-club", {
  readableCategories: [
    "current_population",
    "population_history",
    "group_size",
    "instance_history",
    "membership_movement",
    "event_recaps",
  ],
});
