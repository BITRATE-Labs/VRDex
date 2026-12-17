import type { Doc } from "./_generated/dataModel";
import {
  profileLinkDestinationKey,
  sanitizeProfileLinks,
  sanitizeProfileLinksLeniently,
  type ProfileLinkSource,
} from "./_profileLinks";

/**
 * The same question for outbound links, which carry rendering metadata.
 *
 * Every writable part of a link is compared, not just its destination. Comparing
 * type and URL alone called a row unchanged when an API owner had edited only its
 * label, handle or presentation, so the update returned success and wrote
 * nothing.
 *
 * `source` is deliberately excluded. It is not writable -- it is stripped before
 * normalization and honoured only against a stored link that already carries it
 * -- so a differing claim is not an edit, and counting it would let a caller
 * force the whole group through validation by asking for a provenance they were
 * never going to get.
 */
const COMPARED_LINK_KEYS = ["type", "url", "label", "labelMode", "handle", "presentation"] as const;

export function matchesStoredLinks(submitted: unknown, stored: Doc<"profiles">["outboundLinks"]): boolean {
  if (!Array.isArray(submitted) || submitted.length !== (stored ?? []).length) {
    return false;
  }

  return submitted.every((entry, index) => {
    const link = (stored ?? [])[index] as Record<string, unknown> | undefined;
    const proposed = (entry ?? {}) as Record<string, unknown>;

    return (
      link !== undefined && COMPARED_LINK_KEYS.every((key) => (proposed[key] ?? undefined) === (link[key] ?? undefined))
    );
  });
}

/**
 * What makes two outbound links the same link, for provenance.
 *
 * Type and destination, not label: renaming a link is editing it, and it keeps
 * the provenance it already had. `profileLinkDestinationKey` decides what
 * "same destination" means, shared with the seed lane's deduplication so the two
 * cannot fold URLs differently -- which is how `/Mix` and `/mix` came to be one
 * link in both of them, letting a writer move an owner-authored link to another
 * page on a case-sensitive host and keep the stamp. The form drops the claim for
 * a case-only edit, but `updateProfileFromBrowser` accepts `source` from any
 * caller, so the form is not where this can be decided.
 */
const linkIdentity = profileLinkDestinationKey;

/**
 * The provenance each submitted row says it arrived with, by position.
 *
 * Read off the raw input rather than the sanitized links, because sanitizing
 * drops the key -- `source` is not a writer-supplied field, and it must not
 * become one. This is only a claim; `sanitizeApiProfileUpdateInput` honours it
 * against a stored link that genuinely has it.
 */
function requestedLinkSources(value: unknown): Array<ProfileLinkSource | undefined> {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.map((entry) => {
    const source = (entry as { source?: unknown } | null)?.source;

    return LINK_SOURCES.has(source as string) ? (source as ProfileLinkSource) : undefined;
  });
}

const LINK_SOURCES = new Set<string>(["owner_authored", "reviewed", "partner_provided", "community_submitted"]);

function storedLinkSources(profile: Doc<"profiles">) {
  // Stamped from the subject rather than assumed: `requireEditableFields`
  // below decides whether this writer may touch the field at all, and calling
  // a community contributor's links owner-authored would be a plain lie on a
  // surface that renders provenance.
  //
  // A link that was already on the profile keeps the provenance it had. The
  // form posts the whole array back, so without this, saving an unrelated
  // field would restamp every owner-authored link as community-submitted --
  // downgrading a trust signal nobody touched. Only genuinely new links carry
  // the writer's own stamp.
  // Each row says which provenance it arrived with, and claims that exact one.
  //
  // Two earlier attempts keyed on the destination alone and both got duplicates
  // wrong: the first gave every matching row the same source, the second
  // handed them out in stored order, so deleting an owner-authored link
  // promoted the community-submitted duplicate behind it. Provenance belongs
  // to the row, so the row carries it.
  //
  // Counted per destination and per source, so both rules below can consume
  // from one structure: a claim takes the row carrying that exact source, and
  // an unclaimed write takes the destination's provenance only when every row
  // there agrees on it.
  //
  // Keyed on what each stored link canonicalizes to, not on how it is stored.
  // The submitted side is sanitized before it gets here, so a legacy row still
  // holding a `stream.vrcdn.live/live/<id>.m3u8` or a panel preview URL was
  // being compared against the `vrcdn:<id>` it becomes -- the claim missed
  // every time, and an edit to an unrelated field restamped a reviewed or
  // partner link as community-submitted. Same normalizer on both sides, one
  // link at a time so each keeps the source it was stored with rather than the
  // stamp the sanitizer would apply.
  const remaining = new Map<string, Map<ProfileLinkSource, number>>();
  const storedPerDestination = new Map<string, number>();

  for (const link of profile.outboundLinks ?? []) {
    const [canonical] = sanitizeProfileLinksLeniently([link], link.source).links;
    const key = linkIdentity(canonical ?? link);
    const bySource = remaining.get(key) ?? new Map<ProfileLinkSource, number>();

    bySource.set(link.source, (bySource.get(link.source) ?? 0) + 1);
    remaining.set(key, bySource);
    storedPerDestination.set(key, (storedPerDestination.get(key) ?? 0) + 1);
  }
  return { remaining, storedPerDestination };
}

function editableLinks(profile: Doc<"profiles">, outboundLinks: unknown, source: ProfileLinkSource) {
  const submitted = sanitizeProfileLinks(outboundLinks ?? [], source).map((link, index) => {
    const raw = Array.isArray(outboundLinks) ? outboundLinks[index] : undefined;
    if (raw && typeof raw === "object" && "labelMode" in raw && raw.labelMode !== undefined) return link;
    // Older editors post the complete list without a mode. Keep the stored
    // distinction for untouched labels instead of inventing an override.
    const matches = (profile.outboundLinks ?? []).filter(
      (stored) => linkIdentity(stored) === linkIdentity(link) && stored.label === link.label,
    );
    if (matches.length === 0 || matches.some((stored) => stored.labelMode !== matches[0].labelMode)) return link;
    const { labelMode: _inferredMode, ...rest } = link;
    return matches[0].labelMode === undefined ? rest : { ...rest, labelMode: matches[0].labelMode };
  });
  return submitted;
}

export function preserveLinkSources(profile: Doc<"profiles">, outboundLinks: unknown, source: ProfileLinkSource) {
  const { remaining, storedPerDestination } = storedLinkSources(profile);
  const claimedSources = requestedLinkSources(outboundLinks);
  const submitted = editableLinks(profile, outboundLinks, source);
  // How many rows the request puts on each destination, counted before any of
  // them consumes anything. Nothing here deduplicates, so a writer can send a
  // destination more times than the profile stores it.
  const submittedPerDestination = new Map<string, number>();

  for (const link of submitted) {
    const key = linkIdentity(link);

    submittedPerDestination.set(key, (submittedPerDestination.get(key) ?? 0) + 1);
  }

  return submitted.map((link, index) => {
    const key = linkIdentity(link);
    const bySource = remaining.get(key);

    if (bySource === undefined) {
      // A destination the profile did not already hold. Genuinely this
      // writer's, so their own stamp is the honest one.
      return link;
    }

    // More rows on this destination than the profile stores there, so which
    // submitted row is the stored one is unanswerable. Consuming in submitted
    // order answered it anyway, and answered wrong: prepending a row to a
    // reviewed link handed that row the `reviewed` stamp and left the real one
    // to be restamped community-submitted as the count ran out. Provenance
    // transferred between rows, which is the one thing claiming it once was
    // supposed to prevent.
    if ((submittedPerDestination.get(key) ?? 0) > (storedPerDestination.get(key) ?? 0)) {
      return link;
    }

    // A destination speaks for its provenance only when its stored rows agree
    // on it. Two rows at one destination carrying different sources are
    // indistinguishable to everyone -- the writer, the form and this function
    // -- so nothing in the request can say which of them survived a delete.
    //
    // That cuts both ways, and the claimed side is the one that bites. Trusting
    // a claim against "some stored row has this source" let a community
    // contributor facing a mixed destination drop the community row, submit
    // `source: "owner_authored"`, and keep the elevated stamp of a row they had
    // just removed. Ambiguity now falls back to the writer's own stamp whether
    // or not they claimed anything, which is the only answer that cannot invent
    // authority nobody granted.
    const live = [...bySource].filter(([, count]) => count > 0);

    if (live.length !== 1) {
      return link;
    }

    const stored = live[0]?.[0];

    if (stored === undefined) {
      return link;
    }

    // An explicit claim still has to match. `ApiProfileUpdateRequestSchema` has
    // no `source` field at all, so an owner patching one link's label through
    // the public API claims nothing for any of them -- and falling through to
    // the sanitizer restamped every reviewed, partner-provided and
    // community-submitted link on the profile as `owner_authored`. Absent a
    // claim, the destination's own provenance is what the row keeps.
    const claimed = claimedSources[index];

    if (claimed !== undefined && claimed !== stored) {
      return link;
    }

    bySource.set(stored, (bySource.get(stored) ?? 0) - 1);

    return { ...link, source: stored };
  });
}
