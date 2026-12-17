import { mcpEndpoint } from "./mcp-url";
import assert from "node:assert/strict";
import { summarizeMcpToolFailure } from "./mcp-smoke-diagnostics";

export type JsonRpcMessage = {
  error?: unknown;
  id?: number | string | null;
  jsonrpc: "2.0";
  method?: string;
  params?: unknown;
  result?: unknown;
};

export type SmokeResult = {
  details: string;
  name: string;
  status: "fail" | "pass" | "skip";
};

export type HostedOAuthMetadata = {
  authorizationEndpoint: string;
  issuer: string;
  registrationEndpoint: string;
  resource: string;
  scopes: string[];
};

export type SmokeOptions = {
  clientMetadataDocument: boolean;
  continueOnFailure: boolean;
  dynamicRegistration: boolean;
  hostedOnly: boolean;
  hostedDataPublicReads: boolean;
  hostedSearchQuery: string;
  hostedUrl?: string;
};

export async function parseMcpHttpResponse(response: Response) {
  const text = await response.text();
  const trimmed = text.trim();

  if (!trimmed) {
    return undefined;
  }

  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed) as unknown;
  }

  const dataLine = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith("data:"));

  return dataLine === undefined ? undefined : (JSON.parse(dataLine.slice("data:".length).trim()) as unknown);
}

export function hostedSmokeUrl(options: SmokeOptions) {
  return options.hostedUrl ? mcpEndpoint(options.hostedUrl) : undefined;
}

export async function postMcpJsonRpc(url: URL, body: JsonRpcMessage, authorization?: string) {
  return fetch(url, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      ...(authorization === undefined ? {} : { authorization }),
      "content-type": "application/json",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify(body),
  });
}

export async function responseJson(response: Response, label: string) {
  const text = await response.text();

  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`${label} did not return JSON: ${text.slice(0, 300)}`);
  }
}

export async function assertHttpStatus(response: Response, expectedStatus: number, label: string) {
  if (response.status === expectedStatus) {
    return;
  }

  const text = await response.text();
  const body = text.trim() ? text.slice(0, 500) : "<empty body>";

  throw new Error(`${label} expected HTTP ${expectedStatus}, got HTTP ${response.status}: ${body}`);
}

export function urlForPath(origin: string, pathname: string) {
  const url = new URL(origin);

  url.pathname = pathname;
  url.search = "";
  url.hash = "";

  return url;
}

export function stringField(value: unknown, label: string): string {
  assert.equal(typeof value, "string", `${label} must be a string`);

  return value as string;
}

export function stringArrayField(value: unknown, label: string): string[] {
  assert.equal(Array.isArray(value), true, `${label} must be an array`);

  return (value as unknown[]).map((item, index) => stringField(item, `${label}[${index}]`));
}

function failureDetails(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);

  return summarizeMcpToolFailure({ error: message });
}

export function assertMcpToolSuccess(
  payload: {
    error?: unknown;
    result?: {
      isError?: unknown;
    };
  },
  label: string,
) {
  assert.equal(
    payload.error,
    undefined,
    `${label} returned a JSON-RPC error: ${summarizeMcpToolFailure(payload)}`,
  );
  assert.notEqual(
    payload.result?.isError,
    true,
    `${label} returned a tool error: ${summarizeMcpToolFailure(payload)}`,
  );
}

export function assertNonEmptyResults(results: unknown, label: string) {
  assert.equal(Array.isArray(results), true, `${label} did not return a results array.`);
  assert.ok((results as unknown[]).length > 0, `${label} returned no public results.`);

  return results as unknown[];
}

export async function runHostedDiagnosticStep(
  results: SmokeResult[],
  options: SmokeOptions,
  name: string,
  step: () => Promise<void>,
) {
  if (!options.continueOnFailure) {
    await step();
    return;
  }

  try {
    await step();
  } catch (error: unknown) {
    results.push({
      details: failureDetails(error),
      name,
      status: "fail",
    });
  }
}
