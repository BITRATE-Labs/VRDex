import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { stepVersion, storeLink } from "../../apps/web/src/app/account/library/library-original";

describe("item versions", () => {
  it("changes only the last number, preserving prefixes and padding", () => {
    assert.equal(stepVersion("v1.02.009", 1), "v1.02.010");
    assert.equal(stepVersion("V2.10", -1), "V2.9");
    assert.equal(stepVersion("0003", -1), "0002");
    assert.equal(stepVersion("9007199254740992", 1), "9007199254740993");
  });

  it("keeps custom labels editable without offering numeric steps", () => {
    for (const text of ["Fall edition", "1.0-beta", "149 mm", "v2.", "1..2", "2026-01-02"]) {
      assert.equal(stepVersion(text, 1), null);
      assert.equal(stepVersion(text, -1), null);
    }
  });

  it("stays within the field limits", () => {
    assert.equal(stepVersion("", 1), "1");
    assert.equal(stepVersion("", -1), null);
    assert.equal(stepVersion("V1.0", -1), null);
    assert.equal(stepVersion("9".repeat(80), 1), null);
  });
});

describe("item store links", () => {
  it("retains the store address, including the product query and selected option", () => {
    const link = storeLink("https://shop.example.com/a%20coat?variant=red#sizes");
    assert.equal(link?.host, "shop.example.com");
    assert.equal(link?.href, "https://shop.example.com/a%20coat?variant=red#sizes");
  });

  it("never opens insecure, malformed or credentialed addresses", () => {
    for (const url of [
      "", "shop.example.com", "/item", "http://example.com", "file:///item", "javascript:void(0)",
      "https://user@example.com", "https://:password@example.com",
    ]) assert.equal(storeLink(url), null);
  });
});
