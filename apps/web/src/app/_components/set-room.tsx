"use client";

import { useAction, useMutation, useQueries } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { ExternalLink, Headphones, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { api } from "@convex-generated-api";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import type { RoomStatus } from "@/lib/server/selecta-rooms";
import { useCurrentTimestamp } from "./event-watch-surface";
import styles from "./event-public-page.module.css";

type Lineup = FunctionReturnType<typeof api.eventSetRooms.forLineup>;
type Listings = RoomStatus[];
type Choices = FunctionReturnType<typeof api.eventSetRooms.choices>;
type Credit = FunctionArgs<typeof api.eventSetRooms.choices>;
export type RoomProps = {
  eventId: Credit["eventId"];
  row: NonNullable<Lineup>["rows"][number];
  listing?: Listings[number];
};

async function readListings(slug: string): Promise<{ rooms: Listings; retryAt: number }> {
  const response = await fetch(`/api/event-live/${encodeURIComponent(slug)}/selecta`, {
    cache: "no-store", signal: AbortSignal.timeout(5_000),
  });
  if (response.status === 429) {
    const seconds = Number(response.headers.get("Retry-After")) || 10;
    return { rooms: [], retryAt: Date.now() + Math.min(60, Math.max(10, seconds)) * 1_000 };
  }
  const rooms = response.ok ? await response.json() : [];
  return { rooms: Array.isArray(rooms) ? rooms : [], retryAt: 0 };
}

function useListings(slug: string | undefined, refs: string) {
  const scope = useMemo(() => ({ slug, refs }), [slug, refs]);
  const [snapshot, setSnapshot] = useState<{ scope: typeof scope; items: Listings }>();
  useEffect(() => {
    if (!scope.slug || !scope.refs) return;
    let sequence = 0, blockedUntil = 0;
    let refresh: number, expiry: number;
    function clear() {
      sequence++;
      clearTimeout(refresh);
      clearTimeout(expiry);
      setSnapshot(undefined);
    }
    async function poll() {
      if (!scope.slug || document.hidden || !navigator.onLine) return;
      if (blockedUntil > Date.now()) {
        refresh = window.setTimeout(poll, blockedUntil - Date.now());
        return;
      }
      const request = ++sequence;
      const deadline = Date.now() + 15_000;
      const { rooms, retryAt } = await readListings(scope.slug).catch(() => ({ rooms: [], retryAt: 0 }));
      if (request !== sequence) return;
      blockedUntil = retryAt;
      clearTimeout(expiry);
      const now = Date.now();
      const items = rooms.filter(room => Math.min(room.expiresAt, deadline) > now);
      setSnapshot({ scope, items });
      if (items.length) {
        const end = Math.min(deadline, ...items.map(r => r.expiresAt));
        expiry = window.setTimeout(() => setSnapshot(undefined), end - now);
      }
      refresh = window.setTimeout(poll, Math.max(10_000, blockedUntil - now));
    }
    function resume() {
      clear();
      void poll();
    }
    void poll();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("offline", clear);
    window.addEventListener("online", resume);
    return () => {
      sequence++;
      clearTimeout(refresh);
      clearTimeout(expiry);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("offline", clear);
      window.removeEventListener("online", resume);
    };
  }, [scope]);
  return snapshot?.scope === scope ? snapshot.items : [];
}

function useRoomLineup(eventId: string, slug?: string) {
  const queries = useMemo((): Parameters<typeof useQueries>[0] => slug
    ? { rooms: { query: api.eventSetRooms.forLineup, args: { slug } } } : {}, [slug]);
  const { rooms } = useQueries(queries) as { rooms?: Lineup | Error };
  return rooms && !(rooms instanceof Error) && rooms.eventId === eventId ? rooms : null;
}

export function useSetRooms(eventId: string, slug?: string) {
  const lineup = useRoomLineup(eventId, slug);
  const now = useCurrentTimestamp(lineup ? [lineup.endAt, ...lineup.rows.flatMap(row => [row.startAt, row.endAt])] : []);
  const current = lineup?.rows.filter(row => row.ref && now !== null && row.startAt <= now && now < row.endAt);
  const refs = current?.map(row => [row.ref, row.startAt, row.endAt].join(":")).join(",") ?? "";
  const live = useListings(slug, refs);
  const bySet = new Map<string, RoomProps>();
  if (!lineup || now === null || now >= lineup.endAt) return bySet;
  for (const row of lineup.rows) {
    if (now >= row.endAt && !row.removalRef) continue;
    const listing = live.find(item => item.ref === row.ref && item.setId === row.setId);
    bySet.set(row.setId, { eventId: lineup.eventId, row, listing });
  }
  return bySet;
}

function LinkRoom({ credit, label }: { credit: Credit; label: string }) {
  const load = useAction(api.eventSetRooms.choices);
  const attach = useAction(api.eventSetRooms.attach);
  const [choices, setChoices] = useState<Choices>();
  const [code, setCode] = useState("");
  const [state, setState] = useState<"loading" | "saving" | "failed">();
  const listId = useId();
  const triggerId = useId();
  const match = choices?.find(room => room.code === code.trim().toUpperCase());
  const busy = state === "loading" || state === "saving";
  async function open() {
    setState("loading");
    const result = await load(credit).catch(() => null);
    if (!result?.some(room => room.id === match?.id)) setCode("");
    setChoices(result ?? []);
    setState(result ? undefined : "failed");
  }
  if (!choices) return (
    <Button type="button" id={triggerId} size="sm" className="min-h-11 max-w-full gap-2" disabled={busy}
      aria-label={"Link Selecta room for " + label} onClick={open}>
      <Plus className="size-4 shrink-0" aria-hidden="true" /><span className="truncate">{busy ? "Loading" : "Link Selecta"} · {label}</span>
    </Button>
  );
  return (
    <form className="grid min-w-0 basis-full gap-2" onSubmit={async event => {
      event.preventDefault();
      if (!match || busy) return;
      setState("saving");
      try {
        await attach({ ...credit, code: match.code, expectedId: match.id });
        setChoices(undefined);
      } catch {
        setState("failed");
      }
    }}>
      {choices.length ? (
        <Field>Public room · {label}
          <Input autoFocus autoComplete="off" spellCheck={false} list={listId} value={code} disabled={busy}
            placeholder="ABC123" onChange={event => {
              const value = event.target.value.trim();
              setCode(/^[a-f0-9]{0,6}$/i.test(value) ? value : "");
            }} />
          <datalist id={listId}>
            {choices.map(room => <option key={room.id} value={room.code}>{roomLabel(room)}</option>)}
          </datalist>
        </Field>
      ) : state ? null : <span role="status">No public rooms</span>}
      {match ? <span>{roomLabel(match)}</span> : null}
      {state === "failed" ? <span role="alert">Room unavailable</span> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={!match || busy}>Link room</Button>
        <Button type="button" size="sm" disabled={busy} onClick={open}>Refresh</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => {
          setChoices(undefined);
          setCode("");
          requestAnimationFrame(() => document.getElementById(triggerId)?.focus());
        }}>Cancel</Button>
      </div>
    </form>
  );
}

function roomLabel(room: Choices[number]) {
  return room.dj ? room.name + " · " + room.dj : room.name;
}

function RemoveRoom({ attachment }: { attachment: Listings[number]["ref"] }) {
  const remove = useMutation(api.eventSetRooms.remove);
  const [state, setState] = useState<"removing" | "failed">();
  return (
    <Button type="button" size="sm" variant="dangerGhost" className="min-h-11 gap-2" disabled={state === "removing"}
      aria-label="Remove Selecta room" onClick={async event => {
        const parent = event.currentTarget.closest<HTMLElement>("[data-lineup-row]");
        setState("removing");
        try {
          await remove({ ref: attachment });
          parent?.focus({ preventScroll: true });
        } catch {
          setState("failed");
        }
      }}>
      <Trash2 className="size-4 shrink-0" aria-hidden="true" />{state === "failed" ? "Retry" : "Remove room"}
    </Button>
  );
}

export function SetRoom({ eventId, row, listing }: RoomProps) {
  if (!listing && !row.removalRef && !row.editors.length) return null;
  return (
    <div className={`${styles.recordings} ph-no-capture flex flex-wrap items-center gap-2 pb-3 text-sm [overflow-wrap:anywhere]`}>
      {listing ? (
        <a href="https://selecta.basicbit.net/" rel="noopener noreferrer" target="_blank"
          className="inline-flex min-h-11 min-w-0 max-w-full items-center gap-2 font-semibold text-accent-strong hover:underline focus-visible:outline-accent">
          <Headphones className="size-4 shrink-0" aria-hidden="true" />
          <span>Listen in Selecta <span className="block text-xs font-normal text-muted">{listing.listeners} listening in this room</span></span>
          <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
        </a>
      ) : null}
      {row.removalRef ? <RemoveRoom attachment={row.removalRef} /> : null}
      {row.editors.map(({ artistId, label }) => (
        <LinkRoom key={artistId + ":" + row.expectedSlotUpdatedAt} label={label}
          credit={{ artistId, setId: row.setId, eventId, expectedSlotUpdatedAt: row.expectedSlotUpdatedAt! }} />
      ))}
    </div>
  );
}
