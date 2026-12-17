import { useEffect, useMemo, useState } from "react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { useQueries } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "@convex-generated-api";

export type MembershipFilters = Pick<
  FunctionArgs<typeof api.clubMembership.listActivity>,
  "targetUserId" | "eventType"
>;
export type MembershipEvent = FunctionReturnType<typeof api.clubMembership.listActivity>["page"][number];
type ActivityScope = MembershipFilters & { communitySlug: string; startAt: number; endAt: number };
type Page = FunctionReturnType<typeof api.clubMembership.listActivity>;
type Pages = Record<string, Page | Error | undefined>;
type CachedPages = Record<string, Page>;

function activityFailures(pages: Pages) {
  const scopeUnavailable = Object.values(pages).some(
    (page) => page && !(page instanceof Error) && page.scopeUnavailable === true,
  );
  const errors = Object.values(pages).filter((page): page is Error => page instanceof Error);
  const invalidCursor = errors.some(
    (error) =>
      error.message.includes("InvalidCursor") ||
      (error instanceof ConvexError &&
        typeof error.data === "object" &&
        (error.data?.code === "MEMBERSHIP_ACTIVITY_CURSOR_INVALID" ||
          (error.data?.isConvexSystemError === true && error.data?.paginationError === "InvalidCursor"))),
  );
  // Only errors issued after authorization may keep previously authorized rows.
  const clearHistory = errors.some(
    (error) =>
      !(
        error instanceof ConvexError &&
        typeof error.data === "object" &&
        error.data?.code === "MEMBERSHIP_ACTIVITY_PAGE_FAILED"
      ),
  );
  return { scopeUnavailable, errors, invalidCursor, clearHistory };
}

function cachePages(pages: Pages, current: CachedPages) {
  const next = { ...current };
  let changed = false;
  for (const [key, page] of Object.entries(pages)) {
    if (page && !(page instanceof Error) && page !== current[key]) {
      next[key] = page;
      changed = true;
    }
  }
  return changed ? next : current;
}

function useActivityRequests({ communitySlug, startAt, endAt, targetUserId, eventType }: ActivityScope) {
  const [requests, setRequests] = useState<{ cursor: string | null; id: number; endCursor?: string }[]>([
    { cursor: null, id: 0 },
  ]);
  const [cached, setCached] = useState<Record<string, Page>>({});
  const [cursorResets, setCursorResets] = useState(0);
  const queries = useMemo(
    () =>
      Object.fromEntries(
        requests.map((pagination, index) => [
          index,
          {
            query: api.clubMembership.listActivity,
            args: {
              communitySlug,
              startAt,
              endAt,
              ...(targetUserId ? { targetUserId } : {}),
              ...(eventType ? { eventType } : {}),
              paginationOpts: { ...pagination, numItems: 25 },
            },
          },
        ]),
      ),
    [communitySlug, startAt, endAt, targetUserId, eventType, requests],
  );
  const pages: Record<string, Page | Error | undefined> = useQueries(queries);
  const [previousPages, setPreviousPages] = useState(pages);
  const failures = activityFailures(pages);
  const { invalidCursor, clearHistory, scopeUnavailable } = failures;
  if (pages !== previousPages) {
    setPreviousPages(pages);
    if (invalidCursor && cursorResets === 0) {
      setCursorResets(1);
      setRequests([{ cursor: null, id: requests[0].id + 1 }]);
      setCached({});
    } else if (clearHistory || scopeUnavailable) {
      if (Object.keys(cached).length) setCached({});
      if (!invalidCursor && (requests.length > 1 || requests[0].endCursor !== undefined))
        setRequests([{ cursor: null, id: requests[0].id + 1 }]);
    } else setCached((current) => cachePages(pages, current));
  }
  function retry() {
    if (invalidCursor) {
      setCached({});
      setRequests([{ cursor: null, id: requests[0].id + 1 }]);
      return;
    }
    setRequests((current) =>
      current.map((request, index) =>
        pages[index] instanceof Error
          ? {
              ...request,
              id: request.id + 1,
            }
          : request,
      ),
    );
  }
  return { pages, requests, setRequests, cached, cursorResets, setCursorResets, failures, retry };
}

function visibleActivity({
  pages,
  requests,
  cached,
  failures: { clearHistory, scopeUnavailable, errors },
}: ReturnType<typeof useActivityRequests>) {
  const events: MembershipEvent[] = [];
  let lastPage: Page | undefined;
  if (!clearHistory && !scopeUnavailable)
    for (let index = 0; index < requests.length; index++) {
      const current = pages[index];
      const page = current instanceof Error || current === undefined ? cached[index] : current;
      if (!page) break;
      events.push(...page.page);
      lastPage = page;
    }
  const loading =
    !scopeUnavailable && errors.length === 0 && Object.values(pages).some((page) => page === undefined);
  const canLoadMore = !loading && errors.length === 0 && lastPage !== undefined && !lastPage.isDone;
  return { events, lastPage, loading, canLoadMore };
}

function restoreComplete(
  { cursorResets, failures: { errors } }: ReturnType<typeof useActivityRequests>,
  { loading, lastPage, events }: ReturnType<typeof visibleActivity>,
  restoreCount: number,
) {
  return (
    cursorResets > 0 &&
    errors.length === 0 &&
    !loading &&
    lastPage &&
    (events.length >= restoreCount || lastPage.isDone)
  );
}

export function useMembershipActivity(scope: ActivityScope) {
  const { communitySlug, startAt, endAt, targetUserId, eventType } = scope;
  const storageKey = `membership-pages:${communitySlug}:${startAt}:${endAt}${targetUserId || eventType ? `:${targetUserId ?? ""}:${eventType ?? ""}` : ""}`;
  const [restoreCount] = useState(() => {
    try {
      const count = Number(sessionStorage.getItem(storageKey));
      return Number.isSafeInteger(count) && count > 25 ? Math.min(250, count) : 25;
    } catch {
      return 25;
    }
  });
  const activity = useActivityRequests(scope);
  const {
    setRequests,
    setCursorResets,
    retry,
    failures: { errors, clearHistory },
  } = activity;
  const visible = visibleActivity(activity);
  const { events, lastPage, loading, canLoadMore } = visible;
  if (restoreComplete(activity, visible, restoreCount)) {
    setCursorResets(0);
  }
  const continueCursor = lastPage?.continueCursor;
  const loadMore = () => {
    if (continueCursor === undefined) return;
    setRequests((current) => [
      ...current.map((request, index) =>
        index === current.length - 1 ? { ...request, endCursor: continueCursor } : request,
      ),
      { cursor: continueCursor, id: current[0].id },
    ]);
  };
  if (canLoadMore && events.length < restoreCount && continueCursor !== undefined) {
    loadMore();
  }
  useEffect(() => {
    if (events.length > 0) {
      try {
        const stored = Number(sessionStorage.getItem(storageKey));
        const previous = Number.isSafeInteger(stored) && stored > 25 ? stored : 25;
        sessionStorage.setItem(
          storageKey,
          String(Math.min(250, Math.max(previous, restoreCount, events.length))),
        );
      } catch {
        /* Storage is optional. */
      }
    }
  }, [storageKey, events.length, restoreCount]);
  return {
    events,
    loading,
    canLoadMore,
    loadMore,
    retry,
    failed: errors.length > 0,
    showActivity: !clearHistory && (events.length > 0 || errors.length === 0),
  };
}
