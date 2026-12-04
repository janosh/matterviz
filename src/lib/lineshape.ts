// Sample peak profiles for diffraction and spectroscopy in the units of the input axis.
import type { Vec2 } from '#lib/math.ts'

// Gaussian sigma per unit FWHM: fwhm = 2 sqrt(2 ln 2) sigma
const SIGMA_PER_FWHM = 1 / (2 * Math.sqrt(2 * Math.log(2)))

// About 4.5 FWHM from the center. This selects where to try the exact tail check below.
const TAIL_EXPONENT = -56
const TAIL_WEIGHT = Math.exp(TAIL_EXPONENT)

// Parallel x/y arrays: discrete peaks on the way in, a sampled curve on the way out.
type PeakCurve = { x: number[]; y: number[] }

// Grid ceiling: 1e7 points is ~80 MB of f64 per array and past anything plottable
export const MAX_BROADENING_GRID_POINTS = 1e7
// Fill ceiling, which the grid cap does not bound: each peak walks an unbounded
// 20*fwhm_fn(x0) window, so a few thousand of them reach ~5e10 uninterruptible iterations
export const MAX_BROADENING_FILL_STEPS = 1e8

// A pseudo-Voigt profile mixes area-normalized Gaussian and Lorentzian peaks.
export function broaden_peaks(
  peaks: PeakCurve, // Discrete peak positions and intensities
  fwhm_fn: (peak_center: number) => number, // FWHM model evaluated at each peak center
  shape_factor: number, // Pseudo-Voigt mixing parameter (0 = Gaussian, 1 = Lorentzian)
  range: Vec2, // [min, max] in the peaks' x units
  step_size: number, // Grid step in the peaks' x units
): PeakCurve {
  if (!Number.isFinite(step_size) || step_size <= 0) {
    throw new Error(`step_size must be > 0 and finite, got ${step_size}`)
  }
  if (!(shape_factor >= 0 && shape_factor <= 1)) {
    throw new Error(`shape_factor must be in [0, 1], got ${shape_factor}`)
  }

  const [min_x, max_x] = range
  if (!Number.isFinite(min_x) || !Number.isFinite(max_x) || max_x <= min_x) {
    throw new Error(`range must be finite and max > min`)
  }
  if (peaks.x.length !== peaks.y.length) {
    throw new Error(`peaks have ${peaks.x.length} positions but ${peaks.y.length} intensities`)
  }

  const span = max_x - min_x
  const span_steps = span / step_size
  const whole_steps = Math.round(span_steps)
  // Compare in both coordinate systems: 10.1 + 0.1 hits 10.2 exactly, while 3 * 0.1
  // misses 0.3 by one ulp of the span. An ulp of a large origin can be an entire grid step.
  const rounded_span = whole_steps * step_size
  const spans_to_max =
    whole_steps > 0 &&
    (min_x + rounded_span === max_x ||
      Math.abs(rounded_span - span) <= 2 * Number.EPSILON * span)
  const n_steps = (spans_to_max ? whole_steps : Math.floor(span_steps)) + 1
  if (n_steps > MAX_BROADENING_GRID_POINTS) {
    throw new Error(
      `broaden_peaks: [${min_x}, ${max_x}] at step ${step_size} needs ${n_steps} grid ` +
        `points, past the ${MAX_BROADENING_GRID_POINTS} cap. Narrow the range or widen step_size.`,
    )
  }
  const x_values = Array<number>(n_steps)
  const y_values = Array<number>(n_steps).fill(0)
  for (let idx = 0; idx < n_steps; idx++) x_values[idx] = min_x + idx * step_size
  // min_x + n*step accumulates its own error, so pin the endpoint exactly when it is included
  if (spans_to_max) x_values[n_steps - 1] = max_x

  const { x: peak_pos, y: peak_int } = peaks

  // The relative floor is independent of the displayed range.
  let tallest = 0
  for (let idx = 0; idx < peak_int.length; idx++) {
    const coord_x_0 = peak_pos[idx]
    const intensity = peak_int[idx]
    if (!Number.isFinite(coord_x_0)) {
      throw new TypeError(`peak positions must be finite, got ${coord_x_0} at index ${idx}`)
    }
    if (!Number.isFinite(intensity)) {
      throw new TypeError(`peak intensities must be finite, got ${intensity}`)
    }
    if (intensity > tallest) tallest = intensity
  }
  const intensity_floor = 1e-5 * tallest

  let fill_steps = 0
  for (let peak_idx = 0; peak_idx < peak_pos.length; peak_idx++) {
    const coord_x_0 = peak_pos[peak_idx]
    const intensity = peak_int[peak_idx]

    if (intensity <= intensity_floor) continue

    const fwhm = fwhm_fn(coord_x_0)
    if (!Number.isFinite(fwhm) || fwhm <= 0) {
      throw new Error(`fwhm_fn must return > 0 and finite, got ${fwhm} at peak ${coord_x_0}`)
    }
    // The Gaussian underflows beyond 17 FWHM. Retain the full 20 FWHM Lorentzian window.
    const window = (shape_factor === 0 ? 17 : 20) * fwhm
    if (coord_x_0 + window < min_x || coord_x_0 - window > max_x) continue
    const start_idx = Math.max(0, Math.floor((coord_x_0 - window - min_x) / step_size))
    const end_idx = Math.min(n_steps - 1, Math.ceil((coord_x_0 + window - min_x) / step_size))
    // Counted while filling: a measuring pre-pass would itself be unbounded work
    fill_steps += end_idx - start_idx + 1
    if (fill_steps > MAX_BROADENING_FILL_STEPS) {
      throw new Error(
        `broaden_peaks: ${peak_pos.length} peaks over a ${n_steps}-point grid pass the ` +
          `${MAX_BROADENING_FILL_STEPS} accumulation steps cap. Narrow the range, widen ` +
          `step_size, or return smaller widths from fwhm_fn.`,
      )
    }

    // Area-normalized pseudo-Voigt: shape_factor mixes Lorentzian (1) into Gaussian (0).
    // Per-peak constants hoisted out of the grid loop.
    const gamma = fwhm / 2
    const lorentz_prefactor = shape_factor / (Math.PI * gamma)
    const inv_gamma_sq = 1 / (gamma * gamma)
    if (shape_factor === 1) {
      for (let idx = start_idx; idx <= end_idx; idx++) {
        const offset_sq = (x_values[idx] - coord_x_0) ** 2
        y_values[idx] += intensity * (lorentz_prefactor / (1 + offset_sq * inv_gamma_sq))
      }
      continue
    }
    const sigma = fwhm * SIGMA_PER_FWHM
    const gauss_prefactor = (1 - shape_factor) / (sigma * Math.sqrt(2 * Math.PI))
    const gauss_exponent = -1 / (2 * sigma * sigma)
    if (shape_factor === 0) {
      for (let idx = start_idx; idx <= end_idx; idx++) {
        const offset_sq = (x_values[idx] - coord_x_0) ** 2
        y_values[idx] += intensity * (gauss_prefactor * Math.exp(gauss_exponent * offset_sq))
      }
      continue
    }
    // A separate loop function lets JavaScriptCore specialize the mixed profile.
    function fill_mixed() {
      const max_tail = gauss_prefactor * TAIL_WEIGHT
      for (let idx = start_idx; idx <= end_idx; idx++) {
        const offset_sq = (x_values[idx] - coord_x_0) ** 2
        const lorentz = lorentz_prefactor / (1 + offset_sq * inv_gamma_sq)
        const exponent = gauss_exponent * offset_sq
        // Skip exp only if even the Gaussian's upper bound cannot change the sum.
        const profile =
          exponent < TAIL_EXPONENT && lorentz + max_tail === lorentz
            ? lorentz
            : gauss_prefactor * Math.exp(exponent) + lorentz
        y_values[idx] += intensity * profile
      }
    }
    fill_mixed()
  }
  return { x: x_values, y: y_values }
}
