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
const EFG_IN_VOLTS = {
  'a.u.': HARTREE_TO_EV / BOHR_TO_ANGSTROM ** 2,
  'V/Å²': 1,
  'V/m²': 1e-20,
}
export const EFG_UNITS = Object.keys(EFG_IN_VOLTS)
export type EfgUnit = keyof typeof EFG_IN_VOLTS

const is_efg_unit = (unit?: string): unit is EfgUnit =>
  unit !== undefined && Object.hasOwn(EFG_IN_VOLTS, unit)

export function tensor_units(layer: TensorLayer, structure?: AnyStructure) {
  const source = (layer.unit ?? structure?.properties?.tensor_units?.[layer.key])
    ?.trim()
    .replace(/^a\.?u\.?$/i, `a.u.`)
    .replace(/^V\/[AÅ](?:\^2|²)$/, `V/Å²`)
    .replace(/^V\/m\^2$/, `V/m²`)
  const efg = is_efg(layer.key)
  if (!efg || !is_efg_unit(source))
    return { source, unit: source, efg, efg_unit: undefined, factor: 1 } as const
  const efg_unit = layer.efg_unit ?? source
  if (!is_efg_unit(efg_unit)) throw new TypeError(`Unknown EFG unit: ${efg_unit}`)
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

// Resolve selections when settings change. An invalid isotope disables only its own coupling.
export function resolve_isotopes({
  isotopes = {},
  quadrupole_moments,
}: Pick<TensorLayer, 'isotopes' | 'quadrupole_moments'>) {
  const selected: Partial<Record<ElementSymbol, { name: string; moment: number }>> = {}
  const invalid: string[] = []
  for (const element of Object.keys(isotopes) as ElementSymbol[]) {
    const mass = isotopes[element]
    if (mass === undefined) continue
    const name = `${mass}${element}`
    const custom = quadrupole_moments?.[element]
    const table = custom && Object.hasOwn(custom, mass) ? custom : QUADRUPOLE_MB[element]
    const moment = table?.[mass]
    if (
      Number.isSafeInteger(mass) &&
      mass > 0 &&
      moment !== undefined &&
      Number.isFinite(moment)
    )
      selected[element] = { name, moment }
    else invalid.push(name)
  }
  return {
    selected,
    warning: invalid.length
      ? `Unknown or invalid quadrupole moment for ${invalid.join(`, `)}`
      : undefined,
  }
}

// C_Q = e Q Vzz / h. Convert mb to m² (1e-31), Å⁻² to m⁻² (1e20) and Hz to MHz (1e-6).
export function quadrupolar_coupling_mhz(v_zz: number, unit: EfgUnit, moment_mb: number) {
  if (!Number.isFinite(moment_mb) || !Number.isFinite(v_zz) || !is_efg_unit(unit))
    throw new TypeError(
      `Expected a finite quadrupole moment (mb) and EFG in ${EFG_UNITS.join(`, `)}`,
    )
  return (ELEMENTARY_CHARGE_C / PLANCK_J_S) * 1e-17 * moment_mb * v_zz * EFG_IN_VOLTS[unit]
}
