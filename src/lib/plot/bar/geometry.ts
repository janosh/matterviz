// Pure screen-space geometry for BarPlot rendering: line-series point
// construction and per-bar rect computation.

import type { Point2D, Vec2 } from '#lib/math.ts'
import { error_bar_path, error_getter } from '#lib/plot/core/error-bars.ts'
import type { Rect } from '#lib/plot/core/layout.ts'
import { process_prop } from '#lib/plot/core/data-transform.ts'
import type { InternalPoint, Orientation } from '#lib/plot/core/types.ts'
import { finite_or_null } from '#lib/plot/scatter/scatter-data.ts'
import type { NumericBarSeries } from './data.ts'

// Point with computed screen coordinates plus original data values
export type LineSeriesPoint<Metadata = Record<string, unknown>> = InternalPoint<Metadata> & {
  x: number // Screen x coordinate
  y: number // Screen y coordinate
  data_x: number // Original data x value
  data_y: number // Original data y value
  idx: number // Index in series
}

// Build screen-space points for a line series (lines don't stack - they show
// absolute values). Non-finite points (NaN/Infinity coords) are dropped.
export function compute_line_points<Metadata = Record<string, unknown>>(opts: {
  series: NumericBarSeries<Metadata>
  series_idx: number
  orientation: Orientation
  x_scale: (val: number) => number // the series' x scale (x or x2); carries values in horizontal mode
  y_scale: (val: number) => number // the series' y scale (y or y2)
  cat_y_scale: (val: number) => number // primary y scale (carries categories in horizontal mode)
}): LineSeriesPoint<Metadata>[] {
  const { series: srs, series_idx, orientation, x_scale, y_scale, cat_y_scale } = opts
  const points: LineSeriesPoint<Metadata>[] = []
  for (let idx = 0; idx < srs.x.length; idx++) {
    const x_val = srs.x[idx]
    const y_val = srs.y[idx]
    const plot_x = orientation === `vertical` ? x_scale(x_val) : x_scale(y_val)
    const plot_y = orientation === `vertical` ? y_scale(y_val) : cat_y_scale(x_val)
    if (!Number.isFinite(plot_x) || !Number.isFinite(plot_y)) continue
    points.push({
      x: plot_x,
      y: plot_y,
      data_x: x_val,
      data_y: y_val,
      idx,
      color_value: finite_or_null(srs.color_values?.[idx]),
      size_value: finite_or_null(srs.size_values?.[idx]),
      point_style: process_prop(srs.point_style, idx),
      point_hover: process_prop(srs.point_hover, idx),
      point_label: process_prop(srs.point_label, idx),
      point_offset: process_prop(srs.point_offset, idx),
      metadata: Array.isArray(srs.metadata) ? srs.metadata[idx] : srs.metadata,
      series_idx,
      point_idx: idx,
    })
  }
  return points
}

// Nearest polyline vertex to the cursor. Deliberately unbounded (unlike the scatter
// hover index, which cuts off at a pick radius): the caller's hit target is the line
// itself, so a cursor mid-segment must still resolve to an endpoint.
export function nearest_line_point<Metadata = Record<string, unknown>>(
  points: readonly LineSeriesPoint<Metadata>[],
  pointer: Point2D,
): LineSeriesPoint<Metadata> | null {
  let best: LineSeriesPoint<Metadata> | null = null
  let best_dist_sq = Infinity
  for (const point of points) {
    const dist_sq = (point.x - pointer.x) ** 2 + (point.y - pointer.y) ** 2
    if (dist_sq >= best_dist_sq) continue
    best_dist_sq = dist_sq
    best = point
  }
  return best
}

export interface BarRect {
  c0: number // category-axis screen coord of bar start
  c1: number // category-axis screen coord of bar end
  v0: number // value-axis screen coord of bar base
  v1: number // value-axis screen coord of bar tip
  rect_x: number
  rect_y: number
  rect_w: number
  rect_h: number
}

// Screen-space bar rect. Category thickness has a 1px floor for interaction;
// value extent stays zero for zero-value bars.
export function compute_bar_rect(opts: {
  cat_val: number
  val: number
  base: number // stacked baseline in data units (0 unless stacked)
  bar_width_val: number
  group_slot: number | undefined
  group_size: number
  orientation: Orientation
  cat_scale: (val: number) => number
  val_scale: (val: number) => number
}): BarRect {
  const { cat_val, val, base, bar_width_val, group_slot, group_size } = opts
  const { cat_scale, val_scale } = opts
  const is_vertical = opts.orientation === `vertical`
  const grouped = group_slot !== undefined && group_size > 1
  const half = grouped ? bar_width_val / (2 * group_size) : bar_width_val / 2
  // The slot among visible bars is constant across the series.
  const group_offset = grouped
    ? (group_slot - (group_size - 1) / 2) * (bar_width_val / group_size)
    : 0
  const cat_start = cat_scale(cat_val + group_offset - half)
  const cat_end = cat_scale(cat_val + group_offset + half)
  const value_base = val_scale(base)
  const value_tip = val_scale(base + val)
  const cat_extent = Math.max(1, Math.abs(cat_end - cat_start))
  const val_extent = val === 0 ? 0 : Math.max(1, Math.abs(value_tip - value_base))
  // Keep a floored value extent anchored at the baseline instead of crossing it. When the tip
  // collapses onto the base (e.g. a value at the log-axis floor) the sign decides the side.
  const tip_before_base =
    value_tip !== value_base ? value_tip < value_base : is_vertical ? val > 0 : val < 0
  const val_start = tip_before_base ? value_base - val_extent : value_base
  const [rect_x, rect_y] = is_vertical
    ? [Math.min(cat_start, cat_end), val_start]
    : [val_start, Math.min(cat_start, cat_end)]
  const [rect_w, rect_h] = is_vertical ? [cat_extent, val_extent] : [val_extent, cat_extent]
  return {
    c0: cat_start,
    c1: cat_end,
    v0: value_base,
    v1: value_tip,
    rect_x,
    rect_y,
    rect_w,
    rect_h,
  }
}

// Drawing, virtualizing and hit-testing must agree on which bars exist.
export const is_drawn_bar = (
  { rect_x, rect_y, rect_w, rect_h }: BarRect,
  vertical: boolean,
): boolean =>
  Number.isFinite(rect_x) &&
  Number.isFinite(rect_y) &&
  Number.isFinite(rect_w) &&
  Number.isFinite(rect_h) &&
  (vertical ? rect_h : rect_w) > 0

// Resolve bars before creating reactive DOM blocks. Labeled bars remain available because
// their text can extend beyond the clip, even when the bar itself is outside the viewport.
export function visible_bar_indices<Metadata>(opts: {
  series: NumericBarSeries<Metadata>
  rect_at: (bar_idx: number) => BarRect
  orientation: Orientation
  clip: Rect
  stroke_width?: number
}): number[] {
  const { series, rect_at, orientation, clip, stroke_width = 1 } = opts
  const margin = 2 * stroke_width
  const output: number[] = []
  for (let bar_idx = 0; bar_idx < series.x.length; bar_idx++) {
    const rect = rect_at(bar_idx)
    if (!is_drawn_bar(rect, orientation === `vertical`)) continue
    const { rect_x, rect_y, rect_w, rect_h } = rect
    if (
      !series.labels?.[bar_idx] &&
      (rect_x + rect_w + margin < clip.x ||
        rect_x - margin > clip.x + clip.width ||
        rect_y + rect_h + margin < clip.y ||
        rect_y - margin > clip.y + clip.height)
    )
      continue
    output.push(bar_idx)
  }
  return output
}

// Capped value-axis error bars for a series' `y_error` as one path, at each listed bar's `tip`
// (data units; base + value when stacked), centred at `cat_px`. Non-finite bars are skipped.
export function bar_error_path<Metadata>(opts: {
  series: NumericBarSeries<Metadata>
  indices: Iterable<number>
  tip: (bar_idx: number) => number
  cat_px: (bar_idx: number) => number
  val_scale: (val: number) => number
  vertical: boolean
  cap: number
}): string {
  const { series, indices, tip, cat_px, val_scale, vertical, cap } = opts
  const get_error = error_getter(series.y_error)
  if (!get_error) return ``
  let path = ``
  for (const bar_idx of indices) {
    const [tip_val, across] = [tip(bar_idx), cat_px(bar_idx)]
    if (!Number.isFinite(tip_val) || !Number.isFinite(across)) continue
    const [lower, upper] = get_error(bar_idx)
    if (lower === 0 && upper === 0) continue
    const span: Vec2 = [val_scale(tip_val - lower), val_scale(tip_val + upper)]
    if (span.every(Number.isFinite)) path += error_bar_path(span, across, vertical, cap)
  }
  return path
}
