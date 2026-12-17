import { activeClubRoles, readClubVisibility } from "./_clubAccess";
import {
  ASSIGNABLE_CLUB_PERMISSIONS,
  CLUB_CATEGORIES,
  CLUB_PERMISSIONS,
  categoryVisibility,
  clubAudience,
  clubCategory,
  clubPermission,
  type ClubCategory,
} from "./_clubModel";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, type MutationCtx } from "./_generated/server";
import { saveManagedPublicationChoice } from "./_groupObservationPolicy";
import { activeStaffAssignments, base, context, log, owner, roleSet } from "./clubStaff.access";
import { type ObjectType, v } from "convex/values";

export const seedPresetRoles = mutation({
  args: base,
  returns: v.null(),
  handler: async (ctx, args) => {
    const { community, actor } = await context(ctx, args.communitySlug);
    owner(actor);
    if ((await activeClubRoles(ctx.db, community._id)).length) return null;
    // Deleted presets must not reappear when the owner intentionally removes every role.
    const existing = await ctx.db
      .query("communityRoles")
      .withIndex("by_communityProfileId_state", (q) => q.eq("communityProfileId", community._id).eq("state", "deleted"))
      .first();
    if (existing) return null;
    for (const [presetKey, label, permissions] of [
      ["admin", "Admin", ASSIGNABLE_CLUB_PERMISSIONS],
      [
        "moderator",
        "Moderator",
        [
          "approve_join_requests",
          "view_members",
          "invite_group_members",
          "assign_vrchat_roles",
          "remove_group_members",
          "manage_bans",
        ],
      ],
      [
        "event_staff",
        "Event Staff",
        ["manage_events", "manage_event_media", "view_event_operations", "publish_posts", "manage_instances"],
      ],
    ] as const) {
      await ctx.db.insert("communityRoles", {
        communityProfileId: community._id,
        key: presetKey,
        label,
        permissions: [...permissions],
        assignableRoleIds: [],
        presetKey,
        state: "active",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    }
    await log(ctx, community._id, actor, "roles_seeded", "Admin, Moderator, Event Staff");
    return null;
  },
});

const saveRoleArgs = {
  ...base,
  roleId: v.optional(v.id("communityRoles")),
  expectedUpdatedAt: v.optional(v.number()),
  label: v.string(),
  description: v.optional(v.string()),
  permissions: v.array(clubPermission),
  assignableRoleIds: v.array(v.id("communityRoles")),
};

type RoleArgs = ObjectType<typeof saveRoleArgs>;

function validatedLabel(args: RoleArgs) {
  const label = args.label.trim();
  if (
    !label ||
    label.length > 80 ||
    (args.description?.length ?? 0) > 500 ||
    args.permissions.length > CLUB_PERMISSIONS.length
  )
    throw new Error("Invalid role details.");
  return label;
}

function validatedRole(args: RoleArgs, roles: Doc<"communityRoles">[]) {
  const existingRole = args.roleId ? roles.find((role) => role._id === args.roleId) : null;
  if (existingRole && args.expectedUpdatedAt !== existingRole.updatedAt) throw new Error("Refresh to continue.");
  if (
    args.permissions.some(
      (permission) =>
        !ASSIGNABLE_CLUB_PERMISSIONS.includes(permission) &&
        !(permission === "edit_community_profile" && existingRole?.permissions.includes(permission)),
    )
  )
    throw new Error("Invalid role details.");
  if (args.roleId && (!roles.some((r) => r._id === args.roleId) || args.assignableRoleIds.includes(args.roleId)))
    throw new Error("Invalid role selection.");
  if (!args.roleId && roles.length >= 100) throw new Error("A club can have at most 100 roles.");
  return existingRole;
}

export const saveRole = mutation({
  args: saveRoleArgs,
  returns: v.id("communityRoles"),
  handler: async (ctx, args) => {
    const { community, actor } = await context(ctx, args.communitySlug);
    owner(actor);
    const label = validatedLabel(args);
    const roles = await roleSet(ctx, community._id, args.assignableRoleIds);
    const existingRole = validatedRole(args, roles);
    const fields = {
      label,
      description: args.description?.trim(),
      permissions: [
        ...new Set([
          ...args.permissions,
          ...(existingRole?.permissions.includes("edit_community_profile") ? ["edit_community_profile" as const] : []),
        ]),
      ],
      assignableRoleIds: args.assignableRoleIds,
      updatedAt: existingRole ? Math.max(Date.now(), existingRole.updatedAt + 1) : Date.now(),
    };
    let id = args.roleId;
    if (id) await ctx.db.patch(id, fields);
    else
      id = await ctx.db.insert("communityRoles", {
        ...fields,
        communityProfileId: community._id,
        key: crypto.randomUUID(),
        state: "active",
        createdAt: Date.now(),
      });
    await log(ctx, community._id, actor, args.roleId ? "role_updated" : "role_created", id);
    return id;
  },
});

async function removeRoleVisibility(ctx: MutationCtx, community: Doc<"profiles">, roleId: Id<"communityRoles">) {
  const visibility = await readClubVisibility(ctx.db, community._id);
  const changed: ClubCategory[] = [];
  let visibilityChanged = false;
  for (const category of CLUB_CATEGORIES) {
    const setting = visibility[category];
    if (setting.staffRoleIds?.includes(roleId)) {
      visibilityChanged = true;
      setting.staffRoleIds = setting.staffRoleIds.filter((id) => id !== roleId);
      if (!setting.staffRoleIds.length) {
        setting.audience = "owner";
        setting.staffRoleIds = null;
        changed.push(category);
      }
    }
  }
  const saved = await ctx.db
    .query("communityDataVisibility")
    .withIndex("by_communityProfileId", (q) => q.eq("communityProfileId", community._id))
    .unique();
  if (saved)
    await ctx.db.patch(saved._id, {
      categories: visibility,
      updatedAt: Date.now(),
    });
  if (saved && visibilityChanged) await saveManagedPublicationChoice(ctx, community._id);
  return changed;
}

export const deleteRole = mutation({
  args: { ...base, roleId: v.id("communityRoles"), expectedUpdatedAt: v.number() },
  returns: v.array(clubCategory),
  handler: async (ctx, args) => {
    const { community, actor } = await context(ctx, args.communitySlug);
    owner(actor);
    const roles = await roleSet(ctx, community._id, [args.roleId]);
    const deletingRole = roles.find((role) => role._id === args.roleId)!;
    if (args.expectedUpdatedAt !== deletingRole.updatedAt) throw new Error("Refresh to continue.");
    const rows = await activeStaffAssignments(ctx, community._id);
    if (rows.length > 500) throw new Error("Staff list requires pagination.");
    for (const row of rows)
      if (row.roleId === args.roleId)
        await ctx.db.patch(row._id, {
          state: "revoked",
          revokedAt: Date.now(),
          revokedBySubject: actor.subject,
          updatedAt: Date.now(),
        });
    for (const role of roles)
      if (role.assignableRoleIds.includes(args.roleId))
        await ctx.db.patch(role._id, {
          assignableRoleIds: role.assignableRoleIds.filter((id) => id !== args.roleId),
          updatedAt: Math.max(Date.now(), role.updatedAt + 1),
        });
    const changed = await removeRoleVisibility(ctx, community, args.roleId);
    await ctx.db.patch(args.roleId, {
      state: "deleted",
      updatedAt: Date.now(),
    });
    await log(ctx, community._id, actor, "role_deleted", {
      roleId: args.roleId,
      changedCategories: changed,
    });
    return changed;
  },
});

export const setCategoryVisibility = mutation({
  args: {
    ...base,
    category: clubCategory,
    audience: clubAudience,
    staffRoleIds: v.union(v.null(), v.array(v.id("communityRoles"))),
    expected: categoryVisibility,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { community, actor } = await context(ctx, args.communitySlug);
    owner(actor);
    if (args.category === "individual_membership_history" && args.audience === "public")
      throw new Error("Individual membership history cannot be public.");
    const categories = await readClubVisibility(ctx.db, community._id);
    const current = categories[args.category];
    if (
      current.audience !== args.expected.audience ||
      JSON.stringify(current.staffRoleIds) !== JSON.stringify(args.expected.staffRoleIds)
    )
      throw new Error("Refresh to continue.");
    if (args.staffRoleIds !== null) {
      if (!args.staffRoleIds.length) throw new Error("Choose at least one role.");
      await roleSet(ctx, community._id, args.staffRoleIds);
    }
    categories[args.category] = {
      audience: args.audience,
      staffRoleIds: args.audience === "staff" ? args.staffRoleIds : null,
    };
    const saved = await ctx.db
      .query("communityDataVisibility")
      .withIndex("by_communityProfileId", (q) => q.eq("communityProfileId", community._id))
      .unique();
    if (saved) await ctx.db.patch(saved._id, { categories, updatedAt: Date.now() });
    else
      await ctx.db.insert("communityDataVisibility", {
        communityProfileId: community._id,
        categories,
        updatedAt: Date.now(),
      });
    if (args.category === "group_size" && args.audience === "public") {
      const links = await ctx.db
        .query("profileExternalLinks")
        .withIndex("by_profileId_assetType_state", (q) =>
          q.eq("profileId", community._id).eq("assetType", "vrchat_group").eq("state", "active"),
        )
        .take(100);
      const primary = links.find((link) => link.linkRole === "primary");
      if (primary) await ctx.db.patch(primary._id, { nextMemberPollAt: undefined });
    }
    await saveManagedPublicationChoice(ctx, community._id);
    await log(ctx, community._id, actor, "visibility_changed", {
      category: args.category,
      audience: categories[args.category].audience,
      staffRoleIds: categories[args.category].staffRoleIds,
    });
    return null;
  },
});
