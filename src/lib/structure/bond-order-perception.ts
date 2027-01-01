// Bond-order perception adapted from jensengroup/xyz2mol (MIT,
// Kim & Kim, Bull. Korean Chem. Soc. 2015, 36, 1769). Clean-room TS port.
import { add, cross_3d, dot, scale, subtract, type Vec2, type Vec3 } from '#lib/math.ts'
import type {
  AnyStructure,
  BondOrder,
  BondPair,
  Site,
  StructureBond,
} from '#lib/structure/index.ts'
import {
  type BondingOptions,
  type BondingStrategy,
  canonicalize_bond_target,
  compute_bonds,
  get_majority_element,
  rendered_bond_key_for,
} from './bonding.ts'
import { without_image_sites } from './site.ts'

export type PerceptionOptions = { total_charge?: number; max_atoms?: number }

export type PerceivedBond = BondPair & {
  bond_order: BondOrder
  perceived: boolean
  aromatic_ring?: number
  kekule_order?: BondOrder
}

const primary_element = (site: Site): string => get_majority_element(site) ?? ``

// xyz2mol atomic_valence. Valence combinations are re-sorted by total
// valence sum so the least-saturated solution is tried first.
// oxfmt-ignore
const ATOMIC_VALENCE: Record<string, number[]> = {
  H: [1], B: [3, 4], C: [4], N: [3, 4], O: [2, 1, 3], F: [1], Si: [4], P: [5, 3],
  S: [6, 3, 2], Cl: [1], Se: [6, 3, 2], Br: [1], Te: [6, 3, 2], I: [1],
}

// xyz2mol atomic_valence_electrons (group valence-electron count).
// oxfmt-ignore
const VALENCE_ELECTRONS: Record<string, number> = {
  H: 1, B: 3, C: 4, N: 5, O: 6, F: 7, Si: 4, P: 5, S: 6, Cl: 7, Se: 6, Br: 7, Te: 6, I: 7,
}

// xyz2mol get_atomic_charge: formal charge from the atom's actual bond
// valence. H/B use (group-1-like) special forms; hypervalent P(V) and
// S/Se/Te(VI) are treated as neutral; everything else is group - 8 + valence.
function formal_charge(symbol: string, bond_valence: number): number {
  if (symbol === `H`) return 1 - bond_valence
  if (symbol === `B`) return 3 - bond_valence
  if (symbol === `P` && bond_valence === 5) return 0
  if ([`S`, `Se`, `Te`].includes(symbol) && bond_valence === 6) return 0
  return VALENCE_ELECTRONS[symbol] - 8 + bond_valence
}

const is_main_group = (symbol: string): boolean => symbol in ATOMIC_VALENCE

// Per-fragment cap on valence combinations x (atoms + bonds), one matching attempt per
// combination: S8 (3^8) fits, an S20 chain (3^20) or 12 N in 3000 atoms (2^12 x 6000) does not
const MAX_PERCEPTION_WORK = 20_000_000

// Neighbor list per atom of an undirected bond graph
function adjacency_lists(n_atoms: number, edges: Vec2[]): number[][] {
  const adjacency = Array.from({ length: n_atoms }, () => [] as number[])
  for (const [atom_idx_1, atom_idx_2] of edges) {
    adjacency[atom_idx_1].push(atom_idx_2)
    adjacency[atom_idx_2].push(atom_idx_1)
  }
  return adjacency
}

// Edges are bounds-checked by perceive_bond_orders before reaching here.
function split_fragments(n_atoms: number, edges: Vec2[]): number[][] {
  const adjacency = adjacency_lists(n_atoms, edges)
  const seen = new Set<number>()
  const fragments: number[][] = []
  for (let start = 0; start < n_atoms; start++) {
    if (seen.has(start)) continue
    const stack = [start]
    const frag: number[] = []
    seen.add(start)
    while (stack.length > 0) {
      const node = stack.pop()
      if (node === undefined) break
      frag.push(node)
      for (const neighbor of adjacency[node]) {
        if (seen.has(neighbor)) continue
        seen.add(neighbor)
        stack.push(neighbor)
      }
    }
    fragments.push(frag)
  }
  return fragments
}

type Edge = { from: number; to: number; bond: BondPair }

// One target valence per atom, lowest total valence first (xyz2mol prefers the
// least-saturated solution). Only atoms with a choice are enumerated.
function* valence_combinations(valence_lists: number[][]): Generator<number[]> {
  const choice_atoms = valence_lists.flatMap((list, atom_idx) =>
    list.length > 1 ? [atom_idx] : [],
  )
  const combos: { sum: number; picks: number[] }[] = []
  const picks: number[] = Array.from({ length: choice_atoms.length }, () => 0)
  const rec = (pos: number, sum: number) => {
    if (pos === choice_atoms.length) {
      combos.push({ sum, picks: picks.slice() })
      return
    }
    for (const valence of valence_lists[choice_atoms[pos]]) {
      picks[pos] = valence
      rec(pos + 1, sum + valence)
    }
  }
  rec(0, 0)
  combos.sort((left_combo, right_combo) => left_combo.sum - right_combo.sum)
  const target = valence_lists.map((list) => list[0])
  for (const combo of combos) {
    for (const [pos, atom_idx] of choice_atoms.entries()) target[atom_idx] = combo.picks[pos]
    yield target
  }
}

// Edmonds' blossom algorithm: grow the partial matching `mate` (-1 = unmatched) into a perfect
// one, false once a vertex has no augmenting path (it never gets one later)
function complete_perfect_matching(adjacency: number[][], mate: Int32Array): boolean {
  const n_vertices = adjacency.length
  const parent = new Int32Array(n_vertices)
  const base = new Int32Array(n_vertices)
  const in_queue = new Uint8Array(n_vertices)
  const in_blossom = new Uint8Array(n_vertices)
  const on_path = new Uint8Array(n_vertices)
  const queue: number[] = []
  const lowest_common_base = (vertex_a: number, vertex_b: number): number => {
    on_path.fill(0)
    for (let vertex = vertex_a; ; vertex = parent[mate[vertex]]) {
      vertex = base[vertex]
      on_path[vertex] = 1
      if (mate[vertex] === -1) break
    }
    for (let vertex = vertex_b; ; vertex = parent[mate[vertex]]) {
      vertex = base[vertex]
      if (on_path[vertex]) return vertex
    }
  }
  const mark_blossom = (start: number, blossom_base: number, child: number): void => {
    for (let vertex = start, next_child = child; base[vertex] !== blossom_base;) {
      in_blossom[base[vertex]] = 1
      in_blossom[base[mate[vertex]]] = 1
      parent[vertex] = next_child
      next_child = mate[vertex]
      vertex = parent[mate[vertex]]
    }
  }
  // End of an augmenting path from `root`, or -1 when there is none
  const find_augmenting_path = (root: number): number => {
    parent.fill(-1)
    in_queue.fill(0)
    for (let vertex = 0; vertex < n_vertices; vertex++) base[vertex] = vertex
    queue.length = 0
    queue.push(root)
    in_queue[root] = 1
    // the array iterator re-reads the length, so vertices queued meanwhile are visited too
    for (const vertex of queue) {
      for (const neighbor of adjacency[vertex]) {
        if (base[vertex] === base[neighbor] || mate[vertex] === neighbor) continue
        if (neighbor === root || (mate[neighbor] !== -1 && parent[mate[neighbor]] !== -1)) {
          const blossom_base = lowest_common_base(vertex, neighbor)
          in_blossom.fill(0)
          mark_blossom(vertex, blossom_base, neighbor)
          mark_blossom(neighbor, blossom_base, vertex)
          for (let member = 0; member < n_vertices; member++) {
            if (!in_blossom[base[member]]) continue
            base[member] = blossom_base
            if (!in_queue[member]) {
              in_queue[member] = 1
              queue.push(member)
            }
          }
        } else if (parent[neighbor] === -1) {
          parent[neighbor] = vertex
          if (mate[neighbor] === -1) return neighbor
          in_queue[mate[neighbor]] = 1
          queue.push(mate[neighbor])
        }
      }
    }
    return -1
  }
  for (let root = 0; root < n_vertices; root++) {
    if (mate[root] !== -1) continue
    let end = find_augmenting_path(root)
    if (end === -1) return false
    while (end !== -1) {
      const previous = parent[end]
      const next_end = mate[previous]
      mate[end] = previous
      mate[previous] = end
      end = next_end
    }
  }
  return true
}

// Bond order per edge so every atom ends exactly at its target valence, or null. Each atom's
// deficit over all-single bonds is one vertex per missing unit; a perfect matching of those
// copies across bonds raises one order per matched pair. A matching putting 3 raises on one
// bond is rejected, which can only miss an assignment when two adjacent atoms both lack 3+
// (S/Se/Te/P at high valence), never for C/N/O.
function assign_bond_orders(edges: Edge[], target_valence: number[]): number[] | null {
  const n_atoms = target_valence.length
  const deficit = target_valence.slice()
  // a self-bond (to the atom's own periodic image) spends two valence units (its +S and -S
  // images) and is never raised
  for (const { from, to: target } of edges) {
    deficit[from]--
    deficit[target]--
  }
  const first_copy = new Int32Array(n_atoms + 1)
  const atom_of_copy: number[] = []
  for (let atom_idx = 0; atom_idx < n_atoms; atom_idx++) {
    if (deficit[atom_idx] < 0) return null
    for (let unit = 0; unit < deficit[atom_idx]; unit++) atom_of_copy.push(atom_idx)
    first_copy[atom_idx + 1] = atom_of_copy.length
  }
  const n_copies = atom_of_copy.length
  const orders = Array.from({ length: edges.length }, () => 1)
  if (n_copies === 0) return orders
  if (n_copies % 2 === 1) return null
  const pair_key = (atom_1: number, atom_2: number): number =>
    Math.min(atom_1, atom_2) * n_atoms + Math.max(atom_1, atom_2)
  const adjacency = Array.from({ length: n_copies }, () => [] as number[])
  // raisable bonds by the atom pair they join (periodic images can bond one pair twice)
  const edges_by_pair = new Map<number, number[]>()
  for (const [edge_idx, { from, to: target }] of edges.entries()) {
    if (from === target || !deficit[from] || !deficit[target]) continue
    const pair = pair_key(from, target)
    const pair_edges = edges_by_pair.get(pair)
    if (pair_edges) {
      pair_edges.push(edge_idx)
      continue
    }
    edges_by_pair.set(pair, [edge_idx])
    for (let copy_1 = first_copy[from]; copy_1 < first_copy[from + 1]; copy_1++) {
      for (let copy_2 = first_copy[target]; copy_2 < first_copy[target + 1]; copy_2++) {
        adjacency[copy_1].push(copy_2)
        adjacency[copy_2].push(copy_1)
      }
    }
  }
  const mate = new Int32Array(n_copies).fill(-1)
  // greedy start, most constrained copies first, leaves few vertices to augment
  const by_degree = Array.from({ length: n_copies }, (_, copy) => copy).toSorted(
    (copy_a, copy_b) => adjacency[copy_a].length - adjacency[copy_b].length,
  )
  for (const copy of by_degree) {
    if (mate[copy] !== -1) continue
    const partner = adjacency[copy].find((neighbor) => mate[neighbor] === -1)
    if (partner !== undefined) [mate[copy], mate[partner]] = [partner, copy]
  }
  if (!complete_perfect_matching(adjacency, mate)) return null
  for (let copy = 0; copy < n_copies; copy++) {
    const partner = mate[copy]
    if (partner < copy) continue
    const pair = pair_key(atom_of_copy[copy], atom_of_copy[partner])
    const edge_idx = edges_by_pair.get(pair)?.find((idx) => orders[idx] < 3)
    if (edge_idx === undefined) return null // three raises on one bond
    orders[edge_idx]++
  }
  return orders
}

// Shortest cycle through each bond (up to MAX_RING_SIZE atoms) deduplicated by vertex set, so
// every small ring of a fused system is found. Edges must not be self-bonds.
const MAX_RING_SIZE = 8
function find_rings(n_atoms: number, edges: Vec2[]): number[][] {
  const adjacency = adjacency_lists(n_atoms, edges)
  const parent = new Int32Array(n_atoms)
  const depth = new Int32Array(n_atoms)
  const visit_stamp = new Int32Array(n_atoms)
  const rings = new Map<string, number[]>()
  let stamp = 0
  for (const [start, goal] of edges) {
    // BFS from start to goal without using the start-goal bond itself
    stamp++
    visit_stamp[start] = stamp
    parent[start] = -1
    depth[start] = 0
    const queue = [start]
    let found = false
    for (let head = 0; head < queue.length && !found; head++) {
      const atom_idx = queue[head]
      if (depth[atom_idx] >= MAX_RING_SIZE - 1) break
      for (const neighbor of adjacency[atom_idx]) {
        if (atom_idx === start && neighbor === goal) continue
        if (visit_stamp[neighbor] === stamp) continue
        visit_stamp[neighbor] = stamp
        parent[neighbor] = atom_idx
        depth[neighbor] = depth[atom_idx] + 1
        if (neighbor === goal) {
          found = true
          break
        }
        queue.push(neighbor)
      }
    }
    if (!found) continue
    const ring: number[] = []
    for (let atom_idx = goal; atom_idx !== -1; atom_idx = parent[atom_idx]) ring.push(atom_idx)
    if (ring.length < 3) continue
    const key = ring.toSorted((idx_a, idx_b) => idx_a - idx_b).join(`,`)
    if (!rings.has(key)) rings.set(key, ring)
  }
  return [...rings.values()]
}

// Whether the bonds around `ring` close on themselves (a chain through a periodic cell ends one
// lattice vector on) and every atom lies within 0.2 Å of the ring's mean plane, which uses all
// atoms so the answer doesn't depend on their order. Benzene at 600 K strays 0.15 Å, a chair
// 0.25 Å. Positions follow the bonds: a ring torn across a cell face has atoms on both sides.
function ring_is_planar(ring: number[], edges: Edge[], incident: number[][]): boolean {
  let position: Vec3 = [0, 0, 0]
  const xyzs = ring.map((atom_idx, idx) => {
    const start = position
    const next_idx = ring[(idx + 1) % ring.length]
    for (const edge_idx of incident[atom_idx]) {
      const { from, to: target, bond } = edges[edge_idx]
      if ((from === atom_idx ? target : from) !== next_idx) continue
      const step = subtract(bond.pos_2, bond.pos_1)
      position = from === atom_idx ? add(start, step) : subtract(start, step)
      break
    }
    return start
  })
  if (Math.hypot(...position) > 1e-3) return false
  const centroid = scale(add(...xyzs), 1 / ring.length)
  const points = xyzs.map((xyz) => subtract(xyz, centroid))
  const normal = add(
    ...points.map((point, idx) => cross_3d(point, points[(idx + 1) % points.length])),
  )
  const len = Math.hypot(...normal)
  return len > 1e-6 && points.every((point) => Math.abs(dot(point, normal)) < 0.2 * len)
}

// Elements that can sit in an aromatic ring contributing a p-orbital to
// the conjugated π system (C, N, O, S). Other ring members disqualify.
const SP2_OK = new Set([`C`, `N`, `O`, `S`])

// First valence-consistent bond orders per formal charge, least saturated first. Charge mostly
// rises with valence, so the search stops at charge >= `stop_charge` (a heuristic: S is +1 at
// valence 3 but neutral at 6).
function fragment_solutions(
  symbols: string[],
  local_edges: Edge[],
  valence_lists: number[][],
  stop_charge: number,
): Map<number, number[]> {
  const solutions = new Map<number, number[]>()
  for (const target of valence_combinations(valence_lists)) {
    const orders = assign_bond_orders(local_edges, target)
    if (!orders) continue
    let charge = 0
    for (const [local_atom_idx, symbol] of symbols.entries()) {
      charge += formal_charge(symbol, target[local_atom_idx])
    }
    if (!solutions.has(charge)) solutions.set(charge, orders)
    if (charge >= stop_charge) break
  }
  return solutions
}

// One formal charge per fragment summing to `total_charge` (the whole structure's: a salt such
// as CO3 + CO2 at -2 has no fragment matching it alone), fewest charged fragments first, then
// least total |charge|. Null when out of reach.
function distribute_charge(
  charges_per_fragment: number[][],
  total_charge: number,
): number[] | null {
  // cheapest pick chain reaching each partial charge sum, extended one fragment at a time
  type Pick = { cost: number; charge: number; prev?: Pick }
  let layer = new Map<number, Pick>([[0, { cost: 0, charge: 0 }]])
  for (const charges of charges_per_fragment) {
    const next = new Map<number, Pick>()
    for (const [sum, prev] of layer) {
      for (const charge of charges) {
        const cost = prev.cost + (charge && 1_000_000 + Math.abs(charge))
        const existing = next.get(sum + charge)
        if (!existing || cost < existing.cost) next.set(sum + charge, { cost, charge, prev })
      }
    }
    layer = next
  }
  const picks: number[] = []
  for (let pick = layer.get(total_charge); pick?.prev; pick = pick.prev)
    picks.push(pick.charge)
  return layer.has(total_charge) ? picks.toReversed() : null
}

// xyz2mol AC->BO core (main-group), per connected fragment. Fragments with a non-main-group
// atom, over max_atoms or the work cap, or unsolvable at their charge stay single + unperceived.
export function perceive_bond_orders(
  sites: Site[],
  bonds: readonly BondPair[],
  opts: PerceptionOptions = {},
): PerceivedBond[] {
  const max_atoms = opts.max_atoms ?? 5000
  const edges: Edge[] = []
  const result = new Map<BondPair, PerceivedBond>()
  const in_range = (site_idx: number): boolean => site_idx >= 0 && site_idx < sites.length
  for (const bond of bonds) {
    result.set(bond, { ...bond, bond_order: 1, perceived: false })
    if (!in_range(bond.site_idx_1) || !in_range(bond.site_idx_2)) continue
    edges.push({ from: bond.site_idx_1, to: bond.site_idx_2, bond })
  }

  const frags = split_fragments(
    sites.length,
    edges.map(({ from, to }) => [from, to] as Vec2),
  )
  // Every edge joins two atoms of one fragment: bucket edges by fragment and renumber their
  // endpoints to fragment-local indices in one pass over the edges
  const frag_of_atom = new Int32Array(sites.length)
  const local_idx_of = new Int32Array(sites.length)
  for (const [frag_idx, frag] of frags.entries()) {
    for (const [local_idx, site_idx] of frag.entries()) {
      frag_of_atom[site_idx] = frag_idx
      local_idx_of[site_idx] = local_idx
    }
  }
  const edges_by_frag: Edge[][] = frags.map(() => [])
  for (const { from, to: target, bond } of edges) {
    edges_by_frag[frag_of_atom[from]].push({
      from: local_idx_of[from],
      to: local_idx_of[target],
      bond,
    })
  }
  const total_charge = opts.total_charge ?? 0

  const stop_charge = Math.max(0, total_charge)
  const solved_frags = frags.flatMap((frag, frag_idx) => {
    const local_edges = edges_by_frag[frag_idx]
    if (local_edges.length === 0 || frag.length > max_atoms) return []
    const symbols = frag.map((atom_idx) => primary_element(sites[atom_idx]))
    if (!symbols.every(is_main_group)) return []
    const valence_lists = symbols.map((symbol) => ATOMIC_VALENCE[symbol])
    const combo_count = valence_lists.reduce((product, list) => product * list.length, 1)
    if (combo_count * (frag.length + local_edges.length) > MAX_PERCEPTION_WORK) {
      // Console, no WarnFn here: silently drawing benzene as all-single bonds is wrong data
      console.warn(
        `Bond-order perception skipped fragment ${frag_idx} (${frag.length} atoms, ` +
          `${local_edges.length} bonds): ${combo_count} valence combinations x ` +
          `${frag.length + local_edges.length} atoms+bonds exceed the ` +
          `${MAX_PERCEPTION_WORK} work cap, so its bonds stay single-order and unperceived`,
      )
      return []
    }
    const solutions = fragment_solutions(symbols, local_edges, valence_lists, stop_charge)
    return [{ frag, local_edges, solutions }]
  })
  // The total is only enforceable when every bonded fragment is a candidate, else (or when
  // it is out of reach) each fragment is taken neutral
  const n_bonded_frags = edges_by_frag.filter((frag_edges) => frag_edges.length > 0).length
  const fragment_charges = solved_frags.map(({ solutions }) => [...solutions.keys()])
  const charges =
    (solved_frags.length === n_bonded_frags
      ? distribute_charge(fragment_charges, total_charge)
      : null) ?? solved_frags.map(() => 0)

  let ring_id = 0
  for (const [solved_idx, { frag, local_edges, solutions }] of solved_frags.entries()) {
    const orders = solutions.get(charges[solved_idx])
    if (!orders) continue
    local_edges.forEach((edge, edge_idx) => {
      const solved_order = orders[edge_idx]
      const order: BondOrder = solved_order >= 3 ? 3 : solved_order === 2 ? 2 : 1
      result.set(edge.bond, { ...edge.bond, bond_order: order, perceived: true })
    })

    // Hückel aromatic post-pass, retaining Kekulé orders for display toggles.
    const incident = frag.map(() => [] as number[])
    for (const [edge_idx, { from, to: target }] of local_edges.entries()) {
      incident[from].push(edge_idx)
      if (target !== from) incident[target].push(edge_idx)
    }
    // only sp2-capable atoms can be ring members
    const is_sp2 = (local_atom_idx: number) =>
      SP2_OK.has(primary_element(sites[frag[local_atom_idx]]))
    const ring_bonds = local_edges.flatMap(({ from, to: target }): Vec2[] =>
      from !== target && is_sp2(from) && is_sp2(target) ? [[from, target]] : [],
    )
    const rings = find_rings(frag.length, ring_bonds)
    // Edges inside some ring: a fused ring's junction carbon gets its pi electron from the
    // neighbouring ring's double bond, but an exocyclic C=O or C=CH2 (quinones) gives none
    const ring_sets = rings.map((ring) => new Set(ring))
    const in_any_ring = local_edges.map(({ from, to: target }) =>
      ring_sets.some((members) => members.has(from) && members.has(target)),
    )
    for (const ring of rings) {
      if (!ring_is_planar(ring, local_edges, incident)) continue
      const ring_set = new Set(ring)
      const ring_edge_idxs = new Set<number>()
      for (const atom_idx of ring) {
        for (const edge_idx of incident[atom_idx]) {
          const { from, to: target } = local_edges[edge_idx]
          if (ring_set.has(from) && ring_set.has(target)) ring_edge_idxs.add(edge_idx)
        }
      }
      const has_non_ring_neighbor = (atom_idx: number): boolean =>
        incident[atom_idx].some((edge_idx) => {
          const { from, to: target } = local_edges[edge_idx]
          return !ring_set.has(from === atom_idx ? target : from)
        })
      const pi_by_atom = ring.map((atom_idx) => {
        const element = primary_element(sites[frag[atom_idx]])
        const multiples = incident[atom_idx].filter((edge_idx) => orders[edge_idx] > 1)
        if (multiples.some((edge_idx) => in_any_ring[edge_idx])) return 1
        if (multiples.length > 0) return 0 // C=O and S=O keep their electrons out of the ring
        if (element === `N` || element === `O` || element === `S`) return 2
        return Number(element === `C` && !has_non_ring_neighbor(atom_idx))
      })
      const pi_electrons = pi_by_atom.reduce((sum, val) => sum + val, 0)
      if (
        pi_by_atom.every((val) => val > 0) &&
        pi_electrons >= 2 &&
        (pi_electrons - 2) % 4 === 0
      ) {
        const this_ring = ring_id++
        for (const edge_idx of ring_edge_idxs) {
          const { bond } = local_edges[edge_idx]
          const prev = result.get(bond)
          if (prev === undefined) throw new Error(`Missing perceived bond`)
          result.set(bond, {
            ...prev,
            bond_order: `aromatic`,
            aromatic_ring: this_ring,
            kekule_order: prev.kekule_order ?? (prev.bond_order === 1 ? 1 : 2),
            perceived: true,
          })
        }
      }
    }
  }
  return bonds.map((bond) => {
    const perceived = result.get(bond)
    if (perceived === undefined) throw new Error(`Missing perceived bond`)
    return perceived
  })
}

// Orders of the `bonds` drawn between a structure's sites and image copies. A crystal's are
// perceived on its periodic bonds: the drawn ones stop at the cell faces, and the pieces of a
// molecule cut there would be perceived as molecules of their own.
export function perceive_drawn_bonds(
  structure: AnyStructure,
  bonds: readonly BondPair[],
  strategy: BondingStrategy,
  options: BondingOptions,
): PerceivedBond[] {
  const { sites, charge: total_charge } = structure
  if (!(`lattice` in structure)) return perceive_bond_orders(sites, bonds, { total_charge })
  const cell = without_image_sites(structure)
  const key_of = (bond: BondPair) =>
    rendered_bond_key_for(canonicalize_bond_target(bond, sites))
  const periodic = compute_bonds(cell, strategy, { ...options, pbc: structure.lattice.pbc })
  const perceived = new Map(
    perceive_bond_orders(cell.sites, periodic, { total_charge }).map((bond) => [
      key_of(bond),
      bond,
    ]),
  )
  // only the order carries over: a drawn bond's image site already holds the periodic one's shift
  return bonds.map((bond) => {
    const {
      bond_order = 1,
      perceived: is_perceived = false,
      kekule_order,
      aromatic_ring,
    } = perceived.get(key_of(bond)) ?? {}
    return { ...bond, bond_order, perceived: is_perceived, kekule_order, aromatic_ring }
  })
}

// Final display order: explicit bonds win, then Kekulé mode, then perception. Perceived bonds
// between PBC image copies are mapped back onto their source `sites` to find explicit orders.
export function compose_perceived_bonds(
  perceived: PerceivedBond[],
  explicit_bonds: StructureBond[],
  aromatic_display: `aromatic` | `kekule`,
  sites?: Site[],
): PerceivedBond[] {
  const explicit_orders = new Map(
    explicit_bonds.map((bond) => [rendered_bond_key_for(bond), bond.order]),
  )
  return perceived.map((bond) => {
    const explicit = explicit_orders.get(
      rendered_bond_key_for(canonicalize_bond_target(bond, sites)),
    )
    if (explicit !== undefined) return { ...bond, bond_order: explicit }
    if (
      aromatic_display === `kekule` &&
      bond.bond_order === `aromatic` &&
      bond.kekule_order !== undefined
    )
      return { ...bond, bond_order: bond.kekule_order }
    return bond
  })
}
