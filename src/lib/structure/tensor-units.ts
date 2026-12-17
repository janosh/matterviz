import {
  BOHR_TO_ANGSTROM,
  ELEMENTARY_CHARGE_C,
  HARTREE_TO_EV,
  PLANCK_J_S,
} from '#lib/constants.ts'
import type { ElementSymbol } from '#lib/element/types.ts'
import type { AnyStructure } from './index.ts'
import type { TensorLayer } from './site-tensors.ts'

export const is_efg = (key: string) => /^(?:efg|electric_field_gradient)(?:_|$)/i.test(key)

// E_h / (e a₀²), CODATA 2022 https://physics.nist.gov/cgi-bin/cuu/Value?auefg=
const EFG_IN_VOLTS = { 'a.u.': HARTREE_TO_EV / BOHR_TO_ANGSTROM ** 2, 'V/Å²': 1 }
export type EfgUnit = keyof typeof EFG_IN_VOLTS

export function tensor_units(layer: TensorLayer, structure?: AnyStructure) {
  const raw = (layer.unit ?? structure?.properties?.tensor_units?.[layer.key])?.trim()
  const source = /^a\.?u\.?$/i.test(raw ?? ``)
    ? `a.u.`
    : /^V\/[AÅ](?:\^2|²)$/.test(raw ?? ``)
      ? `V/Å²`
      : raw
  const efg = is_efg(layer.key)
  if (!efg || (source !== `a.u.` && source !== `V/Å²`))
    return { source, unit: source, efg, efg_unit: undefined, factor: 1 } as const
  const efg_unit = layer.efg_unit ?? source
  if (!Object.hasOwn(EFG_IN_VOLTS, efg_unit))
    throw new TypeError(`Unknown EFG unit: ${efg_unit}`)
  const factor = EFG_IN_VOLTS[source] / EFG_IN_VOLTS[efg_unit]
  return { source, unit: efg_unit, efg, efg_unit, factor } as const
}

export type QuadrupoleMoments = Partial<Record<ElementSymbol, Record<number, number>>>

// Signed nuclear quadrupole moments in millibarns, Pyykkö (2018), table 2.
// https://doi.org/10.1080/00268976.2018.1426131
export const QUADRUPOLE_MB: QuadrupoleMoments = {
  H: { 2: 2.85783 },
  Li: { 6: -0.808, 7: -40.1 },
  B: { 10: 84.59, 11: 40.59 },
  N: { 14: 20.44 },
  O: { 17: -25.58 },
  Na: { 23: 104 },
  Mg: { 25: 199.4 },
  Al: { 27: 146.6 },
  S: { 33: -69.4 },
  Cl: { 35: -81.12, 37: -63.93 },
  Ca: { 43: -40.8 },
  Ti: { 47: 302, 49: 247 },
}

export function quadrupole_moment(
  element: ElementSymbol,
  mass_number: number,
  moments?: QuadrupoleMoments,
) {
  const custom = moments?.[element]
  const table = custom && Object.hasOwn(custom, mass_number) ? custom : QUADRUPOLE_MB[element]
  const moment = table?.[mass_number]
  if (
    !Number.isSafeInteger(mass_number) ||
    mass_number <= 0 ||
    moment === undefined ||
    !Number.isFinite(moment)
  )
    throw new TypeError(`Unknown or invalid quadrupole moment for ${mass_number}${element}`)
  return moment
}

// C_Q = e Q Vzz / h. Convert mb to m² (1e-31), Å⁻² to m⁻² (1e20) and Hz to MHz (1e-6).
export function quadrupolar_coupling_mhz(v_zz: number, unit: EfgUnit, moment_mb: number) {
  if (
    !Number.isFinite(moment_mb) ||
    !Number.isFinite(v_zz) ||
    !Object.hasOwn(EFG_IN_VOLTS, unit)
  )
    throw new TypeError(`Expected a finite quadrupole moment (mb) and EFG in a.u. or V/Å²`)
  return (ELEMENTARY_CHARGE_C / PLANCK_J_S) * 1e-17 * moment_mb * v_zz * EFG_IN_VOLTS[unit]
}
