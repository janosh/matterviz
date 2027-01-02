// Coordination shells: the atoms of the periodic crystal at each bond distance from one
// site, found by a breadth-first walk of the bond graph through its cell boundaries. The
// shell sizes are the site's coordination sequence, whose first term is its coordination
// number and whose sum over ten shells (plus the site itself) is the topological density TD10.

import type { BondGraph } from '#lib/structure/bond-graph.ts'
import { graph_node, graph_site_count } from '#lib/structure/bond-graph.ts'
import { type Shells, graph_walker } from './walk.ts'

export type { Shells } from './walk.ts'
export const DEFAULT_SHELL_DEPTH = 10

const check_depth = (depth: number): void => {
  if (!Number.isInteger(depth) || depth < 1 || depth > 255) {
    throw new Error(`shell depth must be an integer from 1 to 255, got ${depth}`)
  }
}

// The shells of `site_idx` out to `depth` bonds. Throws a RangeError when they are too large
// for the thread they are walked on.
export function coordination_shells(
  graph: BondGraph,
  site_idx: number,
  depth = DEFAULT_SHELL_DEPTH,
): Shells {
  check_depth(depth)
  const ball = graph_walker(graph, depth).grow(graph_node(graph, site_idx), depth)
  return { offsets: ball.offsets, sites: ball.sites, shifts: ball.shifts }
}

// Shell sizes from the first shell on: the coordination sequence
export const shell_sizes = ({ offsets }: Shells): number[] =>
  Array.from(
    { length: offsets.length - 2 },
    (_unused, idx) => offsets[idx + 2] - offsets[idx + 1],
  )

// The coordination sequence of every site (or of `site_indices`, in their order) out to
// `depth` shells. Throws a RangeError when the walks together are too large for the thread
// they run on.
export function coordination_sequences(
  graph: BondGraph,
  depth = DEFAULT_SHELL_DEPTH,
  site_indices?: readonly number[],
): number[][] {
  check_depth(depth)
  // sequences are not drawn, so they may walk more than one ball of shells
  const { pack, count_nodes } = graph_walker(graph, depth, 5_000_000)
  const { offsets, neighbors, shifts } = graph
  const origin = pack(0, 0, 0, 0)
  // What following a slot adds to a node's key, less the node's own site
  const steps = Float64Array.from(
    neighbors,
    (site_idx, slot) =>
      pack(site_idx, shifts[3 * slot], shifts[3 * slot + 1], shifts[3 * slot + 2]) - origin,
  )
  // Keys of the nodes met in a linear-probing table at load <= 1/2 (-1 = empty). Counting alone
  // is 2-3x faster than growing balls, which keep every node's shifts.
  let table = new Float64Array(1024)
  let n_last = 0 // nodes of the previous walk
  const entry_of = (key: number): number => {
    const hash = Math.imul(key, 0x9e3779b1) ^ Math.imul(key / 2 ** 32, 0x85ebca6b)
    let entry = (hash ^ (hash >>> 15)) & (table.length - 1)
    while (table[entry] !== -1 && table[entry] !== key)
      entry = (entry + 1) & (table.length - 1)
    return entry
  }
  const centers =
    site_indices ?? Array.from({ length: graph_site_count(graph) }, (_unused, idx) => idx)
  return centers.map((center) => {
    const sites = [graph_node(graph, center)]
    const keys = [origin + sites[0]]
    // one grown for a far larger ball would take longer to clear than this walk does
    if (table.length > 16 * n_last) table = new Float64Array(1024)
    table.fill(-1)
    table[entry_of(keys[0])] = keys[0]
    let first = 0
    const sizes = Array.from({ length: depth }, () => {
      const end = keys.length
      for (let node = first; node < end; node++) {
        const cell = keys[node] - sites[node]
        for (let slot = offsets[sites[node]]; slot < offsets[sites[node] + 1]; slot++) {
          const key = cell + steps[slot]
          const entry = entry_of(key)
          if (table[entry] === key) continue
          table[entry] = key
          sites.push(neighbors[slot])
          if (2 * keys.push(key) < table.length) continue
          table = new Float64Array(2 * table.length).fill(-1)
          for (const met of keys) table[entry_of(met)] = met
        }
      }
      first = end
      count_nodes(keys.length - end)
      return keys.length - end
    })
    n_last = keys.length
    return sizes
  })
}

// Bonds between the nodes of `shells`, as node index pairs [2 * idx], [2 * idx + 1] with the
// lower index first
export function shell_bonds(graph: BondGraph, shells: Shells): Uint32Array {
  const { sites, shifts } = shells
  // a bond from the outermost shell may lead one step past it
  const walker = graph_walker(graph, shells.offsets.length - 1)
  const index = new Map<number, number>()
  for (const [node, site_idx] of sites.entries()) {
    index.set(
      walker.pack(site_idx, shifts[3 * node], shifts[3 * node + 1], shifts[3 * node + 2]),
      node,
    )
  }
  const pairs: number[] = []
  for (const [node, site_idx] of sites.entries()) {
    for (let slot = graph.offsets[site_idx]; slot < graph.offsets[site_idx + 1]; slot++) {
      const other = walker.step({ shifts, index }, node, slot)
      if (other !== undefined && other > node) pairs.push(node, other)
    }
  }
  return Uint32Array.from(pairs)
}
