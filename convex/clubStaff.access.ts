import { activeClubRoles, assignableRoleIdsFor, resolveBrowserClubAuthority, type ClubActor } from "./_clubAccess";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { v } from "convex/values";

export const base = { communitySlug: v.string() };

export async function activeStaffAssignments(ctx: QueryCtx | MutationCtx, communityProfileId: Id<"profiles">) {
  return ctx.db
    .query("communityAuthorities")
    .withIndex("by_communityProfileId_state", (q) =>
      q.eq("communityProfileId", communityProfileId).eq("state", "active"),
    )
    .take(501);
}

export async function context(ctx: QueryCtx | MutationCtx, slug: string) {
  const community = await ctx.db
    .query("profiles")
    .withIndex("by_slug", (q) => q.eq("slug", slug.trim().toLowerCase()))
    .unique();
  if (!community || community.profileType !== "community") throw new Error("Club not found.");
  const authority = await resolveBrowserClubAuthority(ctx, community._id);
  return { community, ...authority };
}

export function owner(actor: ClubActor) {
  if (actor.kind !== "owner") throw new Error("Only the club owner can change this setting.");
}

export async function log(
  ctx: MutationCtx,
  communityProfileId: Id<"profiles">,
  actor: ClubActor,
  action: string,
  details: string | Record<string, string | string[] | null>,
) {
  if (!actor.subject) throw new Error("A signed-in user is required.");
  await ctx.db.insert("communityActionLog", {
    communityProfileId,
    actorSubject: actor.subject,
    action,
    details: typeof details === "string" ? { targetId: details } : details,
    createdAt: Date.now(),
  });
}

export async function roleSet(
  ctx: QueryCtx | MutationCtx,
  communityProfileId: Id<"profiles">,
  ids: Id<"communityRoles">[],
) {
  if (ids.length > 100 || new Set(ids).size !== ids.length) throw new Error("Invalid role selection.");
  const roles = await activeClubRoles(ctx.db, communityProfileId);
  if (ids.some((id) => !roles.some((r) => r._id === id))) throw new Error("Invalid role selection.");
  return roles;
}

export function canGrant(actor: ClubActor, roles: Doc<"communityRoles">[], ids: Id<"communityRoles">[]) {
  const allowed = assignableRoleIdsFor(actor, roles);
  return (
    actor.kind === "owner" || (actor.permissions.includes("manage_staff") && ids.every((id) => allowed.includes(id)))
  );
}
