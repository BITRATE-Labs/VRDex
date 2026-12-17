import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import {
  createProfileAssetUploadIntentRecord,
  createProfileAssetStorageKey,
  sanitizeProfileAssetAltText,
  sanitizeProfileAssetCredit,
  finalizeProfileAssetUploadIntentUpload,
  getPublicProfileMediaKit,
  normalizeProfileAvatarAppearance,
  normalizeProfileAssetMimeType,
  normalizeProfileAssetSourceUrl,
  sanitizeProfileAssetCaption,
  sanitizeProfileAssetLabel,
  validateProfileAssetByteSize,
} from "../../convex/_profileAssets";

function mediaKitDatabase(
  assets: Doc<"profileAssets">[],
  placements: Doc<"profileAssetPlacements">[],
) {
  return {
    query(tableName: string) {
      return {
        withIndex() {
          return {
            async collect() {
              if (tableName === "profileAssets") return assets;
              if (tableName === "profileAssetPlacements") return placements;
              return [];
            },
            async unique() {
              return null;
            },
          };
        },
      };
    },
  };
}

describe("profile media kit asset helpers", () => {
  it("bounds accessibility descriptions and credits", () => {
    assert.equal(sanitizeProfileAssetAltText("  Neon portrait of BASICBIT  "), "Neon portrait of BASICBIT");
    assert.equal(sanitizeProfileAssetCredit(" Photo by Example "), "Photo by Example");
    assert.throws(() => sanitizeProfileAssetAltText("a".repeat(181)), /180/);
    assert.throws(() => sanitizeProfileAssetCredit("a".repeat(121)), /120/);
  });

  it("accepts first-slice image formats and rejects unsafe imports", () => {
    assert.equal(normalizeProfileAssetMimeType(" image/svg+xml "), "image/svg+xml");
    assert.equal(normalizeProfileAssetMimeType("IMAGE/PNG"), "image/png");
    assert.throws(() => normalizeProfileAssetMimeType("text/html"), /PNG, SVG, JPEG, or WebP/);

    assert.equal(
      normalizeProfileAssetSourceUrl(" https://example.invalid/logo.svg "),
      "https://example.invalid/logo.svg",
    );
    assert.throws(() => normalizeProfileAssetSourceUrl("http://example.invalid/logo.svg"), /HTTPS/);
    assert.throws(() => normalizeProfileAssetSourceUrl("https://user:token@example.invalid/logo.svg"), /credentials/);
  });

  it("bounds labels, captions, sizes, and generated storage keys", () => {
    assert.equal(sanitizeProfileAssetLabel("  Primary   logo "), "Primary logo");
    assert.equal(sanitizeProfileAssetCaption("  Transparent PNG "), "Transparent PNG");
    assert.equal(validateProfileAssetByteSize(1024), 1024);
    assert.throws(() => validateProfileAssetByteSize(0), /positive byte size/);

    assert.equal(
      createProfileAssetStorageKey({
        token: "abcdef0123456789abcdef0123456789",
        originalFileName: "Aurora Logo!!.svg",
        mimeType: "image/svg+xml",
        now: Date.UTC(2026, 5, 15),
      }),
      "profile-assets/2026-06-15/abcdef0123456789abcdef01/aurora-logo/display.svg",
    );
    assert.equal(
      createProfileAssetStorageKey({
        token: "abcdef0123456789abcdef0123456789",
        mimeType: "image/png",
        now: Date.UTC(2026, 5, 15),
      }),
      "profile-assets/2026-06-15/abcdef0123456789abcdef01/asset/display.webp",
    );
  });

  it("writes upload purposes and consumes legacy owner upload intents", async () => {
    type AssetTable =
      | "profileAssetUploadIntents"
      | "profileAssets"
      | "profileAssetPlacements"
      | "profileAuditEvents"
      | "apiWriteAuditEvents"
      | "profileOwners"
      | "profiles";
    type AssetRow = Record<string, unknown> & {
      _id: string;
      _creationTime: number;
    };
    const tables: Record<AssetTable, AssetRow[]> = {
      profileAssetUploadIntents: [],
      profileAssets: [],
      profileAssetPlacements: [],
      profileAuditEvents: [],
      apiWriteAuditEvents: [],
      profiles: [
        {
          _id: "profile123",
          _creationTime: 1,
          claimState: "claimed",
        },
      ],
      profileOwners: [
        {
          _id: "profileOwners:1",
          _creationTime: 1,
          profileId: "profile123",
          userId: "user123",
          roleKey: "owner",
          state: "active",
        },
      ],
    };
    const db = {
      async get(id: string) {
        return Object.values(tables).flat().find((row) => row._id === id) ?? null;
      },
      async insert(tableName: AssetTable, row: Record<string, unknown>) {
        const id = `${tableName}:${tables[tableName].length + 1}`;
        tables[tableName].push({
          _id: id,
          _creationTime: 1,
          ...row,
        });

        return id;
      },
      normalizeId(_tableName: string, id: string) {
        return id;
      },
      async patch(id: string, patch: Record<string, unknown>) {
        for (const rows of Object.values(tables)) {
          const row = rows.find((candidate) => candidate._id === id);
          if (row !== undefined) {
            Object.assign(row, patch);
            return;
          }
        }

        throw new Error(`Missing test row ${id}.`);
      },
      query(tableName: AssetTable) {
        let rows = tables[tableName];
        const result = {
          async collect() {
            return rows;
          },
          async take(limit: number) {
            return rows.slice(0, limit);
          },
          filter(filterBuilder: (filter: unknown) => unknown) {
            const filter = {
              field(field: string) {
                return field;
              },
              eq(field: string, value: unknown) {
                rows = rows.filter((row) => row[field] === value);
                return true;
              },
            };
            filterBuilder(filter);
            return result;
          },
        };

        return {
          withIndex(_indexName: string, builder: (index: unknown) => unknown) {
            const values: Record<string, unknown> = {};
            const index = {
              eq(field: string, value: unknown) {
                values[field] = value;
                return index;
              },
            };
            builder(index);
            rows = rows.filter((row) =>
              Object.entries(values).every(([field, value]) => row[field] === value),
            );
            return result;
          },
        };
      },
    };
    const requestedBy = {
      tokenIdentifier: "api:user123",
      issuer: "vrdex:api",
      subject: "user123",
      displayName: "API user",
    };
    const intent = await createProfileAssetUploadIntentRecord(db as never, {
      requestedBy,
      targetProfileId: "profile123" as Id<"profiles">,
      originalFileName: " Logo.PNG ",
      mimeType: "image/png",
      byteSize: 2048,
      label: "  Primary   logo ",
      caption: " Brand mark ",
      placements: ["primary_logo"],
      source: "owner_authored",
      purpose: "owner_publish",
      now: 1000,
    });

    const pendingIntent = tables.profileAssetUploadIntents[0];
    assert.ok(pendingIntent);
    assert.equal(pendingIntent.targetProfileId, "profile123");
    assert.equal(pendingIntent.label, "Primary logo");
    assert.deepEqual(pendingIntent.placements, ["primary_logo"]);
    assert.equal(pendingIntent.purpose, "owner_publish");

    // Intents created before community proposals existed had no discriminator.
    // They were all owner uploads, so absence preserves that original behavior.
    delete pendingIntent.purpose;

    const completed = await finalizeProfileAssetUploadIntentUpload(db as never, {
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
      mimeType: "image/png",
      byteSize: 4096,
      now: 1500,
    });

    assert.deepEqual(completed.assetIds, ["profileAssets:1"]);
    assert.equal(tables.profileAssetUploadIntents[0]?.state, "consumed");
    const publishedAsset = tables.profileAssets[0];
    assert.ok(publishedAsset);
    assert.equal(publishedAsset.profileId, "profile123");
    assert.equal(publishedAsset.byteSize, 4096);
    assert.equal(publishedAsset.label, "Primary logo");
    assert.equal(publishedAsset.source, "owner_authored");
    const primaryPlacement = tables.profileAssetPlacements[0];
    assert.ok(primaryPlacement);
    assert.equal(primaryPlacement.placement, "primary_logo");
    assert.equal(primaryPlacement.selectionActorUserId, "user123");
    assert.ok(primaryPlacement.selectionOperationId);
    assert.equal(tables.profileAuditEvents[0]?.action, "api_profile_asset_uploaded");
    const audit = tables.apiWriteAuditEvents[0];
    assert.ok(audit);
    assert.equal(audit.action, "profile_asset_upload_completed");
    assert.equal(audit.actorKind, "upload_token");
    assert.equal(audit.routeClass, "asset_upload_intent");
    assert.deepEqual(audit.assetIds, ["profileAssets:1"]);
  });

  it("rejects targeted upload completion after profile ownership transfers", async () => {
    const intent = {
      _id: "profileAssetUploadIntents:1" as Id<"profileAssetUploadIntents">,
      _creationTime: 1,
      uploadToken: "upload-token",
      requestedBy: {
        tokenIdentifier: "api:user123",
        issuer: "vrdex:api",
        subject: "user123",
        displayName: "API user",
      },
      targetProfileId: "profile123" as Id<"profiles">,
      originalFileName: "logo.png",
      mimeType: "image/png",
      byteSize: 2048,
      storageKey: "profile-assets/logo.png",
      placements: ["primary_logo" as const],
      source: "owner_authored" as const,
      state: "pending" as const,
      createdAt: 1000,
      expiresAt: 2000,
      updatedAt: 1000,
    };
    const activeOwner = {
      profileId: intent.targetProfileId,
      userId: "new-owner",
      state: "active",
    };
    let writeAttempted = false;
    const db = {
      async get(id: string) {
        return id === intent._id ? intent : null;
      },
      query(tableName: string) {
        assert.equal(tableName, "profileOwners");
        let matchesOwner = true;

        return {
          withIndex(_indexName: string, builder: (index: unknown) => unknown) {
            const index = {
              eq(field: keyof typeof activeOwner, value: unknown) {
                matchesOwner &&= activeOwner[field] === value;
                return index;
              },
            };
            builder(index);

            return {
              filter(filterBuilder: (filter: unknown) => unknown) {
                const filter = {
                  field(field: keyof typeof activeOwner) {
                    return field;
                  },
                  eq(field: keyof typeof activeOwner, value: unknown) {
                    matchesOwner &&= activeOwner[field] === value;
                    return true;
                  },
                };
                filterBuilder(filter);

                return {
                  async take() {
                    return matchesOwner ? [activeOwner] : [];
                  },
                };
              },
            };
          },
        };
      },
      async patch() {
        writeAttempted = true;
      },
      async insert() {
        writeAttempted = true;
        return "unexpected";
      },
    };

    await assert.rejects(
      () =>
        finalizeProfileAssetUploadIntentUpload(db as never, {
          intentId: intent._id,
          uploadToken: intent.uploadToken,
          mimeType: "image/png",
          byteSize: 4096,
          now: 1500,
        }),
      /do not have permission to update this profile/,
    );
    assert.equal(writeAttempted, false);
    assert.equal(intent.state, "pending");
  });

  it("normalizes avatar appearance controls to a safe display range", () => {
    assert.deepEqual(
      normalizeProfileAvatarAppearance({
        borderEnabled: true,
        borderColor: "#AABBCC",
        borderWidthPx: 4.4,
        borderSoftnessPx: 11.6,
        radiusPercent: 17.8,
      }),
      {
        borderEnabled: true,
        borderColor: "#aabbcc",
        borderWidthPx: 4,
        borderSoftnessPx: 12,
        radiusPercent: 18,
      },
    );
    assert.equal(
      normalizeProfileAvatarAppearance({
        borderEnabled: false,
        borderColor: "#123456",
        borderWidthPx: 999,
        borderSoftnessPx: 999,
        radiusPercent: 999,
      }).radiusPercent,
      50,
    );
    assert.equal(
      normalizeProfileAvatarAppearance({
        borderEnabled: false,
        borderColor: "#123456",
        borderWidthPx: 999,
        borderSoftnessPx: 999,
        radiusPercent: 999,
      }).borderSoftnessPx,
      24,
    );
    assert.throws(
      () => normalizeProfileAvatarAppearance({ borderEnabled: true, borderColor: "red", radiusPercent: 20 }),
      /six-digit hex color/,
    );
  });

  it("reuses supplied display preferences when building public media kits", async () => {
    const profile = {
      _id: "profile-appearance",
      slug: "dj-aurora",
    } as Doc<"profiles">;
    const preference = {
      profileId: profile._id,
      compactDisplay: "logo",
      avatarAppearance: {
        borderEnabled: true,
        borderColor: "#67e8f9",
        borderWidthPx: 4,
        borderSoftnessPx: 12,
        radiusPercent: 18,
      },
      sectionOrder: ["links", "about"],
      updatedAt: 1,
    } as Doc<"profileAssetDisplayPreferences">;
    const db = {
      query(tableName: string) {
        if (tableName === "profileAssetDisplayPreferences") {
          throw new Error("Display preferences should be supplied by the caller.");
        }

        return {
          withIndex() {
            return {
              async collect() {
                return [];
              },
            };
          },
        };
      },
    };

    const mediaKit = await getPublicProfileMediaKit(db as never, profile, { preference });

    assert.equal(mediaKit.compactDisplay, "logo");
    assert.deepEqual(mediaKit.avatarAppearance, preference.avatarAppearance);
  });

  it("projects gallery order, featured media, and optional public metadata", async () => {
    const profile = {
      _id: "profile-gallery",
      slug: "dj-aurora",
    } as Doc<"profiles">;
    const first = {
      _id: "asset-first",
      profileId: profile._id,
      state: "active",
      visibility: "public",
      label: "Press portrait",
      altText: "DJ Aurora under violet stage light.",
      credit: "Photo by Example",
      mimeType: "image/webp",
      byteSize: 1_024,
    } as Doc<"profileAssets">;
    const second = {
      ...first,
      _id: "asset-second",
      label: "Wordmark",
      altText: undefined,
    } as Doc<"profileAssets">;
    const unplaced = {
      ...first,
      _id: "asset-unplaced",
      label: undefined,
      altText: undefined,
    } as Doc<"profileAssets">;
    const placements = [
      { assetId: second._id, placement: "gallery", position: 0, state: "active" },
      { assetId: first._id, placement: "gallery", position: 1, state: "active" },
      { assetId: first._id, placement: "featured", position: 0, state: "active" },
    ] as Doc<"profileAssetPlacements">[];
    const db = mediaKitDatabase([first, second, unplaced], placements);

    const mediaKit = await getPublicProfileMediaKit(db as never, profile);

    assert.deepEqual(mediaKit.assets.map((asset) => asset.assetId), [second._id, first._id, unplaced._id]);
    assert.deepEqual(mediaKit.galleryAssets.map((asset) => asset.assetId), [second._id, first._id]);
    assert.equal(mediaKit.featuredAsset?.assetId, first._id);
    assert.equal(mediaKit.featuredAsset?.altText, "DJ Aurora under violet stage light.");
    assert.equal(mediaKit.featuredAsset?.credit, "Photo by Example");
    assert.equal(mediaKit.galleryAssets[0]?.altText, undefined);
  });

  it("does not let media-kit placements bypass profile field visibility", async () => {
    const profile = {
      _id: "profile-private-media",
      slug: "dj-private",
      fieldVisibility: {
        avatarImageUrl: "private",
        bannerImageUrl: "private",
        mediaKit: "private",
      },
    } as Doc<"profiles">;
    const asset = {
      _id: "asset-private-media",
      profileId: profile._id,
      state: "active",
      visibility: "public",
      label: "Press image",
      mimeType: "image/webp",
      byteSize: 1_024,
    } as Doc<"profileAssets">;
    const placements = [
      { assetId: asset._id, placement: "profile_image", position: 0, state: "active" },
      { assetId: asset._id, placement: "banner", position: 0, state: "active" },
      { assetId: asset._id, placement: "primary_logo", position: 0, state: "active" },
      { assetId: asset._id, placement: "gallery", position: 0, state: "active" },
      { assetId: asset._id, placement: "featured", position: 0, state: "active" },
    ] as Doc<"profileAssetPlacements">[];
    const db = mediaKitDatabase([asset], placements);

    const mediaKit = await getPublicProfileMediaKit(db as never, profile);

    assert.equal(mediaKit.profileImage, undefined);
    assert.equal(mediaKit.banner, undefined);
    assert.equal(mediaKit.primaryLogo, undefined);
    assert.equal(mediaKit.featuredAsset, undefined);
    assert.deepEqual(mediaKit.additionalLogos, []);
    assert.deepEqual(mediaKit.galleryAssets, []);
    assert.deepEqual(mediaKit.assets, []);
    assert.equal(mediaKit.logoZipUrl, undefined);
  });

  it("keeps unlisted media on direct profiles but out of discovery", async () => {
    const profile = {
      _id: "profile-unlisted-media",
      slug: "dj-unlisted",
      fieldVisibility: { mediaKit: "unlisted" },
    } as Doc<"profiles">;
    const asset = {
      _id: "asset-unlisted-media",
      profileId: profile._id,
      state: "active",
      visibility: "public",
      label: "Logo",
      mimeType: "image/webp",
      byteSize: 1_024,
    } as Doc<"profileAssets">;
    const placements = [
      { assetId: asset._id, placement: "primary_logo", position: 0, state: "active" },
    ] as Doc<"profileAssetPlacements">[];
    const db = mediaKitDatabase([asset], placements);

    const direct = await getPublicProfileMediaKit(db as never, profile);
    const discovery = await getPublicProfileMediaKit(db as never, profile, {
      surface: "discovery",
    });

    assert.equal(direct.primaryLogo?.assetId, asset._id);
    assert.equal(discovery.primaryLogo, undefined);
    assert.deepEqual(discovery.assets, []);
  });
});
