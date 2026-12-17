"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { api } from "@convex-generated-api";
import {
  MAX_TIMELINE_BYTES, SetTimelineSchema, listeningPage, type SetTimeline,
} from "@vrdex/api-contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldText, Input, Textarea } from "@/components/ui/field";
import type { RecordingAction, RecordingRow } from "./set-recordings";

function clock(frame: number, rate: number) {
  const secs = Math.floor(frame / rate);
  return Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0");
}

function Tracklist({ timeline }: { timeline: SetTimeline }) {
  return (
    <ol aria-label="Tracklist" className="grid grid-cols-1 divide-y divide-border">
      {timeline.entries.map((entry, index) => (
        <li key={index} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2">
          <span className="text-xs text-muted tabular-nums">
            {clock(entry.start, timeline.sampleRate)} – {clock(entry.end, timeline.sampleRate)}
          </span>
          <span className="min-w-0 flex-1 basis-44 [overflow-wrap:anywhere]">{entry.label}</span>
        </li>
      ))}
    </ol>
  );
}

type Props = { slug: string; row: RecordingRow; action: RecordingAction; close: (changedArtist?: string) => void };

function dialogTitle(action: RecordingAction) {
  if (action.kind === "tracks") return "Tracklist";
  if (action.kind === "remove") return action.recording?.block ? "Block relinking?" : "Remove recording?";
  return action.recording ? "Edit recording" : "Link recording";
}

function withdrawalChanged(
  target: RecordingRow["recordings"][number],
  existing: RecordingAction["recording"],
) {
  return !target.remove || target.block !== existing?.block ||
    target.remove.version !== existing?.remove?.version;
}

function recordingTarget(row: RecordingRow, action: RecordingAction) {
  const editor = action.kind === "edit" ? action.editor : undefined;
  const existing = action.recording;
  const current = row.editors.find(person => person.artistId === editor?.artistId);
  const target = row.recordings.find(item => item.id === existing?.id);
  const changed = editor
    ? !current || current.expectedVersion !== editor.expectedVersion ||
      current.expectedSlotUpdatedAt !== editor.expectedSlotUpdatedAt
    : !target || (action.kind === "remove" && withdrawalChanged(target, existing));
  const label = editor?.label ?? target?.label ?? existing?.label;
  return { editor, existing, changed, label };
}

function useRecordingPreview(
  { action, row, slug }: Props,
  input: string,
  replacement: SetTimeline | null | undefined,
) {
  const existing = action.recording;
  const needTracks = action.kind !== "remove" && Boolean(existing?.entryCount) && replacement === undefined;
  const detail = useQuery(api.eventSets.getPublic, needTracks ? { slug, setId: row.setId } : "skip");
  const liveRecording = detail?.set.recordings.find(item => item.id === existing?.id);
  // An artist can replace both the URL and the tracks without changing the recording ID.
  const url = action.kind === "tracks" ? liveRecording?.url : listeningPage(input.trim());
  const previous = liveRecording?.timeline;
  const timeline = replacement === undefined ? previous : replacement ?? undefined;
  const waiting = needTracks && detail === undefined;
  return { timeline, url, waiting, missing: needTracks && !waiting && !previous };
}

function useTracklistImport(setFailed: (failed: boolean) => void) {
  const importSequence = useRef(0);
  const pasteButtonId = useId();
  const [replacement, setReplacement] = useState<SetTimeline | null>();
  const [importState, setImportState] = useState<"idle" | "reading" | "invalid" | "paste" | "retryPaste">("idle");
  const pasting = importState === "paste" || importState === "retryPaste";
  const invalid = importState === "invalid" || importState === "retryPaste";

  async function importTracklist(source: File | string) {
    const sequence = ++importSequence.current;
    const pasted = typeof source === "string";
    setFailed(false);
    if (!pasted) setImportState("reading");
    try {
      // Limit the raw payload too. Even a tiny timeline can arrive padded with whitespace.
      if (pasted ? source.length > MAX_TIMELINE_BYTES || new TextEncoder().encode(source).length > MAX_TIMELINE_BYTES
        : source.size > MAX_TIMELINE_BYTES) throw Error();
      const parsed = SetTimelineSchema.parse(JSON.parse(pasted ? source : await source.text()));
      if (importSequence.current !== sequence) return;
      setReplacement(parsed);
      setImportState("idle");
      if (pasted) document.getElementById(pasteButtonId)?.focus({ preventScroll: true });
    } catch {
      if (importSequence.current === sequence) setImportState(pasted ? "retryPaste" : "invalid");
    }
  }

  function togglePaste() {
    importSequence.current++;
    setImportState(pasting ? "idle" : "paste");
  }

  function clear() {
    importSequence.current++;
    if (!invalid) setReplacement(null);
    setImportState("idle");
  }

  return {
    replacement, pasteButtonId, pasting, invalid, reading: importState === "reading",
    importTracklist, togglePaste, clear,
  };
}

function TracklistImport({ tracks, saving, waiting, timeline }: {
  tracks: ReturnType<typeof useTracklistImport>;
  saving: boolean;
  waiting: boolean;
  timeline: SetTimeline | undefined;
}) {
  const { pasteButtonId, pasting, invalid, importTracklist } = tracks;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative inline-flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-control border border-border bg-surface-strong px-3 py-2 font-semibold hover:bg-surface-elevated focus-within:outline-2 focus-within:outline-accent">
          {timeline ? "Replace tracklist" : "Add tracklist"}
          <input type="file" accept=".json,application/json" disabled={saving || waiting}
            className="absolute inset-0 size-full cursor-pointer opacity-0" aria-label="Tracklist JSON"
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void importTracklist(file);
            }} />
        </label>
        <Button id={pasteButtonId} type="button" size="sm" variant="secondary" className="min-h-11"
          aria-expanded={pasting} disabled={saving || waiting}
          onClick={tracks.togglePaste}>{pasting ? "Cancel paste" : "Paste JSON"}</Button>
        {!pasting && (timeline || invalid ? <Button type="button" size="sm" variant="ghost" className="min-h-11" disabled={saving}
          onClick={tracks.clear}>{invalid ? "Dismiss" : "Clear tracklist"}</Button> : <FieldText>JSON · Optional</FieldText>)}
      </div>
      {pasting ? (
        <Textarea autoFocus aria-label="Paste tracklist JSON" placeholder="Paste JSON" rows={2}
          autoComplete="off" data-lpignore="true" spellCheck={false} aria-invalid={invalid}
          onFocus={event => event.currentTarget.scrollIntoView({ block: "nearest" })}
          value=""
          onChange={event => {
            // Some mobile keyboards insert the whole selection as text without a paste event.
            if (event.currentTarget.value) void importTracklist(event.currentTarget.value);
          }}
          onPaste={event => {
            // Never read a clipboard in the background or keep a raw export in the form.
            event.preventDefault();
            void importTracklist(event.clipboardData.getData("text/plain"));
          }} />
      ) : null}
      {invalid ? <span role="alert" className="text-danger">Invalid tracklist</span> : null}
    </>
  );
}

type RecordingForm = ReturnType<typeof useRecordingForm>;

function useRecordingForm(props: Props) {
  const { action, row, close } = props;
  const router = useRouter();
  const publish = useMutation(api.eventSets.publish);
  const remove = useMutation(api.eventSets.remove);
  const [input, setInput] = useState(action.recording?.url ?? "");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const tracks = useTracklistImport(setFailed);
  const { editor, existing, changed, label } = recordingTarget(row, action);
  const { timeline, url, waiting, missing } = useRecordingPreview(props, input, tracks.replacement);
  const unavailable = changed || missing;
  const busy = saving || tracks.reading || waiting;
  const disabled = unavailable || tracks.invalid || tracks.pasting || busy || (action.kind === "edit" && !url);

  async function submit() {
    if (disabled) return;
    setFailed(false);
    setSaving(true);
    try {
      if (action.kind === "remove" && existing?.remove) {
        await remove(existing.remove);
      } else if (editor && url) {
        const { artistId, expectedVersion, expectedSlotUpdatedAt } = editor;
        await publish({
          eventId: row.eventId, setId: row.setId, artistId, expectedVersion, expectedSlotUpdatedAt,
          recording: { url, ...(timeline ? { timeline } : {}) },
        });
      } else return;
      close(editor?.artistId ?? existing?.artistId);
      // Back to Recent sets must reflect the new or withdrawn Listen link.
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return {
    input, setInput, saving, failed, setFailed, editor, existing, label, tracks,
    timeline, url, waiting, unavailable, busy, disabled, submit,
  };
}

function RecordingFields({ form }: { form: RecordingForm }) {
  const { input, setInput, setFailed, url, saving, waiting, timeline, tracks } = form;
  return (
    <>
      <Field>
        <span>Recording URL</span>
        <Input type="url" aria-label="Recording URL" value={input} maxLength={1024} autoComplete="off" data-lpignore="true"
          inputMode="url" disabled={saving} placeholder="https://" aria-invalid={Boolean(input && !url)}
          onChange={event => { setInput(event.target.value); setFailed(false); }} />
        <FieldText>SoundCloud · Mixcloud · YouTube · Internet Archive</FieldText>
      </Field>
      {input && !url ? <span role="alert" className="text-danger">Invalid URL</span> : null}
      <TracklistImport tracks={tracks} saving={saving} waiting={waiting} timeline={timeline} />
    </>
  );
}

function RecordingPreview({ form }: { form: RecordingForm }) {
  const { unavailable, saving, waiting, editor, url, timeline } = form;
  if (unavailable && !saving) return <p role="alert">Set changed</p>;
  if (waiting) return <p role="status">Loading…</p>;
  return (
    <div className="min-w-0">
      {editor && url ? <h3 className="mb-1 font-semibold">Public preview</h3> : null}
      {url ? <p className="text-muted">{url}</p> : null}
      {timeline ? <Tracklist timeline={timeline} /> : null}
    </div>
  );
}

function RecordingControls({ form, close }: { form: RecordingForm; close: Props["close"] }) {
  const { saving, editor, existing, disabled, submit } = form;
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" className="min-h-11" onClick={() => close()} disabled={saving}>Cancel</Button>
      <Button type="button" className="min-h-11" variant={editor ? "primary" : "danger"} disabled={disabled}
        onClick={() => void submit()}>{saving ? "Saving…" : editor ? "Publish" : existing?.block ? "Remove & block" : "Remove"}</Button>
    </div>
  );
}

export default function RecordingDialog(props: Props) {
  const { action, close } = props;
  const form = useRecordingForm(props);
  const { saving, label, busy, editor, failed, unavailable } = form;
  const title = dialogTitle(action);
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog ref={dialog} data-ph-no-capture aria-labelledby={heading}
      onCancel={event => { event.preventDefault(); if (!saving) close(); }}
      className="ph-no-capture fixed inset-0 m-auto max-h-[calc(100dvh-24px)] w-[calc(100%-24px)] max-w-lg overflow-y-auto rounded-panel border border-border bg-background text-foreground backdrop:bg-black/60 [overflow-wrap:anywhere]">
      <div className="top-0 z-10 flex items-start justify-between gap-[8px] border-b border-border bg-background p-[12px] sm:sticky sm:p-5">
        <div className="min-w-0">
          <h2 id={heading} className="text-base font-semibold sm:text-xl">{title}</h2>
          <p className="mt-1 text-muted">{label}</p>
        </div>
        <Button type="button" variant="ghost" aria-label="Close" disabled={saving}
          className="size-[44px] shrink-0 p-0" onClick={() => close()}><X className="size-5" aria-hidden="true" /></Button>
      </div>
      <div className="grid grid-cols-1 gap-4 p-[12px] sm:p-5" aria-busy={busy}>
        {editor ? <RecordingFields form={form} /> : null}
        <RecordingPreview form={form} />
        {failed && !unavailable ? <p role="alert" className="text-danger">Not saved</p> : null}
        {action.kind !== "tracks" ? <RecordingControls form={form} close={close} /> : null}
      </div>
    </dialog>
  );
}
