import Link from "next/link";

import { EventDiscordExportPanel } from "../_components/event-discord-export-panel";
import { EventEditorForm, type EditableEvent } from "./event-editor-form";
import { EventSeriesEditor } from "./event-series-controls";
import { seriesEditable } from "@/lib/event-series-editor";
import { buttonVariants } from "@/components/ui/button";
import { PageContainer, PageActions, PageShell } from "@/components/ui/page-shell";

function EditorHeader({
  communitySlug,
  communityName,
  event,
  series,
}: {
  communitySlug: string;
  communityName: string;
  event?: EditableEvent;
  series?: EditableEvent["series"];
}) {
  return (
    <header className="pt-2">
      {event === undefined ? (
        <Link
          className="text-sm font-medium text-muted underline-offset-4 hover:underline"
          href={`/${communitySlug}`}
        >
          {communityName}
        </Link>
      ) : (
        <p className="text-sm font-medium text-muted">Edit event</p>
      )}
      <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em] sm:text-5xl">
        {series?.title ?? event?.title ?? "Add event"}
      </h1>
    </header>
  );
}
function EditorActions({ routePath, event }: { routePath?: string; event?: EditableEvent }) {
  return (
    <PageActions>
      <Link className={buttonVariants({ variant: "secondary" })} href="/account/events">
        My events
      </Link>
      {routePath ? (
        <Link className={buttonVariants({ variant: "secondary" })} href={`${routePath}/operate`}>
          Broadcast controls
        </Link>
      ) : null}
      {event?.publicationState === "published" && routePath !== undefined ? (
        <Link className={buttonVariants({ variant: "secondary" })} href={routePath}>
          View event
        </Link>
      ) : null}
    </PageActions>
  );
}

function editedSeries(scope: string | undefined, event: EditableEvent | undefined, recurringEnabled: boolean) {
  return scope === "series" && event?.series && seriesEditable(event.series, recurringEnabled)
    ? event.series
    : undefined;
}

export function EventEditorPage({
  communityName,
  communitySlug,
  demoMode = false,
  savedTimezonePreference = null,
  discordPostText,
  event,
  recurringEnabled = false,
  scope,
}: {
  communityName: string;
  communitySlug: string;
  demoMode?: boolean;
  savedTimezonePreference?: string | null;
  discordPostText?: string | null;
  event?: EditableEvent;
  recurringEnabled?: boolean;
  scope?: string;
}) {
  const routePath = event === undefined ? undefined : `/${communitySlug}/events/${event.slug}`;
  const series = editedSeries(scope, event, recurringEnabled);
  const heading = (
    <EditorHeader communitySlug={communitySlug} communityName={communityName} event={event} series={series} />
  );

  return (
    <div className="ph-no-capture" data-ph-no-capture>
      <PageShell className="py-10">
        <PageContainer max="6xl">
          <EditorActions routePath={routePath} event={event} />

          {series && event?.slug ? (
            <EventSeriesEditor
              communitySlug={communitySlug}
              eventSlug={event.slug}
              heading={heading}
              series={series}
            />
          ) : (
            <EventEditorForm
              key={event?.overrides?.join()}
              heading={heading}
              communitySlug={communitySlug}
              communityName={communityName}
              demoMode={demoMode}
              event={event}
              savedTimezonePreference={savedTimezonePreference}
            />
          )}
          {discordPostText && !series ? <EventDiscordExportPanel text={discordPostText} /> : null}
        </PageContainer>
      </PageShell>
    </div>
  );
}
