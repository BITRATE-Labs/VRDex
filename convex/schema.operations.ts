import {
  authSubject,
  externalAssetType,
  externalControlLevel,
  externalControlProofState,
  profileExternalLinkRole,
  profileExternalLinkState,
  profileType,
  profileVerificationEvidenceSource,
  sourceType,
  supportRequestFields,
  suppressionRequestState,
  suppressionRequestType,
} from "./schema.fields";
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const operationsTables = {
  // One row per ops alert key: dedupes [VRDex ops] emails and marks recovery.
  opsAlerts: defineTable({ key: v.string(), lastSentAt: v.number(), resolvedAt: v.optional(v.number()) }).index(
    "by_key",
    ["key"],
  ),
  // ponytail: no retention sweep or dead-letter recovery yet (tens of rows a
  // day); add both, modelled on claimAnalytics.sweepDeliveredEvents and
  // recoverUndeliveredDeliveries, when the table passes a few thousand rows.
  productAnalyticsOutbox: defineTable({
    event: v.string(),
    distinctId: v.string(),
    properties: v.any(),
    createdAt: v.number(),
    attemptCount: v.number(),
    nextAttemptAt: v.number(),
    leaseExpiresAt: v.optional(v.number()),
    deliveredAt: v.optional(v.number()),
  }).index("by_deliveredAt_nextAttemptAt", ["deliveredAt", "nextAttemptAt"]),
  // A user proved they control an external asset. This is deliberately not a
  // claim: proving you administer a Discord guild says nothing about which
  // VRDex profile that guild represents. Profile ownership is granted only
  // when a proof is paired with a `profileExternalLinks` row.
  externalControlProofs: defineTable({
    userId: v.id("users"),
    assetType: externalAssetType,
    assetExternalId: v.string(),
    assetDisplayName: v.optional(v.string()),
    controlLevel: externalControlLevel,
    state: externalControlProofState,
    evidenceSource: profileVerificationEvidenceSource,
    // Which external identity the evidence came from — for Discord, the
    // provider account id that completed the OAuth round-trip. A user may
    // verify through more than one Discord account, and a later result is only
    // authoritative about the guilds of the identity that produced it.
    evidenceSubjectId: v.optional(v.string()),
    evidenceSummary: v.optional(v.string()),
    verifiedAt: v.number(),
    revalidateAfter: v.optional(v.number()),
    lastRevalidatedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    revokedReason: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId_assetType_assetExternalId", ["userId", "assetType", "assetExternalId"])
    .index("by_userId_state", ["userId", "state"])
    .index("by_assetType_assetExternalId_state", ["assetType", "assetExternalId", "state"])
    .index("by_state_revalidateAfter", ["state", "revalidateAfter"]),
  // A community operator's delegated VRCLinking API key, held so VRDex can read
  // that guild's Discord-to-VRChat linkage.
  //
  // Only a reference is stored. VRCLinking keys are account-scoped and grant
  // broad read over every guild the granting account can see, so the token
  // itself lives in the operator secret store and is resolved by the adapter,
  // never by Convex. `guildId` records the single guild this delegation is
  // authorized for, so a key that can technically read more cannot be used to.
  communityVrclinkingCredentials: defineTable({
    communityProfileId: v.id("profiles"),
    guildId: v.string(),
    secretRef: v.string(),
    // `pending` is a reservation: the row exists so the key has a name to be
    // written under, and nothing selects it until the write has landed. Every
    // selection query matches `active` only, so a reservation that is never
    // activated is inert rather than a half-live delegation.
    state: v.union(v.literal("pending"), v.literal("active"), v.literal("revoked")),
    delegatedByUserId: v.id("users"),
    // Three separate facts, because conflating them makes one of them wrong.
    // `lastRotatedAt` is a selection cursor only: every row a selection pass
    // considers is stamped, eligible or not, or ineligible rows pin the head of
    // the index forever. `lastConsultedAt` is operator-visible and means the
    // reference was actually sent to the adapter. `lastUsedAt` records only the
    // consultation that matched, so an operator's audit trail is not noise from
    // every other community's proofs.
    lastRotatedAt: v.optional(v.number()),
    lastConsultedAt: v.optional(v.number()),
    lastUsedAt: v.optional(v.number()),
    lastResultSummary: v.optional(v.string()),
    // Secret names this row's activation retired, so a retry after a lost
    // response can hand back the same cleanup obligation. By then the revoked
    // rows are indistinguishable from ones an earlier replacement retired.
    supersededSecretNames: v.optional(v.array(v.string())),
    revokedAt: v.optional(v.number()),
    revokedReason: v.optional(v.string()),
    // Set once the key behind this row is confirmed gone from the secret store.
    // A revoked row without it still has a live provider key, and the row is the
    // only thing its name can be derived from — so it is the retry handle, not
    // bookkeeping.
    secretRetiredAt: v.optional(v.number()),
    // The cleanup sweep's selection cursor, and the same idea as
    // `lastRotatedAt` one field up: every row a pass *considers* is stamped,
    // whether or not it produced work. Without it the rows the legacy-name
    // liveness guard permanently withholds — a guild-scoped key another
    // profile is still active on is due forever, because nothing ever retires
    // it — sit at the head of the cleanup index and are rescanned every day,
    // and enough of them means later obligations are never reached at all.
    lastCleanupScanAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_communityProfileId_state", ["communityProfileId", "state"])
    .index("by_guildId_state", ["guildId", "state"])
    // The per-guild cleanup lookup. Collecting a profile's whole revoked history
    // to find this guild's outstanding obligations would eventually exceed
    // Convex's read limits on a busy profile — genuine revocations are kept as
    // audit history, so that history only grows.
    .index("by_guildId_state_secretRetiredAt", ["guildId", "state", "secretRetiredAt"])
    .index("by_state_lastRotatedAt", ["state", "lastRotatedAt"])
    // Selects the cleanup predicate rather than filtering after a scan cap.
    // Capping first meant rows that are not obligations — retired history, and
    // *active* delegations, which also carry no `secretRetiredAt` — could sit at
    // the head and starve the sweep forever while unretired rows behind them
    // kept their keys. State leads, so each scan is obligations only.
    //
    // Ordered by the scan stamp rather than by `createdAt`, so a sweep resumes
    // where the last one stopped instead of restarting into the same head every
    // day. Unstamped sorts first, which is the right order anyway: a row nothing
    // has looked at yet outranks one already passed over.
    .index("by_state_secretRetiredAt_lastCleanupScanAt", ["state", "secretRetiredAt", "lastCleanupScanAt"])
    // The write bound reads one owner's rows for one guild inside a window.
    // Collecting every row a long-lived operator ever delegated, then filtering,
    // would eventually put that read past Convex's limits and block them from
    // reserving at all.
    .index("by_delegatedByUserId_guildId_createdAt", ["delegatedByUserId", "guildId", "createdAt"])
    .index("by_delegatedByUserId", ["delegatedByUserId"]),
  // Short-lived CSRF state for the purpose-scoped Discord guild-verification
  // OAuth round-trip. Stored server-side rather than in a cookie so the flow
  // survives browser restarts and stays bound to the signed-in user.
  discordVerificationStates: defineTable({
    userId: v.id("users"),
    state: v.string(),
    returnTo: v.string(),
    analyticsJourneyId: v.optional(v.string()),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_state", ["state"])
    .index("by_expiresAt", ["expiresAt"])
    .index("by_userId_createdAt", ["userId", "createdAt"]),
  // Orders OAuth reconciliations for one Discord identity.
  //
  // Overlapping callbacks can land out of order, and the proof rows alone
  // cannot order them: a result with no manageable guilds writes no proof and
  // revokes nothing, so it leaves no trace for a later-arriving older result to
  // lose against — which is exactly the case where that older result would
  // resurrect access Discord had just reported as gone.
  //
  // A counter rather than a timestamp. `Date.now()` in two action workers can
  // tie or run backwards under clock skew, and this decides whether revoked
  // access comes back. `issuedGeneration` is reserved before the guild read;
  // `appliedGeneration` is the newest result already written.
  discordVerificationWatermarks: defineTable({
    userId: v.id("users"),
    discordUserId: v.string(),
    issuedGeneration: v.number(),
    appliedGeneration: v.number(),
    // Stamped only when a reconciliation actually lands, unlike `updatedAt`,
    // which `reserveGuildVerificationGeneration` bumps before the guild read.
    // Selecting the current Discord identity needs a success-only timestamp, or
    // a reservation that then failed would outrank a completed verification.
    appliedAt: v.optional(v.number()),
    // When `issuedGeneration` was drawn. A reservation whose callback dies
    // without applying would otherwise suppress every earlier reader forever,
    // so an outstanding one stops counting once it is older than a round-trip
    // could plausibly take.
    issuedAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId_discordUserId", ["userId", "discordUserId"])
    .index("by_discordUserId", ["discordUserId"]),
  // Many-to-many association between a profile and an external asset. One
  // community may hold several Discord guilds and VRChat groups (one marked
  // `primary`), and one guild may back several community profiles.
  profileExternalLinks: defineTable({
    removedByReconciliation: v.optional(v.boolean()),
    provenance: v.optional(v.union(v.literal("directory_reference"), v.literal("control_association"))),
    profileId: v.id("profiles"),
    assetType: externalAssetType,
    assetExternalId: v.string(),
    assetDisplayName: v.optional(v.string()),
    linkRole: profileExternalLinkRole,
    state: profileExternalLinkState,
    // Absent when an operator seeded the association rather than a claimant
    // asserting it. That distinction is what makes the association usable as
    // independent corroboration of a claim.
    linkedByUserId: v.optional(v.id("users")),
    verifiedByProofId: v.optional(v.id("externalControlProofs")),
    createdAt: v.number(),
    updatedAt: v.number(),
    removedAt: v.optional(v.number()),
    nextMemberPollAt: v.optional(v.number()),
    memberPollLeaseToken: v.optional(v.string()),
    memberPollWorkerId: v.optional(v.string()),
  })
    .index("by_profileId_state", ["profileId", "state"])
    .index("by_profileId_assetType_state", ["profileId", "assetType", "state"])
    .index("by_assetType_assetExternalId_state", ["assetType", "assetExternalId", "state"])
    .index("by_profileId_assetType_assetExternalId", ["profileId", "assetType", "assetExternalId"])
    .index("by_assetType_state_linkRole_nextMemberPollAt", ["assetType", "state", "linkRole", "nextMemberPollAt"])
    .index("by_linkedByUserId", ["linkedByUserId"]),
  profileSuppressionRequests: defineTable({
    profileId: v.optional(v.id("profiles")),
    profileSlug: v.optional(v.string()),
    profileType: v.optional(profileType),
    displayName: v.optional(v.string()),
    requestType: suppressionRequestType,
    state: suppressionRequestState,
    requester: v.optional(authSubject),
    requesterContact: v.optional(v.string()),
    requesterNote: v.optional(v.string()),
    resolutionNote: v.optional(v.string()),
    resolvedBy: v.optional(authSubject),
    resolvedAt: v.optional(v.number()),
    // Same watermark the support digest uses, because these arrive through the
    // same form and had no reader at all: nothing in the repo watched for
    // `submitted` rows, so an opt-out or a safety report reported success and
    // then sat until somebody thought to open the Convex dashboard.
    notifiedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_state_createdAt", ["state", "createdAt"])
    .index("by_profileId_state", ["profileId", "state"])
    .index("by_profileSlug_state", ["profileSlug", "state"])
    // State first, because "unnotified" alone does not mean "needs attention"
    // here: `notifiedAt` is newer than the table, so every resolved row ever
    // written also reads as unnotified. Seeking on both is what keeps a
    // filter-after-take from starving on a prefix of historical rows.
    .index("by_state_notifiedAt_createdAt", ["state", "notifiedAt", "createdAt"])
    // State here too. The per-sender quota needs the same "actionable" meaning
    // the other two queries do, or a subject's own resolved rows count against
    // them forever and lock their account out of the form permanently.
    .index("by_requesterSubject_state_notifiedAt", ["requester.subject", "state", "notifiedAt"])
    // Convex appends `_creationTime` to every index, so seeking
    // `requester.subject === undefined` and then ranging on it counts anonymous
    // arrivals in a time window exactly, without filtering a page.
    .index("by_requesterSubject", ["requester.subject"]),
  // Contact, dispute, transfer, and recovery requests from `/support`.
  //
  // No lifecycle columns. The hourly digest is the read path and the operator's
  // inbox is the workflow, which is what the `mailto:` this replaces already
  // was, minus the missing identifiers. Add a state column when a second reader
  // exists to disagree with the first.
  supportRequests: defineTable({
    ...supportRequestFields,
    requester: v.optional(authSubject),
    // Unset means "not yet sent". Convex indexes match on `undefined`, so the
    // digest seeks straight to the unsent rows instead of paging the table and
    // filtering, which is what would eventually put a wall in front of it.
    notifiedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_notifiedAt_createdAt", ["notifiedAt", "createdAt"])
    // Per-sender, so one account's share of the backlog can be counted by
    // seeking rather than by scanning a global prefix and filtering, which
    // returns nothing at all once that prefix is full of somebody else's rows.
    .index("by_requesterSubject_notifiedAt", ["requester.subject", "notifiedAt"])
    // Convex appends `_creationTime` to every index, so seeking
    // `requester.subject === undefined` and then ranging on it counts anonymous
    // arrivals in a time window exactly, without filtering a page.
    .index("by_requesterSubject", ["requester.subject"])
    .index("by_profileSlug_createdAt", ["profileSlug", "createdAt"]),
  profileAuditEvents: defineTable({
    profileId: v.id("profiles"),
    action: v.string(),
    actor: v.optional(authSubject),
    targetUserId: v.optional(v.id("users")),
    sourceType,
    note: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_profileId_createdAt", ["profileId", "createdAt"])
    .index("by_action_createdAt", ["action", "createdAt"])
    .index("by_profileId_action", ["profileId", "action"]),
};
