"use client";

import { FavoriteButton } from "@/components/ui/favorite-button";
import { initialsFor } from "@/lib/initials";
import { publicSearchGenreLabel } from "@/lib/public-search-genres";
import { EntityImage } from "@/components/ui/entity-image";
import type { DiscoverySnapshot } from "@/lib/discovery/controller";
import type { TimelinePreferences } from "@/lib/timeline/preferences";
import type { TimelineActions } from "../timeline/timeline-event-bar";
import styles from "./discovery.module.css";

type Available = Extract<DiscoverySnapshot, { kind: "available" }>;
export type DiscoveryClubCardProps = {
  club: Extract<Available["clubs"][number], { profileType: "community" }>;
  cover?: boolean;
  preferences: TimelinePreferences;
  onFavorite: TimelineActions["onFavorite"];
};

export function DiscoveryClubCard({
  club,
  cover = false,
  preferences,
  onFavorite,
}: DiscoveryClubCardProps) {
  const favorite = preferences.favoriteProfileIds.includes(club.id);
  return (
    <article className={`${styles.card} ${cover ? styles.clubCover : styles.clubCard}`} data-testid="discovery-club-card">
      <span className={styles.clubArtwork}>
        <EntityImage
          label={club.displayName}
          alt=""
          src={club.logoImageUrl ?? club.imageUrl}
          className={styles.clubLogo}
          padTransparent
          fallback={<span className={styles.clubArtworkFallback}>{initialsFor(club.displayName)}</span>}
          imageClassName={styles.contained}
          sizes={cover ? "104px" : "72px"}
        />
      </span>
      <div className={styles.clubMetadata}>
        <div className={styles.clubName}>
          <h4 className={styles.name}>
            <a href={`/${club.slug}`} className={styles.clubLink}>
              <span>{club.displayName}</span>
            </a>
          </h4>
          <FavoriteButton
            label={club.displayName}
            pressed={favorite}
            onToggle={() => onFavorite(club.id)}
            className={styles.favorite}
            visibleLabelClassName={styles.preferenceLabel}
          />
        </div>
        <div className={styles.clubFooter}>
          {club.genres.length > 0 && (
            <ul
              className={styles.genres}
              aria-label={`${club.displayName} genres`}
            >
              {club.genres.slice(0, 3).map((genre) => (
                <li key={genre.slug}>{publicSearchGenreLabel(genre)}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </article>
  );
}
