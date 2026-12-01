import assert from "node:assert/strict";
import test from "node:test";
import { chartGapSegments, populationChartGapLimit } from "../../apps/web/src/lib/chart-gap-segments";

test("dotted connectors bridge bounded gaps between unequal readings only", () => {
  const points = [
    { at: -60_000, value: null },
    { at: 0, value: 10 },
    { at: 60_000, value: null },
    { at: 600_000, value: 18 },
    { at: 660_000, value: 12 },
    { at: 720_000, value: null },
    { at: 3_600_000, value: 9 },
    { at: 3_660_000, value: null },
  ];
  assert.deepEqual(chartGapSegments(points, populationChartGapLimit), [[{ x: 0, y: 10 }, { x: 600_000, y: 18 }]]);
  assert.deepEqual(chartGapSegments(points, populationChartGapLimit, 300_000), []);
  assert.deepEqual(chartGapSegments([{ ...points[1]!, founding: true }, ...points.slice(2)], populationChartGapLimit), []);
});
