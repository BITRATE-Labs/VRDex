import { activeBrowserSessionSubjectOrNull } from "./_browserSessionAuthority";
import { requireVerifiedActiveBrowserSession } from "./_claimSession";
import { activeClubRoles, resolveClubActor, resolveStoredClubAuthority, type ClubActor } from "./_clubAccess";
import { clubSubject } from "./_clubModel";
import { internal } from "./_generated/api";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { base, canGrant, context, log, roleSet } from "./clubStaff.access";
import { paginationOptsValidator } from "convex/server";
import { ConvexError, type Infer, v } from "convex/values";

export { listStaffWorkspaces, getWorkspace } from "./clubStaff.workspaces";
export { seedPresetRoles, saveRole, deleteRole, setCategoryVisibility } from "./clubStaff.roles";

function sameSubject(a: ClubActor["subject"], b: NonNullable<ClubActor["subject"]>) {
  return a?.tokenIdentifier === b.tokenIdentifier && a.subject === b.subject && a.issuer === b.issuer;
}

const staffInvitationView = v.object({
  _id: v.id("communityStaffInvitations"),
  roleIds: v.array(v.id("communityRoles")),
  createdAt: v.number(),
  expiresAt: v.number(),
  state: v.union(v.literal("pending"), v.literal("expired")),
  createdBySubject: clubSubject,
});

async function hash(token: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

const invitationTokenAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";

async function newInvitationToken(ctx: MutationCtx) {
  for (let attempt = 0; attempt < 5; attempt++) {
    // Each byte supplies six unbiased bits, for 60 bits across ten characters.
    const token = Array.from(crypto.getRandomValues(new Uint8Array(10)), (byte) =>
      invitationTokenAlphabet.charAt(byte & 63),
    ).join("");
    const tokenHash = await hash(token);
    const prior = await ctx.db
      .query("communityStaffInvitations")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
      .first();
    // Read and insertion share the mutation's transaction, including OCC retries.
    if (!prior) return { token, tokenHash };
  }
  throw new Error("Unable to create a unique staff invitation.");
}

const invalid = () => new Error("This invitation is no longer valid.");

async function invitation(ctx: QueryCtx | MutationCtx, slug: string, token: string) {
  if (!/^(?:[A-Za-z0-9_-]{10}|[a-f0-9]{64})$/.test(token)) return null;
  const tokenHash = await hash(token);
  const invite = await ctx.db
    .query("communityStaffInvitations")
    .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
    .unique();
  if (!invite || invite.state !== "pending" || invite.expiresAt <= Date.now()) return null;
  const community = await ctx.db.get(invite.communityProfileId);
  if (!community || community.profileType !== "community" || community.slug !== slug.trim().toLowerCase()) return null;
  const roles = await activeClubRoles(ctx.db, community._id);
  if (!invite.roleIds.length || invite.roleIds.some((id) => !roles.some((r) => r._id === id))) return null;
  const inviter = await resolveStoredClubAuthority(
    ctx.db,
    community._id,
    invite.createdBySubject,
    invite.adminModeActivationId,
    (await activeBrowserSessionSubjectOrNull(ctx))?.subject.issuer ?? process.env.CLERK_JWT_ISSUER_DOMAIN,
  );
  if (!canGrant(inviter, roles, invite.roleIds)) return null;
  return { invite, community, roles };
}

export const listStaffInvitations = query({
  args: { ...base, paginationOpts: paginationOptsValidator },
  returns: v.object({
    page: v.array(staffInvitationView),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const { community, actor } = await context(ctx, args.communitySlug);
    if (actor.kind !== "owner" && !actor.permissions.includes("manage_staff"))
      throw new Error("You do not have access to this action.");
    if (args.paginationOpts.numItems < 1 || args.paginationOpts.numItems > 100) throw new Error("Invalid page size.");
    const page = await ctx.db
      .query("communityStaffInvitations")
      .withIndex("by_communityProfileId_state", (q) => q.eq("communityProfileId", community._id).eq("state", "pending"))
      .order("desc")
      .paginate(args.paginationOpts);
    return {
      isDone: page.isDone,
      continueCursor: page.continueCursor,
      page: page.page.map(({ _id, roleIds, createdAt, expiresAt, createdBySubject }) => ({
        _id,
        roleIds,
        createdAt,
        expiresAt,
        createdBySubject,
        state: expiresAt <= Date.now() ? ("expired" as const) : ("pending" as const),
      })),
    };
  },
});

export const createStaffInvitation = mutation({
  args: { ...base, roleIds: v.array(v.id("communityRoles")) },
  returns: v.object({
    token: v.string(),
    invitationId: v.id("communityStaffInvitations"),
    expiresAt: v.number(),
  }),
  handler: async (ctx, args) => {
    const { community, actor, adminModeActivationId } = await context(ctx, args.communitySlug);
    const roles = await roleSet(ctx, community._id, args.roleIds);
    if (!args.roleIds.length || !canGrant(actor, roles, args.roleIds) || !actor.subject)
      throw new Error("You cannot invite these roles.");
    const { token, tokenHash } = await newInvitationToken(ctx);
    const createdAt = Date.now();
    const activation = adminModeActivationId ? await ctx.db.get(adminModeActivationId) : null;
    const expiresAt = Math.min(createdAt + 7 * 86400_000, activation?.expiresAt ?? Infinity);
    const invitationId = await ctx.db.insert("communityStaffInvitations", {
      communityProfileId: community._id,
      tokenHash,
      roleIds: args.roleIds,
      createdBySubject: actor.subject,
      adminModeActivationId,
      createdAt,
      expiresAt,
      state: "pending",
    });
    await log(ctx, community._id, actor, "invitation_created", invitationId);
    return { token, invitationId, expiresAt };
  },
});

export const revokeStaffInvitation = mutation({
  args: { ...base, invitationId: v.id("communityStaffInvitations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { community, actor } = await context(ctx, args.communitySlug);
    const row = await ctx.db.get(args.invitationId);
    if (!row || row.communityProfileId !== community._id) throw invalid();
    const roles = await activeClubRoles(ctx.db, community._id);
    if (
      actor.kind !== "owner" &&
      !sameSubject(actor.subject, row.createdBySubject) &&
      !canGrant(actor, roles, row.roleIds)
    )
      throw new Error("You cannot revoke this invitation.");
    if (row.state !== "pending") return null;
    await ctx.db.patch(row._id, {
      state: "revoked",
      revokedAt: Date.now(),
      revokedBySubject: actor.subject,
    });
    await log(ctx, community._id, actor, "invitation_revoked", row._id);
    return null;
  },
});

export const revokeAssignment = mutation({
  args: { ...base, assignmentId: v.id("communityAuthorities") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { community, actor } = await context(ctx, args.communitySlug);
    const row = await ctx.db.get(args.assignmentId);
    if (
      !row ||
      row.communityProfileId !== community._id ||
      row.subjectTokenIdentifier === actor.subject?.tokenIdentifier
    )
      throw new Error("You cannot revoke this assignment.");
    const roles = await activeClubRoles(ctx.db, community._id);
    if (actor.kind !== "owner" && (!row.roleId || !canGrant(actor, roles, [row.roleId])))
      throw new Error("You cannot revoke this assignment.");
    if (row.state === "revoked") return null;
    await ctx.db.patch(row._id, {
      state: "revoked",
      revokedAt: Date.now(),
      revokedBySubject: actor.subject,
      updatedAt: Date.now(),
    });
    await log(ctx, community._id, actor, "assignment_revoked", row._id);
    return null;
  },
});

const invitationArgs = { ...base, token: v.string() };

const invitationPreview = v.union(
  v.null(),
  v.object({
    community: v.object({ displayName: v.string(), slug: v.string() }),
    roles: v.array(v.object({ _id: v.id("communityRoles"), label: v.string() })),
    expiresAt: v.number(),
  }),
);

// Public actions reserve quota in a separate committed transaction. If the
// lookup or acceptance throws, malformed and unauthorized attempts still count.
export const reserveInvitationAttempt = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const session = await activeBrowserSessionSubjectOrNull(ctx);
    const key = session ? `user:${session.userId}` : "anonymous";
    const limit = session ? 30 : 60;
    const now = Date.now();
    const prior = await ctx.db
      .query("staffInvitationRateLimits")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (prior && prior.expiresAt > now && prior.attempts >= limit) {
      throw new ConvexError({
        code: "STAFF_INVITATION_RATE_LIMITED",
        retryAfterMs: prior.expiresAt - now,
      });
    }
    const next =
      prior && prior.expiresAt > now
        ? { attempts: prior.attempts + 1, expiresAt: prior.expiresAt }
        : { attempts: 1, expiresAt: now + 60_000 };
    if (prior) await ctx.db.patch(prior._id, next);
    else await ctx.db.insert("staffInvitationRateLimits", { key, ...next });
    return null;
  },
});

export const expireInvitationRateLimits = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("staffInvitationRateLimits")
      .withIndex("by_expiresAt", (q) => q.lte("expiresAt", Date.now()))
      .take(200);
    for (const row of rows) await ctx.db.delete(row._id);
    if (rows.length === 200) await ctx.scheduler.runAfter(0, internal.clubStaff.expireInvitationRateLimits, {});
    return null;
  },
});

export const getInvitation = action({
  args: invitationArgs,
  returns: invitationPreview,
  handler: async (ctx, args): Promise<Infer<typeof invitationPreview>> => {
    await ctx.runMutation(internal.clubStaff.reserveInvitationAttempt, {});
    return ctx.runQuery(internal.clubStaff.previewInvitation, args);
  },
});

export const previewInvitation = internalQuery({
  args: invitationArgs,
  returns: invitationPreview,
  handler: async (ctx, args) => {
    const found = await invitation(ctx, args.communitySlug, args.token);
    if (!found) return null;
    return {
      community: {
        displayName: found.community.displayName,
        slug: found.community.slug!,
      },
      roles: found.roles
        .filter((r) => found.invite.roleIds.includes(r._id))
        .map((r) => ({ _id: r._id, label: r.label })),
      expiresAt: found.invite.expiresAt,
    };
  },
});

export const acceptStaffInvitation = action({
  args: invitationArgs,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await ctx.runMutation(internal.clubStaff.reserveInvitationAttempt, {});
    return ctx.runMutation(internal.clubStaff.acceptInvitation, args);
  },
});

export const acceptInvitation = internalMutation({
  args: invitationArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const session = await requireVerifiedActiveBrowserSession(ctx);
    const found = await invitation(ctx, args.communitySlug, args.token);
    if (!found) throw invalid();
    const { invite, community } = found;
    const actor = await resolveClubActor(ctx, community._id);
    if (
      actor.kind === "owner" ||
      session.subject.tokenIdentifier === invite.createdBySubject.tokenIdentifier ||
      invite.roleIds.some((id) => actor.roleIds.includes(id))
    )
      throw invalid();
    const clubAssignments = await ctx.db
      .query("communityAuthorities")
      .withIndex("by_communityProfileId_state", (q) => q.eq("communityProfileId", community._id).eq("state", "active"))
      .take(501);
    if (clubAssignments.length + invite.roleIds.length > 500)
      throw new Error("Club assignment limit exceeded. Ask the owner to remove unused assignments.");
    const existingAssignments = await ctx.db
      .query("communityAuthorities")
      .withIndex("by_subjectTokenIdentifier_state_communityProfileId", (q) =>
        q
          .eq("subjectTokenIdentifier", session.subject.tokenIdentifier)
          .eq("state", "active")
          .eq("communityProfileId", community._id),
      )
      .take(101);
    if (existingAssignments.length + invite.roleIds.length > 100) throw new Error("Club assignment limit exceeded.");
    for (const roleId of invite.roleIds) {
      const id = await ctx.db.insert("communityAuthorities", {
        communityProfileId: community._id,
        subjectTokenIdentifier: session.subject.tokenIdentifier,
        subject: session.subject,
        roleId,
        state: "active",
        grantedAt: Date.now(),
        grantedBySubject: invite.createdBySubject,
        updatedAt: Date.now(),
      });
      await log(ctx, community._id, { ...actor, subject: session.subject }, "assignment_granted", id);
    }
    await ctx.db.patch(invite._id, {
      state: "accepted",
      acceptedBySubject: session.subject,
      acceptedAt: Date.now(),
    });
    await log(ctx, community._id, { ...actor, subject: session.subject }, "invitation_accepted", invite._id);
    return null;
  },
});
