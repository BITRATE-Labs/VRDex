import { Check, ChevronDown, PersonStanding, Plus, Search, Shirt, UserRound, X } from "lucide-react";
import { useCallback, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { Input } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { categories } from "./library-categories";

type ChoiceProps = {
  label: string;
  kind: "creator" | "category" | "base";
  value: string;
  options: string[];
  onChange: (next: string) => void;
  maxLength: number;
  required?: boolean;
};

const icons = { creator: UserRound, category: Shirt, base: PersonStanding };
const fold = (name: string) => name.trim().normalize("NFKC").toLowerCase();

function matchesFor(kind: ChoiceProps["kind"], options: string[], original: string, query: string) {
  const names = new Set(original && !options.includes(original) ? [original, ...options] : options);
  if (kind === "category") {
    const existing = new Set(options.map(fold));
    categories.forEach(name => { if (!existing.has(fold(name))) names.add(name); });
  }
  const needle = fold(query);
  const matches = [...names].filter(name => fold(name).includes(needle));
  const exact = matches.find(name => fold(name) === needle);
  const custom = exact ? "" : query.trim();
  return { names: custom ? [...matches, custom] : matches, exact, custom };
}

// The editor scrolls inside a modal. Keep the menu inside the dialog's focus
// scope, but anchor it to the visible viewport so neither edge clips the list.
function scrollParent(field: HTMLElement) {
  for (let parent = field.parentElement; parent; parent = parent.parentElement) {
    if (["auto", "scroll"].includes(getComputedStyle(parent).overflowY)) return parent;
  }
}

function placeMenu(field: HTMLElement, list: HTMLElement, parent?: HTMLElement) {
  const rect = field.getBoundingClientRect();
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0;
  const bottom = top + (viewport?.height ?? window.innerHeight);
  const bounds = parent?.getBoundingClientRect();
  const start = Math.max(top, bounds?.top ?? top) + 8;
  const end = Math.min(bottom, bounds?.bottom ?? bottom) - 8;
  const spaceBelow = end - rect.bottom - 4;
  const spaceAbove = rect.top - start - 4;
  const above = spaceBelow < 216 && spaceAbove > spaceBelow;
  const width = Math.min(Math.max(208, rect.width), window.innerWidth - 16);
  list.style.width = width + "px";
  list.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + "px";
  list.style.maxHeight = Math.max(0, Math.min(248, above ? spaceAbove : spaceBelow)) + "px";
  // A custom name can wrap while the number of matching choices stays the same.
  list.style.top = (above ? rect.top - 4 : rect.bottom + 4) + "px";
  list.style.transform = above ? "translateY(-100%)" : "";
}

function useMenu(open: boolean, count: number, active: number, close: () => void) {
  const field = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const input = field.current;
    const popup = list.current;
    if (!open || !input || !popup) return;
    const parent = scrollParent(input);
    const update = (event?: Event) => {
      if (event?.target !== popup) placeMenu(input, popup, parent);
    };
    update();
    const controller = new AbortController();
    const signal = controller.signal;
    window.addEventListener("resize", update, { signal });
    window.addEventListener("scroll", update, { signal, capture: true });
    window.visualViewport?.addEventListener("resize", update, { signal });
    window.visualViewport?.addEventListener("scroll", update, { signal });
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) close();
    });
    observer.observe(input.querySelector("input") ?? input);
    return () => {
      controller.abort();
      observer.disconnect();
    };
  }, [open, count, close]);

  useLayoutEffect(() => {
    const popup = list.current;
    if (!popup) return;
    if (active < 0) popup.scrollTop = 0;
    else popup.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, count]);
  return { field, list };
}

type Edit = { original: string; filtering: boolean; active: number };

function moveIndex(active: number, count: number, key: string) {
  if (key === "ArrowDown") return (active + 1) % count;
  return active <= 0 ? count - 1 : active - 1;
}

function useChoice({ kind, value, options, onChange }: ChoiceProps) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const close = useCallback(() => setEdit(null), []);
  const { names, exact, custom } = matchesFor(kind, options, edit?.original ?? value, edit?.filtering ? value : "");
  const active = edit?.active ?? -1;
  const { field, list } = useMenu(!!edit, names.length, active, close);

  function start() {
    return { original: value, filtering: false, active: -1 };
  }

  function change(next: string) {
    setEdit({ original: edit?.original ?? value, filtering: true, active: -1 });
    onChange(next);
  }

  function select(next: string) {
    if (next !== value) onChange(next);
    close();
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && edit) {
      event.preventDefault();
      event.stopPropagation();
      select(edit.original);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (edit) select(names[active] ?? exact ?? value.trim());
      else setEdit(start());
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!names.length) return;
      setEdit({ ...(edit ?? start()), active: moveIndex(active, names.length, event.key) });
    }
  }

  function open() {
    if (!edit) setEdit(start());
  }

  return { field, list, expanded: !!edit, active, names, custom, open, close, keyDown, change, select };
}

export function LibraryChoice(props: ChoiceProps) {
  const id = useId();
  const { label, kind, value, maxLength, required } = props;
  const { field, list, expanded, active, names, custom, open, close, keyDown, change, select } = useChoice(props);
  const Icon = expanded ? Search : icons[kind];

  return (
    <div ref={field} className="grid min-w-0 self-start gap-(--bl-control-gap) text-sm font-medium">
      <label htmlFor={id}>{label}</label>
      <div className="relative min-w-0">
        <Icon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
        <Input id={id} data-fit-base={kind === "base" || undefined}
          className={cn("truncate pr-9 pl-9", expanded && value && "pr-16")}
          role="combobox" aria-autocomplete="list" aria-expanded={expanded}
          aria-controls={expanded ? id + "-list" : undefined}
          aria-activedescendant={active < 0 ? undefined : id + "-" + active}
          value={value} required={required} pattern={required ? ".*\\S.*" : undefined}
          maxLength={maxLength} autoComplete="off" placeholder="Pick or type"
          onFocus={event => { event.currentTarget.select(); open(); }} onClick={open}
          onBlur={close} onChange={event => change(event.currentTarget.value)} onKeyDown={keyDown} />
        <div className="absolute inset-y-0 right-0 flex items-center" onMouseDown={event => event.preventDefault()}>
          {expanded && value && (
            <button type="button" tabIndex={-1} aria-label={"Clear " + label}
              className="grid size-8 cursor-pointer place-items-center rounded-control text-muted hover:text-foreground"
              onClick={() => change("")}>
              <X className="size-4" aria-hidden="true" />
            </button>
          )}
          <button type="button" tabIndex={-1} aria-label={(expanded ? "Hide " : "Show ") + label + " choices"}
            className="grid size-9 cursor-pointer place-items-center rounded-control text-muted hover:text-foreground"
            onClick={() => {
              field.current?.querySelector("input")?.focus();
              if (expanded) close();
              else open();
            }}>
            <ChevronDown className={cn("size-4", expanded && "rotate-180")} aria-hidden="true" />
          </button>
        </div>
        {expanded && (
          <ul ref={list} id={id + "-list"} role="listbox" aria-label={label}
            className="fixed z-50 overflow-y-auto overscroll-contain rounded-control border border-border-strong bg-surface-elevated p-1 shadow-panel"
            onMouseDown={event => event.preventDefault()}>
            {names.map((name, index) => {
              const isNew = name === custom;
              const Mark = isNew ? Plus : icons[kind];
              return (
                <li key={name} id={id + "-" + index} role="option" aria-selected={!isNew && name === value}
                  onClick={() => select(name)}
                  className={cn("flex min-h-10 cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 font-normal hover:bg-accent-muted",
                    active === index && "bg-accent-muted text-accent-strong")}>
                  <Mark className="size-4 shrink-0 text-muted" aria-hidden="true" />
                  <span className="min-w-0 flex-1 wrap-anywhere">{isNew ? "Use “" + name + "”" : name}</span>
                  {!isNew && name === value && <Check className="size-4 shrink-0 text-accent" aria-hidden="true" />}
                </li>
              );
            })}
            {!names.length && <li role="option" aria-selected={false} aria-disabled="true" className="px-2 py-2 text-muted">Type a name</li>}
          </ul>
        )}
      </div>
    </div>
  );
}
