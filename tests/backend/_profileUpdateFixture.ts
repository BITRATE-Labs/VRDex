import type { Doc, Id } from "../../convex/_generated/dataModel";

export const claimedPerson = {
  _id: "profile-api-update" as Id<"profiles">,
  _creationTime: 1,
  profileType: "person",
  slug: "dj-celine",
  displayName: "DJ Celine",
  sortName: "dj celine",
  aliases: [],
  tags: [],
  outboundLinks: [],
  claimState: "claimed_unverified",
  publicationState: "published",
  publicSurfacingState: "public",
  publicSurfacingUpdatedAt: 1,
  creationSource: "self",
  claimedAt: 1,
  publishedAt: 1,
  updatedAt: 1,
  person: {
    pronouns: "she/her",
    roleTags: ["DJ"],
  },
} as Doc<"profiles">;
