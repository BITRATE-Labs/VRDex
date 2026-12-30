import { ChevronRight, FolderOpen, Layers, Maximize2, Pencil, Plus, X } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { LibraryArtwork } from "./library-artwork";
import type { LibraryGroup, LibraryItem } from "./library-data";
import { groupRoots } from "./library-groups";
import { matchingItems, PieceGrid } from "./library-pieces";

type View = Map<string, LibraryItem[]>;
type GroupCards = {
  groups: LibraryGroup[];
  views: View;
  open: (key: string) => void;
};

function count(items: LibraryItem[]) {
  return items.length === 1 ? "1 piece" : items.length + " pieces";
}

function Portrait({ group, className }: { group: LibraryGroup; className?: string }) {
  return <LibraryArtwork entry={{ key: group.key, category: "Outfit", title: group.title, thumbnail: group.cover ?? "" }}
    className={cn("aspect-[4/5] w-full", className)} />;
}

function OutfitPhoto({ group }: { group: LibraryGroup }) {
  const viewer = useRef<HTMLDialogElement>(null);
  const title = useId();
  return (
    <div className="self-start lg:sticky lg:top-24 lg:row-span-2">
      <button type="button" className="group control-focus relative block w-full cursor-zoom-in overflow-hidden rounded-panel border border-border hover:border-accent"
        aria-label={"Enlarge " + group.title + " image"} aria-haspopup="dialog" onClick={() => viewer.current?.showModal()}>
        <Portrait group={group} />
        <span className="absolute right-2 bottom-2 grid size-7 place-items-center rounded-control bg-background text-foreground group-hover:text-accent sm:size-9">
          <Maximize2 aria-hidden="true" className="size-4" />
        </span>
      </button>
      <dialog ref={viewer} className="m-auto w-[min(93vw,67dvh,38rem)] overflow-hidden rounded-panel border border-border bg-surface-strong text-foreground shadow-panel backdrop:bg-black/70"
        aria-labelledby={title}>
        <div className="flex items-center gap-3 px-3 py-2">
          <h2 id={title} className="min-w-0 flex-1 truncate text-lg font-semibold">{group.title}</h2>
          <Button type="button" aria-label="Close image" variant="ghost" onClick={() => viewer.current?.close()}>
            <X className="size-5" aria-hidden="true" />
          </Button>
        </div>
        <Portrait group={group} className="max-h-[calc(93dvh-4rem)]" />
      </dialog>
    </div>
  );
}

function Cover({ group, pieces }: { group: LibraryGroup; pieces: LibraryItem[] }) {
  if (group.cover) return <Portrait group={group} />;
  const photos = pieces.filter(item => item.entry.thumbnail);
  const cards = (photos.length ? photos : pieces).slice(0, 3);
  return (
    <span className={cn("grid aspect-[4/5] w-full gap-px bg-border",
      cards.length === 2 && "grid-cols-2",
      cards.length === 3 && "grid-cols-[2fr_1fr] grid-rows-2")}>
      {cards.map(({ entry }, index) => (
        <LibraryArtwork key={entry.key} entry={entry}
          className={cn("h-full w-full", cards.length === 3 && index === 0 && "row-span-2")} />
      ))}
      {!cards.length && (
        <span className="grid place-items-center bg-canvas-muted text-muted">
          <FolderOpen aria-hidden="true" className="size-10" strokeWidth={1.5} />
        </span>
      )}
    </span>
  );
}

function GroupGrid({ groups, views, open, compact }: GroupCards & { compact?: boolean }) {
  return (
    <ul className={cn("grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3", !compact && "xl:grid-cols-4")}>
      {groups.map(group => {
        const pieces = views.get(group.key) ?? [];
        return (
          <li className="min-w-0" key={group.key}>
            <button type="button" onClick={() => open(group.key)}
              className="control-focus group flex size-full cursor-pointer flex-col overflow-hidden rounded-panel border border-border bg-surface-strong text-left hover:border-accent">
              <Cover group={group} pieces={pieces} />
              <span className="flex w-full flex-1 items-center justify-between gap-2 border-t border-border p-3 sm:px-4">
                <span className="min-w-0">
                  <span className="block leading-snug font-semibold wrap-anywhere group-hover:text-accent sm:text-lg">{group.title}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-muted">
                    {count(pieces)}
                    {!!group.groups.length && <span className="inline-flex items-center gap-1">
                      <Layers className="size-3.5" aria-hidden="true" />
                      {group.groups.length} {group.groups.length === 1 ? "group" : "groups"}
                    </span>}
                  </span>
                </span>
                <ChevronRight className="hidden size-5 shrink-0 text-muted group-hover:text-accent sm:block" aria-hidden="true" />
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

type Gallery = GroupCards & {
  items: LibraryItem[];
  onEdit: (item: LibraryItem) => void;
};

function search(items: LibraryItem[], query: string) {
  return matchingItems(items, { query, category: "", base: "" });
}

function namesInGroup(groups: LibraryGroup[], root: LibraryGroup) {
  const found = new Set([root.key]);
  for (const key of found) {
    const row = groups.find(g => g.key === key);
    row?.groups.forEach(child => found.add(child));
  }
  return groups.filter(g => found.has(g.key)).map(g => g.title.toLowerCase()).join(" ");
}

export function OutfitGrid({ groups, items, views, open, onEdit, query }: Gallery & {
  query: string;
}) {
  const keyword = query.trim().toLowerCase();
  const roots = groupRoots(groups).filter(group => !keyword
    || namesInGroup(groups, group).includes(keyword)
    || search(views.get(group.key) ?? [], keyword).length);
  const loose = keyword ? search(items, query) : items.filter(item => /^(dresses|sets|outfits?)$/i.test(item.entry.category));
  return (
    <div className="grid min-w-0 gap-5">
      {!!roots.length && <GroupGrid groups={roots} views={views} open={open} />}
      {!!loose.length && <section className="mt-2 grid min-w-0 gap-3">
        <h2 className="text-xl font-semibold">{keyword ? "Matching pieces" : "Standalone looks"}</h2>
        <PieceGrid items={loose} onEdit={onEdit} />
      </section>}
      {!roots.length && !loose.length && <p className="py-12 text-center text-muted">No matching outfits</p>}
    </div>
  );
}

export function InsideOutfit({ groups, items, views, open, onEdit, trail, back, create, edit, loading }: Gallery & {
  loading: boolean;
  trail: LibraryGroup[];
  back: (length: number) => void;
  create: () => void;
  edit: () => void;
}) {
  const [flat, setFlat] = useState(false);
  const current = trail[trail.length - 1];
  const children = current.groups.flatMap(key => groups.find(g => g.key === key) ?? []);
  const all = views.get(current.key) ?? [];
  const direct = current.items.flatMap(key => items.find(row => row.entry.key === key) ?? []);
  const pieces = flat ? all : direct;
  return (
    <section className="grid min-w-0 gap-5">
      <nav className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm" aria-label="Outfit path">
        <button type="button" className="control-focus cursor-pointer text-accent hover:underline" onClick={() => back(0)}>All outfits</button>
        {trail.slice(0, -1).map((g, index) => (
          <span key={g.key} className="inline-flex min-w-0 items-center gap-2">
            <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
            <button type="button" className="control-focus cursor-pointer text-accent wrap-anywhere hover:underline"
              onClick={() => back(index + 1)}>{g.title}</button>
          </span>
        ))}
      </nav>
      <div className={cn("grid min-w-0 items-start gap-4 sm:gap-5",
        current.cover && "grid-cols-[minmax(0,39%)_minmax(0,1fr)] sm:grid-cols-[9rem_minmax(0,1fr)] lg:grid-cols-[32%_minmax(0,1fr)] lg:grid-rows-[auto_1fr]")}>
        {current.cover && <OutfitPhoto group={current} />}
        <header className="flex min-w-0 flex-wrap items-center justify-between gap-2 lg:gap-3">
          <div className="min-w-0">
            <h2 className="text-2xl font-semibold wrap-anywhere">{current.title}</h2>
            <p className="mt-1 text-sm text-muted">{count(all)}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={edit} disabled={loading} type="button" aria-haspopup="dialog">
              <Pencil className="size-4" aria-hidden="true" /> {trail.length > 1 ? "Edit group" : "Edit outfit"}
            </Button>
            <Button onClick={create} disabled={loading} type="button" aria-haspopup="dialog">
              <Plus className="size-4" aria-hidden="true" /> New group
            </Button>
          </div>
        </header>
        <div className="col-span-full grid min-w-0 gap-4 lg:col-span-1">
          {!!children.length && (
            <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={flat} onChange={event => setFlat(event.target.checked)}
                className="size-4 accent-accent" /> Show all pieces together
            </label>
          )}
          {!!pieces.length && <PieceGrid items={pieces} onEdit={onEdit} compact={!!current.cover} />}
          {!flat && !!children.length && (
            <section className="grid min-w-0 gap-3">
              <h3 className="text-lg font-semibold">Groups</h3>
              <GroupGrid groups={children} views={views} open={open} compact={!!current.cover} />
            </section>
          )}
          {!loading && !all.length && !children.length && <p className="py-12 text-center text-muted">Use Edit to add pieces or groups.</p>}
        </div>
      </div>
    </section>
  );
}
