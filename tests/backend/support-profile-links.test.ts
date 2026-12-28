import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api } from "../../convex/_generated/api";
import { readProfileReferenceFromInput, readProfileSlugFromInput } from "../../convex/_profileSlugs";
import { isLiveRouteSlug, isReservedSlug } from "../../convex/_globalSlugs";
import { formatDigestEntry } from "../../convex/_supportDigest";
import { assertCommunitySuppression, modules, schema } from "./_supportRequestFixture";
import { unclaimedPerson } from "./_profileRecords";

describe("support request helpers", () => {
  it("reads a slug from the shapes people actually paste", () => {
    assert.equal(readProfileSlugFromInput("dj-aurora", "https://vrdex.net"), "dj-aurora");
    assert.equal(readProfileSlugFromInput("  DJ Aurora  ", "https://vrdex.net"), "dj-aurora");
    assert.equal(readProfileSlugFromInput("https://vrdex.net/p/dj-aurora", "https://vrdex.net"), "dj-aurora");
    assert.equal(
      readProfileSlugFromInput("https://vrdex.net/c/afterglow-social?x=1", "https://vrdex.net"),
      "afterglow-social",
    );
    assert.equal(readProfileSlugFromInput("vrdex.net/p/dj-aurora", "https://vrdex.net"), "dj-aurora");
    assert.equal(readProfileSlugFromInput("", "https://vrdex.net"), "");
    // A bare origin carries no profile, and normalizing the host would invent a
    // slug-shaped string that resolves to nothing.
    assert.equal(readProfileSlugFromInput("https://vrdex.net", "https://vrdex.net"), "");
    // Evidence links are the common paste into this field, and any dotted host
    // used to qualify: the last segment became a valid-looking slug pointing at
    // some unrelated profile while the URL that mattered was thrown away.
    assert.equal(readProfileSlugFromInput("https://vrchat.com/home/user/usr_123", "https://vrdex.net"), "");
    assert.equal(readProfileSlugFromInput("https://discord.gg/abcdef", "https://vrdex.net"), "");
    assert.equal(readProfileSlugFromInput("https://vrdex.net/w/neon-harbor", "https://vrdex.net"), "");
  });

  it("names a missing contact rather than leaving a gap in the digest", () => {
    const entry = formatDigestEntry(
      {
        table: "supportRequests" as const,
        id: "irrelevant",
        topic: "feedback",
        profileSlug: null,
        profileType: null,
        displayName: null,
        requesterContact: null,
        requesterSubject: null,
        message: "Anonymous feedback.",
        createdAt: 0,
      },
      undefined,
    );

    assert.match(entry, /Reply to: not given/);
    assert.match(entry, /Signed in as: not signed in/);
    assert.match(entry, /Profile: not given/);
  });

  it("links the profile when the deployment knows its own origin", () => {
    const entry = formatDigestEntry(
      {
        table: "supportRequests" as const,
        id: "irrelevant",
        topic: "ownership_dispute",
        profileSlug: "dj-aurora",
        profileType: "person" as const,
        displayName: "DJ Aurora",
        requesterContact: "someone@example.test",
        requesterSubject: "user_123",
        message: "That listing is about me.",
        createdAt: 0,
      },
      "https://vrdex.net",
    );

    assert.match(entry, /Ownership dispute/);
    assert.match(entry, /https:\/\/vrdex\.net\/dj-aurora/);
  });
});

describe("support request review findings, third round", () => {
  it("reads a profile link from a deployment without a dotted host", () => {
    assert.equal(
      readProfileSlugFromInput("http://localhost:3000/p/dj-aurora", "http://localhost:3000"),
      "dj-aurora",
    );
    assert.equal(
      readProfileSlugFromInput("http://127.0.0.1:3210/c/afterglow-social", undefined),
      "afterglow-social",
    );
    assert.equal(readProfileSlugFromInput("http://[::1]:3000/p/dj-aurora", undefined), "dj-aurora");
    // Still only the two profile routes, whatever the host.
    assert.equal(readProfileSlugFromInput("http://localhost:3000/w/neon-harbor", "https://vrdex.net"), "");
  });
});

describe("support request review findings, fourth round", () => {
  /**
   * A pre-claim request names a listing that does not exist yet, so no stored
   * record corrects a wrong type, and `hasAcceptedSuppression` checks type: the
   * listing someone asked to keep down could be published anyway.
   */
  it("takes the profile type from a pasted community link over the selector", async () => {
    const t = convexTest({ schema, modules });

    await t.mutation(api.suppressions.requestProfileSuppression, {
      requestType: "pre_claim_safety",
      profileSlug: "https://vrdex.net/c/afterglow-social",
      // What the form sends when nobody touches the selector.
      profileType: "person",
      requesterNote: "This community listing should not be published.",
    });

    await assertCommunitySuppression(t);
  });

  it("reads the route type out of a pasted link", () => {
    assert.deepEqual(readProfileReferenceFromInput("https://vrdex.net/c/afterglow-social", "https://vrdex.net"), {
      slug: "afterglow-social",
      profileType: "community",
    });
    assert.deepEqual(readProfileReferenceFromInput("https://vrdex.net/p/dj-aurora", "https://vrdex.net"), {
      slug: "dj-aurora",
      profileType: "person",
    });
    // A bare slug names no route, so it carries no type to trust.
    assert.deepEqual(readProfileReferenceFromInput("dj-aurora", "https://vrdex.net"), {
      slug: "dj-aurora",
      profileType: null,
    });
  });

  it("reads the profile out of a root link, which is what the site serves now", () => {
    // The link someone actually has in front of them. Rejecting it dropped the only
    // identifier on their dispute, which is the failure the prefixed forms were
    // parsed to prevent in the first place.
    assert.deepEqual(readProfileReferenceFromInput("https://vrdex.net/dj-aurora", "https://vrdex.net"), {
      slug: "dj-aurora",
      profileType: null,
    });
    assert.deepEqual(readProfileReferenceFromInput("vrdex.net/afterglow-social", "https://vrdex.net"), {
      slug: "afterglow-social",
      profileType: null,
    });
    assert.equal(
      readProfileReferenceFromInput("https://vrdex.net/dj-aurora?utm_source=x", "https://vrdex.net").slug,
      "dj-aurora",
    );

    // No prefix means no assertion about the kind, so nothing can disagree with the
    // record. getRequestedProfile already treats null as "whatever the record says".
    assert.equal(
      readProfileReferenceFromInput("https://vrdex.net/afterglow-social", "https://vrdex.net").profileType,
      null,
    );

    // A route is a page, not a profile named after one.
    assert.equal(readProfileReferenceFromInput("https://vrdex.net/support", "https://vrdex.net").slug, "");
    assert.equal(readProfileReferenceFromInput("https://vrdex.net/lookup", "https://vrdex.net").slug, "");

    // Route names only. A premium name is withheld from self-serve but an operator
    // can grant it, so once `basic` belongs to somebody it is a real profile link.
    // Refusing the whole reserved set here would drop the identifier off that
    // owner's dispute -- the failure this parser exists to prevent.
    assert.equal(isReservedSlug("basic"), true);
    assert.equal(isLiveRouteSlug("basic"), false);
    assert.deepEqual(readProfileReferenceFromInput("https://vrdex.net/basic", "https://vrdex.net"), {
      slug: "basic",
      profileType: null,
    });

    // Still only one segment, and still only this deployment's origins.
    assert.equal(readProfileReferenceFromInput("https://vrdex.net/dj-aurora/extra", "https://vrdex.net").slug, "");
    assert.equal(readProfileReferenceFromInput("https://anywhere.example/dj-aurora", "https://vrdex.net").slug, "");
  });
});


describe("support request review findings, seventh round", () => {
  /**
   * Slug generation maps `dj_aurora` onto `dj-aurora`, so a pasted URL naming
   * one thing resolved to a different real listing and the digest showed the
   * substitute while discarding the URL actually given.
   */
  it("does not rewrite a pasted path onto a different profile", () => {
    assert.equal(readProfileReferenceFromInput("https://vrdex.net/p/dj_aurora", "https://vrdex.net").slug, "");
    assert.equal(readProfileReferenceFromInput("https://vrdex.net/p/DJ Aurora", "https://vrdex.net").slug, "");
    // Case and percent-encoding change nothing about which profile is named.
    // A 404 on the site, because the public route validates the segment as
    // written, so it names no profile here either.
    assert.equal(
      readProfileReferenceFromInput("https://vrdex.net/p/DJ-Aurora", "https://vrdex.net").slug,
      "",
    );
    assert.equal(readProfileReferenceFromInput("https://vrdex.net/p/dj%2Daurora", "https://vrdex.net").slug, "dj-aurora");
    // A bare typed word is still normalized, since it is not a precise link.
    assert.equal(readProfileReferenceFromInput("DJ Aurora", "https://vrdex.net").slug, "dj-aurora");
  });
});


describe("support request review findings, tenth round", () => {
  /**
   * Slugs are unique across both entity types, so `/c/foo` resolves the person
   * holding `foo` just as happily as a community would. Storing that profile's
   * id meant an accepted community opt-out retracted a person, since the
   * acceptance resolver trusts a stored id unconditionally.
   */
  it("does not resolve a pasted community link onto a person", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      await ctx.db.insert("profiles", unclaimedPerson("aurora", "Aurora", now));
    });

    await t.mutation(api.suppressions.requestProfileSuppression, {
      requestType: "owner_opt_out",
      profileSlug: "https://vrdex.net/c/aurora",
      requesterNote: "Our community listing should come down.",
    });

    const stored = await t.run(async (ctx) =>
      ctx.db.query("profileSuppressionRequests").collect(),
    );

    // No id, so acceptance cannot retract the person holding that slug.
    assert.equal(stored[0].profileId, undefined);
    assert.equal(stored[0].profileSlug, "aurora");
    assert.equal(stored[0].profileType, "community");
  });
});


describe("support request review findings, eleventh round", () => {
  /**
   * A URL with more path after the slug does not resolve to the profile page,
   * so accepting it named a real profile the pasted link never pointed at.
   */
  it("rejects a profile URL with anything after the slug", () => {
    assert.equal(readProfileReferenceFromInput("https://vrdex.net/p/dj-aurora/extra", "https://vrdex.net").slug, "");
    assert.equal(readProfileReferenceFromInput("https://vrdex.net/c/afterglow/edit", "https://vrdex.net").slug, "");

    // A trailing slash, query, or fragment is still the same route.
    assert.equal(readProfileReferenceFromInput("https://vrdex.net/p/dj-aurora/", "https://vrdex.net").slug, "dj-aurora");
    assert.equal(
      readProfileReferenceFromInput("https://vrdex.net/p/dj-aurora?utm_source=x", "https://vrdex.net").slug,
      "dj-aurora",
    );
    assert.equal(
      readProfileReferenceFromInput("https://vrdex.net/p/dj-aurora#links", "https://vrdex.net").slug,
      "dj-aurora",
    );
  });
});


describe("support request review findings, twelfth round", () => {
  /**
   * A pasted link's host is part of what it names. Discarding it meant
   * `https://anywhere.example/p/dj-aurora` resolved `dj-aurora` here, and on a
   * suppression that stored the real profile's id for an operator to act on.
   */
  it("only resolves profile links belonging to this deployment", () => {
    assert.equal(
      readProfileReferenceFromInput("https://anywhere.example/p/dj-aurora", "https://vrdex.net")
        .slug,
      "",
    );
    assert.equal(
      readProfileReferenceFromInput("anywhere.example/p/dj-aurora", "https://vrdex.net").slug,
      "",
    );
    assert.equal(
      readProfileReferenceFromInput("https://vrdex.net/p/dj-aurora", "https://vrdex.net").slug,
      "dj-aurora",
    );

    // Loopback always, since a self-hosted instance serves its own links from
    // one and may not have set an origin at all.
    assert.equal(
      readProfileReferenceFromInput("http://localhost:3000/p/dj-aurora", undefined).slug,
      "dj-aurora",
    );
    assert.equal(
      readProfileReferenceFromInput("http://127.0.0.1:3210/c/afterglow", undefined).slug,
      "afterglow",
    );

    // A bare slug is not a link and carries no host to disagree with.
    assert.equal(readProfileReferenceFromInput("dj-aurora", "https://vrdex.net").slug, "dj-aurora");
  });
});


describe("support request review findings, thirteenth round", () => {
  /**
   * Production binds the apex and the www domain and serves profiles from
   * both, so a visitor reading their own profile at the second one pastes
   * exactly what their address bar shows.
   */
  it("accepts both production spellings of the deployment host", () => {
    for (const configured of ["https://vrdex.net", "https://www.vrdex.net"]) {
      assert.equal(
        readProfileReferenceFromInput("https://vrdex.net/p/dj-aurora", configured).slug,
        "dj-aurora",
        `apex link under ${configured}`,
      );
      assert.equal(
        readProfileReferenceFromInput("https://www.vrdex.net/p/dj-aurora", configured).slug,
        "dj-aurora",
        `www link under ${configured}`,
      );
    }

    // Still only this deployment: a lookalike prefix is not the same host.
    assert.equal(
      readProfileReferenceFromInput("https://wwwXvrdex.net/p/dj-aurora", "https://vrdex.net").slug,
      "",
    );
    assert.equal(
      readProfileReferenceFromInput("https://vrdex.net.evil.example/p/dj-aurora", "https://vrdex.net")
        .slug,
      "",
    );
  });
});


describe("support request review findings, fourteenth round", () => {
  /**
   * A name-only or unresolved request has no record to correct a wrong type.
   * The resolver scans only the kind it was given and the publication guard
   * checks type, so a community opt-out filed as a person could be accepted
   * while the community stayed public and publishable.
   */
  it("keeps an explicitly chosen community type on an unresolved request", async () => {
    const t = convexTest({ schema, modules });

    await t.mutation(api.suppressions.requestProfileSuppression, {
      requestType: "pre_claim_safety",
      displayName: "Aurora Collective",
      profileType: "community",
      requesterNote: "This community listing should not be published.",
    });

    const stored = await assertCommunitySuppression(t);
    assert.equal(stored[0].profileId, undefined);
  });
});


describe("support request review findings, fifteenth round", () => {
  /**
   * The public route validates the segment as written, so `/p/DJ-Aurora` is a
   * 404. Lowercasing it here resolved a real profile from a link that does not
   * work, and on a suppression stored that profile's id.
   */
  it("does not rescue a pasted path by changing its case", () => {
    assert.equal(
      readProfileReferenceFromInput("https://vrdex.net/p/DJ-Aurora", "https://vrdex.net").slug,
      "",
    );
    assert.equal(
      readProfileReferenceFromInput("https://vrdex.net/p/dj-aurora", "https://vrdex.net").slug,
      "dj-aurora",
    );
    // Percent-encoding still decodes: it is the same address, spelled for a URL.
    assert.equal(
      readProfileReferenceFromInput("https://vrdex.net/p/dj%2Daurora", "https://vrdex.net").slug,
      "dj-aurora",
    );
  });

  /**
   * A hosted deployment resolving `http://localhost/p/x` against its own data
   * meant a pasted development URL named a production profile.
   */
  it("accepts loopback only where the deployment is loopback", () => {
    assert.equal(
      readProfileReferenceFromInput("http://localhost:3000/p/dj-aurora", "https://vrdex.net").slug,
      "",
    );
    assert.equal(
      readProfileReferenceFromInput("http://localhost:3000/p/dj-aurora", "http://localhost:3000")
        .slug,
      "dj-aurora",
    );
    // No configured origin at all is the self-hosted mid-setup case.
    assert.equal(
      readProfileReferenceFromInput("http://127.0.0.1:3210/c/afterglow", undefined).slug,
      "afterglow",
    );
  });
});


describe("support request review findings, sixteenth round", () => {
  /**
   * A port is part of which service a URL belongs to. Comparing hostnames
   * discarded it, so a self-hosted deployment accepted a link from an unrelated
   * service on the same machine and resolved its path here.
   */
  it("matches the whole origin, port and scheme included", () => {
    const configured = "https://example.test:8443";

    assert.equal(
      readProfileReferenceFromInput("https://example.test:8443/p/dj-aurora", configured).slug,
      "dj-aurora",
    );
    assert.equal(
      readProfileReferenceFromInput("https://example.test:9999/p/dj-aurora", configured).slug,
      "",
      "a different port is a different service",
    );
    assert.equal(
      readProfileReferenceFromInput("http://example.test:8443/p/dj-aurora", configured).slug,
      "",
      "a different scheme is a different origin",
    );

    // The default port stays implicit, as a browser writes it.
    assert.equal(
      readProfileReferenceFromInput("https://vrdex.net/p/dj-aurora", "https://vrdex.net").slug,
      "dj-aurora",
    );
    assert.equal(
      readProfileReferenceFromInput("https://www.vrdex.net/p/dj-aurora", "https://vrdex.net").slug,
      "dj-aurora",
    );
  });
});


describe("support request review findings, seventeenth round", () => {
  /**
   * Deriving a `www.` sibling for whatever host was configured trusted an
   * origin nobody said was ours. VRDex production binds both names; a
   * self-hoster's sibling may belong to somebody else entirely.
   */
  it("trusts the www sibling only for the hosted VRDex origins", () => {
    assert.equal(
      readProfileReferenceFromInput("https://www.vrdex.net/p/dj-aurora", "https://vrdex.net").slug,
      "dj-aurora",
    );
    assert.equal(
      readProfileReferenceFromInput(
        "https://www.tenant.example.com/p/dj-aurora",
        "https://tenant.example.com",
      ).slug,
      "",
      "a self-hoster's www sibling is not automatically theirs",
    );
    assert.equal(
      readProfileReferenceFromInput(
        "https://tenant.example.com/p/dj-aurora",
        "https://tenant.example.com",
      ).slug,
      "dj-aurora",
    );
  });

  /**
   * Only `/p` and `/c` are routes, so `/P/dj-aurora` is a 404. Accepting it
   * resolved the real listing from a link that does not work.
   */
  it("matches the route prefix case-sensitively", () => {
    assert.equal(
      readProfileReferenceFromInput("https://vrdex.net/P/dj-aurora", "https://vrdex.net").slug,
      "",
    );
    assert.equal(
      readProfileReferenceFromInput("https://vrdex.net/C/afterglow", "https://vrdex.net").slug,
      "",
    );
    // The scheme stays case-insensitive, which is what a URL actually allows.
    assert.equal(
      readProfileReferenceFromInput("HTTPS://vrdex.net/p/dj-aurora", "https://vrdex.net").slug,
      "dj-aurora",
    );
  });
});
