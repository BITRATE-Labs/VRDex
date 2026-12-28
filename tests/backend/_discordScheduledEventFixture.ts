import type { TestContext } from "node:test";
import { internal } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { schema } from "./_convexTestSchema";
import { heldImportRows } from "../../convex/_eventIntakeHeld";
import { eventDateForInstant } from "../../convex/_eventSchedule";
import { type ConnectorTest, DAY, GUILD, HOUR, LIVE, installDiscordConnectorEnvironment, seedDiscordAuthority } from "./_discordConnectorFixture";

export { schema };
export { DAY, GUILD, HOUR, ISSUER, LIVE, staff } from "./_discordConnectorFixture";
export const modules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/http.ts": () => import("../../convex/http"),
  "../../convex/discordIntake.ts": () => import("../../convex/discordIntake"),
  "../../convex/eventSync.ts": () => import("../../convex/eventSync"),
  "../../convex/eventConnectors.ts": () => import("../../convex/eventConnectors"),
  "../../convex/eventSyncKinds/discordBoard.ts": () => import("../../convex/eventSyncKinds/discordBoard"),
  "../../convex/eventSyncKinds/discordScheduledEvents.ts": () => import("../../convex/eventSyncKinds/discordScheduledEvents"),
  "../../convex/googleCalendarConnector.ts": () => import("../../convex/googleCalendarConnector"),
};
export const OTHER = "222222222222222222";

installDiscordConnectorEnvironment({
  VRDEX_CONNECTOR_DISCORD_SCHEDULED_EVENTS_ENABLED: "true",
  VRDEX_DISCORD_INTAKE_ENABLED: "true",
  DISCORD_INTAKE_SECRET: "relay-secret",
});

export const iso = (ms: number) => new Date(ms).toISOString();

export type Call = { method: string; path: string; body?: Record<string, unknown> };
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
 // base64 iVBORw==
export function fakeDiscord(test: TestContext, respond: (call: Call) => Response | undefined | Promise<Response | undefined> = () => undefined, artwork = () => new Response(PNG, { headers: { "content-type": "image/png" } })) {
  const calls: Call[] = [];
  test.mock.method(globalThis, "fetch", async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "media.example.test") return artwork();
    const call: Call = { method: init.method ?? "GET", path: url.pathname.replace("/api/v10", ""), ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) };
    calls.push(call);
    return (await respond(call)) ?? (call.method === "DELETE" ? new Response(null, { status: 204 })
      : call.method === "GET" && call.path.endsWith("/scheduled-events") ? Response.json([])
      : call.method === "GET" ? Response.json({ id: call.path.split("/").at(-1), status: 1 })
      : Response.json({ ...call.body, id: call.method === "POST" ? "900000000000000001" : call.path.split("/").at(-1) }));
  });
  return calls;
}
export const said = (calls: Call[]) => calls.map((call) => `${call.method} ${call.path}`);

function eventBase(startAt: number, timezone = "UTC") {
  return { title: "Afterglow Harbor Sessions", sortTitle: "afterglow harbor sessions", summary: "Deep house by the water.", venueLabel: "The Lighthouse", posterImageUrl: "https://media.example.test/poster.png",
    scheduleKind: "timed", startAt, sortAt: startAt, eventDate: eventDateForInstant(startAt, timezone), endAt: startAt + 3 * HOUR, timezone,
    eventStatus: "scheduled", publicationState: "published", sourceType: "community", sourceLabel: "Fixture", updatedAt: 1 } as const;
}
type Seed = Partial<Doc<"events">> & { link?: string; linkState?: Doc<"eventSyncLinks">["state"] };

export async function seed(t: ConnectorTest, events: Seed[], connector: Partial<Doc<"eventConnectors">> = {}) {
  const now = Date.now();
  return t.run(async (ctx) => {
    const { userId, communityProfileId } = await seedDiscordAuthority(ctx.db, now);
    const connectorId = await ctx.db.insert("eventConnectors", { communityProfileId, kind: "discord_scheduled_events", direction: "bidirectional", mode: "hold", authorityUserId: userId, target: { guildId: GUILD }, state: "active", createdAt: now, updatedAt: now, ...connector });
    const eventIds: Id<"events">[] = [];
    for (const [index, { link, linkState, ...event }] of events.entries()) {
      const eventId = await ctx.db.insert("events", { ...eventBase(event.startAt ?? now + 2 * DAY, event.timezone), slug: `night-${index}`, communityProfileId, ...event });
      if (link) await ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: link, state: linkState ?? "linked", createdAt: now, updatedAt: now });
      eventIds.push(eventId);
    }
    return { now, userId, communityProfileId, connectorId, eventIds };
  });
}
type SyncJob = Pick<Doc<"eventSyncJobs">, "connectorId" | "eventId" | "kind"> & { payload?: unknown };

export function seedJob(t: ConnectorTest, job: SyncJob, state: "pending" | "running" = "pending") {
  return t.run((ctx) => ctx.db.insert("eventSyncJobs", {
    payload: null,
    ...job,
    dueAt: 0,
    attempts: state === "running" ? 1 : 0,
    state,
    createdAt: 0,
    updatedAt: 0,
  }));
}

export async function runJob(t: ConnectorTest, job: SyncJob) {
  const jobId = await seedJob(t, job);
  await t.action(internal.eventSync.runJob, { jobId });
  return t.run((ctx) => ctx.db.get(jobId));
}
export const all = <T extends "eventSyncJobs" | "eventSyncLinks" | "eventIntakeDrafts" | "events">(t: ConnectorTest, table: T) => t.run((ctx) => ctx.db.query(table).collect());
export const discordEvent = (startAt: number, overrides: Record<string, unknown> = {}) => ({
  id: LIVE, guild_id: GUILD, channel_id: null, creator_id: "333333333333333333", name: "Afterglow Harbor Sessions", description: "Deep house by the water.",
  scheduled_start_time: iso(startAt), scheduled_end_time: iso(startAt + 3 * HOUR), privacy_level: 2, status: 1, entity_type: 3, entity_id: null,
  entity_metadata: { location: "The Lighthouse" }, image: null, recurrence_rule: null, ...overrides,
});

export const upsert = (t: ConnectorTest, s: { connectorId: Id<"eventConnectors">; eventIds: Id<"events">[] }, index = 0) =>
  runJob(t, { connectorId: s.connectorId, eventId: s.eventIds[index], kind: "export_upsert" });
export const linkOf = async (t: ConnectorTest, eventId: Id<"events">) => (await all(t, "eventSyncLinks")).find((link) => link.eventId === eventId) ?? null;
export const PATH = `/guilds/${GUILD}/scheduled-events`;

export const importJob = (t: ConnectorTest, connectorId: Id<"eventConnectors">, action: string, event: unknown, receivedAt = Date.now()) =>
  runJob(t, { connectorId, kind: "import_item", payload: { action, event, receivedAt } });
export const patchLink = (t: ConnectorTest, eventId: Id<"events">, patch: Partial<Doc<"eventSyncLinks">>) => t.run(async (ctx) => {
  const link = await ctx.db.query("eventSyncLinks").withIndex("by_eventId", (q) => q.eq("eventId", eventId)).unique();
  await ctx.db.patch(link!._id, patch);
});
export const weekly = (start: number) => ({ start: iso(start), end: null, frequency: 2, interval: 1, by_weekday: [(new Date(start).getUTCDay() + 6) % 7], by_n_weekday: null, by_month: null, by_month_day: null, by_year_day: null, count: null });
export const EVENT_LINE = "Deep house by the water.\n\nhttps://vrdex.test/afterglow-social/events/night-0";

export const heldRows = (t: ConnectorTest, communityProfileId: Id<"profiles">) => t.run(async (ctx) => heldImportRows(ctx.db, (await ctx.db.get(communityProfileId))!, Date.now()));

export const applyReconcile = (t: ConnectorTest, connectorId: Id<"eventConnectors">, items: unknown[]) =>
  t.mutation(internal.eventSyncKinds.discordScheduledEvents.applyReconcile, { connectorId, items, receivedAt: Date.now() });
