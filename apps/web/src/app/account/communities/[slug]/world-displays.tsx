"use client";
import Image from "next/image";
import { useState } from "react";
import { Check, ImageIcon, MonitorPlay, X } from "lucide-react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "@convex-generated-api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CheckboxField, Select } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { cn } from "@/lib/cn";

type Channel = FunctionReturnType<typeof api.worldDisplays.forCommunity>[number];
type Save = (input: FunctionArgs<typeof api.worldDisplays.save>) =>
  Promise<FunctionReturnType<typeof api.worldDisplays.save>>;
type Draft = Pick<Channel, "version" | "prints" | "lineups" | "shareOnPages">;

function ChannelEditor({ channel, onSave }: { channel: Channel; onSave: Save }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selection, setSelection] = useState(0);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "failed" | "conflict">("idle");
  const current = draft ?? channel;
  const saving = status === "saving";
  const stale = !saving && ((draft && draft.version !== channel.version) || status === "conflict");
  const label = (i: number) => i === 0 ? "Featured poster" : "Print " + i;
  const selected = current.prints[selection];
  const selectedAsset = channel.assets.find(a => a.id === selected);
  const hasArt = channel.assets.length > 0 || current.prints.some(Boolean);
  function edit(patch: Partial<Omit<Draft, "version">>) {
    setStatus("idle");
    setDraft({ version: current.version, lineups: current.lineups, prints: current.prints, shareOnPages: current.shareOnPages, ...patch });
  }
  function assign(value: string) {
    const id = channel.assets.find(a => a.id === value)?.id ?? null;
    edit({ prints: current.prints.map((p, i) => i === selection ? id : p) });
  }
  function reset() {
    setDraft(null);
    setStatus("idle");
  }
  async function save() {
    if (!draft || stale || saving) return;
    setStatus("saving");
    try {
      const result = await onSave({ channelId: channel.id, expectedVersion: draft.version, prints: draft.prints, lineups: draft.lineups, shareOnPages: draft.shareOnPages });
      if (result.saved) {
        setDraft(null);
        setStatus("saved");
      } else setStatus("conflict");
    } catch {
      setStatus("failed");
    }
  }
  function tile(i: number) {
    const asset = channel.assets.find(a => a.id === current.prints[i]);
    return (
      <button key={i} type="button" aria-pressed={selection === i}
        aria-label={label(i) + (asset ? ", " + asset.title : ", Empty")}
        onClick={() => setSelection(i)}
        className={cn("relative flex min-h-[44px] min-w-0 cursor-pointer items-center justify-center overflow-hidden rounded-control border text-sm text-muted hover:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
          i === 0 ? "min-h-[160px]" : "aspect-[4/5]",
          selection === i ? "border-accent bg-accent-muted text-foreground" : "border-border bg-surface-strong")}>
        {asset ? <Image src={asset.url} alt="" fill unoptimized className="object-contain" /> :
          i === 0 ? <ImageIcon size={24} aria-hidden /> : i}
      </button>
    );
  }
  return (
    <Card className="grid min-w-0 grid-cols-1 gap-5 px-[min(1rem,16px)] sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-2 text-xl font-semibold">
          <MonitorPlay className="shrink-0 text-muted" size={20} aria-hidden />
          <span className="break-words">{channel.name}</span>
        </h3>
        <code className="text-sm text-muted">{channel.code}</code>
      </div>
      <fieldset className="grid min-w-0 grid-cols-1 gap-5" disabled={saving || Boolean(stale)}>
        <div className="flex flex-wrap gap-2 [&_input]:shrink-0">
          <CheckboxField className="min-h-11 max-w-full px-[min(0.75rem,12px)]" checked={current.lineups}
            onChange={e => edit({ lineups: e.target.checked, shareOnPages: false })}>
            Public lineups
          </CheckboxField>
          {channel.mirrorApproved ? (
            <CheckboxField className="min-h-11 max-w-full px-[min(0.75rem,12px)]" checked={current.shareOnPages}
              disabled={!current.lineups} aria-label="Share public lineups on GitHub Pages"
              onChange={e => edit({ shareOnPages: e.target.checked })}>
              GitHub Pages
            </CheckboxField>
          ) : null}
        </div>
        {hasArt ? <>
          <div className="grid min-w-0 gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,5fr)]">
            <div className="grid min-w-0 grid-rows-[auto_1fr] gap-2">
              <p className="text-sm font-medium">Featured poster</p>
              {tile(0)}
            </div>
            <div className="grid min-w-0 gap-2">
              <p className="text-sm font-medium">Gallery</p>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,64px),1fr))] gap-2 sm:grid-cols-6">
                {current.prints.slice(1).map((_, i) => tile(i + 1))}
              </div>
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <label className="grid min-w-0 flex-[1_1_11rem] grid-cols-1 gap-1 text-sm font-medium">
              {label(selection)}
              <Select className="min-h-11 w-full min-w-0 pl-[min(0.875rem,14px)] pr-10" value={selectedAsset?.id ?? ""} onChange={e => assign(e.target.value)}>
                <option value="">Empty</option>
                {channel.assets.map(a => <option key={a.id} value={a.id}>{a.title}</option>)}
              </Select>
            </label>
            {selected ? <Button className="min-h-11 min-w-11" type="button" aria-label={"Clear " + label(selection)} onClick={() => assign("")}>
              <X aria-hidden size={18} />
            </Button> : null}
          </div>
        </> : <p className="text-sm text-muted">Posters · 0</p>}
      </fieldset>
      {stale ? <Notice variant="warning" role="alert">Display changed</Notice> : null}
      {status === "failed" ? <Notice variant="error" role="alert">Try again.</Notice> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button className="min-h-11 min-w-0" type="button" variant="primary" disabled={!draft || saving || Boolean(stale)} onClick={save}>
          {saving ? "Saving…" : "Save display"}
        </Button>
        {draft ? <Button className="min-h-11 min-w-0" type="button" disabled={saving} onClick={reset}>{stale ? "Reload" : "Cancel"}</Button> : null}
        {status === "saved" ? <span role="status" className="flex items-center gap-1 text-sm"><Check size={16} aria-hidden /> Saved</span> : null}
      </div>
    </Card>
  );
}

export function WorldDisplays({ channels, onSave }: { channels: Channel[]; onSave: Save }) {
  if (!channels.length) return null;
  return (
    <section aria-labelledby="world-displays" className="grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]">
      <h2 id="world-displays" className="text-2xl font-semibold">World displays</h2>
      {channels.map(channel => <ChannelEditor key={channel.id} channel={channel} onSave={onSave} />)}
    </section>
  );
}
