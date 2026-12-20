// What a TopologyOverlay draws over a structure: the atoms and bonds of coordination shells
// or rings at their true positions, cell boundaries crossed. Three-free.

import { plot_color } from '#lib/colors/index.ts'
import { type Vec3, create_frac_to_cart } from '#lib/math.ts'
import type { BondGraph } from '#lib/structure/bond-graph.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import { interpolateTurbo } from 'd3-scale-chromatic'
import type { Ring } from './rings.ts'
import { type Shells, shell_bonds } from './shells.ts'

export type TopologyOverlayData = {
  // Site and Cartesian position (Å, 3 per atom) of every drawn atom
  site_idxs: Int32Array
  positions: Float64Array
  // Element colors when absent
  atom_colors?: string[]
  // Atom index pairs at [2 * idx], [2 * idx + 1]
  bonds: Uint32Array
  bond_colors: string[]
  // Filled polygons, each through its atoms in walking order
  faces: { atoms: number[]; color: string }[]
}

// Shell `num` of `depth` along the turbo color scale, the center at its start
const shell_color = (num: number, depth: number): string =>
  interpolateTurbo(0.08 + (0.84 * num) / Math.max(depth, 1))
// A ring's color by its size, 3-rings first: the plot colors short of their brown and gray
export const ring_color = (size: number): string => plot_color((size - 3) % 8)

// Positions of nodes (site sites[idx] shifted by shifts[3 * idx..] lattice translations),
// moved rigidly so node 0, the unshifted center, lands on `anchor`
function node_positions(
  structure: AnyStructure,
  sites: ArrayLike<number>,
  shifts: ArrayLike<number>,
  anchor?: Readonly<Vec3>,
): Float64Array {
  const frac_to_cart =
    `lattice` in structure ? create_frac_to_cart(structure.lattice.matrix) : null
  const positions = new Float64Array(3 * sites.length)
  if (sites.length === 0) return positions
  const center = structure.sites[sites[0]].xyz
  const move = anchor ? anchor.map((coord, axis) => coord - center[axis]) : [0, 0, 0]
  for (let node = 0; node < sites.length; node++) {
    const { xyz } = structure.sites[sites[node]]
    const shift: Vec3 = [shifts[3 * node], shifts[3 * node + 1], shifts[3 * node + 2]]
    const offset = frac_to_cart && shift.some(Boolean) ? frac_to_cart(shift) : [0, 0, 0]
    for (let axis = 0; axis < 3; axis++)
      positions[3 * node + axis] = xyz[axis] + offset[axis] + move[axis]
  }
  return positions
}

// The shells of one site, atoms in shell order (so the first offsets[num + 1] atoms are the
// shells up to `num`) and colored by shell, each bond colored as its outer atom. `anchor` is
// where the center is drawn (Å), for a center picked on a periodic image or supercell copy;
// its own position by default.
export function shell_overlay(
  structure: AnyStructure,
  graph: BondGraph,
  shells: Shells,
  anchor?: Readonly<Vec3>,
): TopologyOverlayData {
  const depth = shells.offsets.length - 2
  const atom_colors: string[] = []
  for (let num = 0; num <= depth; num++) {
    const color = shell_color(num, depth)
    for (let node = shells.offsets[num]; node < shells.offsets[num + 1]; node++)
      atom_colors.push(color)
  }
  const bonds = shell_bonds(graph, shells)
  return {
    site_idxs: Int32Array.from(shells.sites),
    positions: node_positions(structure, shells.sites, shells.shifts, anchor),
    atom_colors,
    bonds,
    bond_colors: Array.from(
      { length: bonds.length / 2 },
      (_unused, idx) => atom_colors[bonds[2 * idx + 1]],
    ),
    faces: [],
  }
}

// The rings found at `site_idx` (see site_rings), each a filled polygon colored by its size
// around element-colored atoms, that site the first atom even when it has no ring. A bond
// shared between rings is drawn once, in the color of the smallest. `anchor` as for
// shell_overlay.
export function ring_overlay(
  structure: AnyStructure,
  site_idx: number,
  rings: readonly Ring[],
  anchor?: Readonly<Vec3>,
): TopologyOverlayData {
  // rings start at the site's node, which a folded site shares with its partners
  const center = rings[0]?.sites[0] ?? site_idx
  const atom_of = new Map([[`${center}:0,0,0`, 0]])
  const sites = [center]
  const shifts = [0, 0, 0]
  const bond_of = new Set<string>()
  const bonds: number[] = []
  const bond_colors: string[] = []
  const faces = rings.map((ring) => {
    const color = ring_color(ring.sites.length)
    const atoms = ring.sites.map((ring_site, idx) => {
      const key = `${ring_site}:${ring.shifts[idx]}`
      let atom = atom_of.get(key)
      if (atom === undefined) {
        atom = sites.length
        atom_of.set(key, atom)
        sites.push(ring_site)
        shifts.push(...ring.shifts[idx])
      }
      return atom
    })
    for (const [idx, atom] of atoms.entries()) {
      const next = atoms[(idx + 1) % atoms.length]
      const key = `${Math.min(atom, next)}-${Math.max(atom, next)}`
      if (bond_of.has(key)) continue
      bond_of.add(key)
      bonds.push(atom, next)
      bond_colors.push(color)
    }
    return { atoms, color }
  })
  return {
    site_idxs: Int32Array.from(sites),
    positions: node_positions(structure, sites, shifts, anchor),
    bonds: Uint32Array.from(bonds),
    bond_colors,
    faces,
  }
}
