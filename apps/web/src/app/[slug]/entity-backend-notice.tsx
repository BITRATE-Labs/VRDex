import { BackendNoticeCard } from "../_components/backend-notice-card";

/**
 * Shown when the root route cannot reach the backend.
 *
 * Separate from the three per-entity notices because this route genuinely does not
 * know what the slug names: the lookup that would have told us is the one that
 * failed. Reusing `ProfileBackendNotice` labelled a world or event outage "Profile
 * read failed".
 *
 * The copy is written for a visitor rather than for whoever is running the app. The
 * per-entity notices say things like "run the local backend bootstrap", which is
 * fine on a page only a developer reaches and wrong on a public link somebody
 * followed from a Discord post.
 *
 * Takes no `kind`. An unset Convex URL and a failed read are the same event to a
 * visitor -- the page is not available right now -- and which one it was is a
 * deployment detail that belongs in the logs, where the fetchers already put it.
 */
export function EntityBackendNotice() {
  return (
    <BackendNoticeCard eyebrow="VRDex" title="This page could not be loaded">
      {/* Approved by BASIC on 2026-08-11, this exact wording. */}
      Something went wrong on our end, so we could not load this page. Try again in a
      moment.
    </BackendNoticeCard>
  );
}
