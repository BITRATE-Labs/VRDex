import { convexTest } from "convex-test";
import { api } from "../../convex/_generated/api";
import { activeOwner, publishedCommunity } from "./_communityRecords";
import { schema } from "./_convexTestSchema";

export const staffModules = {
  "../../convex/clubStaff.ts": () => import("../../convex/clubStaff"),
  "../../convex/communityTelemetry.ts": () =>
    import("../../convex/communityTelemetry"),
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
};

const identity = (name: string) => ({
  subject: `user_${name}`,
  issuer: "https://club-test.clerk.accounts.dev",
  tokenIdentifier: `https://club-test.clerk.accounts.dev|user_${name}`,
});

export const verifiedIdentity = (subject: ReturnType<typeof identity>) => ({
  ...subject,
  email: `${subject.subject}@example.com`,
  emailVerified: true,
});

export async function setupClubStaff(modules: Record<string, () => Promise<unknown>>) {
  const t = convexTest({ schema, modules });
  const owner = identity("owner"),
    delegate = identity("delegate"),
    recipient = identity("recipient");
  const communityProfileId = await t.run(async (ctx) => {
    const ownerId = await ctx.db.insert("users", {
      clerkUserId: owner.subject,
    });
    for (const subject of [delegate, recipient])
      await ctx.db.insert("users", {
        clerkUserId: subject.subject,
        email: `${subject.subject}@example.com`,
      });
    const id = await ctx.db.insert(
      "profiles",
      publishedCommunity("test-club", "Test club", "test club", Date.now()),
    );
    await ctx.db.insert("profileOwners", activeOwner(id, ownerId, Date.now()));
    return id;
  });
  const ownerClient = t.withIdentity(owner);
  await ownerClient.mutation(api.clubStaff.seedPresetRoles, {
    communitySlug: "test-club",
  });
  const workspace = await ownerClient.query(api.clubStaff.getWorkspace, {
    communitySlug: "test-club",
  });
  const admin = workspace!.roles.find((r) => r.presetKey === "admin")!,
    event = workspace!.roles.find((r) => r.presetKey === "event_staff")!;
  return {
    t,
    owner,
    delegate,
    recipient,
    ownerClient,
    communityProfileId,
    admin,
    event,
  };
}

type StaffSetup = Awaited<ReturnType<typeof setupClubStaff>>;

export async function inviteAsDelegatedAdmin({ t, ownerClient, delegate, admin, event }: StaffSetup) {
  await ownerClient.mutation(api.clubStaff.saveRole, {
    communitySlug: "test-club",
    roleId: admin._id,
    expectedUpdatedAt: admin.updatedAt,
    label: "Admin",
    permissions: ["manage_staff"],
    assignableRoleIds: [event._id],
  });
  const grant = await ownerClient.mutation(api.clubStaff.createStaffInvitation, {
    communitySlug: "test-club",
    roleIds: [admin._id],
  });
  await t.withIdentity(verifiedIdentity(delegate)).action(api.clubStaff.acceptStaffInvitation, {
    communitySlug: "test-club",
    token: grant.token,
  });
  return t.withIdentity(verifiedIdentity(delegate)).mutation(api.clubStaff.createStaffInvitation, {
    communitySlug: "test-club",
    roleIds: [event._id],
  });
}

export async function acceptEventStaffRole({ t, ownerClient, recipient, event }: StaffSetup) {
  const invite = await ownerClient.mutation(api.clubStaff.createStaffInvitation, {
    communitySlug: "test-club",
    roleIds: [event._id],
  });
  await t.withIdentity(verifiedIdentity(recipient)).action(api.clubStaff.acceptStaffInvitation, {
    communitySlug: "test-club",
    token: invite.token,
  });
}
