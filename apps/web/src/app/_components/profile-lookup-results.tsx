import { ArrowDown } from "lucide-react";
import Link from "next/link";
import { type CSSProperties } from "react";
import { isVrcdnStreamLink, PublicProfileLinks } from "./public-profile-links";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EntityImage } from "@/components/ui/entity-image";
import { ProfileAvatarImage } from "@/components/ui/profile-avatar-image";
import { VerifiedTrustMark } from "@/components/ui/verified-trust-mark";
import { Table, TableCell, TableFrame, TableHead, TableHeaderCell } from "@/components/ui/table";
import { cn } from "@/lib/cn";
import {
  type LookupStatus,
  type OptionalPublicText,
  type PublicProfileGenre,
  type PublicProfileLookupResult,
  type PrivateSeedLookupResult,
  type BulkLookupEntry,
} from "./profile-lookup-types";

type LookupLink = PublicProfileLookupResult["outboundLinks"][number];

function compactList(items: OptionalPublicText[]): string[] {
  return items.flatMap((item) => {
    const trimmed = item?.trim();

    return trimmed ? [trimmed] : [];
  });
}

function genreLabel(genre: PublicProfileGenre): string {
  return genre.displayLabel?.trim() || genre.displayName;
}

function genreToneClass(slug: string): string {
  if (slug.includes("drum-and-bass") || slug === "neurofunk") {
    return "lookup-genre-chip--dnb";
  }

  if (slug.includes("house")) {
    return "lookup-genre-chip--house";
  }

  if (slug.includes("techno") || slug.includes("midtempo")) {
    return "lookup-genre-chip--techno";
  }

  if (slug.includes("uk-garage")) {
    return "lookup-genre-chip--ukg";
  }

  if (slug.includes("trap") || slug === "140" || slug.includes("bass")) {
    return "lookup-genre-chip--bass";
  }

  return "lookup-genre-chip--default";
}

function ProfileAvatar({
  profile,
}: {
  profile: Pick<
    PublicProfileLookupResult,
    "avatarAppearance" | "avatarImageKind" | "avatarImageUrl" | "displayName"
  >;
}) {
  if (profile.avatarImageKind === "logo") {
    return (
      <EntityImage
        alt=""
        className="lookup-avatar lookup-avatar--logo"
        imageClassName="object-contain"
        label={profile.displayName}
        sizes="83px"
        src={profile.avatarImageUrl}
      />
    );
  }

  return (
    <ProfileAvatarImage
      alt=""
      appearance={profile.avatarAppearance}
      className="lookup-avatar"
      label={profile.displayName}
      sizes="83px"
      src={profile.avatarImageUrl}
    />
  );
}

export function LookupStatusNotice({ status }: { status: LookupStatus }) {
  if (status === "live") {
    return null;
  }

  return (
    <Card surface="dashed">
      {status === "missing-url"
        ? "Lookup data is not available in this environment yet."
        : "Lookup data is temporarily unavailable."}
    </Card>
  );
}

function LookupGenres({ genres }: { genres: PublicProfileGenre[] }) {
  const visibleGenres = genres.filter((genre) => genreLabel(genre));
  const accessibleLabel = visibleGenres.map(genreLabel).join(", ");

  if (visibleGenres.length === 0) {
    return null;
  }

  return (
    <div aria-label={accessibleLabel} className="lookup-genre-line">
      <span aria-hidden="true" className="lookup-genre-list">
        {visibleGenres.map((genre) => (
          <span
            className={cn(
              "lookup-genre-chip",
              genreToneClass(genre.slug),
              genre.featured ? "lookup-genre-chip--featured" : undefined,
            )}
            key={genre.slug}
          >
            {genreLabel(genre)}
          </span>
        ))}
      </span>
    </div>
  );
}

function lookupIdentityStyle(profile: PublicProfileLookupResult): CSSProperties | undefined {
  const accentColor = profile.accentColor?.trim();

  if (!accentColor) {
    return undefined;
  }

  return {
    "--lookup-profile-accent": accentColor,
    "--lookup-profile-secondary": profile.secondaryColor?.trim() || accentColor,
  } as CSSProperties;
}

function LookupIdentity({ profile }: { profile: PublicProfileLookupResult }) {
  const hasFlair = Boolean(profile.accentColor?.trim());
  const identityMeta = compactList([profile.region, profile.timezone]).join(" / ");
  return (
    <div
      className={cn("lookup-identity", hasFlair ? "lookup-identity--flair" : undefined)}
      style={lookupIdentityStyle(profile)}
    >
      <div className="lookup-avatar-wrap">
        <ProfileAvatar profile={profile} />
        {profile.trustLabel === "claimed_verified" ? (
          <VerifiedTrustMark className="verified-trust-mark--avatar" />
        ) : null}
      </div>
      <div className="lookup-identity-copy">
        <div className="lookup-name-row">
          <Link className="lookup-name-link" href={profile.profilePath}>
            {profile.displayName}
          </Link>
        </div>
        {profile.aliases.length > 0 ? (
          <div className="lookup-alias-line">
            <span>aka</span>
            <span className="lookup-alias-line__value">{profile.aliases.join(" / ")}</span>
          </div>
        ) : null}
        {identityMeta ? <div className="lookup-identity-meta">{identityMeta}</div> : null}
      </div>
    </div>
  );
}

function LookupResultRow({ profile }: { profile: PublicProfileLookupResult }) {
  return (
    <tr className="lookup-result-row align-middle">
      <TableCell className="lookup-name-cell px-2 py-2">
        <LookupIdentity profile={profile} />
      </TableCell>
      <TableCell className="lookup-genre-cell px-2 py-2">
        <LookupGenres genres={profile.genres} />
      </TableCell>
      <TableCell className="lookup-links-cell px-2 py-2">
        <PublicProfileLinks links={profile.outboundLinks} />
      </TableCell>
    </tr>
  );
}

function LookupResultCard({ profile }: { profile: PublicProfileLookupResult }) {
  const streamAnchor = profile.outboundLinks.some(isVrcdnStreamLink)
    ? `lookup-streams-${profile.slug}`
    : undefined;

  return (
    <Card className="lookup-result-card grid gap-2" padding="sm">
      <LookupIdentity profile={profile} />
      {streamAnchor ? (
        <a
          aria-label={`VRCDN for ${profile.displayName}`}
          className={cn(buttonVariants({ size: "sm" }), "hidden min-h-11 w-fit gap-1.5 max-sm:inline-flex")}
          href={`#${streamAnchor}`}
        >
          VRCDN <ArrowDown aria-hidden="true" className="size-3.5" />
        </a>
      ) : null}
      <div className="text-xs">
        <LookupGenres genres={profile.genres} />
      </div>
      <PublicProfileLinks links={profile.outboundLinks} streamAnchor={streamAnchor} />
    </Card>
  );
}

function privateFieldValue<T>(candidate: PrivateSeedLookupResult, fieldKey: string): T | undefined {
  return candidate.fields.find((field) => field.fieldKey === fieldKey)?.value as T | undefined;
}

function privateSeedLinks(candidate: PrivateSeedLookupResult): PublicProfileLookupResult["outboundLinks"] {
  const links = privateFieldValue<Array<Omit<LookupLink, "source">>>(candidate, "outboundLinks");

  return Array.isArray(links) ? links.map((link) => ({ ...link, source: "partner_provided" as const })) : [];
}

function privateSeedGenres(candidate: PrivateSeedLookupResult): PublicProfileGenre[] {
  const genres = privateFieldValue<string[]>(candidate, "genres");

  return Array.isArray(genres)
    ? genres.map((displayName) => ({
        displayName,
        slug: displayName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, ""),
      }))
    : [];
}

function PrivateSeedIdentity({ candidate }: { candidate: PrivateSeedLookupResult }) {
  const aliases = privateFieldValue<string[]>(candidate, "aliases") ?? [];

  return (
    <div className="lookup-private-identity ph-no-capture" data-ph-no-capture>
      {/* Linked once it has somewhere to go. A published candidate whose public
          search result does not match what the operator typed would otherwise be
          named here and nowhere else. */}
      {candidate.publishedProfileSlug ? (
        <Link className="lookup-private-name" href={`/${candidate.publishedProfileSlug}`}>
          {candidate.displayName}
        </Link>
      ) : (
        <span className="lookup-private-name">{candidate.displayName}</span>
      )}
      {aliases.length > 0 ? (
        <div className="lookup-alias-line">
          <span>aka</span>
          <span className="lookup-alias-line__value">{aliases.join(" / ")}</span>
        </div>
      ) : null}
    </div>
  );
}

function PrivateSeedResultRow({ candidate }: { candidate: PrivateSeedLookupResult }) {
  return (
    <tr className="lookup-result-row ph-no-capture align-middle" data-ph-no-capture>
      <TableCell className="lookup-name-cell px-2 py-2">
        <PrivateSeedIdentity candidate={candidate} />
      </TableCell>
      <TableCell className="lookup-genre-cell px-2 py-2">
        <LookupGenres genres={privateSeedGenres(candidate)} />
      </TableCell>
      <TableCell className="lookup-links-cell px-2 py-2">
        <PublicProfileLinks links={privateSeedLinks(candidate)} />
      </TableCell>
    </tr>
  );
}

function PrivateSeedResultCard({ candidate }: { candidate: PrivateSeedLookupResult }) {
  return (
    <Card className="lookup-result-card ph-no-capture grid gap-2" data-ph-no-capture padding="sm">
      <PrivateSeedIdentity candidate={candidate} />
      <div className="text-xs">
        <LookupGenres genres={privateSeedGenres(candidate)} />
      </div>
      <PublicProfileLinks links={privateSeedLinks(candidate)} />
    </Card>
  );
}

export function BulkLookupSummary({ entries }: { entries: BulkLookupEntry[] }) {
  if (entries.length === 0) {
    return null;
  }

  return (
    <Card className="lookup-panel lookup-bulk-summary ph-no-capture grid gap-2" data-ph-no-capture padding="sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold tracking-[-0.03em]">Lineup matches</h2>
        <span className="text-xs text-muted">{entries.length} pasted entries</span>
      </div>
      <div className="lookup-bulk-grid">
        {entries.map((entry) => (
          <div className="lookup-bulk-row" key={entry.query}>
            <span className="font-mono text-xs text-muted">{entry.query}</span>
            <span className="text-sm">
              {entry.results.length === 0
                ? "No match"
                : entry.results.map((result) => result.displayName).join(" / ")}
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}

export function LookupMatches({
  isSearching,
  visiblePublicResults,
  visiblePrivateResults,
}: {
  isSearching: boolean;
  visiblePublicResults: PublicProfileLookupResult[];
  visiblePrivateResults: PrivateSeedLookupResult[];
}) {
  return (
    <div className={cn("lookup-results-wrap", isSearching ? "lookup-results-wrap--pending" : undefined)}>
      <div className="grid gap-3 min-[1320px]:hidden">
        {visiblePublicResults.map((profile) => (
          <LookupResultCard key={profile.slug} profile={profile} />
        ))}
        {visiblePrivateResults.map((candidate) => (
          <PrivateSeedResultCard candidate={candidate} key={candidate.id} />
        ))}
      </div>
      <TableFrame className="lookup-table hidden min-[1320px]:block">
        <Table>
          <TableHead>
            <tr>
              <TableHeaderCell>Name</TableHeaderCell>
              <TableHeaderCell>Genres</TableHeaderCell>
              <TableHeaderCell>Links</TableHeaderCell>
            </tr>
          </TableHead>
          <tbody className="divide-y divide-border">
            {visiblePublicResults.map((profile) => (
              <LookupResultRow key={profile.slug} profile={profile} />
            ))}
            {visiblePrivateResults.map((candidate) => (
              <PrivateSeedResultRow candidate={candidate} key={candidate.id} />
            ))}
          </tbody>
        </Table>
      </TableFrame>
    </div>
  );
}
