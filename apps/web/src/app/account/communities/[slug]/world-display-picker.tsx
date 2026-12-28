"use client";

import { useEffect, useId, useRef, useState } from "react";
import Image from "next/image";
import { usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowLeftRight, Upload, X } from "lucide-react";
import { api } from "@convex-generated-api";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { displayImageTypes, displayUploadBytes } from "@/lib/world-display-upload";
import { ClubErrorBoundary } from "./club-workspace";
import {
  prepareProfileMediaMultipartFallback,
  prepareProfileMediaUpload,
} from "@/app/account/media-kit/prepare-profile-media-upload";

export type Channel = FunctionReturnType<typeof api.worldDisplays.forCommunity>[number];
export type Asset = Channel["assets"][number];
export type EventChoice = FunctionReturnType<typeof api.worldDisplayPosters.events>["page"][number];
type ChooseEvent = (event: EventChoice) => void;

function EventList({ events, choose }: { events: EventChoice[]; choose: ChooseEvent }) {
  return events.map((event) => (
    <button
      key={event.id}
      type="button"
      onClick={() => choose(event)}
      className="flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-3 rounded-control p-2 text-left hover:bg-surface-strong focus-visible:outline-2 focus-visible:outline-accent"
    >
      <Image
        alt=""
        src={event.url}
        width={48}
        height={60}
        referrerPolicy="no-referrer"
        unoptimized
        className="h-[60px] w-[48px] shrink-0 rounded-control bg-surface-strong object-contain"
      />
      <span className="min-w-0 font-semibold">{event.title}</span>
    </button>
  ));
}

function EventPicker({ channelId, choose }: { channelId: Channel["id"]; choose: ChooseEvent }) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.worldDisplayPosters.events,
    { channelId },
    { initialNumItems: 12 },
  );
  // Eligibility is checked after pagination. Look past empty recent pages
  // without subscribing to a club's entire event history on open.
  const [extraPages, setExtraPages] = useState(0);
  const searching = status === "CanLoadMore" && !results.length && extraPages < 2;
  useEffect(() => {
    if (!searching) return;
    const frame = requestAnimationFrame(() => {
      setExtraPages((n) => n + 1);
      loadMore(12);
    });
    return () => cancelAnimationFrame(frame);
  }, [searching, loadMore]);
  const loading = searching || status === "LoadingFirstPage" || status === "LoadingMore";
  return (
    <>
      <EventList events={results} choose={choose} />
      {loading ? <p role="status">Loading…</p> : null}
      {!loading && !results.length ? <p className="text-sm text-muted">No posters</p> : null}
      {!loading && status === "CanLoadMore" ? (
        <Button type="button" className="min-h-11" onClick={() => loadMore(12)}>
          Load more
        </Button>
      ) : null}
    </>
  );
}

const limits = "PNG, JPG, WebP · 32 MiB · 8192 × 8192 px";

async function prepareFile(file: File) {
  if (!displayImageTypes.includes(file.type) || !file.size || file.size > 32 * 1024 * 1024)
    throw new Error(limits);
  // Check dimensions and animation before handing any input to the decoder.
  await prepareProfileMediaUpload(file);
  const { file: prepared } = await prepareProfileMediaMultipartFallback(file, 1536);
  if (prepared.size > displayUploadBytes || !displayImageTypes.includes(prepared.type)) throw new Error(limits);
  return prepared;
}

type Props = {
  channel: Channel;
  title: string;
  selected?: Asset;
  unavailable?: boolean;
  assets: Asset[];
  sampleEvents?: EventChoice[];
  assign: (asset: Asset | null) => void;
  move: () => void;
  close: () => void;
};

function checkPosterResponse(response: Response) {
  if (response.status === 401 || response.status === 403) throw new Error("Access denied");
  if (response.status === 409) throw new Error("Poster unavailable");
  if (response.status === 412) throw new Error("Display changed");
  if (response.status === 429) throw new Error("Limit reached");
  if (response.status === 422) throw new Error("Image could not be prepared for upload.");
  if (!response.ok) throw new Error("Try again.");
}

export function PosterPicker({
  channel,
  title,
  selected,
  unavailable,
  assets,
  sampleEvents,
  assign,
  move,
  close,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  const name = useId();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      upload.current?.abort();
      element.close();
    };
  }, []);

  async function choose(input: File | EventChoice) {
    if (working) return;
    const controller = new AbortController();
    upload.current = controller;
    dialog.current?.scrollTo({ top: 0 });
    setError(null);
    setWorking(true);
    try {
      const body =
        input instanceof File ? await prepareFile(input) : JSON.stringify({ id: input.id, url: input.url });
      const params = new URLSearchParams({ channelId: channel.id, version: String(channel.version) });
      const response = await fetch("/api/account/world-displays/posters?" + params, {
        method: "POST",
        body,
        signal: controller.signal,
        headers: { "Content-Type": typeof body === "string" ? "application/json" : body.type },
      });
      checkPosterResponse(response);
      const asset: Asset = await response.json();
      if (!controller.signal.aborted) assign(asset);
    } catch (cause) {
      if (!controller.signal.aborted) {
        const message = cause instanceof Error ? cause.message : "";
        dialog.current?.scrollTo({ top: 0 });
        setError(
          [
            limits,
            "Access denied",
            "Display changed",
            "Poster unavailable",
            "Limit reached",
            "Image dimensions are too large.",
            "The file contents do not match the selected image type.",
            "Profile media must be one valid, still image.",
            "Image could not be prepared for upload.",
          ].includes(message)
            ? message
            : "Try again.",
        );
        setWorking(false);
      }
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={name}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      className="ph-no-capture fixed inset-0 m-auto max-h-[calc(100dvh-24px)] w-[calc(100%-24px)] max-w-lg overflow-y-auto rounded-panel border border-border bg-background p-[min(4vw,24px)] text-foreground [overflow-wrap:anywhere] backdrop:bg-black/60"
      data-ph-no-capture
    >
      <div className="mb-4 flex items-start justify-between gap-2">
        <h3 id={name} className="text-xl font-semibold">
          {title}
        </h3>
        <Button
          type="button"
          aria-label="Close"
          onClick={close}
          variant="ghost"
          className="min-h-(--bl-target-touch) min-w-(--bl-target-touch) shrink-0 p-1"
        >
          <X size={20} aria-hidden />
        </Button>
      </div>
      {error ? (
        <Notice variant="error" role="alert">
          {error}
        </Notice>
      ) : null}
      <fieldset className="grid min-w-0 grid-cols-1 gap-4" disabled={working}>
        {unavailable && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>Poster unavailable</span>
            <Button type="button" variant="dangerGhost" className="min-h-11" onClick={() => assign(null)}>
              Clear
            </Button>
          </div>
        )}
        {selected ? (
          <div className="flex flex-wrap items-center gap-2">
            <Image
              unoptimized
              alt={selected.title}
              src={selected.url}
              width={64}
              height={80}
              className="mr-auto h-[80px] w-[64px] rounded-control object-contain"
            />
            <Button type="button" onClick={move} className="min-h-11 gap-2">
              <ArrowLeftRight size={16} aria-hidden />
              Move
            </Button>
            <Button type="button" variant="dangerGhost" className="min-h-11" onClick={() => assign(null)}>
              Clear
            </Button>
          </div>
        ) : null}
        <div className="grid min-w-0 grid-cols-1 gap-2">
          <input
            type="file"
            ref={file}
            onChange={(e) => {
              const picked = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (picked) void choose(picked);
            }}
            accept={displayImageTypes.join(",")}
            aria-label="Poster file"
            hidden
          />
          <Button
            type="button"
            variant="primary"
            className="min-h-11 min-w-0 gap-2"
            onClick={() => file.current?.click()}
          >
            <Upload size={18} aria-hidden />
            {working ? "Preparing…" : "Upload poster"}
          </Button>
          <p className="text-sm text-muted">{limits}</p>
        </div>
        {assets.length ? (
          <div className="grid min-w-0 grid-cols-1 gap-2">
            <h4 className="font-semibold">Reuse</h4>
            <div className="flex flex-wrap gap-2">
              {assets.map((asset, index) => (
                <button
                  key={asset.id}
                  type="button"
                  onClick={() => assign(asset)}
                  aria-label={`Reuse ${asset.title}, ${index + 1}`}
                  title={asset.title}
                  className="cursor-pointer rounded-control border border-border hover:border-accent focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <Image
                    src={asset.url}
                    alt=""
                    unoptimized
                    width={60}
                    height={76}
                    className="h-[76px] w-[60px] rounded-control object-contain"
                  />
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div className="grid min-w-0 grid-cols-1 gap-1 border-t border-border pt-4">
          <h4 className="mb-1 font-semibold">Event artwork</h4>
          {sampleEvents ? (
            <EventList events={sampleEvents} choose={choose} />
          ) : (
            <ClubErrorBoundary errorMessage="Poster unavailable">
              <EventPicker channelId={channel.id} choose={choose} />
            </ClubErrorBoundary>
          )}
        </div>
      </fieldset>
    </dialog>
  );
}
