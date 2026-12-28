"use client";

import Image from "next/image";
import { useState } from "react";
import { ArrowLeftRight, Check, ExternalLink, ImageOff, MonitorPlay, Plus, Star } from "lucide-react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "@convex-generated-api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CheckboxField } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { cn } from "@/lib/cn";
import { PosterPicker, type Asset, type Channel, type EventChoice } from "./world-display-picker";

type Save = (
  input: FunctionArgs<typeof api.worldDisplays.save>,
) => Promise<FunctionReturnType<typeof api.worldDisplays.save>>;
type Draft = Pick<Channel, "version" | "lineups" | "shareOnPages"> & {
  pagesPrints: Channel["prints"] | null;
  changes: Map<number, Channel["prints"][number]>;
};
type Props = { onSave: Save; sampleEvents?: EventChoice[] };
const label = (i: number) => (i === 0 ? "Featured poster" : "Print " + i);

// Facing each wall, left to right. The numbers are the original receiver
// positions, independent of the order in which we show them in the editor.
const orbit = [
  { wall: "Front wall", positions: [2, 0], span: "@[34rem]:col-span-3", columns: "grid-cols-[1fr_1.4fr]" },
  { wall: "Right wall", positions: [3, 6, 12], span: "@[34rem]:col-span-5", columns: "grid-cols-3" },
  {
    wall: "Back wall",
    positions: [1, 10, 5, 8, 4, 7],
    span: "@[34rem]:col-span-6",
    columns: "grid-cols-3 @[34rem]:grid-cols-6",
  },
  { wall: "Left wall", positions: [9, 11], span: "@[34rem]:col-span-2", columns: "grid-cols-2" },
];
const generic = [
  { wall: "Featured poster", positions: [0], span: "@[34rem]:col-span-2", columns: "grid-cols-1" },
  {
    wall: "Gallery",
    positions: Array.from({ length: 12 }, (_, i) => i + 1),
    span: "@[34rem]:col-span-6",
    columns: "grid-cols-3 @[34rem]:grid-cols-6",
  },
];

function channelPosters(channel: Channel, draft: Draft | null, pending: Asset[]) {
  // Keep the last approved set through temporary gaps in the draft. Rechecking
  // Posters approves only the images visible at that point.
  const pagesPrints = draft ? draft.pagesPrints : channel.sharePostersOnPages ? channel.prints : null;
  const assets = [...channel.assets, ...pending.filter((p) => !channel.assets.some((a) => a.id === p.id))];
  // Untouched positions follow the live source, including a withdrawal or
  // restoration during an edit. An explicit clear is different from no edit.
  const changes = draft?.changes ?? new Map<number, Channel["prints"][number]>();
  const positions = channel.prints.map((id, i) => (changes.has(i) ? changes.get(i)! : id));
  const assetAt = (i: number) => assets.find((a) => a.id === positions[i]);
  const unavailableAt = (i: number) =>
    (!changes.has(i) && channel.unavailable?.includes(i)) || (Boolean(positions[i]) && !assetAt(i));
  const visiblePrints = positions.map((id, i) => (assetAt(i) ? id : null));
  const count = visiblePrints.filter(Boolean).length;
  const sharePostersOnPages =
    pagesPrints !== null && count > 0 && visiblePrints.every((id) => !id || pagesPrints.includes(id));
  return {
    pagesPrints,
    assets,
    changes,
    positions,
    assetAt,
    unavailableAt,
    visiblePrints,
    count,
    sharePostersOnPages,
  };
}

function useChannelEditor(channel: Channel, onSave: Save) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState<Asset[]>([]);
  const [sharingReset, setSharingReset] = useState(false);
  const [picker, setPicker] = useState<{ index: number; wall: string; version: number } | null>(null);
  const [move, setMoving] = useState<{ index: number; version: number } | null>(null);
  const moving = move?.index ?? null;
  const [dragging, setDragging] = useState<{ index: number; version: number; id: Asset["id"] } | null>(null);
  const [status, setStatus] = useState<
    "idle" | "saving" | "saved" | "pagesChanged" | "failed" | "unavailable" | "conflict"
  >("idle");
  const current = draft ?? channel;
  const saving = status === "saving";
  const stale =
    !saving &&
    ((draft && draft.version !== channel.version) ||
      (picker && picker.version !== channel.version) ||
      (move && move.version !== channel.version) ||
      status === "conflict");
  const posters = channelPosters(channel, draft, pending);
  const { pagesPrints, assets, changes, positions, assetAt, visiblePrints, sharePostersOnPages } = posters;
  function edit(patch: Partial<Draft>) {
    setStatus("idle");
    setDraft({
      version: current.version,
      lineups: current.lineups,
      changes,
      shareOnPages: current.shareOnPages,
      pagesPrints,
      ...patch,
    });
  }

  function assign(asset: Asset | null) {
    if (!picker || stale) return;
    const id = asset?.id ?? null;
    if (asset && !assets.some((a) => a.id === id)) setPending([...pending, asset]);
    const added = id && pagesPrints && !pagesPrints.includes(id);
    if (added) setSharingReset(true);
    edit({ changes: new Map(changes).set(picker.index, id), pagesPrints: added ? null : pagesPrints });
    setPicker(null);
  }

  function swap(from: number, to: number) {
    setMoving(null);
    setDragging(null);
    if (from === to || stale || saving || !assetAt(from)) return;
    edit({ changes: new Map(changes).set(from, positions[to]).set(to, positions[from]) });
  }

  function reset() {
    setDraft(null);
    setMoving(null);
    setDragging(null);
    setPicker(null);
    setPending([]);
    setSharingReset(false);
    setStatus("idle");
  }

  async function save() {
    if (!draft || stale || saving) return;
    setStatus("saving");
    try {
      const { version, lineups, shareOnPages } = draft;
      const pagesChanged =
        channel.shareOnPages !== shareOnPages ||
        channel.sharePostersOnPages !== sharePostersOnPages ||
        (sharePostersOnPages && visiblePrints.some((id, i) => id !== channel.prints[i]));
      const result = await onSave({
        channelId: channel.id,
        expectedVersion: version,
        lineups,
        shareOnPages,
        prints: visiblePrints,
        sharePostersOnPages,
      });
      if (result.saved) {
        reset();
        setStatus(
          pagesChanged && channel.display === "orbit-spawn" && window.location.origin === "https://vrdex.net"
            ? "pagesChanged"
            : "saved",
        );
      } else if ("unavailable" in result && result.unavailable) {
        setPending((items) => items.filter((asset) => asset.id !== result.unavailable));
        setStatus("unavailable");
      } else setStatus("conflict");
    } catch {
      setStatus("failed");
    }
  }
  return {
    ...posters,
    current,
    draft,
    sharingReset,
    setSharingReset,
    picker,
    setPicker,
    moving,
    setMoving,
    dragging,
    setDragging,
    status,
    setStatus,
    saving,
    stale,
    edit,
    assign,
    swap,
    reset,
    save,
  };
}
type Editor = ReturnType<typeof useChannelEditor>;

function tileAction(i: number, asset: Asset | undefined, missing: boolean, moving: number | null) {
  return moving === null
    ? label(i) + ", " + (asset?.title ?? (missing ? "Unavailable" : "Empty"))
    : i === moving
      ? "Cancel move"
      : asset
        ? `Swap ${label(moving)} with ${label(i)}`
        : `Move ${label(moving)} to ${label(i)}`;
}

function tile(
  i: number,
  wall: string,
  channel: Channel,
  { assetAt, unavailableAt, moving, swap, setPicker, stale, saving, dragging, setDragging, setStatus }: Editor,
) {
  const asset = assetAt(i);
  const missing = unavailableAt(i);
  const action = tileAction(i, asset, missing, moving);
  const highlighted = moving === i || dragging?.index === i;
  return (
    <button
      key={i}
      type="button"
      aria-label={action}
      title={missing ? "Poster unavailable" : undefined}
      onClick={() =>
        moving !== null ? swap(moving, i) : setPicker({ index: i, wall, version: channel.version })
      }
      draggable={!!asset && moving === null && !stale && !saving}
      onDragStart={(event) => {
        if (!asset || stale || saving) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", label(i));
        setDragging({ index: i, version: channel.version, id: asset.id });
      }}
      onDragEnd={() => setDragging(null)}
      onDragOver={(event) => {
        if (dragging !== null) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!dragging) return;
        event.preventDefault();
        if (channel.version !== dragging.version || assetAt(dragging.index)?.id !== dragging.id) {
          setDragging(null);
          setStatus("conflict");
          return;
        }
        swap(dragging.index, i);
      }}
      className={cn(
        "group flex min-h-(--bl-target-touch) @max-[15.5rem]:flex-row @max-[15.5rem]:gap-2 min-w-0 cursor-pointer flex-col items-center gap-1.5 rounded-control text-sm text-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        highlighted && "text-accent",
      )}
    >
      <span
        className={cn(
          "relative flex min-h-[76px] w-full flex-1 @max-[15.5rem]:h-[80px] @max-[15.5rem]:flex-[0_0_64px] items-center justify-center overflow-hidden rounded-control border bg-surface-strong transition-colors group-hover:border-accent group-hover:bg-accent-muted",
          !asset && "border-dashed",
          highlighted ? "border-accent bg-accent-muted" : "border-border-strong",
        )}
      >
        {asset ? (
          <Image alt="" unoptimized draggable={false} fill className="object-contain" src={asset.url} />
        ) : missing ? (
          <ImageOff size={22} aria-hidden />
        ) : (
          <Plus size={22} aria-hidden />
        )}
      </span>
      <span className="flex min-w-0 max-w-full items-center gap-1 text-center @max-[15.5rem]:text-left">
        {i === 0 && <Star className="shrink-0 text-accent @max-[15.5rem]:hidden" size={14} aria-hidden />}
        <span className="min-w-0">{i === 0 ? "Featured" : label(i)}</span>
      </span>
    </button>
  );
}

function sharingControls({
  current,
  edit,
  sharePostersOnPages,
  count,
  setSharingReset,
  visiblePrints,
  sharingReset,
  pagesPrints,
  stale,
}: Editor) {
  return (
    <div
      role="group"
      aria-label="GitHub Pages"
      className="flex flex-wrap items-center gap-2 border-t border-border pt-4"
    >
      <h4 className="mr-auto w-full font-semibold @[30rem]:w-auto">GitHub Pages</h4>
      <CheckboxField
        className="min-h-11 max-w-full px-[min(0.75rem,12px)]"
        checked={current.shareOnPages}
        disabled={!current.lineups}
        aria-label="Share public lineups on GitHub Pages"
        onChange={(e) => edit({ shareOnPages: e.target.checked })}
      >
        Lineups
      </CheckboxField>
      <CheckboxField
        className="min-h-11 max-w-full px-[min(0.75rem,12px)]"
        checked={sharePostersOnPages}
        disabled={!count}
        aria-label="Share posters on GitHub Pages"
        onChange={(e) => {
          setSharingReset(false);
          edit({ pagesPrints: e.target.checked ? visiblePrints : null });
        }}
      >
        Posters
      </CheckboxField>
      {(sharingReset || (pagesPrints && !sharePostersOnPages)) && count > 0 && !stale && (
        <Notice className="w-full" variant="warning" role="status">
          GitHub Pages · All posters off
        </Notice>
      )}
    </div>
  );
}

function displayNotices(stale: Editor["stale"], status: Editor["status"]) {
  return (
    <>
      {stale ? (
        <Notice variant="warning" role="alert">
          Display changed
        </Notice>
      ) : null}
      {status === "unavailable" ? (
        <Notice variant="warning" role="alert">
          Poster unavailable
        </Notice>
      ) : null}
      {status === "failed" ? (
        <Notice variant="error" role="alert">
          Try again.
        </Notice>
      ) : null}
    </>
  );
}

function editorControls({ draft, stale, status, moving, saving, save, reset }: Editor) {
  return (
    <>
      {displayNotices(stale, status)}
      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <Button
          className="min-h-11 min-w-0"
          type="button"
          variant="primary"
          disabled={!draft || saving || Boolean(stale) || moving !== null}
          onClick={save}
        >
          {saving ? "Saving…" : "Save display"}
        </Button>
        {(draft || stale) && (moving === null || stale) ? (
          <Button className="min-h-11 min-w-0" type="button" disabled={saving} onClick={reset}>
            {stale ? "Reload" : "Cancel"}
          </Button>
        ) : null}
        {(status === "saved" || status === "pagesChanged") && (
          <span role="status" className="flex items-center gap-1 text-sm">
            <Check size={16} aria-hidden /> Saved
          </span>
        )}
        {status === "pagesChanged" && (
          <a
            className="inline-flex min-h-11 min-w-0 items-center gap-1 text-sm underline underline-offset-4 hover:text-accent"
            href="https://github.com/BITRATE-Labs/vrdex-displays/actions/workflows/pages.yml"
            rel="noreferrer"
            target="_blank"
            aria-label="GitHub Pages publishing history (opens in a new tab)"
          >
            Pages status <ExternalLink className="shrink-0" size={15} aria-hidden />
          </a>
        )}
      </div>
    </>
  );
}

function ChannelEditor({ channel, onSave, sampleEvents }: Props & { channel: Channel }) {
  const editor = useChannelEditor(channel, onSave);
  const {
    current,
    edit,
    count,
    moving,
    setMoving,
    saving,
    stale,
    picker,
    assets,
    assetAt,
    unavailableAt,
    assign,
    setPicker,
  } = editor;
  return (
    <Card
      data-ph-no-capture
      className="ph-no-capture grid min-w-0 grid-cols-1 gap-5 px-[min(1rem,16px)] sm:px-6"
    >
      <fieldset
        className="@container grid min-w-0 grid-cols-1 gap-4 [&_input]:shrink-0"
        disabled={saving || Boolean(stale)}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-4">
          <h3 className="flex min-w-0 flex-wrap items-center gap-2 text-xl font-semibold">
            <MonitorPlay className="shrink-0 text-muted" size={20} aria-hidden />
            <span className="min-w-0">{channel.name}</span>
            <code className="text-sm font-normal text-muted">{channel.code}</code>
          </h3>
          <CheckboxField
            className="min-h-11 max-w-full px-[min(0.75rem,12px)]"
            checked={current.lineups}
            onChange={(e) => edit({ lineups: e.target.checked, shareOnPages: false })}
          >
            Public lineups
          </CheckboxField>
        </div>
        <h4 className="text-lg font-semibold">
          Public posters <span className="text-sm font-normal text-muted">{count} / 13</span>
        </h4>
        {moving !== null ? (
          <div className="flex flex-wrap items-center gap-2 text-accent">
            <ArrowLeftRight size={16} aria-hidden />
            <span role="status">Move {label(moving)}</span>
            <Button type="button" className="ml-auto min-h-11" onClick={() => setMoving(null)}>
              Cancel
            </Button>
          </div>
        ) : null}
        <div className="grid min-w-0 grid-cols-1 gap-5 @[34rem]:grid-cols-8 @[34rem]:gap-x-6">
          {(channel.display === "orbit-spawn" ? orbit : generic).map(({ wall, positions, span, columns }) => (
            <div
              role="group"
              aria-label={wall}
              key={wall}
              className={cn("grid min-w-0 grid-cols-1 grid-rows-[auto_1fr] gap-2", span)}
            >
              <h5 className="font-semibold">{wall}</h5>
              <div
                className={cn(
                  "grid min-w-0 auto-rows-[minmax(138px,auto)] gap-2 @[34rem]:auto-rows-[minmax(clamp(132px,21cqw,210px),auto)] @max-[15.5rem]:grid-cols-1 @max-[15.5rem]:auto-rows-auto",
                  columns,
                )}
              >
                {positions.map((i) => tile(i, wall, channel, editor))}
              </div>
            </div>
          ))}
        </div>
        {channel.mirrorApproved && sharingControls(editor)}
      </fieldset>
      {editorControls(editor)}
      {picker && !stale && (
        <PosterPicker
          title={picker.wall + " · " + label(picker.index)}
          assets={assets}
          channel={channel}
          selected={assetAt(picker.index)}
          unavailable={unavailableAt(picker.index)}
          sampleEvents={sampleEvents}
          assign={assign}
          close={() => setPicker(null)}
          move={() => {
            setMoving(picker);
            setPicker(null);
          }}
        />
      )}
    </Card>
  );
}

export function WorldDisplays({ channels, ...props }: Props & { channels: Channel[] }) {
  if (!channels.length) return null;
  return (
    <section
      aria-labelledby="world-displays"
      className="grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]"
    >
      <h2 id="world-displays" className="text-2xl font-semibold">
        World displays
      </h2>
      {channels.map((channel) =>
        channel.display ? (
          <ChannelEditor key={channel.id} channel={channel} {...props} />
        ) : (
          <span role="status" key={channel.id}>
            Loading…
          </span>
        ),
      )}
    </section>
  );
}
