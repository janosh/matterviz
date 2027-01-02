// Data cleaning for plot series: invalid-value handling, physical bounds, local (MAD) outlier
// removal, smoothing (moving average / Savitzky-Golay / Gaussian) and oscillation/instability
// detection, plus the single-series, multi-series and xyz orchestrators built on them.

import { median_and_mad, partition_point, quantile_unordered, type Vec2 } from '#lib/math.ts'
import type { DataSeries, NumericColumn } from '#lib/plot/core/types.ts'
import {
  assert_aligned_lengths,
  assert_series_lengths,
  is_numeric_column,
  PER_POINT_KEYS,
} from '#lib/plot/core/types.ts'
import { gaussian_kernel_smooth } from '#lib/spectral/helpers.ts'

// === Types ===

// How to handle invalid values (NaN, Infinity)
export type InvalidValueMode = `remove` | `propagate` | `interpolate`

// Truncation strategy when instability detected
export type TruncationMode = `hard_cut` | `mark_unstable`

export interface PhysicalBounds {
  min?: number | ((coord_x: number) => number) // Static or x-dependent minimum
  max?: number | ((coord_x: number) => number) // Static or x-dependent maximum
  mode?: `clamp` | `filter` | `null` // How to handle violations (default: clamp)
}

// Oscillation detection weights (all default to 1.0)
export interface OscillationWeights {
  derivative_variance?: number
  amplitude_growth?: number
  sign_changes?: number
}

export type SmoothingConfig =
  | { type: `moving_avg`; window: number }
  | { type: `savgol`; window: number; polynomial_order?: number } // window must be odd
  | { type: `gaussian`; sigma: number } // sigma controls Gaussian kernel width

// Local outlier detection config (sliding window approach)
export interface LocalOutlierConfig {
  window_half?: number // Points on each side for local context (default: 7)
  mad_threshold?: number // MADs from local median to flag outlier (default: 2.0)
}

export interface InstabilityResult {
  detected: boolean
  onset_index: number
  onset_x: number
  combined_score: number
  method_scores: {
    derivative_variance: number
    amplitude_growth: number
    sign_changes: number
  }
}

export interface CleaningConfig {
  oscillation_threshold?: number // Combined score threshold (default: 3.0)
  oscillation_weights?: OscillationWeights
  window_size?: number // Rolling window for detection (default: 5)
  invalid_values?: InvalidValueMode // NaN/Infinity handling (default: 'remove')
  bounds?: PhysicalBounds
  smooth?: SmoothingConfig
  local_outliers?: LocalOutlierConfig
  truncation_mode?: TruncationMode // default: 'mark_unstable'
  in_place?: boolean // Mutate the input series object (default: true)
}

export interface CleaningQuality {
  points_removed: number
  invalid_values_found: number // NaN/Infinity count
  oscillation_detected: boolean
  oscillation_score?: number
  bounds_violations: number
  outliers_removed?: number
  stable_range?: Vec2 // [start_x, end_x] if mark_unstable mode
  truncated_at_x?: number // x value if hard_cut mode
}

export interface CleaningResult<T = DataSeries> {
  series: T // Cleaned data (same ref if in_place)
  quality: CleaningQuality
}

const DEFAULT_WINDOW_SIZE = 5
const DEFAULT_OSCILLATION_THRESHOLD = 3.0
const DEFAULT_POLYNOMIAL_ORDER = 2
const DEFAULT_LOCAL_WINDOW_HALF = 7
const DEFAULT_LOCAL_MAD_THRESHOLD = 2.0

function index_range(length: number): number[] {
  const indices = Array<number>(length)
  for (let idx = 0; idx < length; idx++) indices[idx] = idx
  return indices
}
const pick = <T>(arr: ArrayLike<T>, indices: readonly number[]): T[] =>
  indices.map((idx) => arr[idx])

const create_cleaning_quality = (
  points_removed = 0,
  invalid_values_found = 0,
): CleaningQuality => ({
  points_removed,
  invalid_values_found,
  oscillation_detected: false,
  bounds_violations: 0,
})

// === Instability detection ===

type MethodResult = { onset_index: number; score: number }
const NO_ONSET: MethodResult = { onset_index: -1, score: 0 }

// Both growth tests stop at the first threshold crossing. Compute only the baseline and
// the windows up to that point. All indices here refer to the finite input values.
function detect_growth(
  measure: (idx: number) => number,
  start: number,
  end: number,
  baseline: number[],
  threshold: number,
  min_scale = 0,
): MethodResult {
  if (!baseline.length) return NO_ONSET
  const scale = quantile_unordered(baseline, 0.5)
  if (scale <= min_scale) return NO_ONSET
  let max_score = 0
  for (let idx = start; idx < end; idx++) {
    const ratio = measure(idx) / scale
    if (ratio > threshold) return { onset_index: idx, score: ratio }
    if (ratio > max_score) max_score = ratio
  }
  return { onset_index: -1, score: max_score }
}

// Method 1: rolling sample variance of first derivatives, relative to a non-flat baseline
function detect_derivative_variance(
  values: readonly number[],
  derivs: Float64Array,
  window_size: number,
  threshold: number,
): MethodResult {
  const half_window = Math.floor(window_size / 2)
  const variance_at = (value_idx: number): number => {
    const center = value_idx - 1 // derivative idx spans values idx and idx + 1
    const start = Math.max(0, center - half_window)
    const end = Math.min(derivs.length, center + half_window + 1)
    let [mean, moment_2, count] = [0, 0, 0]
    for (let idx = start; idx < end; idx++) {
      const val = derivs[idx]
      if (!Number.isFinite(val)) continue
      count++
      const delta = val - mean
      mean += delta / count
      moment_2 += delta * (val - mean)
    }
    return count > 1 ? moment_2 / (count - 1) : 0
  }
  const baseline_end = Math.min(Math.floor(derivs.length / 4), 50)
  const baseline_size = Math.max(baseline_end, window_size)
  const baseline: number[] = []
  for (let idx = 1; idx <= baseline_size; idx++) {
    const variance = variance_at(idx)
    if (variance > 0) baseline.push(variance)
  }
  // Differences of two rounded samples on a linear ramp (e.g. 0.1 * idx) can vary
  // by two epsilons at the input scale. Test the median without biasing it by
  // discarding individual low-variance windows from a genuinely varying baseline.
  let magnitude = 0
  for (let idx = 0; idx <= baseline_size + half_window; idx++)
    magnitude = Math.max(magnitude, Math.abs(values[idx]))
  const resolution = (2 * Number.EPSILON * magnitude) ** 2
  return detect_growth(
    variance_at,
    baseline_end + 1,
    values.length,
    baseline,
    threshold,
    resolution,
  )
}

// Method 2: local amplitude (max deviation from local mean) growing past 10x its baseline
function detect_amplitude_growth(values: number[], window_size: number): MethodResult {
  const half_window = Math.floor(window_size / 2)
  const n_windows = values.length - 2 * half_window
  if (values.length < window_size * 3 || n_windows < 10) return NO_ONSET
  const amplitude_at = (center: number): number => {
    const start = center - half_window
    const end = center + half_window + 1
    let sum = 0
    for (let idx = start; idx < end; idx++) sum += values[idx]
    const local_mean = sum / (end - start)
    let max_deviation = 0
    for (let idx = start; idx < end; idx++) {
      max_deviation = Math.max(max_deviation, Math.abs(values[idx] - local_mean))
    }
    return max_deviation
  }
  const start = half_window + Math.floor(n_windows / 4)
  const baseline: number[] = []
  for (let idx = half_window; idx < start; idx++) baseline.push(amplitude_at(idx))
  const end = values.length - half_window
  const { onset_index, score } = detect_growth(amplitude_at, start, end, baseline, 10)
  return { onset_index, score: score / 10 }
}

// Method 3: update the sign-change count as each pair enters and leaves the window.
function detect_sign_change_frequency(
  derivs: Float64Array,
  window_size: number,
): MethodResult {
  if (derivs.length < window_size * 2 || window_size === 1) return NO_ONSET
  const max_changes = 3
  const half_window = Math.floor(window_size / 2)
  const n_pairs = 2 * half_window
  // Multiplying the derivatives themselves can underflow to -0 for opposite signs.
  const changes_at = (idx: number) => Math.sign(derivs[idx]) * Math.sign(derivs[idx - 1]) < 0
  let changes = 0
  let peak = 0
  for (let right = 1; right < derivs.length; right++) {
    if (changes_at(right)) changes++
    if (right < n_pairs) continue
    if (right > n_pairs && changes_at(right - n_pairs)) changes--
    if (changes > max_changes)
      return { onset_index: right - half_window + 1, score: changes / max_changes }
    peak = Math.max(peak, changes)
  }
  return { onset_index: -1, score: peak / max_changes }
}

// Combined weighted detection; onset is the earliest onset an enabled method reported
export function detect_instability(
  x_values: ArrayLike<number>,
  y_values: ArrayLike<number>,
  config: Pick<
    CleaningConfig,
    `oscillation_weights` | `oscillation_threshold` | `window_size`
  > = {},
): InstabilityResult {
  const window_size = config.window_size ?? DEFAULT_WINDOW_SIZE
  if (!Number.isSafeInteger(window_size) || window_size < 1)
    throw new RangeError(`window_size must be a positive integer, got ${window_size}`)
  const threshold = config.oscillation_threshold ?? DEFAULT_OSCILLATION_THRESHOLD
  const n_values = y_values.length
  const valid_y = Array<number>(n_values)
  let count = 0
  for (let idx = 0; idx < n_values; idx++) {
    const value = y_values[idx]
    if (Number.isFinite(value)) valid_y[count++] = value
  }
  valid_y.length = count
  if (valid_y.length < window_size * 2) {
    const method_scores = { derivative_variance: 0, amplitude_growth: 0, sign_changes: 0 }
    return { detected: false, onset_index: -1, onset_x: NaN, combined_score: 0, method_scores }
  }
  const derivs = new Float64Array(valid_y.length - 1)
  for (let idx = 0; idx < derivs.length; idx++) derivs[idx] = valid_y[idx + 1] - valid_y[idx]
  const results = {
    derivative_variance: detect_derivative_variance(valid_y, derivs, window_size, threshold),
    amplitude_growth: detect_amplitude_growth(valid_y, window_size),
    sign_changes: detect_sign_change_frequency(derivs, window_size),
  }
  let [weighted_score, total_weight, onset_index] = [0, 0, -1]
  for (const method of [`derivative_variance`, `amplitude_growth`, `sign_changes`] as const) {
    const weight = config.oscillation_weights?.[method] ?? 1
    if (!(weight > 0)) continue
    const { score, onset_index: onset } = results[method]
    weighted_score += weight * score
    total_weight += weight
    if (onset >= 0 && (onset_index < 0 || onset < onset_index)) onset_index = onset
  }
  const combined_score = total_weight ? weighted_score / total_weight : 0
  // Only one index needs mapping back to the original rows. Skip gaps up to that
  // point instead of keeping a second full column of indices for every series.
  if (count < n_values && onset_index >= 0) {
    let remaining = onset_index
    for (let idx = 0; idx < n_values; idx++) {
      if (Number.isFinite(y_values[idx]) && remaining-- === 0) {
        onset_index = idx
        break
      }
    }
  }
  return {
    detected: combined_score >= threshold || onset_index >= 0,
    onset_index,
    onset_x: onset_index >= 0 && onset_index < x_values.length ? x_values[onset_index] : NaN,
    combined_score,
    method_scores: {
      derivative_variance: results.derivative_variance.score,
      amplitude_growth: results.amplitude_growth.score,
      sign_changes: results.sign_changes.score,
    },
  }
}

// === Smoothing ===

// Non-overlapping partial sums retain small terms when large values leave a window.
// Storage grows with the exponent spread: a fixed 32-slot expansion loses terms for inputs
// spanning hundreds of orders of magnitude. Inputs are finite and scaled against overflow.
class SlidingSum {
  private partials: number[] = []

  add(term: number): void {
    let value = term
    let write_idx = 0
    for (const partial of this.partials) {
      const high = value + partial
      const low =
        Math.abs(value) < Math.abs(partial)
          ? value - (high - partial)
          : partial - (high - value)
      if (low !== 0) this.partials[write_idx++] = low
      value = high
    }
    this.partials[write_idx] = value
    this.partials.length = write_idx + 1
  }

  mean(count: number, normalizer: number, tiny_sum: SlidingSum): number {
    if (normalizer === 1) return Number(this) / count
    const main = Number(this)
    const tiny = Number(tiny_sum)
    if (tiny === 0 || Math.abs(main) >= 1) return main / (count / normalizer) + tiny / count
    // Merge before rounding when the two magnitude ranges can cancel.
    const combined = new SlidingSum()
    for (const value of this.partials) combined.add(value * normalizer)
    for (const value of tiny_sum.partials) combined.add(value)
    return Number(combined) / count
  }

  valueOf(): number {
    let idx = this.partials.length - 1
    let high = this.partials[idx] ?? 0
    while (idx > 0) {
      const value = high
      const partial = this.partials[--idx]
      high = value + partial
      const low = partial - (high - value)
      if (low === 0) continue
      // Round a halfway result toward a remaining tail of the same sign.
      if (idx > 0 && Math.sign(low) === Math.sign(this.partials[idx - 1])) {
        const rounded = high + 2 * low
        if (rounded - high === 2 * low) high = rounded
      }
      break
    }
    return high
  }
}

// Centered finite-aware moving average. Each value enters and leaves a compensated sum,
// so the cost is linear in the input length, independent of the window width. Optional
// increasing sample indices avoid computing and allocating outputs a downsampled plot drops.
export function smooth_moving_average(
  values: NumericColumn,
  window: number,
  sample_indices?: readonly number[],
): number[] {
  if (!Number.isSafeInteger(window) || window < 1) {
    throw new RangeError(
      `Moving average window must be a positive safe integer, got ${window}`,
    )
  }
  let previous_idx = -1
  for (const idx of sample_indices ?? []) {
    if (!Number.isInteger(idx) || idx <= previous_idx || idx >= values.length) {
      throw new RangeError(
        `Moving average sample indices must increase within 0..${values.length - 1}`,
      )
    }
    previous_idx = idx
  }
  if (values.length === 0 || window === 1 || sample_indices?.length === 0)
    return sample_indices ? sample_indices.map((idx) => values[idx]) : Array.from(values)
  const half_window = Math.floor(window / 2)
  const max_count = Math.min(values.length, 2 * half_window + 1)
  let max_abs = 0
  for (const value of values)
    if (Number.isFinite(value)) max_abs = Math.max(max_abs, Math.abs(value))
  // Only scale when a window could overflow; keep tiny terms unscaled so they survive.
  const normalizer =
    max_abs >= Number.MAX_VALUE / max_count ? 2 ** Math.ceil(Math.log2(max_count)) : 1
  const min_scaled = normalizer === 1 ? 0 : 2 ** -1022 * normalizer
  const result = Array<number>(sample_indices?.length ?? values.length)
  let sample_idx = 0
  const sum = new SlidingSum()
  const tiny_sum = new SlidingSum()
  let count = 0
  let start = 0
  let end = 0
  for (let idx = 0; idx < values.length; idx++) {
    const next_start = Math.max(0, idx - half_window)
    const next_end = Math.min(values.length, idx + half_window + 1)
    while (start < next_start) {
      const value = values[start++]
      if (!Number.isFinite(value)) continue
      if (Math.abs(value) < min_scaled) tiny_sum.add(-value)
      else sum.add(-value / normalizer)
      count--
    }
    while (end < next_end) {
      const value = values[end++]
      if (!Number.isFinite(value)) continue
      if (Math.abs(value) < min_scaled) tiny_sum.add(value)
      else sum.add(value / normalizer)
      count++
    }
    // Retain every add/remove operation even between requested samples: compensated sums
    // depend on their order. Only output allocation and mean evaluation are sparse.
    if (!sample_indices || sample_indices[sample_idx] === idx) {
      result[sample_idx++] = count > 0 ? sum.mean(count, normalizer, tiny_sum) : values[idx]
    }
  }
  return result
}

// Eliminate on an augmented copy so each kernel can reuse the same Gram matrix.
function solve_linear(matrix: number[][], rhs: number[]): number[] {
  const size = rhs.length
  const aug = matrix.map((row, idx) => [...row, rhs[idx]])
  for (let col = 0; col < size; col++) {
    let pivot_row = col
    for (let row = col + 1; row < size; row++) {
      if (Math.abs(aug[row][col]) > Math.abs(aug[pivot_row][col])) pivot_row = row
    }
    if (!Number.isFinite(aug[pivot_row][col]) || Math.abs(aug[pivot_row][col]) < 1e-10)
      throw new RangeError(`Cannot solve Savitzky-Golay fit of order ${size - 1}`)
    ;[aug[col], aug[pivot_row]] = [aug[pivot_row], aug[col]]
    const pivot = aug[col][col]
    for (let jdx = col; jdx <= size; jdx++) aug[col][jdx] /= pivot
    for (let row = 0; row < size; row++) {
      if (row === col) continue
      const factor = aug[row][col]
      if (factor === 0) continue
      for (let jdx = col; jdx <= size; jdx++) aug[row][jdx] -= factor * aug[col][jdx]
    }
  }
  return aug.map((row) => row[size])
}

// Savitzky-Golay kernel evaluating the window's least-squares polynomial at offset `at` from
// its center (0: the smoothing kernel): row p(at) (V^T V)^-1 V^T for the Vandermonde matrix V
// of window offsets and p the powers of `at`. With A = V^T V symmetric, one linear solve for
// w = A^-1 p gives coefficient_j = sum_k w_k * offset_j^k.
function savgol_kernel(window: number, order: number) {
  const half = Math.floor(window / 2)
  // All positions share V and the Gram matrix. Each anti-diagonal of V^T V is
  // the same sum of powers, so compute it once in the original sample order.
  const powers = index_range(order + 1)
  const offsets = index_range(window).map((idx) => idx - half)
  const basis = offsets.map((offset) => powers.map((power) => offset ** power))
  const moments = index_range(2 * order + 1).map((power) =>
    offsets.reduce((sum, offset) => sum + offset ** power, 0),
  )
  const gram = powers.map((row) => powers.map((col) => moments[row + col]))
  return (at: number) => {
    const weights = solve_linear(gram, basis[at + half])
    return basis.map((row) =>
      weights.reduce((sum, weight, power) => sum + weight * row[power], 0),
    )
  }
}

// Savitzky-Golay filter (derivative-preserving) - O(n * window)
function smooth_savitzky_golay(
  values: number[],
  window: number,
  polynomial_order: number = DEFAULT_POLYNOMIAL_ORDER,
): number[] {
  if (!Number.isSafeInteger(window) || window < 1)
    throw new RangeError(`Savitzky-Golay window must be a positive integer, got ${window}`)
  if (!Number.isSafeInteger(polynomial_order) || polynomial_order < 0)
    throw new RangeError(`Invalid Savitzky-Golay polynomial_order ${polynomial_order}`)
  if (values.length === 0) return []
  // Use an odd window no wider than the data. A degree-d fit needs at least d+1 samples.
  let actual_window = window % 2 === 0 ? window + 1 : window
  actual_window = Math.min(Math.max(actual_window, polynomial_order + 2), values.length)
  if (actual_window % 2 === 0) actual_window -= 1
  if (actual_window < 3) return [...values]
  if (actual_window <= polynomial_order)
    throw new RangeError(
      `Savitzky-Golay polynomial_order ${polynomial_order} must be below window size ${actual_window}`,
    )

  const kernel_at = savgol_kernel(actual_window, polynomial_order)
  const coeffs = kernel_at(0)
  const half = Math.floor(actual_window / 2)
  const coeffs_sum = coeffs.reduce((sum, coeff) => sum + coeff, 0)
  const len = values.length
  const result: number[] = Array(len)
  for (let idx = 0; idx < len; idx++) {
    let [sum, weight_sum] = [0, 0]
    for (let jdx = 0; jdx < actual_window; jdx++) {
      const data_idx = idx - half + jdx
      if (data_idx < 0 || data_idx >= len || !Number.isFinite(values[data_idx])) continue
      sum += coeffs[jdx] * values[data_idx]
      weight_sum += coeffs[jdx]
    }
    // Renormalize over the finite neighbours. A window whose finite coefficients cancel
    // (e.g. a fully-determined fit with a non-finite center) has nothing to smooth with.
    result[idx] = Math.abs(weight_sum) > 1e-9 ? (sum / weight_sum) * coeffs_sum : values[idx]
  }
  // The first and last `half` points have no centered window: a truncated kernel bends even a
  // line (y = x read 0.23 at x = 0), so they take the outermost full window's fit (scipy's
  // mode=`interp`), unless that window holds a non-finite value.
  const fit_edge = (window_start: number, sign: -1 | 1): void => {
    const edge = values.slice(window_start, window_start + actual_window)
    if (!edge.every(Number.isFinite)) return
    for (let offset = sign; Math.abs(offset) <= half; offset += sign) {
      const kernel = kernel_at(offset)
      let fitted = 0
      for (let jdx = 0; jdx < actual_window; jdx++) fitted += kernel[jdx] * edge[jdx]
      result[window_start + half + offset] = fitted
    }
  }
  fit_edge(0, -1)
  fit_edge(len - actual_window, 1)
  return result
}

function apply_smoothing(
  x_values: number[],
  y_values: number[],
  config: SmoothingConfig,
): number[] {
  if (config.type === `moving_avg`) return smooth_moving_average(y_values, config.window)
  if (config.type === `savgol`) {
    return smooth_savitzky_golay(y_values, config.window, config.polynomial_order)
  }
  // Nadaraya-Watson, not the DOS convolution: on the irregular grid outlier removal leaves, a
  // measure-weighted convolution droops at the series ends. NW is exact on constants.
  return gaussian_kernel_smooth(x_values, y_values, config.sigma)
}

// === Local outlier removal ===

// Sliding-window MAD outlier detection marks rows to drop. Statistics use the original
// values so one removal cannot cascade into false positives. Points within window_half of either
// end are never flagged: their one-sided window would flag the endpoints of any monotonic trend.
function remove_local_outliers(
  y_values: readonly number[],
  config: LocalOutlierConfig,
): Uint8Array {
  const window_half = config.window_half ?? DEFAULT_LOCAL_WINDOW_HALF
  const mad_threshold = config.mad_threshold ?? DEFAULT_LOCAL_MAD_THRESHOLD
  if (!Number.isInteger(window_half) || window_half < 1) {
    throw new RangeError(`window_half must be a positive integer, got ${window_half}`)
  }
  if (!Number.isFinite(mad_threshold) || mad_threshold <= 0) {
    throw new RangeError(`mad_threshold must be finite and positive, got ${mad_threshold}`)
  }
  const len = y_values.length
  const removed = new Uint8Array(len)
  // Only complete windows are visited. Reuse the finite neighbours as scratch for both
  // the in-place median and the median absolute deviation, leaving the series untouched.
  const neighbours: number[] = []
  for (let idx = window_half; idx < len - window_half; idx++) {
    if (!Number.isFinite(y_values[idx])) continue
    let count = 0
    for (let jdx = idx - window_half; jdx <= idx + window_half; jdx++) {
      if (jdx !== idx && Number.isFinite(y_values[jdx])) neighbours[count++] = y_values[jdx]
    }
    if (!count) continue
    neighbours.length = count
    const [local_median, local_mad] = median_and_mad(neighbours)
    // A flat neighbourhood has zero tolerance: retain its baseline, remove isolated spikes.
    if (Math.abs(y_values[idx] - local_median) > local_mad * mad_threshold) removed[idx] = 1
  }
  return removed
}

// === Invalid values and bounds ===

// Interpolate the caller's working copy in place, by distance in `xs` (by index without one, or
// where x doesn't run between the two neighbors), and count invalid values. Edges hold the
// nearest finite value.
function interpolate_invalid_values(cleaned: number[], xs?: readonly number[]): number {
  let invalid_count = 0
  let left_idx = -1
  let right_idx = 0
  for (let idx = 0; idx < cleaned.length; idx++) {
    if (Number.isFinite(cleaned[idx])) {
      left_idx = idx
      continue
    }
    invalid_count++
    right_idx = Math.max(right_idx, idx + 1)
    while (right_idx < cleaned.length && !Number.isFinite(cleaned[right_idx])) right_idx++
    const has_left = left_idx >= 0
    const has_right = right_idx < cleaned.length
    if (has_left && has_right) {
      const x_frac = xs ? (xs[idx] - xs[left_idx]) / (xs[right_idx] - xs[left_idx]) : NaN
      const frac =
        x_frac >= 0 && x_frac <= 1 ? x_frac : (idx - left_idx) / (right_idx - left_idx)
      const [left, right] = [cleaned[left_idx], cleaned[right_idx]]
      const span = right - left
      // Opposite extreme endpoints can overflow their difference while the result is finite.
      cleaned[idx] = Number.isFinite(span)
        ? left + frac * span
        : (1 - frac) * left + frac * right
    } else cleaned[idx] = has_left ? cleaned[left_idx] : has_right ? cleaned[right_idx] : 0
    if (Number.isFinite(cleaned[idx])) left_idx = idx
  }
  return invalid_count
}

// Compact the working columns together. A row can fail in several series but
// counts only once. Skip the prefix that doesn't move.
function drop_rows(columns: number[][], removed: Uint8Array): number {
  let write = removed.indexOf(1)
  if (write < 0) return 0
  for (let idx = write + 1; idx < removed.length; idx++) {
    if (removed[idx]) continue
    for (const column of columns) column[write] = column[idx]
    write++
  }
  for (const column of columns) column.length = write
  return removed.length - write
}

// The first column is x. Extra columns (shared x or original indices) follow removals without
// participating in the invalid-value checks.
function clean_invalid_rows(
  values: number[][],
  mode: InvalidValueMode = `remove`,
  columns = values,
): CleaningQuality[] {
  const removed = mode === `remove` ? new Uint8Array(columns[0].length) : null
  const quality = values.map((column) => {
    if (mode === `interpolate`) {
      const xs = column === columns[0] ? undefined : columns[0]
      return create_cleaning_quality(0, interpolate_invalid_values(column, xs))
    }
    let invalid_count = 0
    for (let idx = 0; idx < column.length; idx++) {
      if (Number.isFinite(column[idx])) continue
      invalid_count++
      if (removed) removed[idx] = 1
    }
    return create_cleaning_quality(0, invalid_count)
  })
  const dropped = removed ? drop_rows(columns, removed) : 0
  for (const entry of quality) entry.points_removed = dropped
  return quality
}

// Resolve bounds against x before filtering, so every series sees the same rows.
function apply_bounds(
  xs: number[],
  ys: number[],
  { min, max, mode = `clamp` }: PhysicalBounds,
  removed: Uint8Array,
): number {
  let violations = 0
  for (let idx = 0; idx < ys.length; idx++) {
    const lower = typeof min === `function` ? min(xs[idx]) : min
    const upper = typeof max === `function` ? max(xs[idx]) : max
    let limit: number
    if (upper !== undefined && ys[idx] > upper) limit = upper
    else if (lower !== undefined && ys[idx] < lower) limit = lower
    else continue
    violations++
    if (mode === `filter`) removed[idx] = 1
    else ys[idx] = mode === `clamp` ? limit : NaN
  }
  return violations
}

function clean_y_columns(
  xs: number[],
  ys: number[][],
  { invalid_values, bounds }: CleaningConfig,
  kept?: number[],
) {
  const columns = [xs, ...ys]
  if (kept) columns.push(kept)
  const quality = clean_invalid_rows(ys, invalid_values, columns)
  if (bounds) {
    const removed = new Uint8Array(bounds.mode === `filter` ? xs.length : 0)
    for (const [idx, column] of ys.entries())
      quality[idx].bounds_violations = apply_bounds(xs, column, bounds, removed)
    const dropped = drop_rows(columns, removed)
    for (const entry of quality) entry.points_removed += dropped
  }
  return quality
}

// === Series orchestration ===

export function clean_series<T extends DataSeries>(
  series: T,
  config: CleaningConfig = {},
): CleaningResult<T> {
  assert_series_lengths(series)
  // Track original rows so all per-point metadata can be picked just once.
  const kept = index_range(series.y.length)
  const x_arr = Array.from(series.x)
  let y_arr = Array.from(series.y)
  const [quality] = clean_y_columns(x_arr, [y_arr], config, kept)
  if (config.local_outliers) {
    const removed = remove_local_outliers(y_arr, config.local_outliers)
    quality.outliers_removed = drop_rows([x_arr, y_arr, kept], removed)
    quality.points_removed += quality.outliers_removed
  }
  if (config.smooth) y_arr = apply_smoothing(x_arr, y_arr, config.smooth)

  const instability = detect_instability(x_arr, y_arr, config)
  quality.oscillation_detected = instability.detected
  quality.oscillation_score = instability.combined_score
  if (instability.detected && instability.onset_index >= 0) {
    if ((config.truncation_mode ?? `mark_unstable`) === `hard_cut`) {
      quality.truncated_at_x = instability.onset_x
      quality.points_removed += kept.length - instability.onset_index
      for (const column of [kept, x_arr, y_arr]) column.length = instability.onset_index
    } else quality.stable_range = [x_arr[0], instability.onset_x]
  }

  const result_series = (config.in_place ?? true) ? series : { ...series }
  result_series.x = x_arr
  result_series.y = y_arr
  // Filter every per-point field once; scalar styles and metadata stay untouched.
  for (const key of [`raw_y`, `point_ids`, ...PER_POINT_KEYS] as const) {
    const value = series[key]
    if (is_numeric_column(value))
      Object.assign(result_series, { [key]: pick<unknown>(value, kept) })
  }
  // A break names the first point of a new stretch: it moves to the first survivor at or
  // after it, and breaks left with no point between them (or after them) merge or drop
  if (series.line_breaks) {
    const breaks = series.line_breaks.map((break_idx) =>
      partition_point(kept, (idx) => idx < break_idx),
    )
    result_series.line_breaks = [...new Set(breaks)].filter(
      (break_idx) => break_idx > 0 && break_idx < kept.length,
    )
  }
  const pick_error = (side: number | readonly number[]) =>
    typeof side === `number` ? side : pick(side, kept)
  for (const key of [`x_error`, `y_error`] as const) {
    const error = series[key]
    if (error === undefined || typeof error === `number`) continue
    result_series[key] =
      `upper` in error
        ? { upper: pick_error(error.upper), lower: pick_error(error.lower) }
        : pick(error, kept)
  }
  return { series: result_series, quality }
}

// Clean multiple y-series with shared x, filtering to intersection of valid indices
export function clean_multi_series(
  x_values: ArrayLike<number>,
  y_arrays: number[][],
  config: CleaningConfig = {},
): { x: number[]; cleaned_y: number[][]; quality: CleaningQuality[] } {
  const { smooth } = config
  assert_aligned_lengths(`clean_multi_series`, {
    x: x_values,
    ...Object.fromEntries(y_arrays.map((arr, idx) => [`y[${idx}]`, arr])),
  })
  const coord_x = Array.from(x_values)
  let cleaned_y = y_arrays.map((array) => Array.from(array))
  const quality = clean_y_columns(coord_x, cleaned_y, config)
  if (smooth) cleaned_y = cleaned_y.map((array) => apply_smoothing(coord_x, array, smooth))
  return { x: coord_x, cleaned_y, quality }
}

// Clean correlated x/y/z for 3D data. All three arrays are filtered to the intersection of
// valid indices; bounds apply to `primary_axis` (resolved against x for x-dependent bounds).
export function clean_xyz(
  x_values: ArrayLike<number>,
  y_values: ArrayLike<number>,
  z_values: ArrayLike<number>,
  config: CleaningConfig & { primary_axis?: `x` | `y` | `z` } = {},
): { x: number[]; y: number[]; z: number[]; quality: CleaningQuality } {
  const { invalid_values, bounds, smooth, primary_axis = `x` } = config
  assert_aligned_lengths(`clean_xyz`, { x: x_values, y: y_values, z: z_values })
  const filtered = {
    x: Array.from(x_values),
    y: Array.from(y_values),
    z: Array.from(z_values),
  }
  const columns = Object.values(filtered)
  const counts = clean_invalid_rows(columns, invalid_values)
  const quality = create_cleaning_quality(
    x_values.length - filtered.x.length,
    counts.reduce((total, entry) => total + entry.invalid_values_found, 0),
  )
  if (bounds) {
    const removed = new Uint8Array(bounds.mode === `filter` ? filtered.x.length : 0)
    quality.bounds_violations = apply_bounds(
      filtered.x,
      filtered[primary_axis],
      bounds,
      removed,
    )
    quality.points_removed += drop_rows(columns, removed)
  }
  // x is the independent variable (time, index, ...) and is never smoothed
  if (smooth) {
    filtered.y = apply_smoothing(filtered.x, filtered.y, smooth)
    filtered.z = apply_smoothing(filtered.x, filtered.z, smooth)
  }
  return { ...filtered, quality }
}
