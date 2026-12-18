import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { visibleProfileList } from "./_profileFieldVisibility";
import { parseProfileLinkDestination } from "./_profileLinkDestination";

/** A sole public group link needs no separate primary-selection step. */
export function primaryGroupSelection(
  profile: Pick<
    Doc<"profiles">,
    | "profileType"
    | "fieldVisibility"
    | "outboundLinks"
    | "primaryGroupReference"
    | "primaryGroupSelectionDisabled"
    | "inferredGroupContributorUserId"
  >,
) {
  const selected = profile.primaryGroupReference;
  if (selected && !selected.inferred) return selected;
  if (profile.profileType !== "community" || profile.primaryGroupSelectionDisabled) return undefined;
  const groups = new Map<string, string>();
  for (const link of visibleProfileList(profile, "outboundLinks", profile.outboundLinks ?? [], "profile_page")) {
    const target = parseProfileLinkDestination(link);
    if (target?.kind === "vrchat_group") groups.set(target.key, link.url);
  }
  if (groups.size !== 1) return undefined;
  const [key, url] = groups.entries().next().value!;
  return {
    key,
    url,
    inferred: true,
    contributorUserId: selected?.contributorUserId ?? profile.inferredGroupContributorUserId,
  };
}

export function groupRegistry(db: DatabaseReader, vrchatGroupId: string) {
  return db
    .query("vrchatGroupObservationPolicies")
    .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", vrchatGroupId))
    .unique();
}

export function activeGroups(db: DatabaseReader, profileId: Id<"profiles">) {
  return db
    .query("profileExternalLinks")
    .withIndex("by_profileId_assetType_state", (q) =>
      q.eq("profileId", profileId).eq("assetType", "vrchat_group").eq("state", "active"),
    )
    .take(101);
}
