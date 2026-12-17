import { type ZodOpenApiObject } from "zod-openapi";
import { eventsWriteSecurity, jsonContent, problemResponse, publicReadProblemResponses } from "./openapi.shared";
import { PublicEventSetSchema, PublicEventSetsSchema } from "./event-sets";
import {
  ApiProblemSchema,
  z,
  ApiEventCreateRequestSchema,
  ApiEventUpdateRequestSchema,
  ApiEventWriteResponseSchema,
  PublicActiveWorldsQueryParamsSchema,
  PublicActiveWorldsResponseSchema,
  PublicClaimStatusResponseSchema,
  PublicEventSchema,
  PublicEventsListQueryParamsSchema,
  PublicEventsResponseSchema,
  PublicProfileSchema,
  PublicStatisticsRangeInputSchema,
  PublicWorldEventsResponseSchema,
  PublicWorldSchema,
  SlugPathParamsSchema,
} from "./schemas";

export const directoryPaths = {
  "/api/v0/people/{slug}": {
    get: {
      operationId: "getPublicPersonProfileBySlug",
      tags: ["Profiles"],
      summary: "Get a public person profile",
      requestParams: {
        path: SlugPathParamsSchema,
        query: PublicStatisticsRangeInputSchema,
      },
      responses: {
        "200": {
          description: "The public person profile.",
          content: jsonContent(PublicProfileSchema),
        },
        ...publicReadProblemResponses,
      },
    },
  },
  "/api/v0/people/{slug}/events": {
    get: {
      operationId: "listPublicPersonEvents",
      tags: ["Profiles", "Events"],
      summary: "List public upcoming events for a person profile",
      requestParams: {
        path: SlugPathParamsSchema,
      },
      responses: {
        "200": {
          description: "Public upcoming events for the person profile.",
          content: jsonContent(PublicEventsResponseSchema),
        },
        ...publicReadProblemResponses,
      },
    },
  },
  "/api/v0/communities/{slug}": {
    get: {
      operationId: "getPublicCommunityProfileBySlug",
      tags: ["Profiles"],
      summary: "Get a public community profile",
      requestParams: {
        path: SlugPathParamsSchema,
        query: PublicStatisticsRangeInputSchema,
      },
      responses: {
        "200": {
          description: "The public community profile.",
          content: jsonContent(PublicProfileSchema),
        },
        ...publicReadProblemResponses,
      },
    },
  },
  "/api/v0/communities/{slug}/events": {
    get: {
      operationId: "listPublicCommunityEvents",
      tags: ["Profiles", "Events"],
      summary: "List public upcoming events hosted by a community profile",
      requestParams: {
        path: SlugPathParamsSchema,
        query: PublicEventsListQueryParamsSchema,
      },
      responses: {
        "200": {
          description: "Public upcoming events for the community profile.",
          content: jsonContent(PublicEventsResponseSchema),
        },
        ...publicReadProblemResponses,
      },
    },
  },
  "/api/v0/events/{slug}/sets": {
    get: {
      operationId: "listPublicEventSets",
      tags: ["Events"],
      summary: "List timed sets and the observed public program",
      requestParams: { path: SlugPathParamsSchema },
      responses: {
        "200": { description: "Confirmed timed sets for the event.", content: jsonContent(PublicEventSetsSchema) },
        "503": { description: "Set data temporarily unavailable.", content: jsonContent(ApiProblemSchema) },
        ...publicReadProblemResponses,
      },
    },
  },
  "/api/v0/events/{slug}/sets/{setId}": {
    get: {
      operationId: "getPublicEventSet",
      tags: ["Events"],
      summary: "Get a set with public recordings and tracklists",
      requestParams: { path: SlugPathParamsSchema.extend({ setId: z.string().min(1).max(128) }) },
      responses: {
        "200": { description: "The requested set in this event.", content: jsonContent(PublicEventSetSchema) },
        "503": { description: "Set data temporarily unavailable.", content: jsonContent(ApiProblemSchema) },
        ...publicReadProblemResponses,
      },
    },
  },
  "/api/v0/events/{slug}": {
    get: {
      operationId: "getPublicEventBySlug",
      tags: ["Events"],
      summary: "Get a public event",
      requestParams: {
        path: SlugPathParamsSchema,
      },
      responses: {
        "200": {
          description: "The public event.",
          content: jsonContent(PublicEventSchema),
        },
        ...publicReadProblemResponses,
      },
    },
    patch: {
      operationId: "updateCurrentUserCommunityEvent",
      tags: ["Events"],
      summary: "Update a current user's community event",
      description:
        "Updates a public event attached to a community profile owned by a bearer credential with user authority and events:write scope. Optional fields and relations omitted from the PATCH body are preserved.",
      security: eventsWriteSecurity,
      requestParams: {
        path: SlugPathParamsSchema,
      },
      requestBody: {
        required: true,
        content: jsonContent(ApiEventUpdateRequestSchema),
      },
      responses: {
        "200": {
          description: "Updated event identifiers and paths.",
          content: jsonContent(ApiEventWriteResponseSchema),
        },
        "400": problemResponse("The event update request was malformed."),
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks events:write scope, user authority, or ownership of the target event/community."),
        "404": problemResponse("The event was not found."),
        "429": publicReadProblemResponses["429"],
      },
    },
  },
  "/api/v0/events": {
    post: {
      operationId: "createCurrentUserCommunityEvent",
      tags: ["Events"],
      summary: "Create a current user's community event",
      description:
        "Creates a public event attached to a community profile owned by a bearer credential with user authority and events:write scope.",
      security: eventsWriteSecurity,
      requestBody: {
        required: true,
        content: jsonContent(ApiEventCreateRequestSchema),
      },
      responses: {
        "200": {
          description: "Created event identifiers and paths.",
          content: jsonContent(ApiEventWriteResponseSchema),
        },
        "400": problemResponse("The event creation request was malformed."),
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks events:write scope, user authority, or ownership of the target community."),
        "429": publicReadProblemResponses["429"],
      },
    },
  },
  "/api/v0/events/upcoming": {
    get: {
      operationId: "listPublicUpcomingEvents",
      tags: ["Events"],
      summary: "List upcoming public events",
      requestParams: {
        query: PublicEventsListQueryParamsSchema,
      },
      responses: {
        "200": {
          description: "Upcoming public events.",
          content: jsonContent(PublicEventsResponseSchema),
        },
        ...publicReadProblemResponses,
      },
    },
  },
  "/api/v0/worlds/{slug}": {
    get: {
      operationId: "getPublicWorldBySlug",
      tags: ["Worlds"],
      summary: "Get a public world",
      requestParams: {
        path: SlugPathParamsSchema,
      },
      responses: {
        "200": {
          description: "The public world.",
          content: jsonContent(PublicWorldSchema),
        },
        ...publicReadProblemResponses,
      },
    },
  },
  "/api/v0/worlds/{slug}/events": {
    get: {
      operationId: "getPublicWorldEventsBySlug",
      tags: ["Worlds"],
      summary: "List public events for a world",
      requestParams: {
        path: SlugPathParamsSchema,
      },
      responses: {
        "200": {
          description: "Upcoming and recent public events linked to the world.",
          content: jsonContent(PublicWorldEventsResponseSchema),
        },
        ...publicReadProblemResponses,
      },
    },
  },
  "/api/v0/worlds/active": {
    get: {
      operationId: "listPublicActiveWorlds",
      tags: ["Worlds"],
      summary: "List public worlds hosting upcoming or live events",
      requestParams: {
        query: PublicActiveWorldsQueryParamsSchema,
      },
      responses: {
        "200": {
          description: "Active public worlds.",
          content: jsonContent(PublicActiveWorldsResponseSchema),
        },
        ...publicReadProblemResponses,
      },
    },
  },
  "/api/v0/claims/{slug}/status": {
    get: {
      operationId: "getPublicClaimStatus",
      tags: ["Claims"],
      summary: "Get public claim and trust status for a profile",
      requestParams: {
        path: SlugPathParamsSchema,
      },
      responses: {
        "200": {
          description: "Public claim and trust status.",
          content: jsonContent(PublicClaimStatusResponseSchema),
        },
        ...publicReadProblemResponses,
      },
    },
  },
} satisfies NonNullable<ZodOpenApiObject["paths"]>;
