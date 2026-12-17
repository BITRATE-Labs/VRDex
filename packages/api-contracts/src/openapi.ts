import { stringify as stringifyYaml } from "yaml";
import { z } from "zod";
import { createDocument, type ZodOpenApiObject } from "zod-openapi";
import { oauthApiScopes } from "./auth";
import { ReportEventSchema } from "./event-intake";
import { accountPaths } from "./openapi.account";
import { directoryPaths } from "./openapi.directory";
import { eventIntakePaths } from "./openapi.event-intake";
import { profilePaths } from "./openapi.profiles";
import {
  binaryContent,
  jsonContent,
  optionalPublicReadSecurity,
  problemResponse,
  publicReadProblemResponses,
  timeParseSecurity,
} from "./openapi.shared";
import {
  ApiProblemSchema,
  ApiRateLimitUsageResponseSchema,
  PublicSearchResponseSchema,
  SearchQueryParamsSchema,
} from "./schemas";
import {
  TemporalContinuationPathParamsSchema,
  TemporalIdempotencyHeaderSchema,
  TemporalParseCompletedResponseSchema,
  TemporalParsePendingResponseSchema,
  TemporalParseRequestSchema,
} from "./temporal";
import { WorldDisplayDirectorySchema, worldDisplayKeyPattern, WorldDisplayLineupSchema, WorldDisplayObservationSchema } from "./world-displays";

const scopeDescriptions = Object.fromEntries(oauthApiScopes.map((scope) => [scope, scope])) as Record<
  (typeof oauthApiScopes)[number],
  string
>;
function displayFiles(mirror: boolean) {
  const shared = /^(display\.json|lineup-(0[1-9]|1[0-6])\.json|(featured|gallery)-(0[1-9]|1[0-6])\.png)$/;
  const file = mirror ? shared : new RegExp(shared.source + "|^observed-0[1-8]\\.json$");
  const json = mirror ? z.union([WorldDisplayDirectorySchema, WorldDisplayLineupSchema])
    : z.union([WorldDisplayDirectorySchema, WorldDisplayLineupSchema, WorldDisplayObservationSchema]);
  return {
    operationId: mirror ? "getWorldDisplayMirror" : "getWorldDisplayFile",
    summary: mirror ? "Read approved display data for GitHub Pages" : "Read a world display directory, lineup, current set or poster sheet",
    tags: ["Worlds"], security: optionalPublicReadSecurity,
    parameters: [
      { name: "display", in: "path" as const, required: true as const, schema: { type: "string" as const, pattern: worldDisplayKeyPattern.source } },
      { name: "file", in: "path" as const, required: true as const, schema: { type: "string" as const, pattern: file.source } },
      ...(mirror ? [{
        name: "X-VRDex-Release", in: "header" as const, required: false,
        description: "Optional Pages PNG hint. Send the SHA-256 of display.json and check the returned release.",
        schema: { type: "string" as const, pattern: "^[0-9a-f]{64}$" },
      }] : []),
    ],
    responses: {
      ...publicReadProblemResponses,
      "200": {
        description: mirror ? "Use display.json to find the current bank for each club. Revalidate on every read."
          : "Use the directory bank for lineups and posters. Read observed-NN.json by slot and clear the current set on expiry.",
        content: { ...jsonContent(json),
          ...binaryContent("image/png") },
      },
      "304": { description: "The selected file still matches If-None-Match." },
      "404": { description: "Unknown display, unassigned bank or withdrawn file." },
      "503": { description: "Display data temporarily unavailable." },
    },
  };
}

export const openApiSource = {
  openapi: "3.1.0",
  info: {
    title: "VRDex Public API",
    version: "0.1.0",
    description:
      "Public API contract for VRDex profile, event, asset, developer, OAuth, and MCP integrations.",
  },
  servers: [
    {
      url: "https://vrdex.net",
      description: "Production",
    },
    {
      url: "http://localhost:3000",
      description: "Local web app",
    },
  ],
  tags: [
    { name: "API", description: "API contract and metadata surfaces." },
    { name: "Profiles", description: "Public profile read surfaces." },
    { name: "Assets", description: "Public and owner-managed profile asset surfaces." },
    { name: "Search", description: "Public discovery and search surfaces." },
    { name: "Events", description: "Public event read surfaces." },
    { name: "Worlds", description: "Public world read surfaces." },
    { name: "Claims", description: "Public claim-status read surfaces." },
    { name: "Usage", description: "API usage and rate-limit surfaces." },
    { name: "Time", description: "Natural-language temporal parsing utility." },
    { name: "Me", description: "Authenticated caller introspection surfaces." },
    { name: "Developer", description: "Authenticated developer credential-management surfaces." },
  ],
  paths: {
    ...eventIntakePaths,
    "/api/v0/world-displays/{display}/{file}": { get: displayFiles(false) },
    "/api/v0/world-displays/{display}/pages/{file}": { get: displayFiles(true) },
    "/api/v0/events/{slug}/report": {
      post: { operationId: "reportEvent", tags: ["Events"], summary: "Report an event", security: [],
        parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { required: true, content: jsonContent(ReportEventSchema) },
        responses: { "200": { description: "Report accepted subject to visitor event/global caps.", content: jsonContent(z.object({ accepted: z.boolean() })) }, ...publicReadProblemResponses },
      },
    },
    "/api/v0/events/{slug}/artwork/{artworkAssetId}": {
      get: { operationId: "getSelectedEventArtwork", tags: ["Events"], summary: "Read selected public event artwork", security: [],
        parameters: ["slug", "artworkAssetId"].map(name => ({ name, in: "path" as const, required: true, description: name === "slug" ? "Internal event ID, as returned in the publication receipt. The shared Next.js segment is named slug." : "Selected artwork ID.", schema: { type: "string" as const } })),
        responses: { "200": { description: "Explicitly selected WebP artwork for this currently public event. Private source evidence is never returned. Responses are not cached.", content: binaryContent("image/webp") }, ...publicReadProblemResponses },
      },
    },
    "/api/v0/openapi.json": {
      get: {
        operationId: "getOpenApiDocument",
        tags: ["API"],
        summary: "Get the OpenAPI document",
        responses: {
          "200": {
            description: "The current OpenAPI document.",
          },
        },
      },
    },
    "/api/v0/openapi.yaml": {
      get: {
        operationId: "getOpenApiYamlDocument",
        tags: ["API"],
        summary: "Get the OpenAPI YAML document",
        responses: {
          "200": {
            description: "The current OpenAPI document serialized as YAML.",
            content: {
              "application/yaml": {
                schema: {
                  type: "string",
                },
              },
            },
          },
        },
      },
    },
    ...accountPaths,
    "/api/v0/search": {
      get: {
        operationId: "searchPublicCatalog",
        tags: ["Search"],
        summary: "Search public profiles, events, and worlds",
        requestParams: {
          query: SearchQueryParamsSchema,
        },
        responses: {
          "200": {
            description: "Public search results.",
            content: jsonContent(PublicSearchResponseSchema),
          },
          "503": problemResponse("The public search backend is temporarily unavailable."),
          ...publicReadProblemResponses,
        },
      },
    },
    ...profilePaths,
    ...directoryPaths,
    "/api/v0/time/parse": {
      post: {
        operationId: "parseTemporalExpression",
        tags: ["Time"],
        summary: "Parse a natural-language time expression",
        description:
          "Returns a canonical instant, range, clarification, or a 202 continuation while the scale-to-zero model warms. Closed beta requires a verified user-owned personal token with time:parse.",
        security: timeParseSecurity,
        requestParams: {
          header: TemporalIdempotencyHeaderSchema,
        },
        requestBody: {
          required: true,
          content: jsonContent(TemporalParseRequestSchema),
        },
        responses: {
          "200": {
            description: "Validated temporal result or clarification.",
            content: jsonContent(TemporalParseCompletedResponseSchema),
          },
          "202": {
            description: "The parse was accepted and can be retrieved with the continuation token.",
            headers: {
              "Location": { description: "Continuation URL.", schema: { type: "string", format: "uri" } },
              "Retry-After": { description: "Polling delay in seconds.", schema: { type: "integer", minimum: 1 } },
            },
            content: jsonContent(TemporalParsePendingResponseSchema),
          },
          "400": publicReadProblemResponses["400"],
          "401": { description: "A valid personal API token is required.", content: jsonContent(ApiProblemSchema) },
          "403": { description: "Verified email, beta grant, or time:parse scope is missing.", content: jsonContent(ApiProblemSchema) },
          "409": { description: "The Idempotency-Key was already used for a different request.", content: jsonContent(ApiProblemSchema) },
          "429": publicReadProblemResponses["429"],
          "500": { description: "The temporal service is not fully configured.", content: jsonContent(ApiProblemSchema) },
          "503": { description: "The service is disabled, busy, or temporarily unavailable.", content: jsonContent(ApiProblemSchema) },
          "504": { description: "Inference exceeded its bounded deadline.", content: jsonContent(ApiProblemSchema) },
        },
      },
    },
    "/api/v0/time/parse/{continuationToken}": {
      get: {
        operationId: "getTemporalParseContinuation",
        tags: ["Time"],
        summary: "Get an accepted temporal parse",
        security: timeParseSecurity,
        requestParams: {
          path: TemporalContinuationPathParamsSchema,
        },
        responses: {
          "200": {
            description: "Validated temporal result or clarification.",
            content: jsonContent(TemporalParseCompletedResponseSchema),
          },
          "202": {
            description: "The accepted parse is still warming or running.",
            headers: {
              "Retry-After": { description: "Polling delay in seconds.", schema: { type: "integer", minimum: 1 } },
            },
            content: jsonContent(TemporalParsePendingResponseSchema),
          },
          "400": publicReadProblemResponses["400"],
          "401": { description: "A valid personal API token is required.", content: jsonContent(ApiProblemSchema) },
          "403": { description: "The credential cannot access this temporal parse.", content: jsonContent(ApiProblemSchema) },
          "404": { description: "The continuation token is unknown.", content: jsonContent(ApiProblemSchema) },
          "410": { description: "The continuation token expired.", content: jsonContent(ApiProblemSchema) },
          "429": publicReadProblemResponses["429"],
          "503": { description: "The accepted parse failed because inference is unavailable.", content: jsonContent(ApiProblemSchema) },
          "504": { description: "Inference exceeded its bounded deadline.", content: jsonContent(ApiProblemSchema) },
        },
      },
    },
    "/api/v0/usage/rate-limit": {
      get: {
        operationId: "getApiRateLimitUsage",
        tags: ["Usage"],
        summary: "Get API and MCP rate-limit policy information",
        description:
          "Returns the default route-class policy table and the current request's effective API rate-limit window.",
        security: optionalPublicReadSecurity,
        responses: {
          "200": {
            description: "Rate-limit policy and current caller window.",
            content: jsonContent(ApiRateLimitUsageResponseSchema),
          },
          ...publicReadProblemResponses,
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT or opaque personal API token",
        description: "Use OAuth access tokens or personal API tokens in the Authorization header.",
      },
      oauth2: {
        type: "oauth2",
        flows: {
          authorizationCode: {
            authorizationUrl: "/oauth/authorize",
            tokenUrl: "/oauth/token",
            scopes: scopeDescriptions,
          },
        },
      },
    },
  },
} satisfies ZodOpenApiObject;

export const openApiDocument = createDocument(openApiSource);

export function getOpenApiDocument() {
  return openApiDocument;
}

export function stringifyOpenApiDocument() {
  return `${JSON.stringify(openApiDocument, null, 2)}\n`;
}

export function stringifyOpenApiYamlDocument() {
  return stringifyYaml(openApiDocument, { lineWidth: 0 });
}
