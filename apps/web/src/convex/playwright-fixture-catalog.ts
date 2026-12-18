export const personSlug = "playwright-dj-aurora";
export const basicBitSlug = "basicbit";
export const longNameSlug = "playwright-princess-starlight-interstellar-bassline";
export const communitySlug = "playwright-afterglow-social";
export const worldSlug = "playwright-neon-harbor";
export const sparseWorldSlug = "playwright-lantern-cove";
export const distinctWorldReferenceSlug = "playwright-neon-harbor-distinct-reference";
export const referenceOnlyWorldSlug = "playwright-neon-harbor-reference-only";
export const eventSlug = "playwright-afterglow-harbor-sessions";
export const eventShortLinkCode = "afh2x67";
export const eventWatchSlug = "playwright-afterglow-watch-room";
export const eventTimezone = "America/New_York";
export const eventDoorsOpenAt = Date.UTC(2026, 5, 15, 1, 30, 0);
export const eventStartAt = Date.UTC(2026, 5, 15, 2, 0, 0);
export const eventEndAt = Date.UTC(2026, 5, 15, 5, 0, 0);
export const firstSlotEndAt = Date.UTC(2026, 5, 15, 2, 45, 0);
export const secondSlotStartAt = Date.UTC(2026, 5, 15, 2, 45, 0);
export const secondSlotEndAt = Date.UTC(2026, 5, 15, 3, 30, 0);

export const auroraAvatarAppearance = {
  borderEnabled: true,
  borderColor: "#67e8f9",
  borderWidthPx: 4,
  borderSoftnessPx: 12,
  radiusPercent: 18,
};

export const eventPreview = {
  slug: eventSlug,
  title: "Afterglow Harbor Sessions",
  startAt: eventStartAt,
  doorsOpenAt: eventDoorsOpenAt,
  endAt: eventEndAt,
  timezone: eventTimezone,
  communityName: "Afterglow Social",
  communitySlug,
  communityImageUrl: "/api/e2e/fixture-assets/fixture-afterglow-event-poster",
  communityAvatarAppearance: auroraAvatarAppearance,
  summary: "Late-night harbor club session with house, trance, and warm social energy.",
  posterImageUrl: "/api/e2e/fixture-assets/fixture-afterglow-event-poster",
  bannerImageUrl: "/api/e2e/fixture-assets/fixture-afterglow-event-banner",
  thumbnailImageUrl: "/api/e2e/fixture-assets/fixture-afterglow-event-thumbnail",
  source: {
    sourceType: "manual" as const,
    label: "Afterglow event listing",
    url: "https://example.invalid/events/afterglow-harbor-sessions",
  },
  worlds: [
    {
      slug: worldSlug,
      displayName: "Neon Harbor",
    },
  ],
  participantCount: 1,
  slotCount: 2,
};

export const discoveryScheduleEvent = {
  ...eventPreview,
  nextSlots: [
    {
      startAt: eventStartAt,
      endAt: firstSlotEndAt,
      displayLabel: "DJ Aurora",
      roleLabel: "House",
      performer: {
        slug: personSlug,
        displayName: "DJ Aurora",
        trustLabel: "community_submitted" as const,
      },
    },
    {
      startAt: secondSlotStartAt,
      endAt: secondSlotEndAt,
      displayLabel: "DJ Lumen",
      roleLabel: "Trance",
    },
  ],
};
