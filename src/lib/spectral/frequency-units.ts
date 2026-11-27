// The one place frequency units are spelled and converted: phonon DOS / band units and the
// classical-MD spectra (VDOS, IR, Raman) that derive a frequency axis from a timestep.
import {
  ELEMENTARY_CHARGE_C,
  HARTREE_TO_EV,
  PLANCK_J_S,
  THZ_TO_INVERSE_CM,
} from '#lib/constants.ts'
import type { NormalizationMode } from './types.ts'

// Units a phonon DOS / band structure can be displayed in. `cm^-1` is the only spelling;
// the plots render it as cm⁻¹ (see `frequency_unit_label`).
export const FREQUENCY_UNITS = [`THz`, `eV`, `meV`, `cm^-1`, `Ha`] as const
export type FrequencyUnit = (typeof FREQUENCY_UNITS)[number]

// Classical MD spectra have no business reporting eV / meV / Ha: a VDOS peak is a
// vibrational frequency, not a quantum of energy.
export const MD_FREQUENCY_UNITS = [`THz`, `cm^-1`] as const
export type MdFrequencyUnit = (typeof MD_FREQUENCY_UNITS)[number]

const THZ_TO_EV = (PLANCK_J_S * 1e12) / ELEMENTARY_CHARGE_C
const FREQUENCY_UNIT_PER_THZ: Record<FrequencyUnit, number> = {
  THz: 1,
  eV: THZ_TO_EV,
  meV: THZ_TO_EV * 1000,
  Ha: THZ_TO_EV / HARTREE_TO_EV,
  'cm^-1': THZ_TO_INVERSE_CM,
}

const invalid_unit_error = (unit: unknown): Error =>
  new Error(`Invalid unit: ${String(unit)}. Must be one of ${FREQUENCY_UNITS.join(`, `)}`)

export const frequency_unit_per_thz = (unit: FrequencyUnit): number => {
  const factor = Object.hasOwn(FREQUENCY_UNIT_PER_THZ, unit) && FREQUENCY_UNIT_PER_THZ[unit]
  if (!factor) throw invalid_unit_error(unit)
  return factor
}

// Convert frequencies between any two units (THz by default on both sides, so the one-arg
// form is a no-op)
export function convert_frequencies(
  frequencies: number[],
  to_unit: FrequencyUnit = `THz`,
  from_unit: FrequencyUnit = `THz`,
): number[] {
  const factor = frequency_unit_per_thz(to_unit) / frequency_unit_per_thz(from_unit)
  return factor === 1 ? frequencies : frequencies.map((freq) => freq * factor)
}

// Accepts the spellings found in the wild (cm-1, cm^-1, cm⁻¹, hartree, …); null when unknown
// oxfmt-ignore
const UNIT_ALIASES: Record<string, FrequencyUnit> = {
  thz: `THz`, ev: `eV`, mev: `meV`, ha: `Ha`, hartree: `Ha`,
  'cm-1': `cm^-1`, 'cm^-1': `cm^-1`, 'cm⁻¹': `cm^-1`,
}
// Own keys only: an inherited one (`constructor`, `toString`) would come back as a function
export const parse_frequency_unit = (unit: unknown): FrequencyUnit | null => {
  if (typeof unit !== `string`) return null
  const key = unit.trim().toLowerCase()
  return Object.hasOwn(UNIT_ALIASES, key) ? UNIT_ALIASES[key] : null
}

// A component's `units` prop in its canonical spelling. An unknown unit throws here, at the
// prop, not later from whichever $derived first converts with it.
export const canonical_frequency_unit = (unit: unknown): FrequencyUnit => {
  const parsed = parse_frequency_unit(unit)
  if (!parsed) throw invalid_unit_error(unit)
  return parsed
}

// Units electronic energies come in. Formats that name none (BXSF, FRMSF) give null: unknown,
// never assumed eV, as their writers differ (QE fs.x and Wannier90 write eV, WIEN2k-derived
// BXSF for SKEAF Ry, FRMSF producers Ry, Ha or eV)
export const EV_PER_ENERGY_UNIT = { eV: 1, Ry: HARTREE_TO_EV / 2, Ha: HARTREE_TO_EV } as const
export type ElectronEnergyUnit = keyof typeof EV_PER_ENERGY_UNIT
const ELECTRON_ENERGY_UNITS = Object.keys(EV_PER_ENERGY_UNIT) as ElectronEnergyUnit[]

// An energy unit as declared in input (null: none declared); throws on anything else
export function parse_electron_energy_unit(unit: unknown): ElectronEnergyUnit | null {
  if (unit === null) return null
  const known = ELECTRON_ENERGY_UNITS.find((name) => name === unit)
  if (!known) {
    throw new Error(
      `Invalid energy unit ${JSON.stringify(unit)}: must be one of ${ELECTRON_ENERGY_UNITS.join(`, `)} or null (unknown)`,
    )
  }
  return known
}

// An electronic energy unit as labels show it, saying so when it is unknown
export const energy_unit_text = (unit: ElectronEnergyUnit | null): string =>
  unit ?? `unknown unit`

// How a unit reads on an axis label or in HTML: a <sup>, as fonts set the ⁻ of ⁻¹ lower than
// the 1. Plain text that can't hold markup (<option>, aria-label) uses frequency_unit_text.
export const frequency_unit_label = (unit: string): string =>
  unit === `cm^-1` ? `cm<sup>−1</sup>` : unit
export const frequency_unit_text = (unit: string): string => (unit === `cm^-1` ? `cm⁻¹` : unit)

// The default axis labels of band structures and DOS, naming the particle so electronic and
// phonon spectra shown together read apart: the band energy / frequency axis and the DOS's
// density axis. `narrow` breaks the latter before its unit, for a DOS column beside the bands,
// whose x title would overflow the column on one line (axis titles wrap at 200px at the least).
// `unit` is the phonon frequency unit, or the electronic energy unit (null: unknown).
export function spectral_value_label(
  is_phonon: boolean,
  unit: FrequencyUnit | ElectronEnergyUnit | null,
): string {
  if (!is_phonon) {
    return `Electron energy (${energy_unit_text(parse_electron_energy_unit(unit))})`
  }
  if (unit === null) throw new Error(`A phonon frequency axis needs a frequency unit`)
  return `Phonon frequency (${frequency_unit_label(unit)})`
}
// Normalizing by the max or sum leaves the DOS unitless; by the integral, per energy
export const dos_density_label = (
  is_phonon: boolean,
  narrow: boolean,
  normalize: NormalizationMode,
  energy_unit: ElectronEnergyUnit | null,
): string => {
  if (is_phonon) return `Phonon DOS`
  const per = energy_unit_text(energy_unit)
  const unit =
    normalize === null ? `states/${per}` : normalize === `integral` ? `1/${per}` : ``
  return unit ? `Electron DOS${narrow ? `\n` : ` `}(${unit})` : `Electron DOS`
}

// Time units whose inverse is expressible in THz. A dt in anything else can still drive a
// lag axis, but asking for a THz / cm^-1 spectrum on top of it throws.
export const TIME_UNIT_TO_THZ: Record<string, number> = { fs: 1000, ps: 1, ns: 0.001 }

export const thz_per_inverse_time = (time_unit: string): number | undefined =>
  Object.hasOwn(TIME_UNIT_TO_THZ, time_unit) ? TIME_UNIT_TO_THZ[time_unit] : undefined

// Factor from cycles per `time_unit` to `frequency_unit`, or null when the time unit has
// no THz conversion. Callers decide what to report then (a per-frame axis, or an error).
export const md_frequency_factor = (
  time_unit: string,
  frequency_unit: MdFrequencyUnit,
): number | null => {
  const to_thz = thz_per_inverse_time(time_unit)
  return to_thz === undefined ? null : to_thz * frequency_unit_per_thz(frequency_unit)
}
