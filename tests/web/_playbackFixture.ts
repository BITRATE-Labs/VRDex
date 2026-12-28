import type { ReadyPlayback } from "../../apps/web/src/lib/native-hls-adapter";
import { StreamKeySchema } from "../../packages/media-relay/src/contracts";

export function readyGrant({
  id = "grant",
  expiresAt = 9999999999999,
  context = { kind: "profile", profileId: "profile", linkId: "DJ" },
}: Partial<
  Pick<ReadyPlayback["grant"], "id" | "expiresAt" | "context">
> = {}): ReadyPlayback {
  return {
    kind: "ready",
    grant: {
      id,
      streamKey: StreamKeySchema.parse("vrcdn/DJ/1"),
      context,
      contextRevision: 1,
      issuedAt: 1,
      expiresAt,
      renditions: ["video", "audio"],
    },
    videoPlaylist: "https://media/video.m3u8",
    audioPlaylist: "https://media/audio.m3u8",
    metadata: {
      displayName: "DJ",
      artworkAssetId: null,
      artworkRevision: null,
    },
  };
}

export class PlaybackMedia extends EventTarget {
  src = "";
  paused = true;
  muted = false;
  volume = 1;
  hidden = false;
  canPlayType() {
    return "probably";
  }
  async play() {
    this.paused = false;
    this.dispatchEvent(new Event("playing"));
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
  removeAttribute() {
    this.src = "";
  }
  load() {}
  remove() {}
}
