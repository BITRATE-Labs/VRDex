import assert from "node:assert/strict";
import { it } from "node:test";
import { convexTest } from "convex-test";

import { api } from "../../convex/_generated/api";
import { replaceEventLineup } from "../../convex/_eventLineup";
import schemaModule from "../../convex/schema";

const schema = (schemaModule as unknown as { default?: typeof schemaModule }).default ?? schemaModule;
const modules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/events.ts": () => import("../../convex/events"),
};

it("matches public hosts, legacy participants, untimed acts and both DJs after the preview cutoff", async () => {
  const t = convexTest({ schema, modules });
  const now = Date.UTC(2026, 8, 25, 20);
  const { eventId, host, first, second, untimed, guest } = await t.run(async ({ db }) => {
    const common = {
      aliases: [], tags: [], claimState: "unclaimed" as const, publicationState: "published" as const,
      publicSurfacingState: "public" as const, creationSource: "community" as const, updatedAt: now,
    };
    const host = await db.insert("profiles", {
      ...common, slug: "harbor", displayName: "Harbor", sortName: "harbor",
      profileType: "community", community: { categoryTags: [] },
    });
    const person = (slug: string) => db.insert("profiles", {
      ...common, slug, displayName: slug, sortName: slug, profileType: "person", person: { roleTags: [] },
    });
    const first = await person("aurora");
    const second = await person("kite");
    const untimed = await person("dawn");
    const guest = await person("guest");
    const other = await person("other");
    const eventId = await db.insert("events", {
      communityProfileId: host, slug: "harbor-night", title: "Harbor Night", sortTitle: "harbor night",
      startAt: now, endAt: now + 7200000, timezone: "UTC", sourceType: "community", sourceLabel: "Fixture",
      eventStatus: "scheduled", publicationState: "published", createdAt: now, updatedAt: now,
    });
    await replaceEventLineup(db, (await db.get(eventId))!, [
      ...[0, 1, 2].map(position => ({
        clientKey: "guest-" + position, position, startAt: now + position * 600000, performerLabel: "other",
      })),
      { clientKey: "shared", position: 3, startAt: now + 1800000, performerLabel: "Aurora b2b Kite",
        performers: [{ label: "Aurora", personSlug: "aurora" }, { label: "Kite", personSlug: "kite" }] },
      { clientKey: "dawn", position: 4, performerLabel: "Dawn", personSlug: "dawn" },
    ], now);
    // A public slot can link a DJ without a separate confirmed participant row.
    const secondCredit = (await db.query("eventParticipants").collect()).find(row => row.personProfileId === second)!;
    await db.patch(secondCredit._id, { confirmationState: "unconfirmed" });
    for (const personProfileId of [guest, other]) {
      await db.insert("eventParticipants", {
        eventId, personProfileId, eventPublicationState: "published", eventStatus: "scheduled",
        roleLabel: "Host", sourceType: "community", sourceLabel: "Fixture",
        confirmationState: personProfileId === guest ? "confirmed" : "unconfirmed", updatedAt: now,
      });
    }
    return { eventId, host, first, second, untimed, guest };
  });
  const upcoming = () => t.query(api.events.listPublicUpcoming, { now, limit: 12, includeDiscoveryCredits: true });
  const [event] = await upcoming();
  const { discoveryProfileIds, ...preview } = event!;
  assert.deepEqual([preview], await t.query(api.events.listPublicUpcoming, { now, limit: 12 }));
  assert.equal(preview.nextSlots.length, 3);
  assert.ok(preview.nextSlots.every(slot => slot.displayLabel === "other" && !slot.performer));
  assert.deepEqual(discoveryProfileIds?.sort(), [host, first, second, untimed, guest].sort());

  await t.run(async ({ db }) => {
    await db.patch(first, { publicationState: "draft_private" });
    await db.patch(second, { publicSurfacingState: "suppressed" });
  });
  assert.deepEqual((await upcoming())[0]?.discoveryProfileIds?.sort(), [host, untimed, guest].sort());
  await t.run(async ({ db }) => {
    await replaceEventLineup(db, (await db.get(eventId))!, [
      { clientKey: "manual", position: 0, performerLabel: "Dawn" },
    ], now + 1, { sharedLineup: true });
  });
  assert.deepEqual((await upcoming())[0]?.discoveryProfileIds?.sort(), [host, guest].sort());
  await t.run(({ db }) => db.patch(host, { publicationState: "draft_private" }));
  assert.deepEqual(await upcoming(), []);
});
