import type { Doc } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { requireLocalDeployment } from "./_localDeployment";
import { v } from "convex/values";

export const args = { runId: v.string() };

export const marker = (runId: string) => `local-broadcast-rehearsal:${runId}`;

export function guard(runId: string) {
  requireLocalDeployment();
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(runId)) throw Error("Invalid rehearsal runId.");
}

export async function lookup(db: DatabaseReader, runId: string) {
  guard(runId);
  return db
    .query("localEventBroadcastRehearsals")
    .withIndex("by_runId", (q) => q.eq("runId", runId))
    .unique();
}

export async function owned(db: DatabaseReader, runId: string) {
  const m = await lookup(db, runId);
  if (!m) throw Error("Rehearsal manifest missing.");
  const [community, event, program, user, owner] = await Promise.all([
    db.get(m.communityId),
    db.get(m.eventId),
    db.get(m.programId),
    db.get(m.userId),
    db.get(m.ownerId),
  ]);
  if (
    community?.publicSurfacingReason !== marker(runId) ||
    event?.notes !== marker(runId) ||
    event.communityProfileId !== m.communityId ||
    program?.eventId !== m.eventId ||
    user?.clerkUserId !== `user_rehearsal_${runId}` ||
    owner?.userId !== m.userId ||
    owner.profileId !== m.communityId
  )
    throw Error("Rehearsal ownership mismatch.");
  return m;
}

export function publicManifest(m: Doc<"localEventBroadcastRehearsals">) {
  const subject = `user_rehearsal_${m.runId}`;
  return {
    runId: m.runId,
    communityId: m.communityId,
    eventId: m.eventId,
    programId: m.programId,
    slug: `rehearsal-event-${m.runId}`,
    actor: {
      subject,
      issuer: "https://local-rehearsal.invalid",
      tokenIdentifier: `https://local-rehearsal.invalid|${subject}`,
      emailVerified: true,
    },
  };
}

export type Manifest = Doc<"localEventBroadcastRehearsals">;
