import type { Id } from "./_generated/dataModel";
import {
  type Fixture,
  type TimelineArgs,
  fixtureProfile,
  fixtureRole,
  fixturePerformer,
  slotSource,
  showcase,
  h,
} from "./e2eHomeTimeline.fixture";
const titles = [
  "Soft Focus",
  "Afterimage",
  "Glasshouse Sessions",
  "ORBIT: Interstellar Bassline Orchestra",
  "Low Tide",
  "Signal Room",
  "Night Without End",
  "Day Gathering",
];
async function timelineProfiles({ ctx, args, profileIds: profiles }: Fixture, detail: boolean) {
  for (const kind of detail ? (["community", "person", "hidden"] as const) : (["community", "person"] as const)) {
    const slug = `${args.runId}-${kind}`;
    if (
      await ctx.db
        .query("profiles")
        .withIndex("by_slug", (q) => q.eq("slug", slug))
        .first()
    )
      throw Error("Fixture run already exists");
    profiles.push(
      await ctx.db.insert("profiles", {
        slug,
        displayName: kind === "hidden" ? "SECRET PERSON" : kind === "person" ? "Aurora" : "Prism Collective",
        sortName: kind,
        ...fixtureRole(kind === "community", args.runId),
        ...fixtureProfile(args, kind === "hidden"),
      }),
    );
  }
}

function scheduleTimes(args: TimelineArgs, i: number) {
  const prefetch = args.scenario === "prefetch";
  let offset = [-2, 2, -1, 0, 0.5, 1.5, 1, 0][i];
  if (args.scenario === "recent-timestamps" && i === 1) offset = -6;
  if (prefetch) offset = i < 2 ? [-4, -2][i] : 24 + i * 4;
  const duration = prefetch && i < 2 ? [3, 22][i] : i === 0 ? 2.5 : 4;
  return { startAt: args.startAt + offset * h, duration };
}

function slotTimes(startAt: number, j: number, short: boolean) {
  if (short) return { startAt: startAt + (j === 0 ? h : 1.5 * h), endAt: startAt + (j === 0 ? 1.5 * h : 1.75 * h) };
  const length = j > 1 ? 60_000 : h;
  return { startAt: startAt + j * length, endAt: startAt + (j + 1) * length };
}

function performer(profiles: Id<"profiles">[], j: number) {
  const personProfileId = j === 79 ? profiles[2] : j > 1 && j < 80 ? undefined : profiles[1];
  if (j === 80) return { personProfileId, displayLabel: "Later-page guest" };
  if (j > 1) return { personProfileId, displayLabel: `Guest ${j + 1}` };
  return { personProfileId, displayLabel: j === 0 ? "Aurora" : "Neon Harbor" };
}

async function timelineEvent(fixture: Fixture, detail: boolean, i: number) {
  const { ctx, args, profileIds: profiles, eventIds, slotIds } = fixture;
  const { startAt, duration } = scheduleTimes(args, i);
  const id = await ctx.db.insert("events", {
    slug: `${args.runId}-${i}`,
    title: titles[i],
    sortTitle: titles[i].toLowerCase(),
    posterImageUrl: "/api/e2e/fixture-assets/fixture-orbit-timeline-poster",
    venueLabel: "Orbital Station",
    summary:
      "A night of deep rhythms beneath the orbital lights.\n\nHosted by Prism Collective, with sets from Aurora and Neon Harbor.",
    communityProfileId: i === 4 ? undefined : profiles[0],
    startAt: i === 7 ? undefined : startAt,
    endAt: i >= 6 || (args.scenario === "recent-timestamps" && i === 0) ? undefined : startAt + duration * h,
    scheduleKind: i === 7 ? "date_only" : "timed",
    eventDate: i === 7 ? new Date(args.startAt).toISOString().slice(0, 10) : undefined,
    eventStatus: "scheduled",
    publicationState: "published",
    sourceType: args.scenario === "recent-timestamps" && i === 0 ? "contributor" : "community",
    sourceLabel: args.runId,
    updatedAt: Date.now(),
  });
  eventIds.push(id);
  if (i >= 4) return;
  const short = args.scenario === "short-sets" && i === 3;
  const count = detail && i === 3 ? 81 : 2;
  for (let j = 0; j < count; j++)
    slotIds.push(
      await ctx.db.insert("eventSlots", {
        eventId: id,
        position: j,
        ...performer(profiles, j),
        ...slotTimes(startAt, j, short),
        ...slotSource(args),
      }),
    );
}

async function extendVisualSchedule(fixture: Fixture) {
  const { ctx, args, profileIds: profiles } = fixture;
  const visualProfileStart = profiles.length;
  const genres = [
    {
      slug: "fixture-visual-liquid",
      displayName: "Liquid DnB",
      source: "owner_selected" as const,
      confidence: "high" as const,
      explicit: true,
    },
    {
      slug: "fixture-visual-deep",
      displayName: "Deep House",
      source: "owner_selected" as const,
      confidence: "high" as const,
      explicit: true,
    },
  ];
  // Only the new DJ/club IDs become favorites. The eight original Schedule
  // rows retain their existing geometry and unfavorited emphasis.
  await ctx.db.patch(profiles[0], { genres });
  const source = await fixturePerformer(fixture);
  const { _id, _creationTime, person, profileType, ...fields } = source;
  void _id;
  void _creationTime;
  void person;
  void profileType;
  for (const [kind, displayName] of [
    ["community2", "Tidal Society"],
    ["person2", "Nori"],
    ["person3", "Iona"],
  ] as const) {
    profiles.push(
      await ctx.db.insert("profiles", {
        ...fields,
        slug: `${args.runId}-${kind}`,
        displayName,
        sortName: kind,
        genres,
        ...fixtureRole(kind === "community2", args.runId),
      }),
    );
  }
  for (const i of [8, 9]) {
    await showcase(fixture, {
      index: i,
      near: i === 8,
      title: i === 8 ? "ORBIT Discovery" : "Tidal Discovery",
      sortTitle: `discovery ${i}`,
      host: i === 8 ? profiles[visualProfileStart] : profiles[0],
      person: profiles[visualProfileStart + (i === 8 ? 1 : 2)],
      label: i === 8 ? "Nori" : "Iona",
    });
  }
}

export async function createSchedule(fixture: Fixture) {
  const { ctx, args, profileIds: profiles, eventIds, lineupEntryIds } = fixture;
  const detail = args.scenario === "detail" || args.scenario === "detail-visual";
  await timelineProfiles(fixture, detail);
  for (let i = 0; i < 8; i++) await timelineEvent(fixture, detail, i);
  if (detail)
    for (let i = 0; i < 2; i++) {
      lineupEntryIds.push(
        await ctx.db.insert("eventLineupEntries", {
          eventId: eventIds[3],
          clientKey: `${args.runId}-lineup-${i}`,
          position: 81 + i,
          performerLabel: i === 0 ? "Untimed Aurora" : "Manual guest",
          roleLabel: i === 1 ? "Host" : undefined,
          personProfileId: i === 0 ? profiles[1] : undefined,
          updatedAt: Date.now(),
        }),
      );
    }
  if (args.scenario === "timeline-visual" || args.scenario === "detail-visual") await extendVisualSchedule(fixture);
}
