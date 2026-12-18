import { CircleUserRound, ImagePlus, RotateCcw } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { cn } from "@/lib/cn";
import { profileMediaMimeType } from "@/lib/profile-media-kit";
import { useWorkspaceControls } from "@/app/account/profile-workspace";
import { prepareProfileMediaUpload, type PreparedProfileMediaUpload } from "./prepare-profile-media-upload";
import {
  type MediaProfile,
  type UploadPlacement,
  type EditorActions,
  type ActionStatus,
} from "./media-kit-types";
import { inputClass, ActionStatusMessage, AssetEditor, OtherAsset } from "./media-kit-assets";

type MediaKitProps = {
  initialProfiles: MediaProfile[];
  initialProfileSlug?: string;
  actions: EditorActions;
  generationEnabled: boolean;
  onPreparationSettled?: () => void;
  renderImageSettings?: (profile: MediaProfile, busy: boolean) => ReactNode;
};

function profileAssets(profile: MediaProfile | undefined) {
  const activeAssets = profile?.assets.filter((asset) => asset.state === "active" && asset.gallery) ?? [];
  const otherActiveAssets = profile?.assets.filter((asset) => asset.state === "active" && !asset.gallery) ?? [];
  const deletedAssets = profile?.assets.filter((asset) => asset.state === "deleted") ?? [];
  const activeAssetIds = [...activeAssets, ...otherActiveAssets].map((asset) => asset.assetId).join(",");
  const deletedAssetIds = deletedAssets.map((asset) => asset.assetId).join(",");
  const identityPlacement: Exclude<UploadPlacement, "gallery"> =
    profile?.profileType === "community" ? "primary_logo" : "profile_image";
  const identityAsset = profile?.assets.find((asset) =>
    asset.state === "active" &&
    (identityPlacement === "profile_image" ? asset.profileImage : asset.primaryLogo),
  );
  return { activeAssets, otherActiveAssets, deletedAssets, activeAssetIds, deletedAssetIds, identityPlacement, identityAsset };
}

function useMediaKitEditor({ initialProfiles, initialProfileSlug, actions, generationEnabled, onPreparationSettled, renderImageSettings }: MediaKitProps) {
  const [selectedId, setSelectedId] = useState(
    initialProfiles.find((profile) => profile.slug === initialProfileSlug)?.profileId ??
      initialProfiles[0]?.profileId ??
      "",
  );
  const [uploadStatus, setUploadStatus] = useState<ActionStatus | null>(null);
  const [uploading, setUploading] = useState(false);
  const [generatingUpload, setGeneratingUpload] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [operationBusy, setOperationBusy] = useState(false);
  const [replacingProfileId, setReplacingProfileId] = useState<string | null>(null);
  const workspaceControls = useWorkspaceControls();
  const [galleryStatus, setGalleryStatus] = useState<ActionStatus | null>(null);
  const [removedStatus, setRemovedStatus] = useState<ActionStatus | null>(null);
  const [focusRestoreAssetId, setFocusRestoreAssetId] = useState<string | null>(null);
  const [focusActiveAssetId, setFocusActiveAssetId] = useState<string | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPlacement, setPendingPlacement] = useState<UploadPlacement>("gallery");
  const [preparedUpload, setPreparedUpload] = useState<PreparedProfileMediaUpload | null>(null);
  const [uploadMetadata, setUploadMetadata] = useState({
    label: "",
    caption: "",
    altText: "",
    credit: "",
    creditUrl: "",
  });
  const prepareRequestRef = useRef(0);
  const uploadRequestRef = useRef(0);
  const generationRequestRef = useRef(0);
  const selectedProfile = initialProfiles.find((item) => item.profileId === selectedId);
  const selectedProfileIdRef = useRef<string | null>(selectedProfile?.profileId ?? null);
  selectedProfileIdRef.current = selectedProfile?.profileId ?? null;
  const profile = selectedProfile ?? initialProfiles[0];
  const assets = profileAssets(profile);
  const { activeAssetIds, deletedAssetIds, identityAsset } = assets;

  function cancelProfileRequests() {
    prepareRequestRef.current += 1;
    uploadRequestRef.current += 1;
    generationRequestRef.current += 1;
    setGeneratingUpload(false);
    // Cleared here, not left to the in-flight request. Bumping the refs is what
    // abandons that request, and its `finally` deliberately skips
    // `setUploading(false)` once the refs no longer match — so whoever switches
    // owns resetting the flag. The switcher is disabled while busy, but the Back
    // button is not: history navigation reaches the URL-sync effect directly and
    // would otherwise leave the profile it lands on showing an upload that can
    // never finish.
    setUploading(false);
  }

  function resetProfileDraft() {
    setPendingFile(null);
    setPendingPlacement("gallery");
    setPreparedUpload(null);
    setUploadMetadata({ label: "", caption: "", altText: "", credit: "", creditUrl: "" });
    setUploadStatus(null);
    setGalleryStatus(null);
    setRemovedStatus(null);
  }

  useEffect(() => {
    if (selectedProfile) return;
    cancelProfileRequests();
    resetProfileDraft();
    // The subject changed without the user asking, and focus was on a control
    // belonging to the profile that vanished. Send it to the switcher, which is
    // where the change is visible.
    if (initialProfiles[0] !== undefined && selectedId) {
      workspaceControls?.focusSwitcher();
    }

    setSelectedId(initialProfiles[0]?.profileId ?? "");
  }, [initialProfiles, selectedId, selectedProfile, workspaceControls]);

  useEffect(() => {
    if (!focusRestoreAssetId) return;
    const restore = document.getElementById(`restore-${focusRestoreAssetId}`);
    if (restore instanceof HTMLElement) {
      restore.focus();
      setFocusRestoreAssetId(null);
    }
  }, [deletedAssetIds, focusRestoreAssetId]);

  useEffect(() => {
    if (!focusActiveAssetId) return;
    const restored = document.getElementById(`active-${focusActiveAssetId}`);
    if (restored instanceof HTMLElement) {
      restored.focus();
      setFocusActiveAssetId(null);
    }
  }, [activeAssetIds, focusActiveAssetId]);

  // The workspace above owns the profile switcher now, and switching mid-flight
  // does not cancel anything — `selectProfile` bumps the request refs, the
  // in-flight request sees the mismatch and skips its own `setUploading(false)`,
  // and the profile it lands on shows an upload that never finishes. Same busy
  // set the in-panel picker used to be disabled by.
  const workspaceBusy =
    uploading || generatingUpload || operationBusy || replacingProfileId !== null;

  useEffect(() => {
    workspaceControls?.setBusy(workspaceBusy);
  }, [workspaceControls, workspaceBusy]);

  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const selectProfileRef = useRef<(profileId: string) => void>(() => {});
  const selectProfile = (profileId: string) => {
    cancelProfileRequests();
    setSelectedId(profileId);
    resetProfileDraft();
  };

  selectProfileRef.current = selectProfile;

  // The workspace tabs change the subject by navigating, so the incoming slug
  // is the source of truth. Everything `selectProfile` tears down — a prepared
  // upload, a half-filled metadata form, an in-flight generation — belongs to
  // the profile being left, so the same teardown has to run on that route
  // change as on the picker this replaced.
  const requestedProfileId = initialProfiles.find(
    (item) => item.slug === initialProfileSlug,
  )?.profileId;

  useEffect(() => {
    if (requestedProfileId === undefined || requestedProfileId === selectedIdRef.current) {
      return;
    }

    selectProfileRef.current(requestedProfileId);
  }, [requestedProfileId]);

  const restoreAsset = async (assetId: string) => {
    if (!profile) return;
    const restored = await runOperation(
      "Restored.",
      () => actions.setDeleted(profile.profileId, assetId, false),
      setRemovedStatus,
    );
    if (restored) setFocusActiveAssetId(assetId);
  };

  const chooseFile = (event: ChangeEvent<HTMLInputElement>, placement: UploadPlacement) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !profile) return;
    generationRequestRef.current += 1;
    setGeneratingUpload(false);
    if (profileMediaMimeType(file.type, file.name) === null) {
      setUploadStatus({ kind: "error", message: "Choose a PNG, JPEG, WebP, or SVG image." });
      return;
    }
    if (file.size <= 0 || file.size > 12 * 1024 * 1024) {
      setUploadStatus({ kind: "error", message: "Choose an image up to 12 MB." });
      return;
    }
    setUploading(true);
    setPendingFile(null);
    setPendingPlacement(placement);
    setPreparedUpload(null);
    setUploadStatus({ kind: "progress", message: "Preparing…" });
    const requestId = ++prepareRequestRef.current;
    void prepareProfileMediaUpload(file)
      .then((prepared) => {
        if (prepareRequestRef.current !== requestId) return;
        setPendingFile(file);
        setPreparedUpload(prepared);
        setUploadMetadata({
          label: file.name.replace(/\.[^.]+$/, "").slice(0, 80),
          caption: "",
          altText: "",
          credit: "",
          creditUrl: "",
        });
        setUploadStatus(null);
      })
      .catch((error: unknown) => {
        if (prepareRequestRef.current !== requestId) return;
        setUploadStatus({
          kind: "error",
          message: error instanceof Error ? error.message : "Image could not be prepared for upload.",
        });
      })
      .finally(() => {
        onPreparationSettled?.();
        if (prepareRequestRef.current === requestId) setUploading(false);
      });
  };

  const publishUpload = async (event: FormEvent) => {
    event.preventDefault();
    if (!pendingFile || !preparedUpload || !selectedProfile) return;
    if (!uploadMetadata.label.trim()) {
      setUploadStatus({ kind: "error", message: "Title is required." });
      return;
    }
    setUploading(true);
    setUploadProgress(0);
    setUploadStatus({ kind: "progress", message: `Uploading ${pendingFile.name}…` });
    const requestId = ++uploadRequestRef.current;
    try {
      await actions.upload(
        selectedProfile.profileId,
        preparedUpload.file,
        uploadMetadata,
        setUploadProgress,
        pendingPlacement,
        pendingPlacement === "gallery" ? undefined : identityAsset?.assetId,
      );
      if (uploadRequestRef.current !== requestId) return;
      setUploadStatus({ kind: "success", message: "Published." });
      setPendingFile(null);
      setPendingPlacement("gallery");
      setPreparedUpload(null);
    } catch (error) {
      if (uploadRequestRef.current !== requestId) return;
      setUploadStatus({
        kind: "error",
        message: error instanceof Error ? error.message : "Upload failed. Try again.",
      });
    } finally {
      if (uploadRequestRef.current === requestId) setUploading(false);
    }
  };

  const replacementSettled = (profileId: string) => {
    setReplacingProfileId((current) => current === profileId ? null : current);
  };

  const replacedAsset = (profileId: string, assetId: string) => {
    if (selectedProfileIdRef.current !== profileId) return;
    setGalleryStatus({ kind: "success", message: "Replaced." });
    setFocusActiveAssetId(assetId);
  };

  const generateUpload = async () => {
    if (!pendingFile || !selectedProfile || uploadMetadata.altText.trim()) return;
    const requestId = ++generationRequestRef.current;
    setGeneratingUpload(true);
    setUploadStatus(null);
    try {
      const altText = await actions.generate(selectedProfile.profileId, pendingFile);
      if (generationRequestRef.current !== requestId) return;
      setUploadMetadata((current) => current.altText.trim() ? current : ({ ...current, altText }));
      setUploadStatus({ kind: "success", message: "Generated." });
    } catch (error) {
      if (generationRequestRef.current !== requestId) return;
      setUploadStatus({
        kind: "error",
        message: error instanceof Error ? error.message : "Generation failed. Try again.",
      });
    } finally {
      if (generationRequestRef.current === requestId) setGeneratingUpload(false);
    }
  };

  const runOperation = async (
    successMessage: string,
    action: () => Promise<void>,
    setStatus: (status: ActionStatus | null) => void,
  ) => {
    setOperationBusy(true);
    setStatus(null);
    try {
      await action();
      setStatus({ kind: "success", message: successMessage });
      return true;
    } catch (error) {
      setStatus({
        kind: "error",
        message: error instanceof Error ? error.message : "Change failed. Try again.",
      });
      return false;
    } finally {
      setOperationBusy(false);
    }
  };

  const cancelUpload = () => {
    generationRequestRef.current += 1;
    setPendingFile(null);
    setPendingPlacement("gallery");
    setPreparedUpload(null);
  };

  return {
    profile, selectedProfile, assets, actions, generationEnabled, renderImageSettings, workspaceBusy,
    upload: {
      uploading, generatingUpload, uploadProgress, pendingFile, pendingPlacement, uploadStatus,
      uploadMetadata, setUploadMetadata, chooseFile, publishUpload, generateUpload, cancelUpload,
    },
    gallery: {
      galleryStatus, setGalleryStatus, removedStatus, operationBusy, replacingProfileId,
      setReplacingProfileId, setFocusRestoreAssetId, runOperation, restoreAsset, replacementSettled, replacedAsset,
    },
  };
}

type EditorModel = ReturnType<typeof useMediaKitEditor>;

function placementLabel(placement: UploadPlacement) {
  if (placement === "gallery") return "Gallery image";
  return placement === "profile_image" ? "Profile image" : "Primary logo";
}

function UploadChoices({ profile, model }: { profile: MediaProfile; model: EditorModel }) {
  const { selectedProfile, assets: { identityPlacement, identityAsset } } = model;
  const { uploading, generatingUpload, pendingFile, pendingPlacement, chooseFile } = model.upload;
  const disabled = !selectedProfile || uploading || generatingUpload;
  const galleryDisabled = disabled || profile.activePublicAssetCount >= 12;
  const identityDisabled = disabled || (profile.activePublicAssetCount >= 12 && !identityAsset);
  const identityLabel = profile.profileType === "person" ? "Profile image" : "Primary logo";
  const busyLabel = pendingFile ? "Uploading…" : "Preparing…";
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
      <div>
        <p className="text-sm font-medium">Public assets</p>
        <p className="mt-1 text-sm text-muted">{profile.activePublicAssetCount} / 12</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Link className={buttonVariants({ variant: "secondary" })} href={`/${profile.slug}`}>
          View profile
        </Link>
        <label className={cn(buttonVariants({ variant: "primary" }), "cursor-pointer focus-within:ring-2 focus-within:ring-focus focus-within:ring-offset-2", galleryDisabled ? "pointer-events-none opacity-60" : "")}>
          <ImagePlus aria-hidden="true" className="mr-2 size-4" />
          {uploading && pendingPlacement === "gallery" ? busyLabel : "Add image"}
          <input accept=".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml" className="sr-only" disabled={galleryDisabled} onChange={(event) => chooseFile(event, "gallery")} type="file" />
        </label>
        <label className={cn(buttonVariants({ variant: "secondary" }), "cursor-pointer focus-within:ring-2 focus-within:ring-focus focus-within:ring-offset-2", identityDisabled ? "pointer-events-none opacity-60" : "")}>
          <CircleUserRound aria-hidden="true" className="mr-2 size-4" />
          {uploading && pendingPlacement === identityPlacement
            ? busyLabel
            : identityLabel}
          <input
            accept=".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml"
            aria-label={identityLabel}
            className="sr-only"
            disabled={identityDisabled}
            onChange={(event) => chooseFile(event, identityPlacement)}
            type="file"
          />
        </label>
      </div>
    </div>
  );
}

function UploadForm({ pendingFile, model }: { pendingFile: File; model: EditorModel }) {
  const { generationEnabled } = model;
  const {
    uploading, generatingUpload, uploadMetadata, setUploadMetadata, pendingPlacement,
    uploadStatus, publishUpload, generateUpload, cancelUpload,
  } = model.upload;
  return (
    <form className="mt-4 grid gap-4 border-t border-border pt-4" onSubmit={publishUpload}>
      {/* A local filename can carry anything the uploader's disk does.
          `maskAllInputs` covers the file input, not this rendered text. */}
      <p className="text-sm font-medium" data-ph-no-capture>
        {placementLabel(pendingPlacement)}: {pendingFile.name}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium">
          Title
          <input className={inputClass} maxLength={80} onChange={(event) => setUploadMetadata({ ...uploadMetadata, label: event.target.value })} required value={uploadMetadata.label} />
        </label>
        <label className="text-sm font-medium">
          Credit
          <input className={inputClass} maxLength={120} onChange={(event) => setUploadMetadata({ ...uploadMetadata, credit: event.target.value })} value={uploadMetadata.credit} />
        </label>
      </div>
      <label className="text-sm font-medium">
        Credit link
        <input className={inputClass} inputMode="url" maxLength={2048} onChange={(event) => setUploadMetadata({ ...uploadMetadata, creditUrl: event.target.value })} type="url" value={uploadMetadata.creditUrl} />
      </label>
      <div>
        <div className="flex items-center justify-between gap-3">
          <label className="text-sm font-medium" htmlFor="media-upload-alt">
            Accessibility description
          </label>
          {generationEnabled ? (
            <Button aria-label="Generate accessibility description for upload" disabled={uploading || generatingUpload || Boolean(uploadMetadata.altText.trim())} onClick={() => void generateUpload()} size="sm" type="button" variant="ghost">
              {generatingUpload ? "Generating…" : "Generate"}
            </Button>
          ) : null}
        </div>
        <textarea className={cn(inputClass, "min-h-20 resize-y")} disabled={generatingUpload} id="media-upload-alt" maxLength={180} onChange={(event) => setUploadMetadata({ ...uploadMetadata, altText: event.target.value })} value={uploadMetadata.altText} />
      </div>
      <label className="text-sm font-medium">
        Caption
        <textarea className={cn(inputClass, "min-h-20 resize-y")} maxLength={240} onChange={(event) => setUploadMetadata({ ...uploadMetadata, caption: event.target.value })} value={uploadMetadata.caption} />
      </label>
      <div className="flex gap-2">
        <Button disabled={uploading || generatingUpload} type="submit" variant="primary">Publish</Button>
          <Button disabled={uploading || generatingUpload} onClick={cancelUpload} type="button" variant="ghost">Cancel</Button>
      </div>
      <ActionStatusMessage status={uploadStatus} />
    </form>
  );
}

function MediaUploadCard({ profile, model }: { profile: MediaProfile; model: EditorModel }) {
  const { selectedProfile, renderImageSettings, workspaceBusy } = model;
  const { uploading, pendingFile, pendingPlacement, uploadProgress, uploadStatus } = model.upload;
  return (
    <Card padding="lg">
      <UploadChoices profile={profile} model={model} />
      {renderImageSettings?.(profile, workspaceBusy)}
      {uploading ? (
        <progress
          aria-label={`${placementLabel(pendingPlacement)} ${pendingFile ? "upload" : "preparation"} in progress`}
          className="mt-5 w-full"
          {...(pendingFile ? { max: 1, value: uploadProgress } : {})}
        />
      ) : null}
      {!pendingFile ? <ActionStatusMessage className="mt-3" status={uploadStatus} /> : null}
      {selectedProfile && pendingFile ? (
        <UploadForm pendingFile={pendingFile} model={model} />
      ) : null}
    </Card>
  );
}

export function MediaKitEditor(props: MediaKitProps) {
  const model = useMediaKitEditor(props);
  const { profile, actions, generationEnabled } = model;
  const { activeAssets, otherActiveAssets, deletedAssets } = model.assets;
  const {
    galleryStatus, setGalleryStatus, removedStatus, operationBusy, replacingProfileId,
    setReplacingProfileId, setFocusRestoreAssetId, runOperation, restoreAsset, replacementSettled, replacedAsset,
  } = model.gallery;
  if (!profile) {
    return (
      <Notice variant="dashed">
        No profiles
      </Notice>
    );
  }

  return (
    <div className="grid gap-8">
      <MediaUploadCard profile={profile} model={model} />

      {activeAssets.length > 0 ? (
        <section aria-labelledby="gallery-heading">
          <div className="mb-4 flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-end">
            <div>
              <h2 className="text-2xl font-semibold" id="gallery-heading">Public gallery</h2>
            </div>
            {activeAssets.some((asset) => asset.featured) ? (
              <Button className="whitespace-nowrap" disabled={operationBusy} onClick={() => void runOperation("Featured cleared.", () => actions.feature(profile.profileId, null), setGalleryStatus)} size="sm" type="button" variant="ghost">
                Clear featured
              </Button>
            ) : null}
          </div>
          <ActionStatusMessage className="mb-4" status={galleryStatus} />
          <ol className="grid gap-4" data-gallery={profile.profileId}>
            {activeAssets.map((asset, index) => (
              <AssetEditor
                actions={actions}
                asset={asset}
                count={activeAssets.length}
                generationEnabled={generationEnabled}
                index={index}
                key={asset.assetId}
                onRemoved={setFocusRestoreAssetId}
                onReplacementSettled={replacementSettled}
                onReplacementStarted={setReplacingProfileId}
                onReplaced={replacedAsset}
                operationBusy={operationBusy || replacingProfileId !== null}
                profileId={profile.profileId}
                runOperation={runOperation}
              />
            ))}
          </ol>
        </section>
      ) : (
        <Notice variant="dashed">
          No images
        </Notice>
      )}

      {otherActiveAssets.length > 0 ? (
        <section aria-labelledby="other-media-heading" className="border-t border-border pt-7">
          <h2 className="text-lg font-semibold" id="other-media-heading">Other profile media</h2>
          <ul className="mt-3 divide-y divide-border border-y border-border">
            {otherActiveAssets.map((asset) => (
              <OtherAsset
                actions={actions}
                asset={asset}
                key={asset.assetId}
                onRemoved={setFocusRestoreAssetId}
                operationBusy={operationBusy}
                profileId={profile.profileId}
                runOperation={runOperation}
              />
            ))}
          </ul>
        </section>
      ) : null}

      {deletedAssets.length > 0 ? (
        <section aria-labelledby="removed-heading" className="border-t border-border pt-7">
          <h2 className="text-lg font-semibold" id="removed-heading">Recently removed</h2>
          <ul className="mt-3 divide-y divide-border border-y border-border">
            {deletedAssets.map((asset) => (
              <li className="flex flex-wrap items-center justify-between gap-3 py-3" key={asset.assetId}>
                <span className="text-sm">{asset.label || "Untitled image"}</span>
                <Button
                  aria-label={`Restore ${asset.label || "Untitled image"}`}
                  disabled={operationBusy}
                  id={`restore-${asset.assetId}`}
                  onClick={() => void restoreAsset(asset.assetId)}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  <RotateCcw aria-hidden="true" className="mr-2 size-4" />
                  Restore
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <ActionStatusMessage status={removedStatus} />
    </div>
  );
}
