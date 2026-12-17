import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import {
  subjectHasAnyCommunityCapability,
  subjectHasCommunityCapability,
  type AuthSubject,
} from "./_communityAuthority";
import { canManageEventMedia, hasEventManagementAccess } from "./_eventBroadcastAuthority";
import { getEventBySlug, validateEventSlug } from "./_eventSlugs";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, MutationCtx, QueryCtx } from "./_generated/server";
import { requireUser } from "./_identity";
import { userOwnsProfile } from "./_profileOwnership";
import { canReadProfile } from "./_profilePermissions";
import { getProfileBySlug, validateProfileSlug } from "./_profileSlugs";
import { getWorldBySlug, validateWorldSlug } from "./_worldSlugs";
import { getBrowserAdminMode } from "./adminMode";

export async function requireAuthenticatedSubject(ctx: MutationCtx | QueryCtx) {
  return (await requireActiveBrowserSessionSubject(ctx)).subject;
}

export async function getPublishedCommunityBySlug(
  db: DatabaseReader,
  slug: string | undefined,
): Promise<Doc<"profiles"> | undefined> {
  if (slug === undefined) {
    return undefined;
  }

  const validation = validateProfileSlug(slug);
  if (!validation.ok) {
    throw new Error("Community slug is invalid.");
  }

  const profile = await getProfileBySlug(db, validation.slug);

  if (profile === null || profile.profileType !== "community") {
    throw new Error("Community profile was not found.");
  }

  if (!canReadProfile("public", profile)) {
    throw new Error("Community profile must be published before events can be linked.");
  }

  return profile;
}

export async function getPublishedWorldBySlug(db: DatabaseReader, slug: string | undefined) {
  if (slug === undefined) {
    return undefined;
  }

  const validation = validateWorldSlug(slug);
  if (!validation.ok) {
    throw new Error("World slug is invalid.");
  }

  const world = await getWorldBySlug(db, validation.slug);

  if (world === null || world.publicationState !== "published") {
    throw new Error("World profile was not found or is not published.");
  }

  return world;
}

export async function getPublishedPersonBySlug(db: DatabaseReader, slug: string) {
  const validation = validateProfileSlug(slug);
  if (!validation.ok) {
    throw new Error(`Person profile slug "${slug}" is invalid.`);
  }

  const profile = await getProfileBySlug(db, validation.slug);

  if (profile === null || profile.profileType !== "person") {
    throw new Error(`Person profile "${slug}" was not found.`);
  }

  if (!canReadProfile("public", profile)) {
    throw new Error(`Person profile "${slug}" must be published before event association.`);
  }

  return profile;
}

export async function canUpdateEvent(
  db: DatabaseReader,
  event: Doc<"events">,
  subject: AuthSubject,
  userId?: Id<"users"> | null,
  adminMode = false,
): Promise<boolean> {
  return hasEventManagementAccess(db, event, subject, userId, adminMode, "manage_events");
}

async function canViewEventOperations(
  db: DatabaseReader,
  event: Doc<"events">,
  subject: AuthSubject,
  userId?: Id<"users"> | null,
  adminMode = false,
): Promise<boolean> {
  if (event.communityProfileId === undefined) {
    return false;
  }

  if (userId !== undefined && userId !== null && (await userOwnsProfile(db, event.communityProfileId, userId))) {
    return true;
  }

  return (
    adminMode ||
    subjectHasAnyCommunityCapability(db, event.communityProfileId, subject, [
      "view_event_operations",
      "manage_events",
      "manage_event_media",
    ])
  );
}

export async function canManageCommunityEvents(
  db: DatabaseReader,
  communityProfileId: Id<"profiles">,
  subject: AuthSubject,
  userId: Id<"users">,
  adminMode = false,
): Promise<boolean> {
  return (
    (await userOwnsProfile(db, communityProfileId, userId)) ||
    adminMode ||
    subjectHasCommunityCapability(db, communityProfileId, subject, "manage_events")
  );
}

export async function requireBrowserManagedCommunity(
  db: DatabaseReader,
  communitySlug: string | undefined,
  subject: AuthSubject,
  userId: Id<"users">,
  adminMode = false,
) {
  if (communitySlug === undefined) {
    throw new Error("Community slug is required for event creation.");
  }

  const community = await getPublishedCommunityBySlug(db, communitySlug);

  if (community === undefined || !(await canManageCommunityEvents(db, community._id, subject, userId, adminMode))) {
    throw new Error("You do not have permission to create events for this community.");
  }

  return community;
}

async function requireBrowserEvent(ctx: MutationCtx | QueryCtx, currentSlug: string) {
  const validation = validateEventSlug(currentSlug);

  if (!validation.ok) {
    throw new Error("Current event code is invalid.");
  }

  const event = await getEventBySlug(ctx.db, validation.slug);

  if (event === null) {
    throw new Error("Event was not found.");
  }

  const { userId } = await requireUser(ctx);
  return { event, slug: validation.slug, userId };
}

export async function getEditableEventBySlug(
  ctx: MutationCtx | QueryCtx,
  currentSlug: string,
  subject: AuthSubject,
): Promise<{ event: Doc<"events">; slug: string }> {
  const { event, slug, userId } = await requireBrowserEvent(ctx, currentSlug);
  if (!(await canUpdateEvent(ctx.db, event, subject, userId, Boolean(await getBrowserAdminMode(ctx, userId))))) {
    throw new Error("You do not have permission to update this event.");
  }

  return { event, slug };
}

export async function getMediaManageableEventBySlug(
  ctx: MutationCtx | QueryCtx,
  currentSlug: string,
  subject: AuthSubject,
): Promise<{ event: Doc<"events">; slug: string }> {
  const { event, slug, userId } = await requireBrowserEvent(ctx, currentSlug);
  if (!(await canManageEventMedia(ctx.db, event, subject, userId, Boolean(await getBrowserAdminMode(ctx, userId))))) {
    throw new Error("You do not have permission to control event media.");
  }

  return { event, slug };
}

export async function getOperationsReadableEventBySlug(
  ctx: QueryCtx,
  currentSlug: string,
  subject: AuthSubject,
): Promise<{ event: Doc<"events">; slug: string }> {
  const { event, slug, userId } = await requireBrowserEvent(ctx, currentSlug);
  if (
    !(await canViewEventOperations(ctx.db, event, subject, userId, Boolean(await getBrowserAdminMode(ctx, userId))))
  ) {
    throw new Error("You do not have permission to view event operations.");
  }

  return { event, slug };
}

export async function managedCommunitiesForBrowser(ctx: QueryCtx, options: { includeNonPublic?: boolean } = {}) {
  const { subject, user } = await requireActiveBrowserSessionSubject(ctx);
  const owners = await ctx.db
    .query("profileOwners")
    .withIndex("by_userId_state", (query) => query.eq("userId", user._id).eq("state", "active"))
    .take(101);
  if (owners.length > 100) throw new Error("Managed community inventory requires pagination.");
  const authorities = await managedCommunityAuthorities(ctx, subject);
  const roleByProfileId = new Map<Id<"profiles">, string>();
  for (const owner of owners) roleByProfileId.set(owner.profileId, "Owner");
  await includeManagedStaffRoles(ctx, subject, authorities, roleByProfileId);
  const profiles = await Promise.all([...roleByProfileId.keys()].map((profileId) => ctx.db.get(profileId)));

  return profiles
    .filter(
      (profile): profile is Doc<"profiles"> =>
        profile !== null &&
        profile.profileType === "community" &&
        (options.includeNonPublic === true || canReadProfile("public", profile)),
    )
    .map((profile) => ({
      profile,
      roleLabel: roleByProfileId.get(profile._id) ?? "Event staff",
    }))
    .sort((first, second) => first.profile.displayName.localeCompare(second.profile.displayName));
}

async function managedCommunityAuthorities(ctx: QueryCtx, subject: AuthSubject) {
  // Bound communities, not raw assignments: one club may have 100 roles.
  // Seek past each community key so duplicate assignments cannot crowd out
  // later clubs. Never silently return an incomplete inventory at the bound.
  const authorities: Doc<"communityAuthorities">[] = [];
  let afterCommunity: Id<"profiles"> | undefined;
  for (let communityCount = 0; ; communityCount++) {
    const next = await ctx.db
      .query("communityAuthorities")
      .withIndex("by_subjectTokenIdentifier_state_communityProfileId", (q) => {
        const prefix = q.eq("subjectTokenIdentifier", subject.tokenIdentifier).eq("state", "active");
        return afterCommunity ? prefix.gt("communityProfileId", afterCommunity) : prefix;
      })
      .first();
    if (!next) break;
    if (communityCount === 100) throw new Error("Managed community inventory requires pagination.");
    const assignments = await ctx.db
      .query("communityAuthorities")
      .withIndex("by_subjectTokenIdentifier_state_communityProfileId", (q) =>
        q
          .eq("subjectTokenIdentifier", subject.tokenIdentifier)
          .eq("state", "active")
          .eq("communityProfileId", next.communityProfileId),
      )
      .take(101);
    if (assignments.length > 100) throw new Error("Community authority assignments require pagination.");
    // At most 4,000 assignment reads plus 4,000 role reads, leaving room
    // for profile and event inventory reads in callers of this helper.
    if (authorities.length + assignments.length > 4000)
      throw new Error("Managed community inventory requires pagination.");
    authorities.push(...assignments);
    afterCommunity = next.communityProfileId;
  }
  return authorities;
}

async function includeManagedStaffRoles(
  ctx: QueryCtx,
  subject: AuthSubject,
  authorities: Doc<"communityAuthorities">[],
  roleByProfileId: Map<Id<"profiles">, string>,
) {
  for (const authority of authorities) {
    if (authority.subject.subject !== subject.subject || authority.subject.issuer !== subject.issuer) continue;
    const role = authority.roleId ? await ctx.db.get(authority.roleId) : null;
    const permissions = authority.roleId
      ? role?.state === "active" && role.communityProfileId === authority.communityProfileId
        ? role.permissions
        : []
      : (authority.capabilities ?? []);
    if (permissions.includes("manage_events") && !roleByProfileId.has(authority.communityProfileId)) {
      roleByProfileId.set(authority.communityProfileId, role?.label ?? authority.roleLabel ?? "Staff");
    }
  }
}
