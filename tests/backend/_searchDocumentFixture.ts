import type { Doc } from "../../convex/_generated/dataModel";

export function indexedPerson(
  profile: Doc<"profiles">,
  { exactTokens, trustRank, searchText = profile.displayName }: {
    exactTokens: string[];
    trustRank: number;
    searchText?: string;
  },
) {
  return {
    entityType: "profile",
    profileType: "person",
    profileId: profile._id,
    slug: profile.slug,
    routePath: `/${profile.slug}`,
    title: profile.displayName,
    searchText,
    exactTokens,
    vocabularyKeys: [],
    trustRank,
    featuredRank: 0,
    publicState: "public",
    updatedAt: 1,
  } as unknown as Doc<"searchDocuments">;
}
