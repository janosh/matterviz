import type { StructureEntry, StructureSiteHighlight } from '#lib/plot/core/structure-input.ts'
import type { AnyStructure, Site } from '#lib/structure/index.ts'
import type { BondingOptions, BondingStrategy } from '#lib/structure/bonding.ts'
import { compute_bonds, get_majority_element } from '#lib/structure/bonding.ts'
import { lattice_pbc_or_throw, neighbor_query } from '#lib/structure/neighbor-list.ts'
import { split_site_partners } from '#lib/structure/partial-occupancy.ts'
import type { Pbc } from '#lib/structure/pbc.ts'
import type { Vec3 } from '#lib/math.ts'

// Element a site is bucketed under; `Unknown` when its majority species cannot be resolved
export const site_element = (site: Site): string => get_majority_element(site) ?? `Unknown`

// The series a site of `element` in `entry` joins under a split mode: its legend label, its
// color (the element's, resolved by the caller, or the structure's) and the string metadata
// StructureBarPlot turns into the tooltip prefix
export const split_series = (
  split_mode: `by_element` | `by_structure` | `none`,
  element: string,
  entry: { label: string; color?: string },
  element_color?: string,
): { label: string; color?: string; metadata: Record<string, string> } => {
  if (split_mode === `by_element`)
    return { label: element, color: element_color, metadata: { element } }
  if (split_mode !== `by_structure`) return { label: `All Sites`, metadata: {} }
  return { label: entry.label, color: entry.color, metadata: { structure_label: entry.label } }
}

export interface CoordinationOptions {
  // A bonding strategy, or a cutoff radius in Å counting every neighbor within it
  strategy?: BondingStrategy | number
  // The strategy's options (max_distance_ratio, strength_threshold, ...), as the scene's bonds
  // use. Their pbc is replaced by `pbc` below: coordination counts the periodic crystal, not the drawn sites.
  bonding_options?: BondingOptions
  // Periodic axes to bond across, defaults to the structure's own lattice.pbc
  pbc?: Pbc
}

export interface CoordinationData {
  // One coordination number per site, index-aligned with structure.sites
  coordination_nums: number[]
  cn_histogram: Map<number, number>
  // Sites bucketed by their majority element
  cn_histogram_by_element: Map<string, Map<number, number>>
}

// Coordination numbers of every site under the given bonding strategy or cutoff radius.
// Periodic structures are bonded across their cell boundaries (the lattice's pbc unless `pbc`
// overrides it), so boundary atoms get their full shell and each periodic image of a partner
// counts as its own neighbor. Shared by the 3D viewer and CoordinationBarPlot so both report
// identical numbers.
export function compute_coordination_nums(
  structure: AnyStructure,
  options: CoordinationOptions = {},
): CoordinationData {
  const { strategy = `electroneg_ratio`, bonding_options, pbc } = options
  if (typeof strategy === `number`) {
    if (!(strategy >= 0))
      throw new Error(`A cutoff radius as bonding strategy can't be negative, got ${strategy}`)
    return coordination_data(
      structure,
      coordination_vs_cutoff(structure, [strategy], pbc).flat(),
    )
  }
  // via compute_bonds, not the raw strategy, so repeat passes reuse its memoized neighbor search
  const bonds = compute_bonds(structure, strategy, {
    ...bonding_options,
    pbc: lattice_pbc_or_throw(structure, pbc),
  })

  const { sites } = structure
  // Every bond is a distinct (partner, image) contact for each of its ends, and a bond from
  // a site to its own periodic image contributes both directions to that one site. Split
  // partial sites at one position are one partner, as the viewer draws them as one atom.
  const { partner_of } = split_site_partners(sites)
  const coordination_nums = sites.map(() => 0)
  for (const { site_idx_1, site_idx_2, cell_shift } of bonds) {
    if (partner_of(site_idx_1, site_idx_2, false, cell_shift) !== -1)
      coordination_nums[site_idx_1]++
    if (partner_of(site_idx_2, site_idx_1, true, cell_shift) !== -1)
      coordination_nums[site_idx_2]++
  }
  return coordination_data(structure, coordination_nums)
}

// Histograms of given per-site coordination numbers (index-aligned with structure.sites, e.g.
// computed by another library), overall and by majority element
export function coordination_data(
  structure: AnyStructure,
  coordination_nums: readonly number[],
): CoordinationData {
  const { sites } = structure
  if (coordination_nums.length !== sites.length) {
    throw new Error(
      `got ${coordination_nums.length} coordination numbers for ${sites.length} sites`,
    )
  }
  const bad_cn = coordination_nums.find((cn) => !Number.isInteger(cn) || cn < 0)
  if (bad_cn !== undefined) {
    throw new Error(`coordination numbers must be non-negative integers, got ${bad_cn}`)
  }
  const cn_histogram = new Map<number, number>()
  const cn_histogram_by_element = new Map<string, Map<number, number>>()
  const inc = (map: Map<number, number>, key: number) => map.set(key, (map.get(key) ?? 0) + 1)
  for (const [site_idx, site] of sites.entries()) {
    const coordination_num = coordination_nums[site_idx]
    inc(cn_histogram, coordination_num)
    const element = site_element(site)
    const element_histogram = cn_histogram_by_element.get(element) ?? new Map<number, number>()
    inc(element_histogram, coordination_num)
    cn_histogram_by_element.set(element, element_histogram)
  }
  return { coordination_nums: [...coordination_nums], cn_histogram, cn_histogram_by_element }
}

// Å: shells of one distance spread over a few ulps once images are shifted and summed
const CUTOFF_TOL = 1e-8

// Each site's neighbor count within every one of `cutoffs` (Å, any order), from one neighbor
// search at the largest: row `site_idx` holds that site's count per cutoff, in the order
// given. Counted like the bonding strategies: every periodic image is its own neighbor, and
// split partial sites at one position are one neighbor, never a neighbor of each other.
// Contacts within CUTOFF_TOL of a cutoff count as inside it, so a cutoff typed as a shell
// distance gets the whole shell however its images round; coincident sites never count.
export function coordination_vs_cutoff(
  structure: AnyStructure,
  cutoffs: readonly number[],
  pbc?: Pbc,
): number[][] {
  const bad_cutoff = cutoffs.find((cutoff) => !Number.isFinite(cutoff) || cutoff < 0)
  if (bad_cutoff !== undefined) {
    throw new Error(`cutoffs must be finite and non-negative, got ${bad_cutoff}`)
  }
  const { sites } = structure
  // ascending cutoffs, each with its slot in the input order
  const order = cutoffs
    .map((_, idx) => idx)
    .toSorted((idx_a, idx_b) => cutoffs[idx_a] - cutoffs[idx_b])
  const sorted = order.map((idx) => cutoffs[idx])
  const n_cutoffs = cutoffs.length
  // counts[site * n_cutoffs + rank]: contacts first inside sorted cutoff `rank`
  const counts = new Int32Array(sites.length * n_cutoffs)
  const max_cutoff = sorted.at(-1) ?? 0
  if (max_cutoff > 0 && sites.length > 0) {
    const list = neighbor_query(structure, {
      cutoff: max_cutoff + CUTOFF_TOL,
      pbc,
      sorted: false,
    })
    const { groups, partner_of } = split_site_partners(sites)
    const group_of = new Int32Array(sites.length).fill(-1)
    for (const [group, members] of groups)
      for (const member of members) group_of[member] = group
    for (let center = 0; center < list.n_centers; center++) {
      for (let slot = list.offsets[center]; slot < list.offsets[center + 1]; slot++) {
        const neighbor = list.neighbors[slot]
        const cell_shift: Vec3 = [
          list.images[3 * slot],
          list.images[3 * slot + 1],
          list.images[3 * slot + 2],
        ]
        // a split partner of the center in the same cell is the same atom
        const same_atom =
          group_of[center] !== -1 &&
          group_of[center] === group_of[neighbor] &&
          cell_shift.every((shift) => shift === 0)
        if (same_atom || partner_of(center, neighbor, false, cell_shift) === -1) continue
        const distance = list.distances[slot]
        if (distance <= CUTOFF_TOL) continue
        // first sorted cutoff the contact lies within (binary search)
        let [lo, hi] = [0, n_cutoffs]
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          if (sorted[mid] + CUTOFF_TOL < distance) lo = mid + 1
          else hi = mid
        }
        if (lo < n_cutoffs) counts[center * n_cutoffs + lo]++
      }
    }
  }
  return sites.map((_, site_idx) => {
    const row = Array.from({ length: n_cutoffs }, () => 0)
    let running = 0
    for (let rank = 0; rank < n_cutoffs; rank++) {
      running += counts[site_idx * n_cutoffs + rank]
      row[order[rank]] = running
    }
    return row
  })
}

// Sites a CoordinationBarPlot bar counts, one highlight per structure the bar draws from:
// every site with the bar's CN, narrowed to its series (`element` for by_element,
// `structure_label` for by_structure). Elements are matched by majority species, as
// cn_histogram_by_element buckets them.
export const coordination_bar_sites = (
  entries: readonly (StructureEntry & { data: CoordinationData })[],
  bar: { coordination_num: number; element?: string; structure_label?: string },
): StructureSiteHighlight[] =>
  entries
    .filter(({ label }) => bar.structure_label === undefined || label === bar.structure_label)
    .map(({ label, structure, data }) => ({
      label,
      structure,
      site_indices: data.coordination_nums.flatMap((site_cn, site_idx) =>
        site_cn === bar.coordination_num &&
        (bar.element === undefined || site_element(structure.sites[site_idx]) === bar.element)
          ? [site_idx]
          : [],
      ),
    }))
