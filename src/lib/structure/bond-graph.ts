// The periodic bond graph as compressed adjacency: the one traversal structure shared by
// molecule unwrapping (pbc.ts) and the topology analyses (#lib/topology). Three-free and
// built from typed arrays, so it crosses a worker boundary without copies.

import { type BondData, bond_cell_shift, bond_site_1, bond_site_2 } from './bond-rendering.ts'
import { split_site_partners } from './partial-occupancy.ts'
import type { Site } from './index.ts'

// Neighbors of site `idx` occupy slots [offsets[idx], offsets[idx + 1]). Slot `slot` reaches
// site neighbors[slot] in the cell shifts[3 * slot..] lattice translations away from the
// center's own. Every bond is listed from both of its ends, and a bond from a site to its own
// periodic image twice from that site (the image ahead and the one behind).
// `node_of` is set when sites were folded into shared nodes (see atom_nodes): a folded site
// has no slots of its own, its node carries its bonds.
export type BondGraph = {
  offsets: Int32Array
  neighbors: Int32Array
  shifts: Int32Array
  node_of?: ArrayLike<number>
}

export const graph_site_count = (graph: BondGraph): number => graph.offsets.length - 1
// The sites that are nodes of the net, one per bonded atom: every site with a bond, which
// leaves out folded sites and the bridges contract_bridges removed
export const node_sites = ({ offsets }: BondGraph): number[] =>
  Array.from({ length: offsets.length - 1 }, (_unused, idx) => idx).filter(
    (site_idx) => offsets[site_idx + 1] > offsets[site_idx],
  )
// The node `site_idx` walks the graph as, throwing for an index outside the graph
export function graph_node(graph: BondGraph, site_idx: number): number {
  const n_sites = graph_site_count(graph)
  if (!Number.isInteger(site_idx) || site_idx < 0 || site_idx >= n_sites) {
    throw new Error(`site index ${site_idx} is outside the graph's ${n_sites} sites`)
  }
  return graph.node_of?.[site_idx] ?? site_idx
}

// Slots are collected per site as flat [neighbor, shift_a, shift_b, shift_c] runs, a neighbor
// image reached twice listed once
type SlotList = number[]
function add_slot(
  slots: SlotList,
  neighbor: number,
  shift: ArrayLike<number>,
  sign = 1,
): void {
  const [shift_a, shift_b, shift_c] = [sign * shift[0], sign * shift[1], sign * shift[2]]
  for (let idx = 0; idx < slots.length; idx += 4) {
    if (
      slots[idx] === neighbor &&
      slots[idx + 1] === shift_a &&
      slots[idx + 2] === shift_b &&
      slots[idx + 3] === shift_c
    )
      return
  }
  slots.push(neighbor, shift_a, shift_b, shift_c)
}
function pack_slots(site_slots: SlotList[], node_of?: ArrayLike<number>): BondGraph {
  const offsets = new Int32Array(site_slots.length + 1)
  for (const [site_idx, slots] of site_slots.entries())
    offsets[site_idx + 1] = offsets[site_idx] + slots.length / 4
  const neighbors = new Int32Array(offsets[site_slots.length])
  const shifts = new Int32Array(3 * neighbors.length)
  let slot = 0
  for (const slots of site_slots) {
    for (let idx = 0; idx < slots.length; idx += 4, slot++) {
      neighbors[slot] = slots[idx]
      for (let axis = 0; axis < 3; axis++) shifts[3 * slot + axis] = slots[idx + 1 + axis]
    }
  }
  return { offsets, neighbors, shifts, ...(node_of && { node_of }) }
}

// Adjacency of `n_sites` sites under `bonds`, each site's neighbors in bond order. `node_of`
// folds sites into one node (see atom_nodes): a bond then joins its ends' nodes. Zero-shift
// self-bonds are dropped, and a neighbor image reached by several bonds (repeated input, or
// bonds a fold makes coincide) is listed once.
export function bond_graph(
  bonds: BondData,
  n_sites: number,
  node_of?: ArrayLike<number>,
): BondGraph {
  const site_slots = Array.from({ length: n_sites }, (): SlotList => [])
  for (let bond_idx = 0; bond_idx < bonds.length; bond_idx++) {
    const site_1 = bond_site_1(bonds, bond_idx)
    const site_2 = bond_site_2(bonds, bond_idx)
    const [node_1, node_2] = node_of ? [node_of[site_1], node_of[site_2]] : [site_1, site_2]
    const shift = bond_cell_shift(bonds, bond_idx)?.map(Math.round) ?? [0, 0, 0]
    if (node_1 === node_2 && !shift.some(Boolean)) continue
    add_slot(site_slots[node_1], node_2, shift)
    add_slot(site_slots[node_2], node_1, shift, -1)
  }
  return pack_slots(site_slots, node_of)
}

// The net left when every bridge is replaced by one bond: a bridge is a run of two-bonded
// sites between two sites of three or more bonds, such as the O of Si-O-Si or the CN of a
// cyanide link. This turns a silicate into the Si net it is tabulated as. Chains, rings of
// only two-bonded sites and runs that end in a one-bonded site (Si-O-H) stay, and so does
// every site index: a bridge just loses its bonds. A run that returns to its own start (a
// loop hanging off one site) bonds that site to nothing and goes without a replacement.
export function contract_bridges(graph: BondGraph): BondGraph {
  const { offsets, neighbors, shifts } = graph
  const degree = (site_idx: number): number => offsets[site_idx + 1] - offsets[site_idx]
  // Where the run of two-bonded sites left through `slot` of site `start` (of three or more
  // bonds) ends, with the sites it passes and the lattice shift summed along it
  const run_end = (start: number, first_slot: number) => {
    let [prev, slot] = [start, first_slot]
    const [passed, shift] = [[] as number[], [...shifts.subarray(3 * slot, 3 * slot + 3)]]
    while (degree(neighbors[slot]) === 2) {
      const [site_idx, entered] = [neighbors[slot], slot]
      passed.push(site_idx)
      // on by the site's other bond, the one that does not lead back
      const first = offsets[site_idx]
      const leads_back =
        neighbors[first] === prev &&
        [0, 1, 2].every((axis) => shifts[3 * first + axis] === -shifts[3 * entered + axis])
      slot = leads_back ? first + 1 : first
      prev = site_idx
      for (let axis = 0; axis < 3; axis++) shift[axis] += shifts[3 * slot + axis]
    }
    return { end: neighbors[slot], passed, shift }
  }
  // Each run once from either end: its sites are bridges when both ends have three bonds or more
  const runs = Array.from({ length: graph_site_count(graph) }, (_unused, site_idx) =>
    degree(site_idx) > 2
      ? Array.from({ length: degree(site_idx) }, (_slot, nth) =>
          run_end(site_idx, offsets[site_idx] + nth),
        )
      : [],
  )
  const bridges = new Set(
    runs.flat().flatMap(({ end, passed }) => (degree(end) > 2 ? passed : [])),
  )
  const site_slots = runs.map((site_runs, site_idx) => {
    const slots: SlotList = []
    if (bridges.has(site_idx)) return slots
    for (let slot = offsets[site_idx]; slot < offsets[site_idx + 1]; slot++) {
      const run = site_runs[slot - offsets[site_idx]]
      if (!run || degree(run.end) <= 2)
        add_slot(slots, neighbors[slot], shifts.subarray(3 * slot))
      // a run back to the same image of its own start is a dangling loop, not a bond
      else if (run.end !== site_idx || run.shift.some(Boolean))
        add_slot(slots, run.end, run.shift)
    }
    return slots
  })
  return pack_slots(site_slots, graph.node_of)
}

// The node each site belongs to when split partial sites at one position are one atom, as
// the viewer draws them: every site of such a group maps to its first member, all others to
// themselves. Undefined when no site is split, the common case that needs no fold.
export function atom_nodes(sites: Site[]): Int32Array | undefined {
  const { groups } = split_site_partners(sites)
  if (!groups.size) return undefined
  const node_of = Int32Array.from(sites, (_site, site_idx) => site_idx)
  for (const [node, members] of groups) for (const member of members) node_of[member] = node
  return node_of
}
