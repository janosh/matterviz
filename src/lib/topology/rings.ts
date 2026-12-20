// Ring finder: the primitive (shortest-path) rings of the periodic bond graph, i.e. closed
// bond paths with no shortcut, where no two ring atoms are closer through the graph than
// around the ring (Franzblau, Phys. Rev. B 44, 4925 (1991)). A ring with a shortcut is the sum
// of two smaller rings, so these are the rings of ring statistics in glasses and zeolites.

import type { Vec3 } from '#lib/math.ts'
import type { BondGraph } from '#lib/structure/bond-graph.ts'
import { graph_node, node_sites } from '#lib/structure/bond-graph.ts'
import { type Ball, graph_walker } from './walk.ts'

export const DEFAULT_MAX_RING_SIZE = 12
// The ball nodes one search may hold (~80 B and 1 to 3 µs of search each): past them it
// would block its thread for seconds
const MAX_BALL_NODES = 1_000_000

// A ring in walking order from the site it was found at (that site's node), which sits
// unshifted in sites[0].
// Node `idx` is site sites[idx] in the cell shifts[idx] lattice translations away.
export type Ring = { readonly sites: readonly number[]; readonly shifts: readonly Vec3[] }

export type RingStatistics = {
  // Per node of the net (see node_sites), the number of rings of each size through it
  // (size -> count)
  per_site: Map<number, Map<number, number>>
  // Rings of each size per cell, ascending by size (per molecule without a lattice)
  ring_counts: Map<number, number>
}

// Called with each ring found: its ball nodes in walking order from the center, node 0
type OnRing = (nodes: number[], ball: Ball) => void
// What is known of a graph's rings. A ring's size alone decides whether it is primitive, so
// raising the largest size searches only the sizes added.
type RingCache = {
  // The site (its node) last searched, the largest size searched and its rings up to each
  // size: upto[size] is the list before it where that size adds no ring, so a caller
  // comparing by identity sees no change
  rings?: { center: number; searched: number; upto: Ring[][] }
  // The whole graph's counts: the largest size counted and each node's rings by size
  counted: number
  per_site: Map<number, Map<number, number>>
}
const ring_caches = new WeakMap<BondGraph, RingCache>()

function check_max_size(max_size: number): void {
  if (!Number.isInteger(max_size) || max_size < 3 || max_size > 64) {
    throw new Error(`max ring size must be an integer from 3 to 64, got ${max_size}`)
  }
}

// Finds the rings of up to `max_size` atoms through each of `centers`, one at a time,
// sharing the balls walked between them
function ring_search(graph: BondGraph, max_size: number, centers: readonly number[]) {
  const { offsets: slots } = graph
  const half = Math.floor(max_size / 2)
  const error = `ring search too large: lower max_size or use a smaller cell`
  // Keys hold nodes within `half` bonds of a ring's first site and the differences of two
  // such nodes, which the shortcut lookup reads
  const { pack, step, grow } = graph_walker(graph, 2 * half, {
    max_nodes: MAX_BALL_NODES,
    error,
  })
  // Balls of radius `half` around unshifted sites, each both where that site's rings are
  // searched and, as the graph looks the same from every cell, the answer to every distance
  // from that site's images
  const balls = new Map<number, Ball>()
  const ball_of = (site_idx: number): Ball => {
    let ball = balls.get(site_idx)
    if (!ball) {
      ball = grow(site_idx, half, true)
      balls.set(site_idx, ball)
    }
    return ball
  }
  // Every center's ball first, as each ring site's is read and those are centers too: a
  // search too large is refused before it starts
  for (const center of centers) if (slots[center + 1] - slots[center] > 1) ball_of(center)

  // The rings of more than `above` atoms through `center`
  return (center: number, above: number, on_ring: OnRing): void => {
    if (slots[center + 1] - slots[center] < 2) return
    const ball = ball_of(center)
    const { sites, shifts, depths } = ball
    const { inward_first: head, inward_next: chain, inward_node: inner } = ball
    // Whether two nodes are fewer than `ring_dist` bonds apart
    const has_shortcut = (node_1: number, node_2: number, ring_dist: number): boolean => {
      const other = ball_of(sites[node_1])
      const found = other.index.get(
        pack(
          sites[node_2],
          shifts[3 * node_2] - shifts[3 * node_1],
          shifts[3 * node_2 + 1] - shifts[3 * node_1 + 1],
          shifts[3 * node_2 + 2] - shifts[3 * node_1 + 2],
        ),
      )
      return found !== undefined && other.depths[found] < ring_dist
    }

    // A ring through the center is two shortest paths to the node (even size) or bond (odd
    // size) across from it, sharing no other node. arm_1[level] and arm_2[level] hold each
    // path's node `level` bonds from the center, set at `top` by the caller; both are
    // extended inward one level at a time, dropping a branch as soon as a new node has a
    // shortcut to the other arm.
    const [arm_1, arm_2] = [Array<number>(half + 1), Array<number>(half + 1)]
    const descend = (level: number, top: number, size: number): void => {
      if (level === 1) {
        // out along arm 1, back along arm 2: its top node repeats arm 1's in an even ring
        const nodes = [0, ...arm_1.slice(1, top + 1)]
        for (let back = size % 2 ? top : top - 1; back >= 1; back--) nodes.push(arm_2[back])
        return on_ring(nodes, ball)
      }
      const next = level - 1
      for (let link_1 = head[arm_1[level]]; link_1 >= 0; link_1 = chain[link_1]) {
        const step_1 = inner[link_1]
        // nearest ring atoms first: they are the likeliest shortcut. An even ring's top node,
        // which both arms share, is never one: the shells already put it that far away
        let clear = true
        for (let other = level; other < size - top && clear; other++) {
          const ring_dist = Math.min(next + other, size - next - other)
          clear = !has_shortcut(step_1, arm_2[other], ring_dist)
        }
        if (!clear) continue
        arm_1[next] = step_1
        for (let link_2 = head[arm_2[level]]; link_2 >= 0; link_2 = chain[link_2]) {
          const step_2 = inner[link_2]
          // an even ring's first inward pair is counted once, lower node on arm 1
          if (step_2 === step_1 || (level === top && size % 2 === 0 && step_2 < step_1))
            continue
          clear = true
          for (let other = next; other < size - top && clear; other++) {
            const ring_dist = Math.min(next + other, size - next - other)
            clear = !has_shortcut(step_2, arm_1[other], ring_dist)
          }
          if (!clear) continue
          arm_2[next] = step_2
          descend(next, top, size)
        }
      }
    }

    // from the first shell whose rings (of 2 * top or 2 * top + 1 atoms) are new to the last
    // one in reach
    const first = ball.offsets[Math.floor((above + 1) / 2)]
    for (let node = first; node < ball.offsets[half + 1]; node++) {
      const top = depths[node]
      arm_1[top] = node
      arm_2[top] = node
      // even ring: `node` lies across from the center
      if (top > 1 && 2 * top > above) descend(top, top, 2 * top)
      if (2 * top + 1 > max_size) continue
      // odd ring: the bond from `node` to a later node of its shell lies across from the center
      for (let slot = slots[sites[node]]; slot < slots[sites[node] + 1]; slot++) {
        const peer = step(ball, node, slot)
        if (peer === undefined || peer <= node || depths[peer] !== top) continue
        arm_2[top] = peer
        descend(top, top, 2 * top + 1)
      }
    }
  }
}

function ring_cache(graph: BondGraph): RingCache {
  let cache = ring_caches.get(graph)
  if (!cache) {
    const per_site = new Map(
      node_sites(graph).map((site_idx) => [site_idx, new Map<number, number>()]),
    )
    cache = { counted: 2, per_site }
    ring_caches.set(graph, cache)
  }
  return cache
}

// Every primitive ring of up to `max_size` atoms through `site_idx` (through its node, for a
// folded site), smallest first. Kept with the graph: do not edit the list.
export function site_rings(
  graph: BondGraph,
  site_idx: number,
  max_size = DEFAULT_MAX_RING_SIZE,
): readonly Ring[] {
  check_max_size(max_size)
  const cache = ring_cache(graph)
  const center = graph_node(graph, site_idx)
  if (cache.rings?.center !== center) cache.rings = { center, searched: 2, upto: [[], [], []] }
  const found = cache.rings
  if (max_size > found.searched) {
    const by_size: Ring[][] = []
    ring_search(graph, max_size, [center])(
      center,
      found.searched,
      (nodes, { sites, shifts }) =>
        (by_size[nodes.length] ??= []).push({
          sites: nodes.map((node) => sites[node]),
          shifts: nodes.map((node): Vec3 => [
            shifts[3 * node],
            shifts[3 * node + 1],
            shifts[3 * node + 2],
          ]),
        }),
    )
    for (let size = found.searched + 1; size <= max_size; size++) {
      const smaller = found.upto[size - 1]
      found.upto[size] = by_size[size] ? [...smaller, ...by_size[size]] : smaller
    }
    found.searched = max_size
  }
  return found.upto[max_size]
}

// Ring counts of the whole graph. A ring of `size` atoms is found once from each of them, so
// the per-site counts of a size add up to `size` times the rings per cell.
export function ring_statistics(
  graph: BondGraph,
  max_size = DEFAULT_MAX_RING_SIZE,
): RingStatistics {
  check_max_size(max_size)
  const cache = ring_cache(graph)
  if (max_size > cache.counted) {
    const search = ring_search(graph, max_size, [...cache.per_site.keys()])
    for (const [site_idx, counts] of cache.per_site) {
      search(site_idx, cache.counted, ({ length: size }) =>
        counts.set(size, (counts.get(size) ?? 0) + 1),
      )
    }
    cache.counted = max_size
  }
  const totals = new Map<number, number>()
  const per_site = new Map<number, Map<number, number>>()
  for (const [site_idx, counts] of cache.per_site) {
    const upto = new Map([...counts].filter(([size]) => size <= max_size))
    per_site.set(site_idx, upto)
    for (const [size, count] of upto) totals.set(size, (totals.get(size) ?? 0) + count)
  }
  const ring_counts = new Map(
    [...totals]
      .toSorted(([size_1], [size_2]) => size_1 - size_2)
      .map(([size, total]) => [size, total / size]),
  )
  return { per_site, ring_counts }
}
