// Temperature-dependent formation Gibbs energies dG_f(T) (eV/atom) for convex-hull entries, all
// relative to the elemental references so they share one hull:
// - tabulated: G_i(T) - sum_e x_e G_e(T), G_e from the lowest-energy unary entry (tabulated/static)
// - sisso: dH_f(0 K) + G^delta(V, m, T) - sum_e x_e G_e^exp(T), the Bartel et al. 2018 descriptor
//   with experimental elemental Gibbs energies (g-els-data.ts)
// - static: E_i - sum_e x_e G_e(T)
// - gas: compound gases (CO, CO2, H2O) at mu(T, p) in the same frame as the compounds
// Elemental gases (O from O2, ...) shift the references by mu_e(T, p) - mu_e(ref).
import { count_atoms_in_composition } from '#lib/composition/reduce.ts'
import {
  compute_element_mu_shift,
  compute_gas_chemical_potential,
  ELEMENTAL_GASES,
  gas_pressure_term,
  get_default_gas_provider,
  get_effective_pressures,
} from '#lib/convex-hull/gas-thermodynamics.ts'
import { interpolate_energy_at_temperature } from '#lib/convex-hull/helpers.ts'
import {
  absolute_energy_per_atom,
  entry_has_temp_data,
  find_lowest_energy_unary_refs,
  has_absolute_energy,
} from '#lib/convex-hull/thermodynamics.ts'
import type { GasSpecies, GasThermodynamicsConfig, PhaseData } from '#lib/convex-hull/types.ts'
import type { ElementSymbol } from '#lib/element/index.ts'
import { element_by_symbol } from '#lib/element/data.ts'
import { array_extent, array_max, array_min, type Vec2 } from '#lib/math.ts'
import { G_ELEMENT_TEMPERATURES, G_ELEMENTS } from './g-els-data.ts'
import type { FreeEnergyOptions, FreeEnergySource, PhaseFreeEnergy } from './types.ts'

export const SISSO_T_RANGE: Vec2 = [
  G_ELEMENT_TEMPERATURES[0],
  G_ELEMENT_TEMPERATURES.at(-1) ?? 2000,
]
type Fractions = [ElementSymbol, number][]

// === Per-entry inputs ===

// Volume per atom in A^3 from volume_per_atom, structure.lattice.volume / n_sites or
// data.volume / n_atoms; null when none is available
export function get_volume_per_atom(entry: PhaseData): number | null {
  if (typeof entry.volume_per_atom === `number` && entry.volume_per_atom > 0)
    return entry.volume_per_atom
  const lattice = entry.structure?.lattice
  const sites = entry.structure?.sites
  if (
    lattice &&
    typeof lattice === `object` &&
    `volume` in lattice &&
    typeof lattice.volume === `number` &&
    Array.isArray(sites) &&
    sites.length > 0
  ) {
    return lattice.volume / sites.length
  }
  const data_volume = entry.data?.volume
  const n_atoms = count_atoms_in_composition(entry.composition)
  return typeof data_volume === `number` && data_volume > 0 && n_atoms > 0
    ? data_volume / n_atoms
    : null
}

function atomic_fractions(entry: PhaseData): Fractions {
  const pairs = Object.entries(entry.composition).filter(
    ([, amt]) => (amt ?? 0) > 0,
  ) as Fractions
  const total = pairs.reduce((sum, [, amt]) => sum + amt, 0)
  return pairs.map(([element, amt]) => [element, amt / total])
}

// === SISSO descriptor (Bartel et al. 2018, Nature Communications 9, 4168) ===

// Reduced mass (amu) per Eq. 6: sum over element pairs of (a_i + a_j) m_i m_j / (m_i + m_j),
// divided by (n_elements - 1) sum(a). Undefined for single elements.
export function sisso_reduced_mass(fractions: Fractions): number | null {
  const masses = fractions.map(
    ([element]) => element_by_symbol.get(element)?.atomic_mass ?? NaN,
  )
  if (fractions.length < 2 || !masses.every((mass) => mass > 0)) return null
  let mass_sum = 0
  for (const [idx_a, [, frac_a]] of fractions.entries()) {
    for (const [idx_b, [, frac_b]] of fractions.slice(idx_a + 1).entries()) {
      const mass_b = masses[idx_a + 1 + idx_b]
      mass_sum += ((frac_a + frac_b) * masses[idx_a] * mass_b) / (masses[idx_a] + mass_b)
    }
  }
  return (
    mass_sum / ((fractions.length - 1) * fractions.reduce((sum, [, frac]) => sum + frac, 0))
  )
}

// G^delta(T) in eV/atom (Eq. 4): the descriptor for G(T) - H(298 K) of a solid compound
export const sisso_g_delta = (
  volume_per_atom: number,
  reduced_mass: number,
  temperature: number,
): number =>
  (-2.48e-4 * Math.log(volume_per_atom) - 8.94e-5 * (reduced_mass / volume_per_atom)) *
    temperature +
  0.181 * Math.log(temperature) -
  0.882

// Experimental G_e(T) - H_e(298 K) of an element (eV/atom), linearly interpolated on the
// 300-2000 K grid; NaN outside it or for elements missing from the table
export function g_element_experimental(element: ElementSymbol, temperature: number): number {
  const values = G_ELEMENTS[element]
  const [t_min, t_max] = SISSO_T_RANGE
  if (!values || !(temperature >= t_min && temperature <= t_max)) return NaN
  const pos = (temperature - t_min) / (G_ELEMENT_TEMPERATURES[1] - t_min)
  const idx = Math.min(Math.floor(pos), values.length - 2)
  return values[idx] + (pos - idx) * (values[idx + 1] - values[idx])
}

// Compounds need a volume and a reduced mass; elements only their experimental G(T)
export function sisso_supports(entry: PhaseData): boolean {
  const fractions = atomic_fractions(entry)
  if (!fractions.every(([element]) => element in G_ELEMENTS)) return false
  return (
    fractions.length === 1 ||
    (get_volume_per_atom(entry) !== null && sisso_reduced_mass(fractions) !== null)
  )
}

// === Gas atmosphere ===

type GasShift = (
  element: ElementSymbol,
  temperature: number,
  reference_has_entropy: boolean,
) => number

interface Atmosphere {
  // Per-atom shift of an element's chemical potential from its elemental gas (O from O2). Against
  // a 0 K computed reference that is the full mu(T, p) - mu(0 K, 1 bar); a reference that already
  // carries its own G(T) (tabulated entry, SISSO's experimental 1 bar gas) only lacks
  // k_B T ln(p/p0). Elements without an enabled elemental gas (C under CO2) never move.
  shift: GasShift
  // mu(T, p) per atom of a gas on the elements' 0 K enthalpy scale (its formation energy there)
  mu: (gas: GasSpecies, temperature: number) => number
  // mu°(T) per atom of a gas at 1 bar
  mu_standard: (gas: GasSpecies, temperature: number) => number
}

function build_atmosphere(
  config: GasThermodynamicsConfig | undefined,
  pressures_override: Partial<Record<GasSpecies, number>> | undefined,
): Atmosphere | null {
  if (!config?.enabled_gases?.length) return null
  const merged: GasThermodynamicsConfig = {
    ...config,
    pressures: { ...config.pressures, ...pressures_override },
  }
  const pressures = get_effective_pressures(merged)
  const provider = merged.provider ?? get_default_gas_provider()
  const enabled = new Set(merged.enabled_gases)
  // Every phase is evaluated at one T before the next, so one remembered value per element
  // spares the provider lookup for all but the first
  const last = new Map<ElementSymbol, Vec2>()
  return {
    shift: (element, temperature, reference_has_entropy) => {
      const gas = ELEMENTAL_GASES[element]
      if (!gas || !enabled.has(gas)) return 0
      if (reference_has_entropy) return gas_pressure_term(gas, temperature, pressures[gas])
      const memo = last.get(element)
      if (memo?.[0] === temperature) return memo[1]
      const shift = compute_element_mu_shift(element, merged, temperature, pressures)
      last.set(element, [temperature, shift])
      return shift
    },
    mu: (gas, temperature) =>
      compute_gas_chemical_potential(provider, gas, temperature, pressures[gas]),
    mu_standard: (gas, temperature) =>
      provider.get_standard_chemical_potential(gas, temperature),
  }
}

// === Model assembly ===

// `auto` labels elements sisso only when some compound uses the descriptor, so a purely static
// dataset reads as static even though elements always qualify
function pick_source(
  entry: PhaseData,
  mode: FreeEnergyOptions[`mode`],
  compounds_use_sisso: boolean,
): FreeEnergySource {
  if (entry.gas) return `gas`
  const tabulated = entry_has_temp_data(entry)
  if (mode === `static`) return `static`
  if (mode === `tabulated`) return tabulated ? `tabulated` : `static`
  if (mode === `sisso`) return sisso_supports(entry) ? `sisso` : `static`
  if (tabulated) return `tabulated`
  if (atomic_fractions(entry).length === 1) return compounds_use_sisso ? `sisso` : `static`
  return sisso_supports(entry) ? `sisso` : `static`
}

// Absolute G(T) per atom from an entry's own data (tabulated, interpolated across gaps of up
// to MAX_INTERPOLATION_GAP, NaN beyond) or its static energy
const MAX_INTERPOLATION_GAP = 500 // K
function own_g_per_atom(
  entry: PhaseData,
  tabulated: boolean,
  static_energy: (entry: PhaseData) => number,
): (temperature: number) => number {
  if (!tabulated) {
    const energy = static_energy(entry)
    return () => energy
  }
  const { temperatures = [], free_energies = [] } = entry
  return (temperature) => {
    const exact = temperatures.indexOf(temperature)
    if (exact !== -1) return free_energies[exact]
    return interpolate_energy_at_temperature(entry, temperature, MAX_INTERPOLATION_GAP) ?? NaN
  }
}

const tabulated_range = ({ temperatures = [] }: PhaseData): Vec2 => array_extent(temperatures)

const intersect_ranges = (ranges: (Vec2 | null)[]): Vec2 | null => {
  const defined = ranges.filter((range) => range !== null)
  return defined.length
    ? [
        array_max(defined.map(([lower]) => lower)),
        array_min(defined.map(([, upper]) => upper)),
      ]
    : null
}

export interface FreeEnergyModel {
  phases: PhaseFreeEnergy[]
  reference_t_range: Vec2 | null // where the elemental references are defined (null = everywhere)
  unary_refs: Record<string, PhaseData>
}

// dG_f(T) evaluators for every entry. Entries need normalized composition keys (element
// symbols) and `elements` must cover every element present.
export function build_free_energy_model(
  entries: PhaseData[],
  elements: ElementSymbol[],
  options: FreeEnergyOptions = {},
): FreeEnergyModel {
  const { mode = `auto` } = options
  const unary_refs = find_lowest_energy_unary_refs(entries)
  // Without a reference entry the element's corner sits at dG_f = 0 (synthetic element)
  for (const element of elements)
    unary_refs[element] ??= { composition: { [element]: 1 }, e_form_per_atom: 0 }
  const atmosphere = build_atmosphere(options.gas_config, options.gas_pressures)

  // Static energy per atom: the entry's own energy, else E_form on the references' scale, else
  // throw rather than sit at 0
  const static_energy = (entry: PhaseData): number => {
    if (!has_absolute_energy(entry) && !Number.isFinite(entry.e_form_per_atom)) {
      throw new TypeError(
        `Entry ${entry.entry_id ?? JSON.stringify(entry.composition)} has no energy, energy_per_atom or e_form_per_atom`,
      )
    }
    return absolute_energy_per_atom(entry, unary_refs)
  }

  // Reference G_e(T) per element from its lowest-energy unary entry
  const refs = elements.map((element) => {
    const ref = unary_refs[element]
    const tabulated = mode !== `static` && entry_has_temp_data(ref)
    return [
      element,
      own_g_per_atom(ref, tabulated, static_energy),
      tabulated ? tabulated_range(ref) : null,
    ] as const
  })
  const ref_g = Object.fromEntries(refs.map(([element, g_of]) => [element, g_of])) as Partial<
    Record<ElementSymbol, (temperature: number) => number>
  >
  const ref_tabulated = new Set(
    refs.filter(([, , range]) => range).map(([element]) => element),
  )
  const reference_t_range = intersect_ranges(refs.map(([, , range]) => range))
  if (reference_t_range && !(reference_t_range[0] < reference_t_range[1])) {
    const tables = refs
      .filter(([, , range]) => range)
      .map(([element, , range]) => `${element} = ${range?.join(`–`)} K`)
    throw new Error(`Elemental references share no temperature range: ${tables.join(`, `)}`)
  }
  const compounds_use_sisso = entries.some(
    (entry) =>
      atomic_fractions(entry).length > 1 && pick_source(entry, mode, false) === `sisso`,
  )

  const phases = entries.map((entry): PhaseFreeEnergy => {
    const source = pick_source(entry, mode, compounds_use_sisso)
    const fractions = atomic_fractions(entry)
    const unary = fractions.length === 1
    // Gas phases take the compounds' reference frame: SISSO's experimental elements when
    // compounds use SISSO, else the reference entries
    const sisso_frame = source === `sisso` || (source === `gas` && compounds_use_sisso)
    // Elements are their own (shifted) reference, so only compounds feel the gas shift
    const shift = (temperature: number): number =>
      atmosphere && !unary
        ? fractions.reduce(
            (sum, [element, frac]) =>
              sum +
              frac *
                atmosphere.shift(
                  element,
                  temperature,
                  sisso_frame || ref_tabulated.has(element),
                ),
            0,
          )
        : 0
    const weighted = (
      temperature: number,
      g_of: (element: ElementSymbol, temperature: number) => number,
    ) => fractions.reduce((sum, [element, frac]) => sum + frac * g_of(element, temperature), 0)

    if (source === `gas`) {
      const { gas } = entry
      if (!gas || !atmosphere) {
        throw new Error(
          `Gas phase ${entry.entry_id ?? JSON.stringify(entry.composition)} needs gas_config.enabled_gases`,
        )
      }
      // Reference level G_e(T) of each element relative to its 0 K energy, the scale mu(T, p)
      // is on. SISSO's experimental G_e(T) - H_e(298 K) is that up to H_e(298 K) - H_e(0 K):
      // exact for gaseous elements via their own mu°(T) (O: G_O2(T) - H(298 K) + 0.045 eV/atom),
      // neglected for solid ones (graphite: 0.011 eV/atom of C, 0.004 eV/atom of CO2).
      const level = (element: ElementSymbol, temperature: number): number => {
        if (sisso_frame) {
          const elemental_gas = ELEMENTAL_GASES[element]
          return elemental_gas
            ? atmosphere.mu_standard(elemental_gas, temperature)
            : g_element_experimental(element, temperature)
        }
        const ref_g_of = ref_g[element]
        return ref_tabulated.has(element) && ref_g_of
          ? ref_g_of(temperature) - static_energy(unary_refs[element])
          : 0
      }
      return {
        source,
        t_range: intersect_ranges([sisso_frame ? SISSO_T_RANGE : null, reference_t_range]),
        dg_form: (temperature) =>
          atmosphere.mu(gas, temperature) - weighted(temperature, level) - shift(temperature),
      }
    }
    if (source === `sisso`) {
      // Unary entries: the experimental reference makes the ground state dG_f = 0 and leaves
      // polymorphs at their 0 K offset
      if (unary) {
        const offset = static_energy(entry) - static_energy(unary_refs[fractions[0][0]])
        return { source, t_range: null, dg_form: () => offset }
      }
      const volume = get_volume_per_atom(entry) ?? NaN
      const reduced_mass = sisso_reduced_mass(fractions) ?? NaN
      // On the references' absolute scale, where synthetic and E_form-only references sit at
      // their e_form_per_atom (get_energy_per_atom has no energy for them)
      const dh_form =
        entry.e_form_per_atom ??
        static_energy(entry) -
          fractions.reduce(
            (sum, [element, frac]) => sum + frac * static_energy(unary_refs[element]),
            0,
          )
      return {
        source,
        t_range: SISSO_T_RANGE,
        dg_form: (temperature) =>
          dh_form +
          sisso_g_delta(volume, reduced_mass, temperature) -
          weighted(temperature, g_element_experimental) -
          shift(temperature),
      }
    }
    const tabulated = source === `tabulated`
    const own_g = own_g_per_atom(entry, tabulated, static_energy)
    return {
      source,
      t_range: intersect_ranges([
        tabulated ? tabulated_range(entry) : null,
        reference_t_range,
      ]),
      dg_form: (temperature) =>
        own_g(temperature) -
        weighted(temperature, (element, temp) => ref_g[element]?.(temp) ?? 0) -
        shift(temperature),
    }
  })
  return { phases, reference_t_range, unary_refs }
}

// Default temperature span: where the references are defined, else the union of the phases'
// own ranges, else 300-1500 K for purely static energies
export function default_t_range(model: FreeEnergyModel): Vec2 {
  if (model.reference_t_range) return model.reference_t_range
  const ranges = model.phases.map((phase) => phase.t_range).filter((range) => range !== null)
  return ranges.length
    ? [array_min(ranges.map(([lower]) => lower)), array_max(ranges.map(([, upper]) => upper))]
    : [300, 1500]
}
