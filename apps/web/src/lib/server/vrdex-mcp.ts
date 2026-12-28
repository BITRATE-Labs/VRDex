import { createMcpHandler, type AuthInfo, type McpHttpHandler } from "@modelcontextprotocol/server";
import { api } from "@convex-generated-api";
import {
  type ApiScope,
  getBearerTokenFromAuthorizationHeader,
  hasBearerTokenInUrl,
  PublicActiveWorldsResponseSchema,
  PublicEventSchema,
  PublicEventsResponseSchema,
  PublicWorldSchema,
  z,
} from "@vrdex/api-contracts";
import { randomUUID } from "node:crypto";
import {
  checkApiRateLimit,
  checkOAuthAccessTokenRateLimit,
  clientIpForRequest,
  oauthRateLimitOwnerForCredential,
  type ApiRateLimitIdentity,
} from "@/lib/server/api-rate-limit";
import { convexAdminHttpClient, convexHttpClient } from "@/lib/server/convex-http";
import { validateOAuthAccessTokenRecord } from "@/lib/server/oauth-dynamic-client-persistence";
import {
  oauthAccessTokenSigningConfigured,
  oauthIssuerUrl,
  oauthMcpResourceUri,
  oauthScopeString,
  parseOAuthScopeString,
  verifyOAuthAccessToken,
} from "@/lib/server/oauth-jwt";
import {
  type VrdexMcpServerOptions,
  createMcpToolContext,
  type McpToolContext,
} from "./mcp-tool-context";
import {
  mcpRequiredScopes,
  mcpWriteToolNameSet,
  mcpOwnedReadToolNameSet,
  requiredHostedMcpScopesForToolNames,
  hasRequiredScopes,
} from "./mcp-tool-scopes";
import { mcpSlugSchema, mcpLimitSchema } from "./mcp-tool-schemas";
import {
  type HostedMcpAuthorizationDependencies,
  boundedMcpToolCallNamesFromRequest,
  mcpJsonRpcError,
  mcpAuthenticationErrorResponse,
  mcpRateLimitExceededResponse,
  rateLimitMcpAuthenticationFailure,
  oversizedMcpRequestResponse,
} from "./mcp-request";
import {
  boundedLimit,
  mcpJsonResult,
  mcpOutputSchema,
  mcpNotFound,
  mcpPublicReadUnavailable,
} from "./mcp-tool-results";
import { registerEventIntakeTools, registerEventWriteTools } from "./mcp-event-tools";
import { registerPublicSearchAndProfileTools } from "./mcp-public-search-tools";
import {
  registerOwnedInventoryTools,
  registerContributionTools,
  registerMediaUploadTools,
} from "./mcp-contribution-tools";
import { registerMediaReviewTools } from "./mcp-review-tools";
import { registerProfileWriteTools } from "./mcp-profile-tools";
import { registerMediaSubmissionTool, registerMediaManagementTool } from "./mcp-profile-media-tools";

export { mcpToolCallNamesFromPayload, requiredHostedMcpScopesForToolNames } from "./mcp-tool-scopes";
export {
  mcpToolCallNamesFromRequest,
  acceptedMcpRouteClassForRequest,
  recordAcceptedMcpToolInvocations,
  withMcpHttpHeaders,
} from "./mcp-request";

export function hostedMcpAnonymousPublicReadsEnabled(
  value = process.env.VRDEX_HOSTED_MCP_ANONYMOUS_READS,
) {
  const normalized = value?.trim().toLowerCase();

  if (
    normalized === undefined
    || normalized === ""
    || normalized === "1"
    || normalized === "true"
    || normalized === "yes"
  ) {
    return true;
  }

  if (normalized === "0" || normalized === "false" || normalized === "no") {
    return false;
  }

  throw new Error("VRDEX_HOSTED_MCP_ANONYMOUS_READS must be true or false when set.");
}

function hostedMcpExplicitAuthenticationRequested(request: Request) {
  return new URL(request.url).searchParams.get("auth") === "required";
}

function looksLikeCompactJwt(value: string) {
  return value.split(".").length === 3;
}

type McpValidation = Extract<Awaited<ReturnType<typeof validateOAuthAccessTokenRecord>>, { ok: true }>;

function authenticatedIdentity(
  validation: McpValidation,
  tokenValue: string,
  tokenScopes: string[],
  claims: ReturnType<typeof verifyOAuthAccessToken>,
  resource: string,
) {
  const ownerCommunityProfileId = "ownerCommunityProfileId" in validation
    ? validation.ownerCommunityProfileId
    : undefined;
  const owner = oauthRateLimitOwnerForCredential({
    subjectType: validation.subjectType,
    ...(validation.userId === undefined ? {} : { userId: String(validation.userId) }),
    ...("ownerKind" in validation ? { ownerKind: validation.ownerKind } : {}),
    ...("ownerUserId" in validation ? { ownerUserId: String(validation.ownerUserId) } : {}),
    ...(ownerCommunityProfileId === undefined
      ? {}
      : { ownerCommunityProfileId: String(ownerCommunityProfileId) }),
  });

  return {
    ok: true as const,
    authInfo: {
      token: tokenValue,
      clientId: validation.clientId,
      scopes: tokenScopes,
      expiresAt: claims.exp,
      resource: new URL(resource),
      extra: {
        requestId: randomUUID(),
        subjectType: validation.subjectType,
        tokenId: claims.jti,
        ...(validation.userId === undefined ? {} : { userId: String(validation.userId) }),
      },
    } satisfies AuthInfo,
    clientId: validation.clientId,
    identity: { kind: "oauth_client" as const, value: validation.clientId },
    ...(owner === undefined ? {} : { owner }),
    quotaTier: validation.trustTier === "trusted_partner" ? "trusted_partner" as const : "standard" as const,
    tokenId: claims.jti,
  };
}

function insufficientMcpScope(request: Request, requiredScopes: readonly string[]) {
  const scopeDescription = oauthScopeString(requiredScopes);

  return {
    ok: false as const,
    response: mcpAuthenticationErrorResponse(request, 403, -32600, "OAuth bearer token scope is insufficient.", {
      error: "insufficient_scope",
      errorDescription: `The bearer token must include: ${scopeDescription}.`,
      requiredScopes,
    }),
  };
}

function checkDelegation(request: Request, validation: McpValidation, routeClass: "authenticated_mcp" | "authenticated_mcp_write", requiredScopes: readonly string[]) {
  const requiresUserDelegation = routeClass === "authenticated_mcp_write"
    || requiredScopes.some((scope) => [
      "profile:read", "profile:contribute", "assets:contribute", "assets:review:read", "assets:publish",
    ].includes(scope));
  if (requiresUserDelegation && (validation.subjectType !== "user" || validation.userId === undefined)) {
    return {
      ok: false as const,
      response: mcpAuthenticationErrorResponse(
        request,
        403,
        -32600,
        "This hosted MCP tool requires a user-delegated OAuth token.",
        {
          error: "insufficient_scope",
          // Neutral about what is being written. Naming community ownership
          // sent profile clients after the wrong authority model: a submission
          // targets no community at all, and a profile correction needs the
          // profile to be unclaimed rather than owned.
          errorDescription: "Use an authorization-code session for a VRDex user.",
          requiredScopes,
        },
      ),
    };
  }
  return null;
}

async function authenticateMcpBearerToken(
  request: Request,
  tokenValue: string,
  requiredScopes: readonly string[],
  routeClass: "authenticated_mcp" | "authenticated_mcp_write",
  dependencies: HostedMcpAuthorizationDependencies = {},
  resolveScopes?: (grantedScopes: readonly string[]) => readonly ApiScope[],
) {
  if (!oauthAccessTokenSigningConfigured()) {
    if (!looksLikeCompactJwt(tokenValue)) {
      return {
        ok: false as const,
        response: mcpAuthenticationErrorResponse(request, 401, -32600, "OAuth bearer token is invalid.", {
          error: "invalid_token",
          errorDescription: "The bearer token is malformed or invalid.",
        }),
      };
    }

    return {
      ok: false as const,
      response: mcpJsonRpcError(500, -32603, "OAuth bearer token verification is unavailable."),
    };
  }

  const issuer = oauthIssuerUrl(request);
  const resource = oauthMcpResourceUri(request);
  let claims: ReturnType<typeof verifyOAuthAccessToken>;
  let tokenScopes: string[];

  try {
    claims = verifyOAuthAccessToken(tokenValue, { audience: resource, issuer });
    tokenScopes = parseOAuthScopeString(claims.scope, []);
  } catch {
    return {
      ok: false as const,
      response: mcpAuthenticationErrorResponse(request, 401, -32600, "OAuth bearer token is invalid.", {
        error: "invalid_token",
        errorDescription: "The bearer token is expired, malformed, or issued for the wrong resource.",
      }),
    };
  }

  requiredScopes = resolveScopes?.(tokenScopes) ?? requiredScopes;
  if (!hasRequiredScopes(tokenScopes, requiredScopes)) {
    return insufficientMcpScope(request, requiredScopes);
  }

  let validation;

  try {
    validation = await (dependencies.validateAccessTokenRecord ?? validateOAuthAccessTokenRecord)({
      clientId: claims.client_id,
      tokenId: claims.jti,
      resource,
      requiredScopes: [...requiredScopes] as ApiScope[],
      routeClass,
    });
  } catch {
    return {
      ok: false as const,
      response: mcpAuthenticationErrorResponse(request, 401, -32600, "OAuth bearer token is invalid.", {
        error: "invalid_token",
        errorDescription: "The bearer token could not be validated.",
      }),
    };
  }

  if (!validation.ok) {
    if (validation.reason === "missing_scope") {
      return insufficientMcpScope(request, requiredScopes);
    }

    return {
      ok: false as const,
      response: mcpAuthenticationErrorResponse(request, 401, -32600, "OAuth bearer token is invalid.", {
        error: "invalid_token",
        errorDescription: "The bearer token is expired, revoked, or issued for the wrong resource.",
      }),
    };
  }

  return checkDelegation(request, validation, routeClass, requiredScopes)
    ?? authenticatedIdentity(validation, tokenValue, tokenScopes, claims, resource);
}

function requestPermissions(request: Request, bearerToken: string | null, parsedRequest: Awaited<ReturnType<typeof boundedMcpToolCallNamesFromRequest>>) {
  const toolNames = parsedRequest.toolNames;
  const writeToolsCalled = toolNames.filter((toolName) => mcpWriteToolNameSet.has(toolName));
  const writeCallCount = writeToolsCalled.length;
  const writeRequested = writeCallCount > 0;
  // Only the resources this request actually writes. Demanding the full write
  // catalog would make a link-editing agent ask for `events:write` it will never
  // use, which is the consent screen telling the user something untrue.
  // The owned-inventory reads need their resource scope named here, not only
  // inside the tool. Classified as ordinary reads, a token holding `mcp:read`
  // alone passed this gate, was counted as an accepted invocation, and was
  // refused by the callback -- so the caller never got the insufficient-scope
  // challenge that tells a client which grant to go and obtain.
  const requiredScopes: readonly ApiScope[] =
    toolNames.length > 0
      ? requiredHostedMcpScopesForToolNames(toolNames, [],
        "toolArguments" in parsedRequest ? parsedRequest.toolArguments : [])
      : bearerToken === null || request.method !== "POST"
        ? [...mcpRequiredScopes]
        : [];
  const authenticatedRouteClass = writeRequested
    ? "authenticated_mcp_write" as const
    : "authenticated_mcp" as const;
  const requiresAuthentication = writeRequested || toolNames.some(name => mcpOwnedReadToolNameSet.has(name));
  const resolveScopes = (scopes: readonly string[]) => toolNames.length
    ? requiredHostedMcpScopesForToolNames(toolNames, scopes, "toolArguments" in parsedRequest ? parsedRequest.toolArguments : [])
    : requiredScopes;
  return { writeCallCount, writeRequested, requiredScopes, authenticatedRouteClass, requiresAuthentication, resolveScopes };
}

async function challengeMissingToken(request: Request, requiredScopes: readonly ApiScope[], writeRequested: boolean) {
  const response = await rateLimitMcpAuthenticationFailure(
    request,
    mcpAuthenticationErrorResponse(request, 401, -32600, writeRequested
      ? "OAuth bearer token is required for hosted MCP writes."
      : "OAuth bearer token is required for this MCP deployment.", {
      requiredScopes,
    }),
  );

  return {
    response,
    routeClass: writeRequested
      ? "authenticated_mcp_write" as const
      : "anonymous_mcp_public_read" as const,
  };
}

function anonymousIdentity(request: Request) {
  return {
    ok: true as const,
    identity: { kind: "ip" as const, value: clientIpForRequest(request) },
    quotaTier: "standard" as const,
  };
}

type AcceptedIdentity = ReturnType<typeof anonymousIdentity> | Extract<Awaited<ReturnType<typeof authenticateMcpBearerToken>>, { ok: true }>;

async function enforceMcpLimits(
  authentication: AcceptedIdentity,
  authenticatedRouteClass: "authenticated_mcp" | "authenticated_mcp_write",
  writeCallCount: number,
) {
  const routeClass =
    authentication.identity.kind === "oauth_client"
      ? authenticatedRouteClass
      : "anonymous_mcp_public_read";
  const quotaTier = authentication.quotaTier;

  let rateLimit;
  let rateLimitIdentity: ApiRateLimitIdentity = authentication.identity;

  try {
    if (authentication.identity.kind === "oauth_client" && "tokenId" in authentication) {
      const evaluation = await checkOAuthAccessTokenRateLimit({
        clientId: authentication.clientId,
        ...("owner" in authentication ? { owner: authentication.owner } : {}),
        quotaTier,
        routeClass,
        tokenId: authentication.tokenId,
      });

      rateLimit = evaluation.rateLimit;
      rateLimitIdentity = evaluation.identity;
    } else {
      rateLimit = await checkApiRateLimit({
        identity: authentication.identity,
        quotaTier,
        routeClass,
      });
    }
  } catch {
    return {
      response: mcpJsonRpcError(500, -32603, "MCP rate limiting is unavailable."),
      routeClass,
    };
  }

  if (rateLimit.allowed) {
    if (writeCallCount > 1) {
      return {
        response: mcpJsonRpcError(
          400,
          -32600,
          "MCP batches may contain at most one hosted write.",
        ),
        routeClass,
      };
    }

    return {
      response: null,
      routeClass,
      ...("authInfo" in authentication ? { authInfo: authentication.authInfo } : {}),
    };
  }

  return {
    response: await mcpRateLimitExceededResponse({
      identity: rateLimitIdentity,
      quotaTier,
      rateLimit,
      routeClass,
    }),
    routeClass,
  };
}

export async function authorizeHostedMcpRequest(
  request: Request,
  dependencies: HostedMcpAuthorizationDependencies = {},
) {
  if (hasBearerTokenInUrl(request.url)) {
    return {
      response: mcpAuthenticationErrorResponse(
        request,
        400,
        -32600,
        "Bearer tokens must be sent in the Authorization header, not the URL.",
        {
          error: "invalid_request",
          errorDescription: "Bearer tokens must be sent in the Authorization header.",
        },
      ),
      routeClass: "anonymous_mcp_public_read" as const,
    };
  }

  const bearerToken = getBearerTokenFromAuthorizationHeader(request.headers.get("authorization"));
  const anonymousPublicReads =
    hostedMcpAnonymousPublicReadsEnabled()
    && !hostedMcpExplicitAuthenticationRequested(request);
  const blockedBeforeBodyRead = await rateLimitMcpAuthenticationFailure(request, null, {
    increment: false,
  });

  if (blockedBeforeBodyRead !== null) {
    return {
      response: blockedBeforeBodyRead,
      routeClass: bearerToken === null
        ? "anonymous_mcp_public_read" as const
        : "authenticated_mcp" as const,
    };
  }

  const parsedRequest = await boundedMcpToolCallNamesFromRequest(request.clone());

  if ("tooLarge" in parsedRequest && parsedRequest.tooLarge) {
    return {
      response: await oversizedMcpRequestResponse(request, dependencies),
      routeClass: bearerToken === null
        ? "anonymous_mcp_public_read" as const
        : "authenticated_mcp" as const,
    };
  }

  const { writeCallCount, writeRequested, requiredScopes, authenticatedRouteClass, requiresAuthentication, resolveScopes } =
    requestPermissions(request, bearerToken, parsedRequest);
  if (bearerToken === null && (requiresAuthentication || !anonymousPublicReads)) {
    return challengeMissingToken(request, requiredScopes, writeRequested);
  }

  const authentication = bearerToken === null
    ? anonymousIdentity(request)
    : await authenticateMcpBearerToken(request, bearerToken, requiredScopes, authenticatedRouteClass, dependencies, resolveScopes);

  if (!authentication.ok) {
    return {
      response: await rateLimitMcpAuthenticationFailure(request, authentication.response),
      routeClass: authenticatedRouteClass,
    };
  }

  return enforceMcpLimits(authentication, authenticatedRouteClass, writeCallCount);
}

export async function rejectInvalidOrRateLimitedMcpRequest(request: Request) {
  return (await authorizeHostedMcpRequest(request)).response;
}

function registerPublicEventAndWorldTools(context: McpToolContext) {
  const { convex, now, readToolMeta, registerTool } = context;

  registerTool(
    "vrdex_get_event",
    {
      title: "Get VRDex Event",
      description: "Read one public VRDex event by slug.",
      inputSchema: z.object({
        slug: mcpSlugSchema,
      }),
      outputSchema: mcpOutputSchema(PublicEventSchema),
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: readToolMeta,
    },
    async ({ slug }) => {
      let event;

      try {
        event = await convex().query(api.events.getPublicBySlug, { slug });
      } catch {
        return mcpPublicReadUnavailable("event lookup");
      }

      if (event === null) {
        return mcpNotFound("Event", slug);
      }

      return mcpJsonResult(PublicEventSchema, event);
    },
  );

  registerTool(
    "vrdex_list_upcoming_events",
    {
      title: "List VRDex Upcoming Events",
      description: "List upcoming public VRDex event cards.",
      inputSchema: z.object({
        limit: mcpLimitSchema.max(24).optional(),
      }),
      outputSchema: mcpOutputSchema(PublicEventsResponseSchema),
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: readToolMeta,
    },
    async ({ limit }) => {
      const cappedLimit = boundedLimit(limit, 8, 24);
      let events;

      try {
        events = await convex().query(api.events.listPublicUpcoming, { now: now(), limit: cappedLimit });
      } catch {
        return mcpPublicReadUnavailable("upcoming events");
      }

      return mcpJsonResult(PublicEventsResponseSchema, {
        events,
      });
    },
  );

  registerTool(
    "vrdex_get_world",
    {
      title: "Get VRDex World",
      description: "Read one public VRDex world by slug.",
      inputSchema: z.object({
        slug: mcpSlugSchema,
      }),
      outputSchema: mcpOutputSchema(PublicWorldSchema),
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: readToolMeta,
    },
    async ({ slug }) => {
      let world;

      try {
        world = await convex().query(api.worlds.getPublicBySlug, { slug, now: now() });
      } catch {
        return mcpPublicReadUnavailable("world lookup");
      }

      if (world === null) {
        return mcpNotFound("World", slug);
      }

      return mcpJsonResult(PublicWorldSchema, world);
    },
  );

  registerTool(
    "vrdex_list_active_worlds",
    {
      title: "List VRDex Active Worlds",
      description: "List public VRDex worlds with upcoming or live events.",
      inputSchema: z.object({
        limit: mcpLimitSchema.max(6).optional(),
      }),
      outputSchema: mcpOutputSchema(PublicActiveWorldsResponseSchema),
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: readToolMeta,
    },
    async ({ limit }) => {
      const cappedLimit = boundedLimit(limit, 3, 6);
      let worlds;

      try {
        worlds = await convex().query(api.worlds.listHomeActiveWorlds, { now: now(), limit: cappedLimit });
      } catch {
        return mcpPublicReadUnavailable("active worlds");
      }

      return mcpJsonResult(PublicActiveWorldsResponseSchema, { worlds });
    },
  );
}

export function buildVrdexMcpServer(options: VrdexMcpServerOptions = {}) {
  const anonymousPublicReads = options.anonymousPublicReads ?? hostedMcpAnonymousPublicReadsEnabled();
  const convex = () => options.convex ?? convexHttpClient();
  const adminConvex = () => options.adminConvex ?? convexAdminHttpClient();
  const context = createMcpToolContext(options, anonymousPublicReads, convex, adminConvex);
  const { server, advertisedTools } = context;

  registerEventIntakeTools(context);
  registerPublicSearchAndProfileTools(context);
  registerOwnedInventoryTools(context);
  registerContributionTools(context);
  registerMediaUploadTools(context);
  registerMediaReviewTools(context);
  registerPublicEventAndWorldTools(context);
  registerEventWriteTools(context);
  registerProfileWriteTools(context);
  registerMediaSubmissionTool(context);
  registerMediaManagementTool(context);

  server.server.setRequestHandler("tools/list", () => ({ tools: advertisedTools }));
  return server;
}

export function createVrdexMcpHandler(options: VrdexMcpServerOptions = {}): McpHttpHandler {
  return createMcpHandler((context) => buildVrdexMcpServer({
    ...options,
    authInfo: context.authInfo ?? options.authInfo,
  }), {
    legacy: "stateless",
  });
}
