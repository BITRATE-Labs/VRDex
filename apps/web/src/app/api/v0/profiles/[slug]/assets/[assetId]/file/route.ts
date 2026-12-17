import { api } from "@convex-generated-api";
import { rejectBearerTokenQuery, rejectInvalidOrRateLimitedPublicApiRequest } from "@/lib/server/api-v0";
import { convexHttpClient } from "@/lib/server/convex-http";
import { getProfileAssetObject, isProfileAssetStorageConfigured } from "@/lib/server/profile-asset-storage";

import { createNowPlayingArtworkService } from "@/lib/server/now-playing-artwork";

const artworkService = createNowPlayingArtworkService({
  async authorize(input) {
    const asset = await convexHttpClient().query(api.profileAssets.getPublicAssetForStorage, { slug: input.profileId, assetId: input.assetId });
    return asset?.nowPlayingEligible ? asset : null;
  },
  read: getProfileAssetObject,
});

export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{
    slug: string;
    assetId: string;
  }>;
};

function extensionForMimeType(mimeType: string, originalFileName?: string): string {
  const originalExtension = originalFileName?.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (
    (mimeType === "image/jpeg" && (originalExtension === "jpg" || originalExtension === "jpeg")) ||
    (mimeType === "image/png" && originalExtension === "png") ||
    (mimeType === "image/webp" && originalExtension === "webp") ||
    (mimeType === "image/svg+xml" && originalExtension === "svg")
  ) {
    return originalExtension;
  }
  if (mimeType === "image/svg+xml") {
    return "svg";
  }

  return mimeType.split("/")[1] ?? "bin";
}

function safeFileName(value: string, fallback = "profile-asset"): string {
  return value.trim().replace(/[^a-zA-Z0-9._ -]+/g, "-").replace(/^-+|-+$/g, "") || fallback;
}

async function brandedArtwork(slug: string, assetId: string, url: URL) {
  const artwork = await artworkService.get({
    profileId: slug,
    assetId,
    revision: url.searchParams.get("revision") ?? "",
    brandVersion: url.searchParams.get("brand") ?? "",
  });
  if (!artwork)
    return Response.json(
      { error: "Asset not found." },
      { status: 404, headers: { "cache-control": "private, no-store" } },
    );
  return new Response(new Uint8Array(artwork.body), {
    headers: {
      "cache-control": "private, max-age=31536000, immutable",
      "content-type": "image/png",
      "content-length": String(artwork.body.length),
      "x-content-type-options": "nosniff",
    },
  });
}

function assetFileName(
  asset: { originalFileName?: string; label?: string; displayName: string },
  mimeType: string,
  download: boolean,
) {
  let baseName = safeFileName(
    asset.originalFileName ?? asset.label ?? `${asset.displayName} media`,
  ).replace(/\.[a-z0-9]+$/i, "");
  const uuidName = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (download && asset.originalFileName && uuidName.test(baseName) && asset.label) {
    const label = safeFileName(asset.label.trim().replace(/\.(?:jpe?g|png|webp|svg)$/i, ""), "");
    if (/[a-z0-9]/i.test(label) && !uuidName.test(label)) baseName = label.replace(/ +/g, "_");
  }
  return `${baseName}.${extensionForMimeType(mimeType, asset.originalFileName)}`;
}

function assetRendition(
  asset: {
    storageKey: string;
    mimeType: string;
    downloadStorageKey?: string;
    downloadMimeType?: string;
  },
  download: boolean,
) {
  if (!download) return { storageKey: asset.storageKey, mimeType: asset.mimeType };
  return {
    storageKey: asset.downloadStorageKey ?? asset.storageKey,
    mimeType: asset.downloadMimeType ?? asset.mimeType,
  };
}

function publicAssetHeaders(
  fileName: string,
  mimeType: string,
  download: boolean,
  contentLength: number,
) {
  return {
    "cache-control": "private, no-store",
    "content-disposition": `${download ? "attachment" : "inline"}; filename="${fileName}"`,
    "content-length": String(contentLength),
    "content-security-policy":
      "sandbox; default-src 'none'; img-src 'none'; script-src 'none'; object-src 'none'",
    "content-type": mimeType,
    "x-content-type-options": "nosniff",
  };
}

export async function GET(request: Request, context: RouteContext) {
  const rejected = rejectBearerTokenQuery(request);
  if (rejected !== null) {
    return rejected;
  }

  const rejectedBearerToken = await rejectInvalidOrRateLimitedPublicApiRequest(request, {
    routeClass: "profile_asset_file",
  });
  if (rejectedBearerToken !== null) {
    return rejectedBearerToken;
  }

  if (!isProfileAssetStorageConfigured()) {
    return Response.json({ error: "Profile asset storage is not configured." }, { status: 501 });
  }

  const { slug, assetId } = await context.params;
  const url = new URL(request.url);
  if (url.searchParams.has("brand") || url.searchParams.has("revision")) {
    return brandedArtwork(slug, assetId, url);
  }
  const asset = await convexHttpClient().query(api.profileAssets.getPublicAssetForStorage, {
    slug,
    assetId,
  });

  if (asset === null) {
    return Response.json({ error: "Asset not found." }, { status: 404 });
  }

  const download = url.searchParams.get("download") === "1";
  const { storageKey, mimeType } = assetRendition(asset, download);
  const object = await getProfileAssetObject(storageKey);

  if (object === null) {
    return Response.json({ error: "Stored asset not found." }, { status: 404 });
  }

  const fileName = assetFileName(asset, mimeType, download);
  const body = object.body.buffer.slice(
    object.body.byteOffset,
    object.body.byteOffset + object.body.byteLength,
  ) as ArrayBuffer;

  const contentLength = object.contentLength ?? object.body.byteLength;
  return new Response(body, {
    headers: publicAssetHeaders(fileName, mimeType, download, contentLength),
  });
}
