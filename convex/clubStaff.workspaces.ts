import { activeBrowserSessionSubjectOrNull } from "./_browserSessionAuthority";
import { activeClubRoles, canReadCategory, readClubVisibility, type ClubActor } from "./_clubAccess";
import {
  CLUB_CATEGORIES,
  CLUB_PERMISSIONS,
  clubCategory,
  clubPermission,
  clubSubject,
  clubVisibility,
} from "./_clubModel";
import { connectorsEnabled } from "./_eventConnectors";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { readManagedIntegration } from "./_groupObservationPolicy";
import { getActiveProfileOwner } from "./_profileOwnership";
import { activeStaffAssignments, base, context } from "./clubStaff.access";
import schema from "./schema";
import { v } from "convex/values";

type StaffSession = NonNullable<Awaited<ReturnType<typeof activeBrowserSessionSubjectOrNull>>>;

async function assignedCommunities(ctx: QueryCtx, session: StaffSession) {
  const communityIds: Id<"profiles">[] = [];
  let afterCommunity: Id<"profiles"> | undefined;
  let hasMore = false;
  // Seek one distinct community at a time. Multiple roles in an earlier
  // club must not consume the discovery limit for later clubs.
  while (true) {
    const row = await ctx.db
      .query("communityAuthorities")
      .withIndex("by_subjectTokenIdentifier_state_communityProfileId", (q) => {
        const prefix = q.eq("subjectTokenIdentifier", session.subject.tokenIdentifier).eq("state", "active");
        return afterCommunity ? prefix.gt("communityProfileId", afterCommunity) : prefix;
      })
      .first();
    if (!row) break;
    if (communityIds.length === 100) {
      hasMore = true;
      break;
    }
    communityIds.push(row.communityProfileId);
    afterCommunity = row.communityProfileId;
  }
  return { communityIds, hasMore };
}

async function staffAccessForDiscovery(ctx: QueryCtx, session: StaffSession, communityProfileId: Id<"profiles">) {
  let discoveryReads = 0;
  // Reuse the indexed subject assignment range instead of resolving every
  // club through its full role and authority collections again.
  const owner = await getActiveProfileOwner(ctx.db, communityProfileId);
  if (owner?.userId === session.userId) return { access: false, discoveryReads };
  const assignments = await ctx.db
    .query("communityAuthorities")
    .withIndex("by_subjectTokenIdentifier_state_communityProfileId", (q) =>
      q
        .eq("subjectTokenIdentifier", session.subject.tokenIdentifier)
        .eq("state", "active")
        .eq("communityProfileId", communityProfileId),
    )
    .take(101);
  discoveryReads += assignments.length;
  const canonical = assignments.filter(
    (row) => row.subject.subject === session.subject.subject && row.subject.issuer === session.subject.issuer,
  );
  const legacyGrant = canonical.some(
    (row) =>
      !row.roleId &&
      row.capabilities?.some(
        (permission) =>
          permission === "manage_profile" || CLUB_PERMISSIONS.includes(permission as (typeof CLUB_PERMISSIONS)[number]),
      ),
  );
  let assignedActiveRole = false;
  for (const roleId of legacyGrant ? [] : new Set(canonical.flatMap((row) => (row.roleId ? [row.roleId] : [])))) {
    discoveryReads++;
    const role = await ctx.db.get(roleId);
    if (role?.communityProfileId === communityProfileId && role.state === "active") {
      assignedActiveRole = true;
      break;
    }
  }
  return { access: legacyGrant || assignedActiveRole, discoveryReads };
}

export const listStaffWorkspaces = query({
  args: {},
  returns: v.object({
    workspaces: v.array(v.object({ slug: v.string(), displayName: v.string() })),
    hasMore: v.boolean(),
  }),
  handler: async (ctx) => {
    const session = await activeBrowserSessionSubjectOrNull(ctx);
    if (!session) return { workspaces: [], hasMore: false };
    let { communityIds, hasMore } = await assignedCommunities(ctx, session);
    const workspaces: Array<{ slug: string; displayName: string }> = [];
    let discoveryReads = 0;
    for (const communityProfileId of communityIds) {
      // Reserve room for the next bounded club scan. An unusually large set of
      // invalid assignments yields a partial result instead of exhausting a query.
      if (discoveryReads >= 2_000) {
        hasMore = true;
        break;
      }
      const result = await staffAccessForDiscovery(ctx, session, communityProfileId);
      discoveryReads += result.discoveryReads;
      if (!result.access) continue;
      const community = await ctx.db.get(communityProfileId);
      if (community?.profileType !== "community" || !community.slug) continue;
      workspaces.push({
        slug: community.slug,
        displayName: community.displayName,
      });
    }
    workspaces.sort((a, b) => a.displayName.localeCompare(b.displayName) || a.slug.localeCompare(b.slug));
    return { workspaces, hasMore };
  },
});

const roleDoc = v.object({
  ...schema.tables.communityRoles.validator.fields,
  _id: v.id("communityRoles"),
  _creationTime: v.number(),
});

const assignmentDoc = v.object({
  ...schema.tables.communityAuthorities.validator.fields,
  _id: v.id("communityAuthorities"),
  _creationTime: v.number(),
});

const actionDoc = v.object({
  ...schema.tables.communityActionLog.validator.fields,
  _id: v.id("communityActionLog"),
  _creationTime: v.number(),
});

const integrationDoc = v.object({
  ...schema.tables.communityVrchatIntegrations.validator.fields,
  _id: v.id("communityVrchatIntegrations"),
  _creationTime: v.number(),
  collector: v.union(
    v.null(),
    v.object({
      vrchatUserId: v.string(),
      accountAlias: v.string(),
      state: v.string(),
    }),
  ),
});

const workspaceReturn = v.union(
  v.null(),
  v.object({
    community: v.object({
      _id: v.id("profiles"),
      slug: v.string(),
      displayName: v.string(),
    }),
    actor: v.object({
      kind: v.union(v.literal("owner"), v.literal("staff"), v.literal("none")),
      subject: v.optional(clubSubject),
      roleIds: v.array(v.id("communityRoles")),
      permissions: v.array(clubPermission),
    }),
    roles: v.array(roleDoc),
    assignments: v.array(assignmentDoc),
    hasMoreAssignments: v.boolean(),
    actionLog: v.array(actionDoc),
    visibility: v.union(v.null(), clubVisibility),
    integration: v.union(v.null(), integrationDoc),
    connectionState: v.union(v.null(), v.string()),
    readableCategories: v.array(clubCategory),
    eventConnectorsEnabled: v.optional(v.boolean()),
    worldDisplaysEnabled: v.optional(v.boolean()),
  }),
);

async function workspaceIntegration(ctx: QueryCtx, community: Doc<"profiles">, actor: ClubActor) {
  const connection = await readManagedIntegration(ctx.db, community._id);
  const collector = connection?.assignedCollectorAccountId
    ? await ctx.db.get(connection.assignedCollectorAccountId)
    : null;
  const integration =
    (actor.kind === "owner" || actor.permissions.includes("manage_integrations")) && connection
      ? {
          ...connection,
          collector: collector
            ? {
                vrchatUserId: collector.vrchatUserId,
                accountAlias: collector.accountAlias,
                state: collector.state,
              }
            : null,
        }
      : null;
  return { connection, integration };
}

export const getWorkspace = query({
  args: base,
  returns: workspaceReturn,
  handler: async (ctx, args) => {
    const { community, actor } = await context(ctx, args.communitySlug);
    if (actor.kind === "none") return null;
    const roles = await activeClubRoles(ctx.db, community._id);
    const visibility = await readClubVisibility(ctx.db, community._id);
    const staffAccess = actor.kind === "owner" || actor.permissions.includes("manage_staff");
    const assignments = staffAccess ? await activeStaffAssignments(ctx, community._id) : [];
    const { connection, integration } = await workspaceIntegration(ctx, community, actor);
    return {
      community: {
        _id: community._id,
        slug: community.slug!,
        displayName: community.displayName,
      },
      actor,
      roles,
      assignments: assignments.slice(0, 500),
      hasMoreAssignments: assignments.length > 500,
      actionLog:
        actor.kind === "owner"
          ? await ctx.db
              .query("communityActionLog")
              .withIndex("by_communityProfileId_createdAt", (q) => q.eq("communityProfileId", community._id))
              .order("desc")
              .take(50)
          : [],
      visibility: actor.kind === "owner" ? visibility : null,
      integration,
      connectionState: connection?.state ?? null,
      readableCategories: CLUB_CATEGORIES.filter((c) => canReadCategory(actor, visibility, c)),
      eventConnectorsEnabled: connectorsEnabled(),
      ...((actor.kind === "owner" || actor.permissions.includes("manage_integrations")) &&
      !!(await ctx.db
        .query("worldDisplayConnections")
        .withIndex("by_community_enabled", (q) => q.eq("communityProfileId", community._id).eq("enabled", true))
        .first())
        ? { worldDisplaysEnabled: true }
        : {}),
    };
  },
});
