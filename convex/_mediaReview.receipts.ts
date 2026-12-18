import type { Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "./_generated/server";
import type { CommandReceipt } from "../packages/api-contracts/src/media-review";

export async function hash(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export async function previousReviewReceipt(
  db: DatabaseReader,
  actorUserId: Id<"users">,
  idempotencyKey: string,
  inputHash: string,
): Promise<CommandReceipt | null> {
  const previous = await db
    .query("mediaReviewReceipts")
    .withIndex("by_actorUserId_idempotencyKey", (q) =>
      q.eq("actorUserId", actorUserId).eq("idempotencyKey", idempotencyKey),
    )
    .unique();
  if (previous === null) return null;
  return previous.inputHash === inputHash
    ? previous.receipt
    : {
        operationId: previous.receipt.operationId,
        operationState: "refused",
        code: "idempotency_conflict",
      };
}

export async function storeReviewReceipt(
  db: DatabaseWriter,
  actorUserId: Id<"users">,
  idempotencyKey: string,
  inputHash: string,
  submissionId: Id<"profileMediaSubmissions">,
  receipt: CommandReceipt,
) {
  await db.insert("mediaReviewReceipts", {
    actorUserId,
    idempotencyKey,
    inputHash,
    submissionId,
    receipt,
    createdAt: Date.now(),
  });
  return receipt;
}
