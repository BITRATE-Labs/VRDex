import type { Doc, Id } from "../../convex/_generated/dataModel";

export function seedField(
  overrides: Partial<Doc<"seedImportCandidateFields">> = {},
): Doc<"seedImportCandidateFields"> {
  return {
    _id: "field-1" as Id<"seedImportCandidateFields">,
    _creationTime: 1,
    candidateId: "candidate-1" as Id<"seedImportCandidateProfiles">,
    fieldKey: "aliases",
    value: ["DJ Example"],
    sourceLabel: "Example Partner",
    sourceType: "partner",
    confidence: "medium",
    reviewState: "unreviewed",
    visibility: "private",
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

export function unclaimedSeedMatch(id = "profile_matched") {
  return {
    _id: id as Id<"profiles">,
    claimState: "unclaimed" as const,
    publicSurfacingState: "public" as const,
  };
}

export function communitySeedMatch() {
  return { ...unclaimedSeedMatch("profile_community"), profileType: "community" as const };
}
