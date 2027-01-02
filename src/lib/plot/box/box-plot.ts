// Box plot statistics: compute quartiles, whiskers and outliers from a raw distribution.
// Single source of truth for the quantile math used by BoxPlot.svelte.

import { ascending } from 'd3-array'
import type { Vec2 } from '#lib/math.ts'
import {
  finite_samples,
  mean as mean_of,
  mulberry32,
  quantile_unordered,
  sample_std,
} from '#lib/math.ts'
import { dodge, type DodgeSide } from '#lib/plot/core/dodge.ts'
import type { FillPattern } from '#lib/plot/core/patterns.ts'
import type { HandlerProps, NumericColumn } from '#lib/plot/core/types.ts'
import { DEFAULTS } from '#lib/settings.ts'
import { clamp01 } from '#lib/utils.ts'

// === Box plot types ===
// How box plot whiskers are computed from a raw distribution
export const WHISKER_MODES = [`tukey`, `minmax`, `percentile`, `std`] as const
export type WhiskerMode = (typeof WHISKER_MODES)[number]

// Which glyph(s) to draw per series: a box, a violin (KDE density), or both
export type ViolinKind = `box` | `violin` | `violin+box`
// Which half of the category slot a violin occupies (for one-sided / split violins)
export type ViolinSide = DodgeSide
// Bandwidth selector for the KDE (a number, or a rule-of-thumb name)
export type BandwidthOption = number | `silverman` | `scott`
// Every sample drawn over its box/violin: none, a jittered strip, or a beeswarm
export type BoxPointMode = `none` | `strip` | `swarm`

// One box/violin in a BoxPlot, summarizing a single raw distribution (y)
export interface BoxPlotSeries<Metadata = Record<string, unknown>> {
  id?: string | number // Optional stable identifier (used for keying)
  y: NumericColumn // raw distribution (plain or typed array) for THIS box (quantiles/KDE computed internally)
  label?: string // category label (axis tick + legend + tooltip title)
  show_in_legend?: boolean // false: draws without a legend row (default: true)
  color?: string
  pattern?: FillPattern // hatch/texture over the box and violin fill
  box_width?: number // fraction of the category slot (0..1), default from settings
  visible?: boolean
  // Group name for organizing legend items (same semantics as BarSeries.legend_group)
  legend_group?: string
  metadata?: Metadata
  // Specify which x-axis to use: 'x' (bottom, default) or 'x2' (top)
  x_axis?: `x` | `x2`
  // Specify which y-axis to use: 'y' (left, default) or 'y2' (right)
  y_axis?: `y` | `y2`
  // Per-series whisker overrides (else fall back to component-level props)
  whisker_mode?: WhiskerMode
  whisker_range?: number
  whisker_percentiles?: Vec2
  // Violin overrides (else fall back to component-level props)
  kind?: ViolinKind // 'box' (default), 'violin', or 'violin+box'
  side?: ViolinSide // 'both' (default), 'positive', or 'negative'
  bandwidth?: BandwidthOption // numeric: value-axis units, decades on a log value axis
  violin_width?: number // fraction of the category slot
  clip?: [number | null, number | null] // hard KDE bounds (e.g. [0, null] for RMSD)
  points?: BoxPointMode // per-series override of the component's `points`
  point_side?: ViolinSide // per-series override of the component's `point_side`
  // Series sharing a `category` occupy the same slot (for split/grouped violins).
  // When omitted, each series gets its own slot (default box/violin behavior).
  category?: string
}

export interface BoxHandlerProps<
  Metadata = Record<string, unknown>,
> extends HandlerProps<Metadata> {
  stats: BoxStats
  color: string
  category_label?: string
  active_y_axis: `y` | `y2`
  active_x_axis: `x` | `x2`
}

// Summary statistics for a single box, in data units.
interface BoxStats {
  min: number // raw data minimum
  max: number // raw data maximum
  q1: number // lower quartile (25th percentile)
  median: number // 50th percentile
  q3: number // upper quartile (75th percentile)
  mean: number
  whisker_low: number // lower whisker end
  whisker_high: number // upper whisker end
  outliers: number[] // points beyond the whiskers (ascending)
  n: number // number of finite input values
}

interface BoxStatsOptions {
  whisker_mode?: WhiskerMode // default 'tukey'
  whisker_range?: number // tukey IQR multiple / std multiple (default 1.5)
  whisker_percentiles?: Vec2 // for 'percentile' mode (default [5, 95])
  // Skips materializing outlier arrays when the caller only needs quartiles/whiskers.
  collect_outliers?: boolean
}

type BoxSummary = Pick<BoxStats, `min` | `max` | `q1` | `median` | `q3` | `mean` | `n`> & {
  values: readonly number[]
}

const EMPTY_STATS: BoxStats = {
  min: NaN,
  max: NaN,
  q1: NaN,
  median: NaN,
  q3: NaN,
  mean: NaN,
  whisker_low: NaN,
  whisker_high: NaN,
  outliers: [],
  n: 0,
}

function collect_outliers_by_scan(
  values: readonly number[],
  low_bound: number,
  high_bound: number,
  collect: boolean,
): number[] {
  if (!collect) return []
  const outliers: number[] = []
  for (const val of values) if (val < low_bound || val > high_bound) outliers.push(val)
  outliers.sort(ascending)
  return outliers
}

// Compute box plot statistics for a raw numeric distribution.
// Quartiles use type-7 linear interpolation, matching d3/numpy/pandas defaults.
// Non-finite values are filtered out; the input array is never mutated.
export function compute_box_stats(
  values: Iterable<number>,
  opts: BoxStatsOptions = {},
): BoxStats {
  return compute_box_whiskers(summarize_box_samples(values), opts)
}

// Data-dependent work is shared across whisker/outlier control changes.
export function summarize_box_samples(
  values: Iterable<number>,
  positive_only = false,
): BoxSummary {
  const { values: vals, min, max } = finite_samples(values, positive_only)
  if (vals.length === 0) return { ...EMPTY_STATS, values: vals }
  return {
    values: vals,
    min,
    max,
    mean: mean_of(vals),
    q1: quantile_unordered(vals, 0.25),
    median: quantile_unordered(vals, 0.5),
    q3: quantile_unordered(vals, 0.75),
    n: vals.length,
  }
}

export function compute_box_whiskers(
  summary: BoxSummary,
  opts: BoxStatsOptions = {},
): BoxStats {
  const {
    // Fallback derives from DEFAULTS.box so component and helper defaults can't drift
    whisker_mode = DEFAULTS.box.whisker_mode,
    whisker_range = 1.5,
    whisker_percentiles = [5, 95],
    collect_outliers = true,
  } = opts

  const { values: vals, ...stats } = summary
  if (stats.n === 0) return { ...EMPTY_STATS, outliers: [] }
  const { min: data_min, max: data_max, mean, q1: quartile_1, q3: quartile_3 } = stats

  let whisker_low: number
  let whisker_high: number
  let outliers: number[] = []

  if (whisker_mode === `minmax`) {
    whisker_low = data_min
    whisker_high = data_max
  } else if (whisker_mode === `percentile`) {
    // Order-defensively so reversed input like [95, 5] still yields low <= high
    const pct_low = Math.min(...whisker_percentiles)
    const pct_high = Math.max(...whisker_percentiles)
    // Quickselect mutates: leave the reusable summary untouched so switching to std
    // later sees the same summation order as a fresh summary.
    const scratch = [...vals]
    whisker_low = quantile_unordered(scratch, clamp01(pct_low / 100))
    whisker_high = quantile_unordered(scratch, clamp01(pct_high / 100))
    outliers = collect_outliers_by_scan(scratch, whisker_low, whisker_high, collect_outliers)
  } else if (whisker_mode === `std`) {
    const std = sample_std(vals)
    const low_bound = mean - whisker_range * std
    const high_bound = mean + whisker_range * std
    // Clamp whisker ends to the data extent so they never extend past real values
    whisker_low = Math.max(data_min, low_bound)
    whisker_high = Math.min(data_max, high_bound)
    outliers = collect_outliers_by_scan(vals, low_bound, high_bound, collect_outliers)
  } else {
    // tukey (default): whiskers extend to the most extreme datum within range*IQR of the
    // quartiles, never into the box (matplotlib's boxplot_stats rule). Seeding with the
    // quartiles covers both a fence with no datum between it and the box (e.g. [0, 10, 10, 10]
    // puts the only in-range values above q1) and one with no datum at all (whisker_range 0).
    const iqr = quartile_3 - quartile_1
    const low_bound = quartile_1 - whisker_range * iqr
    const high_bound = quartile_3 + whisker_range * iqr
    whisker_low = quartile_1
    whisker_high = quartile_3
    for (const val of vals) {
      if (val < low_bound || val > high_bound) {
        if (collect_outliers) outliers.push(val)
      } else {
        if (val < whisker_low) whisker_low = val
        if (val > whisker_high) whisker_high = val
      }
    }
    if (collect_outliers) outliers.sort(ascending)
  }

  return { ...stats, whisker_low, whisker_high, outliers }
}

// Cross-axis px offset of each sample from its box's center line, given the samples'
// value-axis px: uniform jitter for `strip`, non-overlapping packing for `swarm`, on one
// side for half violins. Centers stay within half_width - radius so every point fits the
// slot; an overfull swarm piles up at that edge, like seaborn's swarmplot. Jitter is seeded
// so layouts survive re-renders.
export function box_point_offsets(
  value_px: ArrayLike<number>,
  mode: Exclude<BoxPointMode, `none`>,
  opts: { radius: number; half_width: number; side: ViolinSide; seed: number },
): Float64Array {
  const { radius, half_width, side, seed } = opts
  const max_offset = Math.max(0, half_width - radius)
  if (mode === `swarm`) return dodge(value_px, radius, { padding: 0.5, side, max_offset })
  const [rand, sign] = [mulberry32(seed), side === `negative` ? -1 : 1]
  return Float64Array.from(value_px, () => {
    const jitter = rand() * 2 - 1
    return (side === `both` ? jitter : sign * Math.abs(jitter)) * max_offset
  })
}
