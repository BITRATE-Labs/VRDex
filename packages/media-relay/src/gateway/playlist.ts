import type { RenditionSnapshot } from "../contracts";
import { HLS_RMS_ATTRIBUTE, validAudioLevels } from "../audio-levels";
import type { SignSegment } from "./signing";

export function renderPlaylist(
  snapshot: RenditionSnapshot,
  signSegment: SignSegment,
  expiresAt: number,
): string {
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    `#EXT-X-TARGETDURATION:${Math.ceil(snapshot.targetDurationSeconds)}`,
    `#EXT-X-MEDIA-SEQUENCE:${snapshot.sequence}`,
    `#EXT-X-DISCONTINUITY-SEQUENCE:${snapshot.discontinuitySequence}`,
  ];
  for (const segment of snapshot.segments) {
    if (segment.discontinuity) lines.push("#EXT-X-DISCONTINUITY");
    const url = signSegment({ objectKey: segment.objectKey, expiresAt });
    // Prevent playlist tag injection even if a deployment supplies a bad signer.
    if (/[\r\n]/.test(url) || new URL(url).protocol !== "https:")
      throw Error("Invalid segment URL");
    const date = new Date(segment.programDateTime).toISOString();
    const duration = segment.durationSeconds.toFixed(6);
    if (segment.audioLevels && validAudioLevels(segment.audioLevels, segment.durationSeconds)) {
      const id = `vrdex-${snapshot.epoch}-${snapshot.rendition}-${segment.sequence}`;
      lines.push(
        `#EXT-X-DATERANGE:ID="${id}",START-DATE="${date}",DURATION=${duration},` +
          `${HLS_RMS_ATTRIBUTE}="${snapshot.epoch}:${segment.audioLevels}"`,
      );
    }
    lines.push(
      `#EXT-X-PROGRAM-DATE-TIME:${date}`,
      `#EXTINF:${duration},`,
      url,
    );
  }
  return `${lines.join("\n")}\n`;
}
