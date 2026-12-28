import { paginationOptsValidator, type PaginationResult, type PaginationOptions } from "convex/server";
import { ConvexError, v } from "convex/values";
import { type QueryCtx, type MutationCtx, mutation, query } from "./_generated/server";
import { openPersonalIntakeDrafts, resolvePersonalSubmission } from "./_eventIntake";
import type { Doc, Id } from "./_generated/dataModel";
import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import {
  managedCommunitiesForBrowser,
  canUpdateEvent,
  eventOutputConfigurationLocked,
  recordEventAuditEvent,
} from "./events";
import { getBrowserAdminMode } from "./adminMode";
import { dateOnlyEventsEnabled } from "./_eventSchedule";
import { EventIntakePatchSchema } from "../packages/api-contracts/src/event-intake";
import { canReadProfile } from "./_profilePermissions";
import {
  canDiscardManagedDraft,
  canonicalInventoryRow,
  intakeInventoryRow,
  inventoryCriteria,
  inventoryPagination,
  matchesInventory,
  type InventoryCriteria,
  type InventoryRow,
  type InventorySource,
} from "./_eventInventory";
import { HELD_IMPORT_LIMIT, heldImportRows, type HeldImportRow } from "./_eventIntakeHeld";

type Communities = Awaited<ReturnType<typeof managedCommunitiesForBrowser>>;
type Session = Awaited<ReturnType<typeof requireActiveBrowserSessionSubject>>;
type CanonicalSource = Exclude<InventorySource, { kind: "intake" }>;
type PageScope = {
  user: Session["user"];
  subject: Session["subject"];
  criteria: InventoryCriteria;
  communities: Communities;
  native: PaginationOptions;
};
function inventorySources(communities: Communities, draftSection?: "personal" | Id<"profiles">) {
  const allSources: InventorySource[] = [
    { kind: "intake", key: "intake" },
    ...communities.map(
      ({ profile }): InventorySource => ({ kind: "community", key: `community:${profile._id}`, profile }),
    ),
    { kind: "contributions", key: "contributions" },
  ];
  return draftSection === undefined
    ? allSources
    : allSources.filter((source) =>
        draftSection === "personal"
          ? source.kind === "intake"
          : source.kind === "community" && source.profile._id === draftSection,
      );
}
async function draftPage(ctx: QueryCtx, { user, criteria, communities, native }: PageScope) {
  const candidates = await openPersonalIntakeDrafts(ctx.db, user._id, criteria.asOf).order("desc").paginate(native);
  const page: InventoryRow[] = [];
  const now = Date.now();
  for (const draft of candidates.page) {
    if (draft.expiresAt <= now) continue;
    const fields = EventIntakePatchSchema.parse(draft.fields);
    const profile = fields.communitySlug
      ? await ctx.db
          .query("profiles")
          .withIndex("by_slug", (q) => q.eq("slug", fields.communitySlug ?? ""))
          .unique()
      : null;
    const community =
      profile?.profileType === "community" &&
      (canReadProfile("public", profile) || communities.some((entry) => entry.profile._id === profile._id))
        ? profile
        : null;
    const row = intakeInventoryRow(draft, community);
    if (matchesInventory(row, criteria)) page.push(row);
  }
  return { ...candidates, page };
}
function inventoryQuery(ctx: QueryCtx, source: CanonicalSource, { user, criteria }: PageScope) {
  return source.kind === "community"
    ? criteria.view === "drafts"
      ? ctx.db
          .query("events")
          .withIndex(
            dateOnlyEventsEnabled()
              ? "by_communityProfileId_publicationState_eventStatus_sortAt"
              : "by_communityProfileId_publicationState_eventStatus_startAt",
            (q) =>
              q
                .eq("communityProfileId", source.profile._id)
                .eq("publicationState", "draft_private")
                .eq("eventStatus", "scheduled"),
          )
      : ctx.db
          .query("events")
          .withIndex(dateOnlyEventsEnabled() ? "by_communityProfileId_sortAt" : "by_communityProfileId_startAt", (q) =>
            q.eq("communityProfileId", source.profile._id),
          )
    : ctx.db.query("events").withIndex("by_contributorUserId", (q) => q.eq("contributorUserId", user._id));
}
async function managedEvent(
  ctx: QueryCtx,
  event: Doc<"events">,
  { user, subject, communities }: PageScope,
  managementByCommunity: Map<Id<"profiles">, Promise<boolean>>,
) {
  const communityId = event.communityProfileId;
  let managed = false;
  if (communityId && communities.some((entry) => entry.profile._id === communityId)) {
    const permission = managementByCommunity.get(communityId) ?? canUpdateEvent(ctx.db, event, subject, user._id);
    managementByCommunity.set(communityId, permission);
    managed = await permission;
  }
  return managed;
}
async function canonicalPage(ctx: QueryCtx, source: CanonicalSource, scope: PageScope) {
  const scopedEvents = inventoryQuery(ctx, source, scope);
  const { criteria, native } = scope;
  const candidates = await scopedEvents
    .filter((q) => q.eq(q.field("draftDiscardedAt"), undefined))
    .order("desc")
    .paginate(native);
  const page: InventoryRow[] = [];
  const managementByCommunity = new Map<Id<"profiles">, Promise<boolean>>();
  for (const event of candidates.page) {
    if (event.draftDiscardedAt !== undefined) continue;
    const managed = await managedEvent(ctx, event, scope, managementByCommunity);
    if (source.kind === "community" ? !managed : managed) continue;
    const community =
      source.kind === "community"
        ? source.profile
        : event.communityProfileId
          ? await ctx.db.get(event.communityProfileId)
          : null;
    const row = await canonicalInventoryRow({ db: ctx.db, event, community, managed });
    if (matchesInventory(row, criteria)) page.push(row);
  }
  return { ...candidates, page };
}

export const listPage = query({
  args: {
    view: v.union(v.literal("recent"), v.literal("all"), v.literal("upcoming"), v.literal("drafts"), v.literal("past")),
    query: v.string(),
    timeZone: v.string(),
    asOf: v.number(),
    draftSection: v.optional(v.union(v.literal("personal"), v.id("profiles"))),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args): Promise<PaginationResult<InventoryRow>> => {
    const { user, subject } = await requireActiveBrowserSessionSubject(ctx);
    const criteria = inventoryCriteria(args);
    const communities = (await managedCommunitiesForBrowser(ctx, { includeNonPublic: true })).sort((a, b) =>
      a.profile._id < b.profile._id ? -1 : a.profile._id > b.profile._id ? 1 : 0,
    );
    const sources = inventorySources(communities, args.draftSection);
    if (sources.length === 0) return { page: [], isDone: true, continueCursor: "" };
    // This exact membership fingerprint is rebuilt from live authority, never from the cursor.
    const scope = JSON.stringify([
      user._id,
      subject,
      sources.map((source) => source.key),
      criteria,
      dateOnlyEventsEnabled(),
    ]);
    const { source, native, wrap } = inventoryPagination(args.paginationOpts, scope, sources);
    const pageScope = { user, subject, criteria, communities, native };
    const candidates =
      source.kind === "intake" ? await draftPage(ctx, pageScope) : await canonicalPage(ctx, source, pageScope);
    return wrap(candidates);
  },
});

async function discardIntakeDraft(
  ctx: MutationCtx,
  draft: { id: Id<"eventIntakeDrafts">; version: number },
  userId: Id<"users">,
  now: number,
) {
  const row = await ctx.db.get(draft.id);
  if (
    !row ||
    row.actorUserId !== userId ||
    row.connectorId ||
    row.publishedReceiptId ||
    row.resolvedAt !== undefined ||
    row.expiresAt <= now ||
    row.version !== draft.version
  ) {
    throw new ConvexError({ code: "DRAFT_UNAVAILABLE", message: "Draft is unavailable or has changed." });
  }
  if (row.personalSubmissionId) {
    const submission = await ctx.db.get(row.personalSubmissionId);
    if (
      !submission ||
      submission.actorUserId !== userId ||
      submission.draftId !== row._id ||
      submission.preparationStatus === "resolved"
    )
      throw new ConvexError({ code: "DRAFT_UNAVAILABLE", message: "Draft is unavailable." });
    await resolvePersonalSubmission(ctx, row._id, submission._id);
  } else {
    await ctx.db.patch(row._id, { resolvedAt: now, expiresAt: now });
  }
}
export const discardDraft = mutation({
  args: {
    draft: v.union(
      v.object({ kind: v.literal("intake_draft"), id: v.id("eventIntakeDrafts"), version: v.number() }),
      v.object({ kind: v.literal("managed_event"), id: v.id("events"), version: v.number() }),
    ),
  },
  handler: async (ctx, { draft }) => {
    const { userId, subject } = await requireActiveBrowserSessionSubject(ctx);
    const now = Date.now();
    if (draft.kind === "intake_draft") return discardIntakeDraft(ctx, draft, userId, now);
    const event = await ctx.db.get(draft.id);
    if (
      !event ||
      !canDiscardManagedDraft(event) ||
      draft.version !== event.updatedAt ||
      !(await canUpdateEvent(ctx.db, event, subject, userId, Boolean(await getBrowserAdminMode(ctx, userId))))
    )
      throw new ConvexError({ code: "DRAFT_UNAVAILABLE", message: "Draft is unavailable or has changed." });
    const programs = ctx.db.query("eventMediaPrograms").withIndex("by_eventId", (q) => q.eq("eventId", event._id));
    for await (const program of programs) {
      if (await eventOutputConfigurationLocked(ctx.db, program)) {
        throw new ConvexError({ code: "BROADCAST_ACTIVE", message: "Stop the active broadcast first." });
      }
    }
    await ctx.db.patch(event._id, { draftDiscardedAt: now, updatedAt: now });
    await recordEventAuditEvent(ctx.db, {
      eventId: event._id,
      actor: subject,
      actorSurface: "browser",
      action: "draft_discarded",
      now,
    });
  },
});

export const listHeldImports = query({
  args: { communityProfileId: v.optional(v.id("profiles")) },
  handler: async (ctx, { communityProfileId }): Promise<HeldImportRow[]> => {
    const managed = await managedCommunitiesForBrowser(ctx, { includeNonPublic: true });
    const communities = communityProfileId
      ? managed.filter(({ profile }) => profile._id === communityProfileId)
      : managed;
    if (communityProfileId && !communities.length) throw new Error("You do not have access to this action.");
    const now = Date.now();
    // ponytail: builds every row, with N+1 reads per draft, then cuts to the limit, and a failure hides the whole section; page per connector if that grows.
    const rows = (await Promise.all(communities.map(({ profile }) => heldImportRows(ctx.db, profile, now)))).flat();
    return rows.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, HELD_IMPORT_LIMIT);
  },
});
