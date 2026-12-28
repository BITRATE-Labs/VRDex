import type { Doc } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import {
  FAKE_SEED_IMPORT_FIXTURES,
  FAKE_SEED_IMPORT_FIXTURE_KEY,
  createSeedImportCandidateDocuments,
  createSeedImportDocuments,
  createSeedImportDocumentsFromFixture,
  normalizePermissionedSeedImport,
  normalizeSeedImportFixture,
  seedImportCandidateFingerprint,
} from "./_seedImports";
import { seedImportAuthSubjectValidator } from "./_seedImportValidators";
import { actorFromArgs } from "./seedImports.policy";
import { v } from "convex/values";

export {
  getBatchReviewSnapshot,
  listBatchesForReview,
  listCandidateFields,
  setBatchReviewState,
  setCandidateReviewState,
  setCandidateFieldReviewState,
  matchCandidateToProfile,
} from "./seedImports.review";
export { queueCandidatePublication, setBatchPublicationPolicy } from "./seedImports.queue";
export { publishQueuedCandidate } from "./seedImports.publication";
export { previewBatchPublication, bulkPublishBatch } from "./seedImports.bulk";
export { bulkSetFieldVisibility } from "./seedImports.visibility";

export const importFakeFixtureBatch = internalMutation({
  args: {
    fixtureKey: v.optional(v.string()),
    importedBy: v.optional(seedImportAuthSubjectValidator),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const fixtureKey = args.fixtureKey ?? FAKE_SEED_IMPORT_FIXTURE_KEY;
    const fixture = FAKE_SEED_IMPORT_FIXTURES[fixtureKey];

    if (fixture === undefined) {
      throw new Error("Unknown fake seed import fixture key.");
    }

    const normalized = normalizeSeedImportFixture(fixture);
    const existing = await ctx.db
      .query("seedImportBatches")
      .withIndex("by_externalBatchId", (query) => query.eq("externalBatchId", normalized.externalBatchId))
      .unique();

    if (existing !== null) {
      return {
        inserted: false as const,
        batchId: existing._id,
      };
    }

    const importedBy = await actorFromArgs(ctx, args.importedBy);
    const result = await createSeedImportDocumentsFromFixture(ctx.db, fixture, {
      importedBy,
      now: args.now ?? Date.now(),
    });

    return {
      inserted: true as const,
      ...result,
    };
  },
});

function assertBatchMetadata(
  existingBatch: Doc<"seedImportBatches">,
  normalized: ReturnType<typeof normalizePermissionedSeedImport>,
) {
  if (
    existingBatch.sourceName !== normalized.sourceName ||
    existingBatch.sourceType !== normalized.sourceType ||
    existingBatch.sourceContact !== normalized.sourceContact ||
    existingBatch.receivedAt !== normalized.receivedAt ||
    existingBatch.sourceObservedAt !== normalized.sourceObservedAt
  ) {
    throw new Error("Seed import batch metadata does not match the existing batch.");
  }
}
export const importPermissionedJsonBatch = internalMutation({
  args: {
    payload: v.any(),
    importedBy: seedImportAuthSubjectValidator,
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const normalized = normalizePermissionedSeedImport(args.payload);
    const existing = await ctx.db
      .query("seedImportBatches")
      .withIndex("by_externalBatchId", (query) => query.eq("externalBatchId", normalized.externalBatchId))
      .take(2);

    if (existing.length > 1) {
      throw new Error("Seed import batch id is not unique.");
    }

    const existingBatch = existing[0];
    const now = args.now ?? Date.now();

    if (existingBatch !== undefined) {
      assertBatchMetadata(existingBatch, normalized);

      // publicationPolicy is deliberately excluded from the metadata comparison
      // above: a batch may have been relaxed for publication since import, and an
      // exact re-import of the same rows should stay idempotent. Adding *new*
      // candidates to an already-authorized batch is still rejected, since those
      // would inherit an authorization they were never reviewed under.
      // Keyed on authorization *history*, not current policy. A batch revoked back
      // to private_only still carries authorization records that describe the
      // contents they approved, and a later reauthorization would publish anything
      // appended in between under records that never covered it.
      const authorizedForPublication = (existingBatch.publicationAuthorizations ?? []).length > 0;

      const existingCandidates = await ctx.db
        .query("seedImportCandidateProfiles")
        .withIndex("by_batchId", (query) => query.eq("batchId", existingBatch._id))
        .collect();
      const existingCandidateIds = new Set(existingCandidates.map((candidate) => candidate.externalCandidateId));
      const existingCandidatesById = new Map(
        existingCandidates.map((candidate) => [candidate.externalCandidateId, candidate]),
      );

      for (const candidate of normalized.candidates) {
        const existingCandidate = existingCandidatesById.get(candidate.externalCandidateId);

        if (existingCandidate === undefined) {
          continue;
        }

        const fingerprint = await seedImportCandidateFingerprint(candidate);
        if (existingCandidate.importFingerprint === undefined || existingCandidate.importFingerprint !== fingerprint) {
          throw new Error(`Seed candidate "${candidate.externalCandidateId}" conflicts with the existing import.`);
        }
      }
      const candidates = normalized.candidates.filter(
        (candidate) => !existingCandidateIds.has(candidate.externalCandidateId),
      );

      if (authorizedForPublication && candidates.length > 0) {
        throw new Error(
          "This batch is already authorized for publication. Import new candidates as a new batch instead of appending to an authorized one.",
        );
      }

      const result = await createSeedImportCandidateDocuments(ctx.db, existingBatch._id, candidates, now);

      return {
        inserted: candidates.length > 0,
        insertedBatch: false as const,
        batchId: existingBatch._id,
        candidateCount: result.candidateIds.length,
        skippedCandidateCount: normalized.candidates.length - candidates.length,
        fieldCount: result.fieldIds.length,
      };
    }

    const result = await createSeedImportDocuments(ctx.db, normalized, {
      importedBy: args.importedBy,
      now,
    });

    return {
      inserted: true as const,
      insertedBatch: true as const,
      batchId: result.batchId,
      candidateCount: result.candidateIds.length,
      skippedCandidateCount: 0,
      fieldCount: result.fieldIds.length,
    };
  },
});
