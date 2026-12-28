import { type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { selectEventLocalTime } from "../../../../../packages/api-contracts/src/event-intake";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { EventTimezonePicker } from "../_components/event-timezone-picker";
import { EventIntakeSuggestions } from "./event-intake-source";
import { EventIdentityPicker } from "./event-identity-picker";
import { EventLocationField } from "./event-location-field";
import { EventCommunitySummary } from "./event-editor-preview";
import { eventLocalDate } from "@/lib/calendar/event-intake-date-time";
import { rebaseIntakeTimes, rebaseIntakeSuggestions } from "@/lib/calendar/event-intake-suggestions";
import { projectEditorTime } from "@/lib/calendar/event-editor-time";
import { eventTimezoneLabel } from "@/lib/event-timezones";
import { IntakeTime } from "./intake-time";
import { type IntakeState } from "./use-event-intake-state";
import { hasSourceTimes, type IntakeChanges, type IntakeTimings } from "./event-intake-changes";

type DetailsProps = { state: IntakeState; changes: IntakeChanges };

function IntakeStart({ state, changes }: DetailsProps) {
  const {
    fields,
    requiresStart,
    setFields,
    props: { savedTimezonePreference, connectorDraft = false },
  } = state;
  const { editingTimezone, markTimezoneAuthored } = state.dates;
  const { changeStart, changeTimezone, heldReading } = changes;
  let timezoneInstant: number | undefined;
  try {
    if (!fields.timeTba && fields.eventDate && fields.start && fields.timezone)
      timezoneInstant = selectEventLocalTime(fields.eventDate, fields.start, fields.timezone);
  } catch {
    /* Ambiguous or incomplete time has no offset yet. */
  }
  const startControl = (
    <div className="grid gap-2">
      <IntakeTime
        label="Starts"
        required={requiresStart}
        eventStart
        value={fields.start}
        date={fields.eventDate}
        timezone={fields.timezone}
        displayTimezone={editingTimezone}
        onChange={changeStart}
      />
      <EventTimezonePicker
        name="editingTimezone"
        value={editingTimezone}
        date={fields.eventDate ?? null}
        instant={timezoneInstant}
        preferredValue={savedTimezonePreference}
        onChange={changeTimezone}
      />
    </div>
  );
  return fields.timeTba ? (
    <div className="grid gap-3">
      <Field>
        Date
        <Input
          type="date"
          required
          value={fields.eventDate ?? ""}
          onChange={(event) => {
            markTimezoneAuthored();
            const date = event.target.value || null;
            setFields((current) =>
              heldReading(
                rebaseIntakeSuggestions(
                  rebaseIntakeTimes(current, current.eventDate, date),
                  current.eventDate,
                  connectorDraft,
                ),
              ),
            );
          }}
        />
      </Field>
      <details open={fields.lineup?.some((row) => row.relativeTiming) || undefined}>
        <summary className="cursor-pointer text-sm font-medium">Add start time</summary>
        <div className="mt-3">{startControl}</div>
      </details>
    </div>
  ) : (
    startControl
  );
}

function AdditionalTimes({ state }: { state: IntakeState }) {
  const { fields, set } = state;
  const { editingTimezone, endOpen, doorsOpen, setEndOpen, setDoorsOpen } = state.dates;
  return !fields.timeTba ? (
    <div className={`flex flex-wrap items-start gap-x-5 gap-y-3 ${endOpen || doorsOpen ? "" : "pt-1 sm:pt-7"}`}>
      <details
        className={`relative min-w-0 ${endOpen ? "w-full" : "w-fit"}`}
        open={endOpen}
        onToggle={(event) => setEndOpen(event.currentTarget.open)}
      >
        <summary
          className={`cursor-pointer font-medium ${endOpen ? "absolute right-0 top-0 text-xs" : "text-sm"}`}
        >
          Add end time
        </summary>
        <IntakeTime
          label="Ends (optional)"
          value={fields.end}
          date={fields.eventDate}
          timezone={fields.timezone}
          displayTimezone={editingTimezone}
          onChange={(change) => set("end", change.local)}
        />
      </details>
      <details
        className={`relative min-w-0 ${doorsOpen ? "w-full" : "w-fit"}`}
        open={doorsOpen}
        onToggle={(event) => setDoorsOpen(event.currentTarget.open)}
      >
        <summary
          className={`cursor-pointer font-medium ${doorsOpen ? "absolute right-0 top-0 text-xs" : "text-sm"}`}
        >
          Add doors-open time
        </summary>
        <IntakeTime
          label="Doors open"
          value={fields.doors}
          date={fields.eventDate}
          timezone={fields.timezone}
          displayTimezone={editingTimezone}
          onChange={(change) => set("doors", change.local)}
        />
      </details>
    </div>
  ) : null;
}

function UnresolvedTimezone({ state, changes }: DetailsProps) {
  const { fields, setFields } = state;
  const { markTimezoneAuthored, trackStart } = state.dates;
  const { revealPendingTime } = changes;
  if (fields.timezone || !hasSourceTimes(fields)) return null;
  return (
    <section className="grid gap-2">
      <h3>Unresolved time</h3>
      <EventTimezonePicker
        name="sourceTimezone"
        value={null}
        date={fields.eventDate ?? null}
        onChange={(zone) => {
          if (revealPendingTime()) return false;
          markTimezoneAuthored();
          const next = { ...fields, timezone: zone };
          trackStart(next);
          setFields(next);
        }}
      />
    </section>
  );
}

function IntakeLocation({ state }: { state: IntakeState }) {
  const {
    fields,
    setFields,
    identity: { world, setSelectedWorld },
  } = state;
  return (
    <EventLocationField
      selectedWorld={world}
      onWorldPresentation={setSelectedWorld}
      worldSlug={fields.worldSlug ?? ""}
      venueLabel={fields.venueLabel ?? ""}
      onChange={(next) =>
        setFields((current) => ({
          ...current,
          worldSlug: next.worldSlug || null,
          venueLabel: next.venueLabel || null,
        }))
      }
    />
  );
}

function sourceTimezone({ state, changes }: DetailsProps) {
  const {
    fields,
    props: { savedTimezonePreference },
  } = state;
  const { canChooseImportedTimezone, changeImportedTimezone } = changes;
  return canChooseImportedTimezone ? (
    <div className="grid gap-2">
      <span className="text-sm font-medium">Source timezone</span>
      <EventTimezonePicker
        name="importTimezone"
        ariaLabel="Source time zone"
        value={fields.tentative?.timezone ?? null}
        date={fields.tentative?.eventDate ?? fields.eventDate ?? null}
        preferredValue={savedTimezonePreference}
        onChange={changeImportedTimezone}
      />
    </div>
  ) : null;
}

export function IntakeDetails({ state, changes }: DetailsProps) {
  const {
    fields,
    set,
    activeStep,
    props: { correction, onSource },
  } = state;
  const { community, shortcuts, setSelectedCommunity } = state.identity;
  const { acceptSuggestion, canChooseImportedTimezone } = changes;
  return (
    <div hidden={activeStep !== "Details"} data-step="Details">
      <section className="grid gap-4">
        <h2 className="text-xl font-semibold">Details</h2>
        {onSource ? (
          <EventIntakeSuggestions
            fields={fields}
            onAccept={acceptSuggestion}
            importedTimezone={canChooseImportedTimezone}
            timezoneControl={sourceTimezone({ state, changes })}
          />
        ) : null}
        {!correction ? (
          <div className="grid gap-2">
            <span className="text-sm font-medium">Community</span>
            <EventIdentityPicker
              kind="community"
              selectedSlug={fields.communitySlug}
              selectedOption={community}
              shortcuts={shortcuts}
              onSelect={(option) => {
                setSelectedCommunity(option);
                set("communitySlug", option.slug);
              }}
              onClear={() => {
                setSelectedCommunity(undefined);
                set("communitySlug", null);
              }}
            />
          </div>
        ) : null}
        <Field>
          Event title
          <Input
            name="title"
            value={fields.title ?? ""}
            maxLength={120}
            onChange={(event) => set("title", event.target.value)}
          />
        </Field>
        <input type="hidden" name="timezone" value={fields.timezone ?? ""} />
        <UnresolvedTimezone state={state} changes={changes} />
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <IntakeStart state={state} changes={changes} />
          <AdditionalTimes state={state} />
        </div>
        <IntakeLocation state={state} />
        <Field>
          Description
          <Textarea
            rows={5}
            className="min-h-36"
            value={fields.summary ?? ""}
            maxLength={240}
            onChange={(event) => set("summary", event.target.value)}
          />
        </Field>
        <details>
          <summary className="cursor-pointer text-sm font-medium">Announcement link</summary>
          <Field className="mt-3">
            Announcement link
            <Input
              type="url"
              value={fields.sourceUrl ?? ""}
              onChange={(event) => set("sourceUrl", event.target.value)}
            />
          </Field>
        </details>
        {!correction && !onSource ? (
          <details>
            <summary className="cursor-pointer font-medium">Source text</summary>
            <Textarea
              aria-label="Source text"
              className="mt-3"
              value={fields.sourceText ?? ""}
              maxLength={12000}
              onChange={(event) => set("sourceText", event.target.value)}
            />
          </details>
        ) : null}
      </section>
    </div>
  );
}

function SimilarEvents({ state }: { state: IntakeState }) {
  const { duplicates, fields, set } = state;
  return duplicates.length ? (
    <section className="grid gap-3">
      <h2 className="text-xl font-semibold">Similar events</h2>
      {duplicates.map((item) => (
        <div key={item.eventId}>
          <Link className="underline" href={item.eventPath}>
            {item.title}
          </Link>
          <label className="mt-2 flex items-center gap-2">
            <input
              type="checkbox"
              checked={fields.duplicateAcknowledgements?.includes(item.eventId) ?? false}
              onChange={(event) =>
                set(
                  "duplicateAcknowledgements",
                  event.target.checked
                    ? [...(fields.duplicateAcknowledgements ?? []), item.eventId]
                    : fields.duplicateAcknowledgements?.filter((id) => id !== item.eventId),
                )
              }
            />
            Different event
          </label>
        </div>
      ))}
    </section>
  ) : null;
}

function ReviewSummary({ state, eventStartAt }: { state: IntakeState; eventStartAt?: number }) {
  const {
    fields,
    setActiveStep,
    identity: { community, world },
    dates: { editingTimezone },
  } = state;
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <h3 className="font-semibold">{fields.title || "Event title"}</h3>
        {fields.communitySlug ? <EventCommunitySummary community={community} /> : null}
        <p className="text-sm text-muted">
          {[
            fields.timeTba
              ? fields.eventDate
              : eventStartAt === undefined
                ? eventLocalDate(fields.eventDate, fields.start)
                : projectEditorTime({ instant: eventStartAt, timezone: editingTimezone }).value.replace(
                    "T",
                    " ",
                  ),
            fields.timeTba ? null : eventTimezoneLabel(editingTimezone, eventStartAt),
            fields.venueLabel || world?.title,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      <Button type="button" variant="secondary" onClick={() => setActiveStep("Details")}>
        Edit details
      </Button>
    </div>
  );
}

export function IntakeReview({
  state,
  endConflict,
  timing,
}: {
  state: IntakeState;
  endConflict: ReactNode;
  timing: IntakeTimings;
}) {
  const {
    activeStep,
    busy,
    props: { correction },
    fields,
    performers,
    setActiveStep,
  } = state;
  return (
    <div hidden={activeStep !== "Review"} data-step="Review" className="space-y-5">
      <section className="grid gap-4">
        <h2 className="text-xl font-semibold">Review</h2>
        {activeStep === "Review" ? (
          <Button
            type="submit"
            variant="primary"
            size="lg"
            className="min-h-14 gap-4 justify-self-start px-7 text-base shadow-lg shadow-accent/20 hover:shadow-accent/30"
            disabled={busy}
          >
            {correction ? "Save changes" : "Publish event"}
            <ArrowUpRight aria-hidden="true" className="size-5" />
          </Button>
        ) : null}
        {endConflict}
        <div className="grid gap-4 rounded-control border border-border p-4">
          <ReviewSummary state={state} eventStartAt={timing.eventStartAt} />
          {fields.summary ? <p className="text-sm">{fields.summary}</p> : null}
          <div className="flex items-start justify-between gap-4 border-t border-border pt-4">
            <div>
              <h3 className="font-semibold">Lineup</h3>
              {fields.lineup?.map((row) => (
                <p key={row.clientKey} className="text-sm">
                  {row.performerLabel || performers.person(row.personSlug)?.title}
                </p>
              ))}
            </div>
            <Button type="button" variant="secondary" onClick={() => setActiveStep("Lineup")}>
              Edit lineup
            </Button>
          </div>
        </div>
      </section>
      <SimilarEvents state={state} />
    </div>
  );
}
