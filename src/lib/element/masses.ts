// Standard atomic weights in u, indexed like ELEM_SYMBOLS (atomic number - 1): the one element
// property most compute code reads. Kept apart from the full table in data.ts, which holds
// 190 kB of descriptions, radii and spectra per import and so per worker bundle. A test holds
// these equal to that table.
import { ELEM_SYMBOLS, type ElementSymbol } from './types.ts'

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
