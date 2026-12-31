import { inferLineupEnds } from "../packages/api-contracts/src/lineup-timing";
import { createDiscordTimestampSet } from "./_discordTimestamps";
import { eventProfileStreamChoices, resolveEventStream, type PlaybackStream } from "./_eventPlayback";
import {
  type PublicEvent,
  type PublicEventLineupEntry,
  sessionLabel,
  type PublicEventPreview,
  type PublicEventRecord,
  type PublicEventSlotRecord,
} from "./_eventPublic.model";
import { publicEventSchedule } from "./_eventSchedule";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { getPublicProfileMediaKit, type PublicProfileAvatarAppearance } from "./_profileAssets";
import { visibleProfileField } from "./_profileFieldVisibility";
import { canReadProfile } from "./_profilePermissions";
import { publicProfileOutboundLinks } from "./_profilePublic";
import { getProfileTrustLabel } from "./_profileStates";
import { firstSafeHttpsUrl, publicEventUrls, optionalField, safeHttpsUrl, safePublicImageUrl } from "./_publicFields";
import { parseVrcdnStreamLinks, safePublicLinkUrl } from "./_vrcdnLinks";

/** Infer on canonical order before projecting timed slots, so untimed rows remain barriers. */
function effectivePublicSlots(record: PublicEventRecord, inferEnds = true): PublicEventSlotRecord[] {
  if (record.event.scheduleKind === "date_only") return [];
  if (!inferEnds) return record.slots.slice();
  const ordered = [
    ...record.slots.map(({ slot }) => ({
      key: slot._id,
      position: slot.position,
      startAt: slot.startAt,
      endAt: slot.endAt,
    })),
    ...(record.lineupEntries ?? []).map(({ entry }) => ({
      key: entry._id,
      position: entry.position,
      startAt: undefined,
      endAt: undefined,
    })),
  ].sort((a, b) => a.position - b.position || (a.startAt ?? Infinity) - (b.startAt ?? Infinity));
  const ends = new Map(inferLineupEnds(ordered, record.event.endAt).map((row) => [row.key, row.endAt]));
  return record.slots.map((row) => ({
    ...row,
    slot: { ...row.slot, ...optionalField("endAt", ends.get(row.slot._id)) },
  }));
}

function publicSlotLabel({ slot, profile }: PublicEventSlotRecord) {
  if (!sessionLabel.test(slot.displayLabel)) return slot.displayLabel;
  return profile?.displayName ?? `Slot ${slot.position + 1}`;
}

export function publicLineup(record: PublicEventRecord, inferEnds = true): PublicEventLineupEntry[] {
  const represented = new Set<Id<"profiles">>();
  function performer(row: {
    profile?: Doc<"profiles">;
    imageUrl?: string;
    avatarAppearance?: PublicProfileAvatarAppearance;
  }) {
    const { profile } = row;
    if (profile === undefined) return {};
    represented.add(profile._id);
    return {
      performer: {
        slug: profile.slug,
        displayName: profile.displayName,
        trustLabel: getProfileTrustLabel(profile.claimState, profile.creationSource),
        outboundLinks: publicProfileOutboundLinks(profile, "discovery"),
        ...optionalField("imageUrl", row.imageUrl ?? publicProfileCardImage(profile)),
        ...optionalField("avatarAppearance", row.avatarAppearance),
      },
    };
  }
  const visiblePeople = record.visibleLineupPeople;
  function billing(stored: Doc<"eventSlots">["performers"], row: Parameters<typeof performer>[0]) {
    if (stored === undefined) return performer(row);
    const singletonId = stored.length === 1 ? stored[0]?.personProfileId : undefined;
    const singleton = singletonId ? visiblePeople?.get(singletonId) : undefined;
    return {
      ...(singleton ? performer(row.profile?._id === singleton._id ? row : { profile: singleton }) : {}),
      performers: stored.map((person) => {
        const slug = person.personProfileId ? visiblePeople?.get(person.personProfileId)?.slug : undefined;
        if (slug && person.personProfileId) represented.add(person.personProfileId);
        return { label: person.label, ...optionalField("personSlug", slug) };
      }),
    };
  }
  const authoredEnds = new Map(record.slots.map(({ slot }) => [slot._id, slot.endAt]));
  const rows: PublicEventLineupEntry[] = [
    ...effectivePublicSlots(record, inferEnds).map((row) => ({
      key: row.slot._id,
      position: row.slot.position,
      displayLabel: publicSlotLabel(row),
      ...optionalField("roleLabel", row.slot.roleLabel || undefined),
      startAt: row.slot.startAt,
      ...optionalField("endAt", row.slot.endAt),
      ...optionalField("authoredEndAt", authoredEnds.get(row.slot._id)),
      ...billing(row.slot.performers, row),
    })),
    ...(record.lineupEntries ?? []).map((row) => ({
      key: row.entry._id,
      position: row.entry.position,
      displayLabel: row.entry.performerLabel,
      ...optionalField("roleLabel", row.entry.roleLabel),
      ...billing(row.entry.performers, row),
    })),
  ];
  rows.sort((a, b) => a.position - b.position || (a.startAt ?? Infinity) - (b.startAt ?? Infinity));
  for (const row of record.participants) {
    if (represented.has(row.profile._id)) continue;
    rows.push({
      key: row.association._id,
      position: rows.length,
      displayLabel: row.profile.displayName,
      ...optionalField("roleLabel", row.association.roleLabel || undefined),
      ...performer(row),
    });
  }
  return rows;
}

function publicMediaLinkKey(link: PublicEvent["mediaLinks"][number]) {
  return `${link.type}:${link.url.toLowerCase()}`;
}

export function safePublicEventMediaLink(link: PublicEvent["mediaLinks"][number]): PublicEvent["mediaLinks"] {
  const url = safePublicLinkUrl(link.url);

  if (url === undefined) {
    return [];
  }

  return [{ ...link, url }];
}

export function publicProfileCardImage(profile: Doc<"profiles">, automaticAvatarImageUrl?: string): string | undefined {
  return (
    firstSafeHttpsUrl(visibleProfileField(profile, "avatarImageUrl", profile.avatarImageUrl, "discovery")) ??
    automaticAvatarImageUrl ??
    firstSafeHttpsUrl(visibleProfileField(profile, "bannerImageUrl", profile.bannerImageUrl, "discovery"))
  );
}

function publicPlaybackLink(
  link: Doc<"eventMediaOutputs">["playbackLinks"][number],
  browserLabel?: string,
): PublicEvent["mediaLinks"] {
  const browser = link.platform === "browser";
  // A browser href uses HTTPS. Running an explicit PC copy target through
  // that formatter would collapse it into the standalone link before deduplication.
  const pc = link.platform === "pc" ? parseVrcdnStreamLinks(link.url) : null;
  const url = pc && !pc.directVideoUrl ? pc.pcUrl : safePublicLinkUrl(link.url);
  if (!url) return [];
  return [{
    type: browser ? "watch" : "vrcdn",
    label: browser && browserLabel ? browserLabel : link.label,
    url,
    presentation: browser ? "open" : "copy",
  }];
}

export function createOutputEventMediaLinks(output: Doc<"eventMediaOutputs">): PublicEvent["mediaLinks"] {
  if (!new Set(["ready", "active"]).has(output.state)) return [];
  return output.playbackLinks.flatMap(link => publicPlaybackLink(link, output.label));
}

function createProgramEventMediaLinks(program: Doc<"eventMediaPrograms"> | undefined): PublicEvent["mediaLinks"] {
  if (program === undefined || !new Set(["ready", "starting", "live", "hold", "fallback"]).has(program.state)) {
    return [];
  }
  return program.publicLinks.flatMap(link => publicPlaybackLink(link));
}

export function createPublicEventMediaLinks(
  authoredMediaLinks: PublicEvent["mediaLinks"],
  mediaProgram: Doc<"eventMediaPrograms"> | undefined,
  mediaOutputs: Doc<"eventMediaOutputs">[],
): PublicEvent["mediaLinks"] {
  const links = [
    ...authoredMediaLinks,
    ...mediaOutputs.flatMap(createOutputEventMediaLinks),
    ...createProgramEventMediaLinks(mediaProgram),
  ];
  const seen = new Set<string>();

  return links.filter((link) => {
    const key = publicMediaLinkKey(link);

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

export function toPublicEventPreviewFromRecord(
  record: PublicEventRecord,
  options: {
    now?: number;
    includeClubCredits?: boolean;
    appearance?: { confirmed: boolean; participantCount: number };
  } = {},
): PublicEventPreview {
  const { community, event, participants, slots, worlds } = record;
  const { sourceUrl, posterImageUrl, bannerImageUrl, thumbnailImageUrl } = publicEventUrls(event);
  const communityImageUrl =
    record.communityImageUrl ?? (community === undefined ? undefined : publicProfileCardImage(community));

  return {
    ...optionalField("slug", event.slug),
    title: event.title,
    ...optionalField("venueLabel", event.venueLabel),
    ...publicEventSchedule(event),
    status: event.eventStatus,
    source: {
      sourceType: event.sourceType,
      label: event.sourceLabel,
      ...optionalField("url", sourceUrl),
    },
    worlds: worlds.map(({ world }) => ({
      slug: world.slug,
      displayName: world.displayName,
    })),
    ...optionalField("appearanceConfirmed", options.appearance?.confirmed),
    participantCount: options.appearance?.participantCount ?? participants.length,
    slotCount: slots.length,
    nextSlots: effectivePublicSlots(record)
      .filter(({ slot }) => options.now === undefined || (slot.endAt ?? slot.startAt) >= options.now)
      .sort((first, second) => first.slot.startAt - second.slot.startAt || first.slot.position - second.slot.position)
      .slice(0, 3)
      .map(({ profile, slot }) => ({
        startAt: slot.startAt,
        ...optionalField("endAt", slot.endAt),
        displayLabel: options.appearance ? publicSlotLabel({ profile, slot }) : slot.displayLabel,
        roleLabel: slot.roleLabel,
        ...(options.includeClubCredits && slot.performers
          ? {
              performers: slot.performers.map(({ label, personProfileId }) => {
                const person = personProfileId ? record.visibleLineupPeople?.get(personProfileId) : undefined;
                return person ? { label, personSlug: person.slug } : { label };
              }),
            }
          : {}),
        ...(profile === undefined || slot.performers !== undefined
          ? {}
          : {
              performer: {
                slug: profile.slug,
                displayName: profile.displayName,
              },
            }),
      })),
    ...optionalField("doorsOpenAt", event.scheduleKind === "date_only" ? undefined : event.doorsOpenAt),
    ...optionalField("endAt", event.scheduleKind === "date_only" ? undefined : event.endAt),
    ...optionalField("timezone", event.timezone),
    ...optionalField("communityName", community?.displayName),
    ...optionalField("communitySlug", community?.slug),
    ...optionalField("summary", event.summary),
    ...optionalField("posterImageUrl", posterImageUrl),
    ...optionalField("bannerImageUrl", bannerImageUrl),
    ...optionalField("thumbnailImageUrl", thumbnailImageUrl),
    ...optionalField("communityImageUrl", communityImageUrl),
    ...optionalField("communityAvatarAppearance", record.communityAvatarAppearance),
  };
}

export function toPublicEvent(record: PublicEventRecord, inferEnds = true, playbackOnly = false): PublicEvent | null {
  if (record.event.slug === undefined) {
    return null;
  }

  const roster = new Map<
    Id<"profiles">,
    { outboundLinks: ReturnType<typeof publicProfileOutboundLinks>; streamChoices: PlaybackStream[] }
  >();
  for (const { profile } of [...record.participants, ...record.slots, ...(record.lineupEntries ?? [])]) {
    if (profile !== undefined && !roster.has(profile._id)) {
      roster.set(profile._id, {
        outboundLinks: publicProfileOutboundLinks(profile, "discovery"),
        streamChoices: eventProfileStreamChoices(profile),
      });
    }
  }
  const preview = toPublicEventPreviewFromRecord(record);
  const authoredMediaLinks = (record.event.mediaLinks ?? [])
    .flatMap(safePublicEventMediaLink)
    .filter(
      (link) => record.event.eventStatus !== "cancelled" || !new Set(["watch", "stream", "vrcdn"]).has(link.type),
    );
  const authoredBannerImageUrl = safeHttpsUrl(record.event.bannerImageUrl);
  const authoredThumbnailImageUrl = safePublicImageUrl(record.event.thumbnailImageUrl);

  return {
    ...preview,
    id: record.event._id,
    lineup: playbackOnly ? [] : publicLineup(record, inferEnds),
    slug: record.event.slug,
    watchMode: record.event.watchMode ?? "event_stream",
    watchSurfaceEnabled: record.event.scheduleKind !== "date_only" && (record.event.watchSurfaceEnabled ?? false),
    ...optionalField("authoredBannerImageUrl", authoredBannerImageUrl),
    ...optionalField("authoredThumbnailImageUrl", authoredThumbnailImageUrl),
    authoredMediaLinks,
    mediaLinks: createPublicEventMediaLinks(authoredMediaLinks, record.mediaProgram, record.mediaOutputs ?? []),
    worlds: record.worlds.map(({ association, world }) => {
      const heroImageUrl = safeHttpsUrl(world.heroImageUrl);

      return {
        slug: world.slug,
        displayName: world.displayName,
        tags: world.tags,
        association: {
          sourceType: association.sourceType,
          confirmationState:
            association.confirmationState === "confirmed" ? ("confirmed" as const) : ("unconfirmed" as const),
          ...optionalField(
            "confirmedAt",
            association.confirmationState === "confirmed" ? association.confirmedAt : undefined,
          ),
        },
        ...optionalField("summary", world.summary),
        ...optionalField("heroImageUrl", heroImageUrl),
      };
    }),
    participants: record.participants.map(({ association, avatarAppearance, imageUrl: projectedImageUrl, profile }) => {
      const sourceUrl = safeHttpsUrl(association.sourceUrl);
      const imageUrl = projectedImageUrl ?? publicProfileCardImage(profile);

      return {
        slug: profile.slug,
        displayName: profile.displayName,
        outboundLinks: roster.get(profile._id)!.outboundLinks,
        roleLabel: association.roleLabel,
        trustLabel: getProfileTrustLabel(profile.claimState, profile.creationSource),
        ...optionalField("imageUrl", imageUrl),
        ...optionalField("avatarAppearance", avatarAppearance),
        source: {
          sourceType: association.sourceType,
          label: association.sourceLabel,
          ...optionalField("url", sourceUrl),
        },
      };
    }),
    slots: effectivePublicSlots(record, inferEnds)
      .sort((first, second) => first.slot.startAt - second.slot.startAt || first.slot.position - second.slot.position)
      .map(({ avatarAppearance, imageUrl: projectedImageUrl, profile, slot }) => {
        const sourceUrl = safeHttpsUrl(slot.sourceUrl);
        const imageUrl = projectedImageUrl ?? (profile === undefined ? undefined : publicProfileCardImage(profile));

        return {
          playbackKey: slot._id,
          ...optionalField(
            "stream",
            profile === undefined ||
              record.event.eventStatus === "cancelled" ||
              record.event.publicationState !== "published"
              ? undefined
              : resolveEventStream(roster.get(profile._id)!.streamChoices, slot.selectedStreamId),
          ),
          position: slot.position,
          startAt: slot.startAt,
          ...optionalField("endAt", slot.endAt),
          displayLabel: slot.displayLabel,
          roleLabel: slot.roleLabel,
          discord: createDiscordTimestampSet(slot.startAt),
          // The profile selects a stream, but a shared set is billed to the whole lineup.
          ...(profile === undefined || (playbackOnly && slot.performers !== undefined)
            ? {}
            : {
                performer: {
                  slug: profile.slug,
                  displayName: profile.displayName,
                  outboundLinks: roster.get(profile._id)!.outboundLinks,
                  trustLabel: getProfileTrustLabel(profile.claimState, profile.creationSource),
                  ...optionalField("imageUrl", imageUrl),
                  ...optionalField("avatarAppearance", avatarAppearance),
                },
              }),
          source: {
            sourceType: slot.sourceType,
            label: slot.sourceLabel,
            ...optionalField("url", sourceUrl),
          },
        };
      }),
  };
}

export function isPublicEventPerformer(profile: Doc<"profiles"> | null): profile is Doc<"profiles"> {
  return profile !== null && profile.profileType === "person" && canReadProfile("public", profile);
}

export function publicEventCommunityImage(
  community: Doc<"profiles">,
  media: Awaited<ReturnType<typeof getPublicProfileMediaKit>>,
) {
  const image =
    media.compactDisplay === "logo"
      ? (media.primaryLogo?.imageUrl ?? media.profileImage?.imageUrl)
      : (media.profileImage?.imageUrl ?? media.primaryLogo?.imageUrl);
  return image ?? publicProfileCardImage(community, media.automaticAvatarImageUrl);
}

export async function getPublicEventCommunityImage(db: DatabaseReader, community: Doc<"profiles">) {
  return publicEventCommunityImage(community, await getPublicProfileMediaKit(db, community, { surface: "discovery" }));
}
