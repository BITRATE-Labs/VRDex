import {
  assertOnlyKeys,
  normalizeInlineText,
  optionalInlineText,
  optionalStringValue,
  requireArrayValue,
  requireHttpsUrl,
  requireRecord,
  requireStringValue,
} from "./_inputValidation";
import { normalizeOutboundLinks } from "./_profileLinks";
import type { NormalizedSeedImport, NormalizedSeedImportField } from "./_seedImports.model";

export function optionalRecord<T>(key: string, value: T | undefined): Record<string, T> {
  return value === undefined ? {} : { [key]: value };
}

export function parseIsoTimestamp(value: string, fieldName: string): number {
  const timestamp = Date.parse(value);

  if (!Number.isFinite(timestamp)) {
    throw new Error(`${fieldName} must be an ISO timestamp.`);
  }

  return timestamp;
}

function parseNonFutureIsoTimestamp(value: string, fieldName: string, now: number): number {
  const timestamp = parseIsoTimestamp(value, fieldName);

  if (timestamp > now) {
    throw new Error(`${fieldName} cannot be in the future.`);
  }

  return timestamp;
}

const SAFE_PERMISSIONED_FIELD_KEYS = new Set([
  "aliases",
  "tags",
  "genres",
  "headline",
  "bio",
  "about",
  "outboundLinks",
  "region",
  "timezone",
  "person.pronouns",
  "person.roleTags",
]);

function normalizeSeedTextList(value: unknown, fieldName: string, maxItems: number, maxLength: number): string[] {
  const values = requireArrayValue(value, fieldName);

  if (values.length > maxItems) {
    throw new Error(`${fieldName} can include at most ${maxItems} values.`);
  }

  const normalized = values.map((item) =>
    normalizeInlineText(requireStringValue(item, `${fieldName} value`), fieldName, maxLength),
  );

  return [...new Map(normalized.map((item) => [item.toLowerCase(), item])).values()];
}

export function normalizeSafePrivateSeedFieldValue(fieldKey: string, value: unknown): unknown {
  if (!SAFE_PERMISSIONED_FIELD_KEYS.has(fieldKey)) {
    throw new Error(`Unsupported permissioned seed field "${fieldKey}".`);
  }

  if (["aliases", "tags", "genres", "person.roleTags"].includes(fieldKey)) {
    return normalizeSeedTextList(value, fieldKey, 20, 80);
  }

  if (fieldKey === "outboundLinks") {
    return normalizeOutboundLinks(value);
  }

  return normalizeInlineText(
    requireStringValue(value, `${fieldKey} value`),
    fieldKey,
    fieldKey === "bio" || fieldKey === "about" ? 4_000 : 240,
  );
}

function normalizePermissionedField(
  value: unknown,
  batchSourceType: "partner" | "manual" | "import",
  now: number,
): NormalizedSeedImportField {
  const field = requireRecord(value, "Seed candidate field");
  assertOnlyKeys(
    field,
    [
      "fieldKey",
      "value",
      "sourceLabel",
      "sourceUrl",
      "sourceType",
      "sourceObservedAt",
      "lastCheckedAt",
      "confidence",
      "visibility",
    ],
    "Seed candidate field",
  );
  const fieldKey = normalizeInlineText(requireStringValue(field.fieldKey, "Field key"), "Field key", 120);
  const sourceType = requireStringValue(field.sourceType, "Field source type");

  if (sourceType !== batchSourceType) {
    throw new Error("Field sourceType must match the batch sourceType.");
  }

  const confidence = requireStringValue(field.confidence, "Field confidence");
  if (confidence !== "low" && confidence !== "medium" && confidence !== "high") {
    throw new Error("Real imports cannot create owner-confirmed fields.");
  }

  const visibility = requireStringValue(field.visibility, "Field visibility");
  if (visibility !== "public" && visibility !== "unlisted" && visibility !== "private") {
    throw new Error("Unsupported field visibility.");
  }

  const sourceObservedAt = optionalStringValue(field.sourceObservedAt, "Field sourceObservedAt");
  const lastCheckedAt = optionalStringValue(field.lastCheckedAt, "Field lastCheckedAt");

  return {
    fieldKey,
    value: normalizeSafePrivateSeedFieldValue(fieldKey, field.value),
    sourceLabel: normalizeInlineText(
      requireStringValue(field.sourceLabel, "Field source label"),
      "Field source label",
      160,
    ),
    ...optionalRecord(
      "sourceUrl",
      requireHttpsUrl(optionalStringValue(field.sourceUrl, "Field source URL"), "Field source URL"),
    ),
    sourceType: batchSourceType,
    ...optionalRecord(
      "sourceObservedAt",
      sourceObservedAt === undefined
        ? undefined
        : parseNonFutureIsoTimestamp(sourceObservedAt, "Field sourceObservedAt", now),
    ),
    ...optionalRecord(
      "lastCheckedAt",
      lastCheckedAt === undefined ? undefined : parseNonFutureIsoTimestamp(lastCheckedAt, "Field lastCheckedAt", now),
    ),
    confidence,
    reviewState: "unreviewed",
    visibility,
  };
}

export function normalizePermissionedSeedImport(input: unknown, now = Date.now()): NormalizedSeedImport {
  const value = requireRecord(input, "Permissioned seed import");
  assertOnlyKeys(
    value,
    [
      "permissioned",
      "batchId",
      "sourceName",
      "sourceType",
      "sourceContact",
      "receivedAt",
      "sourceObservedAt",
      "candidates",
    ],
    "Permissioned seed import",
  );

  if (value.permissioned !== true) {
    throw new Error("Permissioned seed imports require permissioned: true.");
  }

  const sourceType = requireStringValue(value.sourceType, "Source type");
  if (sourceType !== "partner" && sourceType !== "manual" && sourceType !== "import") {
    throw new Error("Permissioned JSON imports support partner, manual, or import sources.");
  }

  const candidates = requireArrayValue(value.candidates, "Seed candidates");
  if (candidates.length === 0 || candidates.length > 5_000) {
    throw new Error("Permissioned seed imports require 1 to 5000 candidates.");
  }

  const candidateIds = new Set<string>();
  const normalizedCandidates = candidates.map((entry) => {
    const candidate = requireRecord(entry, "Seed candidate");
    assertOnlyKeys(candidate, ["candidateId", "proposedDisplayName", "proposedSlug", "fields"], "Seed candidate");
    const externalCandidateId = normalizeInlineText(
      requireStringValue(candidate.candidateId, "Candidate id"),
      "Candidate id",
      160,
    );

    if (candidateIds.has(externalCandidateId)) {
      throw new Error(`Duplicate candidate id "${externalCandidateId}".`);
    }
    candidateIds.add(externalCandidateId);

    const fields = requireArrayValue(candidate.fields, "Candidate fields");
    if (fields.length === 0 || fields.length > 50) {
      throw new Error("Each seed candidate requires 1 to 50 fields.");
    }
    const fieldKeys = new Set<string>();
    const normalizedFields = fields.map((field) => {
      const normalized = normalizePermissionedField(field, sourceType, now);
      if (fieldKeys.has(normalized.fieldKey)) {
        throw new Error(`Duplicate field key "${normalized.fieldKey}".`);
      }
      fieldKeys.add(normalized.fieldKey);
      return normalized;
    });
    const proposedSlug = optionalInlineText(
      optionalStringValue(candidate.proposedSlug, "Proposed slug"),
      "Proposed slug",
      120,
    );

    return {
      externalCandidateId,
      profileType: "person" as const,
      proposedDisplayName: normalizeInlineText(
        requireStringValue(candidate.proposedDisplayName, "Proposed display name"),
        "Proposed display name",
        80,
      ),
      ...optionalRecord("proposedSlug", proposedSlug),
      reviewState: "unreviewed" as const,
      publicationState: "draft_private" as const,
      claimState: "unclaimed" as const,
      fields: normalizedFields,
    };
  });
  const receivedAt = requireStringValue(value.receivedAt, "Received at");
  const sourceObservedAt = optionalStringValue(value.sourceObservedAt, "Source observed at");
  const sourceContact = optionalInlineText(
    optionalStringValue(value.sourceContact, "Source contact"),
    "Source contact",
    160,
  );

  return {
    externalBatchId: normalizeInlineText(requireStringValue(value.batchId, "Batch id"), "Batch id", 160),
    sourceName: normalizeInlineText(requireStringValue(value.sourceName, "Source name"), "Source name", 160),
    sourceType,
    ...optionalRecord("sourceContact", sourceContact),
    receivedAt: parseNonFutureIsoTimestamp(receivedAt, "Received at", now),
    ...optionalRecord(
      "sourceObservedAt",
      sourceObservedAt === undefined
        ? undefined
        : parseNonFutureIsoTimestamp(sourceObservedAt, "Source observed at", now),
    ),
    publicationPolicy: "private_only",
    reviewState: "draft",
    candidates: normalizedCandidates,
  };
}
