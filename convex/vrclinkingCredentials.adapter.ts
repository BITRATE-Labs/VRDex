import { getActiveControlProof } from "./_externalControl";
import { internalMutation } from "./_generated/server";
import { vrclinkingSecretRefForRow } from "./_vrclinkingSecretRef";
import { getLinkedProviderAccount } from "./accounts";
import { v } from "convex/values";

/** Bounds how many delegated guilds one claim may consult. */
const MAX_ADAPTER_DELEGATIONS = 5;

/**
 * How many distinct keys for one guild a single fan-out may try.
 *
 * More than one so a stale key cannot permanently suppress a working one; well
 * under the fan-out so one guild still cannot crowd out every other community.
 */
const MAX_DELEGATIONS_PER_GUILD = 2;

/**
 * Reserve the delegations for one VRC Linking proof attempt: the claimant's
 * Discord identity plus the guilds VRDex may ask about on their behalf.
 *
 * Internal only — this is the single place `secretRef` leaves the table, and it
 * goes to the action that forwards it to the adapter.
 *
 * A mutation because selecting and stamping have to be one step. Reading the
 * rotation head in a query and advancing it afterwards let every concurrent
 * attempt select the same oldest few delegations, which is the opposite of the
 * fair rotation the cursor exists to provide: it concentrates provider calls
 * and quota on a handful of communities while the rest go untried. Convex
 * serializes conflicting mutations, so the cursor a second caller reads here
 * has already moved.
 */
export const reserveAdapterDelegations = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    const discordAccount = await getLinkedProviderAccount(ctx, args.userId, "discord");

    if (discordAccount === null) {
      return null;
    }

    // Oldest-rotated first, so consultation rotates fairly across every
    // delegation instead of pinning the same few. The cursor is its own field:
    // selecting on `updatedAt` while also bumping it on use was
    // self-reinforcing, and selecting on the operator-visible
    // `lastConsultedAt` would have to stamp rows that were never queried.
    //
    // Membership is not knowable here — VRDex cannot tell which delegated
    // guilds a claimant belongs to without asking — so a claimant beyond the
    // cap may need to retry before their guild comes up. Rotation guarantees it
    // eventually does.
    const candidates = await ctx.db
      .query("communityVrclinkingCredentials")
      .withIndex("by_state_lastRotatedAt", (q) => q.eq("state", "active"))
      .take(MAX_ADAPTER_DELEGATIONS * 4);

    // A delegation is only as good as the delegator's current control of the
    // guild. Once OAuth reconciliation revokes their proof, or it passes its
    // revalidation window, VRDex must stop querying that community's key even
    // though the credential row itself is still active.
    const now = Date.now();
    const usable = [];
    const skipped = [];
    // One guild may back several community profiles. Those rows used to derive
    // one shared reference, so sending each was a repeat of an identical
    // `/members/<guildId>` lookup — spending that community's quota once per row
    // and, with five rows, filling the whole fan-out with a single server while
    // a guild that could actually attest the claimant waited for a
    // cooldown-limited retry.
    //
    // Per-credential names ended that equivalence: those rows now hold
    // *different* keys. Dropping all but the first meant a stale or rejected key
    // permanently suppressed a working one, deterministically, because tied
    // rotation stamps preserve index order. A small per-guild allowance gives
    // other keys a turn without letting one guild crowd the fan-out.
    //
    // The allowance alone is not enough past two profiles on one guild: giving
    // selected and skipped rows the same `lastRotatedAt` leaves the tie order
    // handing the same two rows every slot forever. The stamp below puts
    // *selected* rows strictly behind skipped ones, so selection itself is the
    // rotation cursor.
    //
    // Ordering by last consultation was the earlier attempt and it does not
    // hold: a credential whose secret fails to resolve is deliberately not
    // recorded as consulted, so two broken keys would keep their undefined
    // `lastConsultedAt` and stay ahead of a working third forever. Advancing on
    // the attempt is what makes rotation independent of the outcome.
    const perGuild = new Map<string, number>();
    const sentReferences = new Set<string>();

    for (const row of candidates) {
      if (usable.length >= MAX_ADAPTER_DELEGATIONS) {
        break;
      }

      // Stamped, not skipped: `lastRotatedAt` is the selection cursor, and a
      // duplicate left unstamped pins the head of the index exactly like an
      // ineligible row does.
      // Per-guild allowance *and* per-reference: several legacy rows for one
      // guild resolve to the identical guild-scoped secret, so sending each one
      // spends a provider request and a fan-out slot to ask the same question of
      // the same key twice.
      if (
        (perGuild.get(row.guildId) ?? 0) >= MAX_DELEGATIONS_PER_GUILD ||
        sentReferences.has(vrclinkingSecretRefForRow(row))
      ) {
        skipped.push(row._id);
        continue;
      }

      const proof = await getActiveControlProof(ctx.db, row.delegatedByUserId, "discord_guild", row.guildId);

      if (proof === null || (proof.revalidateAfter !== undefined && proof.revalidateAfter <= now)) {
        skipped.push(row._id);
        continue;
      }

      perGuild.set(row.guildId, (perGuild.get(row.guildId) ?? 0) + 1);
      sentReferences.add(vrclinkingSecretRefForRow(row));
      usable.push(row);
    }

    // Advance the cursor for every row this pass looked at, in the same
    // transaction that chose them. Rotation only — being looked at is not being
    // consulted, so the operator-visible stamp happens later, once a provider
    // call is actually going out.
    //
    // Ineligible rows are stamped too. They sort by `lastRotatedAt` like
    // everything else, so leaving them unstamped pins them permanently at the
    // head of the index and, once there are more of them than the scan window,
    // no usable delegation is ever reached again.
    // Both advance, so neither pins the head of the index — but selected rows
    // land strictly later, which sends them to the back of the queue and lets a
    // credential that was skipped for the per-guild cap take the next slot.
    await Promise.all([
      ...skipped.map((credentialId) => ctx.db.patch(credentialId, { lastRotatedAt: now })),
      ...usable.map((row) => ctx.db.patch(row._id, { lastRotatedAt: now + 1 })),
    ]);

    return {
      discordUserId: discordAccount.providerAccountId,
      delegations: usable.map((row) => ({
        credentialId: row._id,
        guildId: row.guildId,
        // Derived, not read back. The reference is a pure function of the guild
        // id, so the stored string carries no information — and a deployment
        // upgraded from when the ARN form was accepted still holds rows in that
        // shape. Emitting them verbatim meant the adapter dropped every one,
        // leaving those communities listed as delegated while silently
        // answering nothing. Deriving here retires the old rows without a
        // migration, and `recordCredentialUse` re-checks the same value.
        secretRef: vrclinkingSecretRefForRow(row),
        // Which version of this delegation the adapter is being asked about.
        // Every version derives the same reference, and the adapter caches a
        // resolved token for five minutes keyed on it — so without this a warm
        // container could answer a claim reserved against a replacement row
        // using the token it cached for the row that replacement superseded.
        // A cache key rather than a credential: the capability still authorizes
        // the request, so a forged generation costs only a cache miss.
        generation: row._creationTime,
      })),
    };
  },
});

/**
 * Record that a delegation's reference was actually sent to the adapter.
 *
 * Deliberately does not touch `updatedAt`, `lastUsedAt`, or
 * `lastResultSummary`: being asked is not the same as having answered, and an
 * operator's audit trail should not fill with other communities' proofs.
 */
export const recordCredentialConsultations = internalMutation({
  args: {
    // Paired with the reference each was consulted through. An owner can
    // replace or revoke a delegation while the adapter is answering, and
    // stamping the row by id alone made the *replacement* key look queried when
    // only the superseded one was ever sent.
    consulted: v.array(
      v.object({
        credentialId: v.id("communityVrclinkingCredentials"),
        secretRef: v.string(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const now = Date.now();

    await Promise.all(
      args.consulted.map(async ({ credentialId, secretRef }) => {
        const credential = await ctx.db.get(credentialId);

        // Derived, like the other three comparison sites. Reading the stored
        // value discarded every consultation of a row registered before the ARN
        // form was retired, so `/account/connections` kept showing "Not used
        // yet" for a key that was being queried on every claim — the one
        // surface an operator has for telling a dead delegation from a live
        // one, reporting the opposite of the truth.
        if (
          credential === null ||
          credential.state !== "active" ||
          vrclinkingSecretRefForRow(credential) !== secretRef
        ) {
          return;
        }

        await ctx.db.patch(credentialId, { lastConsultedAt: now });
      }),
    );
  },
});

/** Record that a delegation actually produced the match. */
export const recordCredentialUse = internalMutation({
  args: {
    credentialId: v.id("communityVrclinkingCredentials"),
    // The reference this attestation was actually obtained with. An owner can
    // revoke or repoint the delegation while the adapter is answering, and a
    // verdict from the superseded key must not be accepted on the new one's
    // behalf — nor stamp `lastUsedAt` as though the new key had answered.
    secretRef: v.string(),
    resultSummary: v.string(),
  },
  handler: async (ctx, args) => {
    const credential = await ctx.db.get(args.credentialId);

    // Compared against the derived reference, matching what selection sent.
    // Reading the stored string here would reject any row registered before the
    // ARN form was retired, which is exactly the population deriving on read
    // exists to keep working.
    if (
      credential === null ||
      credential.state !== "active" ||
      vrclinkingSecretRefForRow(credential) !== args.secretRef
    ) {
      return { accepted: false };
    }

    // The delegation is only as good as the delegator's current control of the
    // guild, which the selection checked and which can also lapse inside this
    // window.
    const proof = await getActiveControlProof(
      ctx.db,
      credential.delegatedByUserId,
      "discord_guild",
      credential.guildId,
    );
    const now = Date.now();

    if (proof === null || (proof.revalidateAfter !== undefined && proof.revalidateAfter <= now)) {
      return { accepted: false };
    }

    await ctx.db.patch(args.credentialId, {
      lastRotatedAt: now,
      lastConsultedAt: now,
      lastUsedAt: now,
      lastResultSummary: args.resultSummary.slice(0, 300),
      updatedAt: now,
    });

    return { accepted: true };
  },
});
