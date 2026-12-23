// Bragg-angle instrumental broadening. The convolution itself is domain-neutral and lives in
// #lib/lineshape; only the Caglioti width model below is specific to degrees of 2θ. Plus the
// thinning of long scans for display.
import { broaden_peaks } from '#lib/lineshape.ts'
import { array_max, to_radians, type Vec2 } from '#lib/math.ts'
import type { XrdPattern } from './index.ts'

// Caglioti U, V, W plus the pseudo-Voigt mixing shape_factor (0 = Gaussian, 1 = Lorentzian)
export type BroadeningParams = { U: number; V: number; W: number; shape_factor: number }

export const DEFAULT_BROADENING: BroadeningParams = {
  U: 0.04,
  V: -0.02,
  W: 0.02,
  shape_factor: 0.5,
}

// Caglioti FWHM² = U·tan²θ + V·tanθ + W, in degrees 2θ. Throws on a non-positive radicand:
// flooring it gave a FWHM far under the grid step, dumping a whole peak on one grid point.
export function caglioti_fwhm(
  two_theta: number,
  coeff_u: number,
  coeff_v: number,
  coeff_w: number,
): number {
  const tan_theta = Math.tan(to_radians(two_theta / 2))
  const radicand = coeff_u * tan_theta ** 2 + coeff_v * tan_theta + coeff_w
  if (!(radicand > 0)) {
    throw new Error(
      `Caglioti FWHM² = U·tan²θ + V·tanθ + W is ${radicand} at 2θ = ${two_theta}° ` +
        `(U=${coeff_u}, V=${coeff_v}, W=${coeff_w}). Widths must be real and positive; raise W or U.`,
    )
  }
  return Math.sqrt(radicand)
}

// Broaden discrete peaks with Caglioti angle-dependent widths
export const compute_broadened_pattern = (
  pattern: XrdPattern,
  params: BroadeningParams,
  range: Vec2, // [min, max] in degrees
  step_size = 0.02, // degrees
): XrdPattern =>
  broaden_peaks(
    pattern,
    (peak_center) => caglioti_fwhm(peak_center, params.U, params.V, params.W),
    params.shape_factor,
    range,
    step_size,
  )

// Thin a long scan to at most `max_points`: uniform samples plus the strongest local maxima
// above 5% of the max (up to 30% of slots), so peaks between samples survive
export function decimate_pattern(pattern: XrdPattern, max_points: number): XrdPattern {
  const { x: x_vals, y: y_vals } = pattern
  const num_points = x_vals.length
  if (num_points <= max_points) return pattern
  const threshold = 0.05 * array_max(y_vals)
  const peaks: number[] = []
  for (let idx = 1; idx < num_points - 1; idx++) {
    const val = y_vals[idx]
    if (!(val > y_vals[idx - 1])) continue
    // a flat top of equal (integer) counts is one peak, kept at its first sample
    let end = idx
    while (end + 1 < num_points && y_vals[end + 1] === val) end++
    if (end + 1 < num_points && val > y_vals[end + 1] && val > threshold) peaks.push(idx)
    idx = end
  }
  const peak_slots = Math.min(peaks.length, Math.floor(max_points * 0.3))
  const uniform_slots = max_points - peak_slots
  const top_peaks = peaks
    .toSorted((idx_a, idx_b) => y_vals[idx_b] - y_vals[idx_a])
    .slice(0, peak_slots)
  const step = (num_points - 1) / Math.max(1, uniform_slots - 1)
  const uniform = Array.from({ length: uniform_slots }, (_, idx) => Math.round(idx * step))
  const selected = [...new Set([...uniform, ...top_peaks])].toSorted(
    (idx_a, idx_b) => idx_a - idx_b,
  )
  const pick = <Item>(values: Item[]): Item[] => selected.map((idx) => values[idx])
  const { hkls, d_hkls, peak_lines } = pattern
  return {
    ...pattern,
    x: pick(x_vals),
    y: pick(y_vals),
    ...(hkls && { hkls: pick(hkls) }),
    ...(d_hkls && { d_hkls: pick(d_hkls) }),
    ...(peak_lines && { peak_lines: pick(peak_lines) }),
  }
}
