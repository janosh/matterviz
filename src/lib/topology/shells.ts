// Coordination shells: the atoms of the periodic crystal at each bond distance from one
// site, found by a breadth-first walk of the bond graph through its cell boundaries. The
// shell sizes are the site's coordination sequence, whose first term is its coordination
// number and whose sum over ten shells (plus the site itself) is the topological density TD10.

import type { BondGraph } from '#lib/structure/bond-graph.ts'
import { graph_node, graph_site_count } from '#lib/structure/bond-graph.ts'
import { type Shells, graph_walker } from './walk.ts'

export type { Shells } from './walk.ts'
export const DEFAULT_SHELL_DEPTH = 10
// The ball nodes coordination_sequences may walk (~0.2 µs each): past them it would block
// its thread for seconds
const MAX_WALKED_NODES = 5_000_000

const check_depth = (depth: number): void => {
  if (!Number.isInteger(depth) || depth < 1 || depth > 255) {
    throw new Error(`shell depth must be an integer from 1 to 255, got ${depth}`)
  }
}

// The shells of `site_idx` out to `depth` bonds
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
// `depth` shells. Throws a RangeError when the walks are too large for the thread they run
// on, judged by the first.
export function coordination_sequences(
  graph: BondGraph,
  depth = DEFAULT_SHELL_DEPTH,
  site_indices?: readonly number[],
): number[][] {
  check_depth(depth)
  const walker = graph_walker(graph, depth)
  const centers =
    site_indices ?? Array.from({ length: graph_site_count(graph) }, (_unused, idx) => idx)
  return centers.map((site_idx, idx) => {
    const ball = walker.grow(graph_node(graph, site_idx), depth)
    if (idx === 0 && ball.sites.length * centers.length > MAX_WALKED_NODES) {
      throw new RangeError(`coordination sequences too large: lower depth or list fewer sites`)
    }
    return shell_sizes(ball)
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
