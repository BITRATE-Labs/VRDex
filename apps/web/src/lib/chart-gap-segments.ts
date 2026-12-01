export const populationChartGapLimit = 30 * 60_000;
export const membershipChartGapLimit = 7 * 86_400_000;

export function chartGapSegments(
  points: readonly { at: number; value: number | null; founding?: boolean }[],
  maxGapMs: number,
  boundaryAt?: number | null,
) {
  const segments: [{ x: number; y: number }, { x: number; y: number }][] = [];
  let previous: { at: number; value: number } | undefined;
  let missing = false;
  for (const point of points) {
    if (point.founding) {
      previous = undefined;
      missing = false;
    } else if (point.value === null) {
      missing = true;
    } else {
      if (previous && missing && point.at > previous.at && point.at - previous.at <= maxGapMs &&
          (boundaryAt == null || boundaryAt <= previous.at || boundaryAt > point.at)) {
        segments.push([{ x: previous.at, y: previous.value }, { x: point.at, y: point.value }]);
      }
      previous = { at: point.at, value: point.value };
      missing = false;
    }
  }
  return segments;
}
