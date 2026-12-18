import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, type MutationCtx } from "./_generated/server";
import { boundedFetch, type BoundedResponse } from "./_boundedFetch";

type Channel = Doc<"worldDisplayConnections">;
type Selection = Pick<Channel, "display" | "shareOnPages" | "sharePostersOnPages" | "prints">;

// A preview, self-host or local restore must never trigger the production mirror.
function pagesToken() {
  if (process.env.CONVEX_CLOUD_URL !== "https://superb-pig-954.convex.cloud") return;
  return process.env.VRDEX_ORBIT_PAGES_TOKEN?.trim();
}

export function orbitPagesEnabled() {
  return !!pagesToken();
}

export async function queuePagesRefresh(
  ctx: MutationCtx,
  previous: Channel | undefined,
  next: Selection,
): Promise<Id<"_scheduled_functions"> | undefined> {
  if (next.display !== "orbit-spawn" || !orbitPagesEnabled()) return;
  const pending = previous?.pagesRefreshJob;
  const changed =
    !!previous?.shareOnPages !== !!next.shareOnPages ||
    !!previous?.sharePostersOnPages !== !!next.sharePostersOnPages ||
    (next.sharePostersOnPages && next.prints.some((id, i) => id !== previous?.prints[i]));
  return changed ? requestRefresh(ctx, pending) : pending;
}

type QueueContext = Pick<MutationCtx, "db" | "scheduler">;

async function requestRefresh(ctx: QueueContext, pending: Channel["pagesRefreshJob"]) {
  // The publisher always reads the latest approved export. One pending request
  // covers every edit in the burst, including a withdrawal or disconnection.
  if (pending && (await ctx.db.system.get(pending))?.state.kind === "pending") return pending;
  return ctx.scheduler.runAfter(15_000, internal.worldDisplayPages.refresh, {});
}

// A public event edit can change the lineup or invalidate a selected poster.
// Only one of the eight permanent Orbit slots can belong to a given club.
export async function refreshClubPages(ctx: QueueContext, communityProfileId: Id<"profiles">) {
  if (!orbitPagesEnabled()) return;
  const channel = await ctx.db
    .query("worldDisplayConnections")
    .withIndex("by_community_enabled", (q) => q.eq("communityProfileId", communityProfileId).eq("enabled", true))
    .filter((q) => q.eq(q.field("display"), "orbit-spawn"))
    .first();
  if (!channel?.mirrorApproved || !(channel.shareOnPages || channel.sharePostersOnPages)) return;
  const pagesRefreshJob = await requestRefresh(ctx, channel.pagesRefreshJob);
  if (pagesRefreshJob !== channel.pagesRefreshJob) await ctx.db.patch(channel._id, { pagesRefreshJob });
}

// GitHub uses 403 for both insufficient access and throttling. Only retry
// the latter. https://docs.github.com/rest/using-the-rest-api/rate-limits-for-the-rest-api
function rateLimitResponse(result: BoundedResponse, retryAfter: number, exhausted: boolean) {
  const { body, status } = result;
  const message = body && typeof body === "object" && "message" in body ? body.message : undefined;
  return (
    status === 429 ||
    (status === 403 && (exhausted || retryAfter > 0 || (typeof message === "string" && /rate limit/i.test(message))))
  );
}
function retryDelay(result: BoundedResponse | null) {
  if (!result) return 60_000;
  const { status, headers } = result;
  const retryAfter = Number(headers.get("retry-after"));
  const exhausted = headers.get("x-ratelimit-remaining") === "0";
  const rateLimited = rateLimitResponse(result, retryAfter, exhausted);
  if (!rateLimited && status !== 408 && status < 500) return;
  const resetAt = exhausted ? Number(headers.get("x-ratelimit-reset")) * 1000 : 0;
  return Math.max(
    60_000,
    Number.isSafeInteger(retryAfter) ? retryAfter * 1000 : 0,
    Number.isSafeInteger(resetAt) ? resetAt - Date.now() : 0,
  );
}

export const refresh = internalAction({
  args: { retry: v.optional(v.boolean()) },
  returns: v.union(v.literal("disabled"), v.literal("requested"), v.literal("retry_scheduled")),
  handler: async (ctx, { retry }): Promise<"disabled" | "requested" | "retry_scheduled"> => {
    const token = pagesToken();
    if (!token) return "disabled";
    // GitHub receives no display data. Only the publisher reads the public files.
    const result = await boundedFetch(
      "https://api.github.com/repos/BITRATE-Labs/vrdex-displays/actions/workflows/pages.yml/dispatches",
      {
        method: "POST",
        redirect: "error",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "User-Agent": "VRDex-Orbit",
          // https://docs.github.com/rest/about-the-rest-api/api-versions
          "X-GitHub-Api-Version": "2026-03-10",
        },
        body: JSON.stringify({ ref: "main" }),
      },
    ).catch(() => null);
    if (result?.ok) return "requested";
    // A timeout can occur after GitHub has accepted the dispatch. Re-reading
    // the current export and skipping unchanged files makes one retry safe.
    const delay = retry ? undefined : retryDelay(result);
    if (delay !== undefined) {
      await ctx.scheduler.runAfter(delay, internal.worldDisplayPages.refresh, { retry: true });
      return "retry_scheduled";
    }
    if (!result) throw new Error("Orbit Pages refresh request failed");
    throw new Error(`Orbit Pages refresh returned HTTP ${result.status}`);
  },
});
