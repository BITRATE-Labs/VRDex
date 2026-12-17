import { v } from "convex/values";

export const migrationPageArgs = {
  cursor: v.optional(v.union(v.string(), v.null())),
  batchSize: v.optional(v.number()),
};

export function migrationBatchSize(batchSize = 100) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100)
    throw new Error("Migration batch size must be between 1 and 100.");
  return batchSize;
}
