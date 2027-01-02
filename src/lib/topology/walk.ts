// Breadth-first walks of the periodic bond graph, shared by the shell and ring analyses

import type { BondGraph } from '#lib/structure/bond-graph.ts'
import { graph_site_count } from '#lib/structure/bond-graph.ts'

// Node `idx` is site sites[idx] in the cell shifts[3 * idx..] lattice translations from the
// center's own. Shell `num` (the nodes `num` bonds from the center) is nodes
// [offsets[num], offsets[num + 1]); shell 0 is the center itself. A finite molecule runs out
// of atoms, leaving its outer shells empty.
export type Shells = { offsets: Uint32Array; sites: Uint32Array; shifts: Int32Array }
// Shells with each node's shell number and its index by packed key (see graph_walker). Grown
// `with_inward`, also the nodes one shell further in that each node bonds to, its next steps
// back to the center: a list from entry inward_first[node] on by inward_next[entry] until -1,
// each entry's node in inward_node.
export type Ball = Shells & {
  depths: Uint8Array
  index: Map<number, number>
  inward_first: Int32Array
  inward_next: Int32Array
  inward_node: Int32Array
}

// A walker whose keys hold every node within `max_steps` bonds of a center, and the
// difference of two nodes within max_steps / 2: no bond moves further than the graph's
// largest shift component. Its balls hold at most `max_nodes` nodes between them (~0.2 µs
// each): past that, a walk would block its thread for seconds and throws a RangeError instead.
export function graph_walker(graph: BondGraph, max_steps: number, max_nodes = 1_000_000) {
  const { offsets: slots, neighbors, shifts: bond_shifts } = graph
  let max_shift = 0
  for (const shift of bond_shifts) max_shift = Math.max(max_shift, Math.abs(shift))
  const reach = max_shift * max_steps
  const radix = 2 * reach + 1
  const n_sites = graph_site_count(graph)
  if (!Number.isSafeInteger(radix ** 3 * n_sites)) {
    throw new RangeError(`bond graph too large to walk ${max_steps} bonds deep`)
  }
  // A node (site, lattice shift) as one integer key
  const pack = (site_idx: number, shift_a: number, shift_b: number, shift_c: number): number =>
    (((shift_a + reach) * radix + shift_b + reach) * radix + shift_c + reach) * n_sites +
    site_idx
  // Index in `ball` of the node its node `node` reaches through graph slot `slot`, undefined
  // when that lies outside the ball
  const step = (
    { shifts, index }: Pick<Ball, `shifts` | `index`>,
    node: number,
    slot: number,
  ): number | undefined =>
    index.get(
      pack(
        neighbors[slot],
        shifts[3 * node] + bond_shifts[3 * slot],
        shifts[3 * node + 1] + bond_shifts[3 * slot + 1],
        shifts[3 * node + 2] + bond_shifts[3 * slot + 2],
      ),
    )
  let n_walked = 0
  const count_nodes = (n_new: number): void => {
    n_walked += n_new
    if (n_walked > max_nodes)
      throw new RangeError(`walk past ${max_nodes} atoms: lower the depth or ring size`)
  }
  // The ball of nodes within `depth` bonds of unshifted site `center`
  function grow(center: number, depth: number, with_inward = false): Ball {
    const sites = [center]
    const shifts = [0, 0, 0]
    const depths = [0]
    const inward_first = [-1]
    const inward_next: number[] = []
    const inward_node: number[] = []
    const offsets = new Uint32Array(depth + 2)
    offsets[1] = 1
    const index = new Map([[pack(center, 0, 0, 0), 0]])
    for (let num = 1; num <= depth; num++) {
      for (let node = offsets[num - 1]; node < offsets[num]; node++) {
        for (let slot = slots[sites[node]]; slot < slots[sites[node] + 1]; slot++) {
          const shift_a = shifts[3 * node] + bond_shifts[3 * slot]
          const shift_b = shifts[3 * node + 1] + bond_shifts[3 * slot + 1]
          const shift_c = shifts[3 * node + 2] + bond_shifts[3 * slot + 2]
          const key = pack(neighbors[slot], shift_a, shift_b, shift_c)
          let found = index.get(key)
          if (found === undefined) {
            count_nodes(1)
            found = sites.length
            index.set(key, found)
            sites.push(neighbors[slot])
            shifts.push(shift_a, shift_b, shift_c)
            depths.push(num)
            inward_first.push(-1)
          }
          if (!with_inward || depths[found] !== num) continue
          inward_next.push(inward_first[found])
          inward_first[found] = inward_node.length
          inward_node.push(node)
        }
      }
      offsets[num + 1] = sites.length
    }
    return {
      offsets,
      sites: Uint32Array.from(sites),
      shifts: Int32Array.from(shifts),
      depths: Uint8Array.from(depths),
      index,
      inward_first: Int32Array.from(inward_first),
      inward_next: Int32Array.from(inward_next),
      inward_node: Int32Array.from(inward_node),
    }
  }
  return { pack, step, grow, count_nodes }
}
