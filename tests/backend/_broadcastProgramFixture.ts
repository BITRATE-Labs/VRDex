import type { convexTest } from "convex-test";

import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { bindVrcdnTestAccount } from "./_eventOutputAccountFixture";
import { newClerkUserId } from "./_clerkTestIdentity";
import { activeOwner, publishedCommunity } from "./_communityRecords";

export async function seedBroadcastProgram(
  t: ReturnType<typeof convexTest>,
  { title = "Worker event", key = "main" } = {},
) {
  const subject = newClerkUserId();
  const profileId = await t.run(async ({ db }) => {
    const now = Date.now();
    const userId = await db.insert("users", {
      clerkUserId: subject,
      name: "Owner",
      email: "owner@example.test",
      emailVerificationTime: now,
    });
    const profileId = await db.insert("profiles", publishedCommunity("club", "Club", "club", now));
    bindVrcdnTestAccount(profileId, "event-media/vrcdn/main");
    await db.insert("profileOwners", activeOwner(profileId, userId, now));
    return profileId;
  });
  const owner = t.withIdentity({
    subject,
    emailVerified: true,
    issuer: "test",
    tokenIdentifier: `test|${subject}`,
  });
  const event = await owner.mutation(api.events.createCommunityEvent, {
    title,
    communitySlug: "club",
    startAt: Date.now() + 600_000,
    timezone: "UTC",
  });
  const output = await owner.mutation(api.events.configureVrcdnOutput, {
    currentSlug: event.slug,
    key,
    label: "Main",
    credentialRef: "event-media/vrcdn/main",
    sourceConsentAccepted: true,
    destinationAuthorityAccepted: true,
    providerRulesAccepted: true,
    rightsClearedMediaAccepted: true,
    playbackLinks: [{ platform: "browser", url: "https://example.test/watch" }],
  });
  return { owner, event, output, profileId };
}

export async function prepareScheduledWorker<T extends {
  sessionId: Id<"eventMediaSessions">;
  startCommandId?: Id<"eventMediaCommands"> | null;
}>(
  t: ReturnType<typeof convexTest>,
  scheduled: T,
  eventId: Id<"events">,
  bridgeToken: string,
) {
  // Make the scheduled start eligible without replacing Convex's clock.
  await t.run(async (ctx) => {
    await ctx.db.patch(scheduled.sessionId, {
      scheduledStartAt: Date.now() - 1000,
    });
    if (scheduled.startCommandId)
      await ctx.db.patch(scheduled.startCommandId, {
        availableAt: Date.now() - 1000,
      });
  });
  const args = {
    protocolVersion: 2,
    bridgeToken,
    eventId,
    sessionId: scheduled.sessionId,
    workerId: "worker-a",
    epoch: 0,
  };
  return { scheduled, args };
}

export function broadcastPerformer(slug: string, url: string) {
  return {
    slug, displayName: "DJ", sortName: "dj", aliases: [], tags: [],
    claimState: "unclaimed" as const, publicationState: "published" as const,
    publicSurfacingState: "public" as const, creationSource: "community" as const,
    updatedAt: Date.now(),
    profileType: "person" as const,
    person: { roleTags: [] },
    outboundLinks: [{ type: "other" as const, label: "Stream", source: "owner_authored" as const, url }],
  };
}

export async function createSchedulableProgram(t: ReturnType<typeof convexTest>, bridgeToken: string) {
  const { owner, event, output } = await seedBroadcastProgram(t);

  async function schedule() {
    const scheduled = await owner.mutation(api.events.scheduleEventMediaWorker, { currentSlug: event.slug });
    return prepareScheduledWorker(t, scheduled, event.eventId, bridgeToken);
  }

  return { t, owner, event, output, schedule };
}
