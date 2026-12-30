import { internal } from "@convex-generated-api";
import { ConvexError } from "convex/values";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { readEntry } from "../../../../../convex/_libraryEntry";
import type { LibraryGroup } from "../../../../../convex/_libraryGroups";
import { type ApiBearerCredentialContext, evaluateOptionalApiBearerRequest, rejectBearerTokenQuery } from "./api-v0";
import { convexAdminHttpClient } from "./convex-http";

const sync = internal.itemLibrary;
const headers = { "Cache-Control": "private, no-store" };
const reject = (status: number, error = "sync") => Response.json({ error }, { status, headers });

export function wardrobeOwner(credential: ApiBearerCredentialContext) {
  if (credential.kind !== "api_token" || credential.ownerKind !== "user" ||
      credential.scopes.length !== 1 || credential.scopes[0] !== "wardrobe:sync") return null;
  return credential.ownerUserId as Id<"users">;
}

async function authorize(request: Request, write: boolean) {
  const query = rejectBearerTokenQuery(request);
  if (query) return query;
  if (new URL(request.url).search) return reject(400);
  const result = await evaluateOptionalApiBearerRequest(request, {
    requiredScopes: ["wardrobe:sync"],
    routeClass: write ? "public_write" : "authenticated_public_read",
  });
  if (!result.ok) return result.response;
  const auth = result.context.credential;
  return wardrobeOwner(auth) ?? reject(auth.kind === "anonymous" ? 401 : 403);
}

type Payload = Record<string, unknown>;

function only(body: Payload, fields: string[]) {
  return Object.keys(body).every(key => fields.includes(key));
}

function integer(n: unknown, min = 0): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= min;
}

async function read(ownerId: Id<"users">, body: Payload) {
  if (only(body, ["since"]) && integer(body.since, -1)) {
    const result = await convexAdminHttpClient().query(sync.syncHead, { ownerId, since: body.since });
    return Response.json(result, { headers });
  }
  const { version, keys, kind } = body;
  if (!only(body, ["version", "keys", "kind"]) || !integer(version)
    || (kind !== "items" && kind !== "covers") || !Array.isArray(keys)
    || keys.length > 40 || !keys.every(key => typeof key === "string" && key.length <= 120)) return reject(400);
  const rows = await convexAdminHttpClient().query(sync.syncPage, { ownerId, version, kind, keys });
  return Response.json({ rows, version }, { headers });
}

async function writeBatch(ownerId: Id<"users">, body: Payload) {
  const { account, version, items, groups } = body;
  // Account is a pin set on first connection. Only the verified credential
  // supplies the owner for Convex, even if a different account is requested.
  if (account !== ownerId) return reject(403);
  if (!only(body, ["account", "version", "items", "groups"]) || !integer(version) ||
      !Array.isArray(items) || items.length > 48 || (groups !== undefined && !Array.isArray(groups))) {
    return reject(400);
  }
  let entries;
  try {
    entries = items.map(readEntry);
  } catch {
    return reject(400);
  }
  // Convex validates the group fields and graph against the post-write keys.
  const result = await convexAdminHttpClient().mutation(sync.syncWrite, {
    ownerId, version, items: entries, ...(groups === undefined ? {} : { groups: groups as LibraryGroup[] }),
  });
  return Response.json(result, { headers });
}

function failure(error: unknown) {
  if (error instanceof ConvexError) {
    if (error.data === "LIBRARY_CONFLICT") return reject(409);
    if (error.data === "LIBRARY_FULL") return reject(413, "library_full");
    return reject(400);
  }
  return reject(503);
}

function decodeBody(bytes: Uint8Array): Payload | Response {
  const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (value === null || typeof value !== "object" || Array.isArray(value)) return reject(400);
  return value;
}

export async function parseBody(request: Request, write: boolean): Promise<Payload | Response> {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return reject(415);
  // 48 items at the 32 KiB entry limit, plus the account and revision envelope.
  const limit = write ? 1_600_000 : 12_000;
  const length = request.headers.get("content-length");
  if (request.headers.has("content-encoding")) return reject(415, "content_encoding");
  if (length !== null && Number(length) > limit) return reject(413, "body_too_large");
  const reader = request.body?.getReader();
  if (!reader) return reject(400);
  try {
    const bytes = await boundedBytes(reader, limit);
    if (!bytes) return reject(413, "body_too_large");
    if (length !== null && bytes.length !== Number(length)) return reject(400);
    return decodeBody(bytes);
  } catch {
    return reject(400);
  } finally {
    reader.releaseLock();
  }
}

async function boundedBytes(reader: ReadableStreamDefaultReader<Uint8Array>, limit: number) {
  const bytes = new Uint8Array(limit);
  let offset = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return bytes.subarray(0, offset);
    if (offset + chunk.value.byteLength > limit) {
      await reader.cancel();
      return null;
    }
    bytes.set(chunk.value, offset);
    offset += chunk.value.byteLength;
  }
}

export async function wardrobeRequest(request: Request, write = false): Promise<Response> {
  try {
    const auth = await authorize(request, write);
    if (typeof auth !== "string") return auth;
    const body = await parseBody(request, write);
    if (body instanceof Response) return body;
    return await (write ? writeBatch(auth, body) : read(auth, body));
  } catch (error) {
    return failure(error);
  }
}
