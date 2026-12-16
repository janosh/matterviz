// Velocity autocorrelation function (VACF) and the vibrational density of states (VDOS)
// derived from it.
//
// VACF(dt) = <v(t0 + dt) . v(t0)> averaged over every atom AND every time origin t0,
// reported both raw and normalized by VACF(0). VDOS(f) is the cosine transform of the
// windowed normalized VACF: the power spectrum of the atomic motion, peaking wherever the
// system vibrates. Longer lags have fewer origins, so `n_origins` comes back per lag and
// callers are expected to show that the tail is statistically weak.
//
// The origin average uses the Wiener–Khinchin theorem instead of a lags x origins x atoms
// loop: the sum over origins of v(t) . v(t + lag) is each velocity component's
// autocorrelation, the inverse transform of its power spectrum. Zero-padding to
// >= n_frames + max_lag makes the circular correlation linear at every reported lag, so the
// result is the exact origin sum up to round-off (a few tens of f64 eps against the direct
// loop) at n log n instead of n^2 cost in the frame count.
import { correlation_window, cosine_spectrum_length, even_cosine_spectrum } from '#lib/fft.ts'
import {
  frequency_unit_label,
  md_frequency_factor,
  MD_FREQUENCY_UNITS,
  thz_per_inverse_time,
  TIME_UNIT_TO_THZ,
} from '#lib/spectral/frequency-units.ts'
import {
  analysis_fail,
  autocorrelation_sums,
  curve_slots,
  group_atoms_by_element,
  lag_axis_label,
  lag_range,
  resolve_lag_time_unit,
  unwrapped_positions_of,
  validate_position_stream_layout,
} from '#lib/trajectory/positions.ts'
import type {
  VacfCurve,
  VacfFrequencyUnit,
  VacfInput,
  VacfOptions,
  VacfResult,
  VelocitySource,
} from './index.ts'

// Frequency axes the VDOS can be reported on; see `VacfFrequencyUnit` for what `1/frame` means
export const VACF_FREQUENCY_UNITS = [...MD_FREQUENCY_UNITS, `1/frame`] as const

// Zero-pad the mirrored VACF to 4 x 2 x n_lags (rounded up to a power of two) before
// transforming. Padding only interpolates the spectrum — it buys a finer frequency grid,
// not resolution — and 4x keeps peak positions within a quarter bin of the continuum value.
const VDOS_ZERO_PAD_FACTOR = 4

const fail = analysis_fail(`compute_vacf`)

// Central differences of a flat frame-major position buffer: v(t) = (r(t+1) - r(t-1)) / 2dt.
// The endpoints have no central difference, so the velocity series is 2 frames shorter and
// velocity frame `k` corresponds to position frame `k + 1`. One-sided differences at the
// ends would be first-order accurate against second-order everywhere else, which shows up
// in the VACF as a spurious high-frequency shoulder rather than as a slightly worse endpoint.
export function central_difference_velocities(
  positions: Float64Array,
  n_frames: number,
  n_atoms: number,
  delta_time: number,
): Float64Array {
  if (n_frames < 3) {
    fail(
      `central differences need at least 3 frames (the first and last have no two-sided ` +
        `neighbours), got ${n_frames}`,
    )
  }
  if (!(delta_time > 0)) fail(`dt must be positive for central differences, got ${delta_time}`)
  const frame_size = n_atoms * 3
  const velocities = new Float64Array((n_frames - 2) * frame_size)
  const inverse_two_dt = 1 / (2 * delta_time)
  for (let frame_idx = 1; frame_idx < n_frames - 1; frame_idx++) {
    const prev_base = (frame_idx - 1) * frame_size
    const next_base = (frame_idx + 1) * frame_size
    const out_base = (frame_idx - 1) * frame_size
    for (let component = 0; component < frame_size; component++) {
      velocities[out_base + component] =
        (positions[next_base + component] - positions[prev_base + component]) * inverse_two_dt
    }
  }
  return velocities
}

// Central differences scale a mode's amplitude by sin(x) / x, x = 2π · cycles per frame, so fast
// modes lose power. This factor gives it back. It diverges at Nyquist (0.5 cycles), where it
// would only amplify noise, so it stays at its value of 27 past 5/12 cycles.
export const central_difference_gain = (cycles: number): number => {
  const phase = 2 * Math.PI * Math.min(cycles, 5 / 12)
  return phase === 0 ? 1 : (phase / Math.sin(phase)) ** 2
}

// A VacfResult before revise_vacf applies dt, time_unit and the VDOS settings (a finished
// VacfResult qualifies too, which is how a dt edit revises it)
type FrameVacf = Omit<
  VacfResult,
  | 'times'
  | 'time_unit'
  | 'x_label'
  | 'frequencies'
  | 'frequency_unit'
  | 'frequency_label'
  | 'window'
  | 'n_fft'
  | 'curves'
> & { curves: Omit<VacfCurve, 'vdos' | 'peak_frequency'>[] }

export function compute_vacf(input: VacfInput, options: VacfOptions = {}): VacfResult {
  const {
    positions,
    velocities: stored_velocities,
    n_frames: n_position_frames,
    n_atoms,
    elements,
  } = input
  const {
    max_lag_fraction = 0.5,
    max_lags = 4096,
    velocity_source: requested_source = `auto`,
  } = options

  validate_position_stream_layout(input, `compute_vacf`, 1)
  // Up front so a bad dt/time_unit fails before the correlation; revise_vacf applies them
  resolve_lag_time_unit(`compute_vacf`, options.dt, options.time_unit, `fs`)
  if (!Number.isInteger(max_lags) || max_lags < 2) {
    fail(`max_lags must be an integer >= 2, got ${max_lags}`)
  }

  // === velocities ===
  // Presence, not length: an empty buffer is a bug in whatever produced it, and quietly
  // switching to central differences would hide that. The length check below catches it.
  const has_stored = stored_velocities != null
  if (requested_source === `stored` && !has_stored) {
    fail(
      `velocity_source 'stored' was requested but the input carries no velocities. Either ` +
        `re-load a file that stores them (extXYZ vx/vy/vz, LAMMPS dump vx vy vz) or use ` +
        `velocity_source 'central_difference'.`,
    )
  }
  const velocity_source: VelocitySource =
    requested_source === `central_difference` || !has_stored ? `central_difference` : `stored`

  let velocities: Float64Array
  let n_frames: number
  let unwrapped = false
  if (velocity_source === `stored` && stored_velocities) {
    if (stored_velocities.length !== positions.length) {
      fail(
        `velocities has ${stored_velocities.length} entries but ${n_position_frames} frames ` +
          `x ${n_atoms} atoms x 3 requires ${positions.length}; the velocity buffer must ` +
          `share the positions' frame-major layout`,
      )
    }
    velocities = stored_velocities
    n_frames = n_position_frames
  } else {
    // Differentiating wrapped coordinates turns every periodic-image jump into a velocity
    // spike of half a box per frame, which swamps the whole spectrum. Honour the parser's
    // already-unwrapped flag though: re-folding LAMMPS xu/yu/zu truncates real motion.
    const coords = unwrapped_positions_of(input)
    unwrapped = coords.unwrapped
    // Per frame: revise_vacf applies the timestep afterwards, so a dt edit skips all of this
    velocities = central_difference_velocities(coords.coords, n_position_frames, n_atoms, 1)
    n_frames = n_position_frames - 2
  }
  if (n_frames < 2) fail(`need at least 2 velocity frames to form a lag, got ${n_frames}`)

  // === lag grid ===
  // Lag 0 is included: it is the mean squared speed the whole curve normalizes by, and the
  // cosine transform needs the series to start there.
  const max_lag = Math.min(lag_range(`compute_vacf`, n_frames, max_lag_fraction), max_lags - 1)
  const lags = Array.from({ length: max_lag + 1 }, (_unused, lag) => lag)
  const n_origins = lags.map((lag) => n_frames - lag)

  // === accumulate, grouped by element ===
  const { labels, group_sizes, atom_group } = group_atoms_by_element(elements)
  const curve_sizes = [...group_sizes, n_atoms]
  const sums = autocorrelation_sums(
    velocities,
    n_frames,
    n_atoms,
    atom_group,
    labels.length,
    max_lag,
  )

  // In frames: dt, time_unit and the VDOS settings are applied by revise_vacf
  const frame_result: FrameVacf = {
    lags,
    curves: curve_slots(labels).map(({ label, slot }) => {
      const size = curve_sizes[slot]
      const vacf = Array.from(sums[slot], (sum, lag) => sum / (n_origins[lag] * size))
      // A group whose atoms are all exactly at rest has VACF(0) = 0 and no direction to
      // normalize along. Zeros are the truthful answer; dividing would give NaN.
      const zero_lag = vacf[0]
      return {
        label,
        n_atoms: size,
        vacf,
        vacf_normalized:
          zero_lag === 0 ? vacf.map(() => 0) : vacf.map((value) => value / zero_lag),
        // A fresh array per curve: callers mutating one must not corrupt the others
        n_origins: [...n_origins],
      }
    }),
    dt: 1,
    velocity_source,
    // Stored velocities carry whatever the file used, so without an explicit label the honest
    // answer is that the unit is unknown rather than a guessed Å/ps. revise_vacf relabels the
    // differentiated case.
    velocity_unit: input.velocity_unit
      ? `(${input.velocity_unit})^2`
      : `(file velocity units)^2`,
    n_frames,
    n_atoms,
    unwrapped,
    frame_stride: input.frame_stride,
  }
  return revise_vacf(frame_result, options)
}

// What compute_vacf returns for new dt / time_unit / VDOS settings, derived from a finished result
// instead of re-running the correlation (seconds for a 10k-frame x 1k-atom run): the lag grid
// and origin sums do not depend on them. Only a differentiated VACF carries the timestep, as
// (Å/time)^2, so it is rescaled by (old dt / new dt)^2; stored velocities keep the file's units.
export function revise_vacf(
  result: FrameVacf,
  options: Pick<VacfOptions, 'dt' | 'time_unit' | 'vdos'>,
): VacfResult {
  const { dt: delta_time = 1, vdos: vdos_options = {} } = options
  const time_unit = resolve_lag_time_unit(`compute_vacf`, options.dt, options.time_unit, `fs`)
  const { lags, velocity_source } = result
  const differentiated = velocity_source === `central_difference`
  const scale = differentiated ? (result.dt / delta_time) ** 2 : 1
  // Differentiated velocities are Å per lag-axis time unit by construction
  const velocity_unit = differentiated ? `(Å/${time_unit})^2` : result.velocity_unit

  const { window = `hann` } = vdos_options
  const frequency_unit: VacfFrequencyUnit =
    vdos_options.frequency_unit ??
    (thz_per_inverse_time(time_unit) === undefined ? `1/frame` : `THz`)
  if (!VACF_FREQUENCY_UNITS.includes(frequency_unit)) {
    fail(`unknown frequency_unit '${frequency_unit}'`)
  }
  const weights = correlation_window(lags.length, window)
  // even_cosine_spectrum mirrors the lags and rounds up, so the grid is known before any
  // transform runs: f_bin = bin / (n_fft * dt), converted into the unit asked for. Inverse
  // frames means cycles per collected frame whatever dt is, so there the spacing is 1 / n_fft.
  // Throws rather than inventing a scale for unconvertible physical units.
  const n_fft = cosine_spectrum_length(lags.length, VDOS_ZERO_PAD_FACTOR)
  const bin_spacing = (): number => {
    if (frequency_unit === `1/frame`) return 1 / n_fft
    const factor = md_frequency_factor(time_unit, frequency_unit)
    if (factor !== null) return factor / (n_fft * delta_time)
    const convertible = Object.keys(TIME_UNIT_TO_THZ).join(`, `)
    const reason =
      time_unit === `frame`
        ? `no timestep was supplied, so the only honest axis is '1/frame'. Pass dt and ` +
          `time_unit (one of ${convertible}) to get real frequencies.`
        : `time_unit '${time_unit}' with frequency_unit '${frequency_unit}' is not convertible; ` +
          `use frequency_unit '1/frame', or a time_unit of ${convertible}`
    return fail(
      `cannot report a ${frequency_unit} frequency axis for a lag axis in ` +
        `'${time_unit}': ${reason}`,
    )
  }
  const spacing = bin_spacing()
  const frequencies = Array.from({ length: n_fft / 2 + 1 }, (_unused, bin) => bin * spacing)

  const revise_curve = (curve: FrameVacf[`curves`][number]): VacfCurve => {
    const windowed = curve.vacf_normalized.map((value, lag_idx) => value * weights[lag_idx])
    const { spectrum } = even_cosine_spectrum(windowed, VDOS_ZERO_PAD_FACTOR)
    // The cosine transform of a real even signal is real, but a VACF that has not decayed
    // inside the window can push a bin slightly negative; that is truncation, not a
    // physical negative DOS, so it is reported as-is rather than clamped.
    const vdos = Array.from(spectrum, (value, bin) =>
      differentiated ? value * central_difference_gain(bin / n_fft) : value,
    )
    let peak_bin = 0
    for (let bin = 1; bin < vdos.length; bin++) {
      if (vdos[bin] > vdos[peak_bin]) peak_bin = bin
    }
    return {
      ...curve,
      vacf: scale === 1 ? curve.vacf : curve.vacf.map((value) => value * scale),
      vdos,
      peak_frequency: frequencies[peak_bin],
    }
  }

  return {
    ...result,
    times: lags.map((lag) => lag * delta_time),
    curves: result.curves.map(revise_curve),
    dt: delta_time,
    time_unit,
    x_label: lag_axis_label(time_unit),
    frequencies,
    frequency_unit,
    frequency_label: `Frequency (${frequency_unit_label(frequency_unit)})`,
    window,
    n_fft,
    velocity_unit,
  }
}
