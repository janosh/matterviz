import type { ElementSymbol } from '#lib/element/index.ts'
import { mulberry32 } from '#lib/math.ts'
import { remap_bonds_after_deletion } from './bonding.ts'
import type { Crystal, Site, Species } from './index.ts'
import { coincident_site_groups, OCCUPANCY_TOL } from './partial-occupancy.ts'
import { make_supercell, type SupercellScaling } from './supercell.ts'

export type OrderedSpeciesReport = {
  element: ElementSymbol
  oxidation_state?: number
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

type SpeciesSlot = Species & { sources: Map<number, number> }

const is_ordered_site = ({ species }: Site): boolean =>
  species.length === 1 && Math.abs((species[0].occu ?? 1) - 1) <= OCCUPANCY_TOL

// Whether any site needs ordering (what order_disordered_structure would sample)
export const has_disordered_sites = (structure: { sites: readonly Site[] }): boolean =>
  structure.sites.some((site) => site.species.length > 0 && !is_ordered_site(site))

// Remainders this close are ties (equal occupancies times one total differ by round-off only)
const REMAINDER_TIE_TOL = 1e-9

// Distribute the leftover images by fractional remainder, drawing ties with the seed.
const largest_remainder_counts = (
  fractions: number[],
  total: number,
  rand: () => number,
): number[] => {
  const targets = fractions.map((fraction) => fraction * total)
  const counts = targets.map(Math.floor)
  const remainders = targets.map((target, idx) => target - counts[idx])
  const tie_breaks = targets.map(() => rand())
  const n_missing = total - counts.reduce((sum, count) => sum + count, 0)
  const by_remainder = targets
    .map((_, idx) => idx)
    .toSorted((idx_a, idx_b) => {
      const diff = remainders[idx_b] - remainders[idx_a]
      return Math.abs(diff) > REMAINDER_TIE_TOL ? diff : tie_breaks[idx_a] - tie_breaks[idx_b]
    })
  for (const idx of by_remainder.slice(0, n_missing)) counts[idx]++
  return counts
}

const species_slot_key = ({ element, oxidation_state }: Species): string =>
  `${element}${oxidation_state ?? ``}`

// Merge by element and oxidation state, keeping each source's share of the species.
function site_species_slots(sites: Site[], source_indices: number[]): SpeciesSlot[] {
  const slots = new Map<string, SpeciesSlot>()
  for (const source_idx of source_indices) {
    const { species } = sites[source_idx]
    if (species.length === 0) throw new Error(`Site ${source_idx} has no species`)
    for (const spec of species) {
      const occu = spec.occu ?? 1
      if (!Number.isFinite(occu) || occu < 0)
        throw new Error(
          `Site ${source_idx} has invalid occupancy ${occu} for ${spec.element}, expected a finite number >= 0`,
        )
      const key = species_slot_key(spec)
      let slot = slots.get(key)
      if (!slot) {
        slot = { ...spec, occu: 0, sources: new Map() }
        slots.set(key, slot)
      }
      slot.occu += occu
      if (occu > 0) slot.sources.set(source_idx, (slot.sources.get(source_idx) ?? 0) + occu)
    }
  }
  return [...slots.entries()]
    .toSorted(([key_a], [key_b]) => key_a.localeCompare(key_b))
    .map(([, slot]) => slot)
}

// Fisher-Yates shuffle in place with a seeded uniform [0, 1) generator
const shuffle = <T>(items: T[], rand: () => number): T[] => {
  for (let idx = items.length - 1; idx > 0; idx--) {
    const swap_idx = Math.floor(rand() * (idx + 1))
    ;[items[idx], items[swap_idx]] = [items[swap_idx], items[idx]]
  }
  return items
}

type SiteGroup = {
  site_idx: number
  source_site_indices: number[]
  slots: SpeciesSlot[]
  fractions: number[] // per slot, then the vacancy fraction last
  counts: number[] // realised counts in the same order as fractions
  picks: ({ source_idx: number; species: Species } | undefined)[]
}

// Pool species and vacancy quotas across equivalent sites, deal the images round-robin, and
// shuffle within each site. A second draw assigns duplicate species to their split records.
export function order_disordered_structure(
  structure: Crystal,
  scaling: SupercellScaling,
  seed: number,
): { structure: Crystal; report: OrderDisorderReport } {
  if (!Number.isInteger(seed)) throw new TypeError(`Seed must be an integer, got ${seed}`)
  const { sites } = structure
  const n_sites = sites.length
  const supercell = make_supercell(structure, scaling)
  const n_images = n_sites === 0 ? 1 : supercell.sites.length / n_sites
  const rand = mulberry32(seed)
  const source_rand = mulberry32(~seed)
  const pools = new Map<string, SiteGroup[]>()
  const groups: SiteGroup[] = []
  const group_of = new Map<number, SiteGroup>()
  // Group trace occupants with their near-full partners before applying the occupancy tolerance.
  for (const source_site_indices of coincident_site_groups(
    sites,
    ({ species }) => species.length !== 1 || (species[0].occu ?? 1) !== 1,
  )) {
    const [site_idx] = source_site_indices
    if (source_site_indices.length === 1 && is_ordered_site(sites[site_idx])) continue
    const slots = site_species_slots(sites, source_site_indices)
    const total = slots.reduce((sum, { occu }) => sum + occu, 0)
    if (total > 1 + OCCUPANCY_TOL)
      throw new Error(
        `Site ${site_idx} occupancies sum to ${total} > 1 (sites ${source_site_indices.join(`, `)})`,
      )
    const full = total >= 1 - OCCUPANCY_TOL
    const fractions = slots.map(({ occu }) => (full ? occu / total : occu))
    fractions.push(full ? 0 : 1 - total)
    const counts = fractions.map(() => 0)
    const group = { site_idx, source_site_indices, slots, fractions, counts, picks: [] }
    groups.push(group)
    for (const source_idx of source_site_indices) group_of.set(source_idx, group)
    const pool_key = [...slots.map(species_slot_key), `vacancy`]
      .map((key, idx) => `${key}:${fractions[idx].toPrecision(12)}`)
      .join(` `)
    const pool = pools.get(pool_key)
    if (pool) pool.push(group)
    else pools.set(pool_key, [group])
  }

  for (const pool of pools.values()) {
    const counts = largest_remainder_counts(pool[0].fractions, n_images * pool.length, rand)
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
    for (const { slots, counts: site_counts, picks } of pool) {
      for (const [idx, { element, oxidation_state, sources, occu }] of slots.entries()) {
        const species: Species = {
          element,
          occu: 1,
          ...(oxidation_state !== undefined && { oxidation_state }),
        }
        const by_source =
          sources.size > 1
            ? largest_remainder_counts(
                [...sources.values()].map((share) => share / occu),
                site_counts[idx],
                source_rand,
              )
            : [site_counts[idx]]
        let rank = 0
        for (const source_idx of sources.keys()) {
          const pick = { source_idx, species }
          for (let copies = by_source[rank++]; copies > 0; copies--) picks.push(pick)
        }
      }
      while (picks.length < n_images) picks.push(undefined) // vacancies
      shuffle(picks, rand)
    }
  }

  const report_sites = groups.map(
    ({ site_idx, source_site_indices, slots, fractions, counts }) => {
      const realised = (slot_idx: number) => counts[slot_idx] / n_images
      const species = slots.map(({ element, oxidation_state }, slot_idx) => ({
        element,
        ...(oxidation_state !== undefined && { oxidation_state }),
        requested: fractions[slot_idx],
        realised: realised(slot_idx),
      }))
      const vacancy = { requested: fractions[slots.length], realised: realised(slots.length) }
      const max_deviation = [...species, vacancy].reduce(
        (max, { requested, realised: got }) => Math.max(max, Math.abs(got - requested)),
        0,
      )
      return { site_idx, source_site_indices, n_images, species, vacancy, max_deviation }
    },
  )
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
    const group = group_of.get(site_idx)
    const pick = group?.picks[copy_idx]
    if (group === undefined) new_sites.push(super_site)
    else if (pick?.source_idx === site_idx)
      new_sites.push({ ...super_site, species: [{ ...pick.species }] })
    else if (supercell.properties?.bonds) removed.add(super_idx)
  }
  const bonds = supercell.properties?.bonds
  const ordered: Crystal = {
    ...supercell,
    sites: new_sites,
    ...(bonds && {
      properties: {
        ...supercell.properties,
        bonds: remap_bonds_after_deletion(bonds, removed),
      },
    }),
  }
  return { structure: ordered, report }
}
