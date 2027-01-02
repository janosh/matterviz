// Trace fill boundaries with the same curves as lines. Only non-local splines use
// a monotone approximation for interpolating clipping endpoints in data coordinates.

import { array_extent, partition_point, sorted_numbers, type Vec2 } from '#lib/math.ts'
import {
  curve_name,
  is_local_curve,
  line_crossing,
  line_curve_factory,
  reverse_step,
} from './curves.ts'
import type {
  DataSeries,
  ErrorBand,
  FillBoundary,
  FillGradient,
  FillRegion,
  LineCurve,
  NumericColumn,
  ScaleType,
} from '#lib/plot/core/types.ts'
import { error_getter, error_lengths } from '#lib/plot/core/error-bars.ts'
import { axis_transform, range_bounds } from '#lib/plot/core/interactions.ts'
import { line_path } from '#lib/plot/core/svg.ts'
import { log_floor_scale } from '#lib/plot/core/scales.ts'
import {
  assert_aligned_lengths,
  assert_series_lengths,
  get_scale_type_name,
} from '#lib/plot/core/types.ts'

// A boundary resolved to its native points (sorted by x) plus the curve used to trace it.
// `index_x`: a boundary's own x array in input order, gaps included, which data boundaries
// without x align to by index (its sorted finite points would shift values after a gap).
interface ResolvedBoundary {
  points: Vec2[]
  curve: LineCurve
  index_x?: NumericColumn
  descending?: boolean
  axes?: { x: ReturnType<typeof axis_transform>; y: ReturnType<typeof axis_transform> }
}

// One renderable fill slice: the upper and lower edges (data coords) with their curves
interface FillSegment {
  upper: Vec2[]
  lower: Vec2[]
  upper_curve: LineCurve
  lower_curve: LineCurve
}

// Resolves a series reference (by index or id) to the actual DataSeries
export function resolve_series_ref(
  ref: { type?: `series`; series_idx?: number; series_id?: string | number },
  series: readonly DataSeries[],
): DataSeries | null {
  const idx = ref.series_idx
  if (typeof idx === `number`) return idx >= 0 && idx < series.length ? series[idx] : null
  if (ref.series_id !== undefined) {
    return series.find((data_series) => data_series?.id === ref.series_id) ?? null
  }
  return null
}

// Axes a region draws against and whether a bound series is hidden. Series boundaries carry
// their series' axes, so a disagreeing explicit region axis is a caller error.
export function resolve_fill_binding(region: FillRegion, series: readonly DataSeries[]) {
  const bound = [region.upper, region.lower].flatMap((boundary) =>
    typeof boundary === `object` && boundary.type === `series`
      ? (resolve_series_ref(boundary, series) ?? [])
      : [],
  )
  const pick = <Key extends `x_axis` | `y_axis`>(
    key: Key,
    fallback: NonNullable<DataSeries[Key]>,
  ) => {
    const axes = new Set([region[key], ...bound.map((srs) => srs[key] ?? fallback)])
    axes.delete(undefined)
    if (axes.size > 1) {
      throw new Error(
        `Fill region ${region.id ?? region.label ?? ``} spans ${key} values ${[...axes].join(` and `)}: its series boundaries and ${key} must agree`,
      )
    }
    return [...axes][0] ?? fallback
  }
  return {
    x_axis: pick(`x_axis`, `x`),
    y_axis: pick(`y_axis`, `y`),
    series_hidden: bound.some((srs) => srs.visible === false),
  }
}

// Only off-knot queries need an interpolated value. Use the same neighbour window
// as shared hover, without allocating per-point slopes or parallel x/y arrays.
export function boundary_value(
  { points, curve, axes }: ResolvedBoundary,
  coord_x: number,
  side: -1 | 0 | 1 = 0,
): number {
  if (coord_x < points[0][0] || (coord_x === points[0][0] && side !== 1)) return points[0][1]
  // At a jump, a conditional fill needs the limit from inside the interval.
  if (side === -1 && curve === `step-after`)
    return points[partition_point(points, (point) => point[0] < coord_x) - 1][1]
  const idx = partition_point(points, (point) => point[0] <= coord_x)
  if (idx === points.length) return points[idx - 1][1]
  if (side === 1 && curve === `step-before`) return points[idx][1]
  if (points[idx - 1][0] === coord_x) return points[idx - 1][1]
  const interpolation = is_local_curve(curve) ? curve : `monotone`
  if (!axes || curve === `step-before` || curve === `step-after`)
    return line_crossing(points, idx, `x`, coord_x, interpolation)
  // d3 interpolates after scaling. Transform only the neighbours the curve uses.
  const start = Math.max(0, idx - 2)
  const window = points
    .slice(start, idx + 2)
    .map(([pos_x, pos_y]): Vec2 => [axes.x.forward(pos_x), axes.y.forward(pos_y)])
  return axes.y.inverse(
    line_crossing(window, idx - start, `x`, axes.x.forward(coord_x), interpolation),
  )
}

// True when a boundary carries its own x (series or data-with-x), so it needs no companion x
const defines_own_x = (boundary: FillBoundary): boolean =>
  typeof boundary !== `number` &&
  (boundary.type === `series` || (boundary.type === `data` && boundary.x !== undefined))

// Already ordered columns (the common case) need no sort. Only the new points change.
function column_edge(
  x_values: NumericColumn,
  y_values: NumericColumn,
  curve: LineCurve = `monotone`,
): ResolvedBoundary | null {
  const points: Vec2[] = []
  let ascending = true
  let descending = true
  for (let idx = 0; idx < x_values.length; idx++) {
    const coord_x = x_values[idx]
    const coord_y = y_values[idx]
    if (!Number.isFinite(coord_x) || !Number.isFinite(coord_y)) continue
    if (points.length) {
      const previous = points[points.length - 1][0]
      if (coord_x < previous) ascending = false
      if (coord_x > previous) descending = false
    }
    points.push([coord_x, coord_y])
  }
  if (!points.length) return null
  const sorted = ascending
    ? points
    : descending
      ? points.toReversed()
      : points.toSorted((left, right) => left[0] - right[0])
  return { points: sorted, curve, index_x: x_values, descending: !ascending && descending }
}

interface DomainContext {
  x_domain: Vec2
  x_scale_type?: ScaleType
  y_domain: Vec2
  y_scale_type?: ScaleType
  y2_domain?: Vec2
}

// Resolve a boundary to native points + curve in data coordinates. `companion_x` supplies x
// positions for boundaries that don't define their own (constant/axis/function/data-without-x).
export function resolve_boundary_points(
  boundary: FillBoundary,
  series: readonly DataSeries[],
  domains: DomainContext,
  companion_x?: NumericColumn | null,
): ResolvedBoundary | null {
  // x positions data-without-x values align to, else the x domain (ascending even when reversed)
  const span_xs = companion_x?.length ? companion_x : range_bounds(domains.x_domain)
  // finite x extent flat and function edges span (companion x may be unsorted or gapped)
  const [x_start, x_end] = array_extent(span_xs)

  // flat horizontal edge at constant y (number / constant / axis boundaries)
  const flat_edge = (coord_y: number): ResolvedBoundary | null =>
    Number.isFinite(coord_y)
      ? {
          points: [
            [x_start, coord_y],
            [x_end, coord_y],
          ],
          curve: `linear`,
        }
      : null

  if (typeof boundary === `number`) return flat_edge(boundary)
  if (boundary.type === `series`) {
    const resolved = resolve_series_ref(boundary, series)
    if (!resolved) return null
    assert_series_lengths(resolved)
    return column_edge(resolved.x, resolved.y, curve_name(resolved.line_style?.curve))
  }
  if (boundary.type === `constant`) return flat_edge(boundary.value)
  if (boundary.type === `axis`) {
    return flat_edge(
      boundary.value ??
        (boundary.axis === `y2` ? domains.y2_domain?.[0] : undefined) ??
        domains.y_domain[0],
    )
  }
  if (boundary.type === `function`) {
    // sample densely and evenly along the axis so the traced curve hugs the function
    const { forward, inverse } = axis_transform(domains.x_scale_type)
    const [pos_0, pos_1] = [forward(x_start), forward(x_end)]
    const steps = 100
    const points: Vec2[] = []
    for (let idx = 0; idx <= steps; idx++) {
      // the transform can round the ends off
      const coord_x =
        idx === 0
          ? x_start
          : idx === steps
            ? x_end
            : inverse(pos_0 + ((pos_1 - pos_0) * idx) / steps)
      const coord_y = boundary.fn(coord_x)
      if (Number.isFinite(coord_y)) points.push([coord_x, coord_y])
    }
    return points.length ? { points, curve: `monotone` } : null
  }
  if (boundary.type === `data`) {
    if (boundary.values.length === 0) return null
    if (boundary.x) {
      const { x: coord_x, values } = boundary
      assert_aligned_lengths(`Fill boundary`, { x: coord_x, values })
      return column_edge(coord_x, values)
    }
    // No x: spread the values evenly along the companion's x positions (or the x domain),
    // interpolating between them, so equal lengths align by index and no two values share an x
    if (boundary.values.length === span_xs.length) return column_edge(span_xs, boundary.values)
    const last_value_idx = Math.max(1, boundary.values.length - 1)
    const positions = Array.from(boundary.values, (_, idx) => {
      const frac_idx = (idx * (span_xs.length - 1)) / last_value_idx // exact at equal lengths
      const lower_idx = Math.floor(frac_idx)
      const x_lo = span_xs[lower_idx]
      const frac = frac_idx - lower_idx
      // on a knot take its x outright: 0 * a gap's NaN neighbour would still be NaN
      return frac === 0 ? x_lo : x_lo + frac * (span_xs[lower_idx + 1] - x_lo)
    })
    return column_edge(positions, boundary.values)
  }
  return null
}

// Clipping a step would move its midpoint. Place each jump explicitly in axis
// space before clipping, then hold the new value up to the following jump.
function place_steps(edge: ResolvedBoundary, keep_knots: boolean) {
  const { points } = edge
  const { forward, inverse } = edge.axes?.x ?? axis_transform()
  const fixed = [points[0]]
  for (let idx = 1; idx < points.length; idx++) {
    const [coord_x, coord_y] = points[idx]
    fixed.push([inverse((forward(points[idx - 1][0]) + forward(coord_x)) / 2), coord_y])
    // A predicate can depend on x alone, so keep sampling it at the original knots.
    if (keep_knots && idx < points.length - 1) fixed.push(points[idx])
  }
  fixed.push(points[points.length - 1])
  edge.points = fixed
  edge.curve = `step-after`
}

function clip_boundary(edge: ResolvedBoundary, start: number, end: number): Vec2[] {
  const { points } = edge
  if (start === points[0][0] && end === points[points.length - 1][0]) return points
  const inside = points.slice(
    partition_point(points, (point) => point[0] <= start),
    partition_point(points, (point) => point[0] < end),
  )
  return [[start, boundary_value(edge, start)], ...inside, [end, boundary_value(edge, end)]]
}

// Split the overlap into x-intervals where region.where passes (whole overlap when no condition)
function where_intervals(
  upper: ResolvedBoundary,
  lower: ResolvedBoundary,
  start_x: number,
  end_x: number,
  where: FillRegion[`where`],
): Vec2[] {
  if (!where) return [[start_x, end_x]]
  // detection grid: native x of both boundaries within the overlap, plus the endpoints
  const knots = new Set([start_x, end_x])
  for (const { points } of [upper, lower]) {
    for (const [coord_x] of points)
      if (coord_x > start_x && coord_x < end_x) knots.add(coord_x)
  }
  const steps = [upper, lower].some(
    ({ curve }) => curve === `step-before` || curve === `step-after`,
  )
  const passes = (coord_x: number, side: -1 | 0 | 1) =>
    where(coord_x, boundary_value(upper, coord_x, side), boundary_value(lower, coord_x, side))
  const grid = sorted_numbers(knots)
  const intervals: Vec2[] = []
  let inside = passes(start_x, 1)
  let start = start_x
  for (let idx = 1; idx < grid.length; idx++) {
    let left = grid[idx - 1]
    let right = grid[idx]
    if (steps && idx > 1) {
      const after_jump = passes(left, 1)
      if (inside && !after_jump) intervals.push([start, left])
      if (!inside && after_jump) start = left
      inside = after_jump
    }
    if (passes(right, -1) === inside) continue
    for (let iter = 0; iter < 24; iter++) {
      const axis = upper.axes?.x
      const mid = axis
        ? axis.inverse((axis.forward(left) + axis.forward(right)) / 2)
        : (left + right) / 2
      if (passes(mid, 0) === inside) left = mid
      else right = mid
    }
    const cross = (left + right) / 2
    if (inside) intervals.push([start, cross])
    else start = cross
    inside = !inside
  }
  if (inside) intervals.push([start, end_x])
  return intervals
}

// Compute renderable fill segments (data coordinates) for a region.
// Handles boundary resolution, x-overlap clipping, where-segmentation and y_range clamping.
export function compute_fill_segments(
  region: FillRegion,
  series: readonly DataSeries[],
  domains: DomainContext,
): FillSegment[] {
  if (region.polygon) return []
  // Resolve self-defining boundaries (series / data-with-x) first; companion-relative ones
  // (constant/axis/function/data-without-x) then borrow the other's x positions.
  let upper = defines_own_x(region.upper)
    ? resolve_boundary_points(region.upper, series, domains)
    : null
  let lower = defines_own_x(region.lower)
    ? resolve_boundary_points(region.lower, series, domains)
    : null
  const own_x = (edge: ResolvedBoundary | null) =>
    edge?.index_x ?? edge?.points.map((point) => point[0])
  upper ??= resolve_boundary_points(region.upper, series, domains, own_x(lower))
  lower ??= resolve_boundary_points(region.lower, series, domains, own_x(upper))
  if (!upper || !lower) return []

  // x-overlap = intersection of both x-domains, constrained by region.x_range
  const [x_lo, x_hi] = region.x_range ?? [null, null]
  const start_x = Math.max(upper.points[0][0], lower.points[0][0], x_lo ?? -Infinity)
  const end_x = Math.min(
    upper.points[upper.points.length - 1][0],
    lower.points[lower.points.length - 1][0],
    x_hi ?? Infinity,
  )
  if (!(end_x > start_x)) return []

  const override = region.curve == null ? null : curve_name(region.curve, `fill`)
  const { x_scale_type, y_scale_type, y_domain } = domains
  const nonlinear = (type?: ScaleType) =>
    type === `log` || get_scale_type_name(type) === `arcsinh`
  if (nonlinear(x_scale_type) || nonlinear(y_scale_type)) {
    const y_axis = axis_transform(y_scale_type)
    y_axis.forward = log_floor_scale(y_axis.forward, y_scale_type, y_domain)
    upper.axes = { x: axis_transform(x_scale_type), y: y_axis }
    lower.axes = upper.axes
  }
  for (const edge of [upper, lower]) {
    const curve = override ?? edge.curve
    edge.curve = edge.descending ? reverse_step(curve) : curve
    const { points } = edge
    const clipped = start_x !== points[0][0] || end_x !== points[points.length - 1][0]
    if (curve === `step` && (clipped || region.where)) place_steps(edge, Boolean(region.where))
  }
  const [y_min, y_max] = region.y_range ?? [null, null]
  const clamp_y = ([coord_x, coord_y]: Vec2): Vec2 => [
    coord_x,
    Math.min(y_max ?? Infinity, Math.max(y_min ?? -Infinity, coord_y)),
  ]
  return where_intervals(upper, lower, start_x, end_x, region.where).map(([start, end]) => {
    const up_pts = clip_boundary(upper, start, end)
    const lo_pts = clip_boundary(lower, start, end)
    return {
      upper: region.y_range ? up_pts.map(clamp_y) : up_pts,
      lower: region.y_range ? lo_pts.map(clamp_y) : lo_pts,
      upper_curve: upper.curve,
      lower_curve: lower.curve,
    }
  })
}

// === Path generation ===

// SVG paths of a fill segment: its closed area and the lines along its edges. A polygon's outline
// is its only edge.
export type FillPaths = { area: string; upper: string; lower: string }

// Closed path through a polygon's vertices, straight between them. Null below 3 drawable ones.
export function polygon_paths(
  polygon: readonly (readonly [number, number])[],
  x_scale: (value: number) => number,
  y_scale: (value: number) => number,
): FillPaths | null {
  const vertices = polygon
    .map(([coord_x, coord_y]) => [x_scale(coord_x), y_scale(coord_y)])
    .filter((vertex) => vertex.every(Number.isFinite))
  if (vertices.length < 3) return null
  const area = `M${vertices.join(`L`)}Z`
  return { area, upper: area, lower: `` }
}

// Project points while tracing the path, without building two extra arrays of pixel coordinates.
export function fill_paths(
  { upper, lower, upper_curve, lower_curve }: FillSegment,
  x_scale: (value: number) => number,
  y_scale: (value: number) => number,
): FillPaths | null {
  if (upper.length < 2 || lower.length < 2) return null
  const x_of = (point: Vec2) => x_scale(point[0])
  const y_of = (point: Vec2) => y_scale(point[1])
  const upper_path = line_path(upper, line_curve_factory(upper_curve, `fill`), x_of, y_of)
  const lower_path = line_path(
    lower.toReversed(),
    line_curve_factory(reverse_step(lower_curve), `fill`),
    x_of,
    y_of,
  )
  if (!upper_path || !lower_path) return null
  // join upper end -> lower end (drop the lower path's leading "M"), then close to upper start
  const area = `${upper_path}L${lower_path.slice(1)}Z`
  return { area, upper: upper_path, lower: lower_path }
}

// Convert an ErrorBand convenience type to a full FillRegion (carrying the series x so the band
// traces the central series exactly). Errors resolve like error bars: absolute magnitudes,
// non-finite ones as 0, and per-point arrays must match the series length.
export function convert_error_band_to_fill_region(
  error_band: ErrorBand,
  series: readonly DataSeries[],
): FillRegion | null {
  const resolved = resolve_series_ref(error_band.series, series)
  if (!resolved) return null

  const { x: coord_x, y: coord_y } = resolved
  const where = `Error band ${error_band.id ?? error_band.label ?? ``}`.trim()
  const get_error = error_getter(error_band.error)
  // untyped (Python/JSON) hosts can omit the required `error`
  if (!get_error) throw new TypeError(`${where} has no error values`)
  assert_aligned_lengths(
    where,
    Object.fromEntries([[`y`, coord_y], ...error_lengths(error_band.error, `error`)]),
  )
  // [lower, upper] magnitudes below and above each finite y; gaps stay gaps
  const edge = (side: 0 | 1, direction: 1 | -1): number[] =>
    Array.from(coord_y, (val, idx) =>
      Number.isFinite(val) ? val + direction * get_error(idx)[side] : NaN,
    )

  return {
    id: error_band.id,
    label: error_band.label,
    // A band lives on its series' axes and disappears with it (its legend entry greys out)
    x_axis: resolved.x_axis ?? `x`,
    y_axis: resolved.y_axis ?? `y`,
    visible: resolved.visible !== false,
    // band edges are data boundaries (default monotone); inherit the central series' line
    // curve so the band traces with the same curve as the line it brackets
    curve: curve_name(resolved.line_style?.curve),
    upper: { type: `data`, x: coord_x, values: edge(1, 1) },
    lower: { type: `data`, x: coord_x, values: edge(0, -1) },
    fill: error_band.fill ?? `#4e79a7`,
    pattern: error_band.pattern,
    fill_opacity: error_band.fill_opacity ?? 0.3,
    edge_style: error_band.edge_style,
    show_in_legend: error_band.show_in_legend ?? true,
  }
}

// Type guard to check if fill is a gradient
export const is_fill_gradient = (
  fill: string | FillGradient | undefined,
): fill is FillGradient =>
  typeof fill === `object` && fill !== null && `type` in fill && `stops` in fill
