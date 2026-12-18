"use client";

import { useConvex } from "convex/react";
import type { FunctionReference } from "convex/server";
import Link from "next/link";
import { usePostHog } from "posthog-js/react";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { api } from "@convex-generated-api";
import { LookupSearchBox } from "./lookup-search-box";
import { mergeLookupSuggestions } from "./lookup-suggestion-merge";
import { SearchViewShell } from "./search-view-shell";
import { searchHref } from "./search-view-state";
import { Card } from "@/components/ui/card";
import { captureProductEvent, mirrorPrivateSeedLookupAccess } from "@/lib/posthog";
import { LookupStatusNotice, BulkLookupSummary, LookupMatches } from "./profile-lookup-results";
import {
  type LookupStatus,
  type PublicProfileLookupResult,
  type SeedLookupViewerAccess,
  type PrivateSeedLookupResult,
  type ProfileLookupDisplayResult,
  isPrivateSeedLookupResult,
  type BulkLookupEntry,
} from "./profile-lookup-types";

export {
  isPrivateSeedLookupResult,
  type ProfileLookupLinkType,
  type PublicProfileLookupResult,
  type SeedLookupViewerAccess,
  type PrivateSeedLookupResult,
  type ProfileLookupDisplayResult,
  type BulkLookupEntry,
} from "./profile-lookup-types";

const seedAccessApi = (
  api as unknown as {
    seedAccess: {
      lookupPeople: FunctionReference<
        "query",
        "public",
        { query: string; limit?: number },
        PrivateSeedLookupResult[]
      >;
    };
  }
).seedAccess;

function dedupeProfiles(results: PublicProfileLookupResult[]): PublicProfileLookupResult[] {
  const profiles = new Map<string, PublicProfileLookupResult>();

  for (const result of results) {
    profiles.set(result.slug, result);
  }

  return [...profiles.values()];
}

function dedupePrivateSeeds(results: PrivateSeedLookupResult[]): PrivateSeedLookupResult[] {
  const candidates = new Map<string, PrivateSeedLookupResult>();

  for (const result of results) {
    candidates.set(result.id, result);
  }

  return [...candidates.values()];
}

type LookupResponse = {
  privateResults: PrivateSeedLookupResult[];
  results: PublicProfileLookupResult[];
  viewerAccess: SeedLookupViewerAccess;
};

async function fetchLookupResults(query: string): Promise<LookupResponse> {
  const response = await fetch(`/lookup/suggest?q=${encodeURIComponent(query)}`, { cache: "no-store" });

  if (!response.ok) {
    throw new Error("Lookup request failed.");
  }

  const data = (await response.json()) as LookupResponse;

  return data;
}

function lookupLocation() {
  return `${window.location.pathname}${window.location.search}`;
}

function updateLookupUrl(query: string, routePath: "/" | "/lookup" | "/search", view?: "dj") {
  const params = new URLSearchParams();
  if (query) {
    params.set("q", query);
  }
  if (view) {
    params.set("view", view);
  }
  const nextUrl = params.size > 0 ? `${routePath}?${params.toString()}` : routePath;

  if (lookupLocation() !== nextUrl) {
    window.history.pushState(null, "", nextUrl);
  }
  return nextUrl;
}

type ProfileLookupPageProps = {
  privateResults: PrivateSeedLookupResult[];
  query: string;
  results: PublicProfileLookupResult[];
  routePath?: "/" | "/lookup" | "/search";
  status: LookupStatus;
  view?: "dj";
  viewerAccess: SeedLookupViewerAccess;
};

type QueryPrivateResults = (query: string) => Promise<PrivateSeedLookupResult[]>;

export function ProfileLookupPage({
  privateResults,
  query,
  results,
  routePath = "/lookup",
  status,
  view,
  viewerAccess,
}: ProfileLookupPageProps) {
  const props = { privateResults, query, results, routePath, status, view, viewerAccess };

  return process.env.NEXT_PUBLIC_CONVEX_URL ? (
    <ConnectedProfileLookupPage {...props} />
  ) : (
    <ProfileLookupPageContent {...props} queryPrivateResults={null} />
  );
}

function ConnectedProfileLookupPage(props: ProfileLookupPageProps) {
  const convex = useConvex();
  const queryPrivateResults = useCallback(
    async (query: string) =>
      await convex.query(seedAccessApi.lookupPeople, {
        query,
        limit: 12,
      }),
    [convex],
  );

  return <ProfileLookupPageContent {...props} queryPrivateResults={queryPrivateResults} />;
}

function visibleLookupResults(
  displayResults: PublicProfileLookupResult[],
  displayPrivateResults: PrivateSeedLookupResult[],
  seedViewerAccess: SeedLookupViewerAccess,
) {
  const privateUiEnabled = seedViewerAccess.allowed;
  const visibleResults = mergeLookupSuggestions(
    displayResults,
    seedViewerAccess.allowed && privateUiEnabled ? displayPrivateResults : [],
  );
  const visiblePublicResults = visibleResults.filter(
    (result): result is PublicProfileLookupResult => !isPrivateSeedLookupResult(result),
  );
  const visiblePrivateResults = visibleResults.filter(isPrivateSeedLookupResult);
  return { visibleResults, visiblePublicResults, visiblePrivateResults, privateUiEnabled };
}

function currentLookup({
  displayQuery,
  bulkEntries,
  isSearching,
  lookupStatus,
  visibleResults,
}: {
  displayQuery: string;
  bulkEntries: BulkLookupEntry[];
  isSearching: boolean;
  lookupStatus: LookupStatus;
  visibleResults: ProfileLookupDisplayResult[];
}) {
  const hasQuery = Boolean(displayQuery.trim()) || bulkEntries.length > 0 || isSearching;
  const isSingleMiss =
    lookupStatus === "live" &&
    !isSearching &&
    bulkEntries.length === 0 &&
    !visibleResults.length &&
    Boolean(displayQuery.trim());
  return { hasQuery, isSingleMiss };
}

function privateQuery(
  { status, viewerAccess, privateResults, query }: ProfileLookupPageProps,
  queryPrivateResults: QueryPrivateResults | null,
) {
  return status === "live" && viewerAccess.allowed && privateResults.length === 0 && queryPrivateResults
    ? query.trim()
    : "";
}

function beginLookup(
  version: React.RefObject<number>,
  label: string,
  setPending: (value: string | null) => void,
  setStatus: (value: LookupStatus) => void,
) {
  const next = version.current + 1;
  version.current = next;
  setPending(label);
  const current = () => version.current === next;
  return {
    current,
    fail() {
      if (current()) setStatus("error");
    },
    finish() {
      if (current()) setPending(null);
    },
  };
}

function ProfileLookupPageContent(
  props: ProfileLookupPageProps & { queryPrivateResults: QueryPrivateResults | null },
) {
  const {
    privateResults,
    query,
    queryPrivateResults,
    results,
    routePath = "/lookup",
    status,
    view,
    viewerAccess,
  } = props;
  const posthog = usePostHog();
  const [displayQuery, setDisplayQuery] = useState(query);
  const [displayResults, setDisplayResults] = useState(results);
  const [displayPrivateResults, setDisplayPrivateResults] = useState(privateResults);
  const [seedViewerAccess, setSeedViewerAccess] = useState(viewerAccess);
  const [lookupStatus, setLookupStatus] = useState<LookupStatus>(status);
  const [bulkEntries, setBulkEntries] = useState<BulkLookupEntry[]>([]);
  const initialPrivateLookupQuery = privateQuery(props, queryPrivateResults);
  const [pendingLabel, setPendingLabel] = useState<string | null>(
    initialPrivateLookupQuery && results.length === 0 ? `Searching ${initialPrivateLookupQuery}` : null,
  );
  const lookupLocationRef = useRef<string | null>(null);
  const syncLookupUrl = useCallback(
    (nextQuery: string) => {
      lookupLocationRef.current = updateLookupUrl(nextQuery, routePath, view);
    },
    [routePath, view],
  );
  const requestVersionRef = useRef(0);
  const [isPending, startTransition] = useTransition();
  const isSearching = pendingLabel !== null || isPending;
  const { visibleResults, visiblePublicResults, visiblePrivateResults, privateUiEnabled } =
    visibleLookupResults(displayResults, displayPrivateResults, seedViewerAccess);
  const seedViewerAccessAllowed = seedViewerAccess.allowed;
  const seedViewerAccessSource = seedViewerAccess.source;
  const { hasQuery, isSingleMiss } = currentLookup({
    displayQuery,
    bulkEntries,
    isSearching,
    lookupStatus,
    visibleResults,
  });
  useEffect(() => {
    lookupLocationRef.current = lookupLocation();
    const handleHistoryNavigation = () => {
      if (lookupLocation() !== lookupLocationRef.current) {
        window.location.reload();
      }
    };
    window.addEventListener("popstate", handleHistoryNavigation);
    return () => window.removeEventListener("popstate", handleHistoryNavigation);
  }, []);

  useEffect(() => {
    mirrorPrivateSeedLookupAccess(posthog, seedViewerAccess.allowed);
  }, [posthog, seedViewerAccess.allowed]);

  useEffect(() => {
    if (visiblePrivateResults.length === 0) {
      return;
    }

    captureProductEvent(posthog, "private_seed_results_shown", {
      result_count: visiblePrivateResults.length === 1 ? "one" : "multiple",
      ui_flag: seedViewerAccess.source === "super_admin" ? "super_admin_bypass" : "enabled",
    });
  }, [displayQuery, posthog, seedViewerAccess.source, visiblePrivateResults.length]);

  const fetchAllowedPrivateResults = useCallback(
    async (nextLookup: LookupResponse, nextQuery: string) => {
      if (!nextLookup.viewerAccess.allowed) {
        return [];
      }

      if (nextLookup.privateResults.length > 0) {
        return nextLookup.privateResults;
      }

      if (!queryPrivateResults) {
        return [];
      }

      try {
        return await queryPrivateResults(nextQuery);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`Client-side private seed lookup failed: ${message}`);
        return [];
      }
    },
    [queryPrivateResults],
  );

  useEffect(() => {
    // Explicit single and bulk submissions handle their own private results.
    if (!initialPrivateLookupQuery || !queryPrivateResults || requestVersionRef.current !== 0) {
      return;
    }

    let cancelled = false;

    void queryPrivateResults(initialPrivateLookupQuery)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`Client-side private seed lookup failed: ${message}`);
        return [];
      })
      .then((initialPrivateResults) => {
        if (!cancelled && requestVersionRef.current === 0) {
          startTransition(() => {
            setDisplayPrivateResults(initialPrivateResults);
            setPendingLabel(null);
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [initialPrivateLookupQuery, queryPrivateResults]);

  const runLookup = useCallback(
    async (nextQuery: string) => {
      const normalizedQuery = nextQuery.trim();

      if (!normalizedQuery) {
        return;
      }
      const request = beginLookup(
        requestVersionRef,
        "Searching " + normalizedQuery,
        setPendingLabel,
        setLookupStatus,
      );
      captureProductEvent(posthog, "lookup_submitted", {
        access_scope: seedViewerAccess.allowed && privateUiEnabled ? "private_and_public" : "public_only",
        mode: "single",
        view_key: "dj",
      });

      try {
        const nextLookup = await fetchLookupResults(normalizedQuery);
        const nextPrivateResults = await fetchAllowedPrivateResults(nextLookup, normalizedQuery);

        if (!request.current()) {
          return;
        }

        startTransition(() => {
          setDisplayQuery(normalizedQuery);
          setDisplayResults(nextLookup.results);
          setDisplayPrivateResults(nextPrivateResults);
          setSeedViewerAccess(nextLookup.viewerAccess);
          setLookupStatus("live");
          setBulkEntries([]);
          syncLookupUrl(normalizedQuery);
        });
      } catch {
        request.fail();
      } finally {
        request.finish();
      }
    },
    [fetchAllowedPrivateResults, posthog, privateUiEnabled, seedViewerAccess.allowed, syncLookupUrl],
  );

  const runBulkLookup = useCallback(
    async (lines: string[]) => {
      if (lines.length === 0) {
        requestVersionRef.current += 1;
        setPendingLabel(null);
        startTransition(() => {
          setBulkEntries([]);
          setDisplayQuery("");
          setDisplayResults([]);
          setDisplayPrivateResults([]);
          setLookupStatus("live");
          syncLookupUrl("");
        });
        return;
      }
      const request = beginLookup(
        requestVersionRef,
        "Searching " + lines.length + " lineup entries",
        setPendingLabel,
        setLookupStatus,
      );
      captureProductEvent(posthog, "lookup_submitted", {
        access_scope: seedViewerAccessAllowed && privateUiEnabled ? "private_and_public" : "public_only",
        mode: "bulk",
        view_key: "dj",
      });

      try {
        const entries = await Promise.all(
          lines.map(async (line) => {
            const lookup = await fetchLookupResults(line);
            const privateResults = await fetchAllowedPrivateResults(lookup, line);
            const showPrivate = lookup.viewerAccess.allowed;

            return {
              lookup: { ...lookup, privateResults },
              query: line,
              results: mergeLookupSuggestions(lookup.results, showPrivate ? privateResults : []),
            };
          }),
        );
        const nextResults = dedupeProfiles(entries.flatMap((entry) => entry.lookup.results));
        const nextPrivateResults = dedupePrivateSeeds(entries.flatMap((entry) => entry.lookup.privateResults));
        const nextViewerAccess = entries[0]?.lookup.viewerAccess ?? {
          allowed: seedViewerAccessAllowed,
          source: seedViewerAccessSource,
        };

        if (!request.current()) {
          return;
        }

        startTransition(() => {
          setBulkEntries(
            entries.map(({ query: entryQuery, results: entryResults }) => ({
              query: entryQuery,
              results: entryResults,
            })),
          );
          setDisplayQuery(`${lines.length} lineup entries`);
          setDisplayResults(nextResults);
          setDisplayPrivateResults(nextViewerAccess.allowed ? nextPrivateResults : []);
          setSeedViewerAccess(nextViewerAccess);
          setLookupStatus("live");
          syncLookupUrl("");
        });
      } catch {
        request.fail();
      } finally {
        request.finish();
      }
    },
    [
      fetchAllowedPrivateResults,
      posthog,
      privateUiEnabled,
      seedViewerAccessAllowed,
      seedViewerAccessSource,
      syncLookupUrl,
    ],
  );

  const clearLookup = useCallback(() => {
    requestVersionRef.current += 1;
    startTransition(() => {
      setDisplayQuery("");
      setDisplayResults([]);
      setDisplayPrivateResults([]);
      setBulkEntries([]);
      setLookupStatus("live");
      setPendingLabel(null);
      syncLookupUrl("");
    });
  }, [syncLookupUrl]);

  const canonicalView = view ?? "dj";
  const switcherQuery = bulkEntries.length > 0 ? undefined : displayQuery;
  const searchNavigation = (
    <Link
      className="w-fit text-sm font-medium text-accent-strong underline underline-offset-4"
      href={searchHref({ query: switcherQuery })}
    >
      Search results
    </Link>
  );

  return (
    <SearchViewShell
      activeView={canonicalView}
      className="lookup-theme"
      searchNavigation={isSingleMiss ? null : searchNavigation}
      searchControl={
        <LookupSearchBox
          actionPath={routePath}
          initialQuery={displayQuery}
          initialResults={visibleResults}
          isSearching={isSearching}
          onBulkLookup={runBulkLookup}
          onClear={clearLookup}
          onLookup={runLookup}
          showPrivateSuggestions={seedViewerAccess.allowed && privateUiEnabled}
          view={view}
        />
      }
    >
      <LookupStatusNotice status={lookupStatus} />

      {hasQuery ? (
        <section aria-label="Lookup results" className="grid gap-3">
          {isSearching ? <span className="sr-only">{pendingLabel ?? "Searching"}</span> : null}
          <BulkLookupSummary entries={bulkEntries} />
          {isSingleMiss ? (
            <Card className="grid gap-2" surface="dashed">
              <p className="font-medium">No matches found.</p>
              {searchNavigation}
            </Card>
          ) : visibleResults.length > 0 ? (
            <LookupMatches
              isSearching={isSearching}
              visiblePublicResults={visiblePublicResults}
              visiblePrivateResults={visiblePrivateResults}
            />
          ) : null}
        </section>
      ) : null}
    </SearchViewShell>
  );
}
