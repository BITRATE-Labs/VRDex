import { Check, ExternalLink, ImagePlus, Pencil, Store, Trash2, Undo2 } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { LibraryArtwork } from "./library-artwork";
import { LibraryChoice } from "./library-choice";
import type { LibraryEntry } from "./library-data";
import { LibraryNotes, LibraryVersion } from "./library-optional";
import { storeLink } from "./library-original";
import { makeLibraryThumbnail, pictureErrorMessage } from "./library-thumbnail";

type PhotoProps = {
  entry: LibraryEntry;
  update: (changes: Partial<LibraryEntry>) => void;
  resizing: boolean;
  onResize: (busy: boolean) => void;
};

function PhotoPicker({ entry, update, resizing, onResize }: PhotoProps) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [removed, setRemoved] = useState("");
  const label = entry.thumbnail ? "Replace image" : "Add image";

  async function chooseFile(file: File) {
    if (resizing || input.current?.matches(":disabled")) return;
    setError("");
    onResize(true);
    try {
      update({ thumbnail: await makeLibraryThumbnail(file) });
      setRemoved("");
    } catch (cause) {
      setError(pictureErrorMessage(cause));
    } finally {
      onResize(false);
    }
  }

  return (
    <div className="grid min-w-0 content-start gap-1">
      <input ref={input} hidden aria-label="Item image" type="file" accept="image/jpeg,image/png,image/webp"
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void chooseFile(file);
        }} />
      <div className="relative w-full overflow-hidden rounded-control border border-border bg-surface-strong focus-within:border-accent"
        onDragOver={event => {
          event.preventDefault();
          if (event.dataTransfer.types.includes("Files")) setDragging(true);
        }}
        onDragLeave={event => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false);
        }}
        onDrop={event => {
          event.preventDefault();
          setDragging(false);
          const files = event.dataTransfer.files;
          if (files.length === 1) void chooseFile(files[0]);
          else setError("Drop a single image.");
        }}>
        <button type="button" disabled={resizing} aria-label={label} title={label + " or drop a file"}
          className="control-focus group/photo relative block w-full cursor-pointer rounded-control focus-visible:outline-offset-[-3px] disabled:cursor-wait"
          onClick={() => input.current?.click()}>
          <LibraryArtwork entry={entry} className="pointer-events-none aspect-square w-full" />
          {(dragging || resizing) && (
            <span role="status" className="pointer-events-none absolute inset-0 grid place-items-center rounded-control border-2 border-dashed border-accent bg-surface-strong p-1 text-sm text-accent">
              {resizing ? "Resizing…" : "Drop image"}
            </span>
          )}
          <span className={cn("pointer-events-none flex min-h-(--bl-control-sm) items-center justify-center gap-1 border-t border-border text-xs font-medium group-hover/photo:text-accent any-pointer-coarse:min-h-(--bl-target-touch)",
            (entry.thumbnail || removed) && "pr-9 any-pointer-coarse:pr-11")}>
            <ImagePlus aria-hidden="true" className="size-3.5" />
            <span className="hidden min-[350px]:inline">{entry.thumbnail ? "Replace" : "Add"}</span>
          </span>
        </button>
        {(entry.thumbnail || removed) && (
          <Button type="button" size="sm" variant="ghost"
            title={removed ? "Undo removal" : "Remove image"} aria-label={removed ? "Undo removal" : "Remove image"}
            disabled={resizing} className="absolute right-0 bottom-0 w-9 px-2"
            onClick={() => {
              setRemoved(entry.thumbnail);
              update({ thumbnail: removed });
              setError("");
            }}>
            {removed ? <Undo2 aria-hidden="true" className="size-4" /> : <Trash2 aria-hidden="true" className="size-4" />}
          </Button>
        )}
      </div>
      {error && <p className="text-xs text-danger" role="alert">{error}</p>}
    </div>
  );
}

function StoreLink({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [editing, setEditing] = useState(!value);
  const id = useId();
  const store = storeLink(value);
  const message = "Use an HTTPS link without a username or password.";
  const invalid = Boolean(value && !store);

  function switchMode(edit: boolean) {
    setEditing(edit);
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  }

  return (
    <div className="grid min-w-0 gap-(--bl-control-gap) text-sm">
      <label className="font-medium" htmlFor={editing ? id : undefined}>Store link</label>
      {editing || !store ? (
        <>
          <div className="flex min-w-0 items-center gap-2">
            <Input id={id} type="url" inputMode="url" spellCheck={false} maxLength={500} placeholder="https://"
              value={value} aria-invalid={invalid} aria-describedby={invalid ? id + "-error" : undefined}
              onChange={event => {
                const url = event.target.value;
                event.target.setCustomValidity(url && !storeLink(url) ? message : "");
                onChange(url);
              }} />
            {store && (
              <Button type="button" aria-label="Done editing link" title="Done" className="shrink-0 px-3"
                onClick={() => switchMode(false)}>
                <Check aria-hidden="true" className="size-4" />
              </Button>
            )}
          </div>
          {invalid && <p id={id + "-error"} role="alert" className="text-sm text-danger">{message}</p>}
        </>
      ) : (
        <div className="flex min-w-0 items-center gap-2">
          <a id={id} href={store.href} target="_blank" rel="noopener noreferrer" title={store.href}
            className="control-focus flex min-h-(--bl-control-lg) min-w-0 flex-1 items-center gap-2 rounded-control border border-border bg-surface-strong px-3 text-accent hover:border-accent">
            <Store aria-hidden="true" className="size-4 shrink-0" />
            <span className="truncate">
              {store.host}
              {store.pathname !== "/" && <span className="text-muted">{store.pathname}</span>}
            </span>
            <span className="sr-only"> (opens in a new tab)</span>
            <ExternalLink aria-hidden="true" className="ml-auto size-3.5 shrink-0" />
          </a>
          <Button type="button" aria-label="Edit store link" title="Edit store link" className="shrink-0 px-3"
            onClick={() => switchMode(true)}>
            <Pencil aria-hidden="true" className="size-4" />
          </Button>
        </div>
      )}
    </div>
  );
}

export function ItemFields(props: PhotoProps & { categories: string[]; creators: string[] }) {
  const { entry, update, categories, creators } = props;
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="grid min-w-0 content-start gap-4">
      <h3 id={headingId} className="flex min-h-(--bl-control-sm) items-center text-lg font-semibold any-pointer-coarse:min-h-(--bl-target-touch)">Original item</h3>
      <div className="grid min-w-0 grid-cols-[min(37%,7.5rem)_minmax(0,1fr)] items-start gap-3 sm:gap-4">
        <PhotoPicker {...props} />
        <div className="grid min-w-0 gap-3">
          <Field>
            Title
            <Input data-item-title required pattern=".*\S.*" maxLength={120} value={entry.title}
              onChange={event => update({ title: event.target.value })} />
          </Field>
          <LibraryChoice label="Creator" kind="creator" options={creators} value={entry.creator}
            maxLength={120} onChange={creator => update({ creator })} />
        </div>
      </div>
      <div className="grid min-w-0 gap-3 min-[390px]:grid-cols-2">
        <LibraryChoice label="Category" kind="category" options={categories} value={entry.category}
          maxLength={60} onChange={category => update({ category })} />
        <LibraryVersion label="Stock version" value={entry.stockVersion} onChange={stockVersion => update({ stockVersion })} />
      </div>
      <StoreLink value={entry.sourceUrl} onChange={sourceUrl => update({ sourceUrl })} />
      <LibraryNotes label="Item notes" value={entry.notes} onChange={notes => update({ notes })} />
    </section>
  );
}
