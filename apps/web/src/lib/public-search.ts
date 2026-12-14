import type { PublicSearchResult } from "../../../../convex/_searchDocuments";

export type { PublicSearchResult };
export type PublicSearchPerson = NonNullable<PublicSearchResult["person"]>;
export type PublicSearchGenre = PublicSearchPerson["genres"][number];

export function searchProfileNote(trust: PublicSearchResult["trustLabel"]) {
  if (trust === "community_submitted") return "Community submitted";
  if (trust === "unclaimed") return "Unverified";
  return undefined;
}
