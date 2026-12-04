// Data cleaning for plot series: invalid-value handling, physical bounds, local (MAD) outlier
// removal, smoothing (moving average / Savitzky-Golay / Gaussian) and oscillation/instability
// detection, plus the single-series, multi-series and xyz orchestrators built on them.

import { median, partition_point, type Vec2 } from '#lib/math.ts'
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

const index_range = (length: number): number[] => Array.from({ length }, (_, idx) => idx)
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

// Sample variance of each point's surrounding window (non-finite values are skipped)
function compute_local_variance(values: number[], window_size: number): number[] {
  const len = values.length
  const half_window = Math.floor(window_size / 2)
  const result: number[] = Array(len)
  for (let idx = 0; idx < len; idx++) {
    const end = Math.min(len, idx + half_window + 1)
    let [mean, moment_2, count] = [0, 0, 0]
    for (let jdx = Math.max(0, idx - half_window); jdx < end; jdx++) {
      const val = values[jdx]
      if (!Number.isFinite(val)) continue
      count++
      const delta = val - mean
      mean += delta / count
      moment_2 += delta * (val - mean)
    }
    result[idx] = count > 1 ? moment_2 / (count - 1) : 0
  }
  return result
}

const compute_derivatives = (values: number[]): number[] =>
  Array.from(
    { length: Math.max(0, values.length - 1) },
    (_, idx) => values[idx + 1] - values[idx],
  )

type MethodResult = { onset_index: number; score: number }
const NO_ONSET: MethodResult = { onset_index: -1, score: 0 }

// Method 1: first point where the rolling derivative variance exceeds threshold x baseline median
function detect_derivative_variance(
  values: number[],
  window_size: number,
  threshold_multiplier: number,
): MethodResult {
  const derivs = compute_derivatives(values)
  if (derivs.length < window_size) return NO_ONSET
  const local_var = compute_local_variance(derivs, window_size)
  const baseline_end = Math.min(Math.floor(derivs.length / 4), 50)
  const baseline_vars = local_var
    .slice(0, Math.max(baseline_end, window_size))
    .filter((val) => val > 0)
  // A flat baseline (every window variance 0) gives no scale to compare against
  if (baseline_vars.length === 0) return NO_ONSET
  const baseline_median = median(baseline_vars)
  let max_score = 0
  for (let idx = baseline_end; idx < local_var.length; idx++) {
    const ratio = local_var[idx] / baseline_median
    if (ratio > max_score) max_score = ratio
    // +1 converts from derivative index to value index
    if (ratio > threshold_multiplier) return { onset_index: idx + 1, score: ratio }
  }
  return { onset_index: -1, score: max_score }
}

// Method 2: local amplitude (max deviation from local mean) growing past 10x its baseline
function detect_amplitude_growth(values: number[], window_size: number): MethodResult {
  if (values.length < window_size * 3) return NO_ONSET
  const half_window = Math.floor(window_size / 2)
  const amplitudes: number[] = []
  for (let idx = half_window; idx < values.length - half_window; idx++) {
    const start = idx - half_window
    const end = idx + half_window + 1
    let sum = 0
    for (let jdx = start; jdx < end; jdx++) sum += values[jdx]
    const local_mean = sum / (end - start)
    let max_deviation = 0
    for (let jdx = start; jdx < end; jdx++) {
      max_deviation = Math.max(max_deviation, Math.abs(values[jdx] - local_mean))
    }
    amplitudes.push(max_deviation)
  }
  if (amplitudes.length < 10) return NO_ONSET
  const baseline_end = Math.floor(amplitudes.length / 4) // >= 2, so the slice is never empty
  const baseline_amp = median(amplitudes.slice(0, baseline_end))
  if (baseline_amp === 0) return NO_ONSET
  let max_score = 0
  for (let idx = baseline_end; idx < amplitudes.length; idx++) {
    const ratio = amplitudes[idx] / baseline_amp
    if (ratio > max_score) max_score = ratio
    if (ratio > 10) return { onset_index: idx + half_window, score: ratio / 10 }
  }
  return { onset_index: -1, score: max_score / 10 }
}

// Method 3: more than max_changes derivative sign changes inside one window
function detect_sign_change_frequency(values: number[], window_size: number): MethodResult {
  const max_changes = 3
  const n_derivs = values.length - 1
  if (n_derivs < window_size * 2) return NO_ONSET
  const half_window = Math.floor(window_size / 2)
  let max_score = 0
  for (let idx = half_window; idx < n_derivs - half_window; idx++) {
    let sign_changes = 0
    for (let jdx = idx - half_window + 1; jdx < idx + half_window + 1; jdx++) {
      const [prev, cur, next] = [values[jdx - 1], values[jdx], values[jdx + 1]]
      if ((prev < cur && cur > next) || (prev > cur && cur < next)) sign_changes++
    }
    const score = sign_changes / max_changes
    if (score > max_score) max_score = score
    if (sign_changes > max_changes) return { onset_index: idx + 1, score }
  }
  return { onset_index: -1, score: max_score }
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
  const threshold = config.oscillation_threshold ?? DEFAULT_OSCILLATION_THRESHOLD
  const weights = {
    derivative_variance: config.oscillation_weights?.derivative_variance ?? 1,
    amplitude_growth: config.oscillation_weights?.amplitude_growth ?? 1,
    sign_changes: config.oscillation_weights?.sign_changes ?? 1,
  }
  const valid_indices: number[] = []
  const valid_y: number[] = []
  for (let idx = 0; idx < y_values.length; idx++) {
    if (!Number.isFinite(y_values[idx])) continue
    valid_indices.push(idx)
    valid_y.push(y_values[idx])
  }
  if (valid_y.length < window_size * 2) {
    const method_scores = { derivative_variance: 0, amplitude_growth: 0, sign_changes: 0 }
    return { detected: false, onset_index: -1, onset_x: NaN, combined_score: 0, method_scores }
  }
  const results = {
    derivative_variance: detect_derivative_variance(valid_y, window_size, threshold),
    amplitude_growth: detect_amplitude_growth(valid_y, window_size),
    sign_changes: detect_sign_change_frequency(valid_y, window_size),
  }
  const methods = (
    [`derivative_variance`, `amplitude_growth`, `sign_changes`] as const
  ).filter((method) => weights[method] > 0)
  const total_weight = methods.reduce((sum, method) => sum + weights[method], 0)
  const combined_score =
    total_weight > 0
      ? methods.reduce((sum, method) => sum + weights[method] * results[method].score, 0) /
        total_weight
      : 0
  const onsets = methods.map((method) => results[method].onset_index).filter((idx) => idx >= 0)
  const valid_onset = onsets.length > 0 ? Math.min(...onsets) : -1
  // Every method's onset indexes valid_y, so it maps back through valid_indices
  const onset_index = valid_onset >= 0 ? valid_indices[valid_onset] : -1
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

  add(value: number): void {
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

// Solve the square system A x = b in place by Gaussian elimination with partial pivoting.
// Returns null when A is singular.
function solve_linear(matrix: number[][], rhs: number[]): number[] | null {
  const size = rhs.length
  const aug = matrix.map((row, idx) => [...row, rhs[idx]])
  for (let col = 0; col < size; col++) {
    let pivot_row = col
    for (let row = col + 1; row < size; row++) {
      if (Math.abs(aug[row][col]) > Math.abs(aug[pivot_row][col])) pivot_row = row
    }
    if (Math.abs(aug[pivot_row][col]) < 1e-10) return null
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
function compute_savgol_coefficients(window: number, order: number, at = 0): number[] {
  const half = Math.floor(window / 2)
  const offsets = Array.from({ length: 2 * half + 1 }, (_, idx) => idx - half)
  const gram = Array.from({ length: order + 1 }, (_row, row) =>
    Array.from({ length: order + 1 }, (_col, col) =>
      offsets.reduce((sum, offset) => sum + offset ** (row + col), 0),
    ),
  )
  const weights = solve_linear(
    gram,
    Array.from({ length: order + 1 }, (_, pow) => at ** pow),
  )
  if (!weights) return offsets.map(() => 1 / offsets.length)
  return offsets.map((offset) =>
    weights.reduce((sum, weight, power) => sum + weight * offset ** power, 0),
  )
}

// Savitzky-Golay filter (derivative-preserving) - O(n * window)
function smooth_savitzky_golay(
  values: number[],
  window: number,
  polynomial_order: number = DEFAULT_POLYNOMIAL_ORDER,
): number[] {
  if (values.length === 0) return []
  // Window must be odd, at least polynomial_order + 2 wide and no wider than the data
  let actual_window = window % 2 === 0 ? window + 1 : window
  actual_window = Math.min(Math.max(actual_window, polynomial_order + 2), values.length)
  if (actual_window % 2 === 0) actual_window -= 1
  if (actual_window < 3) return [...values]

  const coeffs = compute_savgol_coefficients(actual_window, polynomial_order)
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
      const kernel = compute_savgol_coefficients(actual_window, polynomial_order, offset)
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

// Median and MAD of the finite neighbours of center_idx (the center itself excluded)
function local_median_and_mad(
  values: readonly number[],
  center_idx: number,
  window_half: number,
): { local_median: number; local_mad: number } {
  const neighbours: number[] = []
  const end = Math.min(values.length - 1, center_idx + window_half)
  for (let idx = Math.max(0, center_idx - window_half); idx <= end; idx++) {
    if (idx !== center_idx && Number.isFinite(values[idx])) neighbours.push(values[idx])
  }
  if (neighbours.length === 0) return { local_median: values[center_idx], local_mad: 0 }
  const local_median = median(neighbours)
  const local_mad = median(neighbours.map((val) => Math.abs(val - local_median)))
  return { local_median, local_mad }
}

// Sliding-window MAD outlier detection; returns the indices to drop. Statistics use the original
// values so one removal cannot cascade into false positives. Points within window_half of either
// end are never flagged: their one-sided window would flag the endpoints of any monotonic trend.
function remove_local_outliers(
  y_values: readonly number[],
  config: LocalOutlierConfig,
): number[] {
  const window_half = config.window_half ?? DEFAULT_LOCAL_WINDOW_HALF
  const mad_threshold = config.mad_threshold ?? DEFAULT_LOCAL_MAD_THRESHOLD
  if (!Number.isInteger(window_half) || window_half < 1) {
    throw new RangeError(`window_half must be a positive integer, got ${window_half}`)
  }
  if (!Number.isFinite(mad_threshold) || mad_threshold <= 0) {
    throw new RangeError(`mad_threshold must be finite and positive, got ${mad_threshold}`)
  }
  const len = y_values.length
  // Need enough neighbours for meaningful local statistics
  if (len < window_half * 2 + 1) return []
  const removed: number[] = []
  for (let idx = window_half; idx < len - window_half; idx++) {
    if (!Number.isFinite(y_values[idx])) continue
    const { local_median, local_mad } = local_median_and_mad(y_values, idx, window_half)
    // A flat neighbourhood has zero tolerance: retain its baseline, remove isolated spikes.
    if (Math.abs(y_values[idx] - local_median) > local_mad * mad_threshold) removed.push(idx)
  }
  return removed
}

// === Invalid values and bounds ===

// Interpolate the caller's working copy in place and count invalid values.
// Edges hold the nearest finite value.
function interpolate_invalid_values(cleaned: number[]): number {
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
      const frac = (idx - left_idx) / (right_idx - left_idx)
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

// Resolve static or x-dependent bounds at one x. NaN values compare false on both checks and
// therefore count as in-bounds.
const bounds_violation = (
  y_val: number,
  x_val: number,
  bounds: PhysicalBounds,
): { below: number | null; above: number | null } => {
  const min = typeof bounds.min === `function` ? bounds.min(x_val) : bounds.min
  const max = typeof bounds.max === `function` ? bounds.max(x_val) : bounds.max
  return {
    below: min !== undefined && y_val < min ? min : null,
    above: max !== undefined && y_val > max ? max : null,
  }
}

function apply_bounds(
  x_values: readonly number[],
  y_values: number[],
  bounds: PhysicalBounds,
): { y: number[]; violations: number; filtered_indices: number[] } {
  const mode = bounds.mode ?? `clamp`
  const result = [...y_values]
  const filtered_indices: number[] = []
  let violations = 0
  for (let idx = 0; idx < result.length; idx++) {
    const { below, above } = bounds_violation(result[idx], x_values[idx], bounds)
    if (below === null && above === null) continue
    violations++
    if (mode === `clamp`) result[idx] = above ?? below ?? result[idx]
    else if (mode === `filter`) filtered_indices.push(idx)
    else result[idx] = NaN
  }
  return { y: result, violations, filtered_indices }
}

// === Series orchestration ===

export function clean_series<T extends DataSeries>(
  series: T,
  config: CleaningConfig = {},
): CleaningResult<T> {
  assert_series_lengths(series)
  const invalid_mode = config.invalid_values ?? `remove`
  const quality = create_cleaning_quality()

  // `kept` indexes the original arrays; y_arr stays aligned with it so every filter pass
  // touches only those two and the auxiliary arrays are materialized once at the end.
  let kept = index_range(series.y.length)
  let y_arr = Array.from(series.y)
  const drop = (removed: readonly number[]) => {
    if (removed.length === 0) return
    const removed_set = new Set(removed)
    const survivors = index_range(kept.length).filter((idx) => !removed_set.has(idx))
    kept = pick(kept, survivors)
    y_arr = pick(y_arr, survivors)
    quality.points_removed += removed.length
  }

  if (invalid_mode === `interpolate`) {
    quality.invalid_values_found = interpolate_invalid_values(y_arr)
  } else {
    const removed: number[] = []
    for (const idx of kept) {
      if (Number.isFinite(y_arr[idx])) continue
      quality.invalid_values_found++
      if (invalid_mode === `remove`) removed.push(idx)
    }
    drop(removed)
  }

  if (config.bounds) {
    const {
      y: coord_y,
      violations,
      filtered_indices,
    } = apply_bounds(pick(series.x, kept), y_arr, config.bounds)
    y_arr = coord_y
    quality.bounds_violations = violations
    drop(filtered_indices)
  }

  if (config.local_outliers) {
    const removed_indices = remove_local_outliers(y_arr, config.local_outliers)
    quality.outliers_removed = removed_indices.length
    drop(removed_indices)
  }

  let x_arr = pick(series.x, kept)
  if (config.smooth) y_arr = apply_smoothing(x_arr, y_arr, config.smooth)

  const instability = detect_instability(x_arr, y_arr, config)
  quality.oscillation_detected = instability.detected
  quality.oscillation_score = instability.combined_score
  if (instability.detected && instability.onset_index >= 0) {
    if ((config.truncation_mode ?? `mark_unstable`) === `hard_cut`) {
      quality.truncated_at_x = instability.onset_x
      drop(index_range(x_arr.length).slice(instability.onset_index))
      x_arr = pick(series.x, kept)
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
  const invalid_mode = config.invalid_values ?? `remove`
  const { bounds, smooth } = config
  assert_aligned_lengths(
    `clean_multi_series`,
    Object.fromEntries([[`x`, x_values], ...y_arrays.map((arr, idx) => [`y[${idx}]`, arr])]),
  )
  const { length } = x_values
  const kept_indices = index_range(length).filter(
    (idx) =>
      invalid_mode !== `remove` || y_arrays.every((array) => Number.isFinite(array[idx])),
  )
  let coord_x = pick(x_values, kept_indices)
  const quality = y_arrays.map((array) => {
    let invalid_count = 0
    for (let idx = 0; idx < length; idx++) if (!Number.isFinite(array[idx])) invalid_count++
    return create_cleaning_quality(length - kept_indices.length, invalid_count)
  })
  const removed = new Set<number>()
  let cleaned_y = y_arrays.map((array, array_idx) => {
    let cleaned = pick(array, kept_indices)
    if (invalid_mode === `interpolate`) interpolate_invalid_values(cleaned)
    if (bounds) {
      const result = apply_bounds(coord_x, cleaned, bounds)
      cleaned = result.y
      quality[array_idx].bounds_violations = result.violations
      for (const idx of result.filtered_indices) removed.add(idx)
    }
    return cleaned
  })
  if (removed.size) {
    const kept = index_range(coord_x.length).filter((idx) => !removed.has(idx))
    coord_x = pick(coord_x, kept)
    cleaned_y = cleaned_y.map((array) => pick(array, kept))
    for (const entry of quality) entry.points_removed += removed.size
  }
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
  const invalid_mode = config.invalid_values ?? `remove`
  const { bounds, smooth, primary_axis = `x` } = config
  assert_aligned_lengths(`clean_xyz`, { x: x_values, y: y_values, z: z_values })
  const { length } = x_values
  const columns = { x: x_values, y: y_values, z: z_values }
  const axes = [`x`, `y`, `z`] as const
  const pick_rows = (cols: typeof columns, indices: number[]) => ({
    x: pick(cols.x, indices),
    y: pick(cols.y, indices),
    z: pick(cols.z, indices),
  })

  let invalid_count = 0
  const kept_indices: number[] = []
  for (let idx = 0; idx < length; idx++) {
    const invalid_here = axes.filter((axis) => !Number.isFinite(columns[axis][idx])).length
    invalid_count += invalid_here
    if (invalid_here === 0 || invalid_mode !== `remove`) kept_indices.push(idx)
  }
  const quality = create_cleaning_quality(length - kept_indices.length, invalid_count)
  let filtered = pick_rows(columns, kept_indices)
  if (invalid_mode === `interpolate`) {
    for (const axis of axes) interpolate_invalid_values(filtered[axis])
  }
  if (bounds) {
    const result = apply_bounds(filtered.x, filtered[primary_axis], bounds)
    filtered[primary_axis] = result.y
    quality.bounds_violations = result.violations
    quality.points_removed += result.filtered_indices.length
    if (result.filtered_indices.length) {
      const removed = new Set(result.filtered_indices)
      filtered = pick_rows(
        filtered,
        index_range(filtered.x.length).filter((idx) => !removed.has(idx)),
      )
    }
  }
  // x is the independent variable (time, index, ...) and is never smoothed
  if (smooth) {
    filtered.y = apply_smoothing(filtered.x, filtered.y, smooth)
    filtered.z = apply_smoothing(filtered.x, filtered.z, smooth)
  }
  return { ...filtered, quality }
}
