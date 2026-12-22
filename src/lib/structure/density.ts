// Worker-safe composition and density helpers. Kept outside the component barrel so
// trajectory parsing can extract density without loading Svelte components in a Web Worker.
import { AMU_PER_A3_TO_G_PER_CM3 } from '#lib/constants.ts'
import { element_core } from '#lib/element/core.ts'
import * as math from '#lib/math.ts'
import type { Vec3 } from '#lib/math.ts'
import type { ElementSymbol } from '#lib/element/types.ts'
import { display_idx } from '#lib/labels.ts'
import type { AnyStructure, Crystal } from './index.ts'
import { is_image_site, numeric_sites, site_count, snapshot_topologies } from './site.ts'

const topology_counts = new WeakMap<object, SpeciesCounts>()

// Standard atomic weights average over isotopes, these are nuclide masses (u)
const ISOTOPE_MASSES = { D: 2.014, T: 3.016 }
export type SpeciesCounts = Partial<
  Record<ElementSymbol | keyof typeof ISOTOPE_MASSES, number>
>

// Occupancy-weighted counts with D and T apart from H
export const count_species = (structure: AnyStructure): SpeciesCounts => {
  const columns = numeric_sites.get(structure)
  // Generated copies carry Site.provenance and therefore use the record-backed path.
  const topology = snapshot_topologies.get(structure)
  const cached = topology && topology_counts.get(topology)
  if (cached) return cached
  const counts: SpeciesCounts = {}
  if (columns) {
    for (let idx = 0; idx < columns.length; idx++) {
      const element = columns.element(idx)
      counts[element] = (counts[element] ?? 0) + 1
    }
    if (topology) topology_counts.set(topology, counts)
    return counts
  }
  for (const site of structure.sites) {
    if (is_image_site(site)) continue
    for (const { element, isotope, occu } of site.species) {
      const key = isotope ?? element
      counts[key] = (counts[key] ?? 0) + occu
    }
  }
  return counts
}

// Callers may edit composition counts; density can read the internal cache directly.
export const get_element_counts = (
  structure: AnyStructure,
): Partial<Record<ElementSymbol, number>> => {
  const { D: n_deuterium = 0, T: n_tritium = 0, ...counts } = count_species(structure)
  const n_heavy = n_deuterium + n_tritium
  return n_heavy ? { ...counts, H: (counts.H ?? 0) + n_heavy } : counts
}

// Reuse cached numeric topology counts without materializing trajectory sites.
export const get_density = (structure: Crystal): number => {
  let mass = 0
  const masses: Record<string, number> = ISOTOPE_MASSES
  for (const [symbol, count] of Object.entries(count_species(structure))) {
    const weight = masses[symbol] ?? element_core.get(symbol as ElementSymbol)?.atomic_mass
    if (weight !== undefined) mass += count * weight
  }
  return (AMU_PER_A3_TO_G_PER_CM3 * mass) / structure.lattice.volume
}

const masses_by_number = new Map(
  Array.from(element_core.values(), ({ number, atomic_mass }) => [number, atomic_mass]),
)

export function get_center_of_mass(structure: AnyStructure): Vec3 | null {
  let [sum_x, sum_y, sum_z, total_weight] = [0, 0, 0, 0]
  const columns = numeric_sites.get(structure)
  if (columns) {
    const { numbers, coordinates, stride } = columns
    for (let idx = 0; idx < numbers.length; idx++) {
      const weight = masses_by_number.get(numbers[idx])
      if (weight === undefined)
        throw new Error(`Invalid atomic number ${numbers[idx]} at site ${display_idx(idx)}`)
      const offset = idx * stride
      sum_x += weight * coordinates[offset]
      sum_y += weight * coordinates[offset + 1]
      sum_z += weight * coordinates[offset + 2]
      total_weight += weight
    }
  } else
    for (const { species, xyz } of structure.sites) {
      // a disordered site contributes every species, weighted by its occupancy
      for (const { element, occu } of species) {
        const weight = (element_core.get(element)?.atomic_mass ?? 1) * occu
        sum_x += weight * xyz[0]
        sum_y += weight * xyz[1]
        sum_z += weight * xyz[2]
        total_weight += weight
      }
    }
  // no sites, or only empty / zero-occupancy species: there is no center of mass
  if (!(total_weight > 0)) return null
  return [sum_x / total_weight, sum_y / total_weight, sum_z / total_weight]
}

// Vacuum is scanned in 64 fractional bins (~1.5% cell-edge resolution).
const OCCUPANCY_BINS = 64
export const VACUUM_GAP = 6 // Å; preserve ordinary interlayer gaps
const MIN_OCCUPIED_EXTENT = 1 // Å; floor for planar/linear arrangements
// Reused safely: this per-frame calculation never yields.
const occupancy = [0, 1, 2].map(() => new Uint8Array(OCCUPANCY_BINS))

// Sum circular empty runs above the threshold, anchored at an occupied bin.
const vacuum_fraction = (bins: Uint8Array, min_run: number): number => {
  const first_used = bins.findIndex(Boolean)
  if (first_used === -1) return 0
  let run = 0
  let empty_bins = 0
  for (let offset = 1; offset <= bins.length; offset++) {
    if (!bins[(first_used + offset) % bins.length]) run += 1
    else {
      if (run > min_run) empty_bins += run
      run = 0
    }
  }
  return empty_bins / bins.length
}

// Whether atoms at fractional `coords` leave an empty slab wider than VACUUM_GAP between
// lattice planes along any axis of `matrix`: a molecule, rod or slab in a vacuum box
export const has_vacuum_gap = (matrix: math.Matrix3x3, coords: Vec3[]): boolean =>
  math.cell_heights(matrix).some((height, axis) => {
    const sorted = coords
      .map((abc) => abc[axis] - Math.floor(abc[axis]))
      .toSorted((a, b) => a - b)
    const gaps = sorted.map((frac, idx) => (sorted[idx + 1] ?? sorted[0] + 1) - frac)
    return Math.max(...gaps) * height > VACUUM_GAP
  })

// Estimate decoration scale from occupied volume per real atom. Remove axis-aligned vacuum
// before taking the cube root; diagonal rods can still overestimate occupancy. A direct
// nearest-neighbor query costs substantially more per trajectory frame and tracks short bonds.
export function characteristic_atom_spacing(structure: AnyStructure): number {
  const columns = numeric_sites.get(structure)
  if (columns?.display_metrics) return columns.display_metrics.characteristic_atom_spacing
  const count = site_count(structure)
  if (!count) return MIN_OCCUPIED_EXTENT
  const lattice = `lattice` in structure ? structure.lattice : null
  if (lattice && !(lattice.volume > 0)) return MIN_OCCUPIED_EXTENT // singular cell

  // Exclude PBC images from both occupancy and atom count.
  let n_real = 0
  // Hand-built sites may lack valid abc; derive it lazily from rendered xyz.
  let to_frac: ((cart: Vec3) => Vec3) | undefined
  const mins = [Infinity, Infinity, Infinity]
  const maxs = [-Infinity, -Infinity, -Infinity]
  if (lattice) for (const bins of occupancy) bins.fill(0)
  const numeric_coords: Vec3 = [0, 0, 0]
  for (let idx = 0; idx < count; idx++) {
    const site = columns ? undefined : structure.sites[idx]
    if (is_image_site(site)) continue
    n_real += 1
    if (columns) {
      const offset = idx * columns.stride + (lattice ? 3 : 0)
      for (let axis = 0; axis < 3; axis++)
        numeric_coords[axis] = columns.coordinates[offset + axis]
    }
    let coords = site ? (lattice ? site.abc : site.xyz) : numeric_coords
    if (lattice && !coords?.every(Number.isFinite)) {
      if (columns)
        for (let axis = 0; axis < 3; axis++)
          numeric_coords[axis] = columns.coordinates[idx * columns.stride + axis]
      coords = (to_frac ??= math.create_cart_to_frac(lattice.matrix))(
        site ? site.xyz : numeric_coords,
      )
    }
    for (let axis = 0; axis < 3; axis++) {
      const coord = coords[axis]
      if (!lattice?.pbc[axis]) {
        // Molecule bounds ignore NaN coordinates, as coordinate comparisons do.
        if (!lattice && Number.isNaN(coord)) continue
        mins[axis] = Math.min(mins[axis], coord)
        maxs[axis] = Math.max(maxs[axis], coord)
        continue
      }
      // MD frames and unwrapped inputs carry coordinates outside [0, 1)
      const wrapped = coord - Math.floor(coord)
      occupancy[axis][Math.min(OCCUPANCY_BINS - 1, Math.floor(wrapped * OCCUPANCY_BINS))] = 1
    }
  }
  if (n_real === 0) return MIN_OCCUPIED_EXTENT

  // Molecules use Cartesian bounds directly; crystal bounds are fractional.
  const heights = lattice ? math.cell_heights(lattice.matrix) : [1, 1, 1]
  let occupied_volume = lattice?.volume ?? 1
  for (let axis = 0; axis < 3; axis++) {
    // Open boundaries cannot wrap distant atoms together, even outside the cell.
    if (!lattice?.pbc[axis]) {
      occupied_volume *= Math.max(maxs[axis] - mins[axis], MIN_OCCUPIED_EXTENT / heights[axis])
      continue
    }
    // Gaps below the threshold are the material's own interlayer spacing, part of the volume
    // each atom occupies, and must stay in
    const min_run = (VACUUM_GAP / heights[axis]) * OCCUPANCY_BINS
    const empty = vacuum_fraction(occupancy[axis], min_run)
    if (empty === 0) continue
    const filled = Math.max(1 - empty, MIN_OCCUPIED_EXTENT / heights[axis])
    occupied_volume *= Math.min(1, filled)
  }
  return Math.cbrt(occupied_volume / n_real)
}
