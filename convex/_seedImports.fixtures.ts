import type { AuthSubject } from "./_communityAuthority";
import { normalizeInlineText, optionalInlineText, requireHttpsUrl } from "./_inputValidation";
import { createSeedImportDocuments } from "./_seedImports.documents";
import type {
  NormalizedSeedImport,
  NormalizedSeedImportCandidate,
  NormalizedSeedImportField,
  SeedImportFixture,
  SeedImportFixtureCandidate,
  SeedImportFixtureField,
  SeedImportFixtureWriter,
} from "./_seedImports.model";
import { optionalRecord, parseIsoTimestamp } from "./_seedImports.normalization";

export const FAKE_SEED_IMPORT_FIXTURE_KEY = "example_partner_directory_2026_001";

export const FAKE_SEED_IMPORT_FIXTURES: Record<string, SeedImportFixture> = {
  [FAKE_SEED_IMPORT_FIXTURE_KEY]: {
    batchId: "seed_fake_2026_001",
    sourceName: "Example Partner Directory",
    sourceType: "partner",
    sourceContact: "example-fixture-owner@vrdex.invalid",
    receivedAt: "2026-06-01T00:00:00.000Z",
    reviewState: "draft",
    notes: "Fake fixture for reviewed seed-import workflow tests.",
    candidates: [
      {
        candidateId: "candidate_fake_dj_001",
        profileType: "person",
        proposedDisplayName: "DJ Example",
        proposedSlug: "dj-example",
        publicationState: "draft_private",
        claimState: "unclaimed",
        fields: [
          {
            fieldKey: "person.roleTags",
            value: ["DJ", "Host"],
            sourceLabel: "Example Partner Directory",
            sourceType: "partner",
            confidence: "medium",
            reviewState: "unreviewed",
            visibility: "public",
          },
          {
            fieldKey: "outboundLinks",
            value: [
              {
                type: "website",
                label: "DJ Example",
                url: "https://example.invalid/dj-example",
              },
            ],
            sourceLabel: "Example Partner Directory",
            sourceUrl: "https://example.invalid/directory/dj-example",
            sourceType: "partner",
            confidence: "medium",
            reviewState: "unreviewed",
            visibility: "public",
          },
        ],
      },
      {
        candidateId: "candidate_fake_community_001",
        profileType: "community",
        proposedDisplayName: "Example Social Club",
        proposedSlug: "example-social-club",
        publicationState: "draft_private",
        claimState: "unclaimed",
        fields: [
          {
            fieldKey: "community.categoryTags",
            value: ["Events", "Music"],
            sourceLabel: "Example Partner Directory",
            sourceType: "partner",
            confidence: "medium",
            reviewState: "unreviewed",
            visibility: "public",
          },
          {
            fieldKey: "bio",
            value: "A fake community fixture used for reviewed import tests.",
            sourceLabel: "Example Partner Directory",
            sourceUrl: "https://example.invalid/directory/example-social-club",
            sourceType: "partner",
            confidence: "medium",
            reviewState: "unreviewed",
            visibility: "public",
          },
        ],
      },
    ],
  },
};

function isFakeFixtureUrl(value: string): boolean {
  try {
    const url = new URL(value);

    return url.protocol === "https:" && (url.hostname === "example.invalid" || url.hostname.endsWith(".invalid"));
  } catch {
    return false;
  }
}

function collectUrlStrings(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => collectUrlStrings(entry));
  }

  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, entry]) => {
      if (key.toLowerCase().includes("url") && typeof entry === "string") {
        return [entry];
      }

      return collectUrlStrings(entry);
    });
  }

  return [];
}

function assertFakeFixtureField(field: SeedImportFixtureField) {
  if (field.confidence === "owner_confirmed") {
    throw new Error("Fake seed import fixtures cannot create owner-confirmed fields.");
  }

  for (const url of [...(field.sourceUrl !== undefined ? [field.sourceUrl] : []), ...collectUrlStrings(field.value)]) {
    if (!isFakeFixtureUrl(url)) {
      throw new Error("Fake seed import fixtures may only contain HTTPS .invalid URLs.");
    }
  }
}
export function assertFakeSeedImportFixture(fixture: SeedImportFixture): void {
  if (!fixture.batchId.startsWith("seed_fake_")) {
    throw new Error("Seed import fixture batch ids must start with seed_fake_.");
  }

  for (const candidate of fixture.candidates) {
    if (!candidate.candidateId.startsWith("candidate_fake_")) {
      throw new Error("Seed import fixture candidate ids must start with candidate_fake_.");
    }

    for (const field of candidate.fields) assertFakeFixtureField(field);
  }
}

function normalizeFixtureField(field: SeedImportFixtureField): NormalizedSeedImportField {
  return {
    fieldKey: normalizeInlineText(field.fieldKey, "Field key", 120),
    value: field.value,
    sourceLabel: normalizeInlineText(field.sourceLabel, "Field source label", 160),
    ...optionalRecord("sourceUrl", requireHttpsUrl(field.sourceUrl, "Field source URL")),
    sourceType: field.sourceType,
    ...optionalRecord(
      "sourceObservedAt",
      field.sourceObservedAt === undefined
        ? undefined
        : parseIsoTimestamp(field.sourceObservedAt, "Field sourceObservedAt"),
    ),
    ...optionalRecord(
      "lastCheckedAt",
      field.lastCheckedAt === undefined ? undefined : parseIsoTimestamp(field.lastCheckedAt, "Field lastCheckedAt"),
    ),
    confidence: field.confidence,
    reviewState: field.reviewState ?? "unreviewed",
    visibility: field.visibility,
  };
}

function normalizeFixtureCandidate(candidate: SeedImportFixtureCandidate): NormalizedSeedImportCandidate {
  const proposedSlug = optionalInlineText(candidate.proposedSlug, "Proposed slug", 120);

  return {
    externalCandidateId: normalizeInlineText(candidate.candidateId, "Candidate id", 160),
    profileType: candidate.profileType,
    proposedDisplayName: normalizeInlineText(candidate.proposedDisplayName, "Proposed display name", 160),
    ...optionalRecord("proposedSlug", proposedSlug),
    reviewState: "unreviewed" as const,
    publicationState: candidate.publicationState ?? "draft_private",
    claimState: candidate.claimState ?? "unclaimed",
    ...optionalRecord("matchedProfileId", candidate.matchedProfileId),
    fields: candidate.fields.map((field) => normalizeFixtureField(field)),
  };
}

export function normalizeSeedImportFixture(fixture: SeedImportFixture): NormalizedSeedImport {
  assertFakeSeedImportFixture(fixture);
  const sourceContact = optionalInlineText(fixture.sourceContact, "Source contact", 160);
  const notes = optionalInlineText(fixture.notes, "Import notes", 1_000);

  return {
    externalBatchId: normalizeInlineText(fixture.batchId, "Batch id", 160),
    sourceName: normalizeInlineText(fixture.sourceName, "Source name", 160),
    sourceType: fixture.sourceType,
    ...optionalRecord("sourceContact", sourceContact),
    receivedAt: parseIsoTimestamp(fixture.receivedAt, "Seed import fixture receivedAt"),
    ...optionalRecord(
      "sourceObservedAt",
      fixture.sourceObservedAt === undefined
        ? undefined
        : parseIsoTimestamp(fixture.sourceObservedAt, "Seed import fixture sourceObservedAt"),
    ),
    publicationPolicy: fixture.publicationPolicy ?? "reviewed_publication_allowed",
    reviewState: fixture.reviewState ?? "draft",
    ...optionalRecord("notes", notes),
    candidates: fixture.candidates.map((candidate) => normalizeFixtureCandidate(candidate)),
  };
}

export async function createSeedImportDocumentsFromFixture(
  db: SeedImportFixtureWriter,
  fixture: SeedImportFixture,
  options: { importedBy?: AuthSubject; now: number },
) {
  return await createSeedImportDocuments(db, normalizeSeedImportFixture(fixture), options);
}
