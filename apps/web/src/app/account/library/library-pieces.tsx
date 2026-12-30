import { Box, Layers, Search, UserRound, X } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { categoryMatches, categoryOptions, sectionOf, sectionValue } from "./library-categories";
import { LibraryArtwork } from "./library-artwork";
import type { LibraryEntry, LibraryItem } from "./library-data";

type Filters = { query: string; category: string; base: string };
const initialFilters: Filters = { query: "", category: "", base: "" };

export function options(values: string[], selected = "") {
  // Keep the active filter visible even if the last matching item changes.
  return Array.from(new Set([...values, selected].filter(Boolean))).sort((a, b) => a.localeCompare(b));
}

export function matchingItems(items: LibraryItem[], { query, category, base }: Filters) {
  const words = query.trim().normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter(({ entry }) => {
    if (!categoryMatches(entry.category, category)) return false;
    if (base && !entry.fits.some(fit => fit.base === base)) return false;
    if (!words.length) return true;
    const fields = [
      entry.title, entry.creator, entry.category, sectionOf(entry.category), entry.stockVersion, entry.notes,
      ...entry.fits.flatMap(fit => [fit.base, fit.revision, fit.status, fit.notes]),
    ].join(" ").normalize("NFKC").toLowerCase();
    return words.every(word => fields.includes(word));
  });
}

function LibraryFilters({ categories, bases, filters, onChange }: {
  categories: string[];
  bases: string[];
  filters: Filters;
  onChange: (filters: Filters) => void;
}) {

  return (
    <div className="grid min-w-0 grid-cols-2 gap-2 text-sm sm:grid-cols-[2fr_1fr_1fr] sm:gap-3">
      <div className="relative col-span-2 min-w-0 sm:col-span-1">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
        <Input aria-label="Search items" autoComplete="off" className="pl-10" type="search"
          onChange={event => onChange({ ...filters, query: event.target.value })}
          placeholder="Search items, creators or bases" value={filters.query} />
      </div>
      <Select aria-label="Category" value={filters.category}
        onChange={event => onChange({ ...filters, category: event.target.value })}>
        <option value="">All categories</option>
        {categoryOptions(categories).map(({ section, names }) => (
          <optgroup label={section} key={section}>
            <option value={sectionValue(section)}>All {section.toLowerCase()}</option>
            {names.map(category => <option key={category}>{category}</option>)}
          </optgroup>
        ))}
      </Select>
      <Select aria-label="Avatar base" value={filters.base}
        onChange={event => onChange({ ...filters, base: event.target.value })}>
        <option value="">All bases</option>
        {bases.map(base => <option key={base}>{base}</option>)}
      </Select>
    </div>
  );
}

function PieceType({ entry }: { entry: LibraryEntry }) {
  const section = sectionOf(entry.category);
  const Icon = section === "Worlds" ? Box : Layers;
  return <><Icon aria-hidden="true" className="size-3.5 shrink-0" />
    <span className="truncate">{entry.creator ? entry.category : section}</span></>;
}

export function LibraryCard({ entry, base, onEdit }: {
  entry: LibraryEntry;
  base: string;
  onEdit: () => void;
}) {
  const bases = [...new Set(entry.fits.map(fit => fit.base))];
  const fits = base ? entry.fits.filter(fit => fit.base === base) : entry.fits;
  const status = fits.length === 1 ? fits[0].status : undefined;
  const asset = !bases.length && ["Worlds", "Resources"].includes(sectionOf(entry.category));
  return (
    <li className="min-w-0">
      <button aria-haspopup="dialog" type="button" onClick={onEdit}
        className="control-focus group flex h-full w-full min-w-0 cursor-pointer flex-col overflow-hidden rounded-panel border border-border bg-surface-strong text-left transition-colors hover:border-accent motion-reduce:transition-none">
        <LibraryArtwork entry={entry} className="aspect-square w-full border-b border-border" />
        <span className="flex w-full flex-1 flex-col gap-0.5 p-3">
          <span className="line-clamp-2 text-base leading-snug font-semibold wrap-anywhere group-hover:text-accent">
            {entry.title}
          </span>
          <span className="truncate text-sm text-muted">{entry.creator || entry.category}</span>
          <span className="mt-auto flex min-w-0 items-center gap-1.5 pt-3 text-xs text-muted">
            {asset ? <PieceType entry={entry} /> : <>
              <UserRound aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="truncate">{base || bases[0] || "No fits"}</span>
            </>}
            {bases.length > 1 && <span className="shrink-0 text-accent">+{bases.length - 1}</span>}
            {status && <span className="ml-auto shrink-0 capitalize">{status}</span>}
          </span>
        </span>
      </button>
    </li>
  );
}

export function PieceGrid({ items, onEdit, base = "", compact }: {
  compact?: boolean;
  items: LibraryItem[];
  onEdit: (item: LibraryItem) => void;
  base?: string;
}) {
  return (
    <ul className={compact
      ? "grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-3 xl:grid-cols-4"
      : "grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"}>
      {items.map(item => (
        <LibraryCard key={item.entry.key} entry={item.entry} base={base} onEdit={() => onEdit(item)} />
      ))}
    </ul>
  );
}

function PagedPieces({ items, base, onEdit }: {
  items: LibraryItem[];
  base: string;
  onEdit: (item: LibraryItem) => void;
}) {
  const [count, show] = useState(72);
  return <>
    <PieceGrid items={items.slice(0, count)} onEdit={onEdit} base={base} />
    {items.length > count && (
      <Button type="button" variant="ghost" onClick={() => show(count + 72)}>Show more</Button>
    )}
  </>;
}

export function LibraryPieces({ items, ungrouped, onEdit }: {
  items: LibraryItem[];
  ungrouped: Set<string> | null;
  onEdit: (item: LibraryItem) => void;
}) {
  const [filters, setFilters] = useState(initialFilters);
  const [sort, setSort] = useState("title");
  const [loose, setLoose] = useState(false);
  const onlyLoose = !!ungrouped && loose;
  const filtered = Boolean(filters.query || filters.base || filters.category || onlyLoose);
  const categories = options(items.map(({ entry }) => entry.category), filters.category.length <= 60 ? filters.category : "");
  const bases = options(items.flatMap(({ entry }) => entry.fits.map(fit => fit.base)), filters.base);
  const selected = onlyLoose ? items.filter(item => ungrouped.has(item.entry.key)) : items;
  const results = matchingItems(selected, filters).sort((a, b) => {
    if (sort === "recent" && a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
    return a.entry.title.localeCompare(b.entry.title, undefined, { numeric: true, sensitivity: "base" });
  });
  return (
    <div className="grid min-w-0 gap-3">
      <LibraryFilters categories={categories} bases={bases} filters={filters} onChange={setFilters} />
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
        <p className="mr-auto text-sm text-muted" role="status">
          {filtered ? results.length + " of " : ""}{items.length} {items.length === 1 ? "item" : "items"}
        </p>
        {ungrouped && (
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" checked={loose} onChange={event => setLoose(event.target.checked)}
              className="size-4 accent-accent" />
            Ungrouped ({ungrouped.size})
          </label>
        )}
        {filtered && (
          <Button variant="ghost" size="sm" type="button"
            onClick={() => { setFilters(initialFilters); setLoose(false); }}>
            <X aria-hidden="true" className="size-4" /> Clear filters
          </Button>
        )}
        <select aria-label="Sort items" value={sort} onChange={event => setSort(event.target.value)}
          className="control-focus cursor-pointer rounded-control bg-transparent text-sm text-muted">
          <option className="bg-surface" value="title">Name (A to Z)</option>
          <option className="bg-surface" value="recent">Recently edited</option>
        </select>
      </div>
      {results.length
        ? <PagedPieces key={JSON.stringify([filters, sort, onlyLoose])} items={results} onEdit={onEdit} base={filters.base} />
        : <p className="py-16 text-center text-muted">No matching items</p>}
    </div>
  );
}
