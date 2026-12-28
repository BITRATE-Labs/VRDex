import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { convexTest, type TestConvex } from "convex-test";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { candidateFromConnectorFields } from "../../convex/_eventCandidateApply";
import { candidatePatch } from "../../apps/web/src/lib/event-intake-source";
import { EventIntakeCandidateSchema } from "../../packages/api-contracts/src/event-intake";
import { carriedFieldsHash } from "../../convex/_eventConnectors";
import { correctionFields } from "../../convex/eventCorrections";
import { exportPayloadFromEvent, fieldsFromVrchatEvent, truncateTitle } from "../../convex/eventSyncKinds/vrchatCalendar";
import {
  schema,
  EVENT_URL,
  GROUP_ID,
  SITE,
  asOwner,
  asStaff,
  eventDoc,
  modules,
  seedEvent,
  seedVrchatConnector,
  setupEnv,
  vrchatItem,
} from "./_vrchatCalendarFixture";

describe("vrchat calendar mapping", () => {
  const long = "Bass Temple presents an extremely long night of low frequencies and friends";

  it("truncates titles to 64 characters with an ellipsis", () => {
    assert.equal(truncateTitle("Bass Temple"), "Bass Temple");
    assert.equal(truncateTitle("x".repeat(64)), "x".repeat(64));
    assert.equal(truncateTitle("x".repeat(65)), "x".repeat(63) + "…");
    assert.equal(truncateTitle(long).length, 64);
    // A cut landing inside a surrogate pair drops the whole pair.
    assert.equal(truncateTitle("x".repeat(62) + "🎶🎶"), "x".repeat(62) + "…");
  });

  it("appends world names and the event URL as the last paragraph", () => {
    assert.deepEqual(exportPayloadFromEvent(eventDoc(), { eventUrl: EVENT_URL, worldNames: ["Harbor Club", "Night Market"], artworkUrl: "https://media.vrdex.test/poster.png" }), {
      title: "Bass Temple", description: "Weekly bass night.\n\nHarbor Club, Night Market\n" + EVENT_URL,
      startsAt: "2026-11-08T01:00:00.000Z", endsAt: "2026-11-08T04:00:00.000Z", imageUrl: "https://media.vrdex.test/poster.png", accessType: "group",
    });
    assert.equal(exportPayloadFromEvent(eventDoc({ summary: undefined }), { eventUrl: EVENT_URL, worldNames: [] }).description, EVENT_URL);
    assert.equal(exportPayloadFromEvent(eventDoc({ endAt: undefined }), { eventUrl: EVENT_URL, worldNames: [] }).endsAt, "2026-11-08T05:00:00.000Z");
  });

  it("round-trips a long-titled event with no end to the runner's carried hash", async () => {
    const t = convexTest({ schema, modules });
    const { communityProfileId } = await seedVrchatConnector(t, { connector: false });
    const eventId = await seedEvent(t, communityProfileId, { title: long, endAt: undefined });
    const event = (await t.run((ctx) => ctx.db.get(eventId)))!;
    const out = exportPayloadFromEvent(event, { eventUrl: EVENT_URL, worldNames: ["Harbor Club"] });
    const back = fieldsFromVrchatEvent(vrchatItem({ ...out }), "UTC", SITE, event);
    assert.equal(back.title, long);
    assert.equal(back.end, null);
    const vrdex = await t.run((ctx) => correctionFields(ctx.db, event));
    assert.equal(carriedFieldsHash("vrchat_calendar", back), carriedFieldsHash("vrchat_calendar", vrdex));
  });

  async function roundTrip(overrides: Partial<Doc<"events">>, zone: string) {
    const t = convexTest({ schema, modules });
    const { communityProfileId } = await seedVrchatConnector(t, { connector: false });
    const eventId = await seedEvent(t, communityProfileId, overrides);
    const event = (await t.run((ctx) => ctx.db.get(eventId)))!;
    const back = fieldsFromVrchatEvent(vrchatItem({ ...exportPayloadFromEvent(event, { eventUrl: EVENT_URL, worldNames: ["Harbor Club"] }) }), zone, SITE, event);
    const vrdex = await t.run((ctx) => correctionFields(ctx.db, event));
    assert.equal(carriedFieldsHash("vrchat_calendar", back), carriedFieldsHash("vrchat_calendar", vrdex));
    return back;
  }

  it("reads a timezone-less linked event in UTC, as correctionFields does, under a non-UTC connector", async () => {
    const back = await roundTrip({ timezone: undefined, eventDate: "2026-11-08" }, "America/New_York");
    assert.equal(back.timezone, "UTC");
  });

  it("round-trips a New York event on the fall-back date that ends after local midnight", async () => {
    // Starts in the repeated 01:30 hour (EST, the later one) and ends 00:30 the next local day.
    const startAt = Date.parse("2026-11-01T06:30:00.000Z");
    const back = await roundTrip({ eventDate: "2026-11-01", startAt, sortAt: startAt, endAt: Date.parse("2026-11-02T05:30:00.000Z") }, "America/New_York");
    assert.deepEqual([back.eventDate, back.start, back.end], ["2026-11-01", { time: "01:30", occurrence: "later" }, { time: "00:30", dayOffset: 1 }]);
  });

  it("reads an end that is not after the start, or beyond the schema's day offset, as no end", () => {
    const read = (endsAt: string) => fieldsFromVrchatEvent(vrchatItem({ endsAt }), "UTC", SITE, null).end;
    assert.equal(read("2026-11-08T01:00:00.000Z"), null);
    assert.equal(read("2026-11-07T23:00:00.000Z"), null);
    assert.equal(read("2026-11-16T01:00:00.000Z"), null);
    assert.equal(read("not a date"), null);
    assert.deepEqual(read("2026-11-15T01:00:00.000Z"), { time: "01:00", dayOffset: 7 });
  });

  it("keeps surrogate pairs whole in the summary and accepts a site URL with a trailing slash", () => {
    const summary = (description: string, siteUrl = SITE) => fieldsFromVrchatEvent(vrchatItem({ description }), "UTC", siteUrl, null).summary;
    assert.equal(summary("y".repeat(239) + "🎶"), "y".repeat(239));
    assert.equal(summary("y".repeat(237) + "  🎶"), "y".repeat(237));
    assert.equal(summary("Weekly bass night.\n\n" + EVENT_URL, SITE + "/"), "Weekly bass night.");
  });

  it("reads an unlinked item in the connector zone and strips only the appended paragraph", () => {
    const fields = fieldsFromVrchatEvent(vrchatItem({ description: "Weekly bass night.\n\nHarbor Club\n" + EVENT_URL }), "America/New_York", SITE, null);
    assert.deepEqual([fields.title, fields.eventDate, fields.timezone, fields.start, fields.end, fields.summary],
      ["Bass Temple", "2026-11-07", "America/New_York", { time: "20:00" }, { time: "23:00" }, "Weekly bass night."]);
    const foreign = fieldsFromVrchatEvent(vrchatItem({ description: "Doors at 8.\n\nBring friends." }), "UTC", SITE, null);
    assert.equal(foreign.summary, "Doors at 8.\n\nBring friends.");
    assert.equal(fieldsFromVrchatEvent(vrchatItem({ description: "y".repeat(300) }), "UTC", SITE, null).summary!.length, 240);
  });
});

describe("candidateFromConnectorFields", () => {
  it("gives every carried field explicit connector evidence that candidatePatch reads back as the same fields", () => {
    const fields = fieldsFromVrchatEvent(vrchatItem({ endsAt: "2026-11-08T06:00:00.000Z" }), "America/New_York", SITE, null);
    const candidate = candidateFromConnectorFields("vrchat_calendar", fields, { kind: "new" });
    EventIntakeCandidateSchema.parse(candidate);
    assert.deepEqual(candidate.event, {
      title: "Bass Temple", communitySlug: null, eventDate: "2026-11-07", start: "20:00", end: "01:00", startDate: "2026-11-07", endDate: "2026-11-08",
      timezone: "America/New_York", venueLabel: null, summary: "Weekly bass night.", sourceUrl: null,
    });
    assert.deepEqual([candidate.lineup, candidate.questions, candidate.decision], [[], [], { kind: "new" }]);
    assert.deepEqual(candidate.evidence.map((row) => row.fieldPath), ["event.title", "event.eventDate", "event.start", "event.end", "event.timezone", "event.summary", "event.timeTba"]);
    assert.ok(candidate.evidence.every((row) => row.origin === "connector" && row.assessment === "explicit" && row.excerpt === null));
    const { timeTba: _timeTba, ...rest } = fields;
    assert.deepEqual(candidatePatch(candidate).tentative, { ...rest, start: { time: "20:00", dayOffset: 0 } });
    assert.equal(carriedFieldsHash("vrchat_calendar", { ...candidatePatch(candidate).tentative, timeTba: false }), carriedFieldsHash("vrchat_calendar", fields));
    // A field given as null is still explicit, so an update clears it.
    assert.deepEqual(candidateFromConnectorFields("vrchat_calendar", { end: null }, { kind: "new" }).evidence.map((row) => row.fieldPath), ["event.end"]);
  });
});

describe("vrchat calendar connect gate", () => {
  beforeEach(setupEnv);
  const args = (communityProfileId: Id<"profiles">) => ({ communityProfileId, kind: "vrchat_calendar" as const, direction: "export" as const, mode: "hold" as const, target: { timezone: "America/New_York", groupId: "grp_99999999-9999-9999-9999-999999999999" } });
  const connectors = (t: TestConvex<typeof schema>) => t.run((ctx) => ctx.db.query("eventConnectors").collect());

  it("refuses without an assigned collector account or the calendar feature", async () => {
    for (const options of [{ assigned: false }, { features: ["posts"] }]) {
      const t = convexTest({ schema, modules });
      const { communityProfileId } = await seedVrchatConnector(t, { ...options, connector: false });
      await assert.rejects(asOwner(t).mutation(api.eventConnectors.create, args(communityProfileId)), /CONNECTOR_UNAVAILABLE/);
      assert.deepEqual(await asOwner(t).query(api.vrchatCalendarConnector.availability, { communityProfileId }), { enabled: true, ready: false });
    }
  });

  it("refuses an authority without manage_events", async () => {
    const t = convexTest({ schema, modules });
    const { communityProfileId } = await seedVrchatConnector(t, { authority: "integrations_only", connector: false });
    await assert.rejects(asStaff(t).mutation(api.eventConnectors.create, args(communityProfileId)), /CONNECTOR_FORBIDDEN/);
    assert.equal((await connectors(t)).length, 0);
    assert.deepEqual(await asStaff(t).query(api.vrchatCalendarConnector.availability, { communityProfileId }), { enabled: true, ready: false });
  });

  it("requires durable event authority for connector creation and resumption even in Admin mode", async () => {
    const t = convexTest({ schema, modules: {
      ...modules, "../../convex/adminMode.ts": () => import("../../convex/adminMode"),
    } });
    const { communityProfileId, connectorId } = await seedVrchatConnector(t);
    const issuer = process.env.CLERK_JWT_ISSUER_DOMAIN!;
    const identity = { subject: "operator", issuer, tokenIdentifier: issuer + "|operator", emailVerified: true, sid: "sess_calendarAdmin" };
    await t.run(async ctx => {
      const userId = await ctx.db.insert("users", { clerkUserId: identity.subject, email: "admin@example.test" });
      await ctx.db.insert("accountFeatureGrants", {
        userId, feature: "super_admin", state: "active",
        grantedBy: { subject: "owner", issuer, tokenIdentifier: issuer + "|owner" },
        grantedAt: Date.now(), updatedAt: Date.now(),
      });
      await ctx.db.patch(connectorId!, { state: "paused", lastError: "authority_lost" });
    });
    const admin = t.withIdentity(identity);
    await admin.mutation(api.adminMode.setEnabled, { enabled: true });
    assert.deepEqual(await admin.query(api.vrchatCalendarConnector.availability, { communityProfileId }), { enabled: true, ready: false });
    await assert.rejects(admin.mutation(api.eventConnectors.create, args(communityProfileId)), /CONNECTOR_FORBIDDEN/);
    await assert.rejects(admin.mutation(api.eventConnectors.update, { connectorId: connectorId!, state: "active" }), /CONNECTOR_FORBIDDEN/);
    assert.equal((await t.run(ctx => ctx.db.get(connectorId!)))?.state, "paused");
    assert.equal((await connectors(t)).length, 1);
  });

  it("accepts staff holding both manage_integrations and manage_events", async () => {
    const t = convexTest({ schema, modules });
    const { communityProfileId } = await seedVrchatConnector(t, { authority: "integrations_only", connector: false });
    await t.run(async (ctx) => {
      const role = (await ctx.db.query("communityRoles").first())!;
      await ctx.db.patch(role._id, { permissions: ["manage_integrations", "manage_events"] });
    });
    assert.deepEqual(await asStaff(t).query(api.vrchatCalendarConnector.availability, { communityProfileId }), { enabled: true, ready: true });
    await asStaff(t).mutation(api.eventConnectors.create, args(communityProfileId));
    assert.equal((await connectors(t)).length, 1);
  });

  it("refuses with the kind flag off", async () => {
    const t = convexTest({ schema, modules });
    const { communityProfileId } = await seedVrchatConnector(t, { connector: false });
    process.env.VRDEX_CONNECTOR_VRCHAT_CALENDAR_ENABLED = "false";
    await assert.rejects(asOwner(t).mutation(api.eventConnectors.create, args(communityProfileId)), /CONNECTOR_UNAVAILABLE/);
    assert.deepEqual(await asOwner(t).query(api.vrchatCalendarConnector.availability, { communityProfileId }), { enabled: false, ready: false });
  });

  it("availability requires connector authority and reports a ready community", async () => {
    const t = convexTest({ schema, modules });
    const { communityProfileId } = await seedVrchatConnector(t, { connector: false });
    await t.run((ctx) => ctx.db.insert("users", { clerkUserId: "staff" }));
    await assert.rejects(asStaff(t).query(api.vrchatCalendarConnector.availability, { communityProfileId }), /CONNECTOR_FORBIDDEN/);
    assert.deepEqual(await asOwner(t).query(api.vrchatCalendarConnector.availability, { communityProfileId }), { enabled: true, ready: true });
  });

  it("creates with the integration's group and enqueues a reconcile", async () => {
    const t = convexTest({ schema, modules });
    const { communityProfileId } = await seedVrchatConnector(t, { connector: false });
    const connectorId = await asOwner(t).mutation(api.eventConnectors.create, args(communityProfileId));
    assert.deepEqual((await t.run((ctx) => ctx.db.get(connectorId)))!.target, { groupId: GROUP_ID, timezone: "America/New_York" });
    assert.deepEqual((await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).map((j) => j.kind), ["reconcile"]);
  });

  it("takes a timezone-only target, ignores a caller's calendar, and falls back to UTC", async () => {
    const stored = async (target: Record<string, string>) => {
      const t = convexTest({ schema, modules });
      const { communityProfileId } = await seedVrchatConnector(t, { connector: false });
      const connectorId = await asOwner(t).mutation(api.eventConnectors.create, { ...args(communityProfileId), target });
      return (await t.run((ctx) => ctx.db.get(connectorId)))!.target;
    };
    assert.deepEqual(await stored({ timezone: "Asia/Tokyo" }), { groupId: GROUP_ID, timezone: "Asia/Tokyo" });
    assert.deepEqual(await stored({ timezone: "Asia/Tokyo", calendarId: "cal", groupName: "Renamed" }), { groupId: GROUP_ID, timezone: "Asia/Tokyo" });
    assert.deepEqual(await stored({ timezone: "Not/AZone" }), { groupId: GROUP_ID, timezone: "UTC" });
    assert.deepEqual(await stored({}), { groupId: GROUP_ID, timezone: "UTC" });
  });

  // The owner's connector, paused, with a staffer who holds only manage_integrations.
  async function pausedForResume(t: TestConvex<typeof schema>) {
    const { connectorId } = await seedVrchatConnector(t, { authority: "integrations_only" });
    const owner = await t.run(async (ctx) => {
      const { userId } = (await ctx.db.query("profileOwners").first())!;
      await ctx.db.patch(connectorId!, { state: "paused", lastError: "authority_lost", authorityUserId: userId });
      return userId;
    });
    return { connectorId: connectorId!, owner };
  }

  it("refuses a resume by an authority without manage_events and leaves the connector unchanged", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await pausedForResume(t);
    const before = (await t.run((ctx) => ctx.db.get(connectorId)))!;
    await assert.rejects(asStaff(t).mutation(api.eventConnectors.update, { connectorId, state: "active" }), /CONNECTOR_FORBIDDEN/);
    assert.deepEqual(await t.run((ctx) => ctx.db.get(connectorId)), before);
    assert.equal((await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).length, 0);
  });

  it("still lets that staffer change a paused connector's direction, and the owner resume it", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, owner } = await pausedForResume(t);
    await asStaff(t).mutation(api.eventConnectors.update, { connectorId, direction: "bidirectional" });
    await asOwner(t).mutation(api.eventConnectors.update, { connectorId, state: "active" });
    const connector = (await t.run((ctx) => ctx.db.get(connectorId)))!;
    assert.deepEqual([connector.state, connector.lastError, connector.authorityUserId, connector.direction], ["active", undefined, owner, "bidirectional"]);
    assert.deepEqual((await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).map((j) => j.kind), ["reconcile"]);
  });

  it("hides the calendar feature while the kind flag is off, without touching what is stored", async () => {
    const t = convexTest({ schema, modules });
    const { communityProfileId, integrationId } = await seedVrchatConnector(t, { connector: false });
    const features = async () => (await asOwner(t).query(api.clubConnection.get, { communityProfileId, freshnessNonce: "n" }))!.features.map((row) => row.feature);
    assert.ok((await features()).includes("calendar"));
    process.env.VRDEX_CONNECTOR_VRCHAT_CALENDAR_ENABLED = "false";
    assert.ok(!(await features()).includes("calendar"));
    assert.deepEqual((await t.run((ctx) => ctx.db.get(integrationId)))!.enabledFeatures, ["calendar"]);
  });

  it("refuses a second live connector for the group whatever group the caller names", async () => {
    const t = convexTest({ schema, modules });
    const { communityProfileId } = await seedVrchatConnector(t, { connector: false });
    await asOwner(t).mutation(api.eventConnectors.create, args(communityProfileId));
    await assert.rejects(asOwner(t).mutation(api.eventConnectors.create, { ...args(communityProfileId), target: { timezone: "UTC" } }), /CONNECTOR_EXISTS/);
    assert.equal((await connectors(t)).length, 1);
  });
});
