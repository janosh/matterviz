// Pure binning/range helpers for Histogram.svelte (no reactivity, no pixel scales). Bins are
// uniform in the x scale's transformed space (linear, log10, arcsinh) and counted in one pass
// into typed arrays, so a million samples bin in a few milliseconds.

import { zero_if_negligible } from '#lib/labels.ts'
import { iqr_unordered, type Vec2 } from '#lib/math.ts'
import type { FillPattern } from '#lib/plot/core/patterns.ts'
import {
  accumulate_extent,
  empty_extent,
  nice_range_from_extent,
  positive_log_domain,
} from '#lib/plot/core/scales.ts'
import type { AxisConfig, NumericColumn, ScaleType } from '#lib/plot/core/types.ts'
import { get_arcsinh_threshold, get_scale_type_name } from '#lib/plot/core/types.ts'
import { plot_color } from '#lib/colors/index.ts'

// Legend/axis metadata shared by both series shapes
interface HistogramSeriesMeta {
  id?: string | number // stable key for series reordering
  label?: string
  // Bar fill; without one a lone series uses `bar.color`, several the cycled palette
  color?: string
  pattern?: FillPattern // hatch/texture over the bar fill
  visible?: boolean
  legend_group?: string
  unit?: string
  axis_group?: string
  // Which value axis the samples bin on (`x2`: top) and which count axis the bars use
  x_axis?: `x` | `x2`
  y_axis?: `y` | `y2`
}

// One distribution to bin from its samples
export interface SampledHistogramSeries extends HistogramSeriesMeta {
  values: NumericColumn // plain or typed array
  // Per-sample weights aligned with `values` (default 1); non-finite ones drop their sample
  weights?: NumericColumn
}

// A distribution binned elsewhere (NumPy, a database): `counts` between ascending `edges`, one
// more edge than counts. Every pre-binned series of a plot shares its edges. A bin count
// coarsens them by merging whole bins, so each count shown is exact.
export interface PrebinnedHistogramSeries extends HistogramSeriesMeta {
  edges: readonly number[]
  counts: NumericColumn
}

export type HistogramSeries = SampledHistogramSeries | PrebinnedHistogramSeries

// 2+ finite, strictly ascending bin edges
const valid_edges = (edges: readonly number[]): boolean =>
  edges.length > 1 &&
  edges.every((edge, idx) => Number.isFinite(edge) && (idx === 0 || edge > edges[idx - 1]))

// Pre-binned series as one sample per bin, its center weighted by its count, plus their shared
// edges: binned on those edges or a coarsening of them (coarsen_edges), the centers reproduce
// the counts exactly, so everything downstream (bars, marginals, CDF) takes one path. Sampled
// series pass through with `fine_edges` null.
export function sample_prebinned(series: readonly HistogramSeries[]): {
  series: SampledHistogramSeries[]
  fine_edges: readonly number[] | null
} {
  const sampled = series.filter((srs): srs is SampledHistogramSeries => !(`edges` in srs))
  const prebinned = series.filter((srs) => `edges` in srs)
  const [first] = prebinned
  if (!first) return { series: sampled, fine_edges: null }
  if (sampled.length) {
    throw new Error(`Histogram can't mix pre-binned (edges + counts) and sampled series`)
  }
  const { edges } = first
  if (!valid_edges(edges)) {
    throw new Error(`pre-binned edges must be 2+ finite, strictly ascending numbers`)
  }
  // halves summed, as lo + hi overflows to ±Infinity near the float limit; bins narrow as
  // adjacent floats can round their midpoint up onto the next edge, moving the count into the
  // neighbor: such a bin samples at its left edge, which it always holds
  const centers = Float64Array.from({ length: edges.length - 1 }, (_unused, idx) => {
    const [lo, hi] = [edges[idx], edges[idx + 1]]
    const mid = lo / 2 + hi / 2
    return lo <= mid && mid < hi ? mid : lo
  })
  const from_counts = prebinned.map(({ edges: own_edges, counts, ...meta }) => {
    // edges are in x's units, like explicit bins (compute_histogram_counts)
    if (meta.x_axis === `x2`) throw new Error(`pre-binned series bin on the x axis only`)
    if (
      own_edges.length !== edges.length ||
      own_edges.some((edge, idx) => edge !== edges[idx])
    ) {
      throw new Error(`pre-binned series must share their edges to share one set of bars`)
    }
    if (counts.length !== centers.length) {
      throw new Error(
        `pre-binned series need one count per bin: ${centers.length}, got ${counts.length}`,
      )
    }
    return { ...meta, values: centers, weights: counts }
  })
  return { series: from_counts, fine_edges: edges }
}

// Divisors of a positive integer, ascending: the bin counts pre-binned series coarsen to exactly
export function divisors(n_bins: number): number[] {
  const [small, large]: number[][] = [[], []]
  for (let div = 1; div * div <= n_bins; div++) {
    if (n_bins % div) continue
    small.push(div)
    if (div * div !== n_bins) large.unshift(n_bins / div)
  }
  return [...small, ...large]
}

// The choice nearest `n_bins` (ties pick the smaller, i.e. coarser, count)
const nearest_choice = (choices: readonly number[], n_bins: number): number =>
  choices.reduce((best, choice) =>
    Math.abs(choice - n_bins) < Math.abs(best - n_bins) ? choice : best,
  )

// Every step-th fine edge, merging whole fine bins into the divisor of the fine count nearest
// `n_bins`
export function coarsen_edges(fine_edges: readonly number[], n_bins: number): number[] {
  if (!Number.isInteger(n_bins) || n_bins < 1) {
    throw new Error(`coarsen_edges: n_bins must be a whole count >= 1, got ${n_bins}`)
  }
  const n_fine = fine_edges.length - 1
  const n_coarse = nearest_choice(divisors(n_fine), n_bins)
  const step = n_fine / n_coarse
  return fine_edges.filter((_edge, idx) => idx % step === 0)
}

// A bin-count control's new `value` as an allowed count: the nearest one, except that a move
// whose nearest is still `current` (a keystep on a log slider, a +-1 spinner click) goes on to
// the next one in its direction instead of snapping back
export const snap_bin_count = (
  value: number,
  current: number,
  choices: readonly number[],
): number => {
  const nearest = nearest_choice(choices, value)
  if (nearest !== current || value === current) return nearest
  return choices[choices.indexOf(current) + Math.sign(value - current)] ?? current
}

// [min, max] range where either bound may be null (unset)
type RangeLimit = [number | null, number | null]

// A bin count spread uniformly over the axis' bin space, or explicit ascending bin edges
// (numpy semantics: [e_i, e_i+1), the last bin also takes its upper edge)
export type HistogramBins = number | readonly number[]

// How bar heights are scaled: raw counts, fraction of in-domain samples, or probability density
// (count / (total * bin width in data units), so the bars integrate to 1 even on log-spaced bins)
export type HistogramNormalize = `count` | `probability` | `density`

export interface HistogramBin {
  x0: number // lower edge (data units)
  x1: number // upper edge (data units)
  count: number // samples in [x0, x1) — the last bin also takes x1
  value: number // bar height after normalization (== count for `count`)
}

export interface BinnedSeries {
  id: string | number
  series_idx: number
  label: string
  color: string
  bins: HistogramBin[]
  x_axis?: `x` | `x2`
  y_axis?: `y` | `y2`
  max_value: number // tallest bar (0 when every bin is empty)
  min_value: number // shortest positive bar (Infinity when there is none)
  floor_value?: number // lowest bar when negative weights sum one below 0, else 0
}

// Map data values into the space where bins are uniform and back. Log bins are uniform in
// log10(x), arcsinh bins in asinh(x / threshold); linear and time scales use the identity.
export const bin_transform = (
  scale_type: ScaleType,
): { fwd: (val: number) => number; inv: (pos: number) => number } => {
  const name = get_scale_type_name(scale_type)
  if (name === `log`) return { fwd: Math.log10, inv: (pos) => 10 ** pos }
  if (name === `arcsinh`) {
    const threshold = get_arcsinh_threshold(scale_type)
    return {
      fwd: (val) => Math.asinh(val / threshold),
      inv: (pos) => Math.sinh(pos) * threshold,
    }
  }
  return { fwd: (val) => val, inv: (pos) => pos }
}

// On a log axis any bound <= 0 is invalid, so treat it as unset (null): callers then fall back to
// the positive count-based bound rather than pinning the log domain at <= 0 (a broken scale).
export function log_safe_range(axis: Pick<AxisConfig, `range` | `scale_type`>): RangeLimit {
  const [lower, upper] = axis.range ?? [null, null]
  if (get_scale_type_name(axis.scale_type ?? `linear`) !== `log`) return [lower, upper]
  // drop any bound <= 0 (guard the type first: `null <= 0` is true in JS)
  const drop_non_positive = (bound: number | null) =>
    typeof bound === `number` && bound <= 0 ? null : bound
  return [drop_non_positive(lower), drop_non_positive(upper)]
}

// NumPy's `'auto'` bin count (np.histogram_bin_edges(values, 'auto', range)): the narrower of
// Freedman-Diaconis, floored at half the sqrt rule's width, and Sturges, over the pooled columns
// in the axis' bin space (log bins by decade), spread over the pinned range, else the data's
// span. Out-of-range, non-finite and (on log) non-positive samples are left out, and weights
// ignored, as in NumPy. One bin without spread. Unlike NumPy, capped at MAX_AUTO_BINS: a range pinned
// far wider than the data would otherwise ask for millions of bars. Only the count is NumPy's:
// the bins spread over the plotted (padded, niced) domain.
const MAX_AUTO_BINS = 10_000
export function auto_bin_count(
  columns: readonly NumericColumn[],
  { scale_type = `linear`, range }: Pick<AxisConfig, `range` | `scale_type`> = {},
): number {
  const { fwd } = bin_transform(scale_type)
  const [lower, upper] = log_safe_range({ range, scale_type })
  const pooled: number[] = []
  let [min, max] = [Infinity, -Infinity]
  for (const values of columns) {
    for (const val of values) {
      if ((lower !== null && val < lower) || (upper !== null && val > upper)) continue
      const pos = fwd(val)
      if (!Number.isFinite(pos)) continue
      pooled.push(pos)
      min = Math.min(min, pos)
      max = Math.max(max, pos)
    }
  }
  const span = max - min
  if (!(span > 0)) return 1
  const n_samples = pooled.length
  const freedman_diaconis = (2 * iqr_unordered(pooled)) / Math.cbrt(n_samples)
  const sqrt_rule = span / Math.sqrt(n_samples)
  const sturges = span / (Math.log2(n_samples) + 1)
  const width = Math.min(Math.max(freedman_diaconis, sqrt_rule / 2), sturges)
  const [first, last] = [lower === null ? min : fwd(lower), upper === null ? max : fwd(upper)]
  return Math.min(Math.ceil((last - first) / width), MAX_AUTO_BINS)
}

// Edges halfway between integers for about `n_bins` bins of integers within [min, max]. Every bin
// then covers equally many of them (the last may reach past max); bins of a fractional width
// cover one more or less in turn, which draws gaps and spikes that aren't in the data.
export function integer_bin_edges(n_bins: number, [min, max]: Vec2): number[] {
  const step = Math.ceil((max - min + 1) / n_bins)
  const n_steps = Math.ceil((max - min + 1) / step)
  return Array.from({ length: n_steps + 1 }, (_unused, idx) => min - 0.5 + idx * step)
}

// A bin count is an ALLOCATION (edges, counts, one <rect> each): 5e7 bins is a 400 MB
// Float64Array, and NaN slipped through `Math.max(1, ...)` to a zero-length edge array
const MAX_BINS = 1_000_000

// Bin edges uniform in the AXIS' bin space (a log axis bins by decade, not by raw value), plus
// the scalars an indexing loop needs. Marginal histograms bin through bin_values too, so they
// agree with the bars they sit beside instead of binning linearly underneath a log axis.
function bin_geometry(
  domain: Vec2,
  n_bins: number,
  scale_type: ScaleType = `linear`,
): {
  lo: number
  hi: number
  edges: Float64Array
  // true when the domain is collapsed, invalid, or too narrow to split: `edges` is then [lo, hi]
  degenerate: boolean
  is_linear: boolean
  fwd: (val: number) => number
  pos_lo: number
  scale: number
} {
  if (!Number.isFinite(n_bins) || n_bins > MAX_BINS) {
    throw new Error(
      `bin_geometry: n_bins must be finite and at most ${MAX_BINS}, got ${n_bins}`,
    )
  }
  let lower = Math.min(domain[0], domain[1])
  let upper = Math.max(domain[0], domain[1])
  const type_name = get_scale_type_name(scale_type)
  if (type_name === `log`) {
    ;[lower, upper] = positive_log_domain(lower, upper, 1)
  }
  // Identity transform inlined on the linear path: the closure call costs ~70% on 1e6 samples
  const is_linear = type_name === `linear`
  const { fwd, inv } = bin_transform(scale_type)
  const pos_lo = fwd(lower)
  const pos_hi = fwd(upper)
  // A domain that is collapsed, invalid, or so narrow that it rounds to one point in bin space
  // (log10 of two adjacent doubles) gets one bin holding the samples inside it
  if (
    !(upper > lower) ||
    !Number.isFinite(lower) ||
    !Number.isFinite(upper) ||
    !(pos_hi > pos_lo)
  ) {
    // oxfmt-ignore
    return { lo: lower, hi: upper, edges: Float64Array.of(lower, upper), degenerate: true, is_linear, fwd, pos_lo, scale: 0 }
  }
  const count = Math.max(1, Math.floor(n_bins))
  const scale = count / (pos_hi - pos_lo)
  const edges = new Float64Array(count + 1)
  // An edge meant to sit on 0 in bin space lands a few ulps off (-4.9 + 7 * 0.7 = -8.9e-16),
  // which tooltips would print as -8.88e-16, so snap it within a millionth of a bin width
  for (let idx = 1; idx < count; idx++) {
    const pos = zero_if_negligible(pos_lo + idx / scale, 1 / scale)
    edges[idx] = is_linear ? pos : inv(pos)
  }
  edges[0] = lower
  edges[count] = upper
  return { lo: lower, hi: upper, edges, degenerate: false, is_linear, fwd, pos_lo, scale }
}

// Count `values` into `bins`: explicit edges (`domain` and `scale_type` unused), or that many
// uniform bins over `domain` (either order) in the scale's bin space. Values outside the domain
// and non-finite values are dropped; the upper bound lands in the last bin (numpy convention).
// On a log scale the domain is clamped to positive values. A collapsed domain yields one bin
// holding every sample equal to it. Returns one more edge than bins.
export function bin_values(
  values: ArrayLike<number>,
  domain: Vec2,
  bins: HistogramBins,
  scale_type: ScaleType = `linear`,
  // Per-value weights, index-aligned with `values`; without them each value counts as 1.
  // Weighted totals are fractional, hence a Float64Array rather than the Uint32Array.
  weights?: ArrayLike<number>,
): { edges: Float64Array; counts: Uint32Array | Float64Array } {
  const n_values = values.length
  // A short array yields `undefined` weights, and one of those turns the whole Float64Array
  // into NaN. Individual non-finite weights drop in the loops below, like non-finite VALUES.
  if (weights && weights.length !== n_values) {
    throw new Error(
      `bin_values got ${weights.length} weights for ${n_values} values; they must match one-to-one`,
    )
  }
  if (typeof bins !== `number`) return bin_by_edges(values, bins, weights)
  const geometry = bin_geometry(domain, bins, scale_type)
  const { lo: lower, hi: upper, edges, degenerate, is_linear, fwd, pos_lo, scale } = geometry
  if (degenerate) {
    let count = 0
    for (let idx = 0; idx < n_values; idx++) {
      if (!(values[idx] >= lower && values[idx] <= upper)) continue
      if (!weights) count += 1
      else if (Number.isFinite(weights[idx])) count += weights[idx]
    }
    return { edges, counts: weights ? Float64Array.of(count) : Uint32Array.of(count) }
  }
  const last_bin = edges.length - 2
  const counts = weights ? new Float64Array(last_bin + 1) : new Uint32Array(last_bin + 1)
  for (let idx = 0; idx < n_values; idx++) {
    const val = values[idx]
    // NaN fails both comparisons, so this also filters non-finite input
    if (!(val >= lower && val <= upper)) continue
    // The clamp covers val === hi (goes in the last bin), then a snap to the materialized
    // edges keeps a value sitting exactly on one in the upper bin even when fwd() rounds down
    // (log10(1000) < 3). Clamped inline: clamp() calls make 1e6 samples ~1.8x slower.
    let bin_idx = Math.floor(((is_linear ? val : fwd(val)) - pos_lo) * scale)
    if (bin_idx > last_bin) bin_idx = last_bin
    else if (bin_idx < 0) bin_idx = 0
    if (val >= edges[bin_idx + 1] && bin_idx < last_bin) bin_idx++
    else if (val < edges[bin_idx] && bin_idx > 0) bin_idx--
    if (!weights) counts[bin_idx] += 1
    else if (Number.isFinite(weights[idx])) counts[bin_idx] += weights[idx]
  }
  return { edges, counts }
}

// Counts over explicit edges, each value's bin found by binary search
function bin_by_edges(
  values: ArrayLike<number>,
  bin_edges: readonly number[],
  weights?: ArrayLike<number>,
): { edges: Float64Array; counts: Uint32Array | Float64Array } {
  const edges = Float64Array.from(bin_edges)
  const last_bin = edges.length - 2
  if (last_bin >= MAX_BINS || !valid_edges(bin_edges)) {
    throw new Error(
      `bin_values: edges must be 2 to ${MAX_BINS + 1} finite, strictly ascending numbers, got [${bin_edges.join(`, `)}]`,
    )
  }
  const [lower, upper] = [edges[0], edges[last_bin + 1]]
  const counts = weights ? new Float64Array(last_bin + 1) : new Uint32Array(last_bin + 1)
  for (let idx = 0; idx < values.length; idx++) {
    const val = values[idx]
    if (!(val >= lower && val <= upper)) continue // also drops NaN
    // the last edge <= val, capped at the last bin, which takes `upper` too
    let [low, high] = [0, last_bin]
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (edges[mid] <= val) low = mid
      else high = mid - 1
    }
    if (!weights) counts[low] += 1
    else if (Number.isFinite(weights[idx])) counts[low] += weights[idx]
  }
  return { edges, counts }
}

// `bar.color` fills only a lone series without its own color (shared with the controls'
// fill picker)
export const uses_bar_color = (series: readonly Pick<HistogramSeries, `color`>[]): boolean =>
  series.length === 1 && series[0].color === undefined

export const histogram_series_color = (
  series: readonly Pick<HistogramSeries, `color`>[],
  series_idx: number,
  bar_color: string,
): string =>
  series[series_idx]?.color ?? (uses_bar_color(series) ? bar_color : plot_color(series_idx))

const count_total = (counts: Iterable<number>): number => {
  let total = 0
  for (const count of counts) total += count
  return total
}

// Scale raw counts into bar heights. `probability` and `density` divide by `total` (default:
// the counts' own sum), density additionally by each bin's width in data units.
export function normalize_counts(
  edges: Float64Array,
  counts: Uint32Array | Float64Array,
  normalize: HistogramNormalize,
  total = count_total(counts),
): HistogramBin[] {
  return Array.from(counts, (count, idx) => {
    const [coord_x_0, coord_x_1] = [edges[idx], edges[idx + 1]]
    const value =
      normalize === `count` || total === 0
        ? count
        : normalize === `probability`
          ? count / total
          : count / (total * (coord_x_1 - coord_x_0 || 1))
    return { x0: coord_x_0, x1: coord_x_1, count, value }
  })
}

interface HistogramBinConfig {
  x_domain: Vec2
  x2_domain: Vec2
  x_scale_type?: ScaleType
  x2_scale_type?: ScaleType
  bins: HistogramBins
}

// Raw counts depend only on samples and the bin geometry, not normalization or styling.
export function compute_histogram_counts(
  entries: readonly { series_data: SampledHistogramSeries; series_idx: number }[],
  config: HistogramBinConfig,
) {
  return entries.map(({ series_data, series_idx }) => {
    const use_x2 = series_data.x_axis === `x2`
    // edges are in x's units: an x2 series bins a different quantity
    if (use_x2 && typeof config.bins !== `number`) {
      throw new Error(`explicit bin edges bin x-axis series only; give x2 series a bin count`)
    }
    const { edges, counts } = bin_values(
      series_data.values,
      use_x2 ? config.x2_domain : config.x_domain,
      config.bins,
      use_x2 ? config.x2_scale_type : config.x_scale_type,
      series_data.weights,
    )
    return { series_data, series_idx, edges, counts }
  })
}

// Reuse raw counts when changing units or colors; only the small bin arrays change.
// `full_counted` (aligned with `counted`) holds the counts over the full auto domain, whose
// totals normalize every view so zoomed bins keep the heights they have in the full view.
export function compute_histogram_bins(
  counted: ReturnType<typeof compute_histogram_counts>,
  normalize: HistogramNormalize,
  series_color: (series_idx: number) => string,
  full_counted: ReturnType<typeof compute_histogram_counts>,
): BinnedSeries[] {
  return counted.map(({ series_data, series_idx, edges, counts }, idx) => {
    const total = count_total(full_counted[idx].counts)
    const bins = normalize_counts(edges, counts, normalize, total)
    let max_value = 0
    let min_value = Infinity
    let floor_value = 0
    for (const { value } of bins) {
      if (value > max_value) max_value = value
      if (value > 0 && value < min_value) min_value = value
      if (value < floor_value) floor_value = value
    }
    return {
      id: series_data.id ?? series_idx,
      series_idx,
      label: series_data.label ?? `Series ${series_idx + 1}`,
      color: series_color(series_idx),
      bins,
      x_axis: series_data.x_axis,
      y_axis: series_data.y_axis,
      max_value,
      min_value,
      floor_value,
    }
  })
}

// Nice [min, max] value-axis range spanning a set of binned series. Linear/arcsinh axes start
// at 0, or reach down to a bar that negative weights sum below 0; on a log axis, which shows
// only positive bars, the lower bound sits just below the shortest one so singleton tail bins
// keep visible height.
export function compute_count_range(
  histograms: readonly Pick<BinnedSeries, `max_value` | `min_value` | `floor_value`>[],
  {
    scale_type,
    y_limit,
    range_padding,
    nice,
  }: { scale_type: ScaleType; y_limit: RangeLimit; range_padding: number; nice?: boolean },
): Vec2 {
  const type_name = get_scale_type_name(scale_type)
  let max_value = 0
  let min_value = Infinity
  let floor_value = 0
  for (const hist of histograms) {
    if (hist.max_value > max_value) max_value = hist.max_value
    if (hist.min_value < min_value) min_value = hist.min_value
    if ((hist.floor_value ?? 0) < floor_value) floor_value = hist.floor_value ?? 0
  }
  const is_log = type_name === `log`
  // no-data fallback: one decade on log (counts can't be <= 0, and [1, 1] collapses the axis)
  if (max_value === 0 && (is_log || floor_value === 0)) return is_log ? [1, 10] : [0, 1]

  const min_count = is_log ? min_value : floor_value
  const [coord_y_0, coord_y_1] = nice_range_from_extent(
    accumulate_extent(empty_extent(), [min_count, max_value]),
    y_limit,
    scale_type,
    range_padding,
    { nice },
  )
  // Keep singleton log bins visible; a missing lower limit falls back to the positive minimum.
  if (is_log) {
    const lower = min_count / 1.1
    return [y_limit[0] ?? (lower < coord_y_1 ? lower : coord_y_0), coord_y_1]
  }
  return [floor_value < 0 ? coord_y_0 : Math.max(0, coord_y_0), coord_y_1]
}
