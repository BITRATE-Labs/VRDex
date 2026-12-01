import assert from "node:assert/strict";
import { test } from "node:test";
import { filterInstanceObservations, instanceChartPoints } from "../../apps/web/src/app/account/communities/[slug]/club-instance-chart-model";
const t = Date.UTC(2026, 10, 7, 20);
test("instance counters preserve independent values and all-series gaps", () => {
  const points = instanceChartPoints([
    { at: t, value: 110, coverage: "observed", queueSize: 135, userCount: 78, platforms: { standalonewindows: 58, android: 18 } },
    { at: t + 180000, value: 0, coverage: "observed", queueSize: 0, platforms: { standalonewindows: 0 } },
    { at: t + 720000, value: 12, coverage: "observed", platforms: {} },
  ]);
  assert.equal(points.length, 4);
  assert.equal(points[0]?.population, 110);
  assert.equal(points[0]?.queueSize, 135);
  assert.equal(points[0]?.windows, 58);
  assert.equal(points[0]?.android, 18);
  assert.equal(points[1]?.windows, 0);
  assert.equal(points[1]?.android, null);
  assert.equal(points[1]?.queueSize, 0);
  assert.equal(points[2]?.population, null);
  for (const key of ["windows", "android", "queueSize", "userCount", "platforms"] as const) assert.equal(points[2]?.[key], null);
  assert.deepEqual(points[3]?.platforms, {});
});
test("legacy, coverage breaks and singleton diagnostics stay unknown", () => {
  assert.deepEqual(instanceChartPoints([]), []);
  const points = instanceChartPoints([
    { at: t, value: 6, coverage: "observed" },
    { at: t + 60000, value: 58, coverage: "unknown", queueSize: 4, platforms: { android: 22 } },
    { at: t + 120000, value: 58, coverage: "observed", breakBefore: true, userCount: 58 },
  ]);
  assert.equal(points[0]?.queueSize, null);
  assert.equal(points[1]?.population, null);
  assert.equal(points[1]?.android, null);
  assert.equal(points.length, 4);
  assert.equal(points[3]?.userCount, 58);
  assert.equal(instanceChartPoints([{ at: t, value: 8, coverage: "observed", platforms: { android: 0 } }])[0]?.android, 0);
});

test("instance display excludes discordant runs and isolates their gaps", () => {
  const readings = [[48, 46], [1, 45], [1, 42], [2, 42], [2, 40], [2, 39], [3, 40], [40, 40], [40, 40], [28, 28], [2, 25]];
  const observations = readings.map(([value, userCount], index) => ({
    at: t + index * 120_000, value: value!, userCount, coverage: "observed",
    platforms: { standalonewindows: value! - 1, android: 1 },
  }));
  const filtered = filterInstanceObservations(observations, { androidSupported: false });
  assert.deepEqual(filtered.map(row => row.value), [48, 40, 40, 28, 2]);
  assert.equal(filtered[1]?.breakBefore, true);
  assert.equal(instanceChartPoints(filtered).some(row => row.at === observations[1]!.at), false);
  assert.ok(filtered.every(row => row.platforms.android === undefined));
  assert.equal(observations[0]?.platforms.android, 1);
  assert.equal(filterInstanceObservations(observations)[0]?.platforms.android, 1);
  assert.equal(filterInstanceObservations(observations, { closedAt: t + 6 * 60_000 }).length, observations.length);
});

test("legacy detection drops only severe isolated dips with a rebound", () => {
  const observations = [67, 6, 58, 60, 62, 45, 30, 1, 1].map((value, index) =>
    ({ at: t + index * 180_000, value, coverage: "observed" }));
  assert.deepEqual(filterInstanceObservations(observations).map(point => point.value), [67, 58, 60, 62, 45, 30, 1, 1]);
  const corroborated = observations.map(point => ({ ...point, userCount: point.value }));
  assert.deepEqual(filterInstanceObservations(corroborated), corroborated);
});