import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { subjectHasCommunityCapability, type AuthSubject } from "./_communityAuthority";
import { userOwnsProfile } from "./_profileOwnership";

export async function hasEventManagementAccess(
  db: DatabaseReader,
  event: Doc<"events">,
  subject: AuthSubject,
  userId: Id<"users"> | null | undefined,
  adminMode: boolean,
  capability: "manage_events" | "manage_event_media",
): Promise<boolean> {
  if (event.communityProfileId === undefined || event.draftDiscardedAt !== undefined) {
    return false;
  }

  if (userId !== undefined && userId !== null && (await userOwnsProfile(db, event.communityProfileId, userId))) {
    return true;
  }

  return adminMode || subjectHasCommunityCapability(db, event.communityProfileId, subject, capability);
}

export async function canManageEventMedia(
  db: DatabaseReader,
  event: Doc<"events">,
  subject: AuthSubject,
  userId?: Id<"users"> | null,
  adminMode = false,
): Promise<boolean> {
  return hasEventManagementAccess(db, event, subject, userId, adminMode, "manage_event_media");
}
