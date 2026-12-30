import { Check, Layers, Search } from "lucide-react";
import { useRef, useState } from "react";

import { Input } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { LibraryArtwork } from "./library-artwork";
import type { LibraryEntry, LibraryGroup, LibraryItem } from "./library-data";
import { groupAncestors, groupItemKeys } from "./library-groups";

type Kind = "items" | "groups";
type Choice = {
  kind: Kind;
  key: string;
  title: string;
  detail: string;
  search: string;
  covers: LibraryEntry[];
  cover?: string;
};
const views = { all: "All", items: "Pieces", groups: "Groups", selected: "Selected" };
type View = keyof typeof views;

const fold = (value: string) => value.trim().normalize("NFKC").toLowerCase();

export function groupPickerChoices(groups: LibraryGroup[], items: LibraryItem[], key: string, parent?: LibraryGroup) {
  const forbidden = new Set([key, ...groupAncestors(groups, key)]);
  // A new child has no incoming edges yet, including the edge we are about to create.
  if (parent) {
    forbidden.add(parent.key);
    for (const ancestor of groupAncestors(groups, parent.key)) forbidden.add(ancestor);
  }

  const pieces = new Map<string, Choice>();
  const outfits = new Map<string, Choice>();
  for (const { entry } of items) {
    const { title, creator, category, fits } = entry;
    pieces.set(entry.key, {
      key: entry.key, title, kind: "items", covers: [entry],
      detail: creator || category || fits[0]?.base || "",
      search: fold([title, creator, category, ...fits.map(fit => fit.base)].join(" ")),
    });
  }
  for (const group of groups) {
    if (forbidden.has(group.key)) continue;
    const keys = groupItemKeys(groups, group.key);
    outfits.set(group.key, {
      key: group.key, title: group.title, kind: "groups", search: fold(group.title),
      detail: keys.length + (keys.length === 1 ? " piece" : " pieces"),
      cover: group.cover,
      covers: group.cover ? [] : keys.slice(0, 4).flatMap(id => pieces.get(id)?.covers ?? []),
    });
  }

  function contents(group: LibraryGroup) {
    return [
      ...group.items.flatMap(id => pieces.get(id) ?? []),
      ...group.groups.flatMap(id => outfits.get(id) ?? []),
    ];
  }
  const all = [...pieces.values(), ...outfits.values()].sort((a, b) =>
    a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }));
  return { all, contents, forbidden };
}

function Cover({ choice, portrait }: { choice: Choice; portrait: boolean }) {
  const { key, title, covers, cover } = choice;
  if (cover) {
    return <LibraryArtwork entry={{ key, title, category: "Outfit", thumbnail: cover }} className="aspect-[4/5] w-full" />;
  }
  const aspect = portrait ? "aspect-[4/5]" : "aspect-[3/2]";
  if (!covers.length) {
    return (
      <span className={cn("grid place-items-center bg-surface-elevated text-muted", aspect)}>
        <Layers aria-hidden="true" className="size-8" />
      </span>
    );
  }
  return (
    <span className={cn("grid auto-rows-fr gap-px bg-border", aspect, covers.length > 1 && "grid-cols-2")}>
      {covers.map((entry, index) => (
        <LibraryArtwork key={entry.key} entry={entry}
          className={cn("min-h-0 min-w-0", covers.length === 3 && index === 0 && "row-span-2")} />
      ))}
    </span>
  );
}

type Selection = {
  group: LibraryGroup;
  toggle: (kind: Kind, key: string) => void;
};

function ChoiceGrid({ choices, heading, group, toggle }: Selection & { choices: Choice[]; heading?: string }) {
  if (!choices.length) return null;
  const portrait = choices.some(choice => choice.cover);
  // Keep selection controls clear of the full outfit in portrait cards.
  const checkPosition = portrait ? "bottom-2" : "top-2";
  return (
    <section className="grid min-w-0 gap-2">
      {heading && <h3 className="text-sm font-medium wrap-anywhere">{heading}</h3>}
      <ul className={cn("grid grid-cols-2 gap-3", portrait
        ? "min-[380px]:grid-cols-3 min-[500px]:grid-cols-4 sm:grid-cols-5"
        : "min-[480px]:grid-cols-3 sm:grid-cols-4")}>
        {choices.map((choice) => {
          const { kind, key, title, detail } = choice;
          return (
            <li key={kind + ":" + key} className="min-w-0">
              <label className="relative flex h-full min-w-0 cursor-pointer flex-col overflow-hidden rounded-control border border-border bg-surface-strong hover:border-accent has-checked:border-accent has-checked:bg-accent-muted has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent">
                <input type="checkbox" className={cn("peer absolute right-2 z-10 size-5 cursor-pointer opacity-0", checkPosition)} checked={group[kind].includes(key)}
                  onChange={() => toggle(kind, key)} />
                <Cover choice={choice} portrait={portrait} />
                <span aria-hidden="true" className={cn("pointer-events-none absolute right-2 grid size-5 place-items-center rounded-[4px] border border-muted bg-background text-transparent peer-checked:border-accent peer-checked:bg-accent peer-checked:text-inverse", checkPosition)}>
                  <Check className="size-3.5" strokeWidth={3} />
                </span>
                <span className="grid min-w-0 flex-1 content-between gap-1 p-2.5 text-sm">
                  <span className="line-clamp-2 font-medium wrap-anywhere">{title}</span>
                  {(detail || portrait) && (
                    <span className={cn("flex min-h-4 min-w-0 items-center gap-1 text-xs text-muted", portrait && "pr-6")}>
                      {kind === "groups" && <><Layers aria-hidden="true" className="size-3.5" /><span className="sr-only">Group</span></>}
                      <span className="truncate">{detail}</span>
                    </span>
                  )}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function LibraryGroupPicker({ catalog, parent, group, toggle }: Selection & {
  catalog: ReturnType<typeof groupPickerChoices>;
  parent?: LibraryGroup;
}) {
  const [view, setView] = useState<View>("all");
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const filters = useRef<HTMLDivElement>(null);
  const words = fold(query).split(/\s+/);
  const selected = view === "selected";
  const source = selected ? catalog.contents(group) : catalog.all;
  const matches = source.filter(choice =>
    (selected || view === "all" || view === choice.kind) && words.every(word => choice.search.includes(word)));
  const direct = parent && !selected ? catalog.contents(parent).filter(choice => matches.includes(choice)) : [];
  const remaining = matches.filter(choice => !direct.includes(choice));

  function changeView(next: View) {
    setView(next);
    if (next === "selected") setQuery("");
    list.current?.scrollTo(0, 0);
  }

  function choose(kind: Kind, key: string) {
    toggle(kind, key);
    if (!selected) return;
    const index = matches.findIndex(choice => choice.kind === kind && choice.key === key);
    requestAnimationFrame(() => {
      const rows = list.current?.querySelectorAll<HTMLInputElement>("input");
      const target = rows?.[index] ?? rows?.[index - 1] ?? filters.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
      target?.focus();
    });
  }

  return (
    <>
      <div className="grid gap-2 px-4 pb-3 sm:px-6 min-[560px]:grid-cols-[1fr_auto]">
        <div className="relative min-w-0">
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
          <Input type="search" aria-label="Search pieces and groups" placeholder="Search pieces and groups"
            className="pl-9 text-base sm:text-sm" value={query}
            onChange={event => { setQuery(event.currentTarget.value); list.current?.scrollTo(0, 0); }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                list.current?.querySelector("input")?.focus();
              }
            }} />
        </div>
        <div ref={filters} role="group" aria-label="Show" className="flex min-w-0 gap-1 rounded-control border border-border bg-canvas-muted p-1">
          {(Object.keys(views) as View[]).map(value => (
            <button key={value} type="button" aria-pressed={view === value} onClick={() => changeView(value)}
              className="control-focus min-h-9 min-w-0 flex-auto cursor-pointer rounded-control border border-transparent px-1 text-sm text-muted hover:text-foreground aria-pressed:border-accent aria-pressed:bg-accent-muted aria-pressed:text-accent sm:px-3">
              {views[value]}{value === "selected" && <span aria-live="polite"> {group.items.length + group.groups.length}</span>}
            </button>
          ))}
        </div>
      </div>
      <div ref={list} className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto overscroll-contain px-4 pt-1 pb-4 sm:px-6">
        {parent && <ChoiceGrid choices={direct} group={group} toggle={choose} heading={"Move from " + parent.title} />}
        <ChoiceGrid choices={remaining} group={group} toggle={choose} heading={direct.length ? "Library" : undefined} />
        {!matches.length && (
          <p className="py-8 text-center text-sm text-muted" role="status">
            {selected && !source.length ? "Nothing selected" : "No matches"}
          </p>
        )}
      </div>
    </>
  );
}
