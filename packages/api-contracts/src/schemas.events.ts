import * as z from "zod/v4";
import { LineupPerformerSchema, SharedLineupPerformersSchema } from "./event-intake";
import { PublicEventSourceTypeSchema, PublicOutboundLinkSchema, SourceSummarySchema } from "./schemas.common";
import {
  absoluteOrRootRelativeUrl,
  absoluteUrl,
  EventDateSchema,
  slug,
  timestampMs,
} from "./schemas.primitives";
import { PublicProfileAvatarAppearanceSchema } from "./schemas.profiles";

export const PublicEventSourceSchema = z
  .object({
    label: z.string().min(1),
    sourceType: PublicEventSourceTypeSchema,
    url: absoluteUrl.optional(),
  })
  .passthrough()
  .meta({ description: "Public event source summary." });

export const PublicEventMediaLinkSchema = z
  .object({
    label: z.string().min(1),
    presentation: z.enum(["open", "copy"]),
    type: z.enum(["event_page", "watch", "stream", "vrcdn", "discord", "ticket", "other"]),
    url: absoluteUrl,
  })
  .passthrough()
  .meta({ description: "Public event media or outbound link." });

export const PublicEventWorldSummarySchema = z
  .object({
    displayName: z.string().min(1),
    slug,
  })
  .passthrough()
  .meta({ description: "Public event world summary." });

function publicScheduleSchema<T extends z.ZodRawShape>(object: z.ZodObject<T>) {
  return z.union([
    object.extend({ scheduleKind: z.literal("timed").optional(), startAt: timestampMs, eventDate: EventDateSchema.optional() }),
    object.extend({ scheduleKind: z.literal("date_only"), eventDate: EventDateSchema,
      startAt: z.never().optional(), doorsOpenAt: z.never().optional(), endAt: z.never().optional() }),
  ]);
}

const PublicEventPreviewObject = z
  .object({
    bannerImageUrl: absoluteOrRootRelativeUrl.optional(),
    communityAvatarAppearance: PublicProfileAvatarAppearanceSchema.optional(),
    communityImageUrl: absoluteOrRootRelativeUrl.optional(),
    communityName: z.string().optional(),
    communitySlug: slug.optional(),
    doorsOpenAt: timestampMs.optional(),
    endAt: timestampMs.optional(),
    participantCount: z.number().int().nonnegative().optional(),
    nextSlots: z
      .array(
        z.object({
          displayLabel: z.string(),
          endAt: timestampMs.optional(),
          performer: z
            .object({
              displayName: z.string(),
              slug,
            })
            .optional(),
          roleLabel: z.string(),
          startAt: timestampMs,
        }),
      )
      .optional(),
    posterImageUrl: absoluteOrRootRelativeUrl.optional(),
    slug: slug.optional(),
    slotCount: z.number().int().nonnegative().optional(),
    source: PublicEventSourceSchema,
    startAt: timestampMs.optional(),
    venueLabel: z.string().optional(),
    scheduleKind: z.enum(["timed", "date_only"]).optional(),
    eventDate: EventDateSchema.optional(),
    status: z.enum(["scheduled", "cancelled"]).optional(),
    summary: z.string().optional(),
    thumbnailImageUrl: absoluteOrRootRelativeUrl.optional(),
    timezone: z.string().optional(),
    title: z.string().min(1),
    worlds: z.array(PublicEventWorldSummarySchema).optional(),
  })
  .passthrough()
  .meta({
    description: "Compact public event card.",
  });

export const PublicEventPreviewSchema = publicScheduleSchema(
  PublicEventPreviewObject.extend({
    appearanceConfirmed: z.boolean().meta({
      description: "On person profiles, true if the club has confirmed this appearance.",
    }).optional(),
    performerCount: z.number().int().nonnegative().meta({
      description: "On person profiles, the number of distinct public artists in the lineup or confirmed participant list.",
    }).optional(),
  }),
).meta({ id: "PublicEventPreview", description: "Compact public event card with a timed or date-only schedule." });

export const EventWatchModeSchema = z.enum(["event_stream", "performer_sequence"]);

export const EventPlaybackStreamSchema = z.object({
  streamId: z.string().min(2).max(128), pcUrl: absoluteUrl, questUrl: absoluteUrl,
});

export const PublicEventPerformerSchema = z.object({
  slug, displayName: z.string(),
  trustLabel: z.enum(["community_submitted", "unclaimed", "claimed_unverified", "claimed_verified"]),
  imageUrl: absoluteOrRootRelativeUrl.optional(),
  avatarAppearance: PublicProfileAvatarAppearanceSchema.optional(),
  outboundLinks: z.array(PublicOutboundLinkSchema),
});

export const PublicEventParticipantSchema = PublicEventPerformerSchema.extend({
  roleLabel: z.string(), source: PublicEventSourceSchema,
});

export const PublicEventLineupEntrySchema = z.object({
  key: z.string(), position: z.number().int().nonnegative(), displayLabel: z.string(),
  roleLabel: z.string().optional(), startAt: timestampMs.optional(), endAt: timestampMs.optional(),
  performer: PublicEventPerformerSchema.optional(),
  performers: z.array(LineupPerformerSchema).max(8).optional(),
}).passthrough();

export const EventDiscordTimestampSchema = z.object({
  shortTime: z.string(), longTime: z.string(), shortDate: z.string(), longDate: z.string(),
  shortDateTime: z.string(), longDateTime: z.string(), relative: z.string(),
});

export const PublicEventSlotSchema = z.object({
  playbackKey: z.string(), position: z.number().int().nonnegative(),
  startAt: timestampMs, endAt: timestampMs.optional(), displayLabel: z.string(), roleLabel: z.string(),
  discord: EventDiscordTimestampSchema, performer: PublicEventPerformerSchema.optional(),
  source: PublicEventSourceSchema, stream: EventPlaybackStreamSchema.optional(),
});

export const PublicEventWorldSchema = PublicEventWorldSummarySchema.extend({
  tags: z.array(z.string()), summary: z.string().optional(), heroImageUrl: absoluteUrl.optional(),
  association: z.object({ sourceType: PublicEventSourceTypeSchema,
    confirmationState: z.enum(["confirmed", "unconfirmed"]), confirmedAt: timestampMs.optional() }),
});

const PublicEventObject = PublicEventPreviewObject.extend({
  authoredMediaLinks: z.array(PublicEventMediaLinkSchema).optional(),
  id: z.string(),
  mediaLinks: z.array(PublicEventMediaLinkSchema).optional(),
  participants: z.array(PublicEventParticipantSchema).optional(),
  lineup: z.array(PublicEventLineupEntrySchema).optional(),
  seriesId: z.string().min(1).optional(),
  slots: z.array(PublicEventSlotSchema).optional(),
  slug,
  watchMode: EventWatchModeSchema.default("event_stream"),
  watchSurfaceEnabled: z.boolean(),
  worlds: z.array(PublicEventWorldSchema).optional(),
})
  .passthrough()
  .meta({
    description: "Public event detail response.",
  });

export const PublicEventSchema = publicScheduleSchema(PublicEventObject).meta({ id: "PublicEvent", description: "Public event detail response with a timed or date-only schedule." });

export const PublicEventsResponseSchema = z
  .object({
    events: z.array(PublicEventPreviewSchema),
  })
  .passthrough()
  .meta({
    description: "List of public event cards.",
    id: "PublicEventsResponse",
  });

export const BroadcastInputRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("vrcdn"), streamId: z.string().regex(/^[a-zA-Z0-9_-]{2,128}$/) }).strict(),
  z.object({ kind: z.literal("twitch"), channel: z.string().regex(/^[a-z0-9_]{3,25}$/) }).strict(),
]);

function eventLinkSourceFields() {
  return {
    sourceLabel: z.string().max(120).optional(),
    sourceUrl: absoluteUrl.optional(),
    notes: z.string().max(1_200).optional(),
  };
}

export const ApiEventCreateRequestSchema = z
  .object({
    title: z.string().min(2).max(120),
    communitySlug: slug,
    startAt: timestampMs,
    doorsOpenAt: timestampMs.optional(),
    endAt: timestampMs.optional(),
    timezone: z.string().max(64).optional(),
    worldSlug: slug.optional(),
    summary: z.string().max(240).optional(),
    notes: z.string().max(1_200).optional().describe("Private notes visible only to authorized event managers."),
    sourceLabel: z.string().max(120).optional(),
    sourceUrl: absoluteUrl.optional(),
    posterImageUrl: absoluteUrl.optional(),
    bannerImageUrl: absoluteUrl.optional(),
    thumbnailImageUrl: absoluteUrl.optional(),
    watchMode: EventWatchModeSchema.optional(),
    watchSurfaceEnabled: z.boolean().optional(),
    mediaLinks: z
      .array(
        z
          .object({
            type: z.enum(["event_page", "watch", "stream", "vrcdn", "discord", "ticket", "other"]),
            label: z.string().min(1).max(80),
            url: absoluteUrl,
            presentation: z.enum(["open", "copy"]).optional(),
          })
          .passthrough(),
      )
      .max(8)
      .optional(),
    participantLinks: z
      .array(
        z
          .object({
            personSlug: slug,
            roleLabel: z.string().max(48).optional(),
            ...eventLinkSourceFields(),
          })
          .passthrough(),
      )
      .max(80)
      .optional(),
    slotLinks: z
      .array(
        z
          .object({
            selectedStreamId: z.string().min(2).max(128).nullable().optional(),
            broadcastInput: BroadcastInputRefSchema.nullable().optional(),
            personSlug: slug.optional(),
            displayLabel: z.string().min(1).max(120),
            roleLabel: z.string().max(48).optional(),
            startAt: timestampMs,
            endAt: timestampMs.optional(),
            ...eventLinkSourceFields(),
          })
          .passthrough(),
      )
      .max(80)
      .optional(),
    repeat: z
      .object({
        frequency: z.enum(["weekly", "biweekly", "monthly_weekday"]),
        weekday: z.number().int().min(0).max(6),
        ordinal: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(-1)]).optional(),
        endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        count: z.number().int().min(1).max(520).optional(),
      })
      .strict()
      .optional()
      .describe("Repeat this event as a series. Requires timezone; weekday must be the local weekday of startAt."),
  })
  .meta({
    description:
      "Create a public event attached to a community profile owned by the current authenticated API user.",
    id: "ApiEventCreateRequest",
  });

export const ApiEventUpdateRequestSchema = ApiEventCreateRequestSchema.omit({ repeat: true }).partial()
  .extend({
    scheduleKind: z.enum(["timed", "date_only"]).optional(),
    eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    venueLabel: z.string().max(160).optional(),
    sharedLineup: z.literal(true).optional(),
    lineup: z.array(z.object({
      clientKey: z.string().min(1).max(120), position: z.number().int().min(0).max(79),
      performerLabel: z.string().min(1).max(120), performers: SharedLineupPerformersSchema.optional(), feedPersonSlug: slug.nullable().optional(), personSlug: slug.optional(), roleLabel: z.string().max(48).optional(),
      broadcastInput: BroadcastInputRefSchema.nullable().optional(),
      startAt: timestampMs.optional(), endAt: timestampMs.optional(), selectedStreamId: z.string().max(120).nullable().optional(),
    }).strict()).max(80).optional(),
    doorsOpenAt: timestampMs.nullable().optional(),
    endAt: timestampMs.nullable().optional(),
    timezone: z.string().max(64).nullable().optional(),
    worldSlug: slug.nullable().optional(),
    summary: z.string().max(240).nullable().optional(),
    notes: z.string().max(1_200).nullable().optional().describe("Private notes visible only to authorized event managers."),
    sourceUrl: absoluteUrl.nullable().optional(),
    posterImageUrl: z.union([absoluteUrl, z.string().regex(/^\/api\/v0\/events\/[^/]+\/artwork\/[^/]+$/)]).nullable().optional(),
    bannerImageUrl: absoluteUrl.nullable().optional(),
    thumbnailImageUrl: absoluteUrl.nullable().optional(),
  })
  .superRefine((value, context) => {
    const replacesParticipants = value.participantLinks !== undefined;
    const replacesSlots = value.slotLinks !== undefined;

    if (value.lineup !== undefined && (replacesParticipants || replacesSlots)) {
      context.addIssue({ code: "custom", message: "Supply lineup or participantLinks and slotLinks, not both.", path: ["lineup"] });
    }

    if (replacesParticipants !== replacesSlots) {
      context.addIssue({
        code: "custom",
        message: "Event participantLinks and slotLinks must be supplied together when replacing schedule data.",
        path: replacesParticipants ? ["slotLinks"] : ["participantLinks"],
      });
    }
  })
  .meta({
    description:
      "Update a public event attached to a community profile owned by the current authenticated API user. Omitted fields are preserved; null clears optional scalar fields and the world relation; empty arrays clear collection fields.",
    id: "ApiEventUpdateRequest",
  });

export const ApiEventWriteResponseSchema = z
  .object({
    eventId: z.string().min(1),
    slug,
    eventPath: z.string().min(1),
    shortLinkCode: z.string().min(1).optional(),
    shortLinkPath: z.string().min(1).optional(),
    seriesId: z.string().min(1).optional(),
  })
  .meta({
    description: "Created or updated event write result.",
    id: "ApiEventWriteResponse",
  });

export const PublicWorldEventPreviewSchema = z
  .object({
    bannerImageUrl: absoluteOrRootRelativeUrl.optional(),
    communityName: z.string().optional(),
    doorsOpenAt: timestampMs.optional(),
    endAt: timestampMs.optional(),
    mediaLinks: z.array(PublicEventMediaLinkSchema),
    posterImageUrl: absoluteOrRootRelativeUrl.optional(),
    slug: slug.optional(),
    source: PublicEventSourceSchema,
    startAt: timestampMs.optional(),
    scheduleKind: z.enum(["timed", "date_only"]).optional(),
    eventDate: EventDateSchema.optional(),
    summary: z.string().optional(),
    thumbnailImageUrl: absoluteOrRootRelativeUrl.optional(),
    timezone: z.string().optional(),
    title: z.string().min(1),
    worldAssociation: z.object({ confirmationState: z.literal("confirmed") }).passthrough(),
  })
  .passthrough()
  .meta({ description: "Public event card as shown in world context." });

export const PublicWorldEventsResponseSchema = z
  .object({
    recent: z.array(PublicWorldEventPreviewSchema),
    upcoming: z.array(PublicWorldEventPreviewSchema),
  })
  .passthrough()
  .meta({
    description: "Public world event context response.",
    id: "PublicWorldEventsResponse",
  });

export const PublicWorldSchema = z
  .object({
    canonicalVrchatWorldUrl: absoluteUrl.optional(),
    creatorAttributions: z.array(z.unknown()),
    description: z.string().optional(),
    displayName: z.string().min(1),
    eventContext: PublicWorldEventsResponseSchema.optional(),
    heroImageUrl: absoluteUrl.optional(),
    media: z.array(z.unknown()),
    outboundLinks: z.array(PublicOutboundLinkSchema),
    platformCompatibility: z.array(z.string()),
    slug,
    source: SourceSummarySchema.optional(),
    summary: z.string().optional(),
    tags: z.array(z.string()),
    visibilityStatus: z.string(),
    vrchatWorldId: z.string().optional(),
  })
  .passthrough()
  .meta({
    description: "Public world detail response.",
    id: "PublicWorld",
  });

export const PublicActiveWorldSchema = z
  .object({
    activityLabel: z.literal("Hosting upcoming events"),
    displayName: z.string().min(1),
    heroImageUrl: absoluteUrl.optional(),
    nextEvent: publicScheduleSchema(PublicEventPreviewObject.omit({
      bannerImageUrl: true,
      communityImageUrl: true,
      participantCount: true,
      posterImageUrl: true,
      slotCount: true,
      summary: true,
      thumbnailImageUrl: true,
      worlds: true,
    }).passthrough()),
    slug,
    summary: z.string().optional(),
    tags: z.array(z.string()),
    upcomingEventCount: z.number().int().nonnegative(),
  })
  .passthrough()
  .meta({
    description: "Public world currently hosting upcoming or live public events.",
    id: "PublicActiveWorld",
  });

export const PublicActiveWorldsResponseSchema = z
  .object({
    worlds: z.array(PublicActiveWorldSchema),
  })
  .passthrough()
  .meta({
    description: "Public active worlds response.",
    id: "PublicActiveWorldsResponse",
  });
