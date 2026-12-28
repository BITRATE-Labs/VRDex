import { PEOPLE_DAY_MS, PEOPLE_VIEW_MS, validPersonName } from "./_clubPeople";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { readCollectionSubject } from "./_groupObservationPolicy";
import {
  epoch,
  referenceCheckAt,
  sourceTargets,
  type Integration,
  type Subject,
  type Target,
} from "./clubPeople.sources";

export type Person = Doc<"clubPeople">;

async function freshUntil(ctx: MutationCtx, target: Target, now: number) {
  const publicCache = await ctx.db
    .query("profileLinkDestinations")
    .withIndex("by_key", (q) => q.eq("key", `vrchat_user:${target.userId}`))
    .unique();
  const publicFreshUntil =
    publicCache?.status === "resolved" &&
    publicCache.entityId?.toLowerCase() === target.userId &&
    validPersonName(publicCache.name) &&
    publicCache.observedAt !== undefined &&
    publicCache.observedAt <= now
      ? publicCache.observedAt + PEOPLE_DAY_MS
      : 0;
  return publicFreshUntil;
}

async function ensurePerson(
  ctx: MutationCtx,
  integration: Integration,
  target: Target,
  subject: Subject | undefined,
  publicFreshUntil: number,
  now: number,
) {
  let person = await ctx.db
    .query("clubPeople")
    .withIndex("by_scope_user", (q) =>
      q.eq("integrationId", integration._id).eq("epochStartedAt", epoch(integration)).eq("userId", target.userId),
    )
    .unique();
  if (!person) {
    const id = await ctx.db.insert("clubPeople", {
      integrationId: integration._id,
      epochStartedAt: epoch(integration),
      userId: target.userId,
      collectorAccountId: integration.assignedCollectorAccountId!,
      status: publicFreshUntil > now ? "resolved" : "pending",
      retryAt: publicFreshUntil,
      failures: 0,
      priority: subject ? 0 : 1,
      interestUntil: subject ? now + PEOPLE_VIEW_MS : 0,
      ...(target.canLookup && publicFreshUntil <= now ? { dueAt: now } : {}),
      checkAt: now + 60 * 60_000,
    });
    person = (await ctx.db.get(id))!;
  } else await refreshPerson(ctx, integration, target, person, publicFreshUntil, now);
  if (subject) await ctx.db.patch(person._id, { priority: 0, interestUntil: now + PEOPLE_VIEW_MS });
  return person;
}

async function refreshPerson(
  ctx: MutationCtx,
  integration: Integration,
  target: Target,
  person: Person,
  publicFreshUntil: number,
  now: number,
) {
  if (person.collectorAccountId !== integration.assignedCollectorAccountId) {
    await ctx.db.patch(person._id, {
      collectorAccountId: integration.assignedCollectorAccountId!,
      lease: undefined,
      dueAt: target.canLookup && publicFreshUntil <= now ? Math.max(now, person.retryAt) : undefined,
    });
  } else if (publicFreshUntil > now && !person.lease) {
    await ctx.db.patch(person._id, { dueAt: undefined, retryAt: Math.max(person.retryAt, publicFreshUntil) });
  } else if (target.canLookup && !person.lease && person.retryAt <= now && person.dueAt === undefined) {
    await ctx.db.patch(person._id, { dueAt: now, collectorAccountId: integration.assignedCollectorAccountId! });
  }
}

async function saveReference(
  ctx: MutationCtx,
  integration: Integration,
  target: Target,
  person: Person,
  subject: Subject | undefined,
  adminModeActivationId: Id<"adminModeActivations"> | undefined,
  now: number,
) {
  const sourceKey = JSON.stringify([
    target.source,
    subject?.tokenIdentifier ?? null,
    ...(adminModeActivationId ? [adminModeActivationId] : []),
  ]);
  const prior = await ctx.db
    .query("clubPeopleReferences")
    .withIndex("by_person_key", (q) => q.eq("personId", person._id).eq("sourceKey", sourceKey))
    .unique();
  const data = { expiresAt: target.expiresAt, checkAt: referenceCheckAt(target.source, target.expiresAt, now) };
  if (prior) await ctx.db.patch(prior._id, data);
  else
    await ctx.db.insert("clubPeopleReferences", {
      ...data,
      personId: person._id,
      integrationId: integration._id,
      source: target.source,
      sourceKey,
      ...(subject ? { subject } : {}),
      adminModeActivationId,
    });
}

export async function admit(
  ctx: MutationCtx,
  integration: Integration,
  target: Target,
  subject?: Subject,
  adminModeActivationId?: Id<"adminModeActivations">,
) {
  const now = Date.now();
  if (target.source.kind === "audit" && subject) {
    if (process.env.VRDEX_PEOPLE_RESOLUTION_ENABLED !== "true") return;
    target = { ...target, expiresAt: Math.min(target.expiresAt, now + 30 * PEOPLE_DAY_MS) };
  }
  const publicFreshUntil = await freshUntil(ctx, target, now);
  const person = await ensurePerson(ctx, integration, target, subject, publicFreshUntil, now);
  await saveReference(ctx, integration, target, person, subject, adminModeActivationId, now);
  if (
    target.canLookup &&
    publicFreshUntil <= now &&
    person.retryAt <= now &&
    process.env.VRDEX_PEOPLE_RESOLUTION_ENABLED === "true" &&
    (!integration.providerAuthority || integration.providerAuthority.authority.observedAt < now - 60_000)
  ) {
    await ctx.db.patch(integration._id, { nextPollAt: Math.min(integration.nextPollAt ?? now, now) });
  }
}

export async function admitVerifiedAudit(
  ctx: MutationCtx,
  integration: Integration,
  eventId: Id<"communityMembershipEvents">,
) {
  if (process.env.VRDEX_PEOPLE_RESOLUTION_ENABLED !== "true") return;
  if (!integration.assignedCollectorAccountId || readCollectionSubject(integration).kind !== "managed") return;
  for (const target of await sourceTargets(ctx, integration, null, { kind: "audit", eventId }, Date.now()))
    await admit(ctx, integration, target);
}
