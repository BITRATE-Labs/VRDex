import { claimError } from "./_claimErrors";
import { requireVerifiedActiveBrowserSession } from "./_claimSession";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { inspectReservation, abandonReservation, confirmRetirements } from "./vrclinkingCredentials.cleanup";
import { vrclinkingSecretNameForRow } from "./_vrclinkingSecretRef";
import {
  ABANDONED_RESERVATION_REASON,
  MAX_RECENT_DELEGATION_WRITES,
  PENDING_DELEGATION_TTL_MS,
  requireDelegationAuthority,
  requireOwnedCommunityProfile,
  retirableSecretNames,
  secretNameFor,
  secretRefFor,
} from "./vrclinkingCredentials.policy";
import { v } from "convex/values";

export {
  abandonCredentialAsServer,
  confirmSecretsRetiredAsServer,
  claimOverdueSecretCleanups,
  sweepAbandonedDelegationKeys,
} from "./vrclinkingCredentials.cleanup";
export {
  reserveAdapterDelegations,
  recordCredentialConsultations,
  recordCredentialUse,
} from "./vrclinkingCredentials.adapter";

/**
 * Reserve the row a pasted key will be written against.
 *
 * The row exists, with its own id and therefore its own secret name, before
 * anything is written — which is what makes the write non-destructive. The
 * community's working delegation stays active and untouched until
 * `activateCredential` succeeds, so a Secrets Manager failure, an expiring
 * authorization, or a crashed request costs an unused pending row and nothing
 * else.
 *
 * Registering first and writing after would revoke the working delegation on
 * the way to a write that might fail. Writing first and registering after was
 * no better while names were guild-scoped: the new key landed under the *old*
 * row's identical reference, so a failed registration left the previous
 * delegation quietly answering with a key nobody had registered.
 */
export const reserveCredential = mutation({
  args: { profileSlug: v.string(), guildId: v.string() },
  handler: async (ctx, args) => {
    const { guildId, profile, user } = await requireDelegationAuthority(ctx, args.profileSlug, args.guildId);
    const now = Date.now();

    // Swept here rather than on a cron: this is the only thing that creates
    // them, so it is the only place that can accumulate them.
    //
    // Reported, not deleted. A request that dies between writing the key and
    // activating leaves a pending row whose secret *does* exist, and the row is
    // the only handle on it — the name is derived from the row id. Deleting here
    // and handing the name over in the same breath meant a transient Secrets
    // Manager failure lost the name for good, with no way to reconstruct it and
    // nothing left to retry from.
    //
    // The row survives until the caller confirms the key is gone. It stays
    // inert meanwhile: no selection query matches a non-`active` state, so a
    // tombstone costs a row and nothing else.
    const stale = (
      await ctx.db
        .query("communityVrclinkingCredentials")
        .withIndex("by_communityProfileId_state", (q) => q.eq("communityProfileId", profile._id).eq("state", "pending"))
        .collect()
    ).filter(
      (row) =>
        row.guildId === guildId &&
        row.secretRetiredAt === undefined &&
        row.createdAt + PENDING_DELEGATION_TTL_MS <= now,
    );
    // Revoked rows whose key was never confirmed gone belong here too. Revoking
    // makes the row unfindable by the revoke path — it looks for an *active*
    // row — so a `DeleteSecret` that failed transiently had no retry at all, and
    // the owner's live key stayed in the store after they asked for it to go.
    const unretired = (
      await ctx.db
        .query("communityVrclinkingCredentials")
        .withIndex("by_guildId_state_secretRetiredAt", (q) =>
          q.eq("guildId", guildId).eq("state", "revoked").eq("secretRetiredAt", undefined),
        )
        .collect()
    ).filter((row) => row.communityProfileId === profile._id);

    // Claimed before anyone deletes its key. A request still in flight past the
    // TTL could otherwise activate the very row a later request has just
    // scheduled for deletion — and with the file backend that deletion is
    // immediate, so the winning activation would come up backed by nothing.
    // `activateCredential` only accepts a `pending` row, so moving it out of
    // that state is the whole guard.
    await Promise.all(
      stale.map((row) =>
        ctx.db.patch(row._id, {
          state: "revoked",
          revokedAt: now,
          revokedReason: ABANDONED_RESERVATION_REASON,
          updatedAt: now,
        }),
      ),
    );

    const retiring = [...stale, ...unretired];
    const retirable = new Set(await retirableSecretNames(ctx, guildId, retiring));
    const abandoned = retiring
      .map((row) => ({ credentialId: row._id, secretName: vrclinkingSecretNameForRow(row) }))
      // A revoked legacy row can outlive the check that withheld its name at
      // activation: another profile still delegates that guild, so the shared
      // name is not retirable yet. Reporting it anyway put the retry itself in
      // the business of breaking the delegation the original check protected.
      .filter((row) => retirable.has(row.secretName));

    // A cap, because every reservation creates a Secrets Manager object and
    // nothing else bounds how many an owner can ask for. Counted over the same
    // window the sweep uses, so an owner correcting a typo is never blocked
    // while a loop is.
    //
    // Every state, not just `revoked`. Concurrent requests are all still
    // `pending` — none has reached activation, so none has revoked anything —
    // and counting settled rows alone let an unbounded burst through with each
    // one creating its own secret before the first finished.
    // By delegating user, not by profile. Scoping to one profile gave an owner a
    // fresh allowance for every profile they control, and one guild can be
    // delegated through as many of them as they like — so the bound multiplied
    // by exactly the thing it was meant to bound.
    // Ranged on the index rather than collected and filtered. Genuine
    // revocations are kept as audit history, so a long-lived operator
    // accumulates rows indefinitely — reading all of them to count ten would
    // eventually exceed Convex's read limits and stop them reserving at all.
    const recent = await ctx.db
      .query("communityVrclinkingCredentials")
      .withIndex("by_delegatedByUserId_guildId_createdAt", (q) =>
        q
          .eq("delegatedByUserId", user._id)
          .eq("guildId", guildId)
          .gt("createdAt", now - PENDING_DELEGATION_TTL_MS),
      )
      .collect();

    if (recent.length >= MAX_RECENT_DELEGATION_WRITES) {
      throw claimError("TOO_MANY_OPEN_PROOFS");
    }

    const credentialId = await ctx.db.insert("communityVrclinkingCredentials", {
      communityProfileId: profile._id,
      guildId,
      // Placeholder. Every reader derives the reference from the row, so this
      // is never the value anything compares against — but the field is
      // required, and writing the derived value needs the id this insert is
      // producing.
      secretRef: "",
      state: "pending",
      delegatedByUserId: user._id,
      createdAt: now,
      updatedAt: now,
    });

    await ctx.db.patch(credentialId, { secretRef: secretRefFor(guildId, credentialId) });

    return { credentialId, secretName: secretNameFor(guildId, credentialId), abandoned };
  },
});

/**
 * Activate a reserved delegation once its key is actually in the store.
 *
 * Re-authorizes rather than trusting the reservation: control of the guild can
 * lapse in the window, and this is the call that starts sending the key to a
 * third party.
 */
export const activateCredential = mutation({
  args: { profileSlug: v.string(), credentialId: v.id("communityVrclinkingCredentials") },
  handler: async (ctx, args) => {
    const pending = await ctx.db.get(args.credentialId);

    if (pending === null) {
      throw claimError("LINK_NOT_FOUND");
    }

    const { profile } = await requireDelegationAuthority(ctx, args.profileSlug, pending.guildId);

    // Already done. A retry after a lost response must not read as a failure —
    // the caller decides whether to retire the stored key from this answer, and
    // an activation reported as failed after it committed would destroy the key
    // it had just installed.
    if (pending.state === "active" && pending.communityProfileId === profile._id) {
      // The same obligation the first call returned. Reporting an empty list on
      // a replay meant a lost response also lost the names of the keys that
      // activation had just retired, leaving them in the store with nothing
      // pointing at them.
      const savedNames = pending.supersededSecretNames ?? [];
      // Re-derived rather than left empty. A replay schedules the same deletions,
      // so it owes the same confirmations — returning names with no rows meant
      // the retry deleted the keys and confirmed nothing, leaving every replaced
      // row an outstanding obligation that later reservations kept re-reporting.
      const revokedRows = await ctx.db
        .query("communityVrclinkingCredentials")
        .withIndex("by_communityProfileId_state", (q) => q.eq("communityProfileId", profile._id).eq("state", "revoked"))
        .collect();

      return {
        credentialId: pending._id,
        replaced: savedNames.length > 0,
        supersededSecretNames: savedNames,
        supersededCredentials: revokedRows
          .map((row) => ({ credentialId: row._id, secretName: vrclinkingSecretNameForRow(row) }))
          .filter((row) => savedNames.includes(row.secretName)),
      };
    }

    if (pending.state !== "pending") {
      throw claimError("LINK_NOT_FOUND");
    }

    // The reservation belongs to this profile or it belongs to nobody here.
    // Without this, an owner of profile A could activate a row reserved under
    // profile B and adopt its secret name.
    if (pending.communityProfileId !== profile._id) {
      throw claimError("LINK_NOT_FOUND");
    }

    const now = Date.now();
    const active = await ctx.db
      .query("communityVrclinkingCredentials")
      .withIndex("by_communityProfileId_state", (q) => q.eq("communityProfileId", profile._id).eq("state", "active"))
      .collect();
    const superseded = active.filter((row) => row.guildId === pending.guildId);

    // Revoked rather than patched in place, so the replacement does not inherit
    // an audit history it did not earn: the Connections page would otherwise
    // attribute the old key's queries and matches to a credential that has
    // answered nothing, which is the operator's only way to tell a working
    // delegation from an untested one. Each row keeps its own secret, so
    // revoking one never disturbs the other's key.
    await Promise.all(
      superseded.map((row) =>
        ctx.db.patch(row._id, {
          state: "revoked",
          revokedAt: now,
          revokedReason: "Replaced by a new delegated credential.",
          updatedAt: now,
        }),
      ),
    );

    // Per row, not per scheme: a delegation created before per-credential naming
    // keeps its key under the guild-only name, and deriving the current shape
    // would schedule deletion of an object that does not exist while leaving the
    // real provider key in the store.
    //
    const supersededSecretNames = await retirableSecretNames(ctx, pending.guildId, superseded);
    // Paired with their rows, so the caller can confirm exactly the ones whose
    // deletion succeeded rather than confirming a batch or nothing.
    const supersededCredentials = superseded
      .map((row) => ({ credentialId: row._id, secretName: vrclinkingSecretNameForRow(row) }))
      .filter((row) => supersededSecretNames.includes(row.secretName));

    // Recorded on the row, not just returned: a retry after a lost response has
    // to be able to hand back the same names, and by then the revoked rows are
    // indistinguishable from ones retired by an earlier replacement.
    await ctx.db.patch(pending._id, { state: "active", supersededSecretNames, updatedAt: now });

    return {
      credentialId: pending._id,
      replaced: superseded.length > 0,
      // Revoking the row does not remove the key it points at, and per-credential
      // names are never reused — so a replaced key would otherwise sit in the
      // store forever: unreachable, but still a community's live provider
      // credential, still readable by the adapter role. The caller retires them.
      supersededSecretNames,
      supersededCredentials,
    };
  },
});

/**
 * Record that the caller actually deleted these rows' keys.
 *
 * Separate from the sweep that reports them, because only the caller knows
 * whether Secrets Manager accepted the deletion. A row that is not confirmed
 * stays reportable, and the next reservation offers it again — which is the
 * retry, and the only one either path has.
 *
 * A reservation that never delegated anything is deleted outright; a revoked row
 * is stamped, because an operator's audit list should keep the delegation that
 * existed while losing the key that backed it.
 */
export const confirmSecretsRetired = mutation({
  args: {
    profileSlug: v.string(),
    credentialIds: v.array(v.id("communityVrclinkingCredentials")),
  },
  handler: async (ctx, args) => {
    const { user } = await requireVerifiedActiveBrowserSession(ctx);
    const profile = await requireOwnedCommunityProfile(ctx.db, args.profileSlug, user._id);
    // `active` is excluded deliberately. A stale reservation can be swept and
    // its deletion scheduled by a later request while the original one is still
    // in flight; if that original wins the race and activates, confirming here
    // would mark the *live* delegation's key retired — and it is already
    // scheduled for deletion, so the community would lose its only working
    // credential when the recovery window closed.
    return confirmRetirements(ctx, args.credentialIds, profile._id);
  },
});

/**
 * Report whether a reservation is still safe to discard, without discarding it.
 *
 * Deliberately does not delete. The row is the only thing its secret name can be
 * derived from, so deleting here and deleting the key afterwards meant a
 * transient Secrets Manager failure stranded that key with nothing left to
 * retry from. The caller deletes the key first and calls
 * `confirmSecretsRetired`, which removes the row — the same order the swept and
 * revoked paths use.
 *
 * The answer is still the useful predicate: `pending` means the activation never
 * committed, which is the only state where the key is provably unreachable and
 * safe to remove.
 */
export const abandonCredential = mutation({
  args: { profileSlug: v.string(), credentialId: v.id("communityVrclinkingCredentials") },
  handler: async (ctx, args) => {
    const eligibility = await inspectReservation(ctx, args.credentialId);

    // A reservation that a revoke cancelled counts too. Revoking retires
    // in-flight rows for that guild, so the replacement whose key was already
    // written arrives here finding its row `revoked` rather than `pending` — and
    // refusing on that alone left the freshly pasted provider key in the store
    // with nothing to retire it, possibly forever, since nothing else for that
    // guild may ever be reserved again after a revocation.
    //
    // The reason marker is what makes this safe: it is set only where VRDex
    // itself cancelled a reservation, never on a delegation an owner actually
    // had.
    // Gone entirely, which a revoke racing this request can do: it cancels the
    // reservation, the DELETE route retires the name — successfully, because the
    // write had not landed yet — and confirmation deletes the row. The caller
    // still holds the name and has to finish the job, so this is reported apart
    // from a name deliberately withheld.
    if (!eligibility.pending) return eligibility.result;
    const { pending } = eligibility;

    // Deliberately not `requireDelegationAuthority`: this runs on the path where
    // activation *failed*, and the most common reason is that the guild control
    // proof lapsed between reserving and activating. Repeating that check here
    // meant cleanup failed for exactly the reason cleanup was needed, and the
    // owner's key stayed in the store with nothing pointing at it.
    //
    // Still authorized, just not on the lapsed condition: the caller has to be
    // the signed-in user who created this reservation, and the row has to be
    // `pending`. Neither grants anything — a pending row is inert and deleting
    // it only discards a name nothing has used.
    const { user } = await requireVerifiedActiveBrowserSession(ctx);

    if (pending.delegatedByUserId !== user._id) {
      return { abandoned: false, missing: false, secretName: null };
    }

    return abandonReservation(ctx, pending);
  },
});

export const revokeCredential = mutation({
  args: { profileSlug: v.string(), guildId: v.string() },
  handler: async (ctx, args) => {
    const { profile, active } = await activeOwnedCredentials(ctx, args.profileSlug);
    const target = active.find((row) => row.guildId === args.guildId.trim());

    if (target === undefined) {
      return { revoked: false, credentialId: null, retired: [] };
    }

    const now = Date.now();

    // Reservations for the same guild go too. A replacement that reserved a row
    // and is still writing its key would otherwise activate afterwards, find no
    // active predecessor, and promote itself — resurrecting the delegation the
    // owner had just revoked, from another tab, another session, or a co-owner.
    // `activateCredential` accepts only `pending`, so retiring that state is the
    // guard.
    const reserved = await ctx.db
      .query("communityVrclinkingCredentials")
      .withIndex("by_communityProfileId_state", (q) => q.eq("communityProfileId", profile._id).eq("state", "pending"))
      .collect();

    const cancelled = reserved.filter((row) => row.guildId === target.guildId);

    await Promise.all(
      cancelled.map((row) =>
        ctx.db.patch(row._id, {
          state: "revoked",
          revokedAt: now,
          revokedReason: ABANDONED_RESERVATION_REASON,
          updatedAt: now,
        }),
      ),
    );

    await ctx.db.patch(target._id, {
      state: "revoked",
      revokedAt: now,
      revokedReason: "Revoked by the profile owner.",
      updatedAt: now,
    });

    // The name goes back so the caller can retire the key itself. Revoking the
    // row does not remove it, and per-credential names are never reused — so an
    // owner who revokes would otherwise leave their live provider key in the
    // store indefinitely, still readable by the adapter role, which is close to
    // the opposite of what pressing Revoke means.
    const retiring = [target, ...cancelled];
    const retirable = new Set(await retirableSecretNames(ctx, target.guildId, retiring));

    return {
      revoked: true,
      credentialId: target._id,
      // Every row this call retired, not just the delegation itself. A
      // replacement that wrote its key and then crashed leaves a reservation
      // with a live provider key and no request left to clean it up — and after
      // a revocation there may never be another reservation for this guild to
      // sweep it. Names absent here are ones another profile's live delegation
      // still resolves through: revoked either way, but not this profile's alone
      // to delete.
      retired: retiring
        .map((row) => ({ credentialId: row._id, secretName: vrclinkingSecretNameForRow(row) }))
        .filter((row) => retirable.has(row.secretName)),
    };
  },
});

/**
 * Delegations attached to a profile. Deliberately omits `secretRef` so the
 * reference is never rendered to a browser.
 */
export const listCredentials = query({
  args: { profileSlug: v.string() },
  handler: async (ctx, args) => {
    const { active } = await activeOwnedCredentials(ctx, args.profileSlug);

    return active.map((row) => ({
      guildId: row.guildId,
      // Being consulted and having answered are different things, and only the
      // second stamps `lastUsedAt`. An operator whose key has been queried
      // several times without ever matching should still see that, rather than
      // "Not used yet".
      lastConsultedAt: row.lastConsultedAt,
      lastUsedAt: row.lastUsedAt,
      lastResultSummary: row.lastResultSummary,
      createdAt: row.createdAt,
    }));
  },
});

async function activeOwnedCredentials(ctx: QueryCtx, slug: string) {
  const { user } = await requireVerifiedActiveBrowserSession(ctx);
  const profile = await requireOwnedCommunityProfile(ctx.db, slug, user._id);

  const active = await ctx.db
    .query("communityVrclinkingCredentials")
    .withIndex("by_communityProfileId_state", (q) => q.eq("communityProfileId", profile._id).eq("state", "active"))
    .collect();
  return { profile, active };
}
