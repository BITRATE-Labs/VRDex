import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  accountFeatureAccessFromGrants,
  isAccountFeatureGrantActive,
} from "../../convex/_accountFeatureModel";
import {
  createSeedImportDocuments,
  getSeedImportPublicationBlockers,
  normalizePermissionedSeedImport,
  seedImportCandidateFingerprint,
} from "../../convex/_seedImports";
import {
  chunkPermissionedSeedImport,
  MAX_CONVEX_IMPORT_ARGS_BYTES,
} from "../../scripts/import-seed-json.mjs";

describe("account feature access", () => {
  it("honors expiry and lets super-admin imply seed lookup", () => {
    assert.equal(
      isAccountFeatureGrantActive(
        { feature: "view_private_seed_lookup", state: "active", expiresAt: 99 },
        100,
      ),
      false,
    );
    assert.deepEqual(
      accountFeatureAccessFromGrants(
        [{ feature: "super_admin", state: "active", expiresAt: 101 }],
        100,
      ),
      { superAdmin: true, canReviewMedia:false, canPublishMedia:true, canContributeBulk:false, canViewPrivateSeedLookup: true, canUseTemporalParsing: true },
    );
    assert.deepEqual(
      accountFeatureAccessFromGrants(
        [{ feature: "view_private_seed_lookup", state: "revoked" }],
        100,
      ),
      { superAdmin: false, canReviewMedia:false, canPublishMedia:false, canContributeBulk:false, canViewPrivateSeedLookup: false, canUseTemporalParsing: false },
    );
    assert.deepEqual(
      accountFeatureAccessFromGrants(
        [{ feature: "use_temporal_parsing_beta", state: "active" }],
        100,
      ),
      { superAdmin: false, canReviewMedia:false, canPublishMedia:false, canContributeBulk:false, canViewPrivateSeedLookup: false, canUseTemporalParsing: true },
    );
  });
});

describe("permissioned seed import", () => {
  const payload = {
    permissioned: true,
    batchId: "partner_2026_07_09",
    sourceName: "Example Partner",
    sourceType: "partner",
    receivedAt: "2026-07-09T12:00:00.000Z",
    sourceObservedAt: "2026-07-01T00:00:00.000Z",
    candidates: [
      {
        candidateId: "example-dj-1",
        proposedDisplayName: "DJ Example",
        fields: [
          {
            fieldKey: "outboundLinks",
            value: [
              {
                type: "soundcloud",
                label: "SoundCloud",
                url: "https://example.invalid/dj-example",
              },
            ],
            sourceLabel: "Example Partner",
            sourceType: "partner",
            sourceObservedAt: "2026-07-01T00:00:00.000Z",
            lastCheckedAt: "2026-07-08T00:00:00.000Z",
            confidence: "medium",
            visibility: "private",
          },
        ],
      },
    ],
  };

  it("normalizes real input into private unclaimed records with freshness", async () => {
    const normalized = normalizePermissionedSeedImport(payload);
    assert.equal(normalized.sourceObservedAt, Date.parse("2026-07-01T00:00:00.000Z"));
    assert.equal(normalized.candidates[0]?.publicationState, "draft_private");
    assert.equal(normalized.candidates[0]?.claimState, "unclaimed");
    assert.equal(
      normalized.candidates[0]?.fields[0]?.lastCheckedAt,
      Date.parse("2026-07-08T00:00:00.000Z"),
    );

    const inserts: Array<{ table: string; document: Record<string, unknown> }> = [];
    await createSeedImportDocuments(
      {
        async insert(table: string, document: Record<string, unknown>) {
          inserts.push({ table, document });
          return `${table}-${inserts.length}`;
        },
      } as never,
      normalized,
      { now: 10 },
    );

    assert.equal(
      inserts.find((insert) => insert.table === "seedImportBatches")?.document.sourceObservedAt,
      Date.parse("2026-07-01T00:00:00.000Z"),
    );
    assert.equal(
      inserts.find((insert) => insert.table === "seedImportBatches")?.document.publicationPolicy,
      "private_only",
    );
    assert.equal(
      inserts.find((insert) => insert.table === "seedImportCandidateFields")?.document.lastCheckedAt,
      Date.parse("2026-07-08T00:00:00.000Z"),
    );
    assert.match(
      String(
        inserts.find((insert) => insert.table === "seedImportCandidateProfiles")
          ?.document.importFingerprint,
      ),
      /^[a-f0-9]{64}$/,
    );
  });

  it("rejects unpermissioned, extra, and private-contact fields", () => {
    assert.throws(
      () => normalizePermissionedSeedImport({ ...payload, permissioned: false }),
      /permissioned: true/,
    );
    assert.throws(
      () => normalizePermissionedSeedImport({ ...payload, privateNotes: "do not ingest" }),
      /unsupported key/,
    );
    const privateContact = structuredClone(payload) as Record<string, any>;
    privateContact.candidates[0].fields[0].fieldKey = "privateContactEmail";
    privateContact.candidates[0].fields[0].value = "private@example.invalid";
    assert.throws(
      () => normalizePermissionedSeedImport(privateContact),
      /Unsupported permissioned seed field/,
    );
  });

  it("chunks a 400-DJ list below the Windows command-line limit", () => {
    const candidates = Array.from({ length: 400 }, (_, index) => ({
      ...structuredClone(payload.candidates[0]),
      candidateId: `example-dj-${index + 1}`,
      proposedDisplayName: `DJ Example ${index + 1}`,
    }));
    const chunks = chunkPermissionedSeedImport(
      { ...payload, candidates },
      {
        tokenIdentifier: "operator",
        issuer: "vrdex",
        subject: "seed-import",
      },
    );

    assert.ok(chunks.length > 1);
    assert.equal(
      chunks.reduce((count, chunk) => count + chunk.payload.candidates.length, 0),
      400,
    );
    for (const chunk of chunks) {
      assert.ok(Buffer.byteLength(JSON.stringify(chunk), "utf8") <= MAX_CONVEX_IMPORT_ARGS_BYTES);
    }
  });

  it("blocks public publication for permissioned imports", () => {
    const blockers = getSeedImportPublicationBlockers({
      batch: { publicationPolicy: "private_only", reviewState: "approved" },
      candidate: {
        reviewState: "accepted",
        publicationState: "review_pending",
        claimState: "unclaimed",
        proposedSlug: "example-dj",
      },
      fields: [
        {
          fieldKey: "aliases",
          value: ["DJ Example"],
          confidence: "medium",
          reviewState: "accepted",
          visibility: "private",
        },
      ],
    });

    // publication_not_authorized too: a private_only batch has no authorization
    // record, and both are required before anything publishes.
    // no_publicly_visible_field as well: the one accepted field is private, so
    // publishing would produce a profile with a name and nothing else.
    assert.deepEqual(new Set(blockers), new Set([
      "source_private_only",
      "publication_not_authorized",
      "no_publicly_visible_field",
    ]));
  });

  it("passes a batch whose accepted fields would actually be visible", () => {
    // The complement of the case above. Without this, a visibility gate that
    // fired on every candidate would look identical to one that works.
    const blockers = getSeedImportPublicationBlockers({
      batch: {
        publicationPolicy: "reviewed_publication_allowed",
        reviewState: "approved",
        publicationAuthorizations: [
          {
            policy: "reviewed_publication_allowed",
            reason: "Source permitted publication.",
            recordedAt: Date.UTC(2026, 6, 16),
          },
        ],
      },
      candidate: {
        reviewState: "accepted",
        publicationState: "review_pending",
        claimState: "unclaimed",
        proposedSlug: "example-dj",
      },
      fields: [
        {
          fieldKey: "aliases",
          value: ["DJ Example"],
          confidence: "medium",
          reviewState: "accepted",
          visibility: "private",
        },
        {
          fieldKey: "person.roleTags",
          value: ["DJ"],
          confidence: "medium",
          reviewState: "accepted",
          // unlisted counts as visible: it renders on the profile page and is
          // only held back from discovery, which is a decision someone made.
          visibility: "unlisted",
        },
      ],
    });

    assert.deepEqual(blockers, []);
  });

  it("does not count an empty public field as something to see", () => {
    // A public `tags: []` beside a private set of links satisfies "has a
    // non-private field" while publishing the display-name-only profile the
    // gate exists to stop.
    const blockers = getSeedImportPublicationBlockers({
      batch: {
        publicationPolicy: "reviewed_publication_allowed",
        reviewState: "approved",
        publicationAuthorizations: [
          {
            policy: "reviewed_publication_allowed",
            reason: "Source permitted publication.",
            recordedAt: Date.UTC(2026, 6, 16),
          },
        ],
      },
      candidate: {
        reviewState: "accepted",
        publicationState: "review_pending",
        claimState: "unclaimed",
        proposedSlug: "example-dj",
      },
      fields: [
        { fieldKey: "tags", value: [], confidence: "medium", reviewState: "accepted", visibility: "public" },
        {
          fieldKey: "outboundLinks",
          value: [{ type: "twitch", label: "Twitch", url: "https://twitch.tv/example" }],
          confidence: "medium",
          reviewState: "accepted",
          visibility: "private",
        },
      ],
    });

    assert.deepEqual(new Set(blockers), new Set(["no_publicly_visible_field"]));
  });

  it("does not count links that publication will drop", () => {
    // Raw array length is not content: publication normalizes links and discards
    // what it cannot publish, so a field holding only an operator console URL
    // has a non-zero length and still produces a display-name-only profile.
    const blockers = getSeedImportPublicationBlockers({
      batch: {
        publicationPolicy: "reviewed_publication_allowed",
        reviewState: "approved",
        publicationAuthorizations: [
          {
            policy: "reviewed_publication_allowed",
            reason: "Source permitted publication.",
            recordedAt: Date.UTC(2026, 6, 16),
          },
        ],
      },
      candidate: {
        reviewState: "accepted",
        publicationState: "review_pending",
        claimState: "unclaimed",
        proposedSlug: "example-dj",
      },
      fields: [
        {
          fieldKey: "outboundLinks",
          value: [{ type: "vrcdn", label: "VRCDN", url: "https://panel.vrcdn.live/dashboard" }],
          confidence: "medium",
          reviewState: "accepted",
          visibility: "public",
        },
      ],
    });

    assert.equal(new Set(blockers).has("no_publicly_visible_field"), true);
  });

  it("rejects future freshness timestamps", () => {
    const futurePayload = structuredClone(payload);
    futurePayload.candidates[0]!.fields[0]!.lastCheckedAt = "2026-07-11T00:00:00.000Z";

    assert.throws(
      () => normalizePermissionedSeedImport(
        futurePayload,
        Date.parse("2026-07-10T00:00:00.000Z"),
      ),
      /cannot be in the future/,
    );
  });

  it("fingerprints candidate payloads and detects changed reruns", async () => {
    const normalized = normalizePermissionedSeedImport(payload);
    const original = normalized.candidates[0]!;
    const changedPayload = structuredClone(payload);
    changedPayload.candidates[0]!.proposedDisplayName = "DJ Example Updated";
    const changed = normalizePermissionedSeedImport(changedPayload).candidates[0]!;

    assert.equal(
      await seedImportCandidateFingerprint(original),
      await seedImportCandidateFingerprint(original),
    );
    assert.notEqual(
      await seedImportCandidateFingerprint(original),
      await seedImportCandidateFingerprint(changed),
    );
  });
});
