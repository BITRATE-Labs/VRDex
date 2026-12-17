import assert from "node:assert/strict";
import { it } from "node:test";
import { api } from "../../convex/_generated/api";
import { replaceEventLineup } from "../../convex/_eventLineup";
import { connectorFixture } from "./_eventConnectorFixture";

it("matches public hosts, legacy participants, untimed acts and both DJs after the preview cutoff", async () => {
  const { t, communityProfileId: host, as } = await connectorFixture({ flag: false });
  const now = Date.UTC(2026, 8, 25, 20);
  const [first, second, untimed, guest, other] = await t.run(({ db }) => Promise.all(
    ["aurora", "kite", "dawn", "guest", "other"].map(slug => db.insert("profiles", {
      slug, displayName: slug, sortName: slug, profileType: "person", person: { roleTags: [] },
      aliases: [], tags: [], claimState: "unclaimed", publicationState: "published",
      publicSurfacingState: "public", creationSource: "community", updatedAt: now,
    })),
  ));
  const { eventId } = await as("owner").mutation(api.events.createCommunityEvent, {
    communitySlug: "club", title: "Harbor Night", published: true, timezone: "UTC",
    startAt: now, endAt: now + 7_200_000,
    lineup: [
      ...[0, 1, 2].map(position => ({
        clientKey: "guest-" + position, position, startAt: now + position * 600000, performerLabel: "other",
      })),
      { clientKey: "shared", position: 3, startAt: now + 1800000, performerLabel: "Aurora b2b Kite",
        performers: [{ label: "Aurora", personSlug: "aurora" }, { label: "Kite", personSlug: "kite" }] },
      { clientKey: "dawn", position: 4, performerLabel: "Dawn", personSlug: "dawn" },
    ],
  });
  await t.run(async ({ db }) => {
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
