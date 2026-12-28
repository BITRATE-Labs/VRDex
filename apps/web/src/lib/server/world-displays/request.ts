import { api } from "@convex-generated-api";
import { rejectBearerTokenQuery, rejectInvalidOrRateLimitedPublicApiRequest } from "@/lib/server/api-v0";
import { convexHttpClient } from "@/lib/server/convex-http";
import { readEventArtwork } from "@/lib/server/event-intake-api";
import { readStoredPoster } from "./poster-storage";
import { RecentMirrorPngs, serveDisplay, type DirectoryReads, type MirrorDigests } from "@/lib/server/world-displays/serve";

const pendingDirectories: DirectoryReads = new Map();
const mirrorDigests: MirrorDigests = new Map();
const recentPngs = new RecentMirrorPngs();

export type DisplayRequest = { params: Promise<{ display: string; file: string }> };

export async function readDisplay(request: Request, context: DisplayRequest, mirror: boolean) {
  const rejected = rejectBearerTokenQuery(request) ?? await rejectInvalidOrRateLimitedPublicApiRequest(request);
  if (rejected) return rejected;
  const { display, file } = await context.params;
  const client = convexHttpClient();
  return serveDisplay(request, display, mirror ? ["pages", file] : [file], {
    pendingDirectories, mirrorDigests, recentPngs,
    observed: args => client.query(api.worldDisplays.publicObservation, args),
    slots: args => client.query(api.worldDisplays.publicSlots, args),
    channel: args => client.query(api.worldDisplays.publicChannel, args),
    read: async ({ eventId, artworkId }) => {
      if (!eventId) return readStoredPoster(artworkId);
      const response = await readEventArtwork(eventId, artworkId);
      return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
    },
  });
}
