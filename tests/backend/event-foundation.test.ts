import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Doc } from "../../convex/_generated/dataModel";
import { createDiscordTimestampSet, toDiscordTimestamp } from "../../convex/_discordTimestamps";
import {
  normalizeEventDraftUpdateInput,
  preserveOmittedEventDraftFields,
  sanitizeEventDraftInput,
} from "../../convex/_eventInputs";
import { findEventOperationSlots } from "../../convex/_eventOperations";
import { validateEventSlug } from "../../convex/_eventSlugs";
import { generateSequentialEventSlots, sanitizeEventSlotInputs } from "../../convex/_eventSlots";

describe("event code lookup", () => {
  it("validates stored event codes before lookup", () => {
    assert.deepEqual(validateEventSlug("afterglow-harbor"), {
      ok: true,
      slug: "afterglow-harbor",
    });
    assert.deepEqual(validateEventSlug("Afterglow-Harbor"), {
      ok: false,
      reason: "invalid_format",
    });
    assert.deepEqual(validateEventSlug("7m2kp9q"), {
      ok: true,
      slug: "7m2kp9q",
    });
  });
});

describe("event draft input", () => {
  it("preserves stored event fields for partial API updates", () => {
    const startAt = Date.UTC(2026, 5, 14, 22, 0, 0);
    const input = preserveOmittedEventDraftFields(
      { summary: "Updated public event details." },
      {
        title: "Afterglow Harbor Sessions",
        startAt,
        communitySlug: "afterglow-social",
        summary: "Original public event details.",
      },
    );

    assert.equal(input.title, "Afterglow Harbor Sessions");
    assert.equal(input.startAt, startAt);
    assert.equal(input.communitySlug, "afterglow-social");
    assert.equal(input.summary, "Updated public event details.");
    assert.equal(Object.hasOwn(input, "participantLinks"), false);
    assert.equal(Object.hasOwn(input, "slotLinks"), false);
  });

  it("normalizes explicit API nulls into clear operations without losing supplied keys", () => {
    const input = normalizeEventDraftUpdateInput({
      summary: null,
      worldSlug: null,
    });

    assert.equal(Object.hasOwn(input, "summary"), true);
    assert.equal(Object.hasOwn(input, "worldSlug"), true);
    assert.equal(input.summary, undefined);
    assert.equal(input.worldSlug, undefined);
  });

  it("sanitizes media links, participants, and optional event fields", () => {
    const startAt = Date.UTC(2026, 5, 14, 22, 0, 0);
    const input = sanitizeEventDraftInput({
      title: "  Afterglow Harbor Sessions  ",
      communitySlug: "afterglow-social",
      worldSlug: "neon-harbor",
      startAt,
      doorsOpenAt: startAt - 1_800_000,
      endAt: startAt + 10_800_000,
      timezone: "UTC",
      sourceLabel: " Fixture listing ",
      sourceUrl: "https://example.invalid/events/afterglow",
      posterImageUrl: "https://example.invalid/poster.png",
      bannerImageUrl: "https://example.invalid/banner.png",
      thumbnailImageUrl: "https://example.invalid/card.png",
      mediaLinks: [
        {
          type: "watch",
          label: " Twitch ",
          url: "https://example.invalid/watch",
        },
        {
          type: "vrcdn",
          label: " VRCDN PC ",
          url: "https://example.invalid/vrcdn",
        },
      ],
      participantLinks: [
        {
          personSlug: "dj-aurora",
          roleLabel: " House ",
        },
      ],
      slotLinks: [
        {
          personSlug: "dj-aurora",
          displayLabel: " DJ Aurora ",
          roleLabel: " House ",
          startAt,
          endAt: startAt + 2_700_000,
        },
      ],
    });

    assert.equal(input.title, "Afterglow Harbor Sessions");
    assert.equal(input.sortTitle, "afterglow harbor sessions");
    assert.equal(input.doorsOpenAt, startAt - 1_800_000);
    assert.equal(input.bannerImageUrl, "https://example.invalid/banner.png");
    assert.equal(input.thumbnailImageUrl, "https://example.invalid/card.png");
    assert.equal(input.watchSurfaceEnabled, false);
    assert.equal(input.mediaLinks[0]?.presentation, "open");
    assert.equal(input.mediaLinks[1]?.presentation, "copy");
    assert.equal(input.participantLinks[0]?.roleLabel, "House");
    assert.equal(input.slotLinks[0]?.displayLabel, "DJ Aurora");
    assert.equal(input.slotLinks[0]?.roleLabel, "House");
  });

  it("keeps watch-surface promotion opt-in on event drafts", () => {
    const enabledInput = sanitizeEventDraftInput({
      title: "Afterglow Harbor Sessions",
      startAt: Date.UTC(2026, 5, 14, 22, 0, 0),
      watchSurfaceEnabled: true,
      mediaLinks: [
        {
          type: "watch",
          label: "Event stream",
          url: "https://example.invalid/watch",
        },
      ],
    });

    assert.equal(enabledInput.watchSurfaceEnabled, true);
  });

  it("rejects non-https public URLs", () => {
    assert.throws(
      () =>
        sanitizeEventDraftInput({
          title: "Afterglow Harbor Sessions",
          startAt: Date.UTC(2026, 5, 14, 22, 0, 0),
          sourceUrl: "http://example.invalid/events/afterglow",
        }),
      /Event source URL must use https\./,
    );
  });

  it("normalizes VRCDN media URL variants to the canonical public page", () => {
    const input = sanitizeEventDraftInput({
      title: "Afterglow Harbor Sessions",
      startAt: Date.UTC(2026, 5, 14, 22, 0, 0),
      mediaLinks: [
        {
          type: "watch",
          label: "Quest stream",
          url: "https://stream.vrcdn.live/live/basicbit.live.ts",
        },
        {
          type: "vrcdn",
          label: "PC stream",
          url: "rtspt://stream.vrcdn.live/live/basicbit",
        },
      ],
    });

    assert.equal(input.mediaLinks.length, 1);
    assert.equal(input.mediaLinks[0]?.url, "vrcdn:basicbit");
  });

  it("preserves direct VRCDN media files for native playback", () => {
    const input = sanitizeEventDraftInput({
      title: "Afterglow Harbor Sessions",
      startAt: Date.UTC(2026, 5, 14, 22, 0, 0),
      mediaLinks: [
        {
          type: "vrcdn",
          label: "Archive",
          url: "https://stream.vrcdn.live/live/basicbit.mp4",
        },
      ],
    });

    assert.equal(input.mediaLinks[0]?.url, "https://stream.vrcdn.live/live/basicbit.mp4");
  });

  it("rejects invalid event time zones", () => {
    assert.throws(
      () =>
        sanitizeEventDraftInput({
          title: "Afterglow Harbor Sessions",
          startAt: Date.UTC(2026, 5, 14, 22, 0, 0),
          timezone: "UTC+1",
        }),
      /Time zone must be a valid IANA time zone\./,
    );
  });

  it("rejects doors-open times after event start", () => {
    const startAt = Date.UTC(2026, 5, 14, 22, 0, 0);

    assert.throws(
      () =>
        sanitizeEventDraftInput({
          title: "Afterglow Harbor Sessions",
          startAt,
          doorsOpenAt: startAt + 60_000,
        }),
      /Doors-open time must be at or before the event start time\./,
    );
  });

  it("requires a time zone when event slots are provided", () => {
    const startAt = Date.UTC(2026, 5, 14, 22, 0, 0);

    assert.throws(
      () =>
        sanitizeEventDraftInput({
          title: "Afterglow Harbor Sessions",
          startAt,
          slotLinks: [{ displayLabel: "DJ Aurora", startAt }],
        }),
      /Time zone is required when event slots are provided\./,
    );
  });

  it("caps unique participants after deriving linked slot performers", () => {
    const startAt = Date.UTC(2026, 5, 14, 22, 0, 0);

    assert.throws(
      () =>
        sanitizeEventDraftInput({
          title: "Afterglow Harbor Sessions",
          startAt,
          timezone: "UTC",
          participantLinks: Array.from({ length: 80 }, (_, index) => ({
            personSlug: `person-${index + 1}`,
          })),
          slotLinks: [
            {
              personSlug: "person-81",
              displayLabel: "Person 81",
              startAt,
            },
          ],
        }),
      /Participant links can include at most 80 unique profiles including linked slot performers\./,
    );
  });
});

describe("event slot helpers", () => {
  it("sanitizes and orders event slots", () => {
    const startAt = Date.UTC(2026, 5, 14, 22, 0, 0);
    const slots = sanitizeEventSlotInputs(
      [
        {
          displayLabel: " DJ Lumen ",
          roleLabel: " Trance ",
          startAt: startAt + 2_700_000,
          endAt: startAt + 5_400_000,
        },
        {
          personSlug: "dj-aurora",
          displayLabel: " DJ Aurora ",
          startAt,
          endAt: startAt + 2_700_000,
          sourceUrl: "https://example.invalid/lineup",
        },
      ],
      "Fixture lineup",
    );

    assert.equal(slots[0]?.displayLabel, "DJ Aurora");
    assert.equal(slots[0]?.position, 0);
    assert.equal(slots[0]?.personSlug, "dj-aurora");
    assert.equal(slots[0]?.roleLabel, "Performer");
    assert.equal(slots[1]?.displayLabel, "DJ Lumen");
    assert.equal(slots[1]?.position, 1);
  });

  it("rejects invalid slot times", () => {
    const startAt = Date.UTC(2026, 5, 14, 22, 0, 0);

    assert.throws(
      () =>
        sanitizeEventSlotInputs(
          [
            {
              displayLabel: "DJ Aurora",
              startAt,
              endAt: startAt,
            },
          ],
          "Fixture lineup",
        ),
      /Slot end time must be after the start time\./,
    );
  });

  it("rejects slot times outside the event window", () => {
    const startAt = Date.UTC(2026, 5, 14, 22, 0, 0);

    assert.throws(
      () =>
        sanitizeEventSlotInputs(
          [
            {
              displayLabel: "DJ Aurora",
              startAt: startAt - 60_000,
            },
          ],
          "Fixture lineup",
          { startAt },
        ),
      /Slot start time must be at or after the event start time\./,
    );

    assert.throws(
      () =>
        sanitizeEventSlotInputs(
          [
            {
              displayLabel: "DJ Aurora",
              startAt,
              endAt: startAt + 120_000,
            },
          ],
          "Fixture lineup",
          { startAt, endAt: startAt + 60_000 },
        ),
      /Slot end time must be at or before the event end time\./,
    );
  });

  it("generates sequential slots from an event start", () => {
    const startAt = Date.UTC(2026, 5, 14, 22, 0, 0);
    const slots = generateSequentialEventSlots({
      eventStartAt: startAt,
      slotCount: 3,
      slotDurationMinutes: 45,
      breakMinutes: 5,
    });

    assert.deepEqual(
      slots.map((slot) => ({ position: slot.position, startOffsetMinutes: slot.startOffsetMinutes })),
      [
        { position: 0, startOffsetMinutes: 0 },
        { position: 1, startOffsetMinutes: 50 },
        { position: 2, startOffsetMinutes: 100 },
      ],
    );
    assert.equal(slots[0]?.endAt, startAt + 45 * 60_000);
  });

  it("derives the current operation slot from the latest started slot when ends are omitted", () => {
    const startAt = Date.UTC(2026, 5, 14, 22, 0, 0);
    const slots = [
      {
        _id: "slot-1",
        eventId: "event123",
        eventStartAt: startAt,
        position: 0,
        startAt,
        displayLabel: "DJ Aurora",
        roleLabel: "House",
        sourceType: "community",
        sourceLabel: "Fixture lineup",
        confidence: 1,
        reviewState: "confirmed",
        updatedAt: startAt,
      },
      {
        _id: "slot-2",
        eventId: "event123",
        eventStartAt: startAt,
        position: 1,
        startAt: startAt + 3_600_000,
        displayLabel: "DJ Lumen",
        roleLabel: "Trance",
        sourceType: "community",
        sourceLabel: "Fixture lineup",
        confidence: 1,
        reviewState: "confirmed",
        updatedAt: startAt,
      },
      {
        _id: "slot-3",
        eventId: "event123",
        eventStartAt: startAt,
        position: 2,
        startAt: startAt + 7_200_000,
        displayLabel: "DJ Nova",
        roleLabel: "Techno",
        sourceType: "community",
        sourceLabel: "Fixture lineup",
        confidence: 1,
        reviewState: "confirmed",
        updatedAt: startAt,
      },
    ] as unknown as Doc<"eventSlots">[];

    const operationSlots = findEventOperationSlots(slots, startAt + 3_900_000);

    assert.equal(operationSlots.currentSlot?.displayLabel, "DJ Lumen");
    assert.equal(operationSlots.nextSlot?.displayLabel, "DJ Nova");
  });
});

describe("Discord timestamp helpers", () => {
  it("formats timestamps into Discord token styles", () => {
    const timestamp = Date.UTC(2026, 5, 14, 22, 0, 0);

    assert.equal(toDiscordTimestamp(timestamp, "t"), "<t:1781474400:t>");
    assert.equal(createDiscordTimestampSet(timestamp).longDateTime, "<t:1781474400:F>");
  });
});
