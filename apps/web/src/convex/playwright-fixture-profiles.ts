import type { PublicProfile } from "@/app/_components/profile-public-page";
import {
  personSlug,
  basicBitSlug,
  longNameSlug,
  communitySlug,
  worldSlug,
  auroraAvatarAppearance,
  eventPreview,
} from "./playwright-fixture-catalog";
import { type FixturePersonProfile, generatedFixtureProfiles } from "./playwright-generated-people";

export const auroraProfileImage = {
  assetId: "fixture-aurora-profile-image",
  detailsUrl: "/playwright-dj-aurora#media-fixture-aurora-profile-image",
  label: "Aurora press portrait",
  caption: "Warm-room portrait for lineups and editorial coverage.",
  altText: "DJ Aurora framed by violet light and a warm orange glow.",
  credit: "Artwork by Afterglow Studio",
  creditUrl: "https://example.invalid/afterglow-studio",
  mimeType: "image/svg+xml",
  byteSize: 92_000,
  downloadMimeType: "image/png",
  downloadByteSize: 184_000,
  sourcePreserved: true,
  imageUrl: "/api/e2e/fixture-assets/fixture-aurora-profile-image",
  downloadUrl: "/api/v0/profiles/playwright-dj-aurora/assets/fixture-aurora-profile-image/file?download=1",
};

export const auroraPrimaryLogo = {
  assetId: "fixture-aurora-primary-logo",
  detailsUrl: "/playwright-dj-aurora#media-fixture-aurora-primary-logo",
  label: "Primary logo",
  caption: "Aurora wordmark for event flyers and lineup cards.",
  altText: "AURORA wordmark in white over violet and cyan light.",
  creditUrl: "https://example.invalid/aurora-source",
  mimeType: "image/svg+xml",
  byteSize: 24_000,
  downloadMimeType: "image/svg+xml",
  downloadByteSize: 24_000,
  sourcePreserved: true,
  imageUrl: "/api/e2e/fixture-assets/fixture-aurora-primary-logo",
  downloadUrl: "/api/v0/profiles/playwright-dj-aurora/assets/fixture-aurora-primary-logo/file?download=1",
};

export const auroraAdditionalLogo = {
  assetId: "fixture-aurora-alt-logo",
  detailsUrl: "/playwright-dj-aurora#media-fixture-aurora-alt-logo",
  label: "Square mark",
  altText: "Square Aurora monogram in warm orange light.",
  credit: "Aurora Studio",
  mimeType: "image/png",
  byteSize: 96_000,
  sourcePreserved: false,
  imageUrl: "/api/e2e/fixture-assets/fixture-aurora-alt-logo",
  downloadUrl: "/api/v0/profiles/playwright-dj-aurora/assets/fixture-aurora-alt-logo/file?download=1",
};

export const auroraUncreditedMedia = {
  assetId: "fixture-aurora-uncredited-media",
  detailsUrl: "/playwright-dj-aurora#media-fixture-aurora-uncredited-media",
  label: "Uncredited mark",
  altText: "Square Aurora monogram in warm orange light.",
  mimeType: "image/png",
  byteSize: 96_000,
  sourcePreserved: false,
  imageUrl: "/api/e2e/fixture-assets/fixture-aurora-alt-logo",
  downloadUrl: "/api/v0/profiles/playwright-dj-aurora/assets/fixture-aurora-uncredited-media/file?download=1",
};

function submittedAttribution() {
  return {
    trustLabel: "community_submitted" as const,
    updatedAt: Date.UTC(2026, 7, 26, 12, 0, 0),
    source: {
      sourceType: "community" as const,
      label: "Community submitted",
      submittedAt: Date.UTC(2025, 0, 1, 12, 0, 0),
    },
  };
}

export const personProfile: FixturePersonProfile = {
  id: "fixture-profile-dj-aurora",
  profileType: "person",
  slug: personSlug,
  displayName: "DJ Aurora",
  aliases: ["Aurora", "Auralight"],
  tags: ["DJ", "Melodic House", "EU"],
  genres: [
    {
      slug: "melodic-house",
      displayName: "Melodic House",
    },
  ],
  headline: "Melodic house sets for late-night VRChat floors.",
  bio: "Melodic house DJ playing warm, vocal-led sets across VRChat club nights.",
  about: "Known for sunrise handoffs, soft-focus visuals, and long blends that keep the room moving.",
  region: "EU",
  timezone: "UTC+1",
  avatarImageUrl: auroraProfileImage.imageUrl,
  shareCardAvatarImageUrl: "/api/e2e/fixture-assets/fixture-aurora-profile-image-raster",
  ...submittedAttribution(),
  outboundLinks: [
    {
      type: "vrchat_profile",
      label: "VRChat profile",
      url: "https://vrchat.com/home/user/usr_00000000-0000-4000-8000-000000000001",
      source: "reviewed",
    },
    {
      type: "discord",
      label: "Discord: djaurora",
      url: "https://discord.com/users/100000000000000001",
      source: "owner_authored",
    },
    {
      type: "soundcloud",
      label: "DJ Aurora SoundCloud",
      url: "https://soundcloud.com/dj-aurora-example",
      source: "owner_authored",
    },
    {
      type: "twitch",
      label: "Twitch",
      url: "https://www.twitch.tv/dj_aurora",
      source: "owner_authored",
    },
    {
      type: "vrcdn",
      label: "VRCDN",
      url: "https://stream.vrcdn.live/live/dj-aurora.live.ts",
      source: "owner_authored",
    },
    {
      type: "vrcdn",
      label: "Suggested VRCDN",
      url: "https://stream.vrcdn.live/live/suggested-aurora.live.ts",
      source: "community_submitted",
    },
    {
      type: "commissions",
      label: "Booking inquiries",
      url: "https://example.invalid/dj-aurora-bookings",
      source: "reviewed",
    },
  ],
  appearance: {
    sectionOrder: ["links", "about", "events", "media_kit", "worlds", "details"],
  },
  worldCredits: [
    {
      slug: worldSlug,
      displayName: "Neon Harbor",
      heroImageUrl: "/api/e2e/fixture-assets/fixture-neon-harbor-world-image",
      roles: ["media_credit"],
      tags: ["Club world", "Cyberpunk", "Dance floor"],
      summary: "Cyberpunk harbor club world with layered dance floors and quiet balcony corners.",
      sourceLabel: "Community credit",
    },
  ],
  mediaKit: {
    profileImage: auroraProfileImage,
    featuredAsset: auroraProfileImage,
    primaryLogo: auroraPrimaryLogo,
    additionalLogos: [auroraAdditionalLogo],
    logos: [auroraPrimaryLogo, auroraAdditionalLogo],
    assets: [auroraProfileImage, auroraPrimaryLogo, auroraAdditionalLogo, auroraUncreditedMedia],
    galleryAssets: [auroraProfileImage, auroraPrimaryLogo, auroraAdditionalLogo, auroraUncreditedMedia],
    logoZipUrl: "/api/v0/profiles/playwright-dj-aurora/logos.zip",
    compactDisplay: "profile_image",
    avatarAppearance: auroraAvatarAppearance,
  },
  upcomingEvents: [eventPreview],
  hostedEvents: [],
  twitchLive: {
    status: "live",
    title: "Afterglow Harbor warm-up",
    viewerCount: 184,
    startedAt: "2026-06-15T01:15:00.000Z",
    gameName: "VRChat",
  },
  // Live on both at once, which is the layout worth having screenshot evidence
  // of: the Twitch block and the VRCDN block each carry their own badge, and
  // this is the only fixture where they stack.
  vrcdnLive: { "dj-aurora": "live" as const },
  person: {
    pronouns: "she/they",
    roleTags: ["DJ", "Producer", "Host"],
  },
};

export const basicBitProfile: FixturePersonProfile = {
  profileType: "person",
  slug: basicBitSlug,
  displayName: "BASICBIT",
  aliases: ["BASIC"],
  searchAliases: ["basic_bit", "basicbit", "lineup"],
  accentColor: "#67e8f9",
  secondaryColor: "#c084fc",
  tags: ["Software Dev", "3D Designer", "VRDJ"],
  genres: [
    {
      slug: "drum-and-bass",
      displayName: "Drum and Bass",
      displayLabel: "DnB",
      featured: true,
    },
    {
      slug: "house",
      displayName: "House",
    },
    {
      slug: "techno",
      displayName: "Techno",
    },
    {
      slug: "bass-music",
      displayName: "Bass",
    },
    {
      slug: "140",
      displayName: "140",
    },
    {
      slug: "trap",
      displayName: "Trap",
    },
    {
      slug: "space-bass",
      displayName: "Space Bass",
    },
    {
      slug: "midtempo",
      displayName: "Midtempo",
    },
    {
      slug: "uk-garage",
      displayName: "UK Garage",
      displayLabel: "UKG",
    },
    {
      slug: "dancefloor-drum-and-bass",
      displayName: "Dancefloor Drum and Bass",
      displayLabel: "Dancefloor",
    },
    {
      slug: "neurofunk",
      displayName: "Neurofunk",
    },
  ],
  headline: "Software Dev | 3D Designer | VRDJ",
  bio: "Multigenre DJ but I really love DnB <3",
  avatarImageUrl: "/seed/fixture-avatar-velvet-circuit.svg",
  trustLabel: "claimed_verified",
  outboundLinks: [
    {
      type: "vrchat_profile",
      label: "VRChat: BASICBIT",
      url: "https://vrchat.com/home/user/usr_de6af2ae-8bdf-4aa9-89ae-8af79e2aa405",
      source: "owner_authored",
    },
    {
      type: "discord",
      label: "Discord",
      handle: "basic_bit",
      url: "https://discord.com",
      source: "owner_authored",
    },
    {
      type: "website",
      label: "Website",
      url: "https://basicbit.net/",
      source: "owner_authored",
    },
    {
      type: "vrcdn",
      label: "VRCDN stream",
      url: "https://stream.vrcdn.live/live/basicbit.live.ts",
      source: "owner_authored",
    },
    {
      type: "twitch",
      label: "Twitch",
      url: "https://www.twitch.tv/basic_bit",
      source: "owner_authored",
    },
  ],
  worldCredits: [],
  upcomingEvents: [],
  hostedEvents: [],
  mediaKit: {
    additionalLogos: [],
    assets: [],
    avatarAppearance: {
      borderEnabled: true,
      borderColor: "#67e8f9",
      borderWidthPx: 4,
      borderSoftnessPx: 8,
      radiusPercent: 18,
    },
    compactDisplay: "profile_image",
    galleryAssets: [],
    logos: [],
  },
  person: {
    roleTags: ["Software Dev", "3D Designer", "VRDJ"],
  },
};

const longNameProfile: FixturePersonProfile = {
  profileType: "person",
  slug: longNameSlug,
  displayName: "Princess Starlight Interstellar Bassline Orchestra",
  aliases: ["Starlight Bassline", "PSIBO"],
  searchAliases: ["princess starlight", "interstellar bassline", "psibo", "lineup"],
  accentColor: "#f0abfc",
  secondaryColor: "#93c5fd",
  tags: ["DJ", "Long-name test", "VRDJ"],
  genres: [
    {
      slug: "drum-and-bass",
      displayName: "Drum and Bass",
      displayLabel: "DnB",
      featured: true,
    },
    {
      slug: "liquid-drum-and-bass",
      displayName: "Liquid Drum and Bass",
      displayLabel: "Liquid DnB",
    },
    {
      slug: "jungle",
      displayName: "Jungle",
    },
  ],
  headline: "Long-form display name fixture for lookup layout checks.",
  bio: "Fixture profile used to make sure dense lookup rows survive surprisingly long DJ names.",
  trustLabel: "claimed_unverified",
  outboundLinks: [
    {
      type: "vrchat_profile",
      label: "VRChat profile",
      url: "https://vrchat.com/home/user/usr_00000000-0000-4000-8000-000000000099",
      source: "reviewed",
    },
    {
      type: "discord",
      label: "Discord",
      handle: "starlight_bassline",
      url: "https://discord.com/users/100000000000000099",
      source: "owner_authored",
    },
    {
      type: "website",
      label: "Website",
      url: "https://example.invalid/starlight-bassline",
      source: "owner_authored",
    },
  ],
  worldCredits: [],
  upcomingEvents: [],
  hostedEvents: [],
  person: {
    roleTags: ["DJ", "VRDJ"],
  },
};

export const sparseImportedProfile: FixturePersonProfile = {
  profileType: "person",
  slug: "playwright-sparse-import",
  displayName: "Sparse Import",
  aliases: [],
  searchAliases: ["sparse imported entry"],
  tags: [],
  genres: [],
  trustLabel: "unclaimed",
  outboundLinks: [],
  worldCredits: [],
  upcomingEvents: [],
  hostedEvents: [],
  person: {
    roleTags: [],
  },
};
const maxShareCardProfile: FixturePersonProfile = {
  profileType: "person",
  slug: "playwright-max-share-card",
  displayName: "W".repeat(80),
  aliases: [],
  tags: [],
  genres: [],
  headline: "W".repeat(200),
  avatarImageUrl: "/api/e2e/fixture-assets/fixture-aurora-profile-image-webp",
  trustLabel: "unclaimed",
  outboundLinks: [],
  worldCredits: [],
  upcomingEvents: [],
  hostedEvents: [],
  person: { roleTags: [] },
};
export const personProfiles = [
  personProfile,
  basicBitProfile,
  longNameProfile,
  sparseImportedProfile,
  maxShareCardProfile,
  ...generatedFixtureProfiles,
];

export const communityProfile: Extract<PublicProfile, { profileType: "community" }> = {
  bannerImageUrl: "/api/e2e/fixture-assets/fixture-afterglow-event-banner",
  id: "fixture-profile-afterglow",
  profileType: "community",
  slug: communitySlug,
  displayName: "Afterglow Social",
  aliases: ["Afterglow", "AGS"],
  tags: ["Club", "Weekend", "Friends"],
  genres: [],
  headline: "A warm VRChat club night for music-first communities.",
  bio: "Music-first VRChat club night with warm rooms, late sets, and community-hosted weekends.",
  about: "Afterglow keeps the focus on friendly floors, clear event listings, and DJs who like a slower build.",
  region: "Global",
  timezone: "UTC",
  avatarImageUrl: "/api/e2e/fixture-assets/fixture-afterglow-event-poster",
  ...submittedAttribution(),
  outboundLinks: [
    {
      type: "website",
      label: "Afterglow event archive",
      url: "https://example.invalid/afterglow-events",
      source: "owner_authored",
    },
  ],
  appearance: {
    sectionOrder: ["events", "about", "links", "worlds", "details", "media_kit"],
  },
  worldCredits: [
    {
      slug: worldSlug,
      displayName: "Neon Harbor",
      heroImageUrl: "/api/e2e/fixture-assets/fixture-neon-harbor-world-image",
      roles: ["world_author"],
      tags: ["Club world", "Cyberpunk", "Dance floor"],
      summary: "Cyberpunk harbor club world with layered dance floors and quiet balcony corners.",
      sourceLabel: "Community credit",
    },
  ],
  upcomingEvents: [],
  hostedEvents: [eventPreview],
  community: {
    subtype: "Club night",
    categoryTags: ["Music", "Dancing", "Social"],
  },
};

export function toPublicFixturePersonProfile(profile: FixturePersonProfile): Extract<PublicProfile, { profileType: "person" }> {
  const publicProfile = { ...profile };
  delete publicProfile.searchAliases;

  return publicProfile;
}
