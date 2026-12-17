import { ConvexError } from "convex/values";
import type { DatabaseReader } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  EventIntakePatchSchema,
  selectEventLocalTime,
  type EventIntakePatch,
} from "../packages/api-contracts/src/event-intake";
import { eventDateForInstant, normalizeEventSchedule } from "./_eventSchedule";
import { canReadProfile } from "./_profilePermissions";
import { eventPathForSlugs } from "./_eventPaths";
import type { EventLineupInput } from "./_eventLineup";

export const INTAKE_ACCOUNT_DAILY_LIMIT = 10;
export const INTAKE_TARGET_DAILY_LIMIT = 100;
const normalizedTitle = (title: string) =>
  title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
function similarTitle(a: string, b: string) {
  const first = new Set(normalizedTitle(a).split(" ").filter(Boolean));
  const second = new Set(normalizedTitle(b).split(" ").filter(Boolean));
  const common = [...first].filter((word) => second.has(word)).length;
  return common > 0 && common / Math.min(first.size, second.size) >= 0.5;
}
export function eventContributionFingerprint(communityId: string, date: string, title: string) {
  return JSON.stringify([communityId, date, normalizedTitle(title) || title.normalize("NFKC").toLowerCase()]);
}
type PublicationFields = ReturnType<typeof EventIntakePatchSchema.parse>;
type LocalTime = (local: NonNullable<EventIntakePatch["start"]>) => number;
function publicationSchedule(fields: PublicationFields, eventDate: string, at: LocalTime) {
  if (fields.timeTba && (fields.start || fields.end || fields.doors))
    throw new Error("Time TBA cannot include event times.");
  if (!fields.start && fields.timeTba !== true) throw new Error("Choose a start time or time TBA.");
  if ((fields.start?.dayOffset ?? 0) !== 0) throw new Error("Event start must use the event date.");
  return fields.timeTba
    ? normalizeEventSchedule({ kind: "date_only", date: eventDate })
    : normalizeEventSchedule({
        kind: "timed",
        date: eventDate,
        startAt: at(fields.start!),
        timeZone: fields.timezone!,
      });
}
function publicationTimes(fields: PublicationFields, eventDate: string, at: LocalTime) {
  const schedule = publicationSchedule(fields, eventDate, at);
  const endAt = fields.end ? at(fields.end) : undefined;
  const doorsOpenAt = fields.doors ? at(fields.doors) : undefined;
  if (endAt !== undefined && endAt <= schedule.startAt!)
    throw new Error("End time must follow start; choose the next day explicitly when crossing midnight.");
  if (doorsOpenAt !== undefined && doorsOpenAt > schedule.startAt!)
    throw new Error("Doors must open before the start.");
  return { schedule, endAt, doorsOpenAt };
}
type IntakeSet = NonNullable<PublicationFields["lineup"]>[number];
function lineupTiming(entry: IntakeSet, fields: PublicationFields, startAt: number | undefined, at: LocalTime) {
  if (!entry.relativeTiming)
    return { ...(entry.start ? { startAt: at(entry.start) } : {}), ...(entry.end ? { endAt: at(entry.end) } : {}) };
  if (startAt === undefined) throw new Error("Relative lineup timing requires an event start.");
  const relativeStart = startAt + entry.relativeTiming.offsetMinutes * 60_000;
  const relativeEnd = relativeStart + entry.relativeTiming.durationMinutes * 60_000;
  for (const instant of [relativeStart, relativeEnd]) {
    const date = eventDateForInstant(instant, fields.timezone!);
    const dayOffset = (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${fields.eventDate}T00:00:00Z`)) / 86_400_000;
    if (dayOffset < -1 || dayOffset > 7) throw new Error("Event date must be valid.");
  }
  return { startAt: relativeStart, endAt: relativeEnd };
}

export function normalizeIntakePublication(raw: EventIntakePatch) {
  const fields = EventIntakePatchSchema.parse(raw);
  if (!fields.communitySlug || !fields.title || fields.title.length < 2)
    throw new Error("A public community and identifying title are required.");
  if (!fields.eventDate) throw new Error("Event date is required.");
  const at = (local: NonNullable<EventIntakePatch["start"]>) => {
    if (!fields.timezone) throw new Error("Timed publication requires a timezone.");
    return selectEventLocalTime(fields.eventDate!, local, fields.timezone);
  };
  const { schedule, endAt, doorsOpenAt } = publicationTimes(fields, fields.eventDate, at);
  const lineup: EventLineupInput = (fields.lineup ?? []).map((entry) => {
    if (!entry.performerLabel) throw new Error("Every published lineup entry needs a performer name.");
    return {
      clientKey: entry.clientKey,
      position: entry.position,
      performerLabel: entry.performerLabel,
      ...(entry.performers === undefined ? {} : { performers: entry.performers }),
      ...(entry.personSlug ? { personSlug: entry.personSlug } : {}),
      ...(entry.roleLabel ? { roleLabel: entry.roleLabel } : {}),
      ...lineupTiming(entry, fields, schedule.startAt, at),
    };
  });
  return { fields, schedule, endAt, doorsOpenAt, lineup };
}

type PublicationTarget = Doc<"profiles">;
function activeMatch(event: Doc<"events">, correctingEventId?: Id<"events">) {
  return (
    event._id !== correctingEventId && event.moderationRemovedAt === undefined && event.draftDiscardedAt === undefined
  );
}
function requirePublishedMatch(exact: Doc<"events">) {
  if (exact.publicationState !== "published" || exact.eventStatus !== "scheduled")
    throw new ConvexError({ code: "REPOST_BLOCKED" });
}
async function fingerprintMatch(
  db: DatabaseReader,
  fingerprint: string,
  now: number,
  correctingEventId?: Id<"events">,
) {
  const suppression = await db
    .query("eventContributionSuppressions")
    .withIndex("by_fingerprint_expiresAt", (q) => q.eq("fingerprint", fingerprint).gt("expiresAt", now))
    .first();
  if (suppression) throw new ConvexError({ code: "REPOST_BLOCKED" });
  const matches = await db
    .query("events")
    .withIndex("by_contributionFingerprint", (q) => q.eq("contributionFingerprint", fingerprint))
    .take(101);
  if (matches.length > 100) throw new ConvexError({ code: "TARGET_QUOTA" });
  return matches.find((event) => activeMatch(event, correctingEventId));
}
async function matchingDay(
  db: DatabaseReader,
  community: PublicationTarget,
  fields: PublicationFields,
  correctingEventId?: Id<"events">,
) {
  const dayStart = Date.parse(`${fields.eventDate}T00:00:00Z`);
  const [dated, legacyWindow] = await Promise.all([
    db
      .query("events")
      .withIndex("by_communityProfileId_eventDate", (q) =>
        q.eq("communityProfileId", community._id).eq("eventDate", fields.eventDate!),
      )
      .take(101),
    // Old timed records have no eventDate until the schedule backfill runs.
    db
      .query("events")
      .withIndex("by_communityProfileId_startAt", (q) =>
        q
          .eq("communityProfileId", community._id)
          .gte("startAt", dayStart - 14 * 3_600_000)
          .lt("startAt", dayStart + 38 * 3_600_000),
      )
      .take(101),
  ]);
  if (dated.length > 100 || legacyWindow.length > 100) throw new ConvexError({ code: "TARGET_QUOTA" });
  const sameDay = [
    ...dated,
    ...legacyWindow.filter(
      (event) =>
        !event.eventDate &&
        event.startAt !== undefined &&
        eventDateForInstant(event.startAt, event.timezone) === fields.eventDate,
    ),
  ].filter((event) => activeMatch(event, correctingEventId));
  if (sameDay.length > 100) throw new ConvexError({ code: "TARGET_QUOTA" });
  return sameDay;
}
function checkSimilarEvents(sameDay: Doc<"events">[], fields: PublicationFields, community: PublicationTarget) {
  const near = sameDay.filter(
    (event) =>
      event.publicationState === "published" &&
      event.eventStatus === "scheduled" &&
      event.slug &&
      (similarTitle(event.title, fields.title!) || Boolean(fields.sourceUrl && event.sourceUrl === fields.sourceUrl)) &&
      !fields.duplicateAcknowledgements?.includes(event._id),
  );
  if (near.length)
    throw new ConvexError({
      code: "NEAR_DUPLICATE",
      choices: near.slice(0, 20).map((event) => ({
        eventId: event._id,
        title: event.title,
        eventPath: eventPathForSlugs(community.slug, event.slug!),
      })),
    });
}
async function checkDailyLimits(
  db: DatabaseReader,
  actorUserId: Id<"users">,
  community: PublicationTarget,
  now: number,
  options: { skipAccountQuota?: boolean },
) {
  const since = now - 86_400_000;
  if (!options.skipAccountQuota) {
    // Connector-driven receipts count toward the community cap only, never the authority's own.
    const actorRecent = await db
      .query("eventContributionReceipts")
      .withIndex("by_actor_connector_createdAt", (q) =>
        q.eq("actorUserId", actorUserId).eq("connectorId", undefined).gte("createdAt", since),
      )
      .take(INTAKE_ACCOUNT_DAILY_LIMIT);
    if (actorRecent.length >= INTAKE_ACCOUNT_DAILY_LIMIT) throw new ConvexError({ code: "ACCOUNT_QUOTA" });
  }
  const targetRecent = await db
    .query("eventContributionReceipts")
    .withIndex("by_community_createdAt", (q) => q.eq("communityProfileId", community._id).gte("createdAt", since))
    .take(INTAKE_TARGET_DAILY_LIMIT);
  if (targetRecent.length >= INTAKE_TARGET_DAILY_LIMIT) throw new ConvexError({ code: "TARGET_QUOTA" });
}
async function publicationTarget(db: DatabaseReader, fields: PublicationFields) {
  const community = await db
    .query("profiles")
    .withIndex("by_slug", (q) => q.eq("slug", fields.communitySlug!))
    .unique();
  if (!community || community.profileType !== "community" || !canReadProfile("public", community))
    throw new Error("A published public community is required.");
  const world = fields.worldSlug
    ? await db
        .query("worlds")
        .withIndex("by_slug", (q) => q.eq("slug", fields.worldSlug!))
        .unique()
    : undefined;
  if (fields.worldSlug && (!world || world.publicationState !== "published"))
    throw new Error("World match must be published.");
  return { community, world: world ?? undefined };
}

/** All reads here run again inside the canonical publication transaction. */
export async function preflightEventContribution(
  db: DatabaseReader,
  actorUserId: Id<"users">,
  raw: EventIntakePatch,
  now: number,
  correctingEventId?: Id<"events">,
  options: { skipAccountQuota?: boolean } = {},
) {
  if ((await db.get(actorUserId)) === null) throw new Error("A signed-in user is required.");
  const normalized = normalizeIntakePublication(raw);
  const { fields } = normalized;
  const { community, world } = await publicationTarget(db, fields);
  const fingerprint = eventContributionFingerprint(community._id, fields.eventDate!, fields.title!);
  const result = { ...normalized, community, world, fingerprint };
  const exact = await fingerprintMatch(db, fingerprint, now, correctingEventId);
  if (exact) {
    requirePublishedMatch(exact);
    return { ...result, existing: exact };
  }
  const sameDay = await matchingDay(db, community, fields, correctingEventId);
  // Include owner/import events, which predate contribution fingerprints.
  const legacyExact = sameDay.find(
    (event) => eventContributionFingerprint(community._id, fields.eventDate!, event.title) === fingerprint,
  );
  if (legacyExact) {
    requirePublishedMatch(legacyExact);
    return { ...result, existing: legacyExact };
  }
  checkSimilarEvents(sameDay, fields, community);
  // Corrections do not consume new-publication capacity, but retain target and duplicate checks.
  if (!correctingEventId) await checkDailyLimits(db, actorUserId, community, now, options);
  return { ...result, existing: undefined };
}
