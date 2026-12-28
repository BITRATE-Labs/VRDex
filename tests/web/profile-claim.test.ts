import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ownerProfileDestinationPath,
  parseClaimEntrySource,
  profileClaimPath,
  profileClaimSlugFromInput,
} from "../../apps/web/src/lib/profile-claim";
import { normalizeVrchatTargetId } from "../../convex/_vrchatIdentity";

describe("profile claim navigation", () => {
  it("builds a canonical encoded contextual route", () => {
    assert.equal(profileClaimPath("dj/basic", "search"), "/claim/dj%2Fbasic?source=search");
    assert.equal(profileClaimPath("afterglow", undefined), "/claim/afterglow");
  });

  it("keeps public profiles on public routes and private owners on an owner-aware destination", () => {
    assert.equal(
      ownerProfileDestinationPath({ hasPublicProfile: true, slug: "dj/basic" }, "/account"),
      "/dj%2Fbasic",
    );
    assert.equal(
      ownerProfileDestinationPath(
        { hasPublicProfile: false, slug: "private-club" },
        "/account/appearance",
      ),
      "/account/appearance",
    );
  });

  it("accepts only bounded entry sources", () => {
    assert.equal(parseClaimEntrySource("account"), "account");
    assert.equal(parseClaimEntrySource("search"), "search");
    assert.equal(parseClaimEntrySource("unknown"), "profile");
  });

  for (const { title, links } of [
    {
      title: "preserves legacy profile link parsing before redirecting",
      links: [
        ["https://vrdex.net/p/dj-celine", "dj-celine"],
        ["/afterglow-social?ref=account", "afterglow-social"],
        ["dj-basic", "dj-basic"],
      ],
    },
    {
      title: "reads the slug out of a root profile link, with or without a scheme",
      links: [
        ["https://vrdex.net/afterglow", "afterglow"],
        // Address bars often omit the scheme. The host must never become the slug.
        ["vrdex.net/afterglow", "afterglow"],
        ["www.vrdex.net/dj-celine?ref=account", "dj-celine"],
        ["afterglow", "afterglow"],
      ],
    },
    {
      title: "strips a scheme-less host that new URL would mistake for a scheme",
      links: [
        // new URL accepts localhost: as a scheme and returns 3000/afterglow as the pathname.
        ["localhost:3000/afterglow", "afterglow"],
        ["127.0.0.1:3210/dj-celine", "dj-celine"],
        ["localhost:3000/p/dj-celine", "dj-celine"],
        ["http://localhost:3000/afterglow", "afterglow"],
      ],
    },
    {
      title: "strips a host that has no dot or colon to give it away",
      links: [
        // Local and single-label hosts are distinguished by path length.
        ["localhost/afterglow", "afterglow"],
        ["devbox/afterglow", "afterglow"],
        ["devbox/p/dj-celine", "dj-celine"],
        ["localhost/c/afterglow-social", "afterglow-social"],
        ["/afterglow", "afterglow"],
      ],
    },
  ] as const) {
    it(title, () => {
      for (const [input, expected] of links) {
        assert.equal(profileClaimSlugFromInput(input), expected, input);
      }
    });
  }
});

describe("VRChat claim targets", () => {
  const userId = "usr_3f510886-35c4-4e2b-bdb0-2a43cc36023f";
  const groupId = "grp_3f510886-35c4-4e2b-bdb0-2a43cc36023f";

  it("normalizes canonical user and group URLs", () => {
    assert.equal(normalizeVrchatTargetId(`https://vrchat.com/home/user/${userId}`, "vrchat_user"), userId);
    assert.equal(normalizeVrchatTargetId(`https://vrchat.com/home/group/${groupId}`, "vrchat_group"), groupId);
  });

  it("rejects the wrong entity type and malformed ids", () => {
    assert.equal(normalizeVrchatTargetId(groupId, "vrchat_user"), null);
    assert.equal(normalizeVrchatTargetId("usr_not-a-uuid", "vrchat_user"), null);
  });
});
