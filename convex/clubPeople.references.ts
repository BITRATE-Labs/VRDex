import { resolveStoredClubAuthority } from "./_clubAccess";
import { clubOperationRequirement } from "./_clubOperationPolicy";
import { policyOperation } from "./_clubOperations";
import type { PeopleReferenceSource } from "./_clubPeople";
import { readRequirement } from "./_clubProviderReads";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { referenceCheckAt, referenceExpiresAt, scope, sourceTargets, type Ctx } from "./clubPeople.sources";
import { v } from "convex/values";

async function providerSourceAccess(ctx: Ctx, source: PeopleReferenceSource, permissions: readonly string[]) {
  if (permissions.includes("*")) return true;
  if (source.kind === "audit") return permissions.includes("group-audit-view");
  if (source.kind === "read") {
    const read = await ctx.db.get(source.requestId);
    return !!read && readRequirement(read.params.kind).grants.every((grant) => permissions.includes(grant));
  }
  if (source.kind === "operation") {
    const operation = await ctx.db.get(source.operationId);
    return (
      !!operation &&
      clubOperationRequirement(policyOperation(operation.payload, "unknown")).providerPermissions.every((grant) =>
        permissions.includes(grant),
      )
    );
  }
  const view = await ctx.db.get(source.viewId);
  return (
    view?.source.kind === "invitation_review" &&
    (view.source.destination.kind !== "group" || permissions.includes("group-invites-manage"))
  );
}

export async function validReferences(
  ctx: Ctx,
  person: Doc<"clubPeople">,
  forWork: boolean,
  providerPermissions?: readonly string[],
): Promise<boolean | null> {
  const integration = await ctx.db.get(person.integrationId);
  if (!integration?.communityProfileId) return false;
  try {
    await scope(ctx, integration.communityProfileId, integration._id, person.epochStartedAt);
  } catch {
    return false;
  }
  // A truncated scan proves neither authority nor absence; the sweeper prunes references independently.
  const refs = await ctx.db
    .query("clubPeopleReferences")
    .withIndex("by_person_key", (q) => q.eq("personId", person._id))
    .take(101);
  for (const ref of refs.slice(0, 100)) {
    if (referenceExpiresAt(ref) <= Date.now()) continue;
    try {
      const actor = ref.subject
        ? await resolveStoredClubAuthority(
            ctx.db,
            integration.communityProfileId,
            ref.subject,
            ref.adminModeActivationId,
          )
        : null;
      const entries = await sourceTargets(ctx, integration, actor, ref.source, Date.now());
      if (
        entries.some((target) => target.userId === person.userId && (!forWork || target.canLookup)) &&
        (providerPermissions === undefined || (await providerSourceAccess(ctx, ref.source, providerPermissions)))
      )
        return true;
    } catch {
      /* Removed sources and revoked permissions cannot authorize work. */
    }
  }
  return refs.length > 100 ? null : false;
}

async function sweepReference(ctx: MutationCtx, ref: Doc<"clubPeopleReferences">, now: number) {
  const expiresAt = referenceExpiresAt(ref);
  const person = await ctx.db.get(ref.personId);
  const integration = person && (await ctx.db.get(person.integrationId));
  let valid = false;
  if (expiresAt > now && integration?.communityProfileId && person) {
    try {
      await scope(ctx, integration.communityProfileId, integration._id, person.epochStartedAt);
      const actor = ref.subject
        ? await resolveStoredClubAuthority(
            ctx.db,
            integration.communityProfileId,
            ref.subject,
            ref.adminModeActivationId,
          )
        : null;
      valid = (await sourceTargets(ctx, integration, actor, ref.source, now)).some(
        (target) => target.userId === person.userId,
      );
    } catch {
      /* Expired source or authority. */
    }
  }
  if (!valid) await ctx.db.delete(ref._id);
  else await ctx.db.patch(ref._id, { expiresAt, checkAt: referenceCheckAt(ref.source, expiresAt, now) });
}

export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    const views = await ctx.db
      .query("clubPeopleViews")
      .withIndex("by_expiresAt", (q) => q.lte("expiresAt", now))
      .take(100);
    for (const view of views) await ctx.db.delete(view._id);
    const refs = await ctx.db
      .query("clubPeopleReferences")
      .withIndex("by_checkAt", (q) => q.lte("checkAt", now))
      .take(50);
    for (const ref of refs) await sweepReference(ctx, ref, now);
    const people = await ctx.db
      .query("clubPeople")
      .withIndex("by_checkAt", (q) => q.lte("checkAt", now))
      .take(10);
    for (const person of people) {
      if ((await validReferences(ctx, person, false)) === false) await ctx.db.delete(person._id);
      else await ctx.db.patch(person._id, { checkAt: now + 60 * 60_000 });
    }
    if (views.length === 100 || refs.length === 50 || people.length === 10)
      await ctx.scheduler.runAfter(0, internal.clubPeople.sweep, {});
    return null;
  },
});
