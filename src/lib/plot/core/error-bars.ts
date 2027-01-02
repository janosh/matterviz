// Per-point uncertainty drawn as capped bars. Unlike `ErrorBand`'s ribbon, which interpolates
// between points (a claim scattered data like a parity plot does not support), bars state the
// uncertainty pointwise and also work in x: measurement error is rarely confined to one axis.

import { is_finite_number } from '#lib/utils.ts'
import type { Vec2 } from '#lib/math.ts'
import type { RunningExtent } from '#lib/plot/core/scales.ts'

// Scalar (same for every point), per-point array, or asymmetric. Deliberately the same
// shape `ErrorBand.error` accepts, so moving between a ribbon and bars is a prop rename.
type AsymmetricError = { upper: number | readonly number[]; lower: number | readonly number[] }
export type ErrorValues = number | readonly number[] | AsymmetricError

// Resolved magnitudes below and above the point, both non-negative
export type PointError = Vec2

// SVG path of one capped error bar spanning `span` (pixels along the bar) at `across` (the
// pixel coordinate on the other axis): the same three strokes on either axis with the two
// coordinates' roles swapped. A `cap` of 0 draws a bare line.
export const error_bar_path = (span: Vec2, across: number, vertical: boolean, cap: number) => {
  const [lo, hi] = span
  const [near, far] = [across - cap, across + cap]
  return vertical
    ? `M${near},${lo}H${far}M${across},${lo}V${hi}M${near},${hi}H${far}`
    : `M${lo},${near}V${far}M${lo},${across}H${hi}M${hi},${near}V${far}`
}

// Narrowing on the object shape, not on Array.isArray: that widens a `readonly number[]`
// to `any[]` and forces a cast at every use.
const is_asymmetric = (error: ErrorValues): error is AsymmetricError =>
  typeof error === `object` && !Array.isArray(error)

// [lower, upper]. Untyped (Python/JSON) hosts can send one side only, which would crash per
// point, or null for a side without a bar
const two_sides = (error: AsymmetricError): AsymmetricError[`lower`][] => {
  if (error.lower === undefined || error.upper === undefined) {
    throw new TypeError(
      `Asymmetric error needs both upper and lower, got ${JSON.stringify(error)}`,
    )
  }
  return [error.lower, error.upper]
}

const side_getter = (side: number | readonly number[] | null): ((idx: number) => number) => {
  if (side === null || typeof side === `number`) {
    const magnitude = is_finite_number(side) ? Math.abs(side) : 0
    return () => magnitude
  }
  return (idx) => {
    const value = side[idx]
    return is_finite_number(value) ? Math.abs(value) : 0
  }
}

// Hoist the scalar/array/asymmetric branch out of the point loop: resolving it per point
// costs more than the bars themselves at 100k points. Magnitudes are taken absolute, so a
// caller passing signed deviations gets a bar rather than one drawn inside out.
export function error_getter(
  error: ErrorValues | undefined | null,
): ((idx: number) => PointError) | null {
  if (error == null) return null
  if (is_asymmetric(error)) {
    const [get_lower, get_upper] = two_sides(error).map(side_getter)
    return (idx) => [get_lower(idx), get_upper(idx)]
  }
  const get = side_getter(error)
  return (idx) => {
    const magnitude = get(idx)
    return [magnitude, magnitude]
  }
}

// assert_aligned_lengths entries for an ErrorValues' per-point arrays: `name` for a symmetric
// array, `name.upper`/`name.lower` per asymmetric side (indexed independently, so a short side
// would pass unchecked and silently read as zero), none for a scalar or absent error.
export function error_lengths(
  error: ErrorValues | undefined | null,
  name: string,
): [string, { length: number }][] {
  if (error == null || typeof error === `number`) return []
  if (!is_asymmetric(error)) return [[name, { length: error.length }]]
  return ([`upper`, `lower`] as const).flatMap((side) => {
    const values = error[side]
    return Array.isArray(values) ? [[`${name}.${side}`, { length: values.length }]] : []
  })
}

// The reach of the bars, so an axis can be ranged to include them: a point at 10 ± 5
// whose bar ends at 15 must not have that end clipped off the plot.
export function accumulate_error_extent(
  extent: RunningExtent,
  values: ArrayLike<number>,
  error: ErrorValues | undefined | null,
): void {
  if (error == null) return
  const sides = is_asymmetric(error) ? two_sides(error) : [error, error]
  let min_positive = extent.min_positive ?? Infinity
  // Visit lower bounds before upper bounds, preserving signed-zero ties. Accumulate
  // directly instead of allocating two bound arrays and a pair for every point.
  for (let side_idx = 0; side_idx < 2; side_idx++) {
    const get = side_getter(sides[side_idx])
    for (let idx = 0; idx < values.length; idx++) {
      const value = side_idx === 0 ? values[idx] - get(idx) : values[idx] + get(idx)
      // a gap (null/NaN) plus its error is still no point: null - 1 is a finite -1
      if (!Number.isFinite(values[idx]) || !Number.isFinite(value)) continue
      extent.n_finite++
      if (extent.min === undefined || value < extent.min) extent.min = value
      if (extent.max === undefined || value > extent.max) extent.max = value
      if (value > 0 && value < min_positive) min_positive = value
    }
  }
  if (min_positive < Infinity) extent.min_positive = min_positive
}
