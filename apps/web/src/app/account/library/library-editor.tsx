import { ChevronDown, Layers, Trash2, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import type { LibraryEntry, LibraryItem, LibraryLayout } from "./library-data";
import { ItemFields } from "./library-fields";
import { LibraryFits } from "./library-fits";

export type LibraryActions = {
  onSave: (entry: LibraryEntry, revision: number | null, membership?: { groups: string[]; revision: number }) => Promise<void>;
  onRemove: (item: LibraryItem) => Promise<void>;
};

type EditorProps = LibraryActions & {
  item: LibraryItem | null;
  layout: LibraryLayout;
  initialGroup?: string;
  categories: string[];
  creators: string[];
  bases: string[];
  onClose: () => void;
};

function emptyItem(): LibraryEntry {
  return {
    key: crypto.randomUUID(),
    title: "",
    creator: "",
    category: "",
    stockVersion: "",
    sourceUrl: "",
    notes: "",
    thumbnail: "",
    fits: [],
  };
}

function useModal(focusTitle = false) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const modal = ref.current!;
    modal.showModal();
    if (focusTitle) modal.querySelector<HTMLInputElement>("[data-item-title]")?.focus();
    // Close before unmount so the browser can restore focus to the opener.
    return () => modal.close();
  }, [focusTitle]);
  return ref;
}

type Confirmation = "delete" | "discard";

function ConfirmAction({ action, title, busy, onCancel, onConfirm }: {
  action: Confirmation;
  title: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useModal();
  const titleId = useId();
  const deleting = action === "delete";

  return (
    <dialog ref={ref} aria-labelledby={titleId}
      className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md rounded-panel border border-border bg-surface-strong p-5 text-foreground shadow-panel backdrop:bg-black/65"
      onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) onCancel();
      }}>
      <h2 id={titleId} className="text-xl font-semibold wrap-anywhere">
        {deleting ? <>Delete “{title}”?</> : "Discard changes?"}
      </h2>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button type="button" disabled={busy} onClick={onCancel}>
          {deleting ? "Cancel" : "Keep editing"}
        </Button>
        <Button type="button" variant="danger" disabled={busy} onClick={onConfirm}>
          {busy ? "Deleting…" : deleting ? "Delete item" : "Discard changes"}
        </Button>
      </div>
    </dialog>
  );
}

function Membership({ layout, selected, change }: {
  layout: LibraryLayout; selected: string[]; change: (keys: string[]) => void;
}) {
  if (!layout.groups.length) return null;
  return (
    <details className="group min-w-0 rounded-control border border-border md:col-span-2">
      <summary className="control-focus flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm">
        <Layers className="size-4 shrink-0 text-muted" aria-hidden="true" />
        <span className="shrink-0 font-medium">Outfits &amp; groups</span>
        <span className="min-w-0 flex-1 truncate text-muted">
          {layout.groups.filter(g => selected.includes(g.key)).map(g => g.title).join(", ") || "None"}
        </span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" />
      </summary>
      <div className="grid max-h-52 min-w-0 overflow-y-auto border-t border-border p-2 sm:grid-cols-2">
        {layout.groups.map(g => (
          <label key={g.key} className="flex min-h-10 min-w-0 cursor-pointer items-center gap-2 rounded-control px-2 text-sm hover:bg-surface-strong">
            <input type="checkbox" className="size-4 shrink-0 accent-accent" checked={selected.includes(g.key)}
              onChange={e => change(e.target.checked ? [...selected, g.key] : selected.filter(id => id !== g.key))} />
            <span className="wrap-anywhere">{g.title}</span>
          </label>
        ))}
      </div>
    </details>
  );
}

export function LibraryEditor({ item, categories, creators, bases, onSave, onRemove, onClose, layout, initialGroup }: EditorProps) {
  const ref = useModal(!item);
  const titleId = useId();
  const [original] = useState(() => item?.entry ?? emptyItem());
  const [entry, setEntry] = useState(original);
  const memberOf = layout.groups.filter(g => g.items.includes(original.key)).map(g => g.key);
  const [initial] = useState(!item && initialGroup ? [initialGroup] : memberOf);
  const [selected, setSelected] = useState(initial);
  const changed = selected.length !== memberOf.length || selected.some(id => !memberOf.includes(id));
  const [resizing, setResizing] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function update(changes: Partial<LibraryEntry>) {
    setEntry(previous => ({ ...previous, ...changes }));
  }

  function requestClose() {
    if (busy) return;
    if (JSON.stringify([original, initial]) === JSON.stringify([entry, selected])) onClose();
    else setConfirmation("discard");
  }

  async function submit(action: "save" | "delete") {
    if (busy || resizing) return;
    setBusy(true);
    setError("");
    try {
      if (action === "delete" && item) await onRemove(item);
      else await onSave(entry, item?.revision ?? null,
        changed ? { revision: layout.revision, groups: selected } : undefined);
      onClose();
    } catch (cause) {
      setConfirmation(null);
      setBusy(false);
      setError(cause instanceof Error ? cause.message : "Couldn’t update the library. Try again.");
    }
  }

  return (
    <dialog ref={ref} aria-labelledby={titleId}
      className="fixed inset-0 m-auto max-h-dvh w-full max-w-4xl overflow-hidden border border-border bg-background text-foreground shadow-panel backdrop:bg-black/65 sm:w-[calc(100%-2rem)] sm:rounded-panel"
      onCancel={event => {
        event.preventDefault();
        requestClose();
      }}>
      <form className="flex max-h-[calc(100dvh-2px)] flex-col sm:max-h-[calc(100dvh-2rem)]" autoComplete="off"
        onSubmit={event => {
          event.preventDefault();
          if (!confirmation) void submit("save");
        }}>
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-6">
          <h2 id={titleId} className="text-xl font-semibold">{item ? "Edit item" : "Add item"}</h2>
          <Button type="button" aria-label="Close" variant="ghost" size="sm" disabled={busy} onClick={requestClose}>
            <X aria-hidden="true" className="size-5" />
          </Button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6">
          <fieldset disabled={busy} className="grid min-w-0 gap-6 md:grid-cols-2">
            <ItemFields categories={categories} creators={creators} entry={entry} update={update} resizing={resizing} onResize={setResizing} />
            <LibraryFits bases={bases} fits={entry.fits} onChange={fits => update({ fits })} />
            <Membership layout={layout} selected={selected} change={setSelected} />
          </fieldset>
        </div>
        <div className="grid gap-3 border-t border-border px-4 py-3 sm:px-6">
          {error && <Notice role="alert" variant="error">{error}</Notice>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {item && (
              <Button type="button" className="mr-auto px-3" aria-label="Delete item" variant="dangerGhost"
                disabled={busy || resizing} onClick={() => setConfirmation("delete")}>
                <Trash2 aria-hidden="true" className="size-4" />
                <span className="hidden sm:inline">Delete item</span>
              </Button>
            )}
            <Button type="button" onClick={requestClose} disabled={busy}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy || resizing}>
              {busy && !confirmation ? "Saving…" : item ? "Save changes" : "Save item"}
            </Button>
          </div>
        </div>
      </form>

      {confirmation && (
        <ConfirmAction action={confirmation} title={original.title} busy={busy}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => confirmation === "discard" ? onClose() : void submit("delete")} />
      )}
    </dialog>
  );
}
