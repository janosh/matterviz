// Frontier overlays for scatter plots: the running best along x (e.g. state of the art
// over time) and the Pareto staircase of two competing objectives, plus the indices of the
// points on each. All take finite points only (filter missing values first); the line
// builders return null when there is no line.

type Point = { x: number; y: number }
type Better = `higher` | `lower`
type Line = { x: number[]; y: number[] }

// Missing data must be filtered out before, not silently skipped here
const assert_finite = (points: readonly Point[]): void => {
  for (const { x, y } of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RangeError(`Frontier coordinates must be finite: x=${x}, y=${y}`)
    }
  }
}

// Unchecked sweep: indices of the distinct strict y records in x order
const record_indices = (points: readonly Point[], better: Better): number[] => {
  const sign = better === `higher` ? 1 : -1
  const order = points
    .map((_, idx) => idx)
    .toSorted(
      (idx_a, idx_b) =>
        points[idx_a].x - points[idx_b].x || sign * (points[idx_b].y - points[idx_a].y),
    )
  const records: number[] = []
  let best = -Infinity
  for (const idx of order) {
    if (sign * points[idx].y > best) {
      best = sign * points[idx].y
      records.push(idx)
    }
  }
  return records
}

// Every point equal to one of the given ones, in input order: equal points tie, so a
// copy of a frontier point is on the frontier too
const with_ties = (points: readonly Point[], indices: number[]): number[] => {
  const keys = new Set(indices.map((idx) => `${points[idx].x},${points[idx].y}`))
  return points.flatMap(({ x, y }, idx) => (keys.has(`${x},${y}`) ? [idx] : []))
}

// Indices of points that set a new record for y in x order, e.g. the releases that moved
// the state of the art, in input order. Same-x ties go best-first, so only the best
// value at a given x can define the frontier; every copy of a record point is included.
export const running_best_indices = (points: readonly Point[], better: Better): number[] => {
  assert_finite(points)
  return with_ties(points, record_indices(points, better))
}

// sign-flip both axes to minimize: then the best-y records in best-x order are exactly
// the distinct non-dominated points (an O(n log n) sweep, not all-pairs comparisons)
const pareto_sweep = (points: readonly Point[], x_better: Better, y_better: Better) => {
  const [x_sign, y_sign] = [x_better === `higher` ? -1 : 1, y_better === `higher` ? -1 : 1]
  return record_indices(
    points.map(({ x, y }) => ({ x: x_sign * x, y: y_sign * y })),
    `lower`,
  )
}

// Indices of the non-dominated points (no other point is at least as good on both axes
// and strictly better on one), in input order. Equal points don't dominate each other,
// so every copy of a frontier point is included.
export const pareto_indices = (
  points: readonly Point[],
  x_better: Better,
  y_better: Better,
): number[] => {
  assert_finite(points)
  return with_ties(points, pareto_sweep(points, x_better, y_better))
}

// Step line tracing the running best: flat at each record's y, stepping up (or down) at
// the next record's x, extended to end_x (e.g. today on a time axis) so the current best
// reads as still standing. Null without a segment to draw (no points, or one record that
// end_x doesn't extend), like pareto_staircase.
export const running_best_line = (
  points: readonly Point[],
  better: Better,
  end_x: number,
): Line | null => {
  assert_finite(points)
  const records = record_indices(points, better).map((idx) => points[idx])
  if (!Number.isFinite(end_x)) throw new RangeError(`end_x must be finite: ${end_x}`)
  if (records.length === 0) return null
  const line: Line = { x: [], y: [] }
  for (const [idx, record] of records.entries()) {
    if (idx > 0) {
      line.x.push(record.x) // run-up to this record's x at the previous y
      line.y.push(records[idx - 1].y)
    }
    line.x.push(record.x)
    line.y.push(record.y)
  }
  const last = records[records.length - 1]
  if (end_x > last.x) {
    line.x.push(end_x)
    line.y.push(last.y)
  }
  return line.x.length < 2 ? null : line
}

// Non-dominated staircase for two directed axes: the points no other point beats (at
// least as good on both axes, strictly better on one), sorted along x, with a corner
// between consecutive ones so the line traces the dominated-region boundary instead of
// cutting across. Both ends extend to the data extents, so a single point dominating the
// whole field still draws an L. Null with fewer than 2 distinct points (no region to frame).
export const pareto_staircase = (
  points: readonly Point[],
  x_better: Better,
  y_better: Better,
): Line | null => {
  assert_finite(points)
  const frontier = pareto_sweep(points, x_better, y_better).map((idx) => points[idx])
  const [x_sign, y_sign] = [x_better === `higher` ? -1 : 1, y_better === `higher` ? -1 : 1]
  if (frontier.length === 0) return null
  // worst extents by loop: spreading large arrays into Math.max overflows the arg limit
  let [worst_x, worst_y] = [points[0].x, points[0].y]
  for (const { x, y } of points) {
    if (x_sign * x > x_sign * worst_x) worst_x = x
    if (y_sign * y > y_sign * worst_y) worst_y = y
  }
  const line: Line = { x: [], y: [] }
  const push = (px: number, py: number) => {
    if (px === line.x.at(-1) && py === line.y.at(-1)) return // skip zero-length segments
    line.x.push(px)
    line.y.push(py)
  }
  push(frontier[0].x, worst_y) // vertical lead-in at the best-x end
  push(frontier[0].x, frontier[0].y)
  for (const [idx, point] of frontier.slice(1).entries()) {
    push(point.x, frontier[idx].y) // corner along the dominated-region boundary
    push(point.x, point.y)
  }
  push(worst_x, frontier[frontier.length - 1].y) // horizontal tail-out
  return line.x.length < 2 ? null : line // < 2 distinct points: no region to frame
}
