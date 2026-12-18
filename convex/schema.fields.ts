import {
  eventMediaComplianceGateStateValidator,
  eventMediaSecretStorageValidator,
  eventMediaVrcdnRegionValidator,
} from "./_eventMediaControl";
import { v } from "convex/values";

const claimState = v.union(v.literal("unclaimed"), v.literal("claimed_unverified"), v.literal("claimed_verified"));

export const publicationState = v.union(v.literal("draft_private"), v.literal("published"));

export const eventStatus = v.union(v.literal("scheduled"), v.literal("cancelled"));

// `archived` is its own state rather than a reuse of `suppressed`, which carries
// a specific meaning: somebody asked to be hidden, and the audit trail says a
// moderator agreed. Archival is the operator saying this row should not exist --
// a name that is a pasted URL, a placeholder that is not a person. Collapsing
// the two would make "why is this hidden" unanswerable a year from now, and
// would put fabricated take-down records in the moderation history.
const publicSurfacingState = v.union(
  v.literal("public"),
  v.literal("opted_out"),
  v.literal("suppressed"),
  v.literal("archived"),
);

const fieldVisibilityState = v.union(v.literal("public"), v.literal("unlisted"), v.literal("private"));

export const creationSource = v.union(
  v.literal("self"),
  v.literal("community"),
  v.literal("concierge"),
  v.literal("import"),
  v.literal("moderator"),
);

export const sourceType = v.union(
  v.literal("owner"),
  v.literal("community"),
  v.literal("partner"),
  v.literal("moderator"),
  v.literal("import"),
);

export const profileType = v.union(v.literal("person"), v.literal("community"));

export const worldVisibilityStatus = v.union(
  v.literal("unknown"),
  v.literal("private"),
  v.literal("community_labs"),
  v.literal("public"),
);

export const platformCompatibility = v.union(v.literal("pc"), v.literal("android"), v.literal("ios"));

export const worldCreatorRole = v.union(
  v.literal("world_author"),
  v.literal("builder"),
  v.literal("venue_operator"),
  v.literal("community_operator"),
  v.literal("media_credit"),
  v.literal("storefront_owner"),
);

const websiteAndStoreLinks = [
  v.literal("website"),
  v.literal("gumroad"),
  v.literal("jinxxy"),
  v.literal("payhip"),
  v.literal("woocommerce"),
  v.literal("kofi"),
  v.literal("patreon"),
  v.literal("commissions"),
  v.literal("generic_store"),
  v.literal("other"),
] as const;

export const worldLinkType = v.union(v.literal("vrchat_world"), ...websiteAndStoreLinks);

const profileLinkType = v.union(
  v.literal("vrchat_profile"),
  v.literal("vrcdn"),
  v.literal("discord"),
  v.literal("soundcloud"),
  v.literal("mixcloud"),
  v.literal("twitch"),
  v.literal("youtube"),
  v.literal("spotify"),
  v.literal("bandcamp"),
  v.literal("instagram"),
  v.literal("linktree"),
  ...websiteAndStoreLinks,
);

export const linkSource = v.union(
  v.literal("owner_authored"),
  v.literal("reviewed"),
  v.literal("partner_provided"),
  // Matches `profileAssetSource` and `profileGenreSource`, which already carry
  // this variant. A community submission is one signed-in person adding
  // somebody else's profile, so its links are neither owner-authored nor
  // reviewed, and this union was the only one of the three missing the value.
  v.literal("community_submitted"),
);

const profileLinkPresentation = v.union(v.literal("icon"), v.literal("copy"));

const profileGenreSource = v.union(
  v.literal("owner_selected"),
  v.literal("community_submitted"),
  v.literal("partner_import"),
  v.literal("manual_review"),
  v.literal("llm_suggested"),
);

const profileGenreConfidence = v.union(v.literal("high"), v.literal("medium"), v.literal("low"));

const profileGenre = v.object({
  slug: v.string(),
  displayName: v.string(),
  displayLabel: v.optional(v.string()),
  aliases: v.optional(v.array(v.string())),
  parentGenreSlugs: v.optional(v.array(v.string())),
  featured: v.optional(v.boolean()),
  source: profileGenreSource,
  confidence: profileGenreConfidence,
  explicit: v.boolean(),
  externalIds: v.optional(
    v.object({
      musicBrainzGenreId: v.optional(v.string()),
      wikidataQid: v.optional(v.string()),
      discogsStyleId: v.optional(v.string()),
      everyNoiseId: v.optional(v.string()),
      rateYourMusicGenreId: v.optional(v.string()),
      allMusicStyleId: v.optional(v.string()),
    }),
  ),
});

export const profileAssetSource = v.union(
  v.literal("owner_authored"),
  v.literal("community_submitted"),
  v.literal("partner_provided"),
  v.literal("moderator"),
  v.literal("import"),
  v.literal("concierge"),
);

export const profileAssetVisibility = v.union(v.literal("public"), v.literal("unlisted"), v.literal("private"));

export const profileAssetState = v.union(v.literal("active"), v.literal("deleted"));

export const profileAssetUploadIntentState = v.union(
  v.literal("pending"),
  v.literal("uploaded"),
  v.literal("consumed"),
  v.literal("expired"),
);

export const profileAssetUploadIntentPurpose = v.union(v.literal("owner_publish"), v.literal("community_proposal"));

export const profileMediaSubmissionStatus = v.union(
  v.literal("upload_pending"),
  v.literal("submitted"),
  v.literal("under_review"),
  v.literal("approved"),
  v.literal("rejected"),
  v.literal("withdrawn"),
  v.literal("superseded"),
);

export const profileAssetPlacement = v.union(
  v.literal("profile_image"),
  v.literal("banner"),
  v.literal("primary_logo"),
  v.literal("additional_logo"),
  v.literal("gallery"),
  v.literal("featured"),
);

export const profileAssetDisplayPreference = v.union(v.literal("auto"), v.literal("profile_image"), v.literal("logo"));

export const profileAvatarAppearance = v.object({
  borderEnabled: v.boolean(),
  borderColor: v.string(),
  borderWidthPx: v.optional(v.number()),
  borderSoftnessPx: v.optional(v.number()),
  radiusPercent: v.number(),
});

export const profilePublicSection = v.union(
  v.literal("about"),
  v.literal("events"),
  v.literal("links"),
  v.literal("media_kit"),
  v.literal("worlds"),
  v.literal("details"),
);

export const eventSourceType = v.union(
  v.literal("contributor"),
  v.literal("manual"),
  v.literal("community"),
  v.literal("partner"),
  v.literal("import"),
  v.literal("ai_suggested"),
);

export const discoverySourceType = v.union(
  v.literal("contributor"),
  v.literal("owner"),
  v.literal("community"),
  v.literal("partner"),
  v.literal("moderator"),
  v.literal("import"),
  v.literal("manual"),
  v.literal("ai_suggested"),
);

export const eventMediaLinkType = v.union(
  v.literal("event_page"),
  v.literal("watch"),
  v.literal("stream"),
  v.literal("vrcdn"),
  v.literal("discord"),
  v.literal("ticket"),
  v.literal("other"),
);

export const eventMediaLinkPresentation = v.union(v.literal("open"), v.literal("copy"));

export const eventMediaLinks = v.array(
  v.object({
    type: eventMediaLinkType,
    label: v.string(),
    url: v.string(),
    presentation: eventMediaLinkPresentation,
  }),
);

export const eventWorldConfirmationState = v.union(
  v.literal("unconfirmed"),
  v.literal("confirmed"),
  v.literal("disputed"),
);

export const eventParticipantConfirmationState = v.union(
  v.literal("unconfirmed"),
  v.literal("confirmed"),
  v.literal("disputed"),
);

export const eventSlotReviewState = v.union(v.literal("draft"), v.literal("confirmed"), v.literal("disputed"));

export const communityCapability = v.union(
  v.literal("edit_community_profile"),
  v.literal("manage_profile"),
  v.literal("manage_roster"),
  v.literal("manage_events"),
  v.literal("host_events"),
  v.literal("manage_event_media"),
  v.literal("view_event_operations"),
  v.literal("manage_staff"),
  v.literal("manage_integrations"),
  v.literal("manage_billing"),
);

export const communityAuthorityState = v.union(v.literal("active"), v.literal("revoked"));

export const profileOwnerState = v.union(v.literal("active"), v.literal("revoked"));

export const accountFeature = v.union(
  v.literal("super_admin"),
  v.literal("view_private_seed_lookup"),
  v.literal("use_temporal_parsing_beta"),
  v.literal("media_reviewer"),
  v.literal("trusted_publisher"),
  v.literal("trusted_contributor"),
);

export const temporalParseJobStatus = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("succeeded"),
  v.literal("failed"),
);

export const temporalParseOutcome = v.union(
  v.literal("resolved"),
  v.literal("needs_clarification"),
  v.literal("no_plan"),
  v.literal("provider_error"),
  v.literal("invalid_plan"),
  v.literal("timeout"),
);

export const accountFeatureGrantState = v.union(v.literal("active"), v.literal("revoked"));

export const seedHandoffInvitationState = v.union(v.literal("active"), v.literal("accepted"), v.literal("revoked"));

export const profileClaimMethod = v.union(
  v.literal("discord_person"),
  v.literal("discord_community"),
  v.literal("discord_community_admin"),
  v.literal("vrchat_user_proof"),
  v.literal("vrchat_group_proof"),
  v.literal("vrclinking_attestation"),
  v.literal("handoff_invitation"),
  v.literal("manual"),
);

export const profileClaimRequestState = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("rejected"),
  v.literal("expired"),
);

export const profileVerificationTargetType = v.union(
  v.literal("vrchat_user"),
  v.literal("vrchat_group"),
  v.literal("vrclinking"),
);

export const profileVerificationAttemptState = v.union(
  v.literal("pending"),
  v.literal("verified"),
  v.literal("failed"),
  v.literal("expired"),
);

export const profileVerificationEvidenceSource = v.union(
  v.literal("discord_api"),
  v.literal("discord_oauth"),
  v.literal("discord_bot"),
  v.literal("vrchat_api"),
  v.literal("vrclinking"),
  v.literal("manual"),
);

// An external asset a user can prove control of. Deliberately independent of
// profile type: one Discord guild can back several community profiles, and one
// community can hold several guilds and VRChat groups.
export const externalAssetType = v.union(
  v.literal("discord_guild"),
  v.literal("vrchat_group"),
  v.literal("vrchat_user"),
);

// Ordered weakest to strongest by `externalControlLevelRank` in
// `_externalControl.ts`. `self` means the user proved they are that account.
export const externalControlLevel = v.union(
  v.literal("manager"),
  v.literal("administrator"),
  v.literal("owner"),
  v.literal("self"),
);

export const externalControlProofState = v.union(v.literal("active"), v.literal("stale"), v.literal("revoked"));

export const profileExternalLinkRole = v.union(v.literal("primary"), v.literal("secondary"));

export const profileExternalLinkState = v.union(v.literal("active"), v.literal("removed"));

export const suppressionRequestType = v.union(v.literal("owner_opt_out"), v.literal("pre_claim_safety"));

export const suppressionRequestState = v.union(
  v.literal("submitted"),
  v.literal("under_review"),
  v.literal("accepted"),
  v.literal("rejected"),
);

// Deliberately excludes the two suppression topics. `/support` presents all six
// in one selector, but opt-out and safety review keep writing
// `profileSuppressionRequests`, because accepting one of those retracts profiles
// from discovery. A feedback row sharing that table could be accepted by the
// same operator action and quietly opt a profile out.
export const supportRequestTopic = v.union(
  v.literal("ownership_dispute"),
  v.literal("transfer"),
  v.literal("recovery"),
  v.literal("feedback"),
);

export const supportRequestFields = {
  topic: supportRequestTopic,
  profileSlug: v.optional(v.string()),
  // Resolved from the profile when the slug finds one, and taken from the
  // requester otherwise. The digest needs it to link `/c/` rather than `/p/`,
  // which are separate routes that each fetch by type, so the wrong one is a
  // 404 for exactly the disputes that concern communities.
  profileType: v.optional(profileType),
  displayName: v.optional(v.string()),
  requesterContact: v.optional(v.string()),
  message: v.string(),
};

export const vocabularyScope = v.union(
  v.literal("profile_tag"),
  v.literal("profile_genre"),
  v.literal("person_role"),
  v.literal("community_category"),
  v.literal("community_subtype"),
  v.literal("event_participant_role"),
  v.literal("event_tag"),
  v.literal("world_tag"),
  v.literal("world_creator_role"),
  v.literal("discovery_facet"),
);

export const vocabularySource = v.union(
  v.literal("seeded"),
  v.literal("user_created"),
  v.literal("reviewed"),
  v.literal("imported"),
);

export const searchEntityType = v.union(v.literal("profile"), v.literal("world"), v.literal("event"));

export const shortLinkTargetType = v.union(v.literal("profile"), v.literal("world"), v.literal("event"));

export const searchPublicState = v.union(v.literal("public"), v.literal("hidden"));

export const featuredPlacementSlot = v.union(
  v.literal("home_hero"),
  v.literal("home_event_wall"),
  v.literal("discover_hero"),
  v.literal("discover_rail"),
);

export const featuredPlacementState = v.union(v.literal("active"), v.literal("inactive"));

export const authSubject = v.object({
  tokenIdentifier: v.string(),
  issuer: v.string(),
  subject: v.string(),
  displayName: v.optional(v.string()),
});

export const eventMediaOutputCredential = v.object({
  storage: eventMediaSecretStorageValidator,
  secretRef: v.string(),
  authorizedAt: v.optional(v.number()),
  authorizedBy: v.optional(authSubject),
});

export const eventMediaVrcdnSetup = v.object({
  ingestRegion: v.optional(eventMediaVrcdnRegionValidator),
  targetVideoBitrateKbps: v.optional(v.number()),
  keyframeIntervalSeconds: v.optional(v.union(v.literal(1), v.literal(2))),
  audioSampleRateHz: v.optional(v.literal(48000)),
  targetAudioBitrateKbps: v.optional(v.number()),
});

export const eventMediaOutputCompliance = v.object({
  sourceConsent: eventMediaComplianceGateStateValidator,
  destinationAuthority: eventMediaComplianceGateStateValidator,
  providerRules: eventMediaComplianceGateStateValidator,
  rightsClearedMedia: eventMediaComplianceGateStateValidator,
});

export const fieldVisibility = v.object({
  aliases: v.optional(fieldVisibilityState),
  tags: v.optional(fieldVisibilityState),
  genres: v.optional(fieldVisibilityState),
  headline: v.optional(fieldVisibilityState),
  bio: v.optional(fieldVisibilityState),
  about: v.optional(fieldVisibilityState),
  avatarImageUrl: v.optional(fieldVisibilityState),
  bannerImageUrl: v.optional(fieldVisibilityState),
  outboundLinks: v.optional(fieldVisibilityState),
  region: v.optional(fieldVisibilityState),
  timezone: v.optional(fieldVisibilityState),
  personPronouns: v.optional(fieldVisibilityState),
  personRoleTags: v.optional(fieldVisibilityState),
  communitySubtype: v.optional(fieldVisibilityState),
  communityCategoryTags: v.optional(fieldVisibilityState),
  mediaKit: v.optional(fieldVisibilityState),
});

export const sharedProfileFields = {
  primaryGroupReference: v.optional(
    v.object({
      url: v.string(),
      key: v.string(),
      contributorUserId: v.optional(v.id("users")),
      inferred: v.optional(v.boolean()),
    }),
  ),
  primaryGroupSelectionDisabled: v.optional(v.boolean()),
  inferredGroupContributorUserId: v.optional(v.id("users")),
  slug: v.string(),
  displayName: v.string(),
  sortName: v.string(),
  aliases: v.array(v.string()),
  searchAliases: v.optional(v.array(v.string())),
  tags: v.array(v.string()),
  genres: v.optional(v.array(profileGenre)),
  headline: v.optional(v.string()),
  bio: v.optional(v.string()),
  about: v.optional(v.string()),
  avatarImageUrl: v.optional(v.string()),
  imageFallback: v.optional(
    v.object({
      disabled: v.boolean(),
      vrchatGroupKey: v.optional(v.string()),
      discordGuildKey: v.optional(v.string()),
    }),
  ),
  bannerImageUrl: v.optional(v.string()),
  outboundLinks: v.optional(
    v.array(
      v.object({
        type: profileLinkType,
        label: v.string(),
        labelMode: v.optional(v.union(v.literal("automatic"), v.literal("custom"))),
        url: v.string(),
        handle: v.optional(v.string()),
        presentation: v.optional(profileLinkPresentation),
        source: linkSource,
      }),
    ),
  ),
  region: v.optional(v.string()),
  timezone: v.optional(v.string()),
  claimState,
  publicationState,
  publicSurfacingState,
  publicSurfacingUpdatedAt: v.optional(v.number()),
  publicSurfacingReason: v.optional(v.string()),
  fieldVisibility: v.optional(fieldVisibility),
  creationSource,
  sourceAttribution: v.optional(
    v.object({
      submittedAt: v.number(),
      submitter: v.object({
        tokenIdentifier: v.string(),
        issuer: v.string(),
        subject: v.string(),
        displayName: v.optional(v.string()),
      }),
    }),
  ),
  // Mutations must set claimedAt/publishedAt with state transitions
  // and patch updatedAt on every profile write.
  claimedAt: v.optional(v.number()),
  publishedAt: v.optional(v.number()),
  updatedAt: v.number(),
};
