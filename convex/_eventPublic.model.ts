import type { DiscordTimestampSet } from "./_discordTimestamps";
import type { PlaybackStream } from "./_eventPlayback";
import { eventSortEndAt } from "./_eventSchedule";
import type { Doc, Id } from "./_generated/dataModel";
import type { PublicProfileAvatarAppearance } from "./_profileAssets";
import { publicProfileOutboundLinks } from "./_profilePublic";

export const EVENT_PREVIEW_DEFAULT_LIMIT = 6;

export const EVENT_ASSOCIATION_LIMIT = 80;

export const EVENT_ASSOCIATION_SCAN_LIMIT = 500;

export const EVENT_PREVIEW_MAX_LIMIT = EVENT_ASSOCIATION_LIMIT;
export const sessionLabel = /^Session \d+$/;

type PublicEventSourceType = "manual" | "community" | "partner" | "import" | "ai_suggested" | "contributor";

export type PublicEventMediaLinkType = "event_page" | "watch" | "stream" | "vrcdn" | "discord" | "ticket" | "other";

type PublicEventMediaLinkPresentation = "open" | "copy";

export type PublicEventRecord = {
  event: Doc<"events">;
  community?: Doc<"profiles">;
  communityImageUrl?: string;
  communityAvatarAppearance?: PublicProfileAvatarAppearance;
  mediaProgram?: Doc<"eventMediaPrograms">;
  mediaOutputs?: Doc<"eventMediaOutputs">[];
  worlds: Array<{ association: Doc<"eventWorlds">; world: Doc<"worlds"> }>;
  participants: PublicEventParticipantRecord[];
  slots: PublicEventSlotRecord[];
  lineupEntries?: PublicEventLineupRecord[];
  visibleLineupPeople?: ReadonlyMap<Id<"profiles">, Doc<"profiles">>;
};

export type PublicEventLineupRecord = {
  entry: Doc<"eventLineupEntries">;
  profile?: Doc<"profiles">;
  imageUrl?: string;
  avatarAppearance?: PublicProfileAvatarAppearance;
};

export type PublicEventParticipantRecord = {
  association: Doc<"eventParticipants">;
  profile: Doc<"profiles">;
  imageUrl?: string;
  avatarAppearance?: PublicProfileAvatarAppearance;
};

export type PublicEventSlotRecord = {
  slot: Doc<"eventSlots">;
  profile?: Doc<"profiles">;
  imageUrl?: string;
  avatarAppearance?: PublicProfileAvatarAppearance;
};

export type PublicEventPreview = {
  venueLabel?: string;
  slug?: string;
  title: string;
  startAt?: number;
  scheduleKind?: "timed" | "date_only";
  eventDate?: string;
  doorsOpenAt?: number;
  endAt?: number;
  timezone?: string;
  status: "scheduled" | "cancelled";
  communityName?: string;
  communitySlug?: string;
  summary?: string;
  posterImageUrl?: string;
  bannerImageUrl?: string;
  thumbnailImageUrl?: string;
  communityImageUrl?: string;
  communityAvatarAppearance?: PublicProfileAvatarAppearance;
  source: {
    sourceType: PublicEventSourceType;
    label: string;
    url?: string;
  };
  worlds: Array<{
    slug: string;
    displayName: string;
  }>;
  appearanceConfirmed?: boolean;
  performerCount?: number;
  participantCount: number;
  slotCount: number;
  nextSlots: Array<{
    startAt: number;
    endAt?: number;
    displayLabel: string;
    roleLabel: string;
    performer?: {
      slug: string;
      displayName: string;
    };
  }>;
};

export type PublicEvent = PublicEventPreview & {
  lineup: PublicEventLineupEntry[];
  id: string;
  slug: string;
  seriesId?: string;
  watchMode: "event_stream" | "performer_sequence";
  watchSurfaceEnabled: boolean;
  authoredBannerImageUrl?: string;
  authoredThumbnailImageUrl?: string;
  authoredMediaLinks: Array<{
    type: PublicEventMediaLinkType;
    label: string;
    url: string;
    presentation: PublicEventMediaLinkPresentation;
  }>;
  mediaLinks: Array<{
    type: PublicEventMediaLinkType;
    label: string;
    url: string;
    presentation: PublicEventMediaLinkPresentation;
  }>;
  worlds: Array<{
    slug: string;
    displayName: string;
    tags: string[];
    summary?: string;
    heroImageUrl?: string;
    association: {
      sourceType: PublicEventSourceType;
      confirmationState: "confirmed" | "unconfirmed";
      confirmedAt?: number;
    };
  }>;
  participants: Array<{
    outboundLinks: ReturnType<typeof publicProfileOutboundLinks>;
    slug: string;
    displayName: string;
    roleLabel: string;
    trustLabel: "community_submitted" | "unclaimed" | "claimed_unverified" | "claimed_verified";
    imageUrl?: string;
    avatarAppearance?: PublicProfileAvatarAppearance;
    source: {
      sourceType: PublicEventSourceType;
      label: string;
      url?: string;
    };
  }>;
  slots: Array<{
    playbackKey: string;
    stream?: PlaybackStream;
    position: number;
    startAt: number;
    endAt?: number;
    displayLabel: string;
    roleLabel: string;
    discord: DiscordTimestampSet;
    performer?: {
      slug: string;
      displayName: string;
      outboundLinks: ReturnType<typeof publicProfileOutboundLinks>;
      trustLabel: "community_submitted" | "unclaimed" | "claimed_unverified" | "claimed_verified";
      imageUrl?: string;
      avatarAppearance?: PublicProfileAvatarAppearance;
    };
    source: {
      sourceType: PublicEventSourceType;
      label: string;
      url?: string;
    };
  }>;
};

export const eventEndsAt = eventSortEndAt;

export type PublicEventLineupEntry = {
  key: string;
  position: number;
  displayLabel: string;
  roleLabel?: string;
  startAt?: number;
  endAt?: number;
  authoredEndAt?: number;
  performers?: Array<{ label: string; personSlug?: string }>;
  performer?: NonNullable<PublicEvent["slots"][number]["performer"]>;
};
