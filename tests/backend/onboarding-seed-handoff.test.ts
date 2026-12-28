import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import type { Id } from "../../convex/_generated/dataModel";
import {
  buildConciergeProfileFieldPatch,
  canRevealAcceptedHandoffDestination,
  hashHandoffToken,
  isHandoffBatchAvailable,
  isClaimablePrivatePersonSeedCandidate,
  isLiveHandoffInvitation,
  isReusablePrivateConciergeProfile,
  projectHandoffPreviewField,
  requireSecureHandoffToken,
  selectHandoffFields,
} from "../../convex/_seedHandoffs";
import { seedField } from "./_seedAccessFixture";

describe("seed handoff helpers", () => {
  it("allows handoff only for unclaimed candidates and profiles", () => {
    assert.equal(
      isClaimablePrivatePersonSeedCandidate({
        claimState: "unclaimed",
        profileType: "person",
        publicationState: "draft_private",
      }),
      true,
    );
    assert.equal(
      isClaimablePrivatePersonSeedCandidate({
        claimState: "claimed_unverified",
        profileType: "person",
        publicationState: "draft_private",
      }),
      false,
    );
    assert.equal(
      isReusablePrivateConciergeProfile({
        claimState: "claimed_verified",
        profileType: "person",
        publicationState: "draft_private",
        publicSurfacingState: "opted_out",
      }),
      false,
    );
    assert.equal(
      isReusablePrivateConciergeProfile({
        claimState: "unclaimed",
        profileType: "person",
        publicationState: "draft_private",
        publicSurfacingState: "opted_out",
      }),
      true,
    );
    // Accepting an invitation issued before the archival stamps `opted_out`
    // over it and hands somebody ownership of a row an operator said should not
    // exist. Both the creation and the acceptance path assert through here.
    assert.equal(
      isReusablePrivateConciergeProfile({
        claimState: "unclaimed",
        profileType: "person",
        publicationState: "draft_private",
        publicSurfacingState: "archived",
      }),
      false,
    );
    assert.equal(
      canRevealAcceptedHandoffDestination(
        "user-1" as Id<"users">,
        undefined,
      ),
      false,
    );
    assert.equal(
      canRevealAcceptedHandoffDestination(
        "user-1" as Id<"users">,
        "user-2" as Id<"users">,
      ),
      false,
    );
    assert.equal(
      canRevealAcceptedHandoffDestination(
        "user-1" as Id<"users">,
        "user-1" as Id<"users">,
      ),
      true,
    );
    assert.equal(
      isLiveHandoffInvitation({ state: "active", expiresAt: 101 }, 100),
      true,
    );
    assert.equal(
      isLiveHandoffInvitation({ state: "active", expiresAt: 100 }, 100),
      false,
    );
  });

  it("hashes strong invitation tokens with SHA-256 and rejects weak tokens", async () => {
    const token = "A".repeat(43);
    assert.equal(
      await hashHandoffToken(token),
      createHash("sha256").update(token).digest("hex"),
    );
    assert.throws(() => requireSecureHandoffToken("short"), /invalid/);
  });

  it("allows recipients to remove every optional field explicitly", () => {
    assert.deepEqual(selectHandoffFields([seedField()], []), []);
  });

  it("rejects fields outside the invitation and builds private profile fields", () => {
    const aliasField = seedField();
    assert.throws(
      () =>
        selectHandoffFields(
          [aliasField],
          ["not-offered" as Id<"seedImportCandidateFields">],
        ),
      /not offered/,
    );
    assert.deepEqual(buildConciergeProfileFieldPatch([aliasField]), {
      aliases: ["DJ Example"],
      fieldVisibility: { aliases: "private" },
    });
  });

  it("keeps reviewed visibility and existing content in publication mode", () => {
    const publicAlias = seedField({ visibility: "public", reviewState: "accepted" });
    const existingProfile = {
      profileType: "person",
      aliases: ["Old Alias"],
      searchAliases: ["old-handle"],
      tags: ["house"],
      bio: "Existing bio",
      person: { roleTags: ["DJ"] },
      fieldVisibility: { tags: "unlisted" },
    } as never;

    const conciergePatch = buildConciergeProfileFieldPatch([publicAlias], existingProfile);
    const publishPatch = buildConciergeProfileFieldPatch([publicAlias], existingProfile, {
      fieldVisibilitySource: "reviewed",
      clearUnselectedFields: false,
    });

    // Concierge mode: everything private, and unselected fields are wiped.
    assert.equal(conciergePatch.fieldVisibility?.aliases, "private");
    assert.deepEqual(conciergePatch.tags, []);
    assert.deepEqual(conciergePatch.searchAliases, []);

    // Publication mode: reviewed visibility, nothing unproposed touched.
    assert.equal(publishPatch.fieldVisibility?.aliases, "public");
    assert.equal(publishPatch.tags, undefined);
    assert.equal(publishPatch.bio, undefined);
    assert.equal(publishPatch.searchAliases, undefined);
    assert.equal(publishPatch.fieldVisibility?.tags, "unlisted");
  });

  it("canonicalizes seed links and reports what it collapsed", () => {
    // The exact pair the NWinn export carried, and the reason 249 profiles went
    // live holding a link into VRCDN's operator console: the seed lane validated
    // links as plain URLs and copied them across as stored, while every other
    // writer went through the normalizer that knows what a VRCDN link is.
    const linkStats = { droppedCount: 0, deduplicatedCount: 0 };
    const patch = buildConciergeProfileFieldPatch(
      [
        seedField({
          fieldKey: "outboundLinks",
          reviewState: "accepted",
          visibility: "public",
          value: [
            { type: "vrcdn", label: "VRCDN stream", url: "https://stream.vrcdn.live/live/snekwtf.live.ts" },
            { type: "vrcdn", label: "VRCDN preview", url: "https://panel.vrcdn.live/preview/snekwtf" },
            { type: "twitch", label: "Twitch", url: "https://twitch.tv/snekwtf" },
          ],
        }),
      ],
      undefined,
      { fieldVisibilitySource: "reviewed", clearUnselectedFields: false, linkStats },
    );

    assert.deepEqual(
      patch.outboundLinks?.map((link) => link.url),
      ["vrcdn:snekwtf", "https://twitch.tv/snekwtf"],
    );
    // Both VRCDN entries name one stream, so the profile carries one link and
    // the operator is told one collapsed rather than being left to notice.
    assert.equal(linkStats.deduplicatedCount, 1);
    assert.equal(linkStats.droppedCount, 0);
    assert.equal(patch.fieldVisibility?.outboundLinks, "public");
  });

  it("rejects handoff fields withdrawn during review", () => {
    for (const reviewState of ["rejected", "needs_correction"] as const) {
      const field = seedField({ reviewState });
      assert.equal(projectHandoffPreviewField(field), null);
      assert.throws(() => selectHandoffFields([field], [field._id]), /no longer available/);
    }
  });

  it("closes handoffs when their import batch is rejected or superseded", () => {
    assert.equal(isHandoffBatchAvailable({ reviewState: "approved" }), true);
    assert.equal(isHandoffBatchAvailable({ reviewState: "rejected" }), false);
    assert.equal(isHandoffBatchAvailable({ reviewState: "superseded" }), false);
    assert.equal(isHandoffBatchAvailable(null), false);
  });

  // Normalization discarding everything is not an instruction to delete. A merge
  // or a re-derivation writes onto a profile that already exists, so a seed field
  // whose every entry failed the provider-host checks patched `outboundLinks: []`
  // over that profile's real links -- destroying live data to carry across
  // nothing, while the run reported only that some seed rows had dropped.
  it("keeps a merge target's links when every seed link is unusable", () => {
    const existing = {
      outboundLinks: [
        { type: "twitch", label: "Twitch", url: "https://twitch.tv/snekwtf", source: "owner_authored" },
      ],
    };
    const unusable = [
      seedField({
        fieldKey: "outboundLinks",
        value: [{ type: "twitch", label: "Twitch", url: "https://not-twitch.invalid/snekwtf" }],
      }),
    ];
    const linkStats = { droppedCount: 0, deduplicatedCount: 0 };
    const patch = buildConciergeProfileFieldPatch(unusable, existing as never, { linkStats });

    // Left alone rather than emptied, and the drop is still counted so the run
    // says what happened.
    assert.equal("outboundLinks" in patch, false);
    assert.equal(linkStats.droppedCount, 1);

    // The visibility goes back with the value. Carrying it across on its own
    // would keep the live links and hide them -- arguably worse than deleting
    // them, since they are still there and nobody can see them.
    assert.equal(patch.fieldVisibility?.outboundLinks, undefined);
    assert.equal(
      buildConciergeProfileFieldPatch(
        [
          seedField({
            fieldKey: "outboundLinks",
            value: [{ type: "twitch", label: "Twitch", url: "https://not-twitch.invalid/x" }],
            visibility: "private",
          }),
        ],
        { ...existing, fieldVisibility: { outboundLinks: "public" } } as never,
      ).fieldVisibility?.outboundLinks,
      "public",
    );

    // A create has nothing to lose, so the empty array is what it would get
    // anyway and is written.
    assert.deepEqual(buildConciergeProfileFieldPatch(unusable).outboundLinks, []);

    // One usable link still replaces the existing list, which is the ordinary
    // case and must not be caught by this.
    assert.deepEqual(
      buildConciergeProfileFieldPatch(
        [
          seedField({
            fieldKey: "outboundLinks",
            value: [{ type: "twitch", label: "Twitch", url: "https://twitch.tv/moved" }],
          }),
        ],
        existing as never,
      ).outboundLinks?.map((link) => link.url),
      ["https://twitch.tv/moved"],
    );
  });

  it("clears stale search aliases when replacing aliases on a reused profile", () => {
    const patch = buildConciergeProfileFieldPatch(
      [seedField({ value: ["DJ Current"] })],
      {
        aliases: ["DJ Previous"],
        searchAliases: ["dj previous", "stale lineup name"],
      } as never,
    );

    assert.deepEqual(patch.aliases, ["DJ Current"]);
    assert.deepEqual(patch.searchAliases, []);
  });

  it("removes deselected prepared fields from a reused concierge profile", () => {
    const patch = buildConciergeProfileFieldPatch(
      [],
      {
        aliases: ["DJ Example"],
        bio: "Prepared biography",
        avatarImageUrl: "https://cdn.example.invalid/avatar.png",
        fieldVisibility: {
          aliases: "private",
          bio: "private",
          avatarImageUrl: "private",
          tags: "public",
        },
        person: { pronouns: "they/them", roleTags: ["DJ"] },
      } as never,
    );

    assert.deepEqual(patch, {
      aliases: [],
      searchAliases: [],
      tags: [],
      genres: [],
      headline: undefined,
      bio: undefined,
      about: undefined,
      outboundLinks: [],
      region: undefined,
      timezone: undefined,
      person: { roleTags: [] },
      fieldVisibility: { avatarImageUrl: "private" },
    });
  });

  it("projects every grouped outbound link for recipient review", () => {
    const field = seedField({
      fieldKey: "outboundLinks",
      value: [
        { type: "twitch", label: "Twitch", url: "https://twitch.tv/example" },
        { type: "vrchat_profile", label: "VRChat", url: "https://vrchat.com/home/user/usr_example" },
      ],
    });
    const preview = projectHandoffPreviewField(field);

    assert.equal(preview?.kind, "link_list");
    assert.deepEqual(preview && "links" in preview ? preview.links : undefined, [
      { label: "Twitch", url: "https://twitch.tv/example" },
      { label: "VRChat", url: "https://vrchat.com/home/user/usr_example" },
    ]);
  });

  // What the owner confirms has to be what the accept writes. The preview showed
  // the raw seed value while the write normalized it, so a link whose host no
  // longer matched its provider vanished between the two, and an operator panel
  // preview URL was shown to the person being handed the profile.
  it("previews handoff links as the accept will store them", () => {
    const preview = projectHandoffPreviewField(
      seedField({
        fieldKey: "outboundLinks",
        value: [
          { type: "vrcdn", label: "Stream", url: "https://panel.vrcdn.live/preview/example" },
          { type: "twitch", label: "Twitch", url: "https://not-twitch.invalid/example" },
        ],
      }),
    );

    assert.equal(preview?.kind, "link");
    assert.equal(preview && "url" in preview ? preview.url : undefined, "vrcdn:example");
  });

  it("withholds a handoff link field when nothing survives normalization", () => {
    // Offering "0 prepared links" would invite the owner to confirm a write that
    // stores nothing, and mark the field owner-confirmed on the way through.
    assert.equal(
      projectHandoffPreviewField(
        seedField({
          fieldKey: "outboundLinks",
          value: [{ type: "twitch", label: "Twitch", url: "https://not-twitch.invalid/example" }],
        }),
      ),
      null,
    );
  });
});
