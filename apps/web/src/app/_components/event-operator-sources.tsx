"use client";
import { useEffect, useRef, useState } from "react";
import type { FunctionArgs } from "convex/server";
import { ConvexError } from "convex/values";
import { Pencil, RefreshCw, X } from "lucide-react";
import type { api } from "@convex-generated-api";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { CopyValueRow } from "@/components/ui/copy-value-row";
import {
  operatorStatusWindow,
  operatorSourceAvailability,
  type OperatorSource,
} from "@/lib/event-operator-state";
import { eventDjTarget } from "@/lib/event-dj-target";
import { parseSourceObservations, type SourceObservation } from "@/lib/event-source-observations";
import { EventOperatorPreview } from "./event-operator-preview";
import { useViewerTimeZone } from "./viewer-local-event-times";
import type { OperatorStatus } from "./event-operator-view";

export type SourceAuthoring = Omit<FunctionArgs<typeof api.eventMediaSources.create>, "currentSlug">;
export type LineupAssignment = Omit<FunctionArgs<typeof api.eventMediaSources.assignToSlot>, "currentSlug">;
export type SourcesControl = {
  status: OperatorStatus;
  canTake: boolean;
  canCancel: boolean;
  pending: OperatorStatus["sessions"][number]["pendingOperation"];
  now: number;
  nextSourceId?: string;
  observedSource?: { sourceId: string; revision: number };
};

type OperatorSourceProps = {
  sources: OperatorStatus["sources"];
  control: SourcesControl;
  canControl: boolean;
  onTake: (source: OperatorSource) => void;
  onCancel: () => void;
  onRemove: (source: OperatorSource) => Promise<unknown>;
  onCreate: (input: SourceAuthoring) => Promise<unknown>;
  onAssign?: (input: LineupAssignment) => Promise<unknown>;
  onReplace: (source: OperatorSource, input: SourceAuthoring) => Promise<unknown>;
};

function useLineupAssignment(sources: OperatorSourceProps["sources"]) {
  const timeZone = useViewerTimeZone();
  const formatSlotTime = new Intl.DateTimeFormat("en", {
    timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  const [slotId, setSlotId] = useState<LineupAssignment["slotId"]>();
  const [lineupInput, setLineupInput] = useState<LineupAssignment["sourceId"] | "paste">();
  const [slotUrl, setSlotUrl] = useState("");
  const assigned = sources.find(
    (source) => source.eventSlotId === slotId && source.key.startsWith("override-"),
  );
  const assignable = sources.filter((source) => source.assignable);
  return {
    formatSlotTime,
    slotId,
    setSlotId,
    lineupInput,
    setLineupInput,
    slotUrl,
    setSlotUrl,
    assigned,
    assignable,
  };
}

function useSourcePolling(
  sources: OperatorSourceProps["sources"],
  previewId: string | undefined,
  control: SourcesControl,
) {
  const [observations, setObservations] = useState<Record<string, SourceObservation>>({});
  const [checkingId, setCheckingId] = useState<string>();
  const [failedCheck, setFailedCheck] = useState<{
    sourceId: string;
    revision: number;
    previousObservationAt: number;
  }>();
  const preview = sources.find((source) => source.sourceId === previewId);
  const windowIds = operatorStatusWindow(control.status, preview, control.nextSourceId)
    .map((row) => row.sourceId)
    .join(",");
  const path = control.status.eventPath;
  function applyObservations(next: Record<string, SourceObservation>) {
    setObservations((previous) => {
      const merged = { ...previous };
      for (const [key, observation] of Object.entries(next)) {
        if ((previous[key]?.observedAt ?? -Infinity) <= observation.observedAt) {
          merged[key] = observation;
        }
      }
      return merged;
    });
  }

  async function checkFeed(source: OperatorSource, key: string) {
    setCheckingId(source.sourceId);
    setFailedCheck(undefined);
    const previousObservationAt = observations[key]?.observedAt ?? -Infinity;
    try {
      const response = await fetch(`${path}/operate/status?ids=${encodeURIComponent(source.sourceId)}`, {
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw Error("Feed check failed");
      const result = parseSourceObservations(await response.json());
      if (!result[key]) throw Error("Feed check returned no status");
      applyObservations(result);
    } catch {
      setFailedCheck({ sourceId: source.sourceId, revision: source.revision, previousObservationAt });
    } finally {
      setCheckingId(undefined);
    }
  }

  useEffect(() => {
    let cancelled = false;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const response = await fetch(`${path}/operate/status?ids=${encodeURIComponent(windowIds)}`, {
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12_000)]),
        });
        if (response.ok) {
          const value = parseSourceObservations(await response.json());
          if (!cancelled) applyObservations(value);
        }
      } catch {
        /* Source links remain available. */
      } finally {
        if (!cancelled) timer = setTimeout(() => void refresh(), 30_000);
      }
    }
    if (windowIds) void refresh();
    return () => {
      cancelled = true;
      abort.abort();
      clearTimeout(timer);
    };
  }, [path, windowIds]);
  return { preview, checkingId, failedCheck, observations, checkFeed };
}

type FeedChecks = ReturnType<typeof useSourcePolling>;

function feedState(
  source: OperatorSource,
  target: ReturnType<typeof eventDjTarget> | undefined,
  control: SourcesControl,
  checks: FeedChecks,
) {
  const { observations, checkingId, failedCheck } = checks;
  const observation = target ? observations[target.key] : undefined;
  const state = operatorSourceAvailability(source, observation, control.now, control.observedSource);
  const checking = checkingId === source.sourceId;
  const failed =
    failedCheck?.sourceId === source.sourceId &&
    failedCheck.revision === source.revision &&
    (observation?.observedAt ?? -Infinity) <= failedCheck.previousObservationAt &&
    state !== "On air";
  const availability = checking ? "Checking feed…" : failed ? "Check failed" : state;
  const dotColor =
    availability === "Live" || availability === "On air"
      ? "bg-success"
      : availability === "Offline"
        ? "bg-danger"
        : "bg-muted";
  return { availability, checking, dotColor };
}

function SourceHeading({
  source,
  control,
  checks,
  assignedToLineup,
}: {
  source: OperatorSource;
  control: SourcesControl;
  checks: FeedChecks;
  assignedToLineup: boolean;
}) {
  const { checkingId, checkFeed } = checks;
  const target = source.publicUrl ? eventDjTarget(source.publicUrl) : undefined;
  const canCheck = target && source.hasPublicUrl && source.input && source.input.kind !== "direct_media";
  const { availability, checking, dotColor } = feedState(source, target, control, checks);
  return (
    <div className="flex flex-wrap justify-between gap-2">
      <div>
        <span className="relative inline-flex items-center gap-1 pl-7">
          {canCheck && (
            <Button
              size="sm"
              variant="ghost"
              className="absolute left-0 top-1/2 size-7 -translate-y-1/2 p-0 [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 group-hover/input:pointer-events-auto group-hover/input:opacity-100 group-focus-within/input:pointer-events-auto group-focus-within/input:opacity-100"
              disabled={checkingId !== undefined}
              aria-label={`Check feed for ${source.label}`}
              title="Check feed"
              onClick={() => void checkFeed(source, target.key)}
            >
              <RefreshCw
                aria-hidden="true"
                className={`size-4${checking ? " motion-safe:animate-spin" : ""}`}
              />
            </Button>
          )}
          <button
            type="button"
            aria-label={`${source.label} feed status: ${availability}`}
            className="group relative inline-grid size-6 place-items-center rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            onClick={(event) => event.currentTarget.focus()}
            onKeyDown={(event) => {
              if (event.key === "Escape") event.currentTarget.blur();
            }}
          >
            <span
              aria-hidden="true"
              className={`size-2.5 rounded-full ${dotColor}${checking ? " motion-safe:animate-pulse" : ""}`}
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute bottom-full left-0 z-20 mb-1 hidden whitespace-nowrap rounded-control border border-border bg-surface px-2 py-1 text-xs text-foreground shadow-lg group-hover:block group-focus:block"
            >
              {availability}
            </span>
          </button>
          <span className="font-medium">{source.label}</span>
        </span>
        <span className="ml-1 text-sm text-muted">{source.editable ? "Custom" : "Lineup"}</span>
      </div>
      {assignedToLineup ? <span className="text-sm text-muted">Assigned to lineup</span> : null}
    </div>
  );
}

type AssignmentModel = ReturnType<typeof useLineupAssignment>;

function assignmentDisabled(
  { slotId, lineupInput, slotUrl, assigned }: AssignmentModel,
  control: SourcesControl,
) {
  return (
    !slotId ||
    lineupInput === undefined ||
    (lineupInput === null && !assigned) ||
    (lineupInput === "paste" && !slotUrl.trim()) ||
    (lineupInput !== null && Boolean(assigned) && control.status.outputConfigurationLocked)
  );
}

function LineupInputEditor({
  sources,
  control,
  canControl,
  busy,
  model,
  onAssign,
  save,
}: Pick<OperatorSourceProps, "sources" | "control" | "canControl"> & {
  busy: boolean;
  model: AssignmentModel;
  onAssign: NonNullable<OperatorSourceProps["onAssign"]>;
  save: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const {
    formatSlotTime,
    slotId,
    setSlotId,
    lineupInput,
    setLineupInput,
    slotUrl,
    setSlotUrl,
    assigned,
    assignable,
  } = model;
  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open) {
          const current = control.status.currentSlot?.slotId;
          const fallback =
            current && !sources.some((source) => source.eventSlotId === current)
              ? current
              : control.status.nextSlot?.slotId;
          setSlotId((selected) => selected ?? fallback);
        }
      }}
    >
      <summary className="cursor-pointer text-sm">Assign lineup input</summary>
      <fieldset disabled={!canControl || busy} className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field>
          Lineup slot
          <Select
            value={slotId ?? ""}
            onChange={(event) => {
              setSlotId(control.status.lineupSlots.find((slot) => slot.id === event.target.value)?.id);
              setLineupInput(undefined);
              setSlotUrl("");
            }}
          >
            <option value="">Choose a slot</option>
            {control.status.lineupSlots.map((slot) => (
              <option key={slot.id} value={slot.id}>
                {slot.label} · {formatSlotTime.format(slot.startAt)}
              </option>
            ))}
          </Select>
        </Field>
        <Field>
          Saved input
          <Select
            disabled={!slotId}
            value={lineupInput === null ? "automatic" : (lineupInput ?? "")}
            onChange={(event) => {
              const value = event.target.value;
              setLineupInput(
                value === "paste"
                  ? value
                  : value === "automatic"
                    ? null
                    : assignable.find((source) => source.sourceId === value)?.sourceId,
              );
            }}
          >
            <option value="">Choose an input</option>
            <option value="automatic" disabled={!assigned}>
              Automatic
            </option>
            <option value="paste" disabled={Boolean(assigned) && control.status.outputConfigurationLocked}>
              Paste a link
            </option>
            {assignable.map((source) => (
              <option
                key={source.sourceId}
                value={source.sourceId}
                disabled={Boolean(assigned) && control.status.outputConfigurationLocked}
              >
                {source.label}
              </option>
            ))}
          </Select>
        </Field>
        {lineupInput === "paste" ? (
          <Field>
            Stream link
            <Input autoFocus value={slotUrl} onChange={(event) => setSlotUrl(event.target.value)} />
          </Field>
        ) : null}
        {assigned?.publicUrl ? (
          <a className="break-all text-sm text-accent" href={assigned.publicUrl}>
            {assigned.publicUrl}
          </a>
        ) : null}
        <div>
          <Button
            variant="secondary"
            disabled={assignmentDisabled(model, control)}
            onClick={() => {
              if (slotId && lineupInput !== undefined)
                void save(async () => {
                  await onAssign(
                    lineupInput === "paste"
                      ? { slotId, sourceId: null, url: slotUrl.trim() }
                      : { slotId, sourceId: lineupInput },
                  );
                  setLineupInput(undefined);
                  setSlotUrl("");
                });
            }}
          >
            Save assignment
          </Button>
        </div>
      </fieldset>
    </details>
  );
}

export function EventOperatorSources({
  sources,
  control,
  canControl,
  onTake,
  onCancel,
  onRemove,
  onCreate,
  onAssign,
  onReplace,
}: OperatorSourceProps) {
  const [previewId, setPreviewId] = useState<string>();
  const [editing, setEditing] = useState<OperatorSource>();
  const editDialog = useRef<HTMLDialogElement>(null);
  const [label, setLabel] = useState(""),
    [url, setUrl] = useState(""),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState<string>();
  const assignment = useLineupAssignment(sources);
  const lock = useRef(false);
  const checks = useSourcePolling(sources, previewId, control);
  const { preview } = checks;
  useEffect(() => {
    if (editing && !editDialog.current?.open) editDialog.current?.showModal();
    if (!editing) editDialog.current?.close();
  }, [editing]);

  function resetEditor() {
    setEditing(undefined);
    setLabel("");
    setUrl("");
  }

  async function save(action: () => Promise<unknown>) {
    if (lock.current || !canControl) return;
    lock.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      if ((await action()) === false) return;
      resetEditor();
    } catch (error) {
      setFailure(error instanceof ConvexError && typeof error.data === "string" ? error.data : "Save failed");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function inputEditor() {
    return (
      <fieldset
        disabled={!canControl || busy}
        className={editing ? "mt-4 grid gap-3" : "mt-4 grid gap-3 sm:grid-cols-2"}
      >
        <Field>
          Source label
          <Input
            autoFocus={Boolean(editing)}
            maxLength={120}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
        </Field>
        <Field>
          Video or stream link
          <Input value={url} onChange={(event) => setUrl(event.target.value)} />
        </Field>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            disabled={!label.trim() || !url.trim()}
            onClick={() =>
              void save(() => (editing ? onReplace(editing, { label, url }) : onCreate({ label, url })))
            }
          >
            {editing ? "Replace source" : "Add source"}
          </Button>
          {editing && !busy ? (
            <Button variant="ghost" onClick={() => editDialog.current?.close()}>
              Cancel edit
            </Button>
          ) : null}
        </div>
      </fieldset>
    );
  }
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap justify-between gap-3">
        <h2 className="text-xl font-semibold">Inputs</h2>
        {control.canCancel ? (
          <div role="group" aria-label="Preparation">
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        ) : null}
      </div>
      <div className={preview ? "grid items-start gap-8 min-[1000px]:grid-cols-[minmax(0,1fr)_430px]" : ""}>
        <div>
          {sources.map((source) => {
            const assignedToLineup = sources.some(
              (candidate) => candidate.assignedFromSourceId === source.sourceId,
            );
            return (
              <article
                key={source.sourceId}
                aria-label={source.label}
                className="group/input flex flex-wrap items-center justify-between gap-3 border-b border-border py-4"
              >
                <SourceHeading
                  source={source}
                  control={control}
                  checks={checks}
                  assignedToLineup={assignedToLineup}
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={
                      !control.canTake || !source.input || !source.hasPublicUrl || source.state === "disabled"
                    }
                    aria-label={`Take ${source.label}`}
                    onClick={() => onTake(source)}
                  >
                    Put on air
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!source.input || !source.publicUrl}
                    aria-label={`Preview ${source.label}`}
                    onClick={() => setPreviewId(source.sourceId)}
                  >
                    Preview
                  </Button>
                  {source.publicUrl ? (
                    <CopyValueRow actionOnly label={source.label} value={source.publicUrl} />
                  ) : null}
                  {source.editable ? (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!canControl || busy || assignedToLineup}
                        className="size-9 p-0"
                        aria-label={`Replace ${source.label}`}
                        title="Replace feed"
                        aria-haspopup="dialog"
                        onClick={() => {
                          setEditing(source);
                          setFailure(undefined);
                          setLabel(source.label);
                          setUrl(source.publicUrl ?? "");
                        }}
                      >
                        <Pencil aria-hidden="true" className="size-4" />
                      </Button>
                      <Button
                        size="sm"
                        variant="dangerGhost"
                        className="size-9 p-0"
                        disabled={!canControl || busy || assignedToLineup}
                        aria-label={`Remove ${source.label}`}
                        title="Remove feed"
                        onClick={() => void save(() => onRemove(source))}
                      >
                        <X aria-hidden="true" className="size-4" />
                      </Button>
                    </>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
        {preview ? (
          <EventOperatorPreview
            key={`${preview.sourceId}:${preview.revision}`}
            source={preview}
            onClose={() => setPreviewId(undefined)}
          />
        ) : null}
      </div>
      {!editing && (
        <details>
          <summary className="cursor-pointer text-sm">Add input</summary>
          {inputEditor()}
        </details>
      )}
      <dialog
        ref={editDialog}
        aria-labelledby="replace-feed-title"
        onClose={() => {
          resetEditor();
          setFailure(undefined);
        }}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-control border border-border bg-surface-strong p-6 text-foreground backdrop:bg-black/60"
      >
        {editing && (
          <>
            <h2 id="replace-feed-title" className="text-lg font-semibold">
              Replace {editing.label}
            </h2>
            {inputEditor()}
            {busy && (
              <Button variant="ghost" className="mt-2" onClick={() => editDialog.current?.close()}>
                Close
              </Button>
            )}
            {failure && (
              <p className="mt-3 text-sm text-danger" role="status">
                {failure}
              </p>
            )}
          </>
        )}
      </dialog>
      {onAssign && control.status.lineupSlots?.length > 0 ? (
        <LineupInputEditor
          sources={sources}
          control={control}
          canControl={canControl}
          busy={busy}
          model={assignment}
          onAssign={onAssign}
          save={save}
        />
      ) : null}
      {failure && !editing ? <p role="status">{failure}</p> : null}
    </section>
  );
}
