// IR intensities of phonon modes at a q-point, from Born effective charges and eigenvectors.
// Raman activities need polarizability derivatives (d alpha / d Q), which phonopy does not
// produce: callers supply per-mode Raman tensors (LEPSILON finite differences, vasp_raman.py,
// phonopy-spectroscopy, ...) or precomputed activities; none are invented from eigenvectors.

import { display_idx } from '#lib/labels.ts'
import { array_extent, det_3x3, type Matrix3x3, type Vec2, type Vec3 } from '#lib/math.ts'
import { broaden_peaks, MAX_BROADENING_GRID_POINTS } from '#lib/lineshape.ts'
import { has_vacuum_gap } from '#lib/structure/density.ts'
import { convert_frequencies } from './frequency-units.ts'
import {
  ACOUSTIC_FREQ_THRESHOLD,
  acoustic_indices,
  is_gamma_only,
  is_gamma_point,
} from './helpers.ts'
import type {
  BornChargeData,
  Complex,
  FrequencyUnit,
  PhononMode,
  PhononModeData,
  PhononQPointModes,
  SpectrumKind,
  VibrationalMode,
  VibrationalSpectrum,
} from './types.ts'

export type SpectrumCurve = { x: number[]; y: number[] }

const COULOMB_EV_ANGSTROM = 14.399645 // e^2 / (4 pi eps0)
const THZ_PER_SQRT_EV_A2_AMU = 15.633302 // nu [THz] for omega^2 = 1 eV/A^2/amu

// Whether a spectrum supports the dielectric kind: a Gamma-point spectrum with its cell volume.
// The static response needs the analytic (TO) Gamma frequencies: a Gamma point that phonopy
// evaluated with non-analytic correction along a q-direction carries an LO mode instead.
export const has_dielectric = ({ volume, q_position }: VibrationalSpectrum): boolean =>
  Boolean(volume && volume > 0) && is_gamma_point(q_position)

// Cell volume of Gamma-only mode data of a periodic solid, else undefined, so no dielectric
// kind: on band paths phonopy evaluates Gamma along a q-direction, whose LO mode would
// understate eps_ion, and a molecule or slab in a vacuum box has an eps_ion set by the box size
// (plus near-zero rotations amplified by 1/omega^2).
export const gamma_cell_volume = ({ lattice, atoms, ...data }: PhononModeData) =>
  lattice &&
  is_gamma_only(data) &&
  !has_vacuum_gap(
    lattice,
    atoms.map(({ coordinates }) => coordinates),
  )
    ? Math.abs(det_3x3(lattice))
    : undefined

// Spectrum kinds a spectrum has the data for: IR always, Raman with polarizability data,
// dielectric with a Gamma cell volume
export const available_spectrum_kinds = (spectrum: VibrationalSpectrum): SpectrumKind[] => [
  `ir`,
  ...(spectrum.has_raman ? [`raman` as const] : []),
  ...(has_dielectric(spectrum) ? [`dielectric` as const] : []),
]

// One mode's share of the static ionic dielectric constant, isotropically averaged (trace/3):
// 4 pi k_e |p_m|^2 / (3 V omega_m^2), with |p_m|^2 the mode's IR intensity in e^2/amu and V
// the cell volume in A^3. Summed over the stable optical modes it gives eps_ion.
export function dielectric_contribution(mode: VibrationalMode, volume: number): number {
  if (!(volume > 0))
    throw new Error(`dielectric_contribution: volume must be positive, got ${volume}`)
  if (!(mode.frequency > 0))
    throw new Error(
      `dielectric_contribution: mode ${display_idx(mode.mode_idx)} has non-positive frequency ` +
        `${mode.frequency} THz, so no static response`,
    )
  const omega_sq = (mode.frequency / THZ_PER_SQRT_EV_A2_AMU) ** 2
  return (4 * Math.PI * COULOMB_EV_ANGSTROM * mode.ir_intensity) / (3 * volume * omega_sq)
}

// IR intensity of one mode: sum over cartesian alpha of |dipole derivative|^2, in e^2/amu.
// The mode-effective dipole derivative is the sum over atoms kappa and directions beta of
// Z*_{kappa,alpha beta} e_{kappa beta} / sqrt(M_kappa), one complex value per alpha.
// Dividing by sqrt(mass) converts phonopy's mass-weighted eigenvector into a displacement
// pattern; see the convention note in parse-phonon-modes.ts.
export function ir_intensity(
  eigenvector: Complex[][],
  masses: number[],
  born_charges: Matrix3x3[],
): number {
  const n_atoms = masses.length
  if (eigenvector.length !== n_atoms || born_charges.length !== n_atoms)
    throw new Error(
      `ir_intensity: length mismatch — ${eigenvector.length} eigenvector blocks, ` +
        `${masses.length} masses, ${born_charges.length} Born charge tensors`,
    )

  const dipole: Complex[] = [0, 1, 2].map((): Complex => [0, 0])
  for (let atom_idx = 0; atom_idx < n_atoms; atom_idx++) {
    const mass = masses[atom_idx]
    if (!Number.isFinite(mass) || mass <= 0)
      throw new Error(`ir_intensity: atom ${display_idx(atom_idx)} has invalid mass ${mass}`)
    const inv_sqrt_mass = 1 / Math.sqrt(mass)
    const charge = born_charges[atom_idx]
    const displacement = eigenvector[atom_idx]
    for (let alpha = 0; alpha < 3; alpha++) {
      for (let beta = 0; beta < 3; beta++) {
        const weight = charge[alpha][beta] * inv_sqrt_mass
        dipole[alpha][0] += weight * displacement[beta][0]
        dipole[alpha][1] += weight * displacement[beta][1]
      }
    }
  }
  return dipole.reduce((acc, [re_part, im_part]) => acc + re_part ** 2 + im_part ** 2, 0)
}

// Rotational invariants of a Raman (polarizability derivative) tensor for a randomly
// oriented sample. The tensor is symmetrised first: only the symmetric part contributes to
// non-resonant Raman scattering.
export function raman_invariants(tensor: Matrix3x3) {
  const sym = (row: number, col: number) => (tensor[row][col] + tensor[col][row]) / 2
  const [tensor_xx, tensor_yy, tensor_zz] = [tensor[0][0], tensor[1][1], tensor[2][2]]
  const [tensor_xy, tensor_yz, tensor_zx] = [sym(0, 1), sym(1, 2), sym(2, 0)]

  const isotropic = (tensor_xx + tensor_yy + tensor_zz) / 3 // a = trace/3
  // gamma^2
  const anisotropy_sq =
    ((tensor_xx - tensor_yy) ** 2 +
      (tensor_yy - tensor_zz) ** 2 +
      (tensor_zz - tensor_xx) ** 2) /
      2 +
    3 * (tensor_xy ** 2 + tensor_yz ** 2 + tensor_zx ** 2)
  const denominator = 45 * isotropic ** 2 + 4 * anisotropy_sq
  return {
    isotropic,
    anisotropy_sq,
    activity: 45 * isotropic ** 2 + 7 * anisotropy_sq,
    // 3 gamma^2 / (45 a^2 + 4 gamma^2)
    depolarization_ratio: denominator === 0 ? 0 : (3 * anisotropy_sq) / denominator,
  }
}

export interface IrRamanOptions {
  // Per-mode polarizability derivative tensors (d alpha / d Q), one per mode. Must come
  // from a real derivative calculation; they cannot be derived from eigenvectors.
  raman_tensors?: Matrix3x3[] | null
  // Already-averaged Raman activities, one per mode. Takes precedence over raman_tensors.
  raman_activities?: number[] | null
  // |frequency| below which a Gamma-point mode may be classified acoustic (THz). Doubles
  // as the imaginary cutoff: a mode below -threshold is a genuine instability rather than
  // the near-zero numerical noise every finite-difference force constant matrix carries.
  acoustic_threshold?: number
}

// Classify which mode indices are acoustic. Only meaningful at Gamma, where the three
// lowest-|frequency| branches go to zero; away from Gamma this returns an empty set.
export const acoustic_mode_indices = (
  modes: PhononMode[],
  q_position: Vec3,
  threshold?: number,
): Set<number> =>
  new Set(
    is_gamma_point(q_position)
      ? acoustic_indices(
          modes.map(({ frequency }) => frequency),
          threshold,
        )
      : [],
  )

// Compute IR (and, when polarizability data is supplied, Raman) activities for the modes
// at one q-point.
export function compute_ir_raman_spectrum(
  qpoint: PhononQPointModes,
  masses: number[],
  born: BornChargeData,
  options: IrRamanOptions = {},
): VibrationalSpectrum {
  const {
    raman_tensors = null,
    raman_activities = null,
    acoustic_threshold = ACOUSTIC_FREQ_THRESHOLD,
  } = options
  const { modes, q_position } = qpoint
  const n_atoms = masses.length

  if (born.born_charges.length !== n_atoms)
    throw new Error(
      `compute_ir_raman_spectrum: ${born.born_charges.length} Born charge tensors for ` +
        `${n_atoms} atoms. phonopy's BORN lists only the symmetry-independent atoms, and ` +
        `expanding them needs the cell's symmetry, which is unsupported: give one per atom.`,
    )
  if (modes.length !== 3 * n_atoms)
    throw new Error(
      `compute_ir_raman_spectrum: ${modes.length} modes for ${n_atoms} atoms, expected ` +
        `3N = ${3 * n_atoms}`,
    )
  for (const [name, values] of [
    [`tensors`, raman_tensors],
    [`activities`, raman_activities],
  ] as const) {
    if (values && values.length !== modes.length)
      throw new Error(
        `compute_ir_raman_spectrum: ${values.length} Raman ${name} for ${modes.length} modes`,
      )
  }
  const acoustic = acoustic_mode_indices(modes, q_position, acoustic_threshold)
  const vibrational_modes = modes.map((mode, mode_idx): VibrationalMode => {
    const { eigenvector, frequency } = mode
    if (!eigenvector)
      throw new Error(
        `compute_ir_raman_spectrum: mode ${display_idx(mode_idx)} has no eigenvector; IR intensities ` +
          `cannot be computed from frequencies alone`,
      )
    const invariants = raman_tensors ? raman_invariants(raman_tensors[mode_idx]) : null
    return {
      mode_idx,
      frequency,
      ir_intensity: ir_intensity(eigenvector, masses, born.born_charges),
      raman_activity: raman_activities?.[mode_idx] ?? invariants?.activity ?? null,
      depolarization_ratio: invariants?.depolarization_ratio ?? null,
      is_acoustic: acoustic.has(mode_idx),
      // absolute per-mode cutoff: a fraction of the total weight would make the same
      // -1.5 THz mode imaginary in a 9-mode cell and real in a 48-mode one
      is_imaginary: frequency < -acoustic_threshold,
    }
  })

  return {
    modes: vibrational_modes,
    n_atoms,
    q_position,
    has_raman: Boolean(raman_tensors ?? raman_activities),
  }
}

// Convenience wrapper: take parsed phonopy mode data plus a BORN file and produce the
// spectrum at the requested q-point (default: the first Gamma point in the file).
export function spectrum_from_phonon_data(
  data: PhononModeData,
  born: BornChargeData,
  options: IrRamanOptions & { qpoint_index?: number } = {},
): VibrationalSpectrum {
  const { qpoint_index, ...spectrum_options } = options
  const resolved_index =
    qpoint_index ?? data.qpoints.findIndex((qpt) => is_gamma_point(qpt.q_position))
  // Only the Gamma search can legitimately come back empty; an explicit negative index is a
  // caller error and falls through to the out-of-range message below
  if (qpoint_index === undefined && resolved_index < 0) {
    const listed = data.qpoints.map((qpt) => qpt.q_position.join(`,`)).join(`; `)
    throw new Error(`spectrum_from_phonon_data: no Gamma point among q-points [${listed}]`)
  }
  const qpoint = data.qpoints[resolved_index]
  if (!qpoint)
    throw new Error(
      `spectrum_from_phonon_data: q-point index ${resolved_index} out of range ` +
        `(${data.qpoints.length} q-points)`,
    )
  const masses = data.atoms.map((atom) => atom.mass)
  const spectrum = compute_ir_raman_spectrum(qpoint, masses, born, spectrum_options)
  return { ...spectrum, volume: gamma_cell_volume(data) }
}

// Discrete stick spectrum: mode frequencies (converted to `unit`) against their activity.
// Acoustic and imaginary modes are dropped by default — acoustic modes carry no IR activity
// by the Born charge sum rule, and imaginary modes are not physical excitations.
export function spectrum_sticks(
  spectrum: VibrationalSpectrum,
  kind: SpectrumKind = `ir`,
  options: {
    unit?: FrequencyUnit
    include_acoustic?: boolean
    include_imaginary?: boolean
  } = {},
): SpectrumCurve & { modes: VibrationalMode[] } {
  const { unit = `cm^-1`, include_acoustic = false, include_imaginary = false } = options
  if (kind === `raman` && !spectrum.has_raman)
    throw new Error(
      `spectrum_sticks: Raman requested but this spectrum has no polarizability data. ` +
        `Supply raman_tensors or raman_activities when computing it.`,
    )
  const { volume = 0 } = spectrum
  const is_dielectric = kind === `dielectric`
  if (is_dielectric && !has_dielectric(spectrum))
    throw new Error(
      `spectrum_sticks: dielectric contributions need a Gamma-point spectrum with a positive cell volume`,
    )

  const selected = spectrum.modes.filter(
    (mode) =>
      (include_acoustic || !mode.is_acoustic) &&
      (include_imaginary || !mode.is_imaginary) &&
      // eps_ion sums optical modes with a restoring force: acoustic, zero and imaginary
      // modes are dropped whatever the include options (their 1/omega^2 would blow up)
      (!is_dielectric || (mode.frequency > 0 && !mode.is_acoustic)),
  )
  return {
    x: convert_frequencies(
      selected.map((mode) => mode.frequency),
      unit,
    ),
    y: selected.map((mode) => {
      if (is_dielectric) return dielectric_contribution(mode, volume)
      return kind === `ir` ? mode.ir_intensity : (mode.raman_activity ?? 0)
    }),
    // the modes behind each stick, in stick order, so a plot can map sticks back to modes
    modes: selected,
  }
}

// Display name of a spectrum kind
export const spectrum_kind_label = (kind: SpectrumKind): string =>
  ({ ir: `IR`, raman: `Raman`, dielectric: `Dielectric` })[kind]

// Running total of stick heights against x as a step curve spanning `range`: for dielectric
// sticks, eps_ion(omega) from the modes below omega, ending at the total ionic dielectric constant
export function cumulative_sticks(sticks: SpectrumCurve, [x_min, x_max]: Vec2): SpectrumCurve {
  const order = sticks.x
    .map((_, idx) => idx)
    .toSorted((left, right) => sticks.x[left] - sticks.x[right])
  const curve: SpectrumCurve = { x: [x_min], y: [0] }
  let total = 0
  for (const idx of order) {
    curve.x.push(sticks.x[idx], sticks.x[idx])
    curve.y.push(total, (total += sticks.y[idx]))
  }
  curve.x.push(x_max)
  curve.y.push(total)
  return curve
}

// Modes behind the broadened peak nearest `position` (in the sticks' own unit): the closest
// active stick within `max_distance`, plus every active stick within half that distance of it,
// since (near-)degenerate modes merge into one peak. Empty when no active stick is that close,
// e.g. on the baseline between peaks.
export function peak_mode_indices(
  sticks: SpectrumCurve & { modes: VibrationalMode[] },
  position: number,
  max_distance: number,
): number[] {
  const active = sticks.modes.flatMap((mode, idx) =>
    sticks.y[idx] > 0 ? [{ x: sticks.x[idx], mode_idx: mode.mode_idx }] : [],
  )
  const near = active.filter(({ x }) => Math.abs(x - position) <= max_distance)
  if (!near.length) return []
  const center = near.reduce((best, stick) =>
    Math.abs(stick.x - position) <= Math.abs(best.x - position) ? stick : best,
  ).x
  return active.flatMap(({ x, mode_idx }) =>
    Math.abs(x - center) <= max_distance / 2 ? [mode_idx] : [],
  )
}

export interface BroadenOptions {
  fwhm?: number // constant FWHM in the stick spectrum's own x units
  fwhm_fn?: (peak_center: number) => number // frequency-dependent width, wins over fwhm
  shape_factor?: number // pseudo-Voigt mixing: 0 = Gaussian, 1 = Lorentzian
  range?: Vec2 // x range of the output grid, defaults to the stick range padded by 10 FWHM
  step_size?: number // grid spacing, defaults to FWHM/20
}

// Convolve a stick spectrum with pseudo-Voigt line shapes via #lib/lineshape's (unit-agnostic)
// broaden_peaks, sticks unscaled. Line shapes are area-normalised, so each stick's integrated
// intensity is preserved (up to the +/-20 FWHM window and grid discretisation).
export function broaden_spectrum(
  sticks: SpectrumCurve,
  options: BroadenOptions = {},
): SpectrumCurve {
  const { fwhm = 10, fwhm_fn, shape_factor = 0.5 } = options
  if (sticks.x.length !== sticks.y.length)
    throw new Error(
      `broaden_spectrum: ${sticks.x.length} positions but ${sticks.y.length} intensities`,
    )
  // before the width checks, so the constant and fwhm_fn paths both treat it as a no-op
  if (sticks.x.length === 0) return { x: [], y: [] }

  // broaden_peaks rejects NaN/Infinity itself but silently zeroes a negative intensity via its
  // relative floor. ir_intensity/raman_activity are sums of squares, so it is a caller bug.
  for (const [stick_idx, intensity] of sticks.y.entries())
    if (intensity < 0)
      throw new Error(
        `broaden_spectrum: stick ${stick_idx} at ${sticks.x[stick_idx]} has negative ` +
          `intensity ${intensity}`,
      )

  // validated up front (they size the grid) so a bad width names its peak
  const width_at = fwhm_fn ?? (() => fwhm)
  const widths = sticks.x.map((peak_center) => {
    const width = width_at(peak_center)
    if (!Number.isFinite(width) || width <= 0)
      throw new Error(
        `broaden_spectrum: fwhm must be > 0 and finite, got ${width} at peak ${peak_center}`,
      )
    return width
  })
  const [min_width, max_width] = array_extent(widths)
  const [min_stick, max_stick] = array_extent(sticks.x)
  const [range_lo, range_hi] =
    options.range ?? ([min_stick - 10 * max_width, max_stick + 10 * max_width] as Vec2)
  const step_size = options.step_size ?? min_width / 20

  const n_points = Math.ceil((range_hi - range_lo) / step_size)
  // Sane widths can have an insane RATIO: the grid spans 10*max_width in steps of
  // min_width/20, so a soft mode 9 orders below the rest asks for ~1e12 points.
  if (n_points > MAX_BROADENING_GRID_POINTS)
    throw new Error(
      `broaden_spectrum: ${n_points} grid points over [${range_lo}, ${range_hi}] at step ` +
        `${step_size}. Widths span ${min_width}..${max_width}; pass an explicit step_size ` +
        `or range for a spectrum with this width spread.`,
    )

  return broaden_peaks(sticks, width_at, shape_factor, [range_lo, range_hi], step_size)
}

// Scale a curve to maximum 1. Throws rather than letting the inverting transmittance view
// draw a flat line at 1. A loop: broadened grids (1e7 points) exceed Math.max's spread limit.
export function scale_to_max(values: number[]): number[] {
  let max_val = -Infinity
  for (const val of values) {
    if (!Number.isFinite(val)) max_val = NaN
    if (val > max_val) max_val = val
  }
  if (!Number.isFinite(max_val) || max_val <= 0)
    throw new Error(
      `scale_to_max needs a positive finite maximum over ${values.length} values, got ${max_val}`,
    )
  return values.map((val) => val / max_val)
}

// Absorbance flipped to transmittance: a baseline of 1 with the strongest absorption at 0.
export const to_transmittance = (absorbance: number[]): number[] =>
  scale_to_max(absorbance).map((val) => 1 - val)
