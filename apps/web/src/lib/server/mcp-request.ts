import { internal } from "@convex-generated-api";
import { getBearerTokenFromAuthorizationHeader } from "@vrdex/api-contracts";
import {
  apiRateLimitPolicyForRouteClass,
  checkApiRateLimit,
  checkFailedMcpAuthenticationRateLimit,
  clientIpForRequest,
  type ApiRateLimitIdentity,
} from "@/lib/server/api-rate-limit";
import { recordRateLimitResponse } from "@/lib/server/api-rate-limit-events";
import { convexAdminHttpClient } from "@/lib/server/convex-http";
import { validateOAuthAccessTokenRecord } from "@/lib/server/oauth-dynamic-client-persistence";
import { oauthIssuerUrl, oauthScopeString } from "@/lib/server/oauth-jwt";
import {
  mcpRequiredScopes,
  mcpWriteToolNameSet,
  isRecord,
  isKnownMcpToolName,
  mcpToolCallNamesFromPayload,
} from "./mcp-tool-scopes";

type AcceptedMcpRouteClass =
  | "anonymous_mcp_public_read"
  | "authenticated_mcp"
  | "authenticated_mcp_write";

const hostedMcpMaxRequestBodyBytes = 1024 * 1024;

export type HostedMcpAuthorizationDependencies = {
  checkRateLimit?: typeof checkApiRateLimit;
  validateAccessTokenRecord?: typeof validateOAuthAccessTokenRecord;
};

export async function mcpToolCallNamesFromRequest(request: Request) {
  if (request.method !== "POST") {
    return [];
  }

  try {
    return mcpToolCallNamesFromPayload(await request.json());
  } catch {
    return [];
  }
}

export function acceptedMcpRouteClassForRequest(request: Request): AcceptedMcpRouteClass {
  return getBearerTokenFromAuthorizationHeader(request.headers.get("authorization")) === null
    ? "anonymous_mcp_public_read"
    : "authenticated_mcp";
}

export async function recordAcceptedMcpToolInvocations(request: Request, response: Response) {
  if (!response.ok) {
    return { recorded: 0 };
  }

  const toolNames = (await mcpToolCallNamesFromRequest(request))
    .filter((toolName) =>
      !mcpWriteToolNameSet.has(toolName)
      && toolName !== "vrdex_list_my_media_submissions"
    );

  if (toolNames.length === 0) {
    return { recorded: 0 };
  }

  try {
    return await convexAdminHttpClient().mutation(internal.mcpToolEvents.recordInvocations, {
      routeClass: acceptedMcpRouteClassForRequest(request),
      toolNames,
    });
  } catch {
    return { recorded: 0 };
  }
}

export async function boundedMcpToolCallNamesFromRequest(request: Request) {
  if (request.method !== "POST") {
    return { toolNames: [] as string[] };
  }

  const declaredLength = request.headers.get("content-length");

  if (
    declaredLength !== null
    && /^\d+$/.test(declaredLength)
    && Number(declaredLength) > hostedMcpMaxRequestBodyBytes
  ) {
    return { tooLarge: true as const, toolNames: [] as string[] };
  }

  if (request.body === null) {
    return { toolNames: [] as string[] };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      totalBytes += value.byteLength;

      if (totalBytes > hostedMcpMaxRequestBodyBytes) {
        await reader.cancel();

        return { tooLarge: true as const, toolNames: [] as string[] };
      }

      chunks.push(value);
    }
  } catch {
    return { toolNames: [] as string[] };
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const payload: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const messages = Array.isArray(payload) ? payload : [payload];
    const toolArguments = messages.flatMap(message =>
      isRecord(message) && message.method === "tools/call" && isRecord(message.params) && isKnownMcpToolName(message.params.name)
        ? [message.params.arguments] : []);
    return { toolNames: mcpToolCallNamesFromPayload(payload), toolArguments };
  } catch {
    return { toolNames: [] as string[] };
  }
}

export function mcpJsonRpcError(status: number, code: number, message: string) {
  return withMcpHttpHeaders(
    Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code, message },
      },
      { status },
    ),
  );
}

function quoteAuthParamValue(value: string) {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function mcpWwwAuthenticateHeader(
  request: Request,
  options: {
    error?: "invalid_request" | "invalid_token" | "insufficient_scope";
    errorDescription?: string;
    requiredScopes?: readonly string[];
  } = {},
) {
  const params = [
    ["resource_metadata", `${oauthIssuerUrl(request)}/.well-known/oauth-protected-resource/mcp`],
    ["scope", oauthScopeString(options.requiredScopes ?? mcpRequiredScopes)],
    ...(options.error === undefined ? [] : [["error", options.error] as const]),
    ...(options.errorDescription === undefined ? [] : [["error_description", options.errorDescription] as const]),
  ];

  return `Bearer ${params.map(([key, value]) => `${key}=${quoteAuthParamValue(value)}`).join(", ")}`;
}

export function mcpAuthenticationErrorResponse(
  request: Request,
  status: 400 | 401 | 403,
  code: number,
  message: string,
  options: Parameters<typeof mcpWwwAuthenticateHeader>[1],
) {
  const response = mcpJsonRpcError(status, code, message);

  response.headers.set("WWW-Authenticate", mcpWwwAuthenticateHeader(request, options));

  return response;
}

function setMcpHttpHeaders(headers: Headers) {
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
  headers.set(
    "access-control-allow-headers",
    "authorization, content-type, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name, mcp-param-name, mcp-param-arguments",
  );
  headers.set(
    "access-control-expose-headers",
    "mcp-session-id, ratelimit-limit, ratelimit-remaining, ratelimit-reset, retry-after, www-authenticate",
  );

  if (!headers.has("cache-control")) {
    headers.set("cache-control", "no-store");
  }

  return headers;
}

export function withMcpHttpHeaders(response: Response) {
  return new Response(response.body, {
    headers: setMcpHttpHeaders(new Headers(response.headers)),
    status: response.status,
    statusText: response.statusText,
  });
}

export async function mcpRateLimitExceededResponse(args: {
  identity: ApiRateLimitIdentity;
  quotaTier: "standard" | "trusted_partner";
  rateLimit: Awaited<ReturnType<typeof checkApiRateLimit>>;
  routeClass: AcceptedMcpRouteClass;
}) {
  const policy = apiRateLimitPolicyForRouteClass(args.routeClass, args.quotaTier);
  const response = mcpJsonRpcError(429, -32000, "MCP rate limit exceeded.");

  return recordRateLimitResponse(response, { ...args, windowMs: policy.windowMs });
}

export async function rateLimitMcpAuthenticationFailure(
  request: Request,
  authenticationResponse: Response | null,
  options: { increment?: boolean } = {},
) {
  let evaluation: Awaited<ReturnType<typeof checkFailedMcpAuthenticationRateLimit>>;

  try {
    evaluation = await checkFailedMcpAuthenticationRateLimit(request, options);
  } catch {
    return mcpJsonRpcError(500, -32603, "MCP rate limiting is unavailable.");
  }

  return evaluation.rateLimit.allowed
    ? authenticationResponse
    : await mcpRateLimitExceededResponse({
        identity: evaluation.identity,
        quotaTier: evaluation.quotaTier,
        rateLimit: evaluation.rateLimit,
        routeClass: evaluation.routeClass,
      });
}

export async function oversizedMcpRequestResponse(
  request: Request,
  dependencies: HostedMcpAuthorizationDependencies,
) {
  const identity = { kind: "ip" as const, value: clientIpForRequest(request) };
  const quotaTier = "standard" as const;
  const routeClass = "anonymous_mcp_public_read" as const;
  let rateLimit;

  try {
    rateLimit = await (dependencies.checkRateLimit ?? checkApiRateLimit)({
      identity,
      quotaTier,
      routeClass,
    });
  } catch {
    return mcpJsonRpcError(500, -32603, "MCP rate limiting is unavailable.");
  }

  if (!rateLimit.allowed) {
    return await mcpRateLimitExceededResponse({
      identity,
      quotaTier,
      rateLimit,
      routeClass,
    });
  }

  return mcpJsonRpcError(413, -32600, "MCP request body exceeds the 1 MiB limit.");
}
