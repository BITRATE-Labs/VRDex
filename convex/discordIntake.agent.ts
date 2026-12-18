import { EventIntakePatchSchema, type EventIntakeFields } from "../packages/api-contracts/src/event-intake";
import { findRunLink } from "./_discordIntake";
import { DISCORD_MESSAGE_URL } from "./_eventIntake";
import { pendingHeldDrafts, promoteHeldFields } from "./_eventIntakeHeld";
import { getEventBySlug } from "./_eventSlugs";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery } from "./_generated/server";
import { DAY_MS } from "./discordIntake.admission";
import { DRAFT_SLUG, agentDraft } from "./discordIntake.finish";
import { correctionFields } from "./eventCorrections";
import { v } from "convex/values";

const AGENT_EVENT_LIMIT = 40;

const agentEvent = (event: Doc<"events"> | null, communityProfileId: Id<"profiles">): event is Doc<"events"> =>
  event !== null &&
  event.communityProfileId === communityProfileId &&
  event.publicationState === "published" &&
  event.moderationRemovedAt === undefined &&
  Boolean(event.slug);

/** The agent's `list_events`: events this run's posts already produced, the community's events from a week ago to 90 days out, then this connector's held drafts. */
export const listEventsForAgent = internalQuery({
  args: { runId: v.id("discordIntakeRuns"), limit: v.number() },
  returns: v.array(
    v.object({
      slug: v.string(),
      title: v.string(),
      eventDate: v.union(v.string(), v.null()),
      start: v.union(v.string(), v.null()),
      lineupSummary: v.string(),
    }),
  ),
  handler: async (ctx, { runId, limit }) => {
    const run = await ctx.db.get(runId);
    const connector = run && (await ctx.db.get(run.connectorId));
    if (!run || !connector) return [];
    const { communityProfileId } = connector;
    const day = (offset: number) => new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
    const { priorEventIds } = await findRunLink(ctx.db, connector._id, run.triggerMessageIds);
    const prior = await Promise.all(priorEventIds.map((id) => ctx.db.get(id)));
    // ponytail: unpublished or removed rows in the first 40 of the window shorten the list; read further if communities stage many drafts.
    const window = await ctx.db
      .query("events")
      .withIndex("by_communityProfileId_eventDate", (q) =>
        q.eq("communityProfileId", communityProfileId).gte("eventDate", day(-7)).lte("eventDate", day(90)),
      )
      .take(AGENT_EVENT_LIMIT);
    const cap = Math.max(0, Math.min(limit, AGENT_EVENT_LIMIT));
    const held = (await pendingHeldDrafts(ctx.db, connector._id, Date.now()))
      .filter(({ draft }) => draft._id !== run.draftId)
      .slice(0, cap);
    // The calendar gives way first, so the draft a late flyer belongs to is never cut; the run's own prior events stay.
    const live = prior.filter((event) => agentEvent(event, communityProfileId));
    const events = [
      ...new Map(
        [...live, ...window.filter((event) => agentEvent(event, communityProfileId))].map((event) => [
          event._id,
          event,
        ]),
      ).values(),
    ].slice(0, Math.max(cap - held.length, live.length));
    const rows = await Promise.all(
      events.map(async (event) => {
        const fields = await correctionFields(ctx.db, event);
        return {
          slug: event.slug!,
          title: event.title,
          eventDate: fields.eventDate ?? null,
          start: fields.timeTba ? null : (fields.start?.time ?? null),
          lineupSummary: (fields.lineup ?? [])
            .slice(0, 6)
            .map((row) => row.performerLabel)
            .join(", "),
        };
      }),
    );
    const drafts = held.map(({ draft }) => {
      const fields = promoteHeldFields(EventIntakePatchSchema.parse(draft.fields), "");
      return {
        slug: `${DRAFT_SLUG}${draft._id}`,
        title: fields.title ?? "",
        eventDate: fields.eventDate ?? null,
        start: fields.timeTba ? null : (fields.start?.time ?? null),
        lineupSummary: "",
      };
    });
    return [...rows, ...drafts].slice(0, cap);
  },
});

// Only the fields a public event page shows; private draft fields never reach the agent.
const PUBLIC_EVENT_FIELDS = [
  "communitySlug",
  "title",
  "eventDate",
  "timeTba",
  "timezone",
  "start",
  "end",
  "doors",
  "venueLabel",
  "worldSlug",
  "sourceUrl",
  "summary",
  "lineup",
] as const;

const publicEventFields = (all: EventIntakeFields) =>
  Object.fromEntries(
    PUBLIC_EVENT_FIELDS.flatMap((key) => (all[key] === undefined ? [] : [[key, all[key]]])),
  ) as EventIntakeFields;

/** The agent's `get_event`: a published event of the connector's community, with the `updatedAt` an update must still match, or a held draft of this connector as it would publish. */
export const getEventForAgent = internalQuery({
  args: { runId: v.id("discordIntakeRuns"), slug: v.string() },
  returns: v.union(v.null(), v.object({ fields: v.any(), updatedAt: v.number() })),
  handler: async (ctx, { runId, slug }): Promise<{ fields: EventIntakeFields; updatedAt: number } | null> => {
    const run = await ctx.db.get(runId);
    const connector = run && (await ctx.db.get(run.connectorId));
    if (!connector) return null;
    if (slug.startsWith(DRAFT_SLUG)) {
      const named = await agentDraft(ctx.db, connector._id, slug, Date.now());
      const community = await ctx.db.get(connector.communityProfileId);
      if (!named || !community) return null;
      const promoted = promoteHeldFields(EventIntakePatchSchema.parse(named.draft.fields), community.slug);
      // The draft keeps the post's own URL for staff; it is not a public field.
      if (promoted.sourceUrl && DISCORD_MESSAGE_URL.test(promoted.sourceUrl)) delete promoted.sourceUrl;
      return { fields: publicEventFields(promoted), updatedAt: named.draft.updatedAt };
    }
    const event = await getEventBySlug(ctx.db, slug);
    if (!agentEvent(event, connector.communityProfileId)) return null;
    return { fields: publicEventFields(await correctionFields(ctx.db, event)), updatedAt: event.updatedAt };
  },
});
