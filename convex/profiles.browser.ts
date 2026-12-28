import { activeBrowserSessionOrNull, requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import { profileAtRoute, communityStatistics, publicEvents, profilePageImages } from "./profiles.public";
import type { Doc } from "./_generated/dataModel";
import { mutation, query, type QueryCtx, type MutationCtx } from "./_generated/server";
import { publicKitAvailable } from "./_mediaReview";
import { toPublicProfileAppearance } from "./_profileAppearance";
import { getProfileAssetDisplayPreference, getPublicProfileMediaKit } from "./_profileAssets";
import { projectProfileLinkDestinations } from "./_profileLinkDestinationCache";
import { userOwnsProfile } from "./_profileOwnership";
import {
  PROFILE_EDITABLE_FIELDS,
  canEditProfileField,
  canReadProfile,
  type ProfileEditableField,
  type ProfilePermissionSubject,
} from "./_profilePermissions";
import { toPublicProfile } from "./_profilePublic";
import { applyProfileEdit, requireProfileForEdit } from "./profiles.edits";
import { assertProfileEditNotSuppressed, previewProfileUpdate } from "./_profileUpdates";
import { getPublicProfileWorldCredits } from "./_profileWorldCredits";
import { getBrowserAdminMode } from "./adminMode";
import {
  profileType,
  apiProfileUpdateArgs,
  assertProfileRevision,
  resolveProfileEditSubject,
  toApiProfileWriteResponse,
} from "./profiles.inputs";
import { v } from "convex/values";

/**
 * The record an editor is about to change, as stored rather than as published.
 *
 * The public projection is the wrong source for a form: it omits private fields,
 * so an editor would see an empty link list, add one, and save an array that
 * silently dropped everything already there. That is exactly the state 405
 * seeded profiles are in.
 *
 * Reading stored values is not a licence to read *private* ones. Every value
 * here belongs to a field `canEditProfileField` has already cleared for this
 * subject, and that check refuses a private field to the community -- so a
 * contributor is shown what they may edit and nothing else, and the form cannot
 * become a way to read a withheld value by opening it.
 */
export const editableProfile = query({
  args: {
    slug: v.string(),
    /**
     * The type the route claims this profile is.
     *
     * Slugs are global, so `/p/<community-slug>/edit` resolves to the community
     * profile and would have edited it happily -- then sent the writer back to a
     * `/p/` path that 404s, because `profilePath` came from the route rather than
     * the record. Refused here, the same way `seedAccess:withheldProfileRecord`
     * refuses a mismatched type, rather than checked in the component.
     */
    profileType: v.optional(profileType),
  },
  handler: async (ctx, args) => {
    const activeSession = await activeBrowserSessionOrNull(ctx);

    if (activeSession === null) {
      return null;
    }

    const profile = await profileAtRoute(ctx.db, args);
    if (profile === null) return null;

    const owns = await userOwnsProfile(ctx.db, profile._id, activeSession.user._id);
    const elevated = !owns && (await getBrowserAdminMode(ctx, activeSession.user._id));
    const subject: ProfilePermissionSubject = elevated ? "moderator" : owns ? "claimed_owner" : "community_submitter";
    const editableFields = PROFILE_EDITABLE_FIELDS.filter((field) => canEditProfileField(subject, profile, field));
    const editable = new Set<string>(editableFields);

    if (editableFields.length === 0) {
      return null;
    }

    const whenEditable = <T,>(field: ProfileEditableField, value: T) => (editable.has(field) ? value : undefined);

    return {
      id: profile._id,
      slug: profile.slug,
      profileType: profile.profileType,
      // Whether the public profile route can render this at all, answered by the
      // predicate that route answers to. A `draft_private`, opted-out or
      // suppressed profile is editable by its owner and 404s for everybody
      // including them, so the editor has to know not to send them there once
      // the save succeeds.
      publiclyViewable: canReadProfile("public", profile),
      canContributeMedia:
        profile.claimState === "unclaimed" && canReadProfile("public", profile) && publicKitAvailable(profile),
      // Sent back with the save, so a second editor is told the profile moved
      // rather than quietly overwriting whatever changed underneath them.
      updatedAt: profile.updatedAt,
      displayName: profile.displayName,
      aliases: whenEditable("aliases", profile.aliases),
      tags: whenEditable("tags", profile.tags),
      headline: whenEditable("headline", profile.headline),
      bio: whenEditable("bio", profile.bio),
      region: whenEditable("region", profile.region),
      timezone: whenEditable("timezone", profile.timezone),
      // The whole link, not just type and url. The form posts this array back,
      // so anything omitted here is dropped on the next save: a custom label
      // becomes the provider's default name, a VRCDN handle has to be re-derived,
      // and a copy-styled link turns into a button.
      primaryGroupUrl: whenEditable("outboundLinks", profile.primaryGroupReference?.url ?? null),
      primaryGroupSelectionDisabled: whenEditable("outboundLinks", profile.primaryGroupSelectionDisabled === true),
      outboundLinks: whenEditable(
        "outboundLinks",
        await projectProfileLinkDestinations(
          ctx.db,
          (profile.outboundLinks ?? []).map((link) => ({
            type: link.type,
            url: link.url,
            label: link.label,
            labelMode: link.labelMode,
            handle: link.handle,
            presentation: link.presentation,
            // Echoed back by the form so an untouched link keeps the provenance it
            // has. Honoured as a claim, never as an assertion.
            source: link.source,
          })),
          profile._id,
        ),
      ),
      person:
        profile.profileType === "person"
          ? whenEditable("person", {
              pronouns: profile.person.pronouns,
              roleTags: profile.person.roleTags,
            })
          : undefined,
      community:
        profile.profileType === "community"
          ? whenEditable("community", {
              subtype: profile.community.subtype,
              categoryTags: profile.community.categoryTags,
            })
          : undefined,
      subject,
      editableFields,
    };
  },
});

function previewMediaKit(
  profile: Doc<"profiles">,
  publicMediaKit: Awaited<ReturnType<typeof getPublicProfileMediaKit>>,
  owns: boolean,
) {
  // Keep the public layout's filtering, but let an owner load its assets even
  // when the persisted profile is not publicly readable.
  const ownerAsset = (asset: (typeof publicMediaKit.assets)[number]) => {
    const imageUrl = `/api/account/media-kit/${encodeURIComponent(profile._id)}/assets/${encodeURIComponent(asset.assetId)}/file`;
    return { ...asset, imageUrl, downloadUrl: `${imageUrl}?download=1` };
  };
  return owns && !canReadProfile("public", profile)
    ? {
        ...publicMediaKit,
        profileImage: publicMediaKit.profileImage ? ownerAsset(publicMediaKit.profileImage) : undefined,
        banner: publicMediaKit.banner ? ownerAsset(publicMediaKit.banner) : undefined,
        featuredAsset: publicMediaKit.featuredAsset ? ownerAsset(publicMediaKit.featuredAsset) : undefined,
        primaryLogo: publicMediaKit.primaryLogo ? ownerAsset(publicMediaKit.primaryLogo) : undefined,
        additionalLogos: publicMediaKit.additionalLogos.map(ownerAsset),
        logos: publicMediaKit.logos.map(ownerAsset),
        assets: publicMediaKit.assets.map(ownerAsset),
        galleryAssets: publicMediaKit.galleryAssets.map(ownerAsset),
        // No authenticated ZIP endpoint exists; individual owner downloads work.
        logoZipUrl: undefined,
      }
    : publicMediaKit;
}

async function browserEditContext(ctx: QueryCtx | MutationCtx, slug: string) {
  const { subject, user } = await requireActiveBrowserSessionSubject(ctx);
  const profile = await requireProfileForEdit(ctx.db, slug);

  const { owns, editSubject } = await resolveProfileEditSubject(
    ctx.db,
    profile,
    user._id,
    undefined,
    Boolean(await getBrowserAdminMode(ctx, user._id)),
  );
  return { subject, user, profile, owns, editSubject };
}

/** Validate and render an unsaved draft without writing profile state. */
export const previewProfileFromBrowser = query({
  args: { slug: v.string(), expectedUpdatedAt: v.number(), ...apiProfileUpdateArgs },
  handler: async (ctx, args) => {
    const { profile, owns, editSubject } = await browserEditContext(ctx, args.slug);
    assertProfileRevision(profile, args.expectedUpdatedAt);
    const draft = previewProfileUpdate(profile, args, editSubject);
    await assertProfileEditNotSuppressed(ctx.db, profile, args);
    const now = Date.now();
    const { telemetry, groupMembership } = await communityStatistics(ctx.db, profile, now);
    const baseProjected = toPublicProfile(draft);
    const projected = {
      ...baseProjected,
      outboundLinks: await projectProfileLinkDestinations(ctx.db, baseProjected.outboundLinks, profile._id),
    };
    const preference = await getProfileAssetDisplayPreference(ctx.db, profile._id);
    const publicMediaKit = await getPublicProfileMediaKit(ctx.db, draft, { preference });
    const mediaKit = previewMediaKit(profile, publicMediaKit, owns);
    const appearance = toPublicProfileAppearance(preference);
    const images = profilePageImages(draft, projected, mediaKit);
    const worldCredits = await getPublicProfileWorldCredits(ctx.db, {
      profileType: profile.profileType,
      slug: profile.slug,
    });
    const { upcomingEvents, hostedEvents } = await publicEvents(ctx.db, profile, now);
    return {
      ...projected,
      ...(telemetry ? { telemetry } : {}),
      ...(groupMembership ? { groupMembership } : {}),
      appearance,
      mediaKit,
      ...images,
      worldCredits,
      upcomingEvents,
      hostedEvents,
    };
  },
});

/**
 * Edit a profile from the browser, as its owner or as the community.
 *
 * One mutation for both, because they are the same operation with a different
 * writer: `canEditProfileField` decides which fields the subject may touch and
 * the link stamp follows from it. Splitting them would mean two sanitizers and
 * two field policies drifting apart, and the community half is the one that
 * exists to correct an unclaimed profile nobody else can.
 *
 * Applies directly rather than queueing for review, matching community
 * submissions, which publish immediately. A queue is a real option later; it is
 * not a prerequisite for a profile being correctable at all.
 */
export const updateProfileFromBrowser = mutation({
  args: {
    slug: v.string(),
    /**
     * The `updatedAt` the editor loaded.
     *
     * The form posts every field group it rendered, so a second person saving a
     * display-name fix would spread stale values over links, tags and roles
     * somebody else changed in the meantime -- and the diff would read those as
     * deliberate, because it compares against the profile as it is now. This
     * refuses the save instead of silently winning it.
     *
     * Required, not optional. A check a caller can decline by omitting the
     * argument is not a check: a cached page still running the previous
     * deployment's bundle, or anything calling the mutation directly, would post
     * the same whole-form payload and skip straight past it -- landing exactly
     * the overwrite this exists to refuse. Every browser save knows the version
     * it loaded, because it had to read the profile to fill the form.
     */
    expectedUpdatedAt: v.number(),
    ...apiProfileUpdateArgs,
  },
  handler: async (ctx, args) => {
    const { subject, user, profile, owns, editSubject } = await browserEditContext(ctx, args.slug);

    const {
      changedFields,
      profile: updatedProfile,
      now,
    } = await applyProfileEdit(ctx, profile, args, editSubject, user._id);

    // No media here. `profileAssets:createUploadIntentForOwnedProfile` is the
    // only browser path to an upload intent and it requires ownership and
    // refuses unclaimed profiles outright, so a community contributor cannot
    // obtain one -- accepting an `assets` argument would be a parameter no
    // caller can satisfy. Letting any signed-in account attach images to
    // somebody else's profile also needs a moderation answer this change does
    // not have; the field policy is the part that was ready.

    // The durable record of who changed what, and when. A claiming owner
    // inherits a history rather than a mystery, and it is what the operator
    // surface reads back -- so a save that changed nothing writes nothing, and
    // one that changed a display name says so rather than naming every field
    // the form happened to post.
    if (changedFields.length > 0) {
      await ctx.db.insert("profileAuditEvents", {
        profileId: profile._id,
        action:
          editSubject === "moderator"
            ? "admin_profile_updated"
            : owns
              ? "owner_profile_updated"
              : "community_profile_updated",
        actor: subject,
        sourceType: editSubject === "moderator" ? "moderator" : owns ? "owner" : "community",
        note: `${changedFields.join(", ")} updated.`,
        createdAt: now,
      });
    }

    return {
      ...toApiProfileWriteResponse(updatedProfile),
      changedFields,
      // The version the editor should hold from here. It pins the one it loaded
      // so a save cannot carry stale values over somebody else's edit, and until
      // now every successful save navigated away, so the pin never had to move.
      // An owner whose profile has no public page stays on the form, and a second
      // save would otherwise be refused as a conflict with their own first.
      //
      // Alongside `changedFields` rather than in the shared write response, which
      // is the public API's shape and has a schema and two OpenAPI artifacts
      // behind it.
      updatedAt: updatedProfile.updatedAt,
    };
  },
});
