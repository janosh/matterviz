import type { Vec2 } from '#lib/math.ts'
import type { LineCurve } from './types.ts'
import type { CurveFactory } from 'd3-shape'
import {
  curveBasis,
  curveCardinal,
  curveCatmullRom,
  curveLinear,
  curveMonotoneX,
  curveMonotoneY,
  curveNatural,
  curveStep,
  curveStepAfter,
  curveStepBefore,
} from 'd3-shape'

const CURVE_MAP: Record<LineCurve, CurveFactory> = {
  linear: curveLinear,
  monotone: curveMonotoneX,
  'monotone-y': curveMonotoneY,
  step: curveStep,
  'step-before': curveStepBefore,
  'step-after': curveStepAfter,
  basis: curveBasis,
  cardinal: curveCardinal,
  'catmull-rom': curveCatmullRom,
  natural: curveNatural,
}

// Untyped hosts can send typos or Python None. Only nullish values use the default.
export function curve_name(
  curve: LineCurve | null | undefined,
  kind: 'line' | 'fill' = `line`,
): LineCurve {
  const name = curve ?? `monotone`
  if (Object.hasOwn(CURVE_MAP, name)) return name
  throw new Error(
    `Unknown ${kind} curve ${JSON.stringify(name)}, expected one of ${Object.keys(CURVE_MAP).join(`, `)}`,
  )
}

export const line_curve_factory = (
  curve: LineCurve | null | undefined,
  kind?: 'line' | 'fill',
): CurveFactory => CURVE_MAP[curve_name(curve, kind)]

// Reversing the traversal interchanges which endpoint holds its value.
export const reverse_step = (curve: LineCurve): LineCurve =>
  curve === `step-before` ? `step-after` : curve === `step-after` ? `step-before` : curve

// These curves can be evaluated from a segment and its immediate neighbours.
export const is_local_curve = (curve: LineCurve): boolean =>
  curve === `linear` ||
  curve === `step` ||
  curve === `step-before` ||
  curve === `step-after` ||
  curve === `monotone` ||
  curve === `monotone-y`

// The y of d3's path between the vertices at `idx - 1` and `idx` of `stroke`, by the fraction
// of the way along x from one to the other. `stroke`: the pixels of the two vertices and, for
// the tangents of a monotone line, of their neighbours on the same pen stroke, with no vertex
// repeating the one before it (d3 drops those). Exact for linear, step and monotone curves.
function line_segment(
  stroke: readonly Vec2[],
  idx: number,
  curve: LineCurve,
): (frac: number) => number {
  const [[x0, y0], [x1, y1]] = [stroke[idx - 1], stroke[idx]]
  if (curve === `step`) return (frac) => (frac < 0.5 ? y0 : y1) // d3 steps midway
  if (curve !== `monotone` || stroke.length < 3) return (frac) => y0 + frac * (y1 - y0)
  // d3 curveMonotoneX's tangent at an inner vertex (slope3) and at a stroke's end (slope2)
  const inner_tangent = (at: number): number | null => {
    if (at === 0 || at === stroke.length - 1) return null
    const [[prev_x, prev_y], [here_x, here_y], [next_x, next_y]] = [
      stroke[at - 1],
      stroke[at],
      stroke[at + 1],
    ]
    const [width_0, width_1] = [here_x - prev_x, next_x - here_x]
    const slope_0 = (here_y - prev_y) / (width_0 || (width_1 < 0 ? -0 : 0))
    const slope_1 = (next_y - here_y) / (width_1 || (width_0 < 0 ? -0 : 0))
    const mean = (slope_0 * width_1 + slope_1 * width_0) / (width_0 + width_1)
    return (
      (Math.sign(slope_0) + Math.sign(slope_1)) *
        Math.min(Math.abs(slope_0), Math.abs(slope_1), 0.5 * Math.abs(mean)) || 0
    )
  }
  const end_tangent = (other: number) => ((3 * (y1 - y0)) / (x1 - x0) - other) / 2
  const [inner_0, inner_1] = [inner_tangent(idx - 1), inner_tangent(idx)]
  const tangent_0 = inner_0 ?? end_tangent(inner_1 ?? 0)
  const tangent_1 = inner_1 ?? end_tangent(tangent_0)
  // a cubic Bézier whose control points sit a third of the way along x, so x is linear in
  // its parameter
  const third = (x1 - x0) / 3
  const [control_0, control_1] = [y0 + third * tangent_0, y1 - third * tangent_1]
  return (frac) => {
    const rest = 1 - frac
    return (
      rest ** 3 * y0 +
      3 * rest ** 2 * frac * control_0 +
      3 * rest * frac ** 2 * control_1 +
      frac ** 3 * y1
    )
  }
}

// The other pixel coordinate where a drawn line passes `at` along a screen axis, with `at`
// strictly between the vertices at `idx - 1` and `idx` of `stroke` (see line_segment): its y
// at an x, or its x at a y. Along y a step line passes on its riser and a monotone one is
// bisected, y running from one vertex to the other in between.
export function line_crossing(
  stroke: readonly Vec2[],
  idx: number,
  axis: `x` | `y`,
  at: number,
  curve: LineCurve = `monotone`,
): number {
  const [[x0, y0], [x1, y1]] = [stroke[idx - 1], stroke[idx]]
  if (curve === `monotone-y`) {
    // d3's curveMonotoneY is curveMonotoneX with the coordinates swapped.
    const start = Math.max(0, idx - 2)
    const window = stroke.slice(start, idx + 2).map(([pos_x, pos_y]): Vec2 => [pos_y, pos_x])
    return line_crossing(window, idx - start, axis === `x` ? `y` : `x`, at)
  }
  if (curve === `step-before`) return axis === `x` ? y1 : x0
  if (curve === `step-after`) return axis === `x` ? y0 : x1
  const y_at = line_segment(stroke, idx, curve)
  if (axis === `x`) return y_at((at - x0) / (x1 - x0))
  if (curve === `step`) return (x0 + x1) / 2
  if (curve !== `monotone` || stroke.length < 3)
    return x0 + ((at - y0) / (y1 - y0)) * (x1 - x0)
  let [lo, hi] = [0, 1] // fractions of the way along x, y(lo) on y0's side of `at`
  while (hi - lo > Number.EPSILON) {
    const mid = (lo + hi) / 2
    if (y_at(mid) < at === y0 < at) lo = mid
    else hi = mid
  }
  return x0 + ((lo + hi) / 2) * (x1 - x0)
}
