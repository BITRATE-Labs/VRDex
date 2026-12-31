/** One byte per 100 ms of pre-gain RMS, transported as a quoted HLS attribute. */
export const HLS_RMS_ATTRIBUTE = "X-VRDEX-RMS-V1";
export const RMS_INTERVAL_MS = 100;
const MAX_BINS = 600;
const FLOOR_DBFS = -120;
export const UNKNOWN_LEVEL = "ff";

export function audioBinCount(durationSeconds: number) {
  const count = Math.round((durationSeconds * 1000) / RMS_INTERVAL_MS);
  return count > 0 && count <= MAX_BINS ? count : 0;
}

/** Round down so a level just below a switching threshold stays below it. */
export function encodeAudioLevel(dbfs: number) {
  if (dbfs === -Infinity) return "00";
  if (!Number.isFinite(dbfs)) return UNKNOWN_LEVEL;
  const level = Math.max(FLOOR_DBFS, Math.min(0, Math.floor(dbfs)));
  return (level - FLOOR_DBFS).toString(16).padStart(2, "0");
}

export function validAudioLevels(levels: string, durationSeconds: number) {
  return (
    levels.length === audioBinCount(durationSeconds) * 2 &&
    /^(?:[0-6][0-9a-f]|7[0-8]|ff)+$/.test(levels)
  );
}

export function readAudioLevel(data: unknown, offsetSeconds: number, durationSeconds: number) {
  if (typeof data !== "string" || data.length > MAX_BINS * 2 + 17) return;
  if (!(offsetSeconds >= 0 && offsetSeconds < durationSeconds)) return;
  const separator = data.indexOf(":");
  if (separator < 1) return;
  const epoch = Number(data.slice(0, separator));
  if (!Number.isSafeInteger(epoch) || epoch <= 0 || String(epoch) !== data.slice(0, separator)) return;
  const levels = data.slice(separator + 1);
  if (!validAudioLevels(levels, durationSeconds)) return;
  // AAC frame and HLS segment boundaries need not fall on a whole tenth.
  const bin = Math.min(Math.floor((offsetSeconds * 1000) / RMS_INTERVAL_MS), levels.length / 2 - 1);
  const value = levels.slice(bin * 2, bin * 2 + 2);
  if (value === UNKNOWN_LEVEL) return;
  return { epoch, dbfs: parseInt(value, 16) + FLOOR_DBFS };
}
