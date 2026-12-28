import { createHash, randomBytes } from "node:crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

type RpcResult<T> = { isError?: boolean; structuredContent?: T; content?: { type: string; text?: string }[] };

export async function rpc<T>(request: APIRequestContext, token: string | undefined, name: string, args: Record<string, unknown>) {
  const response = await request.post("/mcp", {
    headers: {
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
  const text = await response.text();
  const json = text.trim().startsWith("{") ? text : text.split(/\r?\n/).find((line) => line.startsWith("data: "))?.slice(6);
  const packet = json ? JSON.parse(json) as { result?: RpcResult<T>; error?: unknown } : undefined;
  return { status: response.status(), result: packet?.result, error: packet?.error };
}

export async function call<T>(request: APIRequestContext, token: string | undefined, name: string, args: Record<string, unknown>) {
  const response = await rpc<T>(request, token, name, args);
  expect(response.status, `${name} HTTP status`).toBe(200);
  expect(Boolean(response.error), `${name} JSON-RPC error`).toBe(false);
  expect(response.result?.isError, `${name} tool error`).not.toBe(true);
  expect(response.result?.structuredContent !== undefined, `${name} structured result`).toBe(true);
  return response.result!.structuredContent!;
}

export function expectRefusal(response: Awaited<ReturnType<typeof rpc>>, text: string) {
  expect(response.status, "Refusal HTTP status").toBe(200);
  expect(response.error, "Refusal must be a tool result").toBeUndefined();
  expect(response.result?.isError).toBe(true);
  expect(response.result?.content).toEqual([{ type: "text", text }]);
}

export async function grant(page: Page, request: APIRequestContext, origin: string, runId: string) {
  const scopes = ["mcp:read", "assets:review:read", "mcp:write", "assets:contribute", "assets:publish", "assets:review:write"];
  const redirectUri = `${origin}/oauth/e2e-callback`;
  const response = await page.request.post("/api/developer/oauth-apps", {
    headers: { origin },
    data: { clientType: "public", displayName: `Media fixture ${runId}`, redirectUris: [redirectUri], allowedScopes: scopes },
  });
  expect(response.status(), "Create narrow fixture OAuth application").toBe(200);
  const body = await response.json() as { application: { clientId: string } };
  const verifier = randomBytes(32).toString("base64url");
  const resource = `${origin}/mcp`;
  const params = new URLSearchParams({
    client_id: body.application.clientId, redirect_uri: redirectUri, resource,
    response_type: "code", scope: scopes.join(" "), state: runId,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  });
  await page.goto(`/oauth/authorize?${params}`);
  const transaction = await page.locator('input[name="transaction"]').inputValue();
  const consent = await page.request.post("/oauth/authorize/consent", {
    headers: { origin }, form: { decision: "approve", transaction }, maxRedirects: 0,
  });
  expect(consent.status(), "Authorize narrow contributor grant").toBe(303);
  const callback = new URL(consent.headers().location, origin);
  expect(callback.searchParams.get("state")).toBe(runId);
  const exchange = await request.post("/oauth/token", { form: {
    client_id: body.application.clientId, code: callback.searchParams.get("code")!,
    code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirectUri, resource,
  } });
  expect(exchange.status(), "Exchange contributor authorization code").toBe(200);
  const tokens = await exchange.json() as { access_token: string; refresh_token: string; scope: string };
  expect(tokens.scope.split(/\s+/).sort()).toEqual(scopes.sort());
  return { ...tokens, clientId: body.application.clientId };
}
