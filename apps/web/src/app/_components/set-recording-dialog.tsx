"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { X } from "lucide-react";
import { api } from "@convex-generated-api";
import {
  MAX_TIMELINE_BYTES, SetTimelineSchema, listeningPage, type SetTimeline,
} from "@vrdex/api-contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldText, Input } from "@/components/ui/field";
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

export default function RecordingDialog({ slug, row, action, close }: Props) {
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const fileRead = useRef(0);
  const publish = useMutation(api.eventSets.publish);
  const remove = useMutation(api.eventSets.remove);
  const [input, setInput] = useState(action.recording?.url ?? "");
  const [replacement, setReplacement] = useState<SetTimeline | null>();
  const [fileState, setFileState] = useState<"idle" | "reading" | "invalid">("idle");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const editor = action.kind === "edit" ? action.editor : undefined;
  const existing = action.recording;
  const url = listeningPage(input.trim());
  const needTracks = action.kind !== "remove" && Boolean(existing?.entryCount) && replacement === undefined;
  const detail = useQuery(api.eventSets.getPublic, needTracks ? { slug, setId: row.setId } : "skip");
  const previous = detail?.set.recordings.find(item => item.id === existing?.id)?.timeline;
  const timeline = replacement === undefined ? previous : replacement ?? undefined;
  const waiting = needTracks && detail === undefined;
  const current = row.editors.find(person => person.artistId === editor?.artistId);
  const target = row.recordings.find(item => item.id === existing?.id);
  const changed = editor
    ? !current || current.expectedVersion !== editor.expectedVersion ||
      current.expectedSlotUpdatedAt !== editor.expectedSlotUpdatedAt
    : !target || (action.kind === "remove" && (!target.remove || target.remove.version !== existing?.remove?.version));
  const unavailable = changed || (needTracks && !waiting && !previous);
  const label = editor?.label ?? existing?.label;
  const title = action.kind === "tracks" ? "Tracklist" : action.kind === "remove" ? "Remove recording?"
    : existing ? "Edit recording" : "Link recording";
  const invalid = fileState === "invalid";
  const busy = saving || fileState === "reading" || waiting;
  const disabled = unavailable || invalid || busy || (action.kind === "edit" && !url);

  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  async function importTracklist(file: File) {
    const sequence = ++fileRead.current;
    setFileState("reading");
    try {
      if (file.size > MAX_TIMELINE_BYTES) throw Error();
      const parsed = SetTimelineSchema.parse(JSON.parse(await file.text()));
      if (fileRead.current !== sequence) return;
      setReplacement(parsed);
      setFileState("idle");
    } catch {
      if (fileRead.current === sequence) setFileState("invalid");
    }
  }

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
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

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
        {editor ? (
          <>
            <Field>
              <span>Recording URL</span>
              <Input type="url" aria-label="Recording URL" value={input} maxLength={1024} autoComplete="off" data-lpignore="true"
                inputMode="url" disabled={saving} placeholder="https://" aria-invalid={Boolean(input && !url)}
                onChange={event => { setInput(event.target.value); setFailed(false); }} />
              <FieldText>SoundCloud · Mixcloud · YouTube · Internet Archive</FieldText>
            </Field>
            {input && !url ? <span role="alert" className="text-danger">Invalid URL</span> : null}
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
              {timeline || invalid ? <Button type="button" size="sm" variant="ghost" className="min-h-11" disabled={saving}
                onClick={() => {
                  fileRead.current++;
                  if (!invalid) setReplacement(null);
                  setFileState("idle");
                }}>{invalid ? "Dismiss" : "Clear tracklist"}</Button> : <FieldText>JSON · Optional</FieldText>}
            </div>
            {invalid ? <span role="alert" className="text-danger">Invalid tracklist</span> : null}
          </>
        ) : null}
        {unavailable && !saving ? <p role="alert">Set changed</p> : waiting ? <p role="status">Loading…</p> : (
          <div className="min-w-0">
            {editor && url ? <h3 className="mb-1 font-semibold">Public preview</h3> : null}
            {url ? <p className="text-muted">{url}</p> : null}
            {timeline ? <Tracklist timeline={timeline} /> : null}
          </div>
        )}
        {failed && !unavailable ? <p role="alert" className="text-danger">Not saved</p> : null}
        {action.kind !== "tracks" ? (
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" className="min-h-11" onClick={() => close()} disabled={saving}>Cancel</Button>
            <Button type="button" className="min-h-11" variant={editor ? "primary" : "danger"} disabled={disabled}
              onClick={() => void submit()}>{saving ? "Saving…" : editor ? "Publish" : "Remove"}</Button>
          </div>
        ) : null}
      </div>
    </dialog>
  );
}
