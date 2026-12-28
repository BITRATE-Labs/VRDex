import { ArrowDown, ArrowUp, Star, Trash2 } from "lucide-react";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { MediaPreviewImage } from "@/app/_components/media-preview-image";
import { cn } from "@/lib/cn";
import { profileMediaMimeType } from "@/lib/profile-media-kit";
import { prepareProfileMediaUpload } from "./prepare-profile-media-upload";
import { type MediaAsset, type EditorActions, type ActionStatus } from "./media-kit-types";

export const inputClass =
  "mt-1.5 w-full rounded-control border border-border bg-surface px-3 py-2.5 text-sm outline-none transition focus:border-accent focus:ring-2 focus:ring-focus";

function formatBytes(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function ActionStatusMessage({ className, status }: { className?: string; status: ActionStatus | null }) {
  if (!status) return null;

  if (status?.kind === "error") {
    return (
      <Notice className={className} role="alert" variant="error">
        {status.message}
      </Notice>
    );
  }

  return (
    <p className={cn("text-sm text-muted", className)} role="status">
      {status.message}
    </p>
  );
}

function AssetPreview({ asset, draft }: { asset: MediaAsset; draft: MediaAsset }) {
  return (
    <div className="relative min-h-56 bg-canvas-muted">
      {asset.imageUrl ? (
        <MediaPreviewImage
          alt={draft.altText || `${draft.label || "Profile media"} preview`}
          className="absolute inset-0 size-full object-contain"
          src={asset.imageUrl}
        />
      ) : null}
      {asset.featured ? (
        <span className="absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-control bg-background/90 px-2.5 py-1.5 text-xs font-medium shadow-panel">
          <Star aria-hidden="true" className="size-3.5 fill-current" />
          Featured
        </span>
      ) : null}
    </div>
  );
}

function AssetHeader({ asset, index, count, cardBusy, assetName, move }: {
  asset: MediaAsset;
  index: number;
  count: number;
  cardBusy: boolean;
  assetName: string;
  move: (direction: -1 | 1) => Promise<void>;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="font-medium">{asset.label || `Image ${index + 1}`}</p>
        <p className="mt-1 text-xs text-muted">
          {asset.mimeType.replace("image/", "").toUpperCase()} display · {formatBytes(asset.byteSize)}
          {asset.width && asset.height ? ` · ${asset.width}×${asset.height}` : ""}
          {asset.downloadMimeType
            ? ` · ${asset.downloadMimeType.replace("image/", "").toUpperCase()} download · ${formatBytes(asset.downloadByteSize ?? asset.byteSize)}`
            : ""}
        </p>
        {asset.source === "community_submitted" ? (
          <p className="mt-1 text-xs text-muted">Community submitted</p>
        ) : null}
      </div>
      <div className="flex gap-1">
        <Button aria-label={`Move ${assetName} up`} disabled={cardBusy || index === 0} onClick={() => void move(-1)} size="sm" type="button" variant="ghost">
          <ArrowUp aria-hidden="true" className="size-4" />
        </Button>
        <Button aria-label={`Move ${assetName} down`} disabled={cardBusy || index === count - 1} onClick={() => void move(1)} size="sm" type="button" variant="ghost">
          <ArrowDown aria-hidden="true" className="size-4" />
        </Button>
      </div>
    </div>
  );
}

function AssetFields({ asset, assetName, draft, setDraft, cardBusy, generationEnabled, generating, generate }: {
  asset: MediaAsset;
  assetName: string;
  draft: MediaAsset;
  setDraft: (value: MediaAsset) => void;
  cardBusy: boolean;
  generationEnabled: boolean;
  generating: boolean;
  generate: () => Promise<void>;
}) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium">
          Title
          <input className={inputClass} disabled={cardBusy} maxLength={80} onChange={(event) => setDraft({ ...draft, label: event.target.value })} value={draft.label ?? ""} />
        </label>
        <label className="text-sm font-medium">
          Credit
          <input className={inputClass} disabled={cardBusy} maxLength={120} onChange={(event) => setDraft({ ...draft, credit: event.target.value })} value={draft.credit ?? ""} />
        </label>
      </div>
      <label className="text-sm font-medium">
        Credit link
        <input className={inputClass} disabled={cardBusy} inputMode="url" maxLength={2048} onChange={(event) => setDraft({ ...draft, creditUrl: event.target.value })} type="url" value={draft.creditUrl ?? ""} />
      </label>
      <div>
        <div className="flex items-center justify-between gap-3">
          <label className="text-sm font-medium" htmlFor={`asset-alt-${asset.assetId}`}>
            Accessibility description
          </label>
          {generationEnabled ? (
            <Button aria-label={`Generate accessibility description for ${assetName}`} disabled={cardBusy || Boolean(draft.altText?.trim())} onClick={() => void generate()} size="sm" type="button" variant="ghost">
              {generating ? "Generating…" : "Generate"}
            </Button>
          ) : null}
        </div>
        <textarea className={cn(inputClass, "min-h-20 resize-y")} disabled={cardBusy} id={`asset-alt-${asset.assetId}`} maxLength={180} onChange={(event) => setDraft({ ...draft, altText: event.target.value })} value={draft.altText ?? ""} />
      </div>
      <label className="text-sm font-medium">
        Caption
        <textarea className={cn(inputClass, "min-h-20 resize-y")} disabled={cardBusy} maxLength={240} onChange={(event) => setDraft({ ...draft, caption: event.target.value })} value={draft.caption ?? ""} />
      </label>
    </>
  );
}

type AssetControls = {
  asset: MediaAsset;
  profileId: string;
  actions: EditorActions;
  operationBusy: boolean;
  runOperation: (
    successMessage: string,
    action: () => Promise<void>,
    setStatus: (status: ActionStatus | null) => void,
  ) => Promise<boolean>;
  onRemoved: (assetId: string) => void;
};

function useAssetRemoval({ asset, profileId, actions, runOperation, onRemoved }: Omit<AssetControls, "operationBusy">) {
  const [status, setStatus] = useState<ActionStatus | null>(null);
  const remove = async () => {
    const removed = await runOperation(
      "Removed.",
      () => actions.setDeleted(profileId, asset.assetId, true),
      setStatus,
    );
    if (removed) onRemoved(asset.assetId);
  };
  return { status, setStatus, remove };
}

export function AssetEditor({
  asset,
  index,
  count,
  profileId,
  actions,
  generationEnabled,
  operationBusy,
  runOperation,
  onRemoved,
  onReplacementStarted,
  onReplacementSettled,
  onReplaced,
}: AssetControls & {
  index: number;
  count: number;
  generationEnabled: boolean;
  onReplacementStarted: (profileId: string) => void;
  onReplacementSettled: (profileId: string) => void;
  onReplaced: (profileId: string, assetId: string) => void;
}) {
  const [draft, setDraft] = useState(asset);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const { status, setStatus, remove } = useAssetRemoval({ asset, profileId, actions, runOperation, onRemoved });
  const cardBusy = operationBusy || saving || generating || replacing;
  const assetName = draft.label || asset.label || `image ${index + 1}`;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    await runOperation("Saved.", () => actions.saveMetadata(profileId, draft), setStatus);
    setSaving(false);
  };

  const move = async (direction: -1 | 1) => {
    const nextIndex = index + direction;
    const container = document.querySelector(`[data-gallery="${profileId}"]`);
    const ids = container ? Array.from(container.querySelectorAll<HTMLElement>("[data-asset-id]")).map((item) => item.dataset.assetId!) : [];
    [ids[index], ids[nextIndex]] = [ids[nextIndex]!, ids[index]!];
    await runOperation("Order saved.", () => actions.reorder(profileId, ids), setStatus);
  };

  const generate = async () => {
    if (draft.altText?.trim()) return;
    setGenerating(true);
    setStatus(null);
    try {
      const altText = await actions.generate(profileId, asset);
      setDraft((current) => current.altText?.trim() ? current : ({ ...current, altText }));
      setStatus({ kind: "success", message: "Generated." });
    } catch (error) {
      setStatus({
        kind: "error",
        message: error instanceof Error ? error.message : "Generation failed. Try again.",
      });
    } finally {
      setGenerating(false);
    }
  };

  const replace = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (profileMediaMimeType(file.type, file.name) === null) {
      setStatus({ kind: "error", message: "Choose a PNG, JPEG, WebP, or SVG image." });
      return;
    }
    if (file.size <= 0 || file.size > 12 * 1024 * 1024) {
      setStatus({ kind: "error", message: "Choose an image up to 12 MB." });
      return;
    }
    setReplacing(true);
    onReplacementStarted(profileId);
    setStatus({ kind: "progress", message: "Preparing…" });
    try {
      const prepared = await prepareProfileMediaUpload(file);
      const replacementAssetId = await actions.replace(profileId, asset, prepared.file, index, (value) => {
        setStatus({ kind: "progress", message: `Uploading ${Math.round(value * 100)}%` });
      });
      onReplaced(profileId, replacementAssetId);
    } catch (error) {
      setStatus({
        kind: "error",
        message: error instanceof Error ? error.message : "Replace failed. Try again.",
      });
    } finally {
      setReplacing(false);
      onReplacementSettled(profileId);
    }
  };

  return (
    <li data-asset-id={asset.assetId} id={`active-${asset.assetId}`} tabIndex={-1}>
      <Card className="overflow-hidden" padding="none" surface="strong">
        <div className="grid lg:grid-cols-[minmax(14rem,0.8fr)_minmax(0,1.2fr)]">
          <AssetPreview asset={asset} draft={draft} />

          <form className="grid gap-4 p-5" onSubmit={save}>
            <AssetHeader
              asset={asset} index={index} count={count} cardBusy={cardBusy}
              assetName={assetName} move={move}
            />
            <AssetFields
              asset={asset} assetName={assetName} draft={draft} setDraft={setDraft}
              cardBusy={cardBusy} generationEnabled={generationEnabled} generating={generating} generate={generate}
            />

            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
              <Button aria-label={`Save ${assetName}`} disabled={cardBusy} type="submit" variant="primary">{saving ? "Saving…" : "Save"}</Button>
              <Button
                aria-label={asset.featured ? `${assetName} is featured` : `Make ${assetName} featured`}
                disabled={cardBusy || asset.featured}
                onClick={() => {
                  void runOperation(
                    "Featured.",
                    () => actions.feature(profileId, asset.assetId),
                    setStatus,
                  );
                }}
                type="button"
                variant="secondary"
              >
                <Star aria-hidden="true" className="mr-2 size-4" />
                {asset.featured ? "Featured" : "Make featured"}
              </Button>
              <Button aria-label={`Remove ${assetName}`} className="ml-auto" disabled={cardBusy} onClick={() => void remove()} type="button" variant="ghost">
                <Trash2 aria-hidden="true" className="mr-2 size-4" />
                Remove
              </Button>
              {asset.downloadUrl ? (
                <a aria-label={`Download ${assetName}`} className={buttonVariants({ size: "sm", variant: "secondary" })} download href={asset.downloadUrl}>
                  Download
                </a>
              ) : null}
              <label className={cn(buttonVariants({ size: "sm", variant: "secondary" }), "focus-within:ring-2 focus-within:ring-focus focus-within:ring-offset-2", cardBusy ? "pointer-events-none opacity-60" : "cursor-pointer")}>
                {replacing ? "Replacing…" : "Replace"}
                <input aria-label={`Replace ${assetName}`} accept=".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml" className="sr-only" disabled={cardBusy} onChange={(event) => void replace(event)} type="file" />
              </label>
            </div>
            <ActionStatusMessage status={status} />
          </form>
        </div>
      </Card>
    </li>
  );
}

export function OtherAsset({
  asset,
  profileId,
  actions,
  operationBusy,
  runOperation,
  onRemoved,
}: AssetControls) {
  const { status, remove } = useAssetRemoval({ asset, profileId, actions, runOperation, onRemoved });

  return (
    <li className="grid grid-cols-[5rem_minmax(0,1fr)] items-center gap-3 py-4 sm:grid-cols-[6rem_minmax(0,1fr)_auto]" id={`active-${asset.assetId}`} tabIndex={-1}>
      <div className="relative aspect-[4/3] overflow-hidden rounded-control bg-canvas-muted">
        {asset.imageUrl ? (
          <MediaPreviewImage
            alt={asset.altText || `${asset.label || "Profile media"} preview`}
            className="absolute inset-0 size-full object-contain"
            src={asset.imageUrl}
          />
        ) : null}
      </div>
      <div>
        <p className="font-medium">{asset.label || "Untitled image"}</p>
        <p className="mt-1 text-xs text-muted">
          {asset.mimeType.replace("image/", "").toUpperCase()} · {formatBytes(asset.byteSize)}
        </p>
        {asset.source === "community_submitted" ? (
          <p className="mt-1 text-xs text-muted">Community submitted</p>
        ) : null}
        <ActionStatusMessage className="mt-2" status={status} />
      </div>
      <Button aria-label={`Remove ${asset.label || "Untitled image"}`} className="col-span-2 justify-self-end sm:col-span-1" disabled={operationBusy} onClick={() => void remove()} type="button" variant="ghost">
        <Trash2 aria-hidden="true" className="mr-2 size-4" />
        Remove
      </Button>
    </li>
  );
}
