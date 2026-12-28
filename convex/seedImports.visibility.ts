import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { queueProfileLinkDestinations } from "./_profileLinkDestinationCache";
import { canReadProfile } from "./_profilePermissions";
import { vocabularyForProfile } from "./_searchDocuments";
import { buildConciergeProfileFieldPatch } from "./_seedHandoffs";
import { hasPublicationAuthorization } from "./_seedImports";
import { seedImportAuthSubjectValidator, seedImportFieldVisibilityValidator } from "./_seedImportValidators";
import { hasAcceptedSuppression, surfacedProfileNames } from "./_suppressions";
import {
  BULK_PUBLISH_MAX_PAGE_SIZE,
  SIMULATION_CARRY_LIMIT,
  actorFromArgs,
  appendBatchNote,
  getCandidateFields,
  optionalReviewNote,
  optionalValue,
  reindexProfileVocabularyDelta,
  sameFieldVisibility,
  type SimulatedProfileState,
} from "./seedImports.policy";
import { resolveBatch } from "./seedImports.queue";
import { v, type ObjectType } from "convex/values";

const visibilityArgs = {
  batchId: v.optional(v.id("seedImportBatches")),
  externalBatchId: v.optional(v.string()),
  visibility: seedImportFieldVisibilityValidator,
  // Absent means every accepted field. Named keys are the common case: role
  // tags and links go public while a bio stays back.
  fieldKeys: v.optional(v.array(v.string())),
  // Also replay the accepted field *values* onto already-published profiles,
  // not just their visibility. Off by default: these profiles are
  // community-editable, so replaying the import snapshot undoes every
  // correction made since publication.
  rederiveValues: v.optional(v.boolean()),
  reason: v.string(),
  dryRun: v.optional(v.boolean()),
  limit: v.optional(v.number()),
  cursor: v.optional(v.string()),
  /**
   * What earlier pages of this run already decided about each profile.
   *
   * One structure rather than the two this grew as. `countedProfileIds` and the
   * visibility map ended up with identical key sets -- a profile is recorded
   * once, after it survives every check -- so carrying both doubled the payload
   * to say one thing twice.
   *
   * Why any of it travels: several candidates can publish to one merged
   * profile. An applied run's later page reads the row the earlier one patched;
   * a dry run writes nothing and would re-read the original, counting the same
   * profile once per page and recomputing the suppression check against an
   * alias the real run would already have hidden.
   *
   * Membership travels in every mode, because the count is per profile and a
   * profile can straddle a page in all of them. A visibility-only applied run
   * does read its own earlier patch back, but that only skips the profile when
   * there is nothing left to change -- a second candidate contributing a
   * different key is a real change, so it is processed, and without membership
   * it was counted a second time. The dry run reported one profile and the
   * apply two, for the same batch.
   *
   * The visibility snapshot is the part that does not: an applied run reads it
   * off the row. It rides along only where nothing was written to read.
   *
   * The names ride along only for `--rederive-values`, which replaces values
   * and not just visibility. `surfacedProfileNames` is the only consumer of the
   * simulated state besides the visibility comparison, and it reads exactly
   * these three fields -- so carrying them is what a "simulate the accumulated
   * value patch" fix actually needs, without putting a whole profile patch on
   * every page.
   */
  simulatedProfiles: v.optional(
    v.array(
      v.object({
        profileId: v.id("profiles"),
        fieldVisibility: v.optional(v.record(v.string(), seedImportFieldVisibilityValidator)),
        displayName: v.optional(v.string()),
        aliases: v.optional(v.array(v.string())),
        searchAliases: v.optional(v.array(v.string())),
      }),
    ),
  ),
  reviewer: v.optional(seedImportAuthSubjectValidator),
  now: v.optional(v.number()),
};
type VisibilityRequest = ObjectType<typeof visibilityArgs>;
type VisibilityPage = Awaited<ReturnType<typeof loadVisibilityPage>>;
type Candidate = Doc<"seedImportCandidateProfiles">;
type Person = Extract<Doc<"profiles">, { profileType: "person" }>;
type ReviewedFields = Awaited<ReturnType<typeof getCandidateFields>>;

async function visibilityRequest(ctx: MutationCtx, args: VisibilityRequest) {
  const batch = await resolveBatch(ctx, args);

  if (batch === null) {
    throw new Error("Seed import batch not found.");
  }

  const reason = optionalReviewNote(args.reason);

  if (reason === undefined) {
    throw new Error("Changing field visibility requires a reason recording the decision.");
  }

  const reviewer = await actorFromArgs(ctx, args.reviewer);

  // Same rule as bulk publishing: this changes what the public can see, so it
  // must never be recorded as an unknown operator.
  if (reviewer === undefined) {
    throw new Error(
      "Changing field visibility requires an operator identity. Pass reviewer when calling outside a browser session.",
    );
  }

  const now = args.now ?? Date.now();
  const dryRun = args.dryRun === true;
  const limit = Math.max(1, Math.min(args.limit ?? 10, BULK_PUBLISH_MAX_PAGE_SIZE));
  const fieldKeys = args.fieldKeys === undefined ? undefined : new Set(args.fieldKeys);

  if (fieldKeys?.size === 0) {
    throw new Error("Pass at least one field key, or omit fieldKeys to change every accepted field.");
  }
  return { batch, reviewer, reason, now, dryRun, limit, fieldKeys };
}
async function loadVisibilityPage(ctx: MutationCtx, args: VisibilityRequest) {
  const { batch, reviewer, reason, now, dryRun, limit, fieldKeys } = await visibilityRequest(ctx, args);
  // Re-deriving a live profile republishes seed data onto it, so it answers to
  // every lever publishing answers to, not a subset. `bulkPublishBatch` refuses
  // a batch revoked to `private_only`, a batch moved out of `approved`, and a
  // batch nobody recorded permission for -- so honouring only the first two
  // would leave a legacy or fixture batch carrying the relaxed policy by
  // accident able to replay seed values onto live profiles that the publish
  // gate would have refused with `publication_not_authorized`.
  //
  // Candidate rows are still updated either way: setting visibility before a
  // batch is authorized is preparation, and publication is gated separately.
  const canRederive =
    (batch.publicationPolicy ?? "private_only") === "reviewed_publication_allowed" &&
    batch.reviewState === "approved" &&
    hasPublicationAuthorization(batch);
  const note = `Field visibility set to ${args.visibility} by ${reviewer.displayName ?? reviewer.subject}: ${reason}`;

  // Skipped when the note is already the last line. A cursor-less retry after a
  // lost response would otherwise append it again, and appendBatchNote trims
  // oldest-first, so repeats eat the source and review context it exists to keep.
  if (args.cursor === undefined && !dryRun && !(batch.notes ?? "").endsWith(note)) {
    await ctx.db.patch(batch._id, {
      ...optionalValue("notes", appendBatchNote(batch.notes, note)),
      updatedAt: now,
    });
  }

  const pageResult = await ctx.db
    .query("seedImportCandidateProfiles")
    .withIndex("by_batchId", (query) => query.eq("batchId", batch._id))
    .paginate({ numItems: limit, cursor: args.cursor ?? null });

  // Read once per page rather than once per candidate, the same as
  // `bulkPublishBatch`. The recheck below is name-based, so it has no index to
  // narrow on and collects the whole accepted history on every call -- a 50
  // candidate page against a few hundred accepted requests multiplies into
  // enough document reads to pass the transaction limit and roll the page back.
  const acceptedRequests = await ctx.db
    .query("profileSuppressionRequests")
    .withIndex("by_state_createdAt", (query) => query.eq("state", "accepted"))
    .collect();

  // The visibility snapshot, not the membership. An applied run reads its own
  // earlier patch off the row, so carrying the map back would be payload for
  // nothing -- but membership travels in every mode, because the count is per
  // profile and reading the patch back only skips the profile when there is
  // nothing left to change. A second candidate contributing a different key is
  // a real change, so it is processed, and without membership it was counted
  // again: the dry run reported one profile where the apply reported two.
  const carriesVisibility = dryRun || args.rederiveValues === true;
  const linkStats = { droppedCount: 0, deduplicatedCount: 0 };
  /**
   * What this run has already decided about each profile it accepted.
   *
   * Several candidates can point at one merged profile. An applied run lets the
   * second see the first's patch and skip as already-synchronized; a dry run
   * reads the untouched row every time and counted both. Tracked here so the
   * two agree, which is the only thing that makes a dry run worth running.
   *
   * Membership also decides the count, which is why the separate id set went
   * away: a profile is recorded once, after it survives every check, so "have
   * we written this" and "have we counted this" were always the same question.
   */
  const simulated = new Map<Id<"profiles">, SimulatedProfileState>(
    // Seeded from earlier pages, so a later page starts where the previous one
    // left off instead of re-reading a row nothing wrote to.
    (args.simulatedProfiles ?? []).map((entry) => [
      entry.profileId,
      {
        // Absent, not undefined. These spread over the row further down, so a
        // key present and empty would blank the value the row actually holds --
        // which is the value an applied run is carrying nothing precisely
        // because it can read it back.
        ...optionalValue("fieldVisibility", entry.fieldVisibility as Doc<"profiles">["fieldVisibility"]),
        ...optionalValue("displayName", entry.displayName),
        ...optionalValue("aliases", entry.aliases),
        ...optionalValue("searchAliases", entry.searchAliases),
      },
    ]),
  );
  const skipped: Array<{ externalCandidateId: string; reason: string }> = [];
  return {
    batch,
    reviewer,
    note,
    args,
    now,
    dryRun,
    fieldKeys,
    canRederive,
    pageResult,
    acceptedRequests,
    carriesVisibility,
    linkStats,
    simulated,
    skipped,
    fieldsChanged: 0,
    profilesRederived: 0,
  };
}

async function updateCandidateVisibility(ctx: MutationCtx, candidate: Candidate, page: VisibilityPage) {
  const { args, fieldKeys, dryRun, now } = page;
  const fields = await getCandidateFields(ctx, candidate._id);
  const targets = fields.filter(
    (field) =>
      field.reviewState === "accepted" &&
      field.visibility !== args.visibility &&
      (fieldKeys === undefined || fieldKeys.has(field.fieldKey)),
  );

  page.fieldsChanged += targets.length;

  if (!dryRun) {
    for (const field of targets) {
      await ctx.db.patch(field._id, { visibility: args.visibility, updatedAt: now });
    }
  }
  return { fields, targets };
}

async function eligiblePublishedProfile(
  ctx: MutationCtx,
  candidate: Candidate,
  { args, canRederive, skipped }: VisibilityPage,
) {
  if (candidate.publishedProfileId === undefined) {
    return null;
  }

  if (!canRederive) {
    skipped.push({
      externalCandidateId: candidate.externalCandidateId,
      reason: "batch_not_authorized",
    });
    return null;
  }

  const profile = await ctx.db.get(candidate.publishedProfileId);

  if (profile === null) {
    return null;
  }

  // A claimed profile is its owner's. Re-deriving it would overwrite whatever
  // they have edited since with the seed snapshot, which is a far worse
  // outcome than a stale visibility flag on the candidate row.
  if (profile.claimState !== "unclaimed") {
    skipped.push({
      externalCandidateId: candidate.externalCandidateId,
      reason: "profile_claimed",
    });
    return null;
  }

  // Only the replay. An archived profile was taken off the site
  // deliberately and rewriting its values would undo the reason, but the
  // visibility half still has to run: the candidate rows are patched either
  // way, and skipping the profile would leave it holding a `fieldVisibility`
  // that disagrees with the reviewed record the moment it is unarchived.
  //
  // The suppression recheck further down does not cover this at all: it keys
  // off an accepted suppression *request*, and archival files none.
  if (args.rederiveValues === true && profile.publicSurfacingState === "archived") {
    skipped.push({
      externalCandidateId: candidate.externalCandidateId,
      reason: "profile_archived",
    });
    return null;
  }

  // The field patch builder is person-only, same as publication.
  if (profile.profileType !== "person") {
    skipped.push({
      externalCandidateId: candidate.externalCandidateId,
      reason: "profile_type_unsupported",
    });
    return null;
  }
  return profile;
}

function scopedAcceptedFields(fields: ReviewedFields, targets: ReviewedFields, { args, fieldKeys }: VisibilityPage) {
  // Scoped to `fieldKeys` when one was given. `--field-keys outboundLinks`
  // says which fields this run is about, and feeding the builder every
  // accepted field would replay the whole import snapshot -- overwriting
  // live aliases, tags and roles nobody asked to touch. Narrowing the input
  // narrows both halves: `person` rebuilds from the profile's own value with
  // only the selected seed field applied, so a run targeting role tags
  // leaves pronouns alone.
  const acceptedFields = fields
    .filter((field) => field.reviewState === "accepted" && (fieldKeys === undefined || fieldKeys.has(field.fieldKey)))
    .map((field) =>
      targets.some((target) => target._id === field._id) ? { ...field, visibility: args.visibility } : field,
    );
  return acceptedFields;
}

function rebuildProfileVisibility(
  profile: Person,
  acceptedFields: ReviewedFields,
  { batch, args, simulated, linkStats }: VisibilityPage,
) {
  // Compared and accumulated against what the run has already written to
  // this profile, not only against what the row held when the page was read.
  // Two candidates can publish to one merged profile, and an applied run lets
  // the second see the first's patch -- so a dry run reading the untouched
  // row counted two re-derivations where the write does one. A dry run whose
  // whole job is to predict the write cannot be off by the thing it is
  // predicting.
  const carried = simulated.get(profile._id);
  const alreadyWritten = carried?.fieldVisibility ?? profile.fieldVisibility;

  const rebuilt = buildConciergeProfileFieldPatch(
    acceptedFields,
    // Layered onto the visibility this run has accumulated for the profile
    // rather than the row's own. Two candidates merging into one profile
    // contribute different fields, and rebuilding the second from the
    // untouched row drops the first's contribution on a dry run, which has no
    // write to read back.
    { ...profile, fieldVisibility: alreadyWritten },
    {
      fieldVisibilitySource: "reviewed",
      clearUnselectedFields: false,
      sourceType: batch.sourceType,
      linkStats,
    },
  );
  // Visibility only, unless the operator asks for the values too.
  //
  // These profiles are community-editable now, so replaying the whole seed
  // patch would silently undo every correction made since publication --
  // links fixed, tags added, a name spelled right -- and the operator would
  // see only a count of profiles "re-derived". Changing what is visible does
  // not require changing what is there.
  //
  // `rederiveValues` is the one-time pass for a batch published before link
  // canonicalization existed. It overwrites live values with the import
  // snapshot, which is the point and also the risk.
  const patch = args.rederiveValues === true ? rebuilt : { fieldVisibility: rebuilt.fieldVisibility };

  // A visibility-only run that would write the visibility the profile already
  // has is not a re-derivation, and patching it anyway is not free: it bumps
  // `updatedAt`, which is the version every open edit form is holding, so
  // re-running a finished migration would refuse everybody's in-progress save
  // -- while reporting a count of profiles it had updated and had not.
  //
  // Only for the visibility-only path. `--rederive-values` replays values
  // that this cannot compare cheaply, and running it twice is a deliberate
  // act rather than an accident.
  if (args.rederiveValues !== true && sameFieldVisibility(rebuilt.fieldVisibility, alreadyWritten)) {
    return null;
  }
  return { carried, rebuilt, patch };
}
type VisibilityChange = NonNullable<ReturnType<typeof rebuildProfileVisibility>>;

async function blocksVisibilityChange(
  ctx: MutationCtx,
  profile: Person,
  { carried, patch }: VisibilityChange,
  acceptedRequests: VisibilityPage["acceptedRequests"],
) {
  // Suppression is rechecked here, not only at publication. Making an alias
  // public is a way to surface an identity, and it is the one this path has:
  // a profile can be publicly readable *because* the retracted name was
  // private, and `--set-visibility public --field-keys aliases` then puts it
  // on the page and into the search index. Publication asks this question and
  // so does the owner visibility mutation; a migration that changes the same
  // thing has to ask it too.
  //
  // The profile is skipped and reported rather than the run failing: one
  // retracted identity in a batch of 405 must not strand the other 404, and
  // the operator needs to see which it was.
  //
  // Layered over the names this run has already accumulated, not only the
  // row's own. With `--rederive-values` an earlier candidate can replace a
  // retracted alias with a safe one; an applied run's later page reads that
  // back, while a dry run re-read the retracted alias and refused a profile
  // the apply accepts. The three fields carried between pages are exactly
  // the ones `surfacedProfileNames` reads.
  const surfacedAfterPatch = surfacedProfileNames({
    ...profile,
    ...carried,
    ...(patch as Partial<Doc<"profiles">>),
  });
  return (
    canReadProfile("public", profile) &&
    (await hasAcceptedSuppression(ctx.db, {
      slugs: [],
      displayNames: surfacedAfterPatch,
      profileType: profile.profileType,
      acceptedRequests,
    }))
  );
}

function recordAcceptedChange(page: VisibilityPage, profile: Person, { carried, rebuilt, patch }: VisibilityChange) {
  const { simulated, args } = page;
  // Recorded only once the patch has survived every check, so what the run
  // carries forward is what it accepted. Recording before the suppression
  // check meant a refused candidate still claimed the profile: a later
  // candidate on the same profile built its rebuild on a patch that was
  // never applied, and the profile id it had already taken suppressed the
  // count for whichever patch did go through.
  //
  // Counted once per profile, applied once per candidate. Membership exists
  // so a profile two candidates contribute to is not reported twice; using it
  // to skip the work as well dropped the second candidate's patch entirely,
  // so `--set-visibility private` could report success while a field it named
  // stayed public on the live profile. Whether this profile has been recorded
  // decides the number, never whether the write happens.
  const alreadyCounted = simulated.has(profile._id);
  // Layered the same way the suppression check above layers it, and for the
  // same reason. Rebuilding this snapshot from the row alone let a candidate
  // that touched only tags reset the names to their originals, throwing away
  // the alias an earlier candidate had replaced -- so a third candidate on
  // the profile refused a change the applied run, which reads its own writes,
  // accepts. The consumer and the snapshot have to agree on what "current"
  // means.
  const patched = { ...profile, ...carried, ...(patch as Partial<Doc<"profiles">>) };

  simulated.set(profile._id, {
    fieldVisibility: rebuilt.fieldVisibility,
    // Only `--rederive-values` moves these, and only it needs them carried.
    // A visibility-only run leaves every name exactly as the row has it, so
    // sending them would grow the page payload to repeat what the next page
    // reads anyway.
    ...(args.rederiveValues === true
      ? {
          displayName: patched.displayName,
          aliases: patched.aliases,
          ...optionalValue("searchAliases", patched.searchAliases),
        }
      : {}),
  });

  if (!alreadyCounted) {
    page.profilesRederived += 1;
  }
}

async function applyVisibilityChange(
  ctx: MutationCtx,
  profile: Person,
  patch: VisibilityChange["patch"],
  { args, reviewer, now, note }: VisibilityPage,
) {
  const vocabularyBefore =
    profile.publicationState === "published" && profile.publicSurfacingState === "public"
      ? vocabularyForProfile(profile)
      : [];

  await ctx.db.patch(profile._id, { ...patch, updatedAt: now });

  // The same row the owner visibility mutation writes, for the same reason:
  // `withheldProfileRecord` builds its History from this table alone, so
  // without it a claiming owner sees that their imported fields were exposed,
  // hidden or replayed and nothing about who did it or why. This path already
  // holds a reviewer identity and a required reason -- it was simply not
  // writing them down, which is the gap the whole record panel exists to
  // close.
  await ctx.db.insert("profileAuditEvents", {
    profileId: profile._id,
    action: args.rederiveValues === true ? "seed_import_values_rederived" : "profile_field_visibility_updated",
    actor: reviewer,
    sourceType: "import",
    note,
    createdAt: now,
  });

  const updated = await ctx.db.get(profile._id);

  if (updated !== null) {
    await queueProfileLinkDestinations(ctx, updated, now, { previousProfile: profile });
    await reindexProfileVocabularyDelta(ctx, vocabularyBefore, updated, now);
  }
}

async function processVisibilityCandidate(ctx: MutationCtx, candidate: Candidate, page: VisibilityPage) {
  const { fields, targets } = await updateCandidateVisibility(ctx, candidate, page);
  const profile = await eligiblePublishedProfile(ctx, candidate, page);
  if (!profile) return;
  const acceptedFields = scopedAcceptedFields(fields, targets, page);
  // Nothing selected for this candidate, so there is nothing to carry. A
  // `--field-keys outboundLinks` run over a batch reaches plenty of profiles
  // with no link field at all, and the builder would hand back the profile's
  // own `fieldVisibility` unchanged -- a patch whose only effect is a fresh
  // `updatedAt` and a reindex, counted and reported as a re-derivation. The
  // run would say it had touched every published profile in the batch and
  // mean nothing by it.
  if (acceptedFields.length === 0) {
    return;
  }
  const change = rebuildProfileVisibility(profile, acceptedFields, page);
  if (!change) return;
  if (await blocksVisibilityChange(ctx, profile, change, page.acceptedRequests)) {
    page.skipped.push({
      externalCandidateId: candidate.externalCandidateId,
      reason: "suppressed_identity_blocks_visibility_change",
    });
    return;
  }
  recordAcceptedChange(page, profile, change);
  if (!page.dryRun) await applyVisibilityChange(ctx, profile, change.patch, page);
}

/**
 * Change the stored visibility of a batch's fields, and carry it to profiles
 * already published from them.
 *
 * A field's `visibility` is what publication copies onto the profile, so an
 * import that stored everything private publishes profiles that show nothing.
 * The publish gate refuses that now (`no_publicly_visible_field`), but a batch
 * already through it needs both halves fixed: the candidate rows, so the record
 * is right, and the profiles derived from them, so people can actually see it.
 *
 * Re-derivation runs the accepted fields back through the same builder
 * publication uses, which is also what canonicalizes links — a batch published
 * before that existed picks up the fix here rather than needing a second pass.
 *
 * Paged like `bulkPublishBatch`, and `dryRun` reports the same counts without
 * writing, because this changes what the public can see on live profiles.
 */
export const bulkSetFieldVisibility = internalMutation({
  args: visibilityArgs,
  handler: async (ctx, args) => {
    const page = await loadVisibilityPage(ctx, args);
    for (const candidate of page.pageResult.page) await processVisibilityCandidate(ctx, candidate, page);
    const {
      batch,
      dryRun,
      pageResult,
      fieldsChanged,
      profilesRederived,
      skipped,
      linkStats,
      simulated,
      carriesVisibility,
    } = page;
    return {
      externalBatchId: batch.externalBatchId,
      dryRun,
      processed: pageResult.page.length,
      fieldsChanged,
      profilesRederived,
      rederivedValues: args.rederiveValues === true,
      skipped,
      // Links the canonicalizer could not carry, and links that collapsed onto
      // one already present. Reported rather than swallowed: a re-derivation that
      // quietly drops a stream link looks identical to one that carried it.
      // Counted from the rebuilt patch either way, so a visibility-only run still
      // says what a value re-derivation would do.
      linksDropped: linkStats.droppedCount,
      linksDeduplicated: linkStats.deduplicatedCount,
      // Handed back so the next page starts where this one finished, the same as
      // the cursor -- and bounded, because it is the one part of the response
      // that grows with the batch rather than the page. Replaying the whole
      // history each call put an O(batch) array in both the argument and the
      // response, which on a large enough batch passes the script's stdout buffer
      // and aborts a migration mid-way through.
      //
      // Membership always, the snapshot only where it changes an answer. An
      // applied run re-reads its own patch off the row, so the map would repeat
      // what the next page can already see -- but reading the patch back only
      // skips a profile with nothing left to change, and a second candidate
      // contributing a different key is a change. Without the id it was counted
      // twice, so the apply reported more profiles than the dry run it is
      // supposed to match.
      simulatedProfiles: [...simulated]
        .slice(0, SIMULATION_CARRY_LIMIT)
        .map(([profileId, state]) => (carriesVisibility ? { profileId, ...state } : { profileId })),
      // Said out loud rather than silently truncated. Past the bound a dry run
      // can double-count a merged profile or refuse one the apply accepts, and an
      // operator reading a total the runbook promises will match the write has to
      // know when it stopped promising that.
      simulationComplete: simulated.size <= SIMULATION_CARRY_LIMIT,
      nextCursor: pageResult.isDone ? null : pageResult.continueCursor,
      isDone: pageResult.isDone,
    };
  },
});
