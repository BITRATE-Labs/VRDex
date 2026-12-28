import { api } from "@convex-generated-api";
import {
  McpDocumentFetchResponseSchema,
  McpDocumentSearchResponseSchema,
  PublicProfileSchema,
  PublicProfileReadInputSchema,
  PublicProfileMediaDetailsSchema,
  PublicProfileMediaDetailsInputSchema,
  PublicSearchResponseSchema,
  z,
} from "@vrdex/api-contracts";
import { publicSearchBackendFilters } from "@/lib/server/public-search-query";
import { type McpToolContext } from "./mcp-tool-context";
import { mcpSearchTypes, mcpDocumentIdSchema, mcpLimitSchema } from "./mcp-tool-schemas";
import {
  type PublicSearchResponse,
  type McpDocumentFetchResponse,
  parseMcpDocumentId,
  toMcpDocumentSearchResult,
  profileToMcpDocument,
  eventToMcpDocument,
  worldToMcpDocument,
} from "./mcp-documents";
import {
  boundedLimit,
  mcpJsonResult,
  mcpOutputSchema,
  mcpNotFound,
  mcpPublicReadUnavailable,
  mcpConvexErrorCode,
} from "./mcp-tool-results";

export function registerPublicSearchAndProfileTools(context: McpToolContext) {
  const { convex, now, readToolMeta, registerTool } = context;

  async function readPublicSearch(options: {
    limit: number | undefined;
    query: string;
    type: (typeof mcpSearchTypes)[number] | undefined;
  }) {
    const normalizedType = options.type ?? "all";
    const cappedLimit = boundedLimit(options.limit, 24, 50);
    const searchText = options.query.trim();

    if (!searchText) {
      return {
        query: searchText,
        type: normalizedType,
        results: [],
      } satisfies PublicSearchResponse;
    }

    const results = await convex().query(api.search.searchUniversal, {
      query: searchText,
      limit: cappedLimit,
      ...publicSearchBackendFilters(normalizedType),
    });
    const filteredResults =
      normalizedType === "person" || normalizedType === "community"
        ? results.filter((result) => result.profileType === normalizedType)
        : results;

    return {
      query: searchText,
      type: normalizedType,
      results: filteredResults.slice(0, cappedLimit),
    } satisfies PublicSearchResponse;
  }

  registerTool(
    "search",
    {
      title: "Search VRDex Documents",
      description: "OpenAI/ChatGPT-compatible search over public VRDex profiles, worlds, and events.",
      inputSchema: z.object({
        query: z.string().trim().max(160),
      }),
      outputSchema: mcpOutputSchema(McpDocumentSearchResponseSchema),
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: readToolMeta,
    },
    async ({ query }) => {
      let search;

      try {
        search = await readPublicSearch({ query, type: "all", limit: 10 });
      } catch {
        return mcpPublicReadUnavailable("search");
      }

      return mcpJsonResult(McpDocumentSearchResponseSchema, {
        results: search.results.map(toMcpDocumentSearchResult),
      });
    },
  );

  registerTool(
    "fetch",
    {
      title: "Fetch VRDex Document",
      description: "OpenAI/ChatGPT-compatible fetch for a public VRDex search result by id.",
      inputSchema: z.object({
        id: mcpDocumentIdSchema,
      }),
      outputSchema: mcpOutputSchema(McpDocumentFetchResponseSchema),
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: readToolMeta,
    },
    async ({ id }) => {
      const descriptor = parseMcpDocumentId(id);
      let document: McpDocumentFetchResponse | null;

      if (descriptor === null) {
        return mcpNotFound("Search result", id);
      }

      try {
        if (descriptor.entityType === "profile") {
          const profile = await convex().query(api.profiles.getPublicBySlug, {
            slug: descriptor.slug,
            ...(descriptor.profileType === undefined ? {} : { profileType: descriptor.profileType }),
            now: now(),
          });

          document = profile === null ? null : profileToMcpDocument(profile);
        } else if (descriptor.entityType === "event") {
          const event = await convex().query(api.events.getPublicBySlug, { slug: descriptor.slug });

          document = event === null ? null : eventToMcpDocument(event);
        } else {
          const world = await convex().query(api.worlds.getPublicBySlug, { slug: descriptor.slug, now: now() });

          document = world === null ? null : worldToMcpDocument(world);
        }
      } catch {
        return mcpPublicReadUnavailable("fetch");
      }

      if (document === null) {
        return mcpNotFound("Search result", id);
      }

      return mcpJsonResult(McpDocumentFetchResponseSchema, document);
    },
  );

  registerTool(
    "vrdex_search",
    {
      title: "Search VRDex",
      description: "Search public VRDex profiles, worlds, and events.",
      inputSchema: z.object({
        limit: mcpLimitSchema.max(50).optional(),
        query: z.string().trim().max(160),
        type: z.enum(mcpSearchTypes).optional(),
      }),
      outputSchema: mcpOutputSchema(PublicSearchResponseSchema),
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: readToolMeta,
    },
    async ({ limit, query, type }) => {
      let search;

      try {
        search = await readPublicSearch({ limit, query, type });
      } catch {
        return mcpPublicReadUnavailable("search");
      }

      return mcpJsonResult(PublicSearchResponseSchema, search);
    },
  );

  registerTool(
    "vrdex_get_profile_media",
    {
      title: "Get VRDex Profile Media",
      description: "Read an image's public details, uploader attribution and publication history.",
      inputSchema: PublicProfileMediaDetailsInputSchema,
      outputSchema: mcpOutputSchema(PublicProfileMediaDetailsSchema),
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: readToolMeta,
    },
    async ({ slug, assetId }) => {
      let details;
      try {
        details = await convex().query(api.profileAssets.getPublicAssetDetails, { slug, assetId });
      } catch {
        return mcpPublicReadUnavailable("profile media lookup");
      }
      if (details === null) return mcpNotFound("Profile media", slug);
      return mcpJsonResult(PublicProfileMediaDetailsSchema, details);
    },
  );

  registerTool(
    "vrdex_get_profile",
    {
      title: "Get VRDex Profile",
      description: "Read one public VRDex person or community profile by slug.",
      inputSchema: PublicProfileReadInputSchema,
      outputSchema: mcpOutputSchema(PublicProfileSchema),
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: readToolMeta,
    },
    async ({ profileType, slug, statisticsStartAt, statisticsEndAt }) => {
      let profile;

      try {
        profile = await convex().query(api.profiles.getPublicBySlug, {
          slug,
          ...(statisticsStartAt === undefined ? {} : { statisticsStartAt, statisticsEndAt }),
          ...(profileType === undefined ? {} : { profileType }),
          now: now(),
        });
      } catch (error) {
        const code = mcpConvexErrorCode(error);
        if (code === "STATISTICS_RANGE_INVALID" || code === "STATISTICS_RANGE_LIMIT") return {
          content: [{ type: "text" as const, text: code === "STATISTICS_RANGE_LIMIT"
            ? "Statistics range exceeds the read limit." : "Invalid statistics range. Ranges require a community profile." }],
          isError: true as const,
        };
        return mcpPublicReadUnavailable("profile lookup");
      }

      if (profile === null) {
        return mcpNotFound("Profile", slug);
      }

      return mcpJsonResult(PublicProfileSchema, profile);
    },
  );
}
