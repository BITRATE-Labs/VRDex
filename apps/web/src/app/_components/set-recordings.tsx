"use client";

import type { FunctionReturnType } from "convex/server";
import { useMutation } from "convex/react";
import { ExternalLink, Headphones, ListMusic, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import dynamic from "next/dynamic";
import { api } from "@convex-generated-api";
import { Button } from "@/components/ui/button";
import styles from "./event-public-page.module.css";

export type RecordingRow = FunctionReturnType<typeof api.eventSets.forLineup>[number];
export type RecordingAction =
  | { kind: "edit"; editor: RecordingRow["editors"][number]; recording?: RecordingRow["recordings"][number] }
  | { kind: "remove" | "tracks"; recording: RecordingRow["recordings"][number] };

const RecordingDialog = dynamic(() => import("./set-recording-dialog"), { ssr: false });

function service(url: string) {
  switch (new URL(url).hostname) {
    case "soundcloud.com": return "SoundCloud";
    case "mixcloud.com": return "Mixcloud";
    case "archive.org": return "Internet Archive";
    case "www.youtube.com": return "YouTube";
    default: return "Listen";
  }
}

function AllowRecording({ entry }: { entry: RecordingRow["paused"][number] }) {
  const allow = useMutation(api.eventSets.allow);
  const [state, setState] = useState<"saving" | "failed">();
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => () => {
    const button = trigger.current;
    if (button && document.activeElement === button) button.closest<HTMLElement>("[data-lineup-row]")?.focus();
  }, []);
  return (
    <Button type="button" data-recording-artist={entry.artistId} variant="secondary" size="sm"
      className="min-h-11 max-w-full justify-self-start whitespace-normal aria-disabled:opacity-60" aria-disabled={state === "saving"}
      onClick={async event => {
        if (state === "saving") return;
        trigger.current = event.currentTarget;
        setState("saving");
        try {
          await allow({ id: entry.id, version: entry.version });
        } catch {
          setState("failed");
        }
      }}>
      {state === "failed" ? "Retry" : "Allow recording"} · {entry.label}
    </Button>
  );
}

export function SetRecordings({ slug, row }: { slug: string; row: RecordingRow }) {
  const [action, setAction] = useState<RecordingAction>();
  function open(event: MouseEvent<HTMLButtonElement>, action: RecordingAction) {
    // WebKit leaves focus on the containing landmark for a tapped button.
    event.currentTarget.focus({ preventScroll: true });
    setAction(action);
  }
  const container = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef("");

  // Wait for both the replacement control and the dialog releasing focus.
  useEffect(() => {
    if (action || !restoreFocus.current) return;
    const target = container.current?.querySelector<HTMLElement>(restoreFocus.current);
    if (!target) return;
    restoreFocus.current = "";
    if (document.activeElement?.contains(target) || container.current?.contains(document.activeElement)) {
      target.focus({ preventScroll: true });
    }
  }, [action, row]);
  return (
    <div ref={container} className={`${styles.recordings} grid gap-1 pb-3 text-sm [overflow-wrap:anywhere]`}>
      {row.recordings.map(recording => {
        const editor = row.editors.find(item => item.artistId === recording.artistId);
        return (
          <div key={recording.id} className="flex flex-wrap items-center gap-x-2">
            <a href={recording.url} data-recording-artist={recording.artistId} rel="noopener noreferrer ugc" target="_blank"
              className="inline-flex min-h-11 min-w-0 max-w-full items-center gap-2 py-1 pr-1 font-semibold text-accent-strong hover:underline focus-visible:outline-accent">
              <Headphones className="size-4 shrink-0" aria-hidden="true" />
              <span>{recording.label} <span className="font-normal text-muted">· {service(recording.url)}</span></span>
              <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
            </a>
            {recording.entryCount ? (
              <Button variant="ghost" size="sm" className="min-h-11 gap-2 px-2" type="button"
                aria-label={"Tracklist for " + recording.label} onClick={event => open(event, { kind: "tracks", recording })}>
                <ListMusic className="size-4 shrink-0" aria-hidden="true" />Tracklist
              </Button>
            ) : null}
            {editor || recording.remove ? (
              <div className="ml-auto flex flex-wrap">
                {editor ? <Button variant="ghost" type="button" className="min-h-11 min-w-11 p-2" title="Edit recording"
                  aria-label={"Edit recording for " + recording.label} onClick={event => open(event, { kind: "edit", editor, recording })}>
                  <Pencil className="size-4" aria-hidden="true" />
                </Button> : null}
                {recording.remove ? <Button variant="dangerGhost" type="button" className="min-h-11 min-w-11 p-2" title="Remove recording"
                  aria-label={"Remove recording for " + recording.label} onClick={event => open(event, { kind: "remove", recording })}>
                  <Trash2 className="size-4" aria-hidden="true" />
                </Button> : null}
              </div>
            ) : null}
          </div>
        );
      })}
      {row.paused?.map(entry => <AllowRecording key={entry.id} entry={entry} />)}
      {row.editors.filter(person => !row.recordings.some(item => item.artistId === person.artistId)).map(editor => (
        <Button key={editor.artistId} type="button" data-recording-artist={editor.artistId} variant="secondary" size="sm" className="min-h-11 max-w-full justify-self-start gap-2 px-[10px]"
          aria-label={"Link recording for " + editor.label} onClick={event => open(event, { kind: "edit", editor })}>
          <Plus className="size-4 shrink-0" aria-hidden="true" />
          <span>Link recording{row.editors.length > 1 ? " · " + editor.label : ""}</span>
        </Button>
      ))}
      {action ? <RecordingDialog slug={slug} row={row} action={action} close={changedArtist => {
        const tag = action.kind === "remove" ? "button" : "a";
        restoreFocus.current = changedArtist ? `${tag}[data-recording-artist="${CSS.escape(changedArtist)}"]` : "";
        setAction(undefined);
      }} /> : null}
    </div>
  );
}
