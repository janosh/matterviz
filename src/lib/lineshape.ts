// Peak-shape convolution: turning a stick spectrum into a sampled continuum. Domain-neutral
// on purpose — XRD drives it with Caglioti Bragg-angle widths in degrees 2θ (see
// #lib/xrd/broadening) and IR/Raman with constant or frequency-dependent widths in cm^-1
// (see #lib/spectral/ir-raman), so nothing here may assume either scale.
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

// Accumulates pseudo-Voigt peaks onto a uniform grid, with the FWHM model supplied by the
// caller. Unit-agnostic: the faint-peak cut is a fraction of the tallest peak and the reach
// test uses each peak's own width, so callers need not adapt either to their x or intensity
// scale. Line shapes are area-normalized, so each peak's integrated intensity survives (bar
// the +/-20 FWHM truncation and grid discretisation).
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
  // Out-of-range eta is a caller bug, not something to clamp: a NaN would silently turn the
  // whole curve NaN and an eta of 1.2 would dip the Gaussian share negative
  if (!(shape_factor >= 0 && shape_factor <= 1)) {
    throw new Error(`shape_factor must be in [0, 1], got ${shape_factor}`)
  }

  const [min_x, max_x] = range
  if (!Number.isFinite(min_x) || !Number.isFinite(max_x) || max_x <= min_x) {
    throw new Error(`range must be finite and max > min`)
  }
  // Ragged input is silent otherwise: a short y makes every grid point NaN, and a long one
  // lets the intensity floor be set by a peak that has no position and so never renders,
  // erasing the real ones
  if (peaks.x.length !== peaks.y.length) {
    throw new Error(`peaks have ${peaks.x.length} positions but ${peaks.y.length} intensities`)
  }

  // +1 samples max_x itself; ceil() stopped a full step short on evenly dividing spans. The
  // quotient is integral only to float error ((0.3 - 0) / 0.1 is 2.9999999999999996, which
  // floors to 2 and drops the endpoint), so round it inside a scaled tolerance.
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
  // Neither span nor step is bounded on its own: [0, 1e9] at 0.02 is 5e10 points (399 GB,
  // an uncatchable SIGKILL)
  if (n_steps > MAX_BROADENING_GRID_POINTS) {
    throw new Error(
      `broaden_peaks: [${min_x}, ${max_x}] at step ${step_size} needs ${n_steps} grid ` +
        `points, past the ${MAX_BROADENING_GRID_POINTS} cap. Narrow the range or widen step_size.`,
    )
  }
  // f64, not f32: at cm^-1 values in the thousands f32 resolves to ~2.4e-4, which shows up
  // as grid-dependent noise whenever the same peaks are broadened over two different spans
  const x_values = Array<number>(n_steps)
  const y_values = Array<number>(n_steps).fill(0)
  for (let idx = 0; idx < n_steps; idx++) x_values[idx] = min_x + idx * step_size
  // min_x + n*step accumulates its own error, so pin the endpoint exactly when it is included
  if (spans_to_max) x_values[n_steps - 1] = max_x

  const { x: peak_pos, y: peak_int } = peaks

  // Relative to the tallest peak, not absolute: e^2/amu IR intensities can sit entirely
  // below any fixed cut. Taken over the whole input rather than the part inside `range`, so
  // the cut does not shift when the caller narrows the window. Looped, not spread: a
  // supercell pattern carries thousands of reflections.
  let tallest = 0
  for (let idx = 0; idx < peak_int.length; idx++) {
    const coord_x_0 = peak_pos[idx]
    const intensity = peak_int[idx]
    // All three are silent otherwise: a NaN intensity makes every grid point NaN, an Infinite
    // one puts the floor at Infinity and drops every real peak, and a non-finite position
    // fails both reach tests below, dropping that peak alone.
    if (!Number.isFinite(coord_x_0)) {
      throw new TypeError(`peak positions must be finite, got ${coord_x_0} at index ${idx}`)
    }
    if (!Number.isFinite(intensity)) {
      throw new TypeError(`peak intensities must be finite, got ${intensity}`)
    }
    if (intensity > tallest) tallest = intensity
  }
  const intensity_floor = 1e-5 * tallest

  function fill_mixed(
    start_idx: number,
    end_idx: number,
    coord_x_0: number,
    intensity: number,
    fwhm: number,
  ): void {
    const gamma = fwhm / 2
    const lorentz_prefactor = shape_factor / (Math.PI * gamma)
    const inv_gamma_sq = 1 / (gamma * gamma)
    const sigma = fwhm * SIGMA_PER_FWHM
    const gauss_prefactor = (1 - shape_factor) / (sigma * Math.sqrt(2 * Math.PI))
    const gauss_exponent = -1 / (2 * sigma * sigma)
    const max_gaussian_tail = gauss_prefactor * TAIL_WEIGHT
    for (let idx = start_idx; idx <= end_idx; idx++) {
      const offset_sq = (x_values[idx] - coord_x_0) ** 2
      const exponent = gauss_exponent * offset_sq
      const lorentz = lorentz_prefactor / (1 + offset_sq * inv_gamma_sq)
      // The Gaussian lies below max_gaussian_tail here. Skip exp only if adding even
      // that upper bound leaves the Lorentzian unchanged in f64.
      const profile =
        exponent < TAIL_EXPONENT && lorentz + max_gaussian_tail === lorentz
          ? lorentz
          : gauss_prefactor * Math.exp(exponent) + lorentz
      y_values[idx] += intensity * profile
    }
  }
  let fill_steps = 0
  for (let peak_idx = 0; peak_idx < peak_pos.length; peak_idx++) {
    const coord_x_0 = peak_pos[peak_idx]
    const intensity = peak_int[peak_idx]

    // <=, not <: an all-zero pattern puts the floor at 0, and a strict < would then walk
    // every peak's full window accumulating zeros (measured 597ms for 5000 peaks on a
    // 5000-point grid, against 0.3ms). Dropping a peak sitting exactly on the floor is
    // immaterial — it is 1e-5 of the tallest.
    if (intensity <= intensity_floor) continue

    const fwhm = fwhm_fn(coord_x_0)
    // The width gates the skip test below, not just the profile, so an unusable one would
    // silently drop the peak (negative) or contribute nothing (0, NaN, Infinity) instead of
    // failing. step_size and range are validated the same way above.
    if (!Number.isFinite(fwhm) || fwhm <= 0) {
      throw new Error(`fwhm_fn must return > 0 and finite, got ${fwhm} at peak ${coord_x_0}`)
    }
    // Lorentzian tails are long, so a narrow window truncates them visibly; 20 * FWHM is
    // wide enough that the residual is below plotting resolution. Deliberately NOT bounded
    // by the grid span: start_idx/end_idx below are already clamped, so even a diverging
    // fwhm_fn costs only one pass, while a span-derived window makes the same peaks broaden
    // to different values depending on how much of them the caller asked to plot.
    // At 17 FWHM the Gaussian factor is exp(−4 ln(2) · 17²), exactly zero in f64.
    const window = (shape_factor === 0 ? 17 : 20) * fwhm
    // Skip peaks whose tails cannot reach the grid. The margin is the peak's own window, not
    // a fixed number of x-units: cm^-1 spectra run FWHM of tens, where an off-grid peak
    // still contributes visibly.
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
    if (shape_factor === 1) {
      const gamma = fwhm / 2
      const lorentz_prefactor = 1 / (Math.PI * gamma)
      const inv_gamma_sq = 1 / (gamma * gamma)
      for (let idx = start_idx; idx <= end_idx; idx++) {
        const offset_sq = (x_values[idx] - coord_x_0) ** 2
        y_values[idx] += intensity * (lorentz_prefactor / (1 + offset_sq * inv_gamma_sq))
      }
      continue
    }
    if (shape_factor === 0) {
      const sigma = fwhm * SIGMA_PER_FWHM
      const gauss_prefactor = 1 / (sigma * Math.sqrt(2 * Math.PI))
      const gauss_exponent = -1 / (2 * sigma * sigma)
      for (let idx = start_idx; idx <= end_idx; idx++) {
        const offset_sq = (x_values[idx] - coord_x_0) ** 2
        const exponent = gauss_exponent * offset_sq
        y_values[idx] += intensity * (gauss_prefactor * Math.exp(exponent))
      }
      continue
    }
    fill_mixed(start_idx, end_idx, coord_x_0, intensity, fwhm)
  }

  // Only x/y come back: a continuous profile has no single reflection (or mode) per grid
  // point, so any per-peak labelling the caller attached does not survive
  return { x: x_values, y: y_values }
}
