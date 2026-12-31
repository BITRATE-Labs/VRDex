import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { RenditionSnapshot, Segment } from "@vrdex/media-relay";
import { renderPlaylist } from "@vrdex/media-relay/gateway/playlist";
import { fixture, source, until } from "../../../../packages/media-relay/tests/packager-fixture";

/** Capture real relay output before the rolling packager prunes its early segments. */
export async function meteredLineup(page: Page) {
  const input = await fixture("libx264", null, false, undefined, "aac", {
    audioLevels: true,
    audioSource: "sine=frequency=440:sample_rate=48000,volume=0:enable='lt(t,4)'",
  });
  const media = new Map<string, Buffer>();
  const segments = { audio: new Map<number, Segment>(), video: new Map<number, Segment>() };
  const latest = new Map<string, RenditionSnapshot>();
  const origin = "https://fixture.invalid";
  let failure: string | undefined;
  let worker: Awaited<ReturnType<typeof input.start>> | undefined;
  try {
    worker = await input.start({
      source, epoch: 1, directory: input.directory, signal: new AbortController().signal,
      onFailure(error) { failure = error.message; },
      async onSnapshot(snapshot) {
        const mode = snapshot.rendition;
        latest.set(mode, snapshot);
        for (const segment of snapshot.segments) {
          if (!segment.audioLevels || segments[mode].has(segment.sequence)) continue;
          media.set(segment.objectKey, await readFile(join(input.directory, segment.objectKey)));
          segments[mode].set(segment.sequence, segment);
        }
      },
    });
    await until(() => !!failure || (segments.video.size >= 3 && segments.audio.size >= 7));
    if (failure) throw Error(failure);
    if (input.counts().acquisitions !== 1) throw Error("Unexpected extra source acquisition");
  } finally {
    await worker?.stop();
    await input.close();
  }
  const playlists = new Map<string, string>();
  for (const [mode, snapshot] of latest) {
    const rows = Array.from(segments[snapshot.rendition].values()).sort((a, b) => a.sequence - b.sequence);
    const manifest = renderPlaylist({ ...snapshot, segments: rows, sequence: rows[0].sequence },
      ({ objectKey }) => `${origin}/native-lineup-fixture/${objectKey}`, Date.now() + 60_000);
    playlists.set(`${mode}/index.m3u8`, manifest.replaceAll(origin, "") + "#EXT-X-ENDLIST\n");
  }
  await page.route("**/native-lineup-fixture/**", async route => {
    const name = new URL(route.request().url()).pathname.split("/native-lineup-fixture/")[1];
    const playlist = playlists.get(name);
    if (playlist) return route.fulfill({ body: playlist, contentType: "application/vnd.apple.mpegurl" });
    const body = media.get(name);
    if (!body) return route.abort();
    await route.fulfill({ body, contentType: "video/mp2t" });
  });
}
