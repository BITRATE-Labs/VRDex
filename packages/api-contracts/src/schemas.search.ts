import * as z from "zod/v4";
import { ProfileTypeSchema, SourceSummarySchema, TrustLabelSchema } from "./schemas.common";
import {
  absoluteOrRootRelativeUrl,
  absoluteUrl,
  EventDateSchema,
  slug,
  timestampMs,
} from "./schemas.primitives";
import { PublicProfileAvatarAppearanceSchema } from "./schemas.profiles";

export const PublicSearchEntityTypeSchema = z
  .enum(["profile", "world", "event"])
  .meta({ description: "Search result entity class." });

export const PublicSearchResultSchema = z
  .object({
    avatarAppearance: PublicProfileAvatarAppearanceSchema.optional(),
    entityType: PublicSearchEntityTypeSchema,
    eventDate: EventDateSchema.optional(),
    imageUrl: absoluteOrRootRelativeUrl.optional(),
    logoImageUrl: absoluteOrRootRelativeUrl.optional(),
    profileImageUrl: absoluteOrRootRelativeUrl.optional(),
    profileType: ProfileTypeSchema.optional(),
    routePath: z.string().min(1),
    score: z.number(),
    scheduleKind: z.enum(["timed", "date_only"]).optional(),
    slug,
    source: SourceSummarySchema.optional(),
    startsAt: timestampMs.optional(),
    subtitle: z.string().optional(),
    summary: z.string().optional(),
    title: z.string().min(1),
    trustLabel: TrustLabelSchema.optional(),
  })
  .passthrough()
  .meta({
    description: "Compact public discovery/search result.",
    id: "PublicSearchResult",
  });

export const PublicSearchResponseSchema = z
  .object({
    query: z.string(),
    results: z.array(PublicSearchResultSchema),
    type: z.enum(["all", "person", "community", "profile", "world", "event"]).optional(),
  })
  .passthrough()
  .meta({
    description: "Public search response.",
    id: "PublicSearchResponse",
  });

export const McpDocumentSearchResultSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    url: absoluteUrl,
  })
  .meta({
    description: "OpenAI/ChatGPT-compatible MCP document search result.",
    id: "McpDocumentSearchResult",
  });

export const McpDocumentSearchResponseSchema = z
  .object({
    results: z.array(McpDocumentSearchResultSchema),
  })
  .meta({
    description: "OpenAI/ChatGPT-compatible MCP document search response.",
    id: "McpDocumentSearchResponse",
  });

export const McpDocumentFetchResponseSchema = z
  .object({
    id: z.string().min(1),
    metadata: z.record(z.string(), z.unknown()).optional(),
    text: z.string().min(1),
    title: z.string().min(1),
    url: absoluteUrl,
  })
  .meta({
    description: "OpenAI/ChatGPT-compatible MCP document fetch response.",
    id: "McpDocumentFetchResponse",
  });
