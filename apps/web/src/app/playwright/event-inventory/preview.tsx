"use client";

import { AdminModeControl } from "@/components/ui/admin-mode-control";
import { ConvexProviderWithAuth, type ConvexReactClient } from "convex/react";
import { ConvexError } from "convex/values";
import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
} from "convex/server";
import { useEffect, useState } from "react";
import { api } from "@convex-generated-api";
import type { Id } from "../../../../../../convex/_generated/dataModel";

import { ManagedEventsPanel } from "@/app/account/events/managed-events-panel";
import type { EventInventoryRow } from "@/app/account/events/event-inventory-list";
import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { SiteHeader } from "@/components/ui/site-header";
import MyClubsPage from "@/app/account/communities/page";
import { fixtureWatch } from "../fixture-watch";

type InventoryArgs = FunctionArgs<typeof api.eventInventory.listPage>;
type InventoryPage = FunctionReturnType<typeof api.eventInventory.listPage>;
type HeldImports = FunctionReturnType<typeof api.eventInventory.listHeldImports>;

const community = { slug: "afterglow", displayName: "Afterglow" };
const incomplete = { kind: "incomplete", eventDate: null } satisfies EventInventoryRow["schedule"];
// Synthetic identities exist only at this gated transport boundary. Row shapes
// and pagination arguments still derive from the generated production API.
const eventId = (value: string) => value as Id<"events">;
const intakeId = "intake-1" as Id<"eventIntakeDrafts">;
const staffDraft = {
  kind: "managed_event",
  id: eventId("staff-1"),
  eventId: eventId("staff-1"),
  title: "Harbor sessions",
  community,
  schedule: incomplete,
  thumbnailUrl: "/test-media/event-poster.png",
  state: "draft",
  continuation: { kind: "staff_editor", href: "/afterglow/events/harbor/edit" },
} satisfies EventInventoryRow;
const rows: EventInventoryRow[] = [
  {
    kind: "intake_draft",
    id: intakeId,
    draftId: intakeId,
    title: "Harbor sessions",
    community,
    schedule: incomplete,
    thumbnailUrl: null,
    state: "draft",
    version: 1,
    expiresAt: Date.UTC(2099, 10, 20, 10),
    continuation: { kind: "intake_editor", href: "/events/new?draft=intake-1" },
  },
  staffDraft,
  {
    kind: "managed_event",
    id: eventId("staff-2"),
    eventId: eventId("staff-2"),
    title: "Date only night",
    community,
    schedule: { kind: "date_only", eventDate: "2099-10-24" },
    thumbnailUrl: "/test-media/event-poster.png",
    state: "published",
    continuation: { kind: "staff_editor", href: "/afterglow/events/date-only/edit" },
  },
  {
    kind: "managed_event",
    id: eventId("staff-3"),
    eventId: eventId("staff-3"),
    title: "Unavailable night",
    community: { slug: "night-market", displayName: "Night Market" },
    schedule: incomplete,
    thumbnailUrl: null,
    state: "cancelled",
    continuation: { kind: "unavailable" },
  },
  {
    kind: "own_contribution",
    id: eventId("own-1"),
    eventId: eventId("own-1"),
    title: "Past session",
    community: { slug: "night-market", displayName: "Night Market" },
    schedule: {
      kind: "timed",
      startAt: Date.UTC(2020, 0, 1, 22),
      endAt: Date.UTC(2020, 0, 2, 2),
      eventDate: "2020-01-01",
      timezone: "UTC",
    },
    thumbnailUrl: "/test-media/event-poster.png",
    state: "published",
    continuation: {
      kind: "public_event",
      href: "/night-market/events/past",
      canCorrect: true,
      canSuggest: true,
    },
  },
  {
    kind: "own_contribution",
    id: eventId("own-2"),
    eventId: eventId("own-2"),
    title: "Retracted night",
    community,
    schedule: incomplete,
    thumbnailUrl: null,
    state: "retracted",
    continuation: { kind: "unavailable" },
  },
];
const matchingRow = (title: string) => ({ ...staffDraft, title });
const heldId = (value: string) => value as Id<"eventIntakeDrafts">;
const heldOrigin = {
  community,
  connectorKind: "discord_announcements",
  targetName: "#events",
} as const;
const harbor = { slug: "harbor", title: "Harbor Night", href: "/afterglow/events/harbor/edit" };
const heldRows: HeldImports = [
  {
    ...heldOrigin,
    kind: "new",
    draftId: heldId("held-new"),
    title: "Afterglow Social",
    schedule: { kind: "date_only", eventDate: "2099-07-20" },
    author: "Promoter",
    sourceUrl:
      "https://discord.com/channels/111111111111111111/222222222222222222/333333333333333333",
    openHref: "/events/new?draft=held-new",
    updatedAt: 3,
  },
  {
    ...heldOrigin,
    kind: "update",
    draftId: heldId("held-update"),
    title: "Harbor Night",
    schedule: {
      kind: "timed",
      startAt: Date.UTC(2099, 6, 15, 21),
      endAt: null,
      eventDate: "2099-07-15",
      timezone: "UTC",
    },
    author: "Promoter",
    sourceUrl:
      "https://discord.com/channels/111111111111111111/222222222222222222/444444444444444444",
    openHref: "/events/new?draft=held-update",
    updatedAt: 2,
    target: harbor,
    changes: [
      { field: "start", before: Date.UTC(2099, 6, 15, 20), after: Date.UTC(2099, 6, 15, 21) },
    ],
  },
  {
    ...heldOrigin,
    kind: "flag",
    eventId: eventId("flag-1"),
    reason: "source_deleted",
    title: "Pier Night",
    href: "/afterglow/events/pier/edit",
    updatedAt: 1,
  },
];
const sparseHeldRows: HeldImports = [
  {
    ...heldOrigin,
    connectorKind: "google_calendar",
    targetName: "Club calendar",
    kind: "new",
    draftId: heldId("held-untitled"),
    title: null,
    schedule: incomplete,
    author: null,
    sourceUrl: null,
    openHref: "/events/new?draft=held-untitled",
    updatedAt: 3,
  },
  {
    ...heldOrigin,
    kind: "update",
    draftId: heldId("held-sparse-update"),
    title: "Harbor Night",
    schedule: incomplete,
    author: null,
    sourceUrl: null,
    openHref: "/events/new?draft=held-sparse-update",
    updatedAt: 2,
    target: harbor,
    changes: [
      { field: "eventDate", before: "2099-07-15", after: "next week" },
      { field: "venueLabel", before: "Hall", after: null },
      { field: "summary", before: null, after: "Long description ".repeat(30) },
      { field: "sourceUrl", before: null, after: `https://example.test/${"a".repeat(400)}` },
    ],
  },
  {
    ...heldOrigin,
    connectorKind: "google_calendar",
    targetName: "Club calendar",
    kind: "flag",
    eventId: eventId("flag-2"),
    reason: "external_deleted",
    title: "Lantern Night",
    href: "/afterglow/events/lantern/edit",
    updatedAt: 1,
  },
];

function matchesDraftSection(row: EventInventoryRow, args: InventoryArgs) {
  if (args.view === "drafts" && row.state !== "draft") return false;
  if (args.draftSection === "personal" && row.kind !== "intake_draft") return false;
  if (args.draftSection && args.draftSection !== "personal" && row.kind !== "managed_event")
    return false;
  return true;
}
function matchesView(row: EventInventoryRow, args: InventoryArgs) {
  if (args.view === "recent" && row.state !== "draft" && row.schedule.kind !== "date_only")
    return false;
  if (args.view === "upcoming" && row.title !== "Date only night") return false;
  if (args.view === "past" && row.title !== "Past session") return false;
  return `${row.title ?? ""} ${row.community?.displayName ?? ""}`
    .toLowerCase()
    .includes(args.query);
}
function laterPage(page: number): InventoryPage {
  sessionStorage.setItem(
    "inventory-later-reads",
    String(Number(sessionStorage.getItem("inventory-later-reads")) + 1),
  );
  return {
    page: page < 4 ? [] : [matchingRow("Later match")],
    isDone: page >= 4,
    continueCursor: String(page + 1),
  };
}
function shortPage(page: number): InventoryPage {
  const shortRows = Array.from({ length: 4 }, (_, index) => ({
    ...matchingRow("First draft " + (index + 1)),
    id: eventId("short-" + index),
  }));
  return page === 0
    ? { page: shortRows, isDone: false, continueCursor: "1" }
    : { page: [matchingRow("Next draft")], isDone: true, continueCursor: "done" };
}

function inventoryFixture(
  contributorOnly: boolean,
  failShortcuts: boolean,
  held?: string,
  superAdmin = false,
  discardLocked = false,
) {
  const listeners = new Set<() => void>();
  const cache = new Map<string, unknown>();
  let shortcutsUnavailable = failShortcuts;
  let adminModeExpiresAt: number | null = null;
  let slowReleased = false;
  let failed = false;
  let reads = 0;
  const discarded = new Set<string>();
  let heldImports = !held ? [] : held === "sparse" ? sparseHeldRows : heldRows;
  let heldUnavailable = held === "fail-query";
  sessionStorage.setItem("inventory-later-reads", "0");
  sessionStorage.setItem("inventory-protected-reads", "0");
  const notify = () => listeners.forEach((listener) => listener());
  const release = () => {
    slowReleased = true;
    cache.clear();
    notify();
  };
  const recoverShortcuts = () => {
    shortcutsUnavailable = false;
    heldUnavailable = false;
    notify();
  };
  const dropHeld = () => {
    heldImports = heldImports.slice(0, -1);
    notify();
  };
  window.addEventListener("inventory-release", release);
  window.addEventListener("inventory-recover-shortcuts", recoverShortcuts);
  window.addEventListener("held-drop", dropHeld);
  const empty: unknown[] = [];
  const viewer = { user: { id: "fixture-viewer", name: "Fixture organizer", emailVerified: true } };
  const communities = contributorOnly ? [] : [{ profileId: "fixture-community", ...community }];

  function visiblePage(args: InventoryArgs): InventoryPage {
    const pageRows = rows.filter((row) => {
      if (discarded.has(row.id)) return false;
      if (contributorOnly && row.kind === "managed_event") return false;
      return matchesDraftSection(row, args) && matchesView(row, args);
    });
    const visibleRows = discardLocked
      ? pageRows.map((row) => (row.id === staffDraft.id ? { ...row, discardVersion: 1 } : row))
      : pageRows;
    return { page: visibleRows, isDone: true, continueCursor: "done" };
  }

  function inventoryPage(args: InventoryArgs): InventoryPage | undefined {
    reads += 1;
    sessionStorage.setItem("inventory-protected-reads", String(reads));
    if (args.paginationOpts.numItems !== 20)
      throw new Error("Inventory fixture requires 20 candidate rows");
    const page = Number(args.paginationOpts.cursor ?? 0);
    if (contributorOnly && page < 4)
      return { page: [], isDone: false, continueCursor: String(page + 1) };
    if (args.query === "slow" && !slowReleased) return undefined;
    if (args.query === "failure" && !failed) {
      if (page > 0) {
        failed = true;
        throw new Error("Fixture contribution source failed");
      }
      return { page: [], isDone: false, continueCursor: "1" };
    }
    if (args.query === "short") return shortPage(page);
    if (args.query === "later") return laterPage(page);
    if (args.query === "slow" || args.query === "failure")
      return {
        page: [matchingRow(args.query === "slow" ? "Slow stale match" : "Recovered match")],
        isDone: true,
        continueCursor: "done",
      };
    return visiblePage(args);
  }

  function cachedPage(key: string, args: InventoryArgs) {
    if (!cache.has(key)) {
      try {
        cache.set(key, inventoryPage(args));
      } catch (error) {
        cache.set(key, error);
      }
    }
    const result = cache.get(key);
    if (result instanceof Error) throw result;
    return result;
  }
  function accountContext(name: string) {
    if (name === "accounts:viewer") return viewer;
    if (name === "profilePrivacy:listOwnedPrivacyProfilesForAccount")
      return contributorOnly
        ? []
        : [
            { ...community, profileType: "community" },
            { slug: "aurora", displayName: "Aurora", profileType: "person" },
          ];
    if (name === "clubStaff:listStaffWorkspaces")
      return {
        workspaces: contributorOnly
          ? []
          : [community, { slug: "night-market", displayName: "Night Market" }],
        hasMore: false,
      };
    if (name === "adminMode:status")
      return superAdmin ? { available: true, expiresAt: adminModeExpiresAt } : null;
    return empty;
  }

  // The native Convex hook owns accumulation, cursors, loading and error
  // propagation. This local adapter replaces only network reads, never hooks.
  const client = {
    setAuth(_fetch: unknown, onChange: (authenticated: boolean) => void) {
      onChange(true);
    },
    clearAuth() {},
    logger: { warn() {} },
    async query(query: FunctionReference<"query">, args: { query?: string }) {
      if (
        getFunctionName(query) === "search:searchUniversal" &&
        args.query?.toLowerCase().includes("district")
      )
        return [
          {
            entityType: "profile",
            profileType: "community",
            slug: "district-one",
            title: "District One",
            routePath: "/district-one",
          },
        ];
      if (
        getFunctionName(query) === "search:searchUniversal" &&
        args.query?.toLowerCase().includes("aurora")
      )
        return [
          {
            entityType: "profile",
            profileType: "person",
            slug: "playwright-dj-aurora",
            title: "Aurora",
            routePath: "/playwright-dj-aurora",
          },
        ];
      return empty;
    },
    async mutation(
      mutation: FunctionReference<"mutation">,
      args: {
        draftId?: string;
        eventId?: string;
        enabled?: boolean;
        draft?: { id: string; version: number };
      },
    ) {
      const name = getFunctionName(mutation);
      if (name === "eventInventory:discardDraft" && args.draft) {
        if (discardLocked)
          throw new ConvexError({
            code: "BROADCAST_ACTIVE",
            message: "Stop the active broadcast first.",
          });
        discarded.add(args.draft.id);
        cache.clear();
        notify();
        return null;
      }
      if (name === "adminMode:setEnabled") {
        if (!superAdmin) throw new Error("Admin mode unavailable.");
        adminModeExpiresAt = args.enabled ? Date.now() + 3600000 : null;
        notify();
        return null;
      }
      if (held === `fail-${name.split(":")[1]}`) throw new Error("Fixture held command failed");
      if (held === "slow")
        await new Promise((resolve) =>
          window.addEventListener("held-release", resolve, { once: true }),
        );
      sessionStorage.setItem("held-command", JSON.stringify([name, args]));
      heldImports = heldImports.filter(
        (row) =>
          (row.kind === "flag" ? row.eventId : row.draftId) !== (args.draftId ?? args.eventId),
      );
      notify();
      return null;
    },
    watchQuery(query: FunctionReference<"query">, args: InventoryArgs) {
      const name = getFunctionName(query);
      const key = JSON.stringify([name, args]);
      return fixtureWatch(listeners, () => {
        if (name === "events:listManagedCommunities") {
          if (shortcutsUnavailable) throw new Error("Fixture community source failed");
          return communities;
        }
        if (name === "eventCorrections:getEventReportAccess") return !contributorOnly;
        if (name === "eventInventory:listHeldImports") {
          if (heldUnavailable) throw new Error("Fixture held source failed");
          return heldImports;
        }
        return name === "eventInventory:listPage" ? cachedPage(key, args) : accountContext(name);
      });
    },
  } as unknown as ConvexReactClient;
  return {
    client,
    dispose: () => {
      window.removeEventListener("inventory-release", release);
      window.removeEventListener("inventory-recover-shortcuts", recoverShortcuts);
      window.removeEventListener("held-drop", dropHeld);
    },
  };
}

function useFixtureAuth(session?: string) {
  const [signedOut, setSignedOut] = useState(session === "signed-out");
  useEffect(() => {
    const signOut = () => setSignedOut(true);
    window.addEventListener("inventory-sign-out", signOut);
    return () => window.removeEventListener("inventory-sign-out", signOut);
  }, []);
  return {
    isLoading: session === "loading",
    isAuthenticated: !signedOut && session !== "loading",
    fetchAccessToken: async () => (signedOut ? null : "fixture-token"),
  };
}

export function EventInventoryPreview({
  contributorOnly,
  held,
  session,
}: {
  contributorOnly: boolean;
  held?: string;
  session?: string;
}) {
  const [fixture, setFixture] = useState<ReturnType<typeof inventoryFixture> | null>(null);
  useEffect(() => {
    const value = inventoryFixture(
      contributorOnly,
      session === "shortcuts-failure",
      held,
      session === "admin-mode",
      session === "discard-locked",
    );
    setFixture(value);
    return value.dispose;
  }, [contributorOnly, held, session]);
  const useInventoryFixtureAuth = () => useFixtureAuth(session);
  return fixture ? (
    <ConvexProviderWithAuth client={fixture.client} useAuth={useInventoryFixtureAuth}>
      <div className="ph-no-capture" data-ph-no-capture>
        {session === "navigation" || session === "admin-mode" || session === "clubs" ? (
          <div data-testid="inventory-navigation">
            <SiteHeader />
          </div>
        ) : null}
        {session === "clubs" ? (
          <MyClubsPage />
        ) : (
          <PageShell className="py-10">
            <PageContainer max="5xl">
              <AdminModeControl placement="account" />
              <ManagedEventsPanel />
            </PageContainer>
          </PageShell>
        )}
      </div>
    </ConvexProviderWithAuth>
  ) : null;
}
