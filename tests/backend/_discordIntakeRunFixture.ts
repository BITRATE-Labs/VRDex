import { beforeEach } from "node:test";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { resolveEventLocalTime } from "../../packages/api-contracts/src/event-intake";
import { newClerkUserId } from "./_clerkTestIdentity";
import { CHANNEL, GUILD, M1, seedDiscordIntake } from "./helpers/discord-intake";

export type T = Awaited<ReturnType<typeof seedDiscordIntake>>["t"];

beforeEach(test => {
  test.mock.timers.enable({ apis: ["setTimeout"] });
  process.env.VRDEX_DISCORD_INTAKE_ENABLED = "true";
});
export const M3 = "300000000000000003";
export const M4 = "300000000000000004";
export const dateIn = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
// An event a week out, so it falls inside the agent's listing window.
export const EVENT_DATE = dateIn(7);

/** A published community event created by a separate owner of the community, as plan 02's apply tests do. */
export async function seedEvent(t: T, communityProfileId: Id<"profiles">, { slug, title = "Night at Ari", venueLabel, daysOut = 7, communitySlug = "night-club" }: { slug: string; title?: string; venueLabel?: string; daysOut?: number; communitySlug?: string }) {
  const subject = newClerkUserId();
  await t.run(async ctx => {
    const userId = await ctx.db.insert("users", { clerkUserId: subject });
    await ctx.db.insert("profileOwners", { profileId: communityProfileId, userId, roleKey: "owner", state: "active", grantedAt: Date.now(), updatedAt: Date.now() });
  });
  const [startAt] = resolveEventLocalTime(dateIn(daysOut), { time: "21:00" }, "Europe/London");
  const { eventId } = await t.withIdentity({ subject, issuer: "test", tokenIdentifier: `test|${subject}`, emailVerified: true })
    .mutation(api.events.createCommunityEvent, { title, startAt, timezone: "Europe/London", communitySlug, published: true, venueLabel });
  await t.run(ctx => ctx.db.patch(eventId, { slug }));
  return eventId;
}

/** The rows an earlier finished run leaves behind for `messageId`. */
export const linkEvent = (t: T, connectorId: Id<"eventConnectors">, eventId: Id<"events">, messageId: string) => t.run(async ctx => {
  const now = Date.now();
  const runId = await ctx.db.insert("discordIntakeRuns", { connectorId, authorId: "200000000000000001", triggerMessageIds: [messageId], state: "done", eventId, createdAt: now - 3_600_000 });
  await ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: messageId, state: "linked", createdAt: now, updatedAt: now });
  await ctx.db.insert("discordIntakeSources", { connectorId, messageId, externalId: messageId, eventId, runId, createdAt: now });
  return runId;
});

export const pendingRun = (t: T) => t.run(async ctx => (await ctx.db.query("discordIntakeRuns").collect()).find(run => run.state === "pending")!);
export const getRun = (t: T, runId: Id<"discordIntakeRuns">) => t.run(async ctx => (await ctx.db.get(runId))!);
export const candidate = (decision: unknown) => ({
  event: { title: "Night at Ari", communitySlug: "night-club", eventDate: EVENT_DATE, start: "22:00", end: null, startDate: null, endDate: null, timezone: "Europe/London", venueLabel: "Other Room", summary: null, sourceUrl: null },
  lineup: [], questions: [], decision,
  evidence: [
    { fieldPath: "event.start", origin: "text", excerpt: "now 22:00", assessment: "explicit" },
    { fieldPath: "event.venueLabel", origin: "text", excerpt: null, assessment: "inferred" },
  ],
});

export const flagLink = (t: T, connectorId: Id<"eventConnectors">, messageId: string) => t.run(async ctx => {
  const link = await ctx.db.query("eventSyncLinks").withIndex("by_connectorId_externalId", q => q.eq("connectorId", connectorId).eq("externalId", messageId)).unique();
  await ctx.db.patch(link!._id, { state: "external_deleted", flagReviewedAt: Date.now() });
});

export const DISCORD_LINK = `https://discord.com/channels/${GUILD}/${CHANNEL}/${M1}`;
export const startRun = async (t: T) => {
  const runId = (await pendingRun(t))._id;
  const claim = await t.mutation(internal.discordIntake.claimRun, { runId });
  const draftId = await t.mutation(internal.discordIntake.saveRunDraft, { runId, sourceText: "Ari: Friday", sourceUrl: DISCORD_LINK });
  return { runId, claim, draftId };
};
export const getDraft = (t: T, draftId: Id<"eventIntakeDrafts">) => t.run(async ctx => (await ctx.db.get(draftId))!);
/** The stored post an earlier run read, with no pending run of its own. */
export const seedPost = (t: T, connectorId: Id<"eventConnectors">, messageId: string, content: string) => t.run(ctx => ctx.db.insert("discordIntakeMessages", {
  connectorId, messageId, guildId: GUILD, channelId: CHANNEL, authorId: "200000000000000001", authorDisplayName: "Ari", content, attachments: [], createdAt: Date.now() - 3_600_000, updatedAt: Date.now(),
}));
