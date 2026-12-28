import { v, type ObjectType } from "convex/values";
import type { MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";

export const createArgs = {
  secret: v.string(),
  runId: v.string(),
  startAt: v.number(),
  scenario: v.optional(
    v.union(
      v.literal("prefetch"),
      v.literal("detail"),
      v.literal("detail-visual"),
      v.literal("discovery"),
      v.literal("discovery-dense"),
      v.literal("discovery-sparse"),
      v.literal("discovery-clubs"),
      v.literal("discovery-roster"),
      v.literal("timeline-visual"),
      v.literal("short-sets"),
      v.literal("recent-timestamps"),
    ),
  ),
};
export type TimelineArgs = ObjectType<typeof createArgs>;
export type Fixture = {
  ctx: MutationCtx;
  args: TimelineArgs;
  profileIds: Id<"profiles">[];
  eventIds: Id<"events">[];
  slotIds: Id<"eventSlots">[];
  lineupEntryIds: Id<"eventLineupEntries">[];
};

export const h = 3_600_000;

export function fixtureProfile(args: TimelineArgs, hidden = false) {
  return {
    aliases: [],
    tags: [],
    claimState: "unclaimed" as const,
    creationSource: "community" as const,
    publicationState: "published" as const,
    publicSurfacingState: hidden ? ("suppressed" as const) : ("public" as const),
    updatedAt: Date.now(),
    sourceAttribution: {
      submittedAt: Date.now(),
      submitter: {
        tokenIdentifier: `e2e:${args.runId}`,
        issuer: "vrdex:e2e" as const,
        subject: args.runId,
      },
    },
  };
}

export function fixtureRole(community: boolean, artworkFor?: string) {
  if (!community) return { profileType: "person" as const, person: { roleTags: ["DJ"] } };
  return {
    profileType: "community" as const,
    community: { categoryTags: [] },
    ...(artworkFor === undefined ? {} : { avatarImageUrl: `https://timeline-artwork.invalid/${artworkFor}/prism.svg` }),
  };
}

export async function fixturePerformer({ ctx, profileIds }: Fixture) {
  const original = await ctx.db.get(profileIds[1]);
  if (!original || original.profileType !== "person") throw Error("Missing fixture performer");
  return original;
}

export function slotSource(args: TimelineArgs) {
  return {
    roleLabel: "DJ",
    sourceType: "community" as const,
    sourceLabel: args.runId,
    confidence: 1,
    reviewState: "confirmed" as const,
    updatedAt: Date.now(),
  };
}

type Showcase = {
  index: number;
  near: boolean;
  title: string;
  sortTitle: string;
  host: Id<"profiles">;
  person: Id<"profiles">;
  label: string;
};
export async function showcase({ ctx, args, eventIds, slotIds }: Fixture, show: Showcase) {
  const startAt = args.startAt + (show.near ? 7 : 40) * 24 * h;
  const id = await ctx.db.insert("events", {
    slug: `${args.runId}-${show.index}`,
    title: show.title,
    sortTitle: show.sortTitle,
    posterImageUrl: show.near
      ? "/api/e2e/fixture-assets/fixture-orbit-timeline-poster"
      : "/api/e2e/fixture-assets/fixture-low-tide-discovery-poster",
    communityProfileId: show.host,
    startAt,
    endAt: startAt + 4 * h,
    scheduleKind: "timed",
    eventStatus: "scheduled",
    publicationState: "published",
    sourceType: "community",
    sourceLabel: args.runId,
    updatedAt: Date.now(),
  });
  eventIds.push(id);
  slotIds.push(
    await ctx.db.insert("eventSlots", {
      eventId: id,
      position: 0,
      personProfileId: show.person,
      startAt,
      endAt: startAt + h,
      displayLabel: show.label,
      ...slotSource(args),
    }),
  );
}
