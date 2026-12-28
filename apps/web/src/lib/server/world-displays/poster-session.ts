import type { FunctionArgs } from "convex/server";
import { ConvexError } from "convex/values";
import { api, internal } from "../../../../../../convex/_generated/api";
import { convexAdminHttpClient, convexHttpClient } from "../convex-http";
import { displayImageTypes, displayUploadBytes } from "../../world-display-upload";
import { PosterInputError, readStoredPoster, storePoster } from "./poster-storage";
import { sha256 } from "./release";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const error = (status: number) => new Response(null, { status, headers });
type Reserve = FunctionArgs<typeof api.worldDisplayPosters.reserve>;
type PosterId = FunctionArgs<typeof api.worldDisplayPosters.preview>["posterId"];
const identifier = /^[a-zA-Z0-9_-]{1,128}$/;

async function session() {
  const { convexAuthToken } = await import("../auth");
  const token = await convexAuthToken();
  if (!token) return null;
  const client = convexHttpClient();
  client.setAuth(token);
  return {
    reserve: (args: Reserve) => client.mutation(api.worldDisplayPosters.reserve, args),
    preview: (posterId: PosterId) => client.query(api.worldDisplayPosters.preview, { posterId }),
  };
}

async function readInput(request: Request, limit: number) {
  if (!request.body || Number(request.headers.get("content-length")) > limit) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function reservationInput(url: URL): Reserve | null {
  const id = url.searchParams.get("channelId") ?? "";
  const version = Number(url.searchParams.get("version"));
  if (!identifier.test(id) || !Number.isSafeInteger(version) || version < 1) return null;
  return { channelId: id as Reserve["channelId"], expectedVersion: version };
}

function selectedEvent(body: Buffer): Reserve["event"] | null {
  try {
    const event = JSON.parse(body.toString());
    if (typeof event.id !== "string" || !identifier.test(event.id) || typeof event.url !== "string")
      return null;
    // Convex checks the URL against the live selection. Only its returned
    // source can reach the website's bounded import path.
    return { id: event.id, url: event.url };
  } catch {
    return null;
  }
}

function reservationFailure(cause: unknown) {
  if (cause instanceof ConvexError) {
    switch (cause.data) {
      case "Poster upload limit":
        return error(429);
      case "Display access denied":
        return error(403);
      case "Display changed":
        return error(412);
      case "Unavailable poster":
        return error(409);
    }
  }
  return error(503);
}

export function displayPosterHandlers(deps = {
  session, store: storePoster, read: readStoredPoster,
  complete: (args: FunctionArgs<typeof internal.worldDisplayPosters.complete>) =>
    convexAdminHttpClient().mutation(internal.worldDisplayPosters.complete, args),
}) {
  async function completePoster(
    client: NonNullable<Awaited<ReturnType<typeof session>>>,
    reservation: Awaited<ReturnType<typeof client.reserve>>,
    fromEvent: boolean,
    body: Buffer,
    mimeType: string,
  ) {
    try {
      const stored = await deps.store(reservation, fromEvent ? null : { body, mimeType });
      if (!(await deps.complete(stored))) return error(409);
      const current = await client.preview(stored.posterId);
      if (current?.sha256 !== stored.sha256) return error(409);
      return Response.json(
        {
          id: stored.posterId,
          title: reservation.source?.title ?? "Upload",
          url: `/api/account/world-displays/posters/${stored.posterId}`,
        },
        { headers },
      );
    } catch (cause) {
      if (cause instanceof PosterInputError) return error(fromEvent ? 409 : 422);
      return error(503);
    }
  }

  return {
    async upload(request: Request) {
      const url = new URL(request.url);
      if (request.headers.get("origin") !== url.origin) return error(403);
      const client = await deps.session();
      if (!client) return error(401);
      const input = reservationInput(url);
      if (!input) return error(400);
      const mimeType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ?? "";
      const fromEvent = mimeType === "application/json";
      if (!fromEvent && !displayImageTypes.includes(mimeType)) return error(415);
      const body = await readInput(request, fromEvent ? 16_384 : displayUploadBytes);
      if (!body) return error(413);
      if (fromEvent) {
        const event = selectedEvent(body);
        if (!event) return error(400);
        input.event = event;
      }
      const reservation = await client.reserve(input).catch(reservationFailure);
      if (reservation instanceof Response) return reservation;
      return completePoster(client, reservation, fromEvent, body, mimeType);
    },
    async preview(id: string) {
      if (!identifier.test(id)) return error(404);
      const client = await deps.session();
      if (!client) return error(401);
      const poster = await client.preview(id as PosterId).catch(() => null);
      if (!poster) return error(404);
      const bytes = await deps.read(id);
      if (!bytes || sha256(bytes) !== poster.sha256) return error(404);
      return new Response(new Uint8Array(bytes), { headers: { ...headers, "Content-Type": "image/webp" } });
    },
  };
}
