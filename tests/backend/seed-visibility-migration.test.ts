import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { internal } from "../../convex/_generated/api";
import { schema } from "./_convexTestSchema";

const modules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/seedImports.ts": () => import("../../convex/seedImports"),
};

describe("seed import visibility migration", () => {
  const reviewer = {
    tokenIdentifier: "operator:vrdex",
    issuer: "vrdex",
    subject: "seed-publish",
    displayName: "VRDex operator",
  };

  /**
   * Two candidates merged onto one published profile, each carrying a different
   * accepted field. This is the shape the 405-profile batch actually has, and
   * the one that made the per-profile identity set dangerous: used as a skip it
   * dropped the second candidate's patch, so a run could report success with a
   * field it had been told to hide still public.
   */
  async function seedMergedBatch(
    t: ReturnType<typeof convexTest>,
    now: number,
    seedAlias = "Merged",
  ) {
    return await t.run(async (ctx) => {
      const batchId = await ctx.db.insert("seedImportBatches", {
        externalBatchId: "seed_fake_merge_001",
        sourceName: "Example Partner Directory",
        sourceType: "partner",
        receivedAt: now,
        publicationPolicy: "reviewed_publication_allowed",
        publicationAuthorizations: [
          {
            policy: "reviewed_publication_allowed",
            reason: "Source confirmed public listing is permitted.",
            authorizedAt: now,
          },
        ],
        importedBy: reviewer,
        reviewState: "approved",
        createdAt: now,
        updatedAt: now,
      });

      const profileId = await ctx.db.insert("profiles", {
        profileType: "person",
        slug: "merged-seed-target",
        displayName: "Merged Seed Target",
        sortName: "merged seed target",
        aliases: ["Merged"],
        tags: ["dj"],
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "public",
        creationSource: "concierge",
        person: { roleTags: [] },
        fieldVisibility: { aliases: "public", tags: "public" },
        updatedAt: now,
      });

      for (const [index, fieldKey] of ["aliases", "tags"].entries()) {
        const candidateId = await ctx.db.insert("seedImportCandidateProfiles", {
          batchId,
          externalCandidateId: `merge-candidate-${index + 1}`,
          profileType: "person",
          proposedDisplayName: "Merged Seed Target",
          reviewState: "accepted",
          publicationState: "published_unclaimed",
          claimState: "unclaimed",
          publishedProfileId: profileId,
          publishedAt: now,
          createdAt: now,
          updatedAt: now,
        });

        await ctx.db.insert("seedImportCandidateFields", {
          candidateId,
          fieldKey,
          value: fieldKey === "aliases" ? [seedAlias] : ["dj"],
          sourceLabel: "Example Partner Directory",
          sourceType: "partner",
          confidence: "medium",
          reviewState: "accepted",
          visibility: "public",
          createdAt: now,
          updatedAt: now,
        });
      }

      return { batchId, profileId };
    });
  }

  async function withdrawnBatch() {
    const t = convexTest({ schema, modules });
    const now = 1_788_220_800_000;
    const { batchId, profileId } = await seedMergedBatch(t, now);
    const input = {
      batchId,
      visibility: "private" as const,
      reason: "Source withdrew permission to list these publicly.",
      reviewer,
      now,
    };

    async function assertVisibility(expected: "public" | "private") {
      const profile = await t.run((ctx) => ctx.db.get(profileId));
      assert.equal(profile?.fieldVisibility?.aliases, expected);
      assert.equal(profile?.fieldVisibility?.tags, expected);
    }
    return { t, input, profileId, assertVisibility };
  }

  it("applies every candidate's visibility to a profile two of them share", async () => {
    const { t, profileId, input, assertVisibility } = await withdrawnBatch();
    const result = await t.mutation(internal.seedImports.bulkSetFieldVisibility, input);

    // Counting the profile once must still let the second candidate hide its own field.
    await assertVisibility("private");
    // One profile, not one per candidate.
    assert.equal(result.profilesRederived, 1);
    assert.equal(result.fieldsChanged, 2);
    // A visibility-only applied run carries the membership and not the
    // snapshot. The row the next page reads already holds this patch, so
    // replaying the map would grow the payload with the batch for nothing --
    // but reading it back only skips a profile with nothing left to change, and
    // a later candidate contributing a different key is a change. Without the
    // id it would be counted a second time, and the apply would report more
    // profiles than the dry run it is supposed to match.
    assert.deepEqual(result.simulatedProfiles, [{ profileId }]);
  });

  it("carries re-derived names to the next page, and nothing when it need not", async () => {
    const t = convexTest({ schema, modules });
    const now = 1_788_220_800_000;
    const { batchId } = await seedMergedBatch(t, now);

    // `--rederive-values` replaces values, so a later page's suppression
    // recheck has to see the names an earlier page decided rather than the
    // row's. The three fields carried are exactly the ones
    // `surfacedProfileNames` reads.
    const rederived = await t.mutation(internal.seedImports.bulkSetFieldVisibility, {
      batchId,
      visibility: "private",
      reason: "Replaying the corrected import snapshot.",
      rederiveValues: true,
      reviewer,
      dryRun: true,
      now,
    });

    assert.equal(rederived.simulatedProfiles.length, 1);
    assert.equal(rederived.simulatedProfiles[0]?.displayName, "Merged Seed Target");
    assert.ok(Array.isArray(rederived.simulatedProfiles[0]?.aliases));
    assert.equal(rederived.simulationComplete, true);

    // A visibility-only dry run carries the visibility but not the names,
    // because nothing in it moves them.
    const visibilityOnly = await t.mutation(internal.seedImports.bulkSetFieldVisibility, {
      batchId,
      visibility: "private",
      reason: "Source withdrew permission to list these publicly.",
      reviewer,
      dryRun: true,
      now,
    });

    assert.equal(visibilityOnly.simulatedProfiles.length, 1);
    assert.equal(visibilityOnly.simulatedProfiles[0]?.displayName, undefined);
    assert.equal(visibilityOnly.simulatedProfiles[0]?.aliases, undefined);
  });

  it("advances the simulation from what the run carries, not the stored row", async () => {
    const t = convexTest({ schema, modules });
    const now = 1_788_220_800_000;
    // The seed alias differs from the profile's, so a re-derivation actually
    // moves the name and the layering is observable. The "tags" candidate that
    // follows carries no alias field at all: rebuilding its snapshot from the
    // row reset the name to the original, throwing away what the first
    // candidate had simulated, and a third candidate on the profile would then
    // run its suppression check against a name the applied run has replaced.
    const { batchId } = await seedMergedBatch(t, now, "Renamed");

    const result = await t.mutation(internal.seedImports.bulkSetFieldVisibility, {
      batchId,
      visibility: "private",
      reason: "Replaying the corrected import snapshot.",
      rederiveValues: true,
      reviewer,
      dryRun: true,
      now,
    });

    assert.deepEqual(result.simulatedProfiles[0]?.aliases, ["Renamed"]);
  });

  it("refuses to replay the import snapshot onto an archived profile", async () => {
    const t = convexTest({ schema, modules });
    const now = 1_788_220_800_000;
    const { batchId, profileId } = await seedMergedBatch(t, now, "Renamed");

    const before = await t.run(async (ctx) => {
      await ctx.db.patch(profileId, {
        publicSurfacingState: "archived",
        publicSurfacingReason: "Display name is a pasted URL, not a person.",
      });
      return (await ctx.db.get(profileId))?.aliases;
    });

    const result = await t.mutation(internal.seedImports.bulkSetFieldVisibility, {
      batchId,
      visibility: "public",
      reason: "Replaying the corrected import snapshot.",
      rederiveValues: true,
      reviewer,
      now,
    });

    // Archival is not covered by the suppression recheck: that one keys off an
    // accepted suppression request, and archival files none. Without the
    // explicit skip this rewrote the very values it was archived over.
    assert.deepEqual(
      result.skipped.map((entry: { reason: string }) => entry.reason),
      ["profile_archived", "profile_archived"],
    );

    const after = await t.run(async (ctx) => await ctx.db.get(profileId));
    assert.deepEqual(after?.aliases, before);
    assert.equal(after?.publicSurfacingState, "archived");
  });

  it("leaves a profile alone when only the map shape differs", async () => {
    const t = convexTest({ schema, modules });
    const now = 1_788_220_800_000;
    const { batchId, profileId } = await seedMergedBatch(t, now);

    // The owner visibility control drops a key it is setting back to the
    // default, and an absent key already means public -- so this row and a
    // rebuilt map that spells both keys out say exactly the same thing. Reading
    // the shapes as different made the migration patch a profile it had nothing
    // to change on, and that is not free: it bumps `updatedAt`, which is the
    // version every open editor is holding.
    const before = await t.run(async (ctx) => {
      await ctx.db.patch(profileId, { fieldVisibility: undefined });
      return (await ctx.db.get(profileId))?.updatedAt;
    });

    const result = await t.mutation(internal.seedImports.bulkSetFieldVisibility, {
      batchId,
      visibility: "public",
      reason: "Source permits listing these publicly.",
      reviewer,
      now: now + 1_000,
    });

    const after = await t.run(async (ctx) => (await ctx.db.get(profileId))?.updatedAt);

    assert.equal(result.profilesRederived, 0);
    assert.equal(after, before);
  });

  it("counts a shared profile once when its pages are applied separately", async () => {
    const { t, profileId, input, assertVisibility } = await withdrawnBatch();

    // One candidate per page, applied, so the second page reads the row the
    // first patched. It is not skipped -- its own field is still public, so
    // there is a real change to make -- which is exactly why membership has to
    // travel even where the visibility snapshot does not.
    const first = await t.mutation(internal.seedImports.bulkSetFieldVisibility, {
      ...input,
      limit: 1,
    });

    assert.equal(first.profilesRederived, 1);
    assert.deepEqual(first.simulatedProfiles, [{ profileId }]);

    const second = await t.mutation(internal.seedImports.bulkSetFieldVisibility, {
      ...input,
      limit: 1,
      cursor: first.nextCursor ?? undefined,
      simulatedProfiles: first.simulatedProfiles,
    });

    // The second candidate's field is still hidden, so the write happened.
    await assertVisibility("private");
    // One profile across both pages, which is what the dry run reports too.
    assert.equal(first.profilesRederived + second.profilesRederived, 1);
  });

  it("predicts that same result without writing it", async () => {
    const { t, profileId, input, assertVisibility } = await withdrawnBatch();
    const result = await t.mutation(internal.seedImports.bulkSetFieldVisibility, {
      ...input,
      dryRun: true,
    });

    await assertVisibility("public");
    // The count the runbook promises will match the write.
    assert.equal(result.profilesRederived, 1);
    // Carried forward so a later page starts from what this one decided,
    // rather than re-reading a row nothing wrote to.
    assert.deepEqual(
      result.simulatedProfiles.map((entry) => entry.profileId),
      [profileId],
    );
    assert.equal(result.simulationComplete, true);
  });
});
