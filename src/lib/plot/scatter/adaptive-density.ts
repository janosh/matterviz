import { clamp } from 'svelte-widgets/utils'
import { zero_if_negligible } from '#lib/labels.ts'
import { partition_point, type Point2D, type Vec2 } from '#lib/math.ts'
import {
  axis_transform,
  range_bounds,
  validate_log_range,
} from '#lib/plot/core/interactions.ts'
import type { Rect } from '#lib/plot/core/layout.ts'
import type { ColorScale, ScaleType } from '#lib/plot/core/types.ts'
import { assert_series_lengths, get_scale_type_name } from '#lib/plot/core/types.ts'

export type NumericArray = ArrayLike<number>

export interface DensePointSeries<Metadata = Record<string, unknown>> {
  id?: string | number
  label?: string
  x: NumericArray
  y: NumericArray
  metadata?: Metadata[] | Metadata
  point_ids?: ArrayLike<string | number>
  size_values?: ArrayLike<number | null>
  color?: string
  // Opt into separate density bins and a color scale for this series.
  density_color_scale?: ColorScale
}

export interface DenseInternalPoint<Metadata = Record<string, unknown>> {
  x: number
  y: number
  series_idx: number
  point_idx: number
  metadata?: Metadata
  point_id?: string | number
  size_value?: number | null
  cx: number
  cy: number
}

// Cache once per dataset. Unordered/non-finite x values use the ordinary range scan.
export const series_x_order = (series: readonly DensePointSeries<unknown>[]): (-1 | 0 | 1)[] =>
  series.map(({ x: coord_x }) => {
    if (!coord_x.length) return 0
    let previous = coord_x[0]
    if (!Number.isFinite(previous)) return 0
    let ascending = true
    let descending = true
    for (let idx = 1; idx < coord_x.length; idx++) {
      const value = coord_x[idx]
      if (!Number.isFinite(value)) return 0
      ascending &&= value >= previous
      descending &&= value <= previous
      previous = value
      if (!ascending && !descending) return 0
    }
    return ascending ? 1 : -1
  })

const x_window = (values: NumericArray, min: number, max: number, order: -1 | 0 | 1): Vec2 =>
  order === 0 || Number.isNaN(min) || Number.isNaN(max)
    ? [0, values.length]
    : [
        partition_point(values, (value) => (order > 0 ? value < min : value > max)),
        partition_point(values, (value) => (order > 0 ? value <= max : value >= min)),
      ]

interface DensityBinResult {
  counts: Uint32Array
  series_bins?: { counts: Uint32Array; first_point_idxs: Int32Array; max_count: number }[]
  first_point_idxs: Int32Array
  first_series_idxs: Int32Array
  max_count: number
  visible_count: number
  x_bins: number
  y_bins: number
}

export interface DensityBin {
  series_idx?: number
  x_bin: number
  y_bin: number
  count: number
  x_range: Vec2
  y_range: Vec2
}

// Monotonic transform pair: density bins are uniform in transformed (scale) space so
// they align with the axis pixel grid on log/arcsinh axes
type BinTransform = ReturnType<typeof axis_transform>
type BinTransforms = { x?: BinTransform; y?: BinTransform }

const identity = axis_transform()

// Compute the scale once per axis, even when exporting every occupied bin.
const bin_edge = (txf: BinTransform | undefined, range: Vec2, n_bins: number) => {
  const transform = txf ?? identity
  const [t_min, t_max] = range_bounds(range).map(transform.forward)
  const step = (t_max - t_min || 1) / n_bins
  // An edge meant to sit on 0 lands a few ulps off (-4.9 + 7 * 0.7 = -8.9e-16), which the
  // tooltip would print as a bin starting at -8.88e-16, so snap it within a step's millionth
  return (idx: number) => transform.inverse(zero_if_negligible(t_min + idx * step, step))
}

const get_metadata_at = <Metadata>(
  metadata: DensePointSeries<Metadata>[`metadata`],
  point_idx: number,
): Metadata | undefined => (Array.isArray(metadata) ? metadata[point_idx] : metadata)

const in_bounds = (value: number, min: number, max: number): boolean =>
  Number.isFinite(value) && value >= min && value <= max

const value_bin = (value: number, min: number, span: number, bins: number): number =>
  clamp(Math.floor(((value - min) / span) * bins), 0, bins - 1)

const padded_extent = (
  min: number,
  max: number,
  scale_type?: ScaleType,
  range_padding = 0.05,
): Vec2 => {
  const type_name = get_scale_type_name(scale_type)
  const log_scale = type_name === `log`
  if (!Number.isFinite(min) || !Number.isFinite(max)) return log_scale ? [1, 10] : [0, 1]

  const { forward, inverse } = axis_transform(scale_type)
  const finite = (val: number) => clamp(val, -Number.MAX_VALUE, Number.MAX_VALUE)
  const t_min = forward(min)
  const t_max = forward(max)
  if (t_min === t_max) {
    if (log_scale) {
      return validate_log_range([
        Math.max(Number.MIN_VALUE, min / Math.sqrt(10)),
        min * Math.sqrt(10),
      ])
    }
    // Linear pads grow to 5% of the value past |10|: a fixed ±0.5 rounds away on huge values
    // (1e20 - 0.5 === 1e20, a zero-width domain). Arcsinh pads its own transform space.
    const half = type_name === `arcsinh` ? 0.5 : Math.max(0.5, Math.abs(t_min) * 0.05)
    return [finite(inverse(t_min - half)), finite(inverse(t_max + half))]
  }
  const padding = (t_max - t_min) * range_padding
  if (log_scale)
    return validate_log_range([inverse(t_min - padding), inverse(t_max + padding)])
  return [finite(inverse(t_min - padding)), finite(inverse(t_max + padding))]
}

export function series_extents(
  series: readonly DensePointSeries[],
  x_scale_type?: ScaleType,
  y_scale_type?: ScaleType,
  range_padding = 0.05,
): { x: Vec2; y: Vec2 } {
  series.forEach(assert_series_lengths)
  let x_min = Infinity
  let x_max = -Infinity
  let y_min = Infinity
  let y_max = -Infinity
  const log_x = get_scale_type_name(x_scale_type) === `log`
  const log_y = get_scale_type_name(y_scale_type) === `log`

  // Hoist the coordinate arrays: on a $state series `srs.x` is a reactive read, which per
  // point dominated a 1M-point mount. Typed arrays (as dense series use) aren't proxied, so
  // indexing them is then plain; a deep-$state number[] still reads reactively per element.
  for (const { x: xs, y: ys } of series) {
    const n_points = xs.length
    for (let idx = 0; idx < n_points; idx++) {
      const coord_x = xs[idx]
      const coord_y = ys[idx]
      if (!Number.isFinite(coord_x) || !Number.isFinite(coord_y)) continue
      if ((log_x && coord_x <= 0) || (log_y && coord_y <= 0)) continue
      if (coord_x < x_min) x_min = coord_x
      if (coord_x > x_max) x_max = coord_x
      if (coord_y < y_min) y_min = coord_y
      if (coord_y > y_max) y_max = coord_y
    }
  }

  return {
    x: padded_extent(x_min, x_max, x_scale_type, range_padding),
    y: padded_extent(y_min, y_max, y_scale_type, range_padding),
  }
}

// Budget the pooled grid (three 32-bit columns) and any extra colored grids (two each).
const MAX_DENSITY_BYTES = 240e6

export function bin_points(
  series: readonly DensePointSeries[],
  x_range: Vec2,
  y_range: Vec2,
  x_bins: number,
  y_bins: number,
  transforms?: BinTransforms,
  x_order: readonly (-1 | 0 | 1)[] = [],
  separate_series = false,
): DensityBinResult {
  series.forEach(assert_series_lengths)
  const cells = x_bins * y_bins
  const share_grid = separate_series && series.length === 1
  const split = separate_series && !share_grid
  const bytes = cells * (12 + (split ? 8 * series.length : 0))
  if (!Number.isFinite(bytes) || bytes > MAX_DENSITY_BYTES) {
    throw new Error(
      `bin_points: ${x_bins} x ${y_bins} bins need ${Math.ceil(bytes / 1e6)} MB, past the ${MAX_DENSITY_BYTES / 1e6} MB cap. Raise density.bin_px or shrink the plot.`,
    )
  }
  const counts = new Uint32Array(cells)
  // Collect colored strips in the same pass; their series index is implicit.
  const series_bins = split
    ? series.map(() => ({
        counts: new Uint32Array(cells),
        first_point_idxs: new Int32Array(cells),
        max_count: 0,
      }))
    : undefined
  const first_point_idxs = new Int32Array(counts.length)
  const first_series_idxs = new Int32Array(counts.length)
  const [x_min, x_max] = range_bounds(x_range)
  const [y_min, y_max] = range_bounds(y_range)
  // Bin in transformed (scale) space so bins align with the axis pixel grid
  const x_fwd = transforms?.x?.forward ?? identity.forward
  const y_fwd = transforms?.y?.forward ?? identity.forward
  const t_x_min = x_fwd(x_min)
  const t_y_min = y_fwd(y_min)
  const x_bin_scale = x_bins / (x_fwd(x_max) - t_x_min || 1)
  const y_bin_scale = y_bins / (y_fwd(y_max) - t_y_min || 1)
  const last_x_bin = x_bins - 1
  const last_y_bin = y_bins - 1
  let visible_count = 0
  let max_count = 0

  for (let series_idx = 0; series_idx < series.length; series_idx++) {
    const { x: xs, y: ys } = series[series_idx] // hoisted, see series_extents
    const series_bin = series_bins?.[series_idx]
    const [start, end] = x_window(xs, x_min, x_max, x_order[series_idx] ?? 0)
    for (let point_idx = start; point_idx < end; point_idx++) {
      const coord_x = xs[point_idx]
      const coord_y = ys[point_idx]
      if (!in_bounds(coord_x, x_min, x_max) || !in_bounds(coord_y, y_min, y_max)) continue

      const raw_x_bin = Math.floor((x_fwd(coord_x) - t_x_min) * x_bin_scale)
      const raw_y_bin = Math.floor((y_fwd(coord_y) - t_y_min) * y_bin_scale)
      const x_bin = raw_x_bin < 0 ? 0 : raw_x_bin > last_x_bin ? last_x_bin : raw_x_bin
      const y_bin = raw_y_bin < 0 ? 0 : raw_y_bin > last_y_bin ? last_y_bin : raw_y_bin
      const idx = y_bin * x_bins + x_bin
      const count = ++counts[idx]
      if (series_bin) {
        const series_count = ++series_bin.counts[idx]
        if (series_count === 1) series_bin.first_point_idxs[idx] = point_idx
        if (series_count > series_bin.max_count) series_bin.max_count = series_count
      }
      if (count === 1) {
        first_series_idxs[idx] = series_idx
        first_point_idxs[idx] = point_idx
      }
      visible_count++
      if (count > max_count) max_count = count
    }
  }

  return {
    counts,
    series_bins: share_grid ? [{ counts, first_point_idxs, max_count }] : series_bins,
    first_point_idxs,
    first_series_idxs,
    max_count,
    visible_count,
    x_bins,
    y_bins,
  }
}

// Bin indices are canonical — bin 0 is the DATA MINIMUM, since bin_points sorts the range
// through range_bounds — but the canvas grid is purely positional, so a descending range
// (e.g. [10, 0]) mirrors the bins against their own axis. Screen rows additionally run
// opposite to ascending data Y. Self-inverse, so the same call maps a bin to its screen cell
// and a hit-tested screen cell back to its bin.
export const density_screen_cell = (
  x_bin: number,
  y_bin: number,
  x_bins: number,
  y_bins: number,
  x_range: Vec2,
  y_range: Vec2,
): Vec2 => [
  x_range[0] > x_range[1] ? x_bins - 1 - x_bin : x_bin,
  y_range[0] > y_range[1] ? y_bin : y_bins - 1 - y_bin,
]

export function density_bin_at_point(
  density: DensityBinResult,
  pointer: Point2D,
  plot_rect: Rect,
  x_range: Vec2,
  y_range: Vec2,
  transforms?: BinTransforms,
): DensityBin | null {
  const rel_x = pointer.x - plot_rect.x
  const rel_y = pointer.y - plot_rect.y
  if (rel_x < 0 || rel_y < 0 || rel_x >= plot_rect.width || rel_y >= plot_rect.height) {
    return null
  }

  const [x_bin, y_bin] = density_screen_cell(
    value_bin(rel_x, 0, plot_rect.width || 1, density.x_bins),
    value_bin(rel_y, 0, plot_rect.height || 1, density.y_bins),
    density.x_bins,
    density.y_bins,
    x_range,
    y_range,
  )
  const count = density.counts[y_bin * density.x_bins + x_bin]
  if (!count) return null

  const x_edge = bin_edge(transforms?.x, x_range, density.x_bins)
  const y_edge = bin_edge(transforms?.y, y_range, density.y_bins)
  return {
    x_bin,
    y_bin,
    count,
    x_range: [x_edge(x_bin), x_edge(x_bin + 1)],
    y_range: [y_edge(y_bin), y_edge(y_bin + 1)],
  }
}

export const should_render_points = (
  visible_count: number,
  plot_area_px: number,
  max_points: number,
  max_points_per_px: number,
): boolean =>
  visible_count <= max_points ||
  (plot_area_px > 0 && visible_count / plot_area_px <= max_points_per_px)

const internal_point = <Metadata>(
  srs: DensePointSeries<Metadata>,
  series_idx: number,
  point_idx: number,
  x_scale: (value: number) => number,
  y_scale: (value: number) => number,
): DenseInternalPoint<Metadata> => {
  const coord_x = srs.x[point_idx]
  const coord_y = srs.y[point_idx]
  return {
    x: coord_x,
    y: coord_y,
    cx: x_scale(coord_x),
    cy: y_scale(coord_y),
    series_idx,
    point_idx,
    metadata: get_metadata_at(srs.metadata, point_idx),
    point_id: srs.point_ids?.[point_idx],
    size_value: srs.size_values?.[point_idx],
  }
}

// Finite in-range points of every series, streamed so consumers that stop early (label
// budgets) or feed a grid never materialize the full visible set
export function* visible_points<Metadata>(
  series: readonly DensePointSeries<Metadata>[],
  x_range: Vec2,
  y_range: Vec2,
  x_scale: (value: number) => number,
  y_scale: (value: number) => number,
  x_order: readonly (-1 | 0 | 1)[] = [],
): Generator<DenseInternalPoint<Metadata>> {
  const [x_min, x_max] = range_bounds(x_range)
  const [y_min, y_max] = range_bounds(y_range)
  for (let series_idx = 0; series_idx < series.length; series_idx++) {
    const srs = series[series_idx]
    const { x: xs, y: ys } = srs // hoisted, see series_extents
    const [start, end] = x_window(xs, x_min, x_max, x_order[series_idx] ?? 0)
    for (let point_idx = start; point_idx < end; point_idx++) {
      const coord_x = xs[point_idx]
      const coord_y = ys[point_idx]
      if (!in_bounds(coord_x, x_min, x_max) || !in_bounds(coord_y, y_min, y_max)) continue
      yield internal_point(srs, series_idx, point_idx, x_scale, y_scale)
    }
  }
}

export function first_point_in_bin<Metadata>(
  series: readonly DensePointSeries<Metadata>[],
  density: DensityBinResult,
  bin: Pick<DensityBin, `x_bin` | `y_bin` | `series_idx`>,
  x_scale: (value: number) => number,
  y_scale: (value: number) => number,
): DenseInternalPoint<Metadata> | null {
  const idx = bin.y_bin * density.x_bins + bin.x_bin
  const grid = bin.series_idx === undefined ? density : density.series_bins?.[bin.series_idx]
  if (!grid?.counts[idx]) return null
  const series_idx = bin.series_idx ?? density.first_series_idxs[idx]
  const point_idx = grid.first_point_idxs[idx]
  const srs = series[series_idx]
  return srs ? internal_point(srs, series_idx, point_idx, x_scale, y_scale) : null
}

// Non-empty density bins as table rows for CSV export: one row per bin per series when the
// series are binned separately, else one pooled row (series `all`) per bin
export function density_bin_rows(
  density: DensityBinResult,
  x_range: Vec2,
  y_range: Vec2,
  transforms: BinTransforms | undefined,
  series_labels: readonly string[],
): (string | number)[][] {
  const grids = density.series_bins?.map(
    (grid, idx) => [series_labels[idx], grid] as const,
  ) ?? [[`all`, density] as const]
  const rows: (string | number)[][] = []
  const x_edge = bin_edge(transforms?.x, x_range, density.x_bins)
  const y_edge = bin_edge(transforms?.y, y_range, density.y_bins)
  for (const [label, { counts }] of grids) {
    for (let bin_idx = 0; bin_idx < counts.length; bin_idx++) {
      const count = counts[bin_idx]
      if (!count) continue
      const x_bin = bin_idx % density.x_bins
      const y_bin = Math.floor(bin_idx / density.x_bins)
      rows.push([
        label,
        x_edge(x_bin),
        x_edge(x_bin + 1),
        y_edge(y_bin),
        y_edge(y_bin + 1),
        count,
      ])
    }
  }
  return rows
}
