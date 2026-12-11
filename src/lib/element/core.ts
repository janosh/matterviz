// The element properties compute code reads (masses, radii, electronegativities, oxidation
// states, names and categories) as columns indexed like ELEM_SYMBOLS (atomic number - 1). Kept
// apart from the full table in data.ts, whose 190 kB of descriptions, Shannon radii and spectra
// went into every bundle that imported it, each web worker's among them. A test holds these
// equal to that table.
import {
  type ChemicalElement,
  ELEM_SYMBOLS,
  type ElementCategory,
  type ElementSymbol,
} from './types.ts'

// standard atomic weights in u
// oxfmt-ignore
const ATOMIC_MASSES: readonly number[] = [
  1.008, 4.0026022, 6.94, 9.01218315, 10.81, 12.011, 14.007, 15.999, 18.9984031636,
  20.17976, 22.989769282, 24.305, 26.98153857, 28.085, 30.9737619985, 32.06, 35.45,
  39.9481, 39.09831, 40.0784, 44.9559085, 47.8671, 50.94151, 51.99616, 54.9380443, 55.8452,
  58.9331944, 58.69344, 63.5463, 65.382, 69.7231, 72.6308, 74.9215956, 78.9718, 79.904,
  83.7982, 85.46783, 87.621, 88.905842, 91.2242, 92.906372, 95.951, 98, 101.072,
  102.905502, 106.421, 107.86822, 112.4144, 114.8181, 118.7107, 121.7601, 127.603,
  126.904473, 131.2936, 132.905451966, 137.3277, 138.905477, 140.1161, 140.907662,
  144.2423, 145, 150.362, 151.9641, 157.253, 158.925352, 162.5001, 164.930332, 167.2593,
  168.934222, 173.0451, 174.96681, 178.492, 180.947882, 183.841, 186.2071, 190.233,
  192.2173, 195.0849, 196.9665695, 200.5923, 204.38, 207.21, 208.980401, 209, 210, 222,
  223, 226, 227, 232.03774, 231.035882, 238.028913, 237, 244, 243, 247, 247, 251, 252, 257,
  258, 259, 266, 267, 268, 269, 270, 269, 278, 281, 282, 285, 286, 289, 289, 293, 294, 294,
]

// oxfmt-ignore
const NAMES = `
  Hydrogen Helium Lithium Beryllium Boron Carbon Nitrogen Oxygen Fluorine Neon Sodium
  Magnesium Aluminium Silicon Phosphorus Sulfur Chlorine Argon Potassium Calcium Scandium
  Titanium Vanadium Chromium Manganese Iron Cobalt Nickel Copper Zinc Gallium Germanium
  Arsenic Selenium Bromine Krypton Rubidium Strontium Yttrium Zirconium Niobium Molybdenum
  Technetium Ruthenium Rhodium Palladium Silver Cadmium Indium Tin Antimony Tellurium
  Iodine Xenon Cesium Barium Lanthanum Cerium Praseodymium Neodymium Promethium Samarium
  Europium Gadolinium Terbium Dysprosium Holmium Erbium Thulium Ytterbium Lutetium Hafnium
  Tantalum Tungsten Rhenium Osmium Iridium Platinum Gold Mercury Thallium Lead Bismuth
  Polonium Astatine Radon Francium Radium Actinium Thorium Protactinium Uranium Neptunium
  Plutonium Americium Curium Berkelium Californium Einsteinium Fermium Mendelevium Nobelium
  Lawrencium Rutherfordium Dubnium Seaborgium Bohrium Hassium Meitnerium Darmstadtium
  Roentgenium Copernicium Nihonium Flerovium Moscovium Livermorium Tennessine Oganesson
`.trim().split(/\s+/)

const CATEGORIES: ElementCategory[] = [
  `actinide`,
  `alkali metal`,
  `alkaline earth metal`,
  `diatomic nonmetal`,
  `lanthanide`,
  `metalloid`,
  `noble gas`,
  `polyatomic nonmetal`,
  `post-transition metal`,
  `transition metal`,
]
// one CATEGORIES index per element
const CATEGORY_IDS =
  `36125733361285773612999999999985573612999999999988553612444` +
  `44444444444499999999988885612000000000000000999999999888856`

// 1 per element the flag holds for (not derivable from the category: Po, At, Rn and Ts differ)
const METAL_FLAGS =
  `00110000001110000011111111111110000011111111111111000011111` +
  `11111111111111111111111100111111111111111111111111111111100`
const METALLOID_FLAGS =
  `00001000000001000000000000000001100000000000000000110000000` +
  `00000000000000000000000010000000000000000000000000000000000`
const NONMETAL_FLAGS =
  `11000111110000111100000000000000011100000000000000001100000` +
  `00000000000000000000000001000000000000000000000000000000011`

// in Angstrom (A); null where unknown
// oxfmt-ignore
const ATOMIC_RADII: readonly (number | null)[] = [
  0.25, null, 1.45, 1.05, 0.85, 0.7, 0.65, 0.6, 0.5, null, 1.8, 1.5, 1.25, 1.1, 1, 1, 1,
  0.71, 2.2, 1.8, 1.6, 1.4, 1.35, 1.4, 1.4, 1.4, 1.35, 1.35, 1.35, 1.35, 1.3, 1.25, 1.15,
  1.15, 1.15, null, 2.35, 2, 1.8, 1.55, 1.45, 1.45, 1.35, 1.3, 1.35, 1.4, 1.6, 1.55, 1.55,
  1.45, 1.45, 1.4, 1.4, null, 2.6, 2.15, 1.95, 1.85, 1.85, 1.85, 1.85, 1.85, 1.85, 1.8, 1.75,
  1.75, 1.75, 1.75, 1.75, 1.75, 1.75, 1.55, 1.45, 1.35, 1.35, 1.3, 1.35, 1.35, 1.35, 1.5,
  1.9, 1.8, 1.6, 1.9, null, null, null, null, null, null, null, null, null, null, null, null,
  null, null, null, null, null, null, null, null, null, null, null, null, null, null, null,
  null, null, null, null, null, null, null,
]
// oxfmt-ignore
const COVALENT_RADII: readonly (number | null)[] = [
  0.31, 0.28, 1.28, 0.96, 0.84, 0.76, 0.71, 0.66, 0.57, 0.58, 1.66, 1.41, 1.21, 1.11, 1.07,
  1.05, 1.02, 1.06, 2.03, 1.76, 1.7, 1.6, 1.53, 1.39, 1.39, 1.32, 1.26, 1.24, 1.32, 1.22,
  1.22, 1.2, 1.19, 1.2, 1.2, 1.16, 2.2, 1.95, 1.9, 1.75, 1.64, 1.54, 1.47, 1.46, 1.42, 1.39,
  1.45, 1.44, 1.42, 1.39, 1.39, 1.38, 1.39, 1.4, 2.44, 2.15, 2.07, 2.04, 2.03, 2.01, 1.99,
  1.98, 1.98, 1.96, 1.94, 1.92, 1.92, 1.89, 1.9, 1.87, 1.87, 1.75, 1.7, 1.62, 1.51, 1.44,
  1.41, 1.36, 1.36, 1.32, 1.45, 1.46, 1.48, 1.4, 1.5, 1.5, 2.6, 2.21, 2.15, 2.06, 2, 1.96,
  1.9, 1.87, 1.8, 1.69, null, null, null, null, null, null, null, null, null, null, null,
  null, null, null, null, null, null, null, null, null, null, null,
]
// 12-coordinate metallic radii, metals only (null: not in the table)
// oxfmt-ignore
const METALLIC_RADII: readonly (number | null)[] = [
  null, null, 1.52, 1.12, null, null, null, null, null, null, 1.86, 1.6, 1.43, null, null,
  null, null, null, 2.27, 1.97, 1.62, 1.47, 1.34, 1.28, 1.27, 1.26, 1.25, 1.24, 1.28, 1.34,
  1.35, null, null, null, null, null, 2.48, 2.15, 1.8, 1.6, 1.46, 1.39, 1.36, 1.34, 1.34,
  1.37, 1.44, 1.51, 1.67, null, null, null, null, null, 2.65, 2.22, 1.87, 1.818, 1.824,
  1.814, 1.834, 1.804, 1.804, 1.804, 1.773, 1.781, 1.762, 1.761, 1.759, 1.76, 1.738, 1.59,
  1.46, 1.39, 1.37, 1.35, 1.355, 1.385, 1.44, 1.51, 1.7, null, null, null, null, null, null,
  null, null, 1.79, 1.63, 1.56, 1.55, 1.59, 1.73, 1.74, 1.7, 1.86, 1.86, null, null, null,
  null, null, null, null, null, null, null, null, null, null, null, null, null, null, null,
  null,
]
// oxfmt-ignore
const ELECTRONEGATIVITIES: readonly (number | null)[] = [
  2.2, null, 0.98, 1.57, 2.04, 2.55, 3.04, 3.44, 3.98, null, 0.93, 1.31, 1.61, 1.9, 2.19,
  2.58, 3.16, null, 0.82, 1, 1.36, 1.54, 1.63, 1.66, 1.55, 1.83, 1.88, 1.91, 1.9, 1.65, 1.81,
  2.01, 2.18, 2.55, 2.96, null, 0.82, 0.95, 1.22, 1.33, 1.6, 2.16, 1.9, 2.2, 2.28, 2.2, 1.93,
  1.69, 1.78, 1.96, 2.05, 2.1, 2.66, null, 0.79, 0.89, 1.1, 1.12, 1.13, 1.14, 1.13, 1.17,
  1.2, 1.2, 1.2, 1.22, 1.23, 1.24, 1.25, 1.1, 1.27, 1.3, 1.5, 2.36, 1.9, 2.2, 2.2, 2.28,
  2.54, 2, 1.62, 2.33, 2.02, 2, 2.2, null, 0.7, 0.9, 1.1, 1.3, 1.5, 1.38, 1.36, 1.28, 1.3,
  1.3, 1.3, 1.3, 1.3, 1.3, 1.3, 1.3, null, null, null, null, null, null, null, null, null,
  null, null, null, null, null, null, null,
]
// Pauling values where they differ from ELECTRONEGATIVITIES, by element index
const PAULING_DIFFERENCES: Readonly<Record<number, number | null>> = {
  35: 3, // Kr
  53: 2.6, // Xe
  64: 1.1, // Tb
  81: 1.87, // Pb
  85: 2.2, // Rn
  86: 0.79, // Fr
  94: 1.13, // Am
  95: 1.28, // Cm
  102: 1.3, // Lr
}
// pymatgen's known oxidation states (null: none listed)
// oxfmt-ignore
const OXIDATION_STATES: readonly (readonly number[] | null)[] = [
  [-1,1], null, [1], [2], [1,2,3], [-4,-3,-2,-1,1,2,3,4], [-3,-2,-1,1,2,3,4,5], [-2,-1,1,2],
  [-1], null, [-1,1], [1,2], [1,3], [-4,-3,-2,-1,1,2,3,4], [-3,-2,-1,1,2,3,4,5],
  [-2,-1,1,2,3,4,5,6], [-1,1,2,3,4,5,6,7], null, [-1,1], [2], [1,2,3], [-1,2,3,4],
  [-1,1,2,3,4,5], [-2,-1,1,2,3,4,5,6], [-3,-2,-1,1,2,3,4,5,6,7], [-2,-1,1,2,3,4,5,6],
  [-1,1,2,3,4,5], [-1,1,2,3,4], [1,2,3,4], [1,2], [1,2,3], [-4,1,2,3,4], [-3,2,3,5],
  [-2,2,4,6], [-1,1,3,4,5,7], null, [1], [2], [1,2,3], [1,2,3,4], [-1,2,3,4,5],
  [-2,-1,1,2,3,4,5,6], [-3,-1,1,2,3,4,5,6,7], [-2,1,2,3,4,5,6,7,8], [-1,1,2,3,4,5,6], [2,4],
  [1,2,3], [1,2], [1,2,3], [-4,2,4], [-3,3,5], [-2,2,4,5,6], [-1,1,3,5,7], null, [1], [2],
  [2,3], [2,3,4], [2,3,4], [2,3], [3], [2,3], [2,3], [1,2,3], [1,3,4], [2,3], [3], [3],
  [2,3], [2,3], [3], [2,3,4], [-1,2,3,4,5], [-2,-1,1,2,3,4,5,6], [-3,-1,1,2,3,4,5,6,7],
  [-2,-1,1,2,3,4,5,6,7,8], [-3,-1,1,2,3,4,5,6], [-2,2,4,5,6], [-1,1,2,3,5], [1,2,4], [1,3],
  [-4,2,4], [-3,3,5], [-2,2,4,6], [-1,1,3,5], null, [1], [2], [3], [2,3,4], [3,4,5],
  [3,4,5,6], [3,4,5,6,7], [3,4,5,6,7], [2,3,4,5,6], [3,4], [3,4], [2,3,4], [2,3], [2,3],
  [2,3], [2,3], [3], null, null, null, null, null, null, null, null, null, null, null, null,
  null, null, null,
]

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
  | `electronegativity_pauling`
  | `oxidation_states`
  | `metal`
  | `metalloid`
  | `nonmetal`
>

export const element_core: ReadonlyMap<ElementSymbol, ElementCore> = new Map(
  ELEM_SYMBOLS.map((symbol, idx) => [
    symbol,
    {
      symbol,
      number: idx + 1,
      name: NAMES[idx],
      category: CATEGORIES[Number(CATEGORY_IDS[idx])],
      atomic_mass: ATOMIC_MASSES[idx],
      atomic_radius: ATOMIC_RADII[idx],
      covalent_radius: COVALENT_RADII[idx],
      metallic_radius: METALLIC_RADII[idx] ?? undefined,
      electronegativity: ELECTRONEGATIVITIES[idx],
      electronegativity_pauling:
        idx in PAULING_DIFFERENCES ? PAULING_DIFFERENCES[idx] : ELECTRONEGATIVITIES[idx],
      oxidation_states: OXIDATION_STATES[idx]?.slice(),
      metal: METAL_FLAGS[idx] === `1`,
      metalloid: METALLOID_FLAGS[idx] === `1`,
      nonmetal: NONMETAL_FLAGS[idx] === `1`,
    },
  ]),
)

export const atomic_masses: ReadonlyMap<ElementSymbol, number> = new Map(
  ELEM_SYMBOLS.map((symbol, idx) => [symbol, ATOMIC_MASSES[idx]]),
)

// Elements by ascending atomic weight (ties by atomic number), for a binary-search lookup:
// a LAMMPS dump with a per-atom mass column resolves every atom of every frame, where a
// linear scan of all 118 elements cost 650 ns per atom
const by_mass = ATOMIC_MASSES.map((_mass, idx) => idx).toSorted(
  (idx_a, idx_b) => ATOMIC_MASSES[idx_a] - ATOMIC_MASSES[idx_b] || idx_a - idx_b,
)
const sorted_masses = Float64Array.from(by_mass, (idx) => ATOMIC_MASSES[idx])

// Element whose standard atomic weight lies within 0.5 u of `mass` (LAMMPS Masses sections and
// per-atom mass dump columns); null for coarse-grained beads and other non-element masses.
// Equidistant weights go to the lower atomic number.
export const element_for_mass = (mass: number): ElementSymbol | null => {
  if (!Number.isFinite(mass)) return null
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
  return Math.min(diff_below, diff_above) <= 0.5 ? ELEM_SYMBOLS[by_mass[best]] : null
}
