import { v } from "convex/values";
import { mutation, type MutationCtx } from "./_generated/server";
import { createDiscovery } from "./e2eHomeTimeline.discovery";
import { createSchedule } from "./e2eHomeTimeline.schedule";
import { createArgs, type Fixture } from "./e2eHomeTimeline.fixture";
import { requireLocalDeployment } from "./_localDeployment";
function guard(secret: string, runId: string) {
  // Convex bundles set NODE_ENV=production even locally. The deployment-owned
  // cloud URL is the authoritative boundary; Next also refuses production builds.
  requireLocalDeployment();
  if (
    process.env.VERCEL_ENV === "production" ||
    process.env.VRDEX_ENABLE_E2E_HELPERS !== "true" ||
    !process.env.VRDEX_E2E_CONVEX_SECRET?.trim() ||
    secret !== process.env.VRDEX_E2E_CONVEX_SECRET.trim()
  )
    throw Error("Timeline fixture unavailable");
  if (!/^playwright-timeline-[a-z0-9-]{8,48}$/.test(runId)) throw Error("Invalid fixture run ID");
}
export const create = mutation({
  args: createArgs,
  handler: async (ctx, args) => {
    guard(args.secret, args.runId);
    if (
      !Number.isSafeInteger(args.startAt) ||
      args.startAt < Date.UTC(2020, 0, 1) ||
      args.startAt > Date.UTC(2099, 0, 1)
    )
      throw Error("Invalid fixture start");
    for (let i = 0; i < 8; i++)
      if (
        await ctx.db
          .query("events")
          .withIndex("by_slug", (q) => q.eq("slug", `${args.runId}-${i}`))
          .first()
      )
        throw Error("Fixture run already exists");
    const fixture: Fixture = { ctx, args, profileIds: [], eventIds: [], slotIds: [], lineupEntryIds: [] };
    if (args.scenario?.startsWith("discovery")) await createDiscovery(fixture);
    else await createSchedule(fixture);
    const { eventIds, slotIds, profileIds, lineupEntryIds } = fixture;
    return { runId: args.runId, eventIds, slotIds, profileIds, lineupEntryIds };
  },
});
async function removeEvents(ctx: MutationCtx, args: { runId: string }) {
  const count = { events: 0, profiles: 0, slots: 0 };
  let lineupEntries = 0;
  for (let i = 0; i < 246; i++) {
    const e = await ctx.db
      .query("events")
      .withIndex("by_slug", (q) => q.eq("slug", `${args.runId}-${i}`))
      .unique();
    if (!e) continue;
    if (e.sourceLabel !== args.runId) throw Error("Fixture ownership mismatch");
    const slots = await ctx.db
      .query("eventSlots")
      .withIndex("by_eventId", (q) => q.eq("eventId", e._id))
      .collect();
    for (const slot of slots) {
      if (slot.sourceLabel !== args.runId) throw Error("Fixture slot ownership mismatch");
      await ctx.db.delete(slot._id);
      count.slots++;
    }
    const lineup = await ctx.db
      .query("eventLineupEntries")
      .withIndex("by_eventId_position", (q) => q.eq("eventId", e._id))
      .collect();
    for (const row of lineup) {
      if (!row.clientKey.startsWith(`${args.runId}-lineup-`)) throw Error("Fixture lineup ownership mismatch");
      await ctx.db.delete(row._id);
      lineupEntries++;
    }
    await ctx.db.delete(e._id);
    count.events++;
  }
  return { count, lineupEntries };
}

export const cleanup = mutation({
  args: { secret: v.string(), runId: v.string() },
  handler: async (ctx, args) => {
    guard(args.secret, args.runId);
    const { count, lineupEntries } = await removeEvents(ctx, args);
    for (const kind of [
      "community",
      "person",
      "hidden",
      "community2",
      "person2",
      "community3",
      "hidden-community",
      "person3",
      ...Array.from({ length: 28 }, (_, i) => `pad${i}`),
      ...Array.from({ length: 13 }, (_, i) => `roster${i}`),
    ]) {
      const p = await ctx.db
        .query("profiles")
        .withIndex("by_slug", (q) => q.eq("slug", `${args.runId}-${kind}`))
        .unique();
      if (!p) continue;
      if (p.sourceAttribution?.submitter.tokenIdentifier !== `e2e:${args.runId}`)
        throw Error("Fixture ownership mismatch");
      await ctx.db.delete(p._id);
      count.profiles++;
    }
    return { ...count, ...(lineupEntries > 0 ? { lineupEntries } : {}) };
  },
});

export const changeState = mutation({
  args: {
    secret: v.string(),
    runId: v.string(),
    eventIndex: v.number(),
    state: v.union(v.literal("cancelled"), v.literal("hidden"), v.literal("recreate-slot"), v.literal("suppress-host")),
  },
  handler: async (ctx, args) => {
    guard(args.secret, args.runId);
    if (!Number.isInteger(args.eventIndex) || args.eventIndex < 0 || args.eventIndex > 7)
      throw Error("Invalid fixture event");
    const event = await ctx.db
      .query("events")
      .withIndex("by_slug", (q) => q.eq("slug", `${args.runId}-${args.eventIndex}`))
      .unique();
    if (!event || event.sourceLabel !== args.runId) throw Error("Fixture ownership mismatch");
    if (args.state === "suppress-host") {
      const host = event.communityProfileId ? await ctx.db.get(event.communityProfileId) : null;
      if (!host || host.sourceAttribution?.submitter.tokenIdentifier !== `e2e:${args.runId}`)
        throw Error("Fixture host ownership mismatch");
      await ctx.db.patch(host._id, {
        publicSurfacingState: "suppressed",
        updatedAt: Date.now(),
      });
      return;
    }
    if (args.state === "recreate-slot") {
      const slot = await ctx.db
        .query("eventSlots")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .first();
      if (!slot || slot.sourceLabel !== args.runId) throw Error("Fixture slot ownership mismatch");
      const { _id, _creationTime, ...fields } = slot;
      void _creationTime;
      await ctx.db.delete(_id);
      await ctx.db.insert("eventSlots", fields);
      return;
    }
    await ctx.db.patch(
      event._id,
      args.state === "cancelled"
        ? { eventStatus: "cancelled", updatedAt: Date.now() }
        : { publicationState: "draft_private", updatedAt: Date.now() },
    );
  },
});
