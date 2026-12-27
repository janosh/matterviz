// The element properties compute code reads, picked from the full table at build time
// (vite_plugin_json_gz's `?keys=`, inlined into dist/ by package-dist-assets.mjs): data.ts's
// 175 kB of descriptions, Shannon radii and spectra went into every bundle importing it, each
// web worker's among them.
import core_data from '#lib/element/data.json.gz?keys=symbol,number,name,category,atomic_mass,atomic_radius,covalent_radius,metallic_radius,electronegativity,oxidation_states,metal,metalloid,nonmetal,neutrons,electron_configuration'
import type { ChemicalElement, ElementSymbol } from './types.ts'

// the keys picked above
export type ElementCore = Pick<
  ChemicalElement,
  | `symbol`
  | `number`
  | `name`
  | `category`
  | `atomic_mass`
  | `atomic_radius`
  | `covalent_radius`
  | `metallic_radius`
  | `electronegativity`
  | `oxidation_states`
  | `metal`
  | `metalloid`
  | `nonmetal`
  | `neutrons`
  | `electron_configuration`
>

export const element_core: ReadonlyMap<ElementSymbol, ElementCore> = new Map(
  core_data.map((element) => [element.symbol, element]),
)

// Elements by ascending atomic weight (ties by atomic number), for a binary-search lookup:
// a LAMMPS dump with a per-atom mass column resolves every atom of every frame, where a
// linear scan of all 118 elements cost 650 ns per atom
const by_mass = core_data
  .map((_element, idx) => idx)
  .toSorted(
    (idx_a, idx_b) =>
      core_data[idx_a].atomic_mass - core_data[idx_b].atomic_mass || idx_a - idx_b,
  )
const sorted_masses = Float64Array.from(by_mass, (idx) => core_data[idx].atomic_mass)

// Element whose standard atomic weight lies within 0.5 u of `mass` (LAMMPS Masses sections and
// per-atom mass dump columns); null for coarse-grained beads and other non-element masses.
// Equidistant weights go to the lower atomic number.
export const element_for_mass = (mass: number): ElementSymbol | null => {
  if (!Number.isFinite(mass)) return null
  // deuterium and tritium (helium-3, as heavy as tritium, reads as H too)
  if (Math.abs(mass - 2.014) < 0.05 || Math.abs(mass - 3.016) < 0.05) return `H`
  let [lower, upper] = [0, sorted_masses.length]
  while (lower < upper) {
    const middle = (lower + upper) >> 1
    if (sorted_masses[middle] < mass) lower = middle + 1
    else upper = middle
  }
  // the nearest weights sit just below `lower` and at it; walk back to the first of a run of
  // equal weights below so its lowest atomic number wins
  let below = lower - 1
  while (below > 0 && sorted_masses[below - 1] === sorted_masses[below]) below--
  const diff_below = below >= 0 ? mass - sorted_masses[below] : Infinity
  const diff_above = lower < sorted_masses.length ? sorted_masses[lower] - mass : Infinity
  const best =
    diff_below < diff_above || (diff_below === diff_above && by_mass[below] < by_mass[lower])
      ? below
      : lower
  return Math.min(diff_below, diff_above) <= 0.5 ? core_data[by_mass[best]].symbol : null
}
