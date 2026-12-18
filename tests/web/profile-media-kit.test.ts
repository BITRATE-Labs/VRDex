import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  hasRenderableProfileMediaKit,
  profileMediaMimeType,
} from "../../apps/web/src/lib/profile-media-kit";

function mediaKitVisible(content: Partial<Parameters<typeof hasRenderableProfileMediaKit>[0]> = {}) {
  return hasRenderableProfileMediaKit({
    additionalLogoCount: 0,
    galleryAssetCount: 0,
    galleryEnabled: false,
    hasPrimaryLogo: false,
    logoCount: 0,
    ...content,
  });
}

describe("profile media-kit visibility", () => {
  it("does not render an empty section while the gallery feature is disabled", () => {
    assert.equal(mediaKitVisible(), false);
  });

  it("uses the content available to the enabled and disabled render branches", () => {
    assert.equal(mediaKitVisible({ galleryEnabled: true, galleryAssetCount: 1 }), true);
    assert.equal(mediaKitVisible({ additionalLogoCount: 1, logoCount: 1 }), true);
  });
});

describe("profile media-kit MIME fallback", () => {
  it("accepts supported extensions when the browser omits MIME", () => {
    assert.equal(profileMediaMimeType("", "portrait.webp"), "image/webp");
    assert.equal(profileMediaMimeType("", "logo.SVG"), "image/svg+xml");
  });

  it("falls back from generic MIME but does not override an unsupported declared MIME", () => {
    assert.equal(profileMediaMimeType("application/octet-stream", "portrait.webp"), "image/webp");
    assert.equal(profileMediaMimeType("text/plain", "portrait.webp"), null);
    assert.equal(profileMediaMimeType("", "animated.gif"), null);
  });
});
