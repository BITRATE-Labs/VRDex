import {
  McpDocumentFetchResponseSchema,
  PublicEventSchema,
  PublicProfileSchema,
  PublicSearchResponseSchema,
  PublicWorldSchema,
  z,
} from "@vrdex/api-contracts";
import { vrcdnPlaybackHref } from "../../../../../convex/_vrcdnLinks";
import { isRecord } from "./mcp-tool-scopes";

export type PublicSearchResponse = z.infer<typeof PublicSearchResponseSchema>;
type PublicSearchResult = PublicSearchResponse["results"][number];
export type PublicProfile = z.infer<typeof PublicProfileSchema>;
export type PublicEvent = z.infer<typeof PublicEventSchema> | import("../../../../../convex/_eventPublic").PublicEvent;
type PublicWorld = z.infer<typeof PublicWorldSchema>;
export type McpDocumentFetchResponse = z.infer<typeof McpDocumentFetchResponseSchema>;
type McpDocumentDescriptor =
  | { entityType: "event"; slug: string }
  | { entityType: "profile"; profileType?: "person" | "community"; slug: string }
  | { entityType: "world"; slug: string };

function publicWebOrigin() {
  const candidates = [
    process.env.VRDEX_PUBLIC_WEB_ORIGIN,
    process.env.VRDEX_OAUTH_ISSUER_URL,
    process.env.VRDEX_PUBLIC_API_BASE_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.VERCEL_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
  ];

  for (const candidate of candidates) {
    const value = candidate?.trim();

    if (!value) {
      continue;
    }

    try {
      const url = new URL(value.startsWith("http://") || value.startsWith("https://") ? value : `https://${value}`);

      if (url.protocol === "http:" || url.protocol === "https:") {
        return url.origin;
      }
    } catch {
      continue;
    }
  }

  return "https://vrdex.net";
}

export function publicUrlForRoutePath(routePath: string) {
  return new URL(routePath, publicWebOrigin()).href;
}

function encodeMcpDocumentIdPart(value: string) {
  return encodeURIComponent(value);
}

function decodeMcpDocumentIdPart(value: string | undefined) {
  if (value === undefined) {
    return undefined;
  }

  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function mcpDocumentIdForSearchResult(result: PublicSearchResult) {
  const slug = encodeMcpDocumentIdPart(result.slug);

  if (result.entityType === "profile") {
    return result.profileType === undefined ? `profile:${slug}` : `profile:${result.profileType}:${slug}`;
  }

  return `${result.entityType}:${slug}`;
}

export function parseMcpDocumentId(id: string): McpDocumentDescriptor | null {
  const [entityType, second, third, ...rest] = id.split(":");

  if (rest.length > 0) {
    return null;
  }

  if (entityType === "profile") {
    if (third === undefined) {
      const slug = decodeMcpDocumentIdPart(second);

      return slug === undefined ? null : { entityType, slug };
    }

    if (second !== "person" && second !== "community") {
      return null;
    }

    const slug = decodeMcpDocumentIdPart(third);

    return slug === undefined ? null : { entityType, profileType: second, slug };
  }

  if (third !== undefined || (entityType !== "event" && entityType !== "world")) {
    return null;
  }

  const slug = decodeMcpDocumentIdPart(second);

  return slug === undefined ? null : { entityType, slug };
}

function addMcpDocumentLine(lines: string[], label: string, value: boolean | number | string | undefined) {
  const text = typeof value === "string" ? value.trim() : value === undefined ? "" : String(value);

  if (text) {
    lines.push(`${label}: ${text}`);
  }
}

function joinTextList(values: readonly string[] | undefined) {
  const items = values?.map((value) => value.trim()).filter(Boolean) ?? [];

  return items.length === 0 ? undefined : items.join(", ");
}

function formatTimestampMs(value: number | undefined) {
  return value === undefined ? undefined : new Date(value).toISOString();
}

function formatSource(source: { label?: string; sourceType?: string; url?: string } | undefined) {
  if (source === undefined) {
    return undefined;
  }

  return [source.label, source.sourceType, source.url].filter(Boolean).join(" | ");
}

function formatOutboundLinks(links: Array<{ label: string; url: string }> | undefined) {
  if (links === undefined || links.length === 0) {
    return undefined;
  }

  // Resolved for the same reason the Discord export resolves: this is a flat
  // text document handed to a client that has no VRCDN parser, so a bare
  // `vrcdn:<id>` would arrive as an opaque token where a fetchable address
  // belongs.
  return links.map((link) => `${link.label}: ${vrcdnPlaybackHref(link.url) ?? link.url}`).join("; ");
}

function namedItemLabel(value: unknown) {
  if (!isRecord(value)) {
    return undefined;
  }

  for (const key of ["displayName", "title", "name", "slug"]) {
    const candidate = value[key];

    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }

  return undefined;
}

function formatNamedItems(values: unknown[] | undefined) {
  const labels = values?.map(namedItemLabel).filter((value): value is string => value !== undefined) ?? [];

  return labels.length === 0 ? undefined : labels.join(", ");
}

function profileRoutePath(profile: Pick<PublicProfile, "profileType" | "slug">) {
  return `/${encodeURIComponent(profile.slug)}`;
}

function eventRoutePath(event: Pick<PublicEvent, "communitySlug" | "slug">) {
  if (event.communitySlug === undefined) {
    return undefined;
  }

  return `/${encodeURIComponent(event.communitySlug)}/events/${encodeURIComponent(event.slug)}`;
}

function worldRoutePath(world: Pick<PublicWorld, "slug">) {
  return `/${encodeURIComponent(world.slug)}`;
}

export function toMcpDocumentSearchResult(result: PublicSearchResult) {
  return {
    id: mcpDocumentIdForSearchResult(result),
    title: result.title,
    url: publicUrlForRoutePath(result.routePath),
  };
}

export function profileToMcpDocument(profile: PublicProfile): McpDocumentFetchResponse {
  const lines: string[] = [];

  addMcpDocumentLine(lines, "Title", profile.displayName);
  addMcpDocumentLine(lines, "Entity type", "profile");
  addMcpDocumentLine(lines, "Profile type", profile.profileType);
  addMcpDocumentLine(lines, "Slug", profile.slug);
  addMcpDocumentLine(lines, "Trust label", profile.trustLabel);
  addMcpDocumentLine(lines, "Bio", profile.bio);
  addMcpDocumentLine(lines, "Aliases", joinTextList(profile.aliases));
  addMcpDocumentLine(lines, "Tags", joinTextList(profile.tags));
  addMcpDocumentLine(
    lines,
    "Genres",
    joinTextList(profile.genres?.map((genre) => genre.displayLabel ?? genre.displayName)),
  );
  addMcpDocumentLine(lines, "Source", formatSource(profile.source));
  addMcpDocumentLine(lines, "Links", formatOutboundLinks(profile.outboundLinks));
  for (const connection of profile.verifiedConnections ?? []) {
    const name = connection.displayName === undefined
      ? connection.assetExternalId
      : `${connection.displayName} (${connection.assetExternalId})`;
    const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(connection.verifiedAt);
    addMcpDocumentLine(lines, connection.assetType === "vrchat_user" ? "Verified VRChat account" : "Verified VRChat group", `${name}, ${connection.url}, verified ${date}`);
  }

  return {
    id: `profile:${profile.profileType}:${encodeMcpDocumentIdPart(profile.slug)}`,
    metadata: {
      entityType: "profile",
      profileType: profile.profileType,
      slug: profile.slug,
      trustLabel: profile.trustLabel,
    },
    text: lines.join("\n"),
    title: profile.displayName,
    url: publicUrlForRoutePath(profileRoutePath(profile)),
  };
}

export function eventToMcpDocument(event: PublicEvent): McpDocumentFetchResponse | null {
  const routePath = eventRoutePath(event);

  if (routePath === undefined) {
    return null;
  }

  const lines: string[] = [];

  addMcpDocumentLine(lines, "Title", event.title);
  addMcpDocumentLine(lines, "Entity type", "event");
  addMcpDocumentLine(lines, "Slug", event.slug);
  addMcpDocumentLine(lines, "Community", event.communityName);
  addMcpDocumentLine(lines, "Community slug", event.communitySlug);
  if (event.scheduleKind === "date_only") addMcpDocumentLine(lines, "Date", `${event.eventDate} (Time TBA)`);
  else addMcpDocumentLine(lines, "Start", formatTimestampMs(event.startAt));
  addMcpDocumentLine(lines, "Doors open", formatTimestampMs(event.doorsOpenAt));
  addMcpDocumentLine(lines, "End", formatTimestampMs(event.endAt));
  addMcpDocumentLine(lines, "Timezone", event.timezone);
  addMcpDocumentLine(lines, "Summary", event.summary);
  addMcpDocumentLine(lines, "Worlds", formatNamedItems(event.worlds));
  addMcpDocumentLine(lines, "Media links", formatOutboundLinks(event.mediaLinks));
  addMcpDocumentLine(lines, "Source", formatSource(event.source));

  return {
    id: `event:${encodeMcpDocumentIdPart(event.slug)}`,
    metadata: {
      communitySlug: event.communitySlug,
      entityType: "event",
      slug: event.slug,
      startAt: event.startAt,
      eventDate: event.eventDate,
      scheduleKind: event.scheduleKind,
    },
    text: lines.join("\n"),
    title: event.title,
    url: publicUrlForRoutePath(routePath),
  };
}

export function worldToMcpDocument(world: PublicWorld): McpDocumentFetchResponse {
  const lines: string[] = [];

  addMcpDocumentLine(lines, "Title", world.displayName);
  addMcpDocumentLine(lines, "Entity type", "world");
  addMcpDocumentLine(lines, "Slug", world.slug);
  addMcpDocumentLine(lines, "Summary", world.summary);
  addMcpDocumentLine(lines, "Description", world.description);
  addMcpDocumentLine(lines, "Tags", joinTextList(world.tags));
  addMcpDocumentLine(lines, "Platform compatibility", joinTextList(world.platformCompatibility));
  addMcpDocumentLine(lines, "Visibility status", world.visibilityStatus);
  addMcpDocumentLine(lines, "VRChat world URL", world.canonicalVrchatWorldUrl);
  addMcpDocumentLine(lines, "Outbound links", formatOutboundLinks(world.outboundLinks));
  addMcpDocumentLine(lines, "Source", formatSource(world.source));
  addMcpDocumentLine(lines, "Upcoming events", formatNamedItems(world.eventContext?.upcoming));
  addMcpDocumentLine(lines, "Recent events", formatNamedItems(world.eventContext?.recent));

  return {
    id: `world:${encodeMcpDocumentIdPart(world.slug)}`,
    metadata: {
      entityType: "world",
      slug: world.slug,
      visibilityStatus: world.visibilityStatus,
    },
    text: lines.join("\n"),
    title: world.displayName,
    url: publicUrlForRoutePath(worldRoutePath(world)),
  };
}
