"use client";

import { Download, Layers, Upload, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { LibraryArtwork } from "./library-artwork";
import type { LibraryGroup, LibraryItem, LibraryLayout } from "./library-data";
import { applyTransfer, reviewTransfer, type LibraryActions } from "./library-review";
import { exportLibrary, importProblem, parseWardrobe, type LibraryBundle } from "./library-transfer";

type Props = LibraryActions & {
  items: LibraryItem[];
  layout: LibraryLayout;
};
type Review = Props & LibraryBundle & { close: (message?: string) => void };

function download(items: LibraryItem[], groups: LibraryGroup[]) {
  const objectUrl = URL.createObjectURL(new Blob([exportLibrary(items, groups)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = "item-library.json";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

function NewContents({ missing, newGroups }: { missing: LibraryBundle["entries"]; newGroups: LibraryGroup[] }) {
  return (
    <ul className="max-h-[min(44dvh,22rem)] divide-y divide-border overflow-auto border-y border-border">
      {newGroups.map(group => <li className="flex items-center gap-3 py-2" key={"group:" + group.key}>
        {group.cover
          ? <LibraryArtwork entry={{ ...group, category: "Outfit", thumbnail: group.cover }} className="h-12 w-10 shrink-0 rounded-control" />
          : <Layers aria-hidden="true" className="size-5 shrink-0 text-muted" />}
        <span className="wrap-anywhere">{group.title}</span>
      </li>)}
      {missing.map((item) => (
        <li className="flex items-center gap-3 py-2" key={item.key}>
          <LibraryArtwork entry={item} className="size-10 shrink-0 rounded-control" />
          <span className="min-w-0">
            <span className="block wrap-anywhere">{item.title}</span>
            <span className="block truncate text-sm text-muted">{item.creator || item.category}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function ImportStatus({ missing, skipped, total, added }: {
  missing: number; skipped: number; total: number; added: number;
}) {
  return <>
    {missing + skipped > 0 && <p className="text-sm text-muted">{missing} new · {skipped} already in your library</p>}
    {total > 0 && <p className="text-sm">{added} new groups · {total - added} already saved</p>}
  </>;
}

type SelectionProps = {
  review: ReturnType<typeof reviewTransfer>;
  totalGroups: number;
  fill: boolean;
  setFill: (value: boolean) => void;
  failed: boolean;
};

function ImportSelection({ review, totalGroups, fill, setFill, failed }: SelectionProps) {
  const { missing, skipped, groups: merged, newGroups, available, pictures, covers, excess, total } = review;
  if (!merged) {
    return <Notice role="alert" variant="warning">Too many groups or incompatible links. No changes made.</Notice>;
  }

  return (
    <div className="mt-3 space-y-4">
      <ImportStatus total={totalGroups} added={newGroups.length}
        missing={missing.length} skipped={skipped} />
      {available > 0 && (
        <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
          <input type="checkbox" className="size-4 accent-accent" checked={fill}
            onChange={event => setFill(event.currentTarget.checked)} />
          Fill missing images
          <span className="tabular-nums text-muted">{available}</span>
        </label>
      )}
      {total > 0 && <NewContents missing={[...pictures.map(p => p.entry), ...missing]}
        newGroups={[...covers, ...newGroups]} />}
      {excess > 0 && <Notice variant="warning" role="alert">Over the item limit by {excess}.</Notice>}
      {failed && <Notice variant="error" role="alert">Import stopped. Retry to add the remaining pieces and groups.</Notice>}
    </div>
  );
}

function ImportReview(props: Review) {
  const { groups, items, close, layout } = props;
  const [fill, setFill] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [progress, setProgress] = useState(0);
  const [total, setTotal] = useState(0);
  const [savingOutfits, setSavingOutfits] = useState(false);
  const [failed, setFailed] = useState(false);
  const review = reviewTransfer(items, layout, props, fill);
  const { excess, groups: merged, newGroups } = review;
  const hasChanges = review.total > 0;
  const action = newGroups.length || review.count ? "Import selection" : "Import new items";
  const busy = total > 0;

  useLayoutEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  async function accept() {
    if (!hasChanges || !merged || busy) return;
    setFailed(false);
    setSavingOutfits(false);
    setProgress(0);
    setTotal(review.total);
    try {
      close(await applyTransfer(review, {
        ...props,
        saveGroups: async next => {
          setSavingOutfits(true);
          await props.saveGroups(next);
        },
      }, setProgress));
    } catch {
      setTotal(0);
      setFailed(true);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="import-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}
      className="m-auto max-h-[85dvh] w-[min(30rem,94vw)] overflow-auto rounded-panel border border-border bg-background p-5 text-foreground shadow-panel backdrop:bg-black/65"
    >
      <h2 className="text-xl font-semibold" id="import-title">Import items</h2>
      {busy ? (
        <p className="mt-4" role="status">
          {savingOutfits ? "Saving outfits…" : `Adding ${progress} of ${total}…`}
        </p>
      ) : (
        <ImportSelection review={review} totalGroups={groups.length} fill={fill} setFill={setFill} failed={failed} />
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={() => close()}>
          {hasChanges ? "Cancel" : "Close"}
        </Button>
        {(busy || hasChanges) && (
          <Button type="button" variant="primary" disabled={busy || !merged || excess > 0} onClick={accept}>
            {failed ? "Retry" : action}
          </Button>
        )}
      </div>
    </dialog>
  );
}

export function LibraryTools(props: Props) {
  const { items, layout } = props;
  const input = useRef<HTMLInputElement>(null);
  const [bundle, setBundle] = useState<LibraryBundle | null>(null);
  const [message, setMessage] = useState("");
  const [reading, setReading] = useState(false);

  async function choose(file: File) {
    setReading(true);
    setMessage("");
    try {
      setBundle(await parseWardrobe(file));
    } catch (error) {
      setMessage(importProblem(error, file.size));
    } finally {
      setReading(false);
    }
  }
  function close(result?: string) {
    setBundle(null);
    if (result) setMessage(result);
  }

  return (
    <>
      <input hidden type="file" ref={input} accept=".json,application/json" aria-label="Library file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.currentTarget.value = "";
          if (file) void choose(file);
        }}
      />
      {message && <div role="status" className="flex max-w-64 items-center gap-1 text-sm text-muted">
        {message}
        <Button aria-label="Dismiss" type="button" size="sm" variant="ghost" onClick={() => setMessage("")}>
          <X className="size-4" />
        </Button>
      </div>}
      {(items.length > 0 || layout.groups.length > 0) && (
        <Button type="button" aria-label="Export" title="Export" className="px-3" variant="ghost" onClick={() => download(items, layout.groups)}>
          <Download aria-hidden="true" className="size-4" /> <span className="hidden sm:inline">Export</span>
        </Button>
      )}
      <Button type="button" className="px-3" aria-label="Import" title="Import" variant="secondary" disabled={reading} onClick={() => input.current?.click()}>
        <Upload aria-hidden="true" className="size-4" /> <span className="hidden sm:inline">Import</span>
      </Button>
      {bundle && <ImportReview {...props} {...bundle} close={close} />}
    </>
  );
}
