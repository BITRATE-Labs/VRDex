"use client";

import { useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useState } from "react";
import { api } from "@convex-generated-api";
import type { Id } from "../../../../../../convex/_generated/dataModel";
import { Notice } from "@/components/ui/notice";
import { profileMediaMimeType } from "@/lib/profile-media-kit";
import {
  createProfileMediaAccessibilityPreview,
  prepareProfileMediaMultipartFallback,
} from "./prepare-profile-media-upload";
import {
  type MediaAsset,
  type MediaProfile,
  type UploadPlacement,
  type EditorActions,
  type ActionStatus,
} from "./media-kit-types";
import { inputClass, ActionStatusMessage } from "./media-kit-assets";
import { MediaKitEditor } from "./media-kit-editor";

function uploadDirectFile(
  target: { url: string; fields: Record<string, string> },
  file: File,
  onProgress: (value: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", target.url);
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) {
        onProgress(1);
        resolve();
      } else {
        reject(new Error("Upload failed. Try again."));
      }
    });
    request.addEventListener("error", () => reject(new Error("Upload failed. Try again.")));
    request.addEventListener("abort", () => reject(new Error("Upload canceled.")));
    const form = new FormData();
    for (const [name, value] of Object.entries(target.fields)) form.set(name, value);
    form.set("file", file);
    request.send(form);
  });
}

async function generatedAccessibilityDescription(profileId: string, source: File | MediaAsset) {
  let file: File;
  if (source instanceof File) {
    file = source;
  } else {
    if (!source.imageUrl) throw new Error("Image preview is unavailable.");
    const response = await fetch(source.imageUrl);
    if (!response.ok) throw new Error("Image preview is unavailable.");
    const blob = await response.blob();
    file = new File([blob], "profile-media", { type: blob.type });
  }
  const imageDataUrl = await createProfileMediaAccessibilityPreview(file);
  const response = await fetch(
    `/api/account/media-kit/${encodeURIComponent(profileId)}/accessibility-description`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ imageDataUrl, requestId: crypto.randomUUID() }),
    },
  );
  const body = await response.json().catch(() => null) as {
    description?: string;
    error?: string;
  } | null;
  if (!response.ok || !body?.description) {
    throw new Error(body?.error || "Generation failed. Try again.");
  }
  return body.description;
}

async function uploadToDirectTarget(
  url: string,
  intent: { uploadTokenHeader: string; uploadToken: string },
  uploadFile: File,
  onProgress: (value: number) => void,
) {
  const targetResponse = await fetch(url, {
    method: "POST",
    headers: { [intent.uploadTokenHeader]: intent.uploadToken },
  });
  const target = await targetResponse.json().catch(() => null) as {
    url?: string;
    fields?: Record<string, string>;
    error?: string;
  } | null;
  if (!targetResponse.ok || !target?.url || !target.fields) {
    throw new Error(target?.error || "Upload failed. Try again.");
  }
  await uploadDirectFile(
    { url: target.url, fields: target.fields },
    uploadFile,
    onProgress,
  );
}

const demoProfiles: MediaProfile[] = [
  {
    profileId: "demo-profile",
    profileType: "person",
    slug: "playwright-dj-aurora",
    displayName: "DJ Aurora",
    activePublicAssetCount: 4,
    assets: [
    {
      assetId: "aurora-primary",
      state: "active",
      label: "Aurora press portrait",
      caption: "Warm-room portrait for lineups and editorial coverage.",
      altText: "DJ Aurora framed by violet light and a warm orange glow.",
      credit: "Artwork by Afterglow Studio",
      creditUrl: "https://example.invalid/afterglow-studio",
      mimeType: "image/webp",
      byteSize: 92_000,
      downloadMimeType: "image/png",
      downloadByteSize: 428_000,
      sourcePreserved: true,
      width: 1600,
      height: 1200,
      gallery: true,
      featured: true,
      profileImage: false,
      primaryLogo: false,
      imageUrl: "/api/e2e/fixture-assets/fixture-aurora-profile-image",
      downloadUrl: "/api/e2e/fixture-assets/fixture-aurora-profile-image?download=1",
    },
    {
      assetId: "aurora-logo",
      state: "active",
      label: "Aurora wordmark",
      caption: "Primary landscape mark on a dark background.",
      mimeType: "image/svg+xml",
      byteSize: 86_000,
      downloadMimeType: "image/svg+xml",
      downloadByteSize: 86_000,
      sourcePreserved: true,
      width: 1200,
      height: 675,
      gallery: true,
      featured: false,
      profileImage: false,
      primaryLogo: false,
      imageUrl: "/api/e2e/fixture-assets/fixture-aurora-primary-logo",
      downloadUrl: "/api/e2e/fixture-assets/fixture-aurora-primary-logo?download=1",
    },
    {
      assetId: "aurora-avatar",
      state: "active",
      label: "Old square mark",
      altText: "AURORA wordmark in white over violet and cyan light.",
      mimeType: "image/png",
      byteSize: 210_000,
      sourcePreserved: false,
      width: 800,
      height: 800,
      gallery: false,
      featured: false,
      profileImage: true,
      primaryLogo: false,
      imageUrl: "/api/e2e/fixture-assets/fixture-aurora-alt-logo",
      downloadUrl: "/api/e2e/fixture-assets/fixture-aurora-alt-logo?download=1",
    },
    {
      assetId: "aurora-banner",
      state: "active",
      label: "Legacy banner",
      altText: "AURORA wordmark in white over violet and cyan light.",
      mimeType: "image/webp",
      byteSize: 180_000,
      sourcePreserved: false,
      width: 1200,
      height: 675,
      gallery: false,
      featured: false,
      profileImage: false,
      primaryLogo: false,
      imageUrl: "/api/e2e/fixture-assets/fixture-aurora-primary-logo",
      downloadUrl: "/api/e2e/fixture-assets/fixture-aurora-primary-logo?download=1",
    },
    {
      assetId: "aurora-removed",
      state: "deleted",
      label: "Old square mark",
      mimeType: "image/png",
      byteSize: 210_000,
      gallery: true,
      featured: false,
      profileImage: false,
      primaryLogo: false,
    },
    {
      assetId: "aurora-removed-banner",
      state: "deleted",
      label: "Removed banner",
      mimeType: "image/webp",
      byteSize: 180_000,
      gallery: false,
      featured: false,
      profileImage: false,
      primaryLogo: false,
    },
    ],
  },
  {
    profileId: "demo-community",
    profileType: "community",
    slug: "playwright-night-shift",
    displayName: "Night Shift",
    activePublicAssetCount: 12,
    assets: [{
      assetId: "night-shift-primary-logo",
      state: "active",
      label: "Night Shift logo",
      mimeType: "image/png",
      byteSize: 210_000,
      sourcePreserved: true,
      width: 800,
      height: 800,
      gallery: false,
      featured: false,
      profileImage: false,
      primaryLogo: true,
      imageUrl: "/api/e2e/fixture-assets/fixture-aurora-alt-logo",
      downloadUrl: "/api/e2e/fixture-assets/fixture-aurora-alt-logo?download=1",
    }],
  },
];

function DemoMediaKitPanel({ initialProfileSlug }: { initialProfileSlug?: string }) {
  const [profiles, setProfiles] = useState(demoProfiles);
  useEffect(() => {
    const toggleProfile = (event: Event) => {
      const { profileId, present } = (event as CustomEvent<{ profileId: string; present: boolean }>).detail;
      setProfiles((items) => {
        if (!present) return items.filter((profile) => profile.profileId !== profileId);
        if (items.some((profile) => profile.profileId === profileId)) return items;
        const fixture = demoProfiles.find((profile) => profile.profileId === profileId);
        return fixture ? [...items, fixture] : items;
      });
    };
    window.addEventListener("vrdex:toggle-media-profile", toggleProfile);
    return () => window.removeEventListener("vrdex:toggle-media-profile", toggleProfile);
  }, []);
  const actions = useMemo<EditorActions>(() => ({
    upload: async (_profileId, file, _metadata, onProgress, placement, replacesAssetId) => {
      onProgress(0.5);
      const bitmap = file.name.endsWith(".webp") ? await createImageBitmap(file) : null;
      window.dispatchEvent(new CustomEvent("vrdex:media-upload-attempt", {
        detail: {
          name: file.name,
          type: file.type,
          size: file.size,
          placement,
          replacesAssetId,
          ...(bitmap ? { width: bitmap.width, height: bitmap.height } : {}),
        },
      }));
      bitmap?.close();
      if (file.name === "slow.png") {
        await new Promise((resolve) => setTimeout(resolve, 500));
        window.dispatchEvent(new Event("vrdex:media-upload-settled"));
      }
      throw new Error("Synthetic preview storage does not accept new files.");
    },
    generate: async () => {
      if ((window as typeof window & { vrdexGenerationFailure?: boolean }).vrdexGenerationFailure) {
        throw new Error("Generation failed. Try again.");
      }
      if ((window as typeof window & { vrdexGenerationSlow?: boolean }).vrdexGenerationSlow) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        window.dispatchEvent(new Event("vrdex:media-generation-settled"));
      }
      return "A performer stands in violet and orange light.";
    },
    replace: async (profileId, asset, file, _position, onProgress) => {
      onProgress(0.5);
      if (file.name === "successful-replacement.png" || file.name === "slow-replacement.png") {
        if (file.name === "slow-replacement.png") {
          await new Promise((resolve) => setTimeout(resolve, 500));
          window.dispatchEvent(new Event("vrdex:media-replacement-settled"));
        }
        const replacementAssetId = `${asset.assetId}-replacement`;
        setProfiles((items) => items.map((profile) => profile.profileId === profileId
          ? {
              ...profile,
              assets: profile.assets.map((current) =>
                current.assetId === asset.assetId
                  ? { ...current, assetId: replacementAssetId }
                  : current,
              ),
            }
          : profile));
        return replacementAssetId;
      }
      throw new Error("Synthetic preview storage does not accept new files.");
    },
    saveMetadata: async (profileId, updated) => {
      setProfiles((items) => items.map((profile) => profile.profileId === profileId
        ? { ...profile, assets: profile.assets.map((asset) => asset.assetId === updated.assetId ? updated : asset) }
        : profile));
    },
    reorder: async (profileId, assetIds) => {
      setProfiles((items) => items.map((profile) => {
        if (profile.profileId !== profileId) return profile;
        const active = assetIds.map((assetId) => profile.assets.find((asset) => asset.assetId === assetId)!).filter(Boolean);
        return { ...profile, assets: [...active, ...profile.assets.filter((asset) => asset.state === "deleted")] };
      }));
    },
    feature: async (profileId, assetId) => {
      setProfiles((items) => items.map((profile) => profile.profileId === profileId
        ? { ...profile, assets: profile.assets.map((asset) => ({ ...asset, featured: asset.assetId === assetId })) }
        : profile));
    },
    setDeleted: async (profileId, assetId, deleted) => {
      setProfiles((items) => items.map((profile) => profile.profileId === profileId
        ? { ...profile, assets: profile.assets.map((asset) => asset.assetId === assetId ? { ...asset, state: deleted ? "deleted" : "active", featured: deleted ? false : asset.featured } : asset) }
        : profile));
    },
  }), []);
  return (
    <MediaKitEditor
      actions={actions}
      generationEnabled
      initialProfiles={profiles}
      initialProfileSlug={initialProfileSlug}
      onPreparationSettled={() => window.dispatchEvent(new Event("vrdex:media-preparation-settled"))}
    />
  );
}

function ProfileImageSettings({ slug, busy }: { slug: string; busy: boolean }) {
  const settings = useQuery(api.profileImageFallback.getSettings, { slug });
  const updateSettings = useMutation(api.profileImageFallback.updateSettings);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<ActionStatus | null>(null);

  if (!settings) return null;

  const save = async (changes: {
    disabled?: boolean;
    vrchatGroupKey?: string;
    discordGuildKey?: string;
  }) => {
    setSaving(true);
    setStatus(null);
    try {
      await updateSettings({
        slug,
        disabled: settings.disabled,
        vrchatGroupKey: settings.vrchatGroupKey,
        discordGuildKey: settings.discordGuildKey,
        ...changes,
      });
      setStatus({ kind: "success", message: "Saved." });
    } catch (error) {
      setStatus({ kind: "error", message: error instanceof Error ? error.message : "Save failed." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <fieldset className="mt-6 border-t border-border pt-5" disabled={busy || saving}>
      <legend className="sr-only">Fallback image</legend>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="text-sm font-medium">
          Fallback image
          <select className={inputClass} onChange={(event) => void save({ disabled: event.target.value === "none" })} value={settings.disabled ? "none" : "automatic"}>
            <option value="automatic">Automatic</option>
            <option value="none">No image</option>
          </select>
        </label>
        {settings.profileType === "community" ? ([
          { kind: "vrchat_group", label: "VRChat group", field: "vrchatGroupKey" },
          { kind: "discord_guild", label: "Discord", field: "discordGuildKey" },
        ] as const).map(({ kind, label, field }) => {
          const sources = settings.sources.filter((source) => source.kind === kind);
          if (sources.length === 0) return null;
          return (
            <label className="text-sm font-medium" key={kind}>
              {label}
              <select className={inputClass} disabled={settings.disabled} onChange={(event) => void save({ [field]: event.target.value || undefined })} value={settings[field] ?? ""}>
                <option value="">Automatic</option>
                {sources.map((source) => <option key={source.key} value={source.key}>{source.label}</option>)}
              </select>
            </label>
          );
        }) : null}
      </div>
      <ActionStatusMessage className="mt-3" status={status} />
    </fieldset>
  );
}

function ConnectedMediaKitPanel({
  generationEnabled,
  initialProfileSlug,
}: {
  generationEnabled: boolean;
  initialProfileSlug?: string;
}) {
  const profiles = useQuery(api.profileAssets.listOwnedMediaKitProfiles);
  const createUploadIntent = useMutation(api.profileAssets.createUploadIntentForOwnedProfile);
  const cancelUploadIntent = useMutation(api.profileAssets.cancelOwnedUploadIntent);
  const updateMetadata = useMutation(api.profileAssets.updateOwnedAssetMetadata);
  const reorderGallery = useMutation(api.profileAssets.reorderOwnedGallery);
  const setFeatured = useMutation(api.profileAssets.setOwnedFeaturedAsset);
  const setDeleted = useMutation(api.profileAssets.setOwnedAssetDeleted);

  const uploadAsset = async (
    profileId: string,
    file: File,
    metadata: Pick<MediaAsset, "label" | "caption" | "altText" | "credit" | "creditUrl">,
    onProgress: (value: number) => void,
    placements: UploadPlacement[] = ["gallery"],
    position?: number,
    replacesAssetId?: string,
  ) => {
    const createIntent = (uploadFile: File) => createUploadIntent({
      profileId: profileId as Id<"profiles">,
      originalFileName: uploadFile.name,
      mimeType:
        profileMediaMimeType(uploadFile.type, uploadFile.name) ??
        uploadFile.type,
      byteSize: uploadFile.size,
      label: metadata.label,
      caption: metadata.caption,
      altText: metadata.altText,
      credit: metadata.credit,
      creditUrl: metadata.creditUrl,
      placements,
      position,
      ...(replacesAssetId !== undefined
        ? { replacesAssetId: replacesAssetId as Id<"profileAssets"> }
        : {}),
    });
    let uploadFile = file;
    let intent = await createIntent(uploadFile);
    try {
      if (!intent.directUploadUrl && uploadFile.size > 4 * 1024 * 1024) {
        await cancelUploadIntent({
          intentId: intent.intentId,
          uploadToken: intent.uploadToken,
        });
        uploadFile = (await prepareProfileMediaMultipartFallback(uploadFile)).file;
        intent = await createIntent(uploadFile);
      }
      if (intent.directUploadUrl) {
        await uploadToDirectTarget(intent.directUploadUrl, intent, uploadFile, onProgress);
      }
      const response = await fetch(intent.uploadUrl, {
        method: "POST",
        headers: { [intent.uploadTokenHeader]: intent.uploadToken },
        ...(!intent.directUploadUrl
          ? (() => {
              const data = new FormData();
              data.set("file", uploadFile);
              return { body: data };
            })()
          : {}),
      });
      const body = await response.json().catch(() => null) as {
        assetIds?: string[];
        error?: string;
      } | null;
      if (!response.ok) {
        throw new Error(body?.error || "Upload failed. Try again.");
      }
      return body?.assetIds?.[0];
    } catch (error) {
      await cancelUploadIntent({
        intentId: intent.intentId,
        uploadToken: intent.uploadToken,
      }).catch(() => false);
      throw error;
    }
  };

  if (profiles === undefined) return <p aria-busy="true" className="text-sm text-muted" role="status">Loading media kit…</p>;
  if (profiles === null) return <Notice variant="warning">Sign in to manage profile media.</Notice>;

  const actions: EditorActions = {
    upload: async (profileId, file, metadata, onProgress, placement, replacesAssetId) => {
      await uploadAsset(profileId, file, metadata, onProgress, [placement], undefined, replacesAssetId);
    },
    replace: async (profileId, asset, file, position, onProgress) => {
      const replacementAssetId = await uploadAsset(
        profileId,
        file,
        {
          label: asset.label,
          caption: asset.caption,
          altText: asset.altText,
          credit: asset.credit,
          creditUrl: asset.creditUrl,
        },
        onProgress,
        [],
        position,
        asset.assetId,
      );
      if (!replacementAssetId) {
        throw new Error("Replace failed. Try again.");
      }
      return replacementAssetId;
    },
    saveMetadata: async (profileId, asset) => {
      await updateMetadata({
        profileId: profileId as Id<"profiles">,
        assetId: asset.assetId as Id<"profileAssets">,
        label: asset.label,
        caption: asset.caption,
        altText: asset.altText,
        credit: asset.credit,
        creditUrl: asset.creditUrl,
      });
    },
    generate: generatedAccessibilityDescription,
    reorder: async (profileId, assetIds) => {
      await reorderGallery({
        profileId: profileId as Id<"profiles">,
        assetIds: assetIds as Id<"profileAssets">[],
      });
    },
    feature: async (profileId, assetId) => {
      await setFeatured({
        profileId: profileId as Id<"profiles">,
        assetId: assetId as Id<"profileAssets"> | null,
      });
    },
    setDeleted: async (profileId, assetId, deleted) => {
      await setDeleted({
        profileId: profileId as Id<"profiles">,
        assetId: assetId as Id<"profileAssets">,
        deleted,
      });
    },
  };

  return (
    <MediaKitEditor
      actions={actions}
      generationEnabled={generationEnabled}
      initialProfiles={profiles as MediaProfile[]}
      initialProfileSlug={initialProfileSlug}
      renderImageSettings={(profile, busy) => <ProfileImageSettings busy={busy} key={profile.slug} slug={profile.slug} />}
    />
  );
}

export function MediaKitPanel({
  demoMode,
  generationEnabled,
  initialProfileSlug,
}: {
  demoMode: boolean;
  generationEnabled: boolean;
  initialProfileSlug?: string;
}) {
  return demoMode ? (
    <DemoMediaKitPanel initialProfileSlug={initialProfileSlug} />
  ) : (
    <ConnectedMediaKitPanel generationEnabled={generationEnabled} initialProfileSlug={initialProfileSlug} />
  );
}
