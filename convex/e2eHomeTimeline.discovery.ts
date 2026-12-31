import type { Id } from "./_generated/dataModel";
import {
  type Fixture,
  fixtureProfile,
  fixtureRole,
  fixturePerformer,
  slotSource,
  showcase,
  h,
} from "./e2eHomeTimeline.fixture";

async function favoriteProfiles({ ctx, args, profileIds }: Fixture) {
  const paddingProfileIds: Id<"profiles">[] = [];
  const addPaddingClub = async (index: number) =>
    paddingProfileIds.push(
      await ctx.db.insert("profiles", {
        slug: `${args.runId}-pad${index}`,
        displayName: `Fixture Club ${index}`,
        sortName: `fixture club ${index}`,
        profileType: "community",
        community: { categoryTags: [] },
        genres: [],

        ...fixtureProfile(args),
      }),
    );
  // Put the original favorite host strictly between both 12-club samples.
  if (args.scenario === "discovery-clubs") for (let i = 0; i < 14; i++) await addPaddingClub(i);
  const kinds = ["community", "person", "community2", "person2"];
  for (const [index, kind] of kinds.entries()) {
    const community = kind.startsWith("community");
    profileIds.push(
      await ctx.db.insert("profiles", {
        slug: `${args.runId}-${kind}`,
        displayName: ["Prism Collective", "Aurora", "Tidal Society", "Nori"][index],
        sortName: kind,
        ...fixtureRole(community, args.runId, kind === "community2" ? "tidal" : "prism"),
        genres: [
          {
            slug: "fixture-liquid",
            displayName: "Liquid DnB",
            source: "owner_selected",
            confidence: "high",
            explicit: true,
          },
        ],
        ...fixtureProfile(args),
      }),
    );
  }
  if (args.scenario === "discovery-clubs") {
    for (let i = 14; i < 28; i++) await addPaddingClub(i);
    profileIds.push(...paddingProfileIds);
  }
}

async function extendRoster(fixture: Fixture) {
  const { ctx, args, profileIds, eventIds, slotIds } = fixture;
  const original = await fixturePerformer(fixture);
  const { _id, _creationTime, ...fields } = original;
  void _id;
  void _creationTime;
  for (let i = 0; i < 13; i++) {
    profileIds.push(
      await ctx.db.insert("profiles", {
        ...fields,
        slug: `${args.runId}-roster${i}`,
        displayName:
          i === 12
            ? "SECRET ROSTER PERSON"
            : `Favorite performer ${String(i + 1).padStart(2, "0")} with a complete public name`,
        sortName: `roster${i}`,
        publicSurfacingState: i === 12 ? "suppressed" : "public",
      }),
    );
  }
  // Eighty earlier authored rows force favorite matches beyond both the
  // old signal prefix and the first native roster page.
  for (let i = 0; i < 93; i++) {
    const startAt = args.startAt + 7 * 24 * h;
    slotIds.push(
      await ctx.db.insert("eventSlots", {
        eventId: eventIds[0],
        position: i + 1,
        ...(i >= 80 ? { personProfileId: profileIds[4 + i - 80] } : {}),
        startAt,
        endAt: startAt + h,
        displayLabel: i < 80 ? `Authored guest ${i + 1}` : "Favorite guest",
        ...slotSource(args),
      }),
    );
  }
}

async function denseProfiles(fixture: Fixture) {
  const { ctx, args, profileIds } = fixture;
  const original = await fixturePerformer(fixture);
  const genres = [
    ...(original.genres ?? []),
    {
      slug: "fixture-deep",
      displayName: "Deep House",
      displayLabel: "Deep journeys",
      source: "owner_selected" as const,
      confidence: "high" as const,
      explicit: true,
    },
  ];
  for (const [kind, name, type] of [
    ["community3", "The Society for Exceptionally Long Musical Journeys", "community"],
    ["hidden", "SECRET PERFORMER", "person"],
    ["hidden-community", "SECRET CLUB", "community"],
    ["person3", "An Exceptionally Long Public Performer Name", "person"],
  ] as const) {
    const { _id, _creationTime, person, profileType, ...fields } = original;
    void _id;
    void _creationTime;
    void person;
    void profileType;
    profileIds.push(
      await ctx.db.insert("profiles", {
        ...fields,
        slug: `${args.runId}-${kind}`,
        displayName: name,
        sortName: kind,
        ...fixtureRole(type === "community"),
        publicSurfacingState: kind.startsWith("hidden") ? "suppressed" : "public",
        genres,
      }),
    );
  }
  await ctx.db.patch(profileIds[1], { genres });
}

function denseHost(profileIds: Id<"profiles">[], index: number) {
  if (index === 244) return profileIds[6];
  return index === 242 ? profileIds[2] : profileIds[0];
}
function discoveryPerformer(i: number) {
  if (i === 2) return 5;
  if (i === 242) return 7;
  if (i === 245) return 1;
}
async function denseEvents({ ctx, args, profileIds, eventIds, slotIds }: Fixture) {
  for (let i = 2; i < 246; i++) {
    const distant = i === 242;
    const startAt = args.startAt + (distant ? 120 * 24 * h : 5 * 24 * h + (i - 1) * 60_000);
    const id = await ctx.db.insert("events", {
      slug: `${args.runId}-${i}`,
      title: distant ? "Distant Horizons" : i === 245 ? "Prism Return" : `Near-term ${i}`,
      sortTitle: `fixture ${i}`,
      communityProfileId: denseHost(profileIds, i),
      startAt,
      endAt: startAt + h,
      scheduleKind: "timed",
      eventStatus: "scheduled",
      publicationState: i === 243 ? "draft_private" : "published",
      sourceType: "community",
      sourceLabel: args.runId,
      updatedAt: Date.now(),
    });
    eventIds.push(id);
    const performer = discoveryPerformer(i);
    if (performer !== undefined)
      slotIds.push(
        await ctx.db.insert("eventSlots", {
          eventId: id,
          position: 0,
          personProfileId: profileIds[performer],
          startAt,
          endAt: startAt + h,
          displayLabel: "Fixture performer",
          ...slotSource(args),
        }),
      );
  }
}

export async function createDiscovery(fixture: Fixture) {
  const { profileIds, args } = fixture;
  await favoriteProfiles(fixture);
  for (let i = 0; i < (args.scenario === "discovery-sparse" ? 1 : 2); i++) {
    const title = i === 0 ? "ORBIT" : "Low Tide";
    await showcase(fixture, {
      index: i,
      near: i === 0,
      title,
      sortTitle: title.toLowerCase(),
      host: profileIds[i * 2],
      person: profileIds[i * 2 + 1],
      label: i === 0 ? "Aurora" : "Nori",
    });
  }
  if (args.scenario === "discovery-roster") await extendRoster(fixture);
  if (args.scenario === "discovery-dense") {
    await denseProfiles(fixture);
    await denseEvents(fixture);
  }
}
