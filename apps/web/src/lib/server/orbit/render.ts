import { existsSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, GlobalFonts, type SKRSContext2D } from "@napi-rs/canvas";
import QRCode from "qrcode";
import { height, width, type Schedule } from "./schedule";

const ink = "#080d19", white = "#f5f8ff", ice = "#93e5ff", mint = "#a3ffdd", muted = "#a5b6cf";
const left = 58, right = width - left;
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
const timeZone = "America/Indiana/Indianapolis";
const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const day = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" });
const dateFormat = { month: "short", day: "numeric", weekday: "short", year: "numeric" } as const;
const date = new Intl.DateTimeFormat("en-US", { timeZone, ...dateFormat });
const dateOnly = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...dateFormat });
const zone = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" });
const abbr = (start: number) => zone.formatToParts(start).find(p => p.type === "timeZoneName")?.value ?? "";

function registerFonts() {
  // Next runs in apps/web. The workspace test runner starts two levels above.
  const root = existsSync(join(process.cwd(), "apps/web/package.json")) ? "apps/web" : ".";
  const fonts = join(process.cwd(), root, "node_modules/@expo-google-fonts");
  for (const [name, file] of [
    ["BoardDisplay", "space-grotesk/700Bold/SpaceGrotesk_700Bold.ttf"],
    ["BoardInfo", "ibm-plex-mono/500Medium/IBMPlexMono_500Medium.ttf"],
  ]) {
    if (!GlobalFonts.has(name) && !GlobalFonts.registerFromPath(join(fonts, file), name)) {
      throw new Error("Missing schedule font");
    }
  }
}

function drawQr(c: SKRSContext2D, link: string, center: number, box: number) {
  const matrix = QRCode.create(link, { errorCorrectionLevel: "M" }).modules;
  const cell = Math.floor(box / (matrix.size + 8));
  if (cell < 2) throw new Error("Event link exceeds print area");
  const size = (matrix.size + 8) * cell;
  const x = right - size, y = Math.round(center - size / 2);
  c.fillStyle = "#fff";
  c.fillRect(x, y, size, size);
  c.fillStyle = "#050817";
  for (let j = 0; j < matrix.size; j++) {
    for (let i = 0; i < matrix.size; i++) {
      if (matrix.get(j, i)) c.fillRect(x + (i + 4) * cell, y + (j + 4) * cell, cell, cell);
    }
  }
}

function drawOrbit(c: SKRSContext2D) {
  c.fillStyle = ink;
  c.fillRect(0, 0, width, height);
  const sky = c.createRadialGradient(950, 40, 0, 915, 55, 800);
  sky.addColorStop(0, "#164ec6");
  sky.addColorStop(0.57, "#192961");
  sky.addColorStop(1, ink);
  c.fillStyle = sky;
  c.fillRect(0, 0, width, 475);
  c.save();
  c.translate(912, 117);
  c.rotate(-0.39);
  for (let i = 0; i < 57; i++) {
    const t = i / 56;
    c.beginPath();
    c.ellipse(-140 * t, 5 + 80 * t, 408 - 182 * t, 78 + 118 * t, 0.18 + t * 1.54, 0, 2 * Math.PI);
    c.strokeStyle = `rgba(${Math.round(84 + 170 * t)},${Math.round(238 - 100 * t)},255,${0.76 - 0.42 * t})`;
    c.lineWidth = i % 7 === 0 ? 3.4 : 1.55;
    c.stroke();
  }
  c.restore();
  const fade = c.createLinearGradient(0, 125, 0, 474);
  fade.addColorStop(0, "rgba(8,13,25,0)");
  fade.addColorStop(0.62, "rgba(8,13,25,0.79)");
  fade.addColorStop(1, ink);
  c.fillStyle = fade;
  c.fillRect(0, 125, width, 350);
}

export function renderSchedule(event: Schedule) {
  registerFonts();
  const c = createCanvas(width, height).getContext("2d");
  function line(value: string, x: number, y: number, size: number, color = white, max = right - x, mono = false) {
    const min = Math.max(23, Math.round(size * 0.61));
    const family = mono ? "BoardInfo" : "BoardDisplay";
    c.font = `${size}px ${family}`;
    while (size > min && c.measureText(value).width > max) c.font = `${--size}px ${family}`;
    if (c.measureText(value).width > max) {
      const parts = Array.from(graphemes.segment(value), s => s.segment);
      let lo = 0, hi = parts.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (c.measureText(parts.slice(0, mid).join("") + "…").width <= max) lo = mid;
        else hi = mid - 1;
      }
      value = parts.slice(0, lo).join("").trimEnd() + "…";
    }
    c.fillStyle = color;
    c.fillText(value, x, y);
  }
  function rule(y: number, color: string, thickness = 1, length = right - left) {
    c.fillStyle = color;
    c.fillRect(left, y, length, thickness);
  }

  drawOrbit(c);
  line("VRDex", left, 93, 61);
  rule(126, ice, 6, 42);
  line("ORBIT   /   SANDBOX", left, 190, 29, mint, 480, true);
  line(event.community, left, 252, 45, white, 880);
  c.font = "179px BoardDisplay";
  const words = event.title.split(" ");
  if (c.measureText(event.title).width < (right - left) * 1.56 || words.length === 1) {
    line(event.title, left, 458, 179);
  } else {
    let split = 1, best = Infinity;
    for (let i = 1; i < words.length; i++) {
      const widest = Math.max(c.measureText(words.slice(0, i).join(" ")).width,
        c.measureText(words.slice(i).join(" ")).width);
      if (widest < best) { split = i; best = widest; }
    }
    line(words.slice(0, split).join(" "), left, 365, 92);
    line(words.slice(split).join(" "), left, 458, 92);
  }
  const start = event.start ?? 0;
  const when = event.date ? dateOnly.format(Date.parse(event.date)).toUpperCase() + "   /   TIME TBA"
    : date.format(start).toUpperCase() + "   /   " + time.format(start) + " " + abbr(start);
  line(when, left, 535, 38, ice, 970, true);
  rule(581, ice, 3);

  const { rows } = event;
  const timed = rows.some(row => row.start !== null);
  const clockChange = rows.some(row => row.start !== null && abbr(row.start) !== abbr(start));
  const x = timed ? 309 : left;
  if (timed) line(clockChange ? "START" : "START " + abbr(start), left, 642, 30, muted, 228, true);
  if (rows.length) line("LINEUP", x, 642, 30, muted, 625, true);
  const step = Math.min(rows.length === 3 ? 185 : 143, Math.floor(580 / Math.max(1, rows.length)));
  for (const [i, row] of rows.entries()) {
    const y = 665 + i * step + Math.round(step * 0.69);
    if (timed) {
      line(row.start === null ? "TBA" : time.format(row.start), left, y, Math.min(46, step * 0.58), mint, 143, true);
      if (row.start !== null) {
        const nextDay = date.format(row.start) !== date.format(start);
        if (nextDay) line(day.format(row.start).toUpperCase(), 215, y - (clockChange ? 22 : 0), 23, muted, 78, true);
        if (clockChange) line(abbr(row.start), 215, y + (nextDay ? 6 : 0), 23, muted, 78, true);
      }
    }
    line(row.name, x, y, Math.min(78, Math.floor(step * 0.66)));
    if (i < rows.length - 1) rule(665 + (i + 1) * step, "#34445e");
  }
  if (!rows.length) {
    line("Lineup to be announced", left, 786, 76);
    if (event.end) {
      const rollover = date.format(event.end) !== date.format(start) ? day.format(event.end).toUpperCase() + " " : "";
      line(time.format(start) + " " + abbr(start) + "  →  " + rollover + time.format(event.end) + " " + abbr(event.end),
        left, 882, 44, mint, 970, true);
    }
  }

  const link = new URL(event.link);
  if (rows.length <= 2) {
    rule(975, "#334560", 2);
    line("Event details", left, 1186, 68, white, 530);
    line(link.hostname, left, 1272, 44, ice, 530, true);
    line(link.pathname, left, 1336, 31, ice, 530, true);
    drawQr(c, event.link, 1246, 430);
  } else {
    rule(1262, "#334560", 2);
    line("Event details", left, 1375, 53, white, 682);
    line(event.more ? "+" + event.more + " more on VRDex" : link.hostname + link.pathname, left, 1437, 32, ice, 709, true);
    drawQr(c, event.link, 1395, 222);
  }
  return c.canvas.toBuffer("image/png");
}
