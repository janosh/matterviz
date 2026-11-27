// Pure data-shaping logic for BarPlot: categorical x-value normalization,
// auto-range computation (incl. stacked totals + zero-clamping), stacked-bar
// offsets and grouped-bar layout info.

import type { Vec2 } from '#lib/math.ts'
import { accumulate_error_extent, type ErrorValues } from '#lib/plot/core/error-bars.ts'
import {
  accumulate_extent,
  empty_extent,
  nice_range_from_extent,
} from '#lib/plot/core/scales.ts'
import {
  type AxisConfig,
  type BarMode,
  type BarSeries,
  type NumericColumn,
  type Orientation,
  type ScaleType,
  assert_series_lengths,
  get_scale_type_name,
  is_time_scale,
} from '#lib/plot/core/types.ts'

// Internal series shape with guaranteed numeric x (string categories mapped to integer indices)
export type NumericBarSeries<Metadata = Record<string, unknown>> = Omit<
  BarSeries<Metadata>,
  `x`
> & { x: NumericColumn }

const DEFAULT_CATEGORY_WIDTH = 0.75

// Bar width in category-axis units: the series' scalar or per-bar width, else 0.5
export const bar_width_at = (
  { bar_width }: Pick<BarSeries, `bar_width`>,
  bar_idx: number,
): number => (Array.isArray(bar_width) ? bar_width[bar_idx] : bar_width) ?? 0.5

// Map string x values (categories) to integer indices shared across all series.
// Numeric-only input is passed through unchanged (same array identity).
export function normalize_categorical<Metadata = Record<string, unknown>>(
  series: readonly BarSeries<Metadata>[],
  explicit_categories?: readonly string[],
): { category_list: string[]; internal_series: NumericBarSeries<Metadata>[] } {
  series.forEach(assert_series_lengths)
  const is_categorical = series.some(({ x: x_values }) => {
    // indexed: typed-array x (numeric positions only) has no Array methods to call
    for (const val of x_values) if (typeof val === `string`) return true
    return false
  })
  const category_list = !is_categorical
    ? []
    : explicit_categories?.length
      ? [...explicit_categories]
      : [...new Set(series.flatMap((srs) => Array.from(srs.x, String)))]

  // safe: when no categories were found, all x values are numeric
  if (category_list.length === 0)
    return { category_list, internal_series: series as NumericBarSeries<Metadata>[] }

  const category_indices = category_list.map((_, idx) => idx)
  const internal_series = series.map((srs) => {
    const orig_map = new Map(Array.from(srs.x, (val, idx) => [String(val), idx] as const))
    if (orig_map.size < srs.x.length) {
      console.warn(
        `BarPlot: series "${srs.label ?? `?`}" has duplicate x values — last occurrence wins`,
      )
    }
    // Resolve original index for each category (undefined if series lacks it)
    const orig_indices = category_list.map((cat) => orig_map.get(cat))
    const remap = <T>(arr: ArrayLike<T> | null | undefined, fallback: T): T[] =>
      orig_indices.map((original_idx) =>
        original_idx != null ? (arr?.[original_idx] ?? fallback) : fallback,
      )
    // Reorder a per-point prop that may be a single value (broadcast, left as-is) or an
    // array (must follow the category reordering, else point styles misalign with bars)
    const remap_per_point = <T>(prop: T[] | T | undefined): T[] | T | undefined =>
      Array.isArray(prop) ? (remap<T | undefined>(prop, undefined) as T[]) : prop
    const meta_arr = Array.isArray(srs.metadata) ? srs.metadata : null
    // Errors follow their bars; a category the series lacks draws a 0-height bar with no error
    const remap_side = (side: number | readonly number[]) =>
      typeof side === `number` ? side : remap(side, 0)
    const remap_error = (error: ErrorValues): ErrorValues =>
      typeof error === `object` && `upper` in error
        ? { upper: remap_side(error.upper), lower: remap_side(error.lower) }
        : remap_side(error)
    return {
      ...srs,
      x: category_indices,
      y: remap(srs.y, srs.render_mode === `line` ? NaN : 0),
      labels: remap(srs.labels, null),
      metadata: orig_indices.map((original_idx) =>
        original_idx != null ? (meta_arr ? meta_arr[original_idx] : srs.metadata) : undefined,
      ) as Metadata[],
      point_style: remap_per_point(srs.point_style),
      point_hover: remap_per_point(srs.point_hover),
      point_label: remap_per_point(srs.point_label),
      point_offset: remap_per_point(srs.point_offset),
      bar_width: Array.isArray(srs.bar_width)
        ? remap(srs.bar_width, DEFAULT_CATEGORY_WIDTH)
        : (srs.bar_width ?? DEFAULT_CATEGORY_WIDTH),
      ...(srs.y_error != null && { y_error: remap_error(srs.y_error) }),
      ...(srs.color_values ? { color_values: remap(srs.color_values, null) } : {}),
      ...(srs.size_values ? { size_values: remap(srs.size_values, null) } : {}),
    }
  })
  return { category_list, internal_series }
}

// Which series draw against the secondary value axis: y2 for vertical bars, x2 for horizontal
export const on_secondary_value_axis = (
  srs: Pick<BarSeries, `x_axis` | `y_axis`>,
  orientation: Orientation,
): boolean => (orientation === `vertical` ? srs.y_axis === `y2` : srs.x_axis === `x2`)

type AxisLimit = [number | null, number | null]
type RangeAxis = Pick<AxisConfig, `range` | `scale_type` | `nice`>

export interface BarAutoRangeOpts<Metadata = Record<string, unknown>> {
  visible_series: readonly NumericBarSeries<Metadata>[]
  mode: BarMode
  orientation: Orientation
  range_padding: number
  category_count: number // > 0 gives the category axis a base range of [-0.5, count - 0.5]
  // Explicit ranges pin an axis; scale types pick log-safe fallbacks and time padding
  axes: Record<`x` | `x2` | `y` | `y2`, RangeAxis>
}

const empty_axis_range = (
  [lower, upper]: AxisLimit,
  scale_type: ScaleType,
  is_time = false,
): Vec2 => {
  if (get_scale_type_name(scale_type) === `log`) {
    if (lower !== null && lower > 0)
      return [lower, upper !== null && upper > 0 ? upper : lower * 10]
    if (upper !== null && upper > 0) return [upper / 10, upper]
    return [1, 10]
  }
  if (lower !== null && upper !== null) return [lower, upper]
  const span = is_time ? 86_400_000 : 1
  if (lower !== null) return [lower, lower + span]
  if (upper !== null) return [upper - span, upper]
  return [0, 1]
}

// Data-driven ranges for all four axes (horizontal bars: categories on y, values on x/x2).
// Stacked value ranges cover per-category positive and negative totals, and error bar ends;
// linear/arcsinh value axes reach 0 when all values share one sign and no range is pinned.
export function compute_bar_auto_ranges<Metadata = Record<string, unknown>>(
  opts: BarAutoRangeOpts<Metadata>,
): { x: Vec2; x2: Vec2; y: Vec2; y2: Vec2 } {
  const { visible_series, mode, orientation, range_padding, category_count, axes } = opts
  const vertical = orientation === `vertical`
  // One axis's values of the points finite on both axes
  const finite_values = ({ x: xs, y: ys }: NumericBarSeries<Metadata>, axis: `x` | `y`) => {
    const values: number[] = []
    for (let idx = 0; idx < xs.length; idx++)
      if (Number.isFinite(xs[idx]) && Number.isFinite(ys[idx]))
        values.push(axis === `x` ? xs[idx] : ys[idx])
    return values
  }
  const nice_range = (
    values: number[],
    { range: limit = [null, null], scale_type = `linear`, nice }: RangeAxis,
    is_time = false,
  ): Vec2 =>
    nice_range_from_extent(
      accumulate_extent(empty_extent(), values),
      limit,
      scale_type,
      range_padding,
      { is_time, nice },
    )

  const get_bar_edge_range = (
    series_list: readonly NumericBarSeries<Metadata>[],
    scale_type: ScaleType,
  ): Vec2 | null => {
    let min_bar_edge = Number.POSITIVE_INFINITY
    let max_bar_edge = Number.NEGATIVE_INFINITY
    const is_log = get_scale_type_name(scale_type) === `log`
    const usable = (edge: number) => Number.isFinite(edge) && (!is_log || edge > 0)
    for (const series of series_list) {
      if (series.render_mode === `line`) continue
      for (let bar_idx = 0; bar_idx < series.x.length; bar_idx++) {
        const x_val = series.x[bar_idx]
        if (!Number.isFinite(x_val) || !Number.isFinite(series.y[bar_idx])) continue
        const half_width = Math.abs(bar_width_at(series, bar_idx)) / 2
        const [left_edge, right_edge] = [x_val - half_width, x_val + half_width]
        if (usable(left_edge)) min_bar_edge = Math.min(min_bar_edge, left_edge)
        if (usable(right_edge)) max_bar_edge = Math.max(max_bar_edge, right_edge)
      }
    }
    return Number.isFinite(min_bar_edge) && Number.isFinite(max_bar_edge)
      ? [min_bar_edge, max_bar_edge]
      : null
  }

  const calc_value_range = (
    series_list: readonly NumericBarSeries<Metadata>[],
    axis: RangeAxis,
  ): Vec2 => {
    const { range: limit = [null, null], scale_type = `linear` } = axis
    const type_name = get_scale_type_name(scale_type)
    let values = series_list.flatMap((srs) => finite_values(srs, `y`))

    // In stacked mode, calculate stacked totals for accurate range (only for bars on the same axis)
    if (mode === `stacked`) {
      const stacked_totals = new Map<number, { pos: number; neg: number }>()
      // A log axis floors at its smallest value, not at 0, so it must reach every segment's
      // tip: sized by the totals alone, a stack's lower segments fell below the floor
      const segment_tips: number[] = []
      series_list
        .filter((srs) => srs.render_mode !== `line`)
        .forEach((srs) => {
          for (let idx = 0; idx < srs.x.length; idx++) {
            const [x_val, y_val] = [srs.x[idx], srs.y[idx]]
            if (!Number.isFinite(x_val) || !Number.isFinite(y_val)) continue
            const totals = stacked_totals.get(x_val) ?? { pos: 0, neg: 0 }
            if (y_val >= 0) totals.pos += y_val
            else totals.neg += y_val
            stacked_totals.set(x_val, totals)
            if (type_name === `log`) segment_tips.push(totals.pos)
          }
        })

      // Replace values with stacked totals + line series (which don't stack)
      values = [
        ...segment_tips,
        ...Array.from(stacked_totals.values()).flatMap(({ pos, neg }) => [
          ...(pos > 0 ? [pos] : []),
          ...(neg < 0 ? [neg] : []),
        ]),
        ...series_list
          .filter((srs) => srs.render_mode === `line`)
          .flatMap((srs) => finite_values(srs, `y`)),
      ]
    }

    // Zero and negative bars have no log image; they'd otherwise drag the range to LOG_EPS
    if (type_name === `log`) values = values.filter((val) => val > 0)
    const extent = accumulate_extent(empty_extent(), values)
    // Error bars reach past their tips, which sit on the stack's cumulative value when stacked
    const offsets = compute_stacked_offsets(series_list, mode, orientation)
    series_list.forEach((srs, series_pos) => {
      if (srs.y_error == null) return
      const stacks = mode === `stacked` && srs.render_mode !== `line`
      const tips = Float64Array.from(srs.y, (y_val, idx) => {
        const tip = (stacks ? offsets[series_pos][idx] : 0) + y_val
        // a log axis draws no bar at or below 0, so it has no error bar to reach either
        const drawn = Number.isFinite(srs.x[idx]) && (type_name !== `log` || tip > 0)
        return drawn ? tip : NaN
      })
      accumulate_error_extent(extent, tips, srs.y_error)
    })
    // On a log axis error ends <= 0 only count through min_positive (nice_range_from_extent)
    if (extent.n_finite === 0 || (type_name === `log` && extent.min_positive === undefined))
      return empty_axis_range(limit, scale_type)

    let computed_range = nice_range_from_extent(extent, limit, scale_type, range_padding, {
      nice: axis.nice,
    })

    // Bars encode value as length from 0, so when all values share one sign an automatic
    // bound reaches the zero baseline and a pinned one is honored exactly (log has no 0)
    if (type_name === `linear` || type_name === `arcsinh`) {
      const has_negative = (extent.min ?? 0) < 0
      const has_positive = (extent.max ?? 0) > 0
      // a pinned opposite bound on the far side of 0 leaves no room for the baseline
      if (has_positive && !has_negative && limit[0] == null && computed_range[1] > 0)
        computed_range = [0, computed_range[1]]
      else if (has_negative && !has_positive && limit[1] == null && computed_range[0] < 0)
        computed_range = [computed_range[0], 0]
    }

    return computed_range
  }

  const calc_category_range = (
    series_list: readonly NumericBarSeries<Metadata>[],
    axis: RangeAxis,
  ): Vec2 => {
    const { range: limit = [null, null], scale_type = `linear` } = axis
    const is_time = is_time_scale(scale_type)
    const values = series_list.flatMap((srs) => finite_values(srs, `x`))
    if (values.length === 0) return empty_axis_range(limit, scale_type, is_time)
    const range = nice_range(values, axis, is_time)
    // Numeric category ranges are based on bar centers, so include each bar's
    // outer edges to keep the first and last bars inside the chart clip.
    const bar_edges = get_bar_edge_range(series_list, scale_type)
    if (!bar_edges) return range
    return [
      limit[0] === null ? Math.min(range[0], bar_edges[0]) : range[0],
      limit[1] === null ? Math.max(range[1], bar_edges[1]) : range[1],
    ]
  }

  // Horizontal bars carry every category on y; vertical bars may split them across x and x2.
  const cat_series = vertical
    ? visible_series.filter((srs) => srs.x_axis !== `x2`)
    : visible_series
  const cat_axis = vertical ? axes.x : axes.y
  // Categorical axes reserve one unit per slot (shared by x and x2), expanding for wider bars
  const categorical_edges = get_bar_edge_range(visible_series, `linear`)
  const cat_range: Vec2 =
    category_count > 0
      ? [
          Math.min(-0.5, categorical_edges?.[0] ?? -0.5),
          Math.max(category_count - 0.5, categorical_edges?.[1] ?? category_count - 0.5),
        ]
      : calc_category_range(cat_series, cat_axis)
  const val_range = calc_value_range(
    visible_series.filter((srs) => !on_secondary_value_axis(srs, orientation)),
    vertical ? axes.y : axes.x,
  )
  const val2_range = calc_value_range(
    visible_series.filter((srs) => on_secondary_value_axis(srs, orientation)),
    vertical ? axes.y2 : axes.x2,
  )
  if (!vertical) return { x: val_range, x2: val2_range, y: cat_range, y2: [0, 1] }
  const x2_series = visible_series.filter((srs) => srs.x_axis === `x2`)
  const cat2_range = category_count > 0 ? cat_range : calc_category_range(x2_series, axes.x2)
  return { x: cat_range, x2: cat2_range, y: val_range, y2: val2_range }
}

// Stack offsets indexed by [original series idx][bar idx] (only bar series in
// stacked mode contribute; hidden and line series get all-zero rows).
export function compute_stacked_offsets<Metadata = Record<string, unknown>>(
  internal_series: readonly NumericBarSeries<Metadata>[],
  mode: BarMode,
  orientation: Orientation,
): number[][] {
  if (mode !== `stacked`) return []
  const offsets = internal_series.map((srs) => Array.from(srs.x, () => 0))
  // Cumulative totals by value axis, sign and category so misaligned x grids stack on the right
  // baseline. One number-keyed map per axis and sign: string keys cost 5x at 200k bars.
  const totals = Array.from({ length: 4 }, () => new Map<number, number>())
  internal_series.forEach((srs, series_idx) => {
    if (!(srs.visible ?? true) || srs.render_mode === `line`) return
    const axis_slot = on_secondary_value_axis(srs, orientation) ? 2 : 0
    for (let bar_idx = 0; bar_idx < srs.x.length; bar_idx++) {
      const x_val = srs.x[bar_idx]
      const y_val = srs.y[bar_idx]
      if (!Number.isFinite(x_val) || !Number.isFinite(y_val)) continue
      const acc = totals[axis_slot + (y_val >= 0 ? 0 : 1)]
      const base = acc.get(x_val) ?? 0
      offsets[series_idx][bar_idx] = base
      acc.set(x_val, base + y_val)
    }
  })
  return offsets
}

export interface GroupInfo {
  bar_series_indices: number[] // original indices into internal_series of visible bar series
}

// Group positions for grouped mode (side-by-side bars). Indices are original
// series indices so hidden/line series don't shift visible bars' slots.
export function compute_group_info<Metadata = Record<string, unknown>>(
  internal_series: readonly NumericBarSeries<Metadata>[],
  mode: BarMode,
): GroupInfo {
  if (mode !== `grouped`) return { bar_series_indices: [] }
  const bar_series_indices = internal_series.flatMap((srs, idx) =>
    (srs.visible ?? true) && srs.render_mode !== `line` ? [idx] : [],
  )
  return { bar_series_indices }
}
