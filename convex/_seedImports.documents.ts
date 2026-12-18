import type { AuthSubject } from "./_communityAuthority";
import type { Id } from "./_generated/dataModel";
import type {
  NormalizedSeedImport,
  NormalizedSeedImportCandidate,
  SeedImportFixtureWriter,
} from "./_seedImports.model";
import { optionalRecord } from "./_seedImports.normalization";

export async function createSeedImportDocuments(
  db: SeedImportFixtureWriter,
  normalized: NormalizedSeedImport,
  options: { importedBy?: AuthSubject; now: number },
) {
  const batchId = await db.insert("seedImportBatches", {
    externalBatchId: normalized.externalBatchId,
    sourceName: normalized.sourceName,
    sourceType: normalized.sourceType,
    ...optionalRecord("sourceContact", normalized.sourceContact),
    receivedAt: normalized.receivedAt,
    ...optionalRecord("sourceObservedAt", normalized.sourceObservedAt),
    publicationPolicy: normalized.publicationPolicy,
    ...optionalRecord("importedBy", options.importedBy),
    reviewState: normalized.reviewState,
    ...optionalRecord("notes", normalized.notes),
    createdAt: options.now,
    updatedAt: options.now,
  });
  const candidates = await createSeedImportCandidateDocuments(db, batchId, normalized.candidates, options.now);

  return {
    batchId,
    ...candidates,
  };
}

export async function seedImportCandidateFingerprint(candidate: NormalizedSeedImportCandidate): Promise<string> {
  const payload = JSON.stringify({
    externalCandidateId: candidate.externalCandidateId,
    profileType: candidate.profileType,
    proposedDisplayName: candidate.proposedDisplayName,
    proposedSlug: candidate.proposedSlug ?? null,
    fields: candidate.fields.map((field) => ({
      fieldKey: field.fieldKey,
      value: field.value,
      sourceLabel: field.sourceLabel,
      sourceUrl: field.sourceUrl ?? null,
      sourceType: field.sourceType,
      sourceObservedAt: field.sourceObservedAt ?? null,
      lastCheckedAt: field.lastCheckedAt ?? null,
      confidence: field.confidence,
      visibility: field.visibility,
    })),
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));

  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function createSeedImportCandidateDocuments(
  db: SeedImportFixtureWriter,
  batchId: Id<"seedImportBatches">,
  candidates: NormalizedSeedImportCandidate[],
  now: number,
) {
  const candidateIds: Id<"seedImportCandidateProfiles">[] = [];
  const fieldIds: Id<"seedImportCandidateFields">[] = [];

  for (const candidate of candidates) {
    const candidateId = await db.insert("seedImportCandidateProfiles", {
      batchId,
      externalCandidateId: candidate.externalCandidateId,
      importFingerprint: await seedImportCandidateFingerprint(candidate),
      profileType: candidate.profileType,
      proposedDisplayName: candidate.proposedDisplayName,
      ...optionalRecord("proposedSlug", candidate.proposedSlug),
      reviewState: candidate.reviewState,
      publicationState: candidate.publicationState,
      claimState: candidate.claimState,
      ...optionalRecord("matchedProfileId", candidate.matchedProfileId),
      createdAt: now,
      updatedAt: now,
    });

    candidateIds.push(candidateId);

    for (const field of candidate.fields) {
      fieldIds.push(
        await db.insert("seedImportCandidateFields", {
          candidateId,
          fieldKey: field.fieldKey,
          value: field.value,
          sourceLabel: field.sourceLabel,
          ...optionalRecord("sourceUrl", field.sourceUrl),
          sourceType: field.sourceType,
          ...optionalRecord("sourceObservedAt", field.sourceObservedAt),
          ...optionalRecord("lastCheckedAt", field.lastCheckedAt),
          confidence: field.confidence,
          reviewState: field.reviewState,
          visibility: field.visibility,
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
  }

  return {
    candidateIds,
    fieldIds,
  };
}
