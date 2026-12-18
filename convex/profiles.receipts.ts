import type { ObjectType } from "convex/values";
import { recordApiWriteAuditEvent } from "./_apiWriteAuditEvents";
import type { DatabaseWriter } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import {
  findMcpWriteReceipt,
  mcpWriteAttributionArgs,
  recordMcpWriteReceipt,
  requireMcpAttributionText,
  requireSha256Hex,
  type McpProfileWriteResult,
  withCurrentProfileWritePaths,
} from "./_mcpWriteReceipts";
import { normalizeOAuthClientId } from "./_oauth";
import { userOwnsProfile } from "./_profileOwnership";
import { canReadProfile } from "./_profilePermissions";

type Attribution = ObjectType<typeof mcpWriteAttributionArgs>;

export function replayProfileWrite(db: DatabaseWriter, ownerUserId: Id<"users">, result: McpProfileWriteResult) {
  return withCurrentProfileWritePaths(
    db,
    result,
    (profile) => canReadProfile("public", profile),
    (profile) => userOwnsProfile(db, profile._id, ownerUserId),
  );
}

export async function prepareProfileWrite(
  db: DatabaseWriter,
  args: Attribution,
  toolName: "vrdex_profile_submit" | "vrdex_profile_update",
) {
  const oauthClientId = normalizeOAuthClientId(args.oauthClientId);
  const idempotencyKeyHash = requireSha256Hex(args.idempotencyKeyHash, "Idempotency key hash");
  const requestFingerprint = requireSha256Hex(args.requestFingerprint, "Request fingerprint");
  const key = { ownerUserId: args.ownerUserId, oauthClientId, toolName, idempotencyKeyHash, requestFingerprint };
  const existing = await findMcpWriteReceipt(db, key);
  const previous =
    existing === null ? null : await replayProfileWrite(db, args.ownerUserId, existing.result as McpProfileWriteResult);
  return { key, previous };
}

export async function recordProfileWrite(
  db: DatabaseWriter,
  args: Attribution,
  key: Awaited<ReturnType<typeof prepareProfileWrite>>["key"],
  targetProfileId: Id<"profiles">,
  result: McpProfileWriteResult,
  now: number,
) {
  const { toolName, oauthClientId, idempotencyKeyHash } = key;
  await recordApiWriteAuditEvent(db, {
    action: toolName === "vrdex_profile_submit" ? "profile_created" : "profile_updated",
    actorKind: "user_delegated_oauth",
    ownerUserId: args.ownerUserId,
    resourceType: "profile",
    routeClass: "authenticated_mcp_write",
    targetProfileId,
    oauthClientId,
    oauthTokenId: requireMcpAttributionText(args.oauthTokenId, "OAuth token id", 256),
    requestId: requireMcpAttributionText(args.requestId, "Request id", 256),
    mcpToolName: toolName,
    idempotencyKeyHash,
    now,
  });
  await recordMcpWriteReceipt(db, { ...key, result, now });
}
