import { Grid2X2, Layers, LockKeyhole, Plus, Search } from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import type { LibraryGroup, LibraryItem, LibraryLayout } from "./library-data";
import { LibraryEditor, type LibraryActions } from "./library-editor";
import { LibraryGroupEditor } from "./library-group-editor";
import { groupRoots, groupViews, saveGroup, ungroup } from "./library-groups";
import { InsideOutfit, OutfitGrid } from "./library-lookbook";
import { LibraryPieces, options } from "./library-pieces";

type Workspace = LibraryActions & {
  loading?: boolean;
  items: LibraryItem[];
  layout: LibraryLayout;
  tools: ReactNode;
  onLayout: (next: LibraryLayout) => Promise<void>;
};

type Builder = {
  draft: LibraryGroup;
  existing: boolean;
  parent?: LibraryGroup;
  layout: LibraryLayout;
};

function SectionButtons({ outfits, items, showPieces, switchTo }: {
  outfits: number; items: number; showPieces: boolean; switchTo: (pieces: boolean) => void;
}) {
  return (
    <div className="inline-flex w-fit max-w-full flex-wrap gap-1 rounded-panel border border-border bg-surface p-1">
      {[
        { label: "Outfits", count: outfits, icon: Layers, pieces: false },
        { label: "All pieces", count: items, icon: Grid2X2, pieces: true },
      ].map(({ label, count, icon: Icon, pieces }) => (
        <button key={label} type="button" onClick={() => switchTo(pieces)} aria-pressed={showPieces === pieces}
          className={cn("control-focus inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-control px-3 text-sm font-medium",
            showPieces === pieces ? "bg-accent-muted text-accent" : "text-muted hover:text-foreground")}>
          <Icon className="hidden size-4 sm:block" aria-hidden="true" />
          {label} <span className="tabular-nums">{count}</span>
        </button>
      ))}
    </div>
  );
}

function getTrail(groups: LibraryGroup[], path: string[]) {
  const trail: LibraryGroup[] = [];
  for (const key of path) {
    const next = groups.find(group => group.key === key);
    if (!next || (trail.length && !trail[trail.length - 1].groups.includes(key))) break;
    trail.push(next);
  }
  return trail;
}

function useOutfitPath(groups: LibraryGroup[], onNavigate: () => void) {
  const [path, setPath] = useState<string[]>([]);
  const [pieces, setPieces] = useState(false);
  const trail = getTrail(groups, path);
  function navigate(keys: string[]) {
    setPath(keys);
    setPieces(false);
    requestAnimationFrame(onNavigate);
  }
  function switchTo(showPieces: boolean) {
    setPath([]);
    setPieces(showPieces);
  }
  return {
    trail, navigate, switchTo, showPieces: !groups.length || pieces,
    active: trail[trail.length - 1] as LibraryGroup | undefined,
    keys: trail.map(group => group.key),
  };
}

function useGroupBuilder(layout: LibraryLayout, onLayout: Workspace["onLayout"], path: ReturnType<typeof useOutfitPath>) {
  const [builder, setBuilder] = useState<Builder | null>(null);
  function create(parent?: LibraryGroup) {
    const draft = { key: crypto.randomUUID(), title: "", items: [], groups: [] };
    setBuilder({ draft, parent, existing: false, layout });
  }
  function edit() {
    if (!path.active) return;
    setBuilder({ draft: path.active, parent: path.trail.at(-2), existing: true, layout });
  }
  async function save(group: LibraryGroup) {
    if (!builder) return;
    const { revision, groups } = builder.layout;
    await onLayout({ revision, groups: saveGroup(groups, group, builder.parent?.key) });
    if (!builder.existing) path.navigate(builder.parent ? [...path.keys, group.key] : [group.key]);
  }
  async function dissolve() {
    if (!builder) return;
    const { revision, groups } = builder.layout;
    await onLayout({ revision, groups: ungroup(groups, builder.draft.key) });
    path.navigate(path.keys.slice(0, -1));
  }
  return { builder, create, edit, save, dissolve, close: () => setBuilder(null) };
}

type ShelfProps = {
  loading: boolean;
  groups: LibraryGroup[];
  path: ReturnType<typeof useOutfitPath>;
  items: LibraryItem[];
  onEdit: (item: LibraryItem) => void;
  create: (parent?: LibraryGroup) => void;
  edit: () => void;
};

function WardrobeShelf({ groups, items, path, onEdit, create, edit, loading }: ShelfProps) {
  const [query, setQuery] = useState("");
  const views = useMemo(() => groupViews(groups, items), [groups, items]);
  const assigned = new Set(groups.flatMap(group => group.items));
  const loose = items.filter(item => !assigned.has(item.entry.key));
  const open = (key: string) => path.navigate([...path.keys, key]);

  if (path.showPieces && !items.length) {
    return (
      <div className="grid justify-items-center gap-3 rounded-panel border border-dashed border-border-strong py-20">
        <Layers aria-hidden="true" className="size-10 text-muted" strokeWidth={1.4} />
        <p className="text-lg font-medium">No items yet</p>
      </div>
    );
  }
  const gallery = { groups, items, views, open, onEdit };
  const overview = !path.showPieces && !path.active;
  return (
    <>
      {!!groups.length && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SectionButtons outfits={groupRoots(groups).length} items={items.length}
            showPieces={path.showPieces} switchTo={path.switchTo} />
          {overview && (
            <div className="relative min-w-[min(100%,18rem)] flex-1 sm:max-w-sm">
              <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
              <Input type="search" className="pl-10" aria-label="Search outfits" placeholder="Search outfits, pieces or creators"
                value={query} onChange={event => setQuery(event.target.value)} />
            </div>
          )}
        </div>
      )}
      {path.showPieces && (
        <LibraryPieces items={items} onEdit={onEdit}
          ungrouped={groups.length ? new Set(loose.map(row => row.entry.key)) : null} />
      )}
      {overview && <OutfitGrid {...gallery} items={query.trim() ? items : loose} query={query} />}
      {!path.showPieces && path.active && (
        <InsideOutfit key={path.active.key} {...gallery}
          trail={path.trail} back={n => path.navigate(path.keys.slice(0, n))}
          loading={loading} create={() => create(path.active)} edit={edit} />
      )}
    </>
  );
}

export function LibraryWorkspace({ items, layout, onLayout, onSave, onRemove, tools, loading = false }: Workspace) {
  const [editing, setEditing] = useState<{ item: LibraryItem | null; layout: LibraryLayout } | null>(null);
  const { groups } = layout;
  const start = useRef<HTMLDivElement>(null);
  const path = useOutfitPath(groups, () => {
    const shelf = start.current;
    if (!shelf) return;
    shelf.focus({ preventScroll: true });
    // A long list can extend above and below the viewport. Keep the breadcrumb
    // and the top of the new outfit clear of the fixed navigation in that case.
    if (shelf.getBoundingClientRect().top < 80) shelf.scrollIntoView({ block: "start" });
  });
  const { builder, create, edit, save, dissolve, close } = useGroupBuilder(layout, onLayout, path);
  const onEdit = (item: LibraryItem | null) => setEditing({ item, layout });
  const heading = useRef<HTMLHeadingElement>(null);
  const primary = path.showPieces || !!path.active;

  function closeEditor() {
    setEditing(null);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) heading.current?.focus();
    });
  }

  return (
    <div className="grid min-w-0 gap-3 sm:gap-5">
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold tracking-tight sm:text-4xl">
            Wardrobe
          </h1>
          <span className="inline-flex items-center gap-1.5 text-sm text-muted">
            <LockKeyhole aria-hidden="true" className="size-3.5" /> Private
          </span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1 sm:gap-2">
          {tools}
          <Button type="button" aria-label="Add item" title="Add item" className="px-3 sm:px-4" variant={primary ? "primary" : "secondary"} aria-haspopup="dialog" onClick={() => onEdit(null)}>
            <Plus aria-hidden="true" className="size-4" /> <span className={primary ? "" : "hidden sm:inline"}>Add item</span>
          </Button>
          {!path.active && items.length > 0 && (
            <Button type="button" disabled={loading} className="px-3 sm:px-4" variant={primary ? "secondary" : "primary"} aria-haspopup="dialog" onClick={() => create()}>
              <Layers aria-hidden="true" className="size-4" /> New outfit
            </Button>
          )}
        </div>
      </header>
      <div ref={start} tabIndex={-1} className="grid min-w-0 scroll-mt-24 gap-3 outline-none sm:gap-5">
        <WardrobeShelf loading={loading} groups={groups} items={items} path={path} onEdit={onEdit} create={create} edit={edit} />
      </div>
      {editing && (
        <LibraryEditor item={editing.item} layout={editing.layout} initialGroup={path.active?.key}
          categories={options(items.map(row => row.entry.category))}
          bases={options(items.flatMap(row => row.entry.fits.map(fit => fit.base)))}
          creators={options(items.map(row => row.entry.creator))}
          onClose={closeEditor} onSave={onSave} onRemove={onRemove} />
      )}
      {builder && (
        <LibraryGroupEditor draft={builder.draft} parent={builder.parent} items={items} groups={builder.layout.groups}
          onClose={close} onSave={save} onUngroup={builder.existing ? dissolve : undefined} />
      )}
    </div>
  );
}
