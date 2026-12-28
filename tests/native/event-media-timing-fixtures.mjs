import assert from "node:assert/strict";

export const pcm = (start, count) => {
  const b = Buffer.alloc(count * 4);
  for (let i = 0; i < count; i++) {
    b.writeInt16LE((start + i) % 30000, i * 4);
    b.writeInt16LE((start + i) % 30000, i * 4 + 2);
  }
  return b;
};
export function frame(b, index, time, value = index) {
  b.videoTimestamp(index, Math.round(time * 90000));
  b.video(Buffer.alloc(6, value));
}
export function audio(b, index, time, samples, start) {
  b.audioTimestamp(index, Math.round(time * 48000), samples);
  b.audio(pcm(start, samples));
}
export function left(b) {
  return Array.from({ length: b.length / 4 }, (_, i) => b.readInt16LE(i * 4));
}

export async function createMonoTimingFixture(
  owner,
  source,
  normalized = true,
  timing60 = false,
) {
  await owner.run(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `color=black:size=854x480:rate=${timing60 ? 60 : 30}`,
      "-f",
      "lavfi",
      "-i",
      "aevalsrc=if(lt(mod(t\\,1)\\,0.1)\\,0.65*sin(2*PI*700*t)\\,0):s=44100",
      "-t",
      "16",
      "-vf",
      "drawbox=x=0:y=0:w=57:h=57:color=red:t=fill," +
        "drawbox=x=57:y=0:w=57:h=57:color=white:t=fill:enable='lt(mod(t,1),0.1)'",
      "-c:v",
      "libx264",
      "-threads",
      "1",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      ...(normalized ? ["-muxdelay", "0", "-flush_packets", "1"] : []),
      "-f",
      "mpegts",
      source,
    ],
    { timeoutMs: 15000 },
  );
}

export async function startTimingCapture(renderer, source, sleep) {
  const chunks = [];
  let bytes = 0;
  let overflow = false;
  renderer.subscribe((chunk) => {
    bytes += chunk.length;
    if (bytes > 16 * 1024 * 1024) overflow = true;
    else chunks.push(chunk);
  });
  await renderer.reconcileSources([
    { slotKey: "a", sourceId: "a", revision: 1, url: source },
  ]);
  await renderer.start();
  await sleep(2000);
  assert.equal(renderer.selectSource("a"), true);
  return { chunks, get overflow() { return overflow; } };
}
