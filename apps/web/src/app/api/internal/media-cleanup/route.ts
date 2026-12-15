import { timingSafeEqual } from "node:crypto";
import { internal } from "@convex-generated-api";
import { posterKey } from "@/lib/server/world-displays/poster-storage";
import { optionalConvexAdminHttpClient } from "@/lib/server/convex-http";
import {
  deleteProfileAssetObjects,
  isProfileAssetStorageConfigured,
} from "@/lib/server/profile-asset-storage";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const expected = process.env.VRDEX_MEDIA_CLEANUP_TOKEN;
  const actual = request.headers.get("authorization");
  const expectedBytes = Buffer.from(`Bearer ${expected ?? ""}`);
  const actualBytes = Buffer.from(actual ?? "");
  if (
    !expected ||
    expectedBytes.length !== actualBytes.length ||
    !timingSafeEqual(expectedBytes, actualBytes)
  )
    return new Response(null, { status: 401 });
  const admin = optionalConvexAdminHttpClient();
  if (!admin || !isProfileAssetStorageConfigured())
    return new Response(null, { status: 503 });
  // No request body or client-selected keys. The worker obtains exact leased obligations.
  const sources = await admin.mutation(internal.eventIntakeSources.claimExpiredSources, {});
  for (const row of sources) {
    try {
      await deleteProfileAssetObjects(row.storageKeys);
      await admin.mutation(internal.eventIntakeSources.confirmSourceDeletion, { posterAssetId: row.posterAssetId, token: row.token });
    } catch { /* Keep the deletion obligation for retry. */ }
  }
  const artwork = await admin.mutation(internal.eventIntakeSources.claimAbandonedArtwork, {});
  for (const row of artwork) {
    try {
      await deleteProfileAssetObjects(row.storageKeys);
      await admin.mutation(internal.eventIntakeSources.confirmArtworkDeletion, { artworkAssetId: row.artworkAssetId, token: row.token });
    } catch { /* Keep the deletion obligation for retry. */ }
  }
  const work = await admin.mutation(internal.contributionCleanup.claim, {});
  const uploads = [];
  const proposals = [];
  for (const row of work.uploads) {
    try {
      await deleteProfileAssetObjects(row.keys);
      uploads.push({ reservationId: row.reservationId, token: row.token });
    } catch {
      /* Durable retry. */
    }
  }
  for (const row of work.proposals) {
    try {
      await deleteProfileAssetObjects(row.storageKeys);
      proposals.push({
        submissionId: row.submissionId,
        cleanupToken: row.cleanupToken,
      });
    } catch {
      /* Durable retry. */
    }
  }
  await admin.mutation(internal.contributionCleanup.confirm, {
    uploads,
    proposals,
  });
  const posters = await admin.mutation(internal.worldDisplayPosters.claimExpired, {});
  if (posters.length) {
    // The retired IDs can never be selected again. A partial batch is safe to retry.
    await deleteProfileAssetObjects(posters.map(posterKey));
    await admin.mutation(internal.worldDisplayPosters.confirmDeletion, { posterIds: posters });
  }
  return Response.json(
    { deleted: uploads.length + proposals.length + posters.length },
    { headers: { "cache-control": "no-store" } },
  );
}
