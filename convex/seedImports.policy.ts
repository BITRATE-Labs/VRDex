import { activeBrowserSessionSubjectOrNull } from "./_browserSessionAuthority";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { PROFILE_FIELD_VISIBILITY_KEYS, getProfileFieldVisibility } from "./_profileFieldVisibility";
import { canReadProfile } from "./_profilePermissions";
import { createProfileSearchDocument, upsertSearchDocument, vocabularyForProfile } from "./_searchDocuments";
import { isLiveHandoffInvitation } from "./_seedHandoffs";
import { surfacedProfileNames } from "./_suppressions";
import { createVocabularyKey, recordVocabularyTerms, releaseVocabularyTerms } from "./_vocabulary";
import { v } from "convex/values";

export const reviewNoteValidator = v.optional(v.string());

export const PREVIEW_FIELD_SAMPLE_CANDIDATES = 50;

// ponytail: conservative because --accept-fields patches every field of every
// candidate in a page, then both gates rescan them, and publication does a
// vocabulary lookup and write per list value. Split field acceptance and
// vocabulary recording into separately paged mutations if larger pages are needed.
export const BULK_PUBLISH_MAX_PAGE_SIZE = 10;

/**
 * How many profiles the visibility migration will carry between cursor pages.
 *
 * This is the only part of that mutation's argument and response that grows with
 * the batch rather than the page, so left unbounded it eventually passes the
 * driver's stdout buffer and aborts a migration part-way through. The bound is
 * far above the 405-profile batch it exists for, and passing it is reported
 * rather than absorbed -- past this point a dry run may count a merged profile
 * twice or refuse one the apply accepts.
 */
export const SIMULATION_CARRY_LIMIT = 1_000;

/**
 * What a migration page tells the next one about a profile it already accepted.
 *
 * Every field is optional because the presence of the profile is itself the
 * message: it says the run has counted this one, which is all a later page needs
 * where it can read the earlier patch off the row. The visibility is carried only
 * where nothing was written to read, and the names only for `--rederive-values`,
 * which is the one mode that moves them.
 */
export type SimulatedProfileState = {
  fieldVisibility?: Doc<"profiles">["fieldVisibility"];
  displayName?: string;
  aliases?: string[];
  searchAliases?: string[];
};

export const PREVIEW_CANDIDATE_READ_CAP = 2_000;

export function optionalValue<T>(key: string, value: T | undefined): Record<string, T> {
  return value === undefined ? {} : { [key]: value };
}

type VocabularyCandidates = ReturnType<typeof vocabularyForProfile>;

function vocabularyKeys(candidates: VocabularyCandidates): Set<string> {
  return new Set(candidates.map((candidate) => `${candidate.scope}:${createVocabularyKey(candidate.label ?? "")}`));
}

/**
 * Reindex a profile whose public fields just changed, both directions.
 *
 * `recordVocabularyTerms` only increments, so replaying an unchanged set
 * inflates counts, and replacing a visible tag would leave the old term's count
 * inflated forever while the search document correctly drops it.
 *
 * `before` is what the profile contributed to vocabulary *while publicly
 * readable* — pass an empty list for a profile that was not, or its terms get
 * filtered out of the introduced set and the now-public profile ends up
 * searchable while its facets never reach `vocabularyTerms`.
 */
/**
 * Whether two `fieldVisibility` maps say the same thing.
 *
 * Compared by entry rather than by serialization, because key order is an
 * artefact of how each map was built and would report a difference where there
 * is none -- which is the whole failure this guards against, one level down.
 */
export function sameFieldVisibility(
  left: Doc<"profiles">["fieldVisibility"],
  right: Doc<"profiles">["fieldVisibility"],
): boolean {
  // Compared as visibility rather than as maps. An absent key already means
  // `public`, so `{}` and `{ aliases: "public" }` say the same thing about
  // aliases -- and the two sides reach that state by different routes: the owner
  // visibility control drops a key it is setting back to the default, while the
  // rebuild writes it out. Reading the shapes as different made the migration
  // patch a profile it had nothing to change on, which is not free: it bumps
  // `updatedAt`, and that is the version every open editor is holding, so a
  // no-op write refuses everybody's in-progress save.
  return PROFILE_FIELD_VISIBILITY_KEYS.every(
    (key) =>
      getProfileFieldVisibility({ fieldVisibility: left }, key) ===
      getProfileFieldVisibility({ fieldVisibility: right }, key),
  );
}

export async function reindexProfileVocabularyDelta(
  ctx: Pick<MutationCtx, "db">,
  before: VocabularyCandidates,
  profile: Doc<"profiles">,
  now: number,
): Promise<void> {
  // Empty for a profile the public cannot read. `vocabularyForProfile` honours
  // per-field visibility but knows nothing about surfacing state, so re-deriving
  // an opted-out or suppressed profile would otherwise push its tags into the
  // discovery term list while its own search document stayed hidden.
  const after = canReadProfile("public", profile) ? vocabularyForProfile(profile) : [];
  const beforeKeys = vocabularyKeys(before);
  const afterKeys = vocabularyKeys(after);
  const key = (candidate: VocabularyCandidates[number]) =>
    `${candidate.scope}:${createVocabularyKey(candidate.label ?? "")}`;

  // Colliding labels are deduplicated inside the vocabulary helpers, so every
  // side of the delta can stay a plain filter.
  await Promise.all([
    upsertSearchDocument(ctx.db, createProfileSearchDocument(profile)),
    recordVocabularyTerms(
      ctx.db,
      after.filter((candidate) => !beforeKeys.has(key(candidate))),
      now,
    ),
    // Retained keys reconciled rather than skipped, the same as the reindex path
    // this mirrors. Two spellings share one key, so a merge or a re-derivation
    // that rewrites `Drum & Bass` as `Drum and Bass` has nothing to add to the
    // count and a new label to record -- and dropping the candidate left
    // discovery reading the old wording off a profile that no longer says it.
    recordVocabularyTerms(
      ctx.db,
      after.filter((candidate) => beforeKeys.has(key(candidate))),
      now,
      { incrementUsage: false },
    ),
    releaseVocabularyTerms(
      ctx.db,
      before.filter((candidate) => !afterKeys.has(key(candidate))),
      now,
    ),
  ]);
}

export function optionalReviewNote(value: string | undefined): string | undefined {
  const normalized = value?.trim().replace(/\s+/g, " ");

  return normalized ? normalized.slice(0, 1_000) : undefined;
}

/**
 * Append an audit line to a batch's notes rather than replacing them.
 *
 * Source notes recorded at import time and earlier review context are exactly
 * the provenance that matters when a batch is relaxed for publication, so a
 * policy record must not overwrite them. Oldest entries are dropped first if the
 * combined note would exceed the stored limit.
 */
export function appendBatchNote(existing: string | undefined, entry: string): string | undefined {
  const normalizedEntry = optionalReviewNote(entry);

  if (normalizedEntry === undefined) {
    return existing;
  }

  const combined = existing === undefined ? normalizedEntry : `${existing}\n${normalizedEntry}`;

  return combined.length <= 4_000 ? combined : combined.slice(combined.length - 4_000);
}

/**
 * Append a publication-authorization record.
 *
 * Append-only rather than write-once: a batch can be revoked to `private_only` and
 * later reauthorized with a new reason, and each authorization needs its own
 * durable record. Kept out of `notes`, which any later `setBatchReviewState` call
 * can replace and which `appendBatchNote` trims oldest-first.
 */
export function publicationAuthorizationPatch(
  batch: Doc<"seedImportBatches">,
  policy: "private_only" | "reviewed_publication_allowed",
  reason: string,
  actor: { tokenIdentifier: string; issuer: string; subject: string; displayName?: string } | undefined,
  now: number,
) {
  const existing = batch.publicationAuthorizations ?? [];
  const latest = existing[existing.length - 1];
  const currentPolicy = batch.publicationPolicy ?? "private_only";

  // A no-op when the batch already sits at the requested policy under the same
  // reason. Timestamps cannot identify a retry -- a caller that times out and
  // retries without `now` gets a fresh Date.now() -- so current policy plus the
  // last recorded reason is the signal. Recording revocations as well as
  // authorizations is what makes that comparison correct in both directions: with
  // only authorizations stored, a revocation retry compared its reason against an
  // older authorization and always looked new.
  if (
    currentPolicy === policy &&
    latest !== undefined &&
    latest.reason === reason &&
    (latest.policy ?? "reviewed_publication_allowed") === policy
  ) {
    return {};
  }

  return {
    publicationAuthorizations: [
      ...existing,
      {
        policy,
        reason,
        ...optionalValue("authorizedBy", actor),
        authorizedAt: now,
      },
    ],
  };
}

export async function actorFromArgs(
  ctx: MutationCtx,
  actor: { tokenIdentifier: string; issuer: string; subject: string; displayName?: string } | undefined,
) {
  if (actor !== undefined) {
    return actor;
  }

  return (await activeBrowserSessionSubjectOrNull(ctx))?.subject;
}

/**
 * The manual publication path writes public data, so it enforces the same
 * operator-identity contract as bulkPublishBatch rather than trusting a CLI
 * wrapper to supply one.
 */
export function requireOperatorIdentity<T>(actor: T | undefined, action: string): T {
  if (actor === undefined) {
    throw new Error(`${action} requires an operator identity. Pass an actor when calling outside a browser session.`);
  }

  return actor;
}

/**
 * Whether a live concierge handoff invitation is outstanding for this candidate.
 *
 * Publishing while someone holds a private review link would break the promise
 * that invitation was sent under, and queueing also moves the candidate out of the
 * states `previewInvitation` and `acceptInvitation` accept, invalidating the link.
 */
export async function hasLiveHandoffInvitation(
  ctx: Pick<QueryCtx, "db">,
  candidateId: Id<"seedImportCandidateProfiles">,
  matchedProfileId: Id<"profiles"> | undefined,
  now: number,
) {
  const invitations = await ctx.db
    .query("seedHandoffInvitations")
    .withIndex("by_candidateId_state", (query) => query.eq("candidateId", candidateId).eq("state", "active"))
    .collect();

  if (invitations.some((invitation) => isLiveHandoffInvitation(invitation, now))) {
    return true;
  }

  // Also by matched profile: several candidates may reference the same prepared
  // profile, so publishing one would expose another candidate's private handoff
  // destination and break its still-live invitation on acceptance.
  if (matchedProfileId === undefined) {
    return false;
  }

  const profileInvitations = await ctx.db
    .query("seedHandoffInvitations")
    .withIndex("by_profileId_state", (query) => query.eq("profileId", matchedProfileId).eq("state", "active"))
    .collect();

  // Legacy invitations created before their candidate was matched carry no
  // profileId. Rather than walking every sibling candidate here -- which a
  // duplicate-heavy batch turns into tens of thousands of reads per page --
  // migrations:backfillHandoffInvitationProfileIds fills that field in, so this one
  // indexed lookup is sufficient.
  return profileInvitations.some((invitation) => isLiveHandoffInvitation(invitation, now));
}

/**
 * Public alias names a candidate's accepted fields would put on the profile.
 *
 * Aliases count as identity for suppression: an accepted `aliases` field can carry
 * a suppressed name while the proposed display name is unrelated, and the mapper
 * would copy it onto a public profile and into its search document.
 */
function acceptedAliasNames(fields: Doc<"seedImportCandidateFields">[]): string[] {
  const names: string[] = [];

  for (const field of fields) {
    if (field.fieldKey !== "aliases" || field.reviewState !== "accepted") {
      continue;
    }

    // Reviewed visibility decides, matching surfacedProfileNames for existing
    // profiles: the mapper copies a private alias but the public projection and
    // discovery both omit it, so it is not an identity this publication surfaces.
    if (field.visibility === "private") {
      continue;
    }

    for (const value of Array.isArray(field.value) ? field.value : []) {
      if (typeof value === "string") {
        names.push(value);
      }
    }
  }

  return names;
}

/**
 * Names a merge or create would actually surface.
 *
 * The mapper *overwrites* a profile's alias array when the candidate carries an
 * accepted `aliases` field, so the post-merge identity is the candidate's aliases
 * in that case and the profile's existing ones otherwise. Checking the union would
 * block a merge over an alias the publication is about to replace.
 */
export function effectiveSurfacedNames(
  fields: Doc<"seedImportCandidateFields">[],
  matchedProfile: Doc<"profiles"> | null,
  proposedDisplayName: string,
): string[] {
  const replacesAliases = fields.some((field) => field.fieldKey === "aliases" && field.reviewState === "accepted");
  const candidateAliases = acceptedAliasNames(fields);

  if (matchedProfile === null) {
    return [proposedDisplayName, ...candidateAliases];
  }

  const profileNames = surfacedProfileNames(matchedProfile);

  if (!replacesAliases) {
    return profileNames;
  }

  // Display name and searchAliases survive a merge; ordinary aliases do not.
  return [matchedProfile.displayName, ...(matchedProfile.searchAliases ?? []), ...candidateAliases];
}

export async function getCandidateFields(ctx: Pick<QueryCtx, "db">, candidateId: Id<"seedImportCandidateProfiles">) {
  return await ctx.db
    .query("seedImportCandidateFields")
    .withIndex("by_candidateId", (query) => query.eq("candidateId", candidateId))
    .collect();
}
