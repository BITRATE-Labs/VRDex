import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ApiEventCreateRequestSchema,
  ApiEventUpdateRequestSchema,
  ApiEventWriteResponseSchema,
  ApiProfileAssetUploadErrorResponseSchema,
  ApiProfileAssetUploadIntentCompleteResponseSchema,
  ApiProfileAssetUploadIntentCreateRequestSchema,
  ApiProfileAssetUploadIntentCreateResponseSchema,
  ApiProfileUpdateRequestSchema,
  ApiProfileWriteResponseSchema,
} from "../src";

function webpUpload(originalFileName: string) {
  return { originalFileName, mimeType: "image/webp", byteSize: 1024 };
}

describe("@vrdex/api-contracts", () => {
  it("parses event creation contracts", () => {
    ApiEventCreateRequestSchema.parse({
      title: "Club Night",
      communitySlug: "club-name",
      startAt: 1770000000000,
      endAt: 1770003600000,
      timezone: "America/New_York",
      worldSlug: "afterglow-harbor",
      summary: "A public community event.",
      mediaLinks: [
        {
          type: "watch",
          label: "Watch",
          url: "https://example.test/watch",
        },
      ],
      participantLinks: [
        {
          personSlug: "artist-name",
          roleLabel: "DJ",
        },
      ],
      slotLinks: [
        {
          displayLabel: "Opening set",
          roleLabel: "DJ",
          startAt: 1770000000000,
          endAt: 1770003600000,
        },
      ],
    });

    ApiEventWriteResponseSchema.parse({
      eventId: "event123",
      slug: "club-night",
      eventPath: "/club-night",
      shortLinkCode: "abc123",
      shortLinkPath: "/s/abc123",
    });

    ApiEventUpdateRequestSchema.parse({
      summary: "Updated public event details.",
    });

    ApiEventUpdateRequestSchema.parse({
      doorsOpenAt: null,
      endAt: null,
      timezone: null,
      worldSlug: null,
      summary: null,
      notes: null,
      sourceUrl: null,
      posterImageUrl: null,
      bannerImageUrl: null,
      thumbnailImageUrl: null,
    });

    assert.throws(() =>
      ApiEventUpdateRequestSchema.parse({
        title: null,
      }),
    );
    assert.throws(() =>
      ApiEventUpdateRequestSchema.parse({
        communitySlug: null,
      }),
    );
    assert.throws(() =>
      ApiEventUpdateRequestSchema.parse({
        mediaLinks: null,
      }),
    );
    assert.throws(
      () =>
        ApiEventUpdateRequestSchema.parse({
          participantLinks: [],
        }),
      /participantLinks and slotLinks must be supplied together/,
    );
  });

  it("parses profile update contracts", () => {
    ApiProfileUpdateRequestSchema.parse({
      displayName: "Artist Name",
      aliases: ["Artist"],
      tags: ["House", "VRDJ"],
      headline: "Late-night VRChat floors",
      bio: null,
      region: "NA",
      timezone: "America/New_York",
      person: {
        pronouns: "they/them",
        roleTags: ["DJ", "Producer"],
      },
      expectedUpdatedAt: 1784635200000,
    });

    ApiProfileUpdateRequestSchema.parse({
      community: {
        subtype: "Club night",
        categoryTags: ["Music", "Social"],
      },
      expectedUpdatedAt: 1784635200000,
    });

    // Required on every update, with no exemption for owning the profile: a
    // guard the caller can decline by leaving the field out is not a guard.
    assert.throws(() =>
      ApiProfileUpdateRequestSchema.parse({
        headline: "Late-night VRChat floors",
      })
    );

    ApiProfileWriteResponseSchema.parse({
      profileId: "profile123",
      slug: "artist-name",
      profileType: "person",
      profilePath: "/artist-name",
      publiclyViewable: true,
    });

    // Required, not optional. A client reading the profile back to confirm a
    // write uses this to tell a deliberately private page from one that failed
    // to surface, and an omitted field would silently read as "hidden".
    assert.throws(() =>
      ApiProfileWriteResponseSchema.parse({
        profileId: "profile123",
        slug: "artist-name",
        profileType: "person",
        profilePath: "/artist-name",
      })
    );
  });

  it("parses profile asset upload-intent contracts", () => {
    ApiProfileAssetUploadIntentCreateRequestSchema.parse({
      originalFileName: "logo.png",
      mimeType: "image/png",
      byteSize: 1024,
      label: "Primary logo",
      placements: ["primary_logo"],
    });

    ApiProfileAssetUploadIntentCreateRequestSchema.parse({
      sourceUrl: "https://example.test/logo.webp",
      mimeType: "image/webp",
      caption: "Imported brand mark",
      placements: ["additional_logo"],
      position: 1,
    });
    ApiProfileAssetUploadIntentCreateRequestSchema.parse({
      ...webpUpload("gallery.webp"),
      label: "Gallery image",
      altText: "A gallery contract test image.",
      creditUrl: "https://example.test/artist",
      placements: ["gallery", "featured"],
    });
    ApiProfileAssetUploadIntentCreateRequestSchema.parse({
      ...webpUpload("missing-alt.webp"),
      label: "Missing alt",
      placements: ["gallery"],
    });
    assert.throws(() => ApiProfileAssetUploadIntentCreateRequestSchema.parse({
      ...webpUpload("missing-title.webp"),
      altText: "A gallery image without a title.",
      placements: ["gallery"],
    }), /require a title/);
    assert.throws(() => ApiProfileAssetUploadIntentCreateRequestSchema.parse({
      ...webpUpload("featured-only.webp"),
      label: "Featured only",
      placements: ["featured"],
    }), /must also be a gallery item/);
    for (const creditUrl of [
      "javascript:alert(1)",
      "https://user:secret@example.test/artist",
    ]) {
      assert.throws(() => ApiProfileAssetUploadIntentCreateRequestSchema.parse({
        ...webpUpload("unsafe-credit.webp"),
        label: "Unsafe credit",
        creditUrl,
        placements: ["gallery"],
      }), /HTTP or HTTPS without embedded credentials/);
    }
    assert.throws(() => ApiProfileAssetUploadIntentCreateRequestSchema.parse({
      originalFileName: "missing-size.webp",
      mimeType: "image/webp",
    }), /require byteSize/);

    ApiProfileAssetUploadIntentCreateResponseSchema.parse({
      profileId: "profile123",
      slug: "artist-name",
      profileType: "person",
      profilePath: "/artist-name",
      intentId: "intent123",
      uploadToken: "upload-token",
      uploadUrl: "/api/v0/profile-assets/upload-intents/intent123",
      uploadTokenHeader: "x-vrdex-upload-token",
      expiresAt: 1770000000000,
    });

    ApiProfileAssetUploadIntentCompleteResponseSchema.parse({
      intentId: "intent123",
      storageKey: "profile-assets/2026-07-05/token/logo.png",
      mimeType: "image/png",
      byteSize: 1024,
      assetIds: ["asset123"],
    });

    ApiProfileAssetUploadErrorResponseSchema.parse({
      error: "Upload token is required.",
    });
  });
});

it("profile updates preserve omitted, selected and cleared primary directory groups", () => {
  assert.equal("primaryGroupUrl" in ApiProfileUpdateRequestSchema.parse({expectedUpdatedAt: 100, displayName: "Example"}), false);
  assert.equal(ApiProfileUpdateRequestSchema.parse({expectedUpdatedAt: 100, primaryGroupUrl: null}).primaryGroupUrl, null);
  assert.equal(ApiProfileUpdateRequestSchema.parse({expectedUpdatedAt: 100, primaryGroupUrl: "https://vrc.group/TEST.1234"}).primaryGroupUrl, "https://vrc.group/TEST.1234");
});
