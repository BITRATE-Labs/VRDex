import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Doc } from "../../convex/_generated/dataModel";
import { PROFILE_ALIAS_MAX_COUNT } from "../../convex/_profileSubmissions";
import { assertProfileEditNotSuppressed, sanitizeApiProfileUpdateInput } from "../../convex/_profileUpdates";
import { claimedPerson } from "./_profileUpdateFixture";

function withOwnerTwitchLink() {
  return {
    ...claimedPerson,
    claimState: "unclaimed",
    outboundLinks: [
      {
        type: "twitch",
        label: "Twitch",
        url: "https://twitch.tv/snekwtf",
        source: "owner_authored",
      },
    ],
  } as unknown as Doc<"profiles">;
}

function assertSubmittedPair(links: Array<{ source: string }>) {
  assert.deepEqual(links.map((link) => link.source), [
    "community_submitted",
    "community_submitted",
  ]);
}

describe("API profile update helpers", () => {
  it("stamps link provenance from the writer, not from the code path", () => {
    // One sanitizer serves the owner and the community, so the stamp has to
    // follow the subject. Calling a third party's links owner-authored would be
    // a plain lie on a surface that renders provenance as a trust signal.
    const unclaimedPerson = { ...claimedPerson, claimState: "unclaimed" } as Doc<"profiles">;
    const links = [{ type: "twitch", url: "https://twitch.tv/snekwtf" }];

    assert.equal(
      (
        sanitizeApiProfileUpdateInput(unclaimedPerson, { outboundLinks: links }, "community_submitter")
          .patch.outboundLinks as Array<{ source: string }>
      )[0]?.source,
      "community_submitted",
    );
    assert.equal(
      (
        sanitizeApiProfileUpdateInput(claimedPerson, { outboundLinks: links }, "claimed_owner")
          .patch.outboundLinks as Array<{ source: string }>
      )[0]?.source,
      "owner_authored",
    );
  });

  it("keeps the provenance a link already had", () => {
    // The form posts the whole array back, so without this, saving an unrelated
    // field restamps every owner-authored link as community-submitted --
    // downgrading a trust signal nobody touched.
    const withLinks = withOwnerTwitchLink();

    const links = sanitizeApiProfileUpdateInput(
      withLinks,
      {
        outboundLinks: [
          // Echoes the provenance it arrived with, which is what the editor
          // sends for a row nobody touched.
          { type: "twitch", url: "https://twitch.tv/snekwtf", source: "owner_authored" },
          { type: "soundcloud", url: "https://soundcloud.com/snekwtf" },
        ],
      },
      "community_submitter",
    ).patch.outboundLinks as Array<{ source: string; type: string }>;

    assert.deepEqual(
      links.map((link) => [link.type, link.source]),
      [
        ["twitch", "owner_authored"],
        ["soundcloud", "community_submitted"],
      ],
    );
  });

  it("keeps stored provenance for a writer whose request cannot carry a claim", () => {
    // `ApiProfileUpdateRequestSchema` has no `source` field, so an owner
    // patching one link through the public API sends a claim for none of them.
    // Falling through to the sanitizer restamped the whole set `owner_authored`,
    // erasing the trust signal the reviewed and partner rows exist to carry.
    const withLinks = {
      ...claimedPerson,
      outboundLinks: [
        {
          type: "twitch",
          label: "Twitch",
          url: "https://twitch.tv/snekwtf",
          source: "reviewed",
        },
        {
          type: "soundcloud",
          label: "SoundCloud",
          url: "https://soundcloud.com/snekwtf",
          source: "partner_provided",
        },
      ],
    } as unknown as Doc<"profiles">;

    const links = sanitizeApiProfileUpdateInput(
      withLinks,
      {
        outboundLinks: [
          { type: "twitch", url: "https://twitch.tv/snekwtf", label: "Twitch stream" },
          { type: "soundcloud", url: "https://soundcloud.com/snekwtf" },
        ],
      },
      "claimed_owner",
    ).patch.outboundLinks as Array<{ source: string; type: string }>;

    assert.deepEqual(
      links.map((link) => [link.type, link.source]),
      [
        ["twitch", "reviewed"],
        ["soundcloud", "partner_provided"],
      ],
    );
  });

  it("refuses a provenance claim on a destination whose rows disagree", () => {
    // The claim used to be honoured whenever *some* stored row carried it. On a
    // mixed destination the rows are indistinguishable, so a community
    // contributor could drop the community row, submit the owner-authored source
    // of the one beside it, and keep a stamp for a row they had just deleted.
    const withDisagreement = {
      ...claimedPerson,
      claimState: "unclaimed",
      outboundLinks: [
        { type: "twitch", label: "Twitch", url: "https://twitch.tv/snekwtf", source: "owner_authored" },
        {
          type: "twitch",
          label: "Twitch",
          url: "https://twitch.tv/snekwtf",
          source: "community_submitted",
        },
      ],
    } as unknown as Doc<"profiles">;

    const links = sanitizeApiProfileUpdateInput(
      withDisagreement,
      {
        outboundLinks: [
          { type: "twitch", url: "https://twitch.tv/snekwtf", source: "owner_authored" },
        ],
      },
      "community_submitter",
    ).patch.outboundLinks as Array<{ source: string }>;

    assert.deepEqual(links.map((link) => link.source), ["community_submitted"]);
  });

  it("declines to inherit provenance a destination does not agree on", () => {
    // Inheriting by destination is only safe where the destination speaks with
    // one voice. Two stored rows disagreeing is the case that defeated the
    // earlier destination-keyed attempts, which handed sources out in stored
    // order and promoted the row sitting behind a deleted one. Here the writer
    // keeps their own stamp, which cannot invent authority nobody granted.
    const withDisagreement = {
      ...claimedPerson,
      outboundLinks: [
        { type: "twitch", label: "Twitch", url: "https://twitch.tv/snekwtf", source: "reviewed" },
        {
          type: "twitch",
          label: "Twitch",
          url: "https://twitch.tv/snekwtf",
          source: "partner_provided",
        },
      ],
    } as unknown as Doc<"profiles">;

    const links = sanitizeApiProfileUpdateInput(
      withDisagreement,
      { outboundLinks: [{ type: "twitch", url: "https://twitch.tv/snekwtf" }] },
      "claimed_owner",
    ).patch.outboundLinks as Array<{ source: string }>;

    assert.deepEqual(links.map((link) => link.source), ["owner_authored"]);
  });

  // Scheme and host are case-insensitive; a path is not. Folding the whole URL
  // made `/Mix` and `/mix` one destination, so a writer could move an
  // owner-authored link to a different page on a case-sensitive host and keep the
  // stamp. The form drops the claim for a case-only edit, but the mutation takes
  // `source` from any caller, so the form cannot be where this is decided.
  it("honours a provenance claim only for the exact destination", () => {
    const withLinks = {
      ...claimedPerson,
      claimState: "unclaimed",
      outboundLinks: [
        {
          type: "website",
          label: "Website",
          url: "https://example.invalid/Mix",
          source: "owner_authored",
        },
      ],
    } as unknown as Doc<"profiles">;
    const sourceFor = (url: string) =>
      (
        sanitizeApiProfileUpdateInput(
          withLinks,
          { outboundLinks: [{ type: "website", url, source: "owner_authored" }] },
          "community_submitter",
        ).patch.outboundLinks as Array<{ source: string }>
      )[0]?.source;

    assert.equal(sourceFor("https://example.invalid/Mix"), "owner_authored");
    // A different page on a case-sensitive host is a different destination, so
    // the claim is refused and the writer gets their own stamp.
    assert.equal(sourceFor("https://example.invalid/mix"), "community_submitted");
    // Host case genuinely is case-insensitive, so this reaches the patch as a
    // changed URL and the claim still matches the link it names.
    assert.equal(sourceFor("https://EXAMPLE.invalid/Mix"), "owner_authored");
  });

  // The editor posts the alias list it rendered on every save, so treating any
  // defined `aliases` as a proposed identity re-asks the suppression question
  // about names already on the profile. A profile carrying a legacy alias that a
  // later name-only request covers would then refuse every edit, including a bio
  // typo, naming nothing the writer could act on.
  it("asks the suppression question only when the identity changes", async () => {
    let asked = false;
    const db = {
      query() {
        asked = true;

        return {
          withIndex() {
            return { collect: async () => [] };
          },
        };
      },
    };
    const publicProfile = {
      ...claimedPerson,
      publicationState: "published",
      publicSurfacingState: "public",
      aliases: ["Legacy Name"],
    } as unknown as Doc<"profiles">;

    await assertProfileEditNotSuppressed(db as never, publicProfile, {
      aliases: ["Legacy Name"],
    });
    assert.equal(asked, false);

    await assertProfileEditNotSuppressed(db as never, publicProfile, {
      aliases: ["Legacy Name", "A New Name"],
    });
    assert.equal(asked, true);
  });

  // Skipping the permission check for a group that happened to match made the
  // mutation an oracle: post a guessed alias array at an unclaimed profile whose
  // aliases are private, and the reply says whether the guess was right -- an
  // exact one took the no-op path and succeeded, a wrong one was refused by name.
  // Neither advances `updatedAt`, so the guessing could run indefinitely.
  it("refuses a withheld field whether or not the guess was right", () => {
    const withPrivateAliases = {
      ...claimedPerson,
      claimState: "unclaimed",
      aliases: ["Secret Alias"],
      fieldVisibility: { aliases: "private" },
    } as unknown as Doc<"profiles">;

    for (const guess of [["Secret Alias"], ["Wrong Guess"]]) {
      assert.throws(
        () =>
          sanitizeApiProfileUpdateInput(
            withPrivateAliases,
            { aliases: guess, bio: "Corrected biography" },
            "community_submitter",
          ),
        /aliases field cannot be edited/,
        guess.join(","),
      );
    }

    // The same shape for a private nested list, which is its own group.
    assert.throws(
      () =>
        sanitizeApiProfileUpdateInput(
          {
            ...claimedPerson,
            claimState: "unclaimed",
            person: { roleTags: ["Secret Role"] },
            fieldVisibility: { personRoleTags: "private" },
          } as unknown as Doc<"profiles">,
          { person: { roleTags: ["Secret Role"] } },
          "community_submitter",
        ),
      /person field cannot be edited/,
    );
  });

  // Comparing type and URL alone called a row unchanged when an owner had edited
  // only its label, handle or presentation, so the update returned success and
  // wrote nothing.
  it("applies a link change that touches only its metadata", () => {
    const withLink = {
      ...claimedPerson,
      outboundLinks: [
        {
          type: "website",
          label: "Website",
          url: "https://example.invalid/dj",
          source: "owner_authored",
        },
      ],
    } as unknown as Doc<"profiles">;

    const result = sanitizeApiProfileUpdateInput(
      withLink,
      {
        outboundLinks: [
          { type: "website", label: "Bookings", url: "https://example.invalid/dj" },
        ],
      },
      "claimed_owner",
    );

    assert.deepEqual(result.changedFields, ["outboundLinks"]);
    assert.equal(
      (result.patch.outboundLinks as Array<{ label: string }>)[0]?.label,
      "Bookings",
    );
  });

  // The editor submits the name on every save, so revalidating it refused a
  // correction the writer did make over a name they did not touch -- on a profile
  // published before `display_name_outside_public_limits` existed and holding one
  // outside the current bounds.
  it("lets an unrelated edit through a legacy display name", () => {
    const withLegacyName = {
      ...claimedPerson,
      claimState: "unclaimed",
      displayName: "X",
    } as unknown as Doc<"profiles">;

    const result = sanitizeApiProfileUpdateInput(
      withLegacyName,
      { displayName: "X", bio: "Corrected biography" },
      "community_submitter",
    );

    assert.deepEqual(result.changedFields, ["bio"]);
    assert.equal("displayName" in result.patch, false);

    // A rename is still validated, so nothing new gets in this way.
    assert.throws(
      () =>
        sanitizeApiProfileUpdateInput(
          withLegacyName,
          { displayName: "Y" },
          "community_submitter",
        ),
      /Display name must be at least/,
    );
  });

  // The editor posts every group it rendered, so an untouched group is validated
  // again on every save. That is fine until the stored value is outside a limit
  // the writer cannot fix -- published before the cap existed, or seeded past it
  // -- at which point resubmitting it refuses an unrelated correction and names a
  // field they never opened.
  it("lets an unrelated edit through a legacy over-limit headline", () => {
    // Same grandfathering the display name and the lists already had, for the
    // scalars that did not. A seeded profile can hold a headline longer than the
    // cap, and this editor posts every rendered field on every save -- so
    // validating before comparing refused the link correction the writer did
    // make, naming a headline they never opened and could not shorten without
    // losing what was there.
    const legacy = {
      ...claimedPerson,
      headline: "x".repeat(400),
      person: { ...claimedPerson.person, pronouns: "y".repeat(200) },
    } as unknown as Doc<"profiles">;

    const result = sanitizeApiProfileUpdateInput(legacy, {
      headline: "x".repeat(400),
      person: { pronouns: "y".repeat(200) },
      bio: "A bio the writer actually changed.",
    });

    assert.deepEqual(result.changedFields, ["bio"]);

    // Editing the over-limit value itself is still refused.
    assert.throws(
      () =>
        sanitizeApiProfileUpdateInput(legacy, {
          headline: "z".repeat(400),
        }),
      /Headline must be \d+ characters or fewer/,
    );
  });

  it("lets an unrelated edit through a legacy over-limit list", () => {
    const overLimit = Array.from({ length: PROFILE_ALIAS_MAX_COUNT + 4 }, (_u, i) => `alias-${i}`);
    const withLegacyAliases = {
      ...claimedPerson,
      claimState: "unclaimed",
      aliases: overLimit,
    } as unknown as Doc<"profiles">;

    const result = sanitizeApiProfileUpdateInput(
      withLegacyAliases,
      { aliases: overLimit, bio: "Corrected biography" },
      "community_submitter",
    );

    assert.deepEqual(result.changedFields, ["bio"]);
    // Left out of the patch entirely rather than rewritten or truncated.
    assert.equal("aliases" in result.patch, false);

    // Changing the group still has to satisfy the limit: this grandfathers what
    // is stored without letting anything new past.
    assert.throws(
      () =>
        sanitizeApiProfileUpdateInput(
          withLegacyAliases,
          { aliases: [...overLimit, "one-more"] },
          "community_submitter",
        ),
      /Aliases can include at most/,
    );
  });

  // The submitted side is canonicalized before provenance is matched, so keying
  // the stored side on its raw URL missed every legacy row: a profile still
  // holding a `stream.vrcdn.live/live/<id>.m3u8` was compared against the
  // `vrcdn:<id>` it becomes, the claim never matched, and editing an
  // unrelated field restamped a reviewed link as community-submitted.
  it("matches provenance across VRCDN canonicalization", () => {
    const withLegacyLink = {
      ...claimedPerson,
      claimState: "unclaimed",
      outboundLinks: [
        {
          type: "vrcdn",
          label: "VRCDN",
          url: "https://stream.vrcdn.live/live/snekwtf.m3u8",
          source: "reviewed",
        },
      ],
    } as unknown as Doc<"profiles">;

    const links = sanitizeApiProfileUpdateInput(
      withLegacyLink,
      {
        // What the editor posts back for an untouched row: the canonical URL it
        // was shown, and the provenance it arrived with.
        outboundLinks: [
          { type: "vrcdn", url: "vrcdn:snekwtf", source: "reviewed" },
        ],
      },
      "community_submitter",
    ).patch.outboundLinks as Array<{ source: string }>;

    assert.equal(links[0]?.source, "reviewed");
  });

  it("does not let a prepended row take a reviewed link's standing", () => {
    // The reported shape. A community contributor prepends a row on the same
    // destination as a reviewed link, with whatever label and handle they like.
    // Consuming in submitted order gave that row `reviewed` and left the real
    // one to be restamped, so the trust signal followed the attacker's row.
    const withReviewed = {
      ...claimedPerson,
      claimState: "unclaimed",
      outboundLinks: [
        {
          type: "twitch",
          label: "Twitch",
          url: "https://twitch.tv/snekwtf",
          source: "reviewed",
        },
      ],
    } as unknown as Doc<"profiles">;

    const links = sanitizeApiProfileUpdateInput(
      withReviewed,
      {
        outboundLinks: [
          { type: "twitch", url: "https://twitch.tv/snekwtf", label: "Mine" },
          { type: "twitch", url: "https://twitch.tv/snekwtf", label: "Twitch" },
        ],
      },
      "community_submitter",
    ).patch.outboundLinks as Array<{ source: string }>;

    // Neither row carries `reviewed` away.
    assertSubmittedPair(links);
  });

  it("gives a destination no provenance when more rows arrive than it stores", () => {
    // One stored link, two submitted rows on its destination. Nothing in the
    // request says which of them is the stored one, and answering by submitted
    // order answered it wrong: the first row took the owner-authored stamp and
    // the real one was restamped as the count ran out, so provenance moved
    // between rows. A writer could take a reviewed link's standing by prepending
    // a row to it.
    //
    // Neither row inherits now. That also covers what this case was first written
    // for -- a duplicate must not be recorded as owner-authored, which would be
    // inventing provenance rather than preserving it.
    const withLinks = withOwnerTwitchLink();

    const links = sanitizeApiProfileUpdateInput(
      withLinks,
      {
        outboundLinks: [
          { type: "twitch", url: "https://twitch.tv/snekwtf", source: "owner_authored" },
          { type: "twitch", url: "https://twitch.tv/snekwtf" },
        ],
      },
      "community_submitter",
    ).patch.outboundLinks as Array<{ source: string }>;

    assertSubmittedPair(links);
  });

  it("does not let a claim invent provenance the stored link never had", () => {
    // The claim is honoured against a stored link that actually carries it, and
    // each stored link is claimed once. So deleting the owner-authored row and
    // keeping the community duplicate leaves the survivor community-submitted --
    // matching by position in stored order promoted it instead -- and a writer
    // asking for a source nothing has simply gets their own.
    const withDuplicates = {
      ...claimedPerson,
      claimState: "unclaimed",
      outboundLinks: [
        { type: "twitch", label: "Twitch", url: "https://twitch.tv/snekwtf", source: "owner_authored" },
        { type: "twitch", label: "Twitch", url: "https://twitch.tv/snekwtf", source: "community_submitted" },
      ],
    } as unknown as Doc<"profiles">;

    const survivors = sanitizeApiProfileUpdateInput(
      withDuplicates,
      {
        outboundLinks: [
          { type: "twitch", url: "https://twitch.tv/snekwtf", source: "community_submitted" },
        ],
      },
      "community_submitter",
    ).patch.outboundLinks as Array<{ source: string }>;

    assert.deepEqual(survivors.map((link) => link.source), ["community_submitted"]);

    const invented = sanitizeApiProfileUpdateInput(
      { ...claimedPerson, claimState: "unclaimed", outboundLinks: [] } as unknown as Doc<"profiles">,
      {
        outboundLinks: [
          { type: "twitch", url: "https://twitch.tv/snekwtf", source: "owner_authored" },
        ],
      },
      "community_submitter",
    ).patch.outboundLinks as Array<{ source: string }>;

    assert.deepEqual(invented.map((link) => link.source), ["community_submitted"]);
  });
});
