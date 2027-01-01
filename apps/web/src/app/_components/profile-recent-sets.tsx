import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { publicEventPath } from "@/lib/event-path";
import { UnconfirmedAppearance } from "./event-preview-card";
import { ViewerLocalEventDateTime } from "./viewer-local-event-times";

export type ProfileSet = {
  slug: string;
  communitySlug: string;
  communityName: string;
  title: string;
  setId: string;
  displayLabel: string;
  startAt: number;
  appearanceConfirmed?: boolean;
  recordingUrl?: string;
};

export function ProfileRecentSets({ artist, sets, yearReferenceAt }: {
  artist: string;
  sets: ProfileSet[];
  yearReferenceAt?: number;
}) {
  return (
    <ul className="@container/sets mt-2 max-w-3xl divide-y divide-border" aria-label="Recent sets">
      {sets.map(set => {
        const path = publicEventPath(set);
        if (!path) return null;
        return (
          <li className="grid items-center gap-x-4 gap-y-1 py-3 @min-[18rem]/sets:grid-cols-[minmax(0,1fr)_4.5rem]" key={set.setId}>
            <Link
              className="group grid min-h-11 min-w-0 gap-x-4 gap-y-1 rounded-control wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent @min-[36rem]/sets:grid-cols-[minmax(0,1fr)_12rem]"
              data-profile-set
              href={`${path}#set-${set.setId}`}
            >
              <span className="font-semibold underline decoration-border-strong underline-offset-4 group-hover:decoration-current">{set.title}</span>
              <span className="text-sm text-muted">
                {set.communityName}
                {set.displayLabel !== artist ? <> · {set.displayLabel}</> : null}
                {set.appearanceConfirmed === false ? <UnconfirmedAppearance /> : null}
              </span>
              <ViewerLocalEventDateTime
                className="text-sm text-muted @min-[36rem]/sets:col-start-2 @min-[36rem]/sets:row-span-2 @min-[36rem]/sets:row-start-1 @min-[36rem]/sets:self-center"
                timestamp={set.startAt}
                yearReferenceAt={yearReferenceAt}
                groupTime
              />
            </Link>
            {set.recordingUrl ? (
              <a
                aria-label={`Listen to ${artist} at ${set.title}`}
                className="inline-flex min-h-11 w-fit max-w-full items-center gap-2 rounded-control text-sm font-semibold underline underline-offset-4 hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
                href={set.recordingUrl}
                rel="noopener noreferrer"
                target="_blank"
              >
                Listen <ExternalLink aria-hidden="true" size={16} />
              </a>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
