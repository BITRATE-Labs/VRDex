import { resolveBrowserClubAuthority, resolveClubActor } from "./_clubAccess";
import { normalizeRecipients } from "./_clubInvitations";
import { PEOPLE_VIEW_MS, peopleSource, personIdentity, type PeopleSource } from "./_clubPeople";
import type { Doc } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { membershipActivityIdentities } from "./_membershipActivityIdentity";
import { admit, type Person } from "./clubPeople.admission";
import { epoch, scope, type Integration, type Target, viewTargets } from "./clubPeople.sources";
import { type Infer, v } from "convex/values";

export { admitVerifiedAudit } from "./clubPeople.admission";
export { sweep } from "./clubPeople.references";
export { claim, recordResult, release } from "./clubPeople.jobs";

export const requestView = mutation({
  args: { communityProfileId: v.id("profiles"), source: peopleSource },
  returns: v.object({ viewId: v.id("clubPeopleViews"), expiresAt: v.number(), serverNow: v.number() }),
  handler: async (ctx, args) => {
    const { actor, adminModeActivationId } = await resolveBrowserClubAuthority(ctx, args.communityProfileId);
    if (!actor.subject || actor.kind === "none") throw new Error("Sign in required.");
    const integration = await scope(ctx, args.communityProfileId);
    const source: PeopleSource =
      args.source.kind === "invitation_review"
        ? { ...args.source, targetUserIds: normalizeRecipients(args.source.targetUserIds) }
        : args.source;
    await viewTargets(ctx, integration, actor, source);
    const sourceKey = source.kind === "invitation_review" ? "invitation_review" : JSON.stringify(source);
    const prior = await ctx.db
      .query("clubPeopleViews")
      .withIndex("by_actor_scope_key", (q) =>
        q
          .eq("subject.tokenIdentifier", actor.subject!.tokenIdentifier)
          .eq("integrationId", integration._id)
          .eq("sourceKey", sourceKey),
      )
      .unique();
    if (
      prior &&
      prior.expiresAt > Date.now() &&
      prior.epochStartedAt === epoch(integration) &&
      JSON.stringify(prior.source) === JSON.stringify(source)
    ) {
      for (const target of await viewTargets(ctx, integration, actor, source, prior._id))
        await admit(ctx, integration, target, actor.subject, adminModeActivationId);
      return { viewId: prior._id, expiresAt: prior.expiresAt, serverNow: Date.now() };
    }
    if (prior) await ctx.db.delete(prior._id);
    const expiresAt = Date.now() + PEOPLE_VIEW_MS;
    const viewId = await ctx.db.insert("clubPeopleViews", {
      communityProfileId: args.communityProfileId,
      integrationId: integration._id,
      epochStartedAt: epoch(integration),
      subject: actor.subject,
      source,
      sourceKey,
      expiresAt,
    });
    for (const target of await viewTargets(ctx, integration, actor, source, viewId))
      await admit(ctx, integration, target, actor.subject, adminModeActivationId);
    return { viewId, expiresAt, serverNow: Date.now() };
  },
});

function deduplicateTargets(entries: Target[]) {
  const unique = new Map<string, Target>();
  for (const target of entries) {
    const previous = unique.get(target.userId);
    const named =
      target.displayName && (!previous?.displayName || (target.observedAt ?? 0) > (previous.observedAt ?? 0))
        ? target
        : (previous ?? target);
    unique.set(target.userId, { ...named, canLookup: target.canLookup || !!previous?.canLookup });
  }
  return unique;
}

type PublicIdentities = Awaited<ReturnType<typeof membershipActivityIdentities>>;

type Identity = Infer<typeof personIdentity>;

function identityFor(
  userId: string,
  identity: NonNullable<ReturnType<PublicIdentities["get"]>>,
  cached: Person | null,
  target: Target,
): Identity {
  const { profileDisplayName, ...publicIdentity } = identity;
  const person: Infer<typeof personIdentity> = {
    userId,
    ...publicIdentity,
    status: cached?.status ?? "unavailable",
    ...(identity.displayName ? { source: "vrchat_public_cache" } : {}),
  };
  if (
    cached?.displayName &&
    cached.observedAt !== undefined &&
    cached.observedAt <= Date.now() &&
    (person.observedAt === undefined || cached.observedAt > person.observedAt)
  ) {
    person.displayName = cached.displayName;
    person.observedAt = cached.observedAt;
    person.source = "vrchat_private";
  }
  if (!person.displayName && target.displayName) {
    person.displayName = target.displayName;
    person.observedAt = target.observedAt;
    person.source = "recorded";
  }
  if (!person.displayName && profileDisplayName) {
    person.displayName = profileDisplayName;
    person.source = "vrdex_profile";
  }
  return person;
}

function lookupAvailable(account: Doc<"collectorAccounts"> | null, fleet: Doc<"collectorFleetSettings"> | null) {
  return (
    account?.state === "ready" &&
    !account.killSwitchEnabled &&
    !fleet?.killSwitchEnabled &&
    (account.cooldownUntil ?? 0) <= Date.now()
  );
}
function lookupStatus(
  person: Identity,
  target: Target,
  integration: Integration,
  account: Doc<"collectorAccounts"> | null,
  fleet: Doc<"collectorFleetSettings"> | null,
  cached: Person | null,
) {
  const runnable =
    process.env.VRDEX_PEOPLE_RESOLUTION_ENABLED === "true" &&
    target.canLookup &&
    lookupAvailable(account, fleet) &&
    (integration.backoffUntil ?? 0) <= Date.now() &&
    cached?.dueAt !== undefined;
  if (runnable) person.status = cached.retryAt <= Date.now() ? "pending" : "retry";
  else person.status = person.displayName ? "resolved" : "unavailable";
}

export const readView = query({
  args: { viewId: v.id("clubPeopleViews") },
  returns: v.object({ people: v.array(personIdentity), pendingCount: v.number(), expiresAt: v.number() }),
  handler: async (ctx, args) => {
    const view = await ctx.db.get(args.viewId);
    if (!view || view.expiresAt <= Date.now()) throw new Error("People view expired.");
    const actor = await resolveClubActor(ctx, view.communityProfileId);
    if (actor.kind === "none" || actor.subject?.tokenIdentifier !== view.subject.tokenIdentifier)
      throw new Error("People view unavailable.");
    const integration = await scope(ctx, view.communityProfileId, view.integrationId, view.epochStartedAt);
    const entries = await viewTargets(ctx, integration, actor, view.source, view._id);
    const unique = deduplicateTargets(entries);
    const publicIdentities = await membershipActivityIdentities(ctx, [...unique.keys()]);
    const people: Infer<typeof personIdentity>[] = [];
    const account = await ctx.db.get(integration.assignedCollectorAccountId!);
    const fleet = await ctx.db
      .query("collectorFleetSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique();
    for (const [userId, target] of unique) {
      const identity = publicIdentities.get(userId)!;
      const cached = await ctx.db
        .query("clubPeople")
        .withIndex("by_scope_user", (q) =>
          q.eq("integrationId", integration._id).eq("epochStartedAt", epoch(integration)).eq("userId", userId),
        )
        .unique();
      const person = identityFor(userId, identity, cached, target);
      lookupStatus(person, target, integration, account, fleet, cached);
      people.push(person);
    }
    return {
      people,
      pendingCount: people.filter((person) => person.status === "pending").length,
      expiresAt: view.expiresAt,
    };
  },
});
