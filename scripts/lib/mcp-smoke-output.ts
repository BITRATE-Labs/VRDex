import assert from "node:assert/strict";

export function parseJsonLines<T = unknown>(stdout: string) {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

export function hasNonEmptyResults(value: unknown, depth = 0): boolean {
  if (depth > 12) {
    return false;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();

    if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) {
      return false;
    }

    try {
      return hasNonEmptyResults(JSON.parse(trimmed), depth + 1);
    } catch {
      return false;
    }
  }

  if (Array.isArray(value)) {
    return value.some((entry) => hasNonEmptyResults(entry, depth + 1));
  }

  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;

    if (Array.isArray(record.results) && record.results.length > 0) {
      return true;
    }

    return Object.values(record).some((entry) => hasNonEmptyResults(entry, depth + 1));
  }

  return false;
}

export function assertLocalSearchRequest(
  captured: readonly { pathname: string; searchParams: URLSearchParams }[],
  client: string,
) {
  const searchRequest = captured.find((request) => request.pathname.endsWith("/api/v0/search"));

  assert.ok(searchRequest, client + " did not call the VRDex search API through the MCP server.");
  assert.equal(searchRequest.searchParams.get("q"), "club");
  assert.equal(searchRequest.searchParams.get("type"), "event");
  assert.equal(searchRequest.searchParams.get("limit"), "1");
}
