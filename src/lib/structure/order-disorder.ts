import { type Vec3, add, create_frac_to_cart, mulberry32 } from '#lib/math.ts'
import { remap_bonds_after_deletion, shift_bonds_for_moved_sites } from './bonding.ts'
import type { Crystal, Site, Species, StructureBond } from './index.ts'
import { neighbor_query_cutoff } from './neighbor-list.ts'
import {
  is_full_occupancy,
  MERGE_DISTANCE_TOLERANCE,
  OCCUPANCY_TOL,
} from './partial-occupancy.ts'
import { make_supercell, type SupercellScaling } from './supercell.ts'

export type OrderedSpeciesReport = Omit<Species, 'occu'> & {
  requested: number // target fraction of the site's images
  realised: number // fraction of images that got this species
}

// One disordered input site (split partial sites at one position count as one)
export type OrderedSiteReport = {
  site_idx: number // first input site of the group
  source_site_indices: number[] // every input site merged into it
  n_images: number
  species: OrderedSpeciesReport[]
  vacancy: { requested: number; realised: number }
  max_deviation: number // max |realised - requested| over species and vacancy
}

export type OrderDisorderReport = {
  n_images: number // copies of each input site in the supercell
  sites: OrderedSiteReport[]
  n_vacancies: number // images removed as vacancies
  max_deviation: number // over all sites, 0 when nothing was disordered
}

type SpeciesSlot = { species: Species; occu: number; sources?: Map<number, number> }

const is_ordered_site = ({ species }: Site): boolean =>
  species.length === 1 && is_full_occupancy(species[0].occu ?? 1)

// Whether any site needs ordering (what order_disordered_structure would sample)
export const has_disordered_sites = (structure: { sites: readonly Site[] }): boolean =>
  structure.sites.some((site) => site.species.length > 0 && !is_ordered_site(site))

// Remainders this close are ties (equal occupancies times one total differ by round-off only)
const REMAINDER_TIE_TOL = 1e-9

// Distribute the leftover images by fractional remainder, drawing ties with the seed.
function largest_remainder_counts(fractions: number[], total: number, rand: () => number) {
  const counts = fractions.map((fraction) => Math.floor(fraction * total))
  const remainders = fractions.map((fraction, idx) => fraction * total - counts[idx])
  const ties = fractions.map(rand)
  const sorted = [...counts.keys()].toSorted((left, right) => {
    const diff = remainders[right] - remainders[left]
    return Math.abs(diff) > REMAINDER_TIE_TOL ? diff : ties[left] - ties[right]
  })
  const missing = total - counts.reduce((sum, count) => sum + count, 0)
  for (const idx of sorted.slice(0, missing)) counts[idx]++
  return counts
}

const same_species = (left: Species[], right: Species[]): boolean =>
  left.length === right.length &&
  left.every(
    ({ element, isotope, occu, oxidation_state }, idx) =>
      element === right[idx].element &&
      isotope === right[idx].isotope &&
      Object.is(occu, right[idx].occu) &&
      Object.is(oxidation_state, right[idx].oxidation_state),
  )

// Merge by element, isotope and oxidation state, keeping each source's share of the species.
function site_composition(sites: Site[], source_indices: number[]) {
  const by_key = new Map<string, SpeciesSlot>()
  for (const source_idx of source_indices) {
    const { species } = sites[source_idx]
    if (species.length === 0) throw new Error(`Site ${source_idx} has no species`)
    for (const spec of species) {
      const occu = spec.occu ?? 1
      if (!Number.isFinite(occu) || occu < 0)
        throw new Error(
          `Site ${source_idx} has invalid occupancy ${occu} for ${spec.element}, expected a finite number >= 0`,
        )
      const key = `${spec.isotope ?? spec.element}${spec.oxidation_state ?? ``}`
      let slot = by_key.get(key)
      if (!slot) {
        const { element, isotope, oxidation_state } = spec
        const ordered: Species = { element, occu: 1 }
        if (isotope) ordered.isotope = isotope
        if (oxidation_state !== undefined) ordered.oxidation_state = oxidation_state
        slot = { species: ordered, occu: 0 }
        by_key.set(key, slot)
      }
      slot.occu += occu
      if (source_indices.length > 1 && occu > 0) {
        slot.sources ??= new Map()
        slot.sources.set(source_idx, (slot.sources.get(source_idx) ?? 0) + occu)
      }
    }
  }
  const sorted = [...by_key].toSorted(([left], [right]) => left.localeCompare(right))
  const slots = sorted.map(([, slot]) => slot)
  const total = slots.reduce((sum, { occu }) => sum + occu, 0)
  if (total > 1 + OCCUPANCY_TOL)
    throw new Error(
      `Site ${source_indices[0]} occupancies sum to ${total} > 1 (sites ${source_indices.join(`, `)})`,
    )
  const full = total >= 1 - OCCUPANCY_TOL
  const fractions = slots.map(({ occu }) => (full ? occu / total : occu))
  fractions.push(full ? 0 : 1 - total)
  const pool_key = fractions
    .map((fraction, idx) => `${sorted[idx]?.[0] ?? `vacancy`}:${fraction.toPrecision(12)}`)
    .join(` `)
  return { slots, fractions, pool_key }
}

// Fisher-Yates shuffle in place with a seeded uniform [0, 1) generator
const shuffle = <T>(items: T[], rand: () => number): T[] => {
  for (let idx = items.length - 1; idx > 0; idx--) {
    const swap_idx = Math.floor(rand() * (idx + 1))
    ;[items[idx], items[swap_idx]] = [items[swap_idx], items[idx]]
  }
  return items
}

type Composition = ReturnType<typeof site_composition>
type SiteGroup = Composition & {
  source_site_indices: number[]
  counts: number[] // realised counts in the same order as fractions
  picks: ({ source_idx: number; species: Species } | undefined)[]
}

function with_sites(structure: Crystal, sites: Site[], bonds?: StructureBond[]): Crystal {
  if (bonds) return { ...structure, sites, properties: { ...structure.properties, bonds } }
  return { ...structure, sites }
}

function periodic_partial_site_groups(structure: Crystal) {
  const { sites } = structure
  // Exact duplicates have identical neighborhoods. Query each position only once to avoid
  // materializing all pairs of coincident records.
  const partial_indices: number[] = []
  for (let idx = 0; idx < sites.length; idx++) {
    const { species } = sites[idx]
    if (species.length !== 1 || (species[0].occu ?? 1) !== 1) partial_indices.push(idx)
  }
  const by_position = Map.groupBy(partial_indices, (idx) => sites[idx].xyz.join(` `))
  const positions = [...by_position.values()]
  const shifts = new Map<number, Vec3>()
  if (positions.length < 2) return { groups: positions, shifts }
  const { offsets, neighbors, images } = neighbor_query_cutoff(
    { ...structure, sites: positions.map(([idx]) => sites[idx]) },
    MERGE_DISTANCE_TOLERANCE,
    { unique_pairs: true, image_geometry: true },
  )
  if (!neighbors.length) return { groups: positions, shifts }
  const assigned = new Uint8Array(positions.length)
  const groups: number[][] = []
  for (const [center, members] of positions.entries()) {
    if (assigned[center]) continue
    assigned[center] = 1
    for (let edge = offsets[center]; edge < offsets[center + 1]; edge++) {
      const neighbor = neighbors[edge]
      if (assigned[neighbor]) continue
      assigned[neighbor] = 1
      const shift: Vec3 = [images[3 * edge], images[3 * edge + 1], images[3 * edge + 2]]
      const moved = shift.some(Boolean)
      for (const idx of positions[neighbor]) {
        members.push(idx)
        if (moved) shifts.set(idx, shift)
      }
    }
    groups.push(members.toSorted((left, right) => left - right))
  }
  return { groups, shifts }
}

// Pool species and vacancy quotas across equivalent sites, deal the images round-robin, and
// shuffle within each site. A second draw assigns duplicate species to their split records.
export function order_disordered_structure(
  structure: Crystal,
  scaling: SupercellScaling,
  seed: number,
): { structure: Crystal; report: OrderDisorderReport } {
  if (!Number.isInteger(seed)) throw new TypeError(`Seed must be an integer, got ${seed}`)
  if (structure.properties?.optimade_correlated_assemblies === true)
    throw new Error(
      `Cannot order correlated OPTIMADE assemblies from marginal site occupancies; supply a structure with an explicit assembly configuration`,
    )
  const { sites } = structure
  const n_sites = sites.length
  // Align each selected source with its group's unit-cell copy before tiling. The same
  // translations must also move its bond endpoints to preserve their physical displacements.
  const { groups: partial_groups, shifts } = periodic_partial_site_groups(structure)
  let aligned = structure
  if (shifts.size) {
    const to_cart = create_frac_to_cart(structure.lattice.matrix)
    const aligned_sites = [...sites]
    for (const [idx, shift] of shifts) {
      const site = sites[idx]
      const xyz = add(site.xyz, to_cart(shift))
      aligned_sites[idx] = { ...site, abc: add(site.abc, shift), xyz }
    }
    const bonds = structure.properties?.bonds
    const shifted = bonds && shift_bonds_for_moved_sites(bonds, (idx) => shifts.get(idx))
    aligned = with_sites(structure, aligned_sites, shifted)
  }
  const supercell = make_supercell(aligned, scaling)
  const n_images = n_sites === 0 ? 1 : supercell.sites.length / n_sites
  const rand = mulberry32(seed)
  const source_rand = mulberry32(~seed)

  // Reuse a repeated composition per leading element. Split sites have their own source weights.
  const recent = new Map<string, { input: Species[]; composition: Composition }>()
  const groups: SiteGroup[] = []
  const group_of: SiteGroup[] = []
  for (const source_site_indices of partial_groups) {
    const site = sites[source_site_indices[0]]
    const single = source_site_indices.length === 1
    if (single && is_ordered_site(site)) continue
    const key = single ? site.species[0]?.element : undefined
    const cached = key && recent.get(key)
    const shape =
      cached && same_species(cached.input, site.species)
        ? cached.composition
        : site_composition(sites, source_site_indices)
    if (key && shape !== cached?.composition)
      recent.set(key, { input: site.species, composition: shape })
    const group: SiteGroup = { ...shape, source_site_indices, counts: [], picks: [] }
    groups.push(group)
    for (const idx of source_site_indices) group_of[idx] = group
  }

  for (const pool of Map.groupBy(groups, (group) => group.pool_key).values()) {
    const counts = largest_remainder_counts(pool[0].fractions, n_images * pool.length, rand)
    if (pool.length === 1) pool[0].counts = counts
    else {
      const dealt_to = shuffle([...pool], rand)
      let deal_idx = 0
      for (const [slot_idx, count] of counts.entries()) {
        const rounds = Math.floor(count / pool.length)
        const extra = count % pool.length
        for (let idx = 0; idx < pool.length; idx++) {
          dealt_to[(deal_idx + idx) % pool.length].counts[slot_idx] =
            rounds + Number(idx < extra)
        }
        deal_idx = (deal_idx + extra) % pool.length
      }
    }
    for (const { source_site_indices, slots, counts: site_counts, picks } of pool) {
      for (const [idx, { species, sources, occu }] of slots.entries()) {
        const count = site_counts[idx]
        if (!count && !sources) continue
        const by_source =
          sources && sources.size > 1
            ? largest_remainder_counts(
                Array.from(sources.values(), (share) => share / occu),
                count,
                source_rand,
              )
            : [count]
        let rank = 0
        for (const source_idx of sources?.keys() ?? source_site_indices) {
          const pick = { source_idx, species }
          for (let copies = by_source[rank++]; copies > 0; copies--) picks.push(pick)
        }
      }
      while (picks.length < n_images) picks.push(undefined) // vacancies
      shuffle(picks, rand)
    }
  }

  const report_sites = groups.map(({ source_site_indices, slots, fractions, counts }) => {
    let max_deviation = 0
    const share = (idx: number) => {
      const requested = fractions[idx]
      const realised = counts[idx] / n_images
      max_deviation = Math.max(max_deviation, Math.abs(realised - requested))
      return { requested, realised }
    }
    const species = slots.map(({ species: { occu: _occu, ...identity } }, idx) => ({
      ...identity,
      ...share(idx),
    }))
    const vacancy = share(slots.length)
    const [site_idx] = source_site_indices
    return { site_idx, source_site_indices, n_images, species, vacancy, max_deviation }
  })
  const report: OrderDisorderReport = {
    n_images,
    sites: report_sites,
    n_vacancies: groups.reduce((sum, { counts, slots }) => sum + counts[slots.length], 0),
    max_deviation: report_sites.reduce((max, site) => Math.max(max, site.max_deviation), 0),
  }
  if (groups.length === 0) return { structure: supercell, report }

  // make_supercell repeats the input sites in order. Retaining each chosen source in its
  // original slot preserves its properties and bonds when vacant indices are removed.
  const new_sites: Site[] = []
  const removed = new Set<number>()
  for (const [super_idx, super_site] of supercell.sites.entries()) {
    const site_idx = super_idx % n_sites
    const copy_idx = Math.floor(super_idx / n_sites)
    const group = group_of[site_idx]
    const pick = group?.picks[copy_idx]
    // Copies of one site now differ, so nothing may pool them by the cell site they came from
    const { provenance: _tiled_from, ...site } = super_site
    if (group === undefined) new_sites.push(site)
    else if (pick?.source_idx === site_idx)
      new_sites.push({ ...site, species: [{ ...pick.species }] })
    else if (supercell.properties?.bonds) removed.add(super_idx)
  }
  const bonds = supercell.properties?.bonds
  const ordered = with_sites(
    supercell,
    new_sites,
    bonds && remap_bonds_after_deletion(bonds, removed),
  )
  return { structure: ordered, report }
}
