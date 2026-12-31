import { audioBinCount, encodeAudioLevel, RMS_INTERVAL_MS, UNKNOWN_LEVEL } from "../audio-levels";
import type { PlaybackMode, RenditionSnapshot, Segment } from "../contracts";

const SAMPLES_PER_BIN = (48_000 * RMS_INTERVAL_MS) / 1000;
const HISTORY_BINS = 120_000 / RMS_INTERVAL_MS;

// The two HLS outputs still copy the original packets. Only this null output
// decodes the audio, once per source. stdout carries only the selected metadata.
export const METER_FILTER = [
  "aformat=sample_rates=48000:channel_layouts=stereo",
  "asetnsamples=n=" + SAMPLES_PER_BIN + ":p=0",
  "asettb=1/48000",
  "astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level",
  "ametadata=mode=print:key=lavfi.astats.Overall.RMS_level:direct=1:file='pipe\\:1'",
].join(",");

type Timeline = {
  audioStart: number;
  published: Map<number, string>;
};

/** One attempt only. No samples or time origins survive a discontinuity. */
export class RelayAudioMeter {
  private pending = "";
  private firstPts?: number;
  private bin?: number;
  private latest = -1;
  private readonly levels = new Map<number, string>();
  private readonly timelines = new Map<PlaybackMode, Timeline>();

  push(chunk: string) {
    const lines = (this.pending + chunk).split("\n");
    const tail = lines.pop() ?? "";
    this.pending = tail.length <= 256 ? tail : "";
    for (const line of lines) this.readLine(line.trim());
  }

  private readLine(line: string) {
    const frame = /^frame:(\d+)\s+pts:(-?\d+)\s/.exec(line);
    if (frame) {
      const pts = Number(frame[2]);
      if (frame[1] === "0" && Number.isSafeInteger(pts)) this.firstPts = pts;
      this.bin = this.firstPts === undefined ? undefined : Math.round((pts - this.firstPts) / SAMPLES_PER_BIN);
      return;
    }
    const bin = this.bin;
    this.bin = undefined;
    const reading = /^lavfi\.astats\.Overall\.RMS_level=(-inf|-?\d+(?:\.\d+)?)$/.exec(line);
    if (!reading || bin === undefined || !Number.isSafeInteger(bin) || bin <= this.latest) return;
    const dbfs = reading[1] === "-inf" ? -Infinity : Number(reading[1]);
    this.latest = bin;
    this.levels.set(bin, encodeAudioLevel(dbfs));
    const oldest = this.levels.keys().next().value;
    if (this.levels.size > HISTORY_BINS && oldest !== undefined) this.levels.delete(oldest);
  }

  /** Map frame zero to the first available program date. Each output has its own timestamp origin. */
  async anchor(snapshot: RenditionSnapshot, timing: {
    openingSequence: number;
    audioPts: number;
    videoPts?: number;
    readOpeningAudioPts: () => Promise<number>;
  }) {
    const first = snapshot.segments[0];
    if (!first) return false;
    const { rendition } = snapshot;
    if (this.timelines.has(rendition)) return true;
    const rolled = first.sequence > timing.openingSequence;
    // A late scan can miss several variable-length segments. The opening file
    // is still in scratch until the first window is published. Use its PTS,
    // never sequence * target duration or the current segment's A/V skew.
    const origin = rolled ? await timing.readOpeningAudioPts() : timing.audioPts;
    const reference = rendition === "video" ? timing.videoPts : timing.audioPts;
    const offset = !rolled && rendition === "audio" ? 0 : origin - Number(reference);
    if (!Number.isFinite(offset) || (rolled && offset >= 0)) return false;
    const audioStart = first.programDateTime + offset * 1000;
    this.timelines.set(rendition, { audioStart, published: new Map() });
    return true;
  }

  private measure(segment: Segment, audioStart: number) {
    const count = audioBinCount(segment.durationSeconds);
    const start = Math.round((segment.programDateTime - audioStart) / RMS_INTERVAL_MS);
    // A playlist update can beat stdout. Let the next window add the range
    // rather than pinning a missing tail for every new segment.
    if (!count || start + count - 1 > this.latest) return;
    let result = "";
    for (let i = 0; i < count; i++) result += this.levels.get(start + i) ?? UNKNOWN_LEVEL;
    return result;
  }

  attach(snapshot: RenditionSnapshot) {
    const timeline = this.timelines.get(snapshot.rendition);
    if (!timeline) return;
    const { published, audioStart } = timeline;
    for (const key of published.keys()) if (key < snapshot.sequence) published.delete(key);
    for (const segment of snapshot.segments) {
      const levels = published.get(segment.sequence) ?? this.measure(segment, audioStart);
      if (!levels) continue;
      published.set(segment.sequence, levels);
      segment.audioLevels = levels;
    }
  }
}
