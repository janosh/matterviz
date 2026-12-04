// Sample one ordered configuration of a disordered (partial-occupancy) crystal: tile it into a
// supercell, then give each image of every disordered site one species (or a vacancy) by
// quota, so the supercell's composition matches the occupancies as closely as its size allows.
// A cheap stand-in for pymatgen's OrderDisorderedStructureTransformation, which ranks
// orderings by Ewald energy: this one is random (seeded), not energy-ranked.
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

type SpeciesSlot = Species & { source_idx: number; source_occupancies?: Map<number, number> }

// Ordered: one input site holding one species fully occupied (a missing occu counts as 1, as
// everywhere else). Everything else is sampled, including mixed-valence sites (Fe2+ 0.5 /
// Fe3+ 0.5), whose images get charge-ordered.
const is_ordered_site = ({ species }: Site): boolean =>
  species.length === 1 && Math.abs((species[0].occu ?? 1) - 1) <= OCCUPANCY_TOL

// Whether any site needs ordering (what order_disordered_structure would sample)
export const has_disordered_sites = (structure: { sites: readonly Site[] }): boolean =>
  structure.sites.some((site) => site.species.length > 0 && !is_ordered_site(site))

// Remainders this close are ties (equal occupancies times one total differ by round-off only)
const REMAINDER_TIE_TOL = 1e-9

// Integer counts for `fractions` (summing to 1) of `total` items that sum to `total`:
// floors first, then one extra each for the largest remainders, ties drawn at random. Plain
// rounding does not conserve the total (3 x 1/3 of 8 rounds to 3 + 3 + 3), and a fixed tie
// order would hand every equivalent site's extra image to the same species.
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

// The species of one disordered input site (or co-located group) merged by element and
// oxidation state, each remembering the input site it came from, validated, sorted by key so
// equivalent sites list them alike
function site_species_slots(sites: Site[], source_indices: number[]): SpeciesSlot[] {
  const slots = new Map<string, SpeciesSlot>()
  for (const source_idx of source_indices) {
    const { species } = sites[source_idx]
    if (species.length === 0) throw new Error(`Site ${source_idx} has no species`)
    for (const { element, occu = 1, oxidation_state } of species) {
      if (!Number.isFinite(occu) || occu < 0)
        throw new Error(
          `Site ${source_idx} has invalid occupancy ${occu} for ${element}, expected a finite number >= 0`,
        )
      const key = species_slot_key({ element, occu, oxidation_state })
      const prev = slots.get(key)
      if (prev) {
        if (occu > 0 && prev.occu === 0) prev.source_idx = source_idx
        if (occu > 0 && (prev.source_occupancies || prev.source_idx !== source_idx)) {
          prev.source_occupancies ??= new Map([[prev.source_idx, prev.occu]])
          const sources = prev.source_occupancies
          sources.set(source_idx, (sources.get(source_idx) ?? 0) + occu)
        }
        prev.occu += occu
      } else
        slots.set(key, {
          element,
          occu,
          ...(oxidation_state !== undefined && { oxidation_state }),
          source_idx,
        })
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

// One disordered input site (or co-located group) and the species fractions it samples
type SiteGroup = {
  site_idx: number
  source_site_indices: number[]
  slots: SpeciesSlot[]
  fractions: number[] // per slot, then the vacancy fraction last
  counts: number[] // realised counts in the same order as fractions
  picks: (SpeciesSlot | undefined)[] // per image, undefined for a vacancy
}

// Before the image shuffle, the picks for each species form one contiguous run. Divide that
// run among its contributing split records so each selected image carries its source's bonds
// and properties, even when two records specify the same element and oxidation state.
function assign_split_sources({ slots, counts, picks }: SiteGroup, rand: () => number) {
  let start = 0
  for (const [idx, slot] of slots.entries()) {
    const sources = slot.source_occupancies
    if (!sources) {
      start += counts[idx]
      continue
    }
    const source_counts = largest_remainder_counts(
      [...sources.values()].map((occu) => occu / slot.occu),
      counts[idx],
      rand,
    )
    let source_rank = 0
    for (const source_idx of sources.keys()) {
      const end = start + source_counts[source_rank++]
      const source = { ...slot, source_idx }
      while (start < end) picks[start++] = source
    }
  }
}

// Ordered configuration of `structure` in the supercell `scaling`. Disordered input sites at
// one position (several partial sites, mixed or not) form one group with n_images copies.
// Groups with the same species and fractions (equivalent sites) share quotas: species s gets
// round(fraction_s * n_images * n_groups) of their pooled images by largest remainder, so the
// whole cell's composition is as close as its size allows and the counts sum exactly. The
// pooled images are dealt round-robin over the groups (in seeded random order), so each
// group's count of each species is within 1 of its share, then shuffled over its copies.
// Images of a group whose occupancies sum below 1 may become vacancies (removed); a sum within
// OCCUPANCY_TOL of 1 counts as full and is normalized (3 x 0.333 leaves no vacancy). Species
// are keyed by element and oxidation state, so mixed-valence sites get charge-ordered. The
// same seed gives the same structure. Ordered sites keep their supercell copies as
// make_supercell builds them; explicit bonds to removed sites are dropped.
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
  const report: OrderDisorderReport = { n_images, sites: [], n_vacancies: 0, max_deviation: 0 }

  // Group every disordered site by position (not only single-element ones, as drawn), so a
  // [Ni 0.25, Co 0.25] site and an [Fe 0.5] site at one spot are sampled as one
  // Even a nearly full Fe site can share its position with a trace of another species. Apply
  // the tolerance only after grouping; an isolated nearly full site stays as supplied.
  const partial_groups = coincident_site_groups(
    sites,
    ({ species }) => species.length !== 1 || (species[0].occu ?? 1) !== 1,
  )
  const rand = mulberry32(seed)
  // Drawing a tie among split records must preserve the seed's species assignments.
  const source_rand = mulberry32(~seed)
  const pools = new Map<string, SiteGroup[]>()
  const groups: SiteGroup[] = []
  for (const source_site_indices of partial_groups) {
    const [site_idx] = source_site_indices
    if (source_site_indices.length === 1 && is_ordered_site(sites[site_idx])) continue
    const slots = site_species_slots(sites, source_site_indices)
    const total = slots.reduce((sum, { occu }) => sum + occu, 0)
    if (total > 1 + OCCUPANCY_TOL)
      throw new Error(
        `Site ${site_idx} occupancies sum to ${total} > 1 (sites ${source_site_indices.join(`, `)})`,
      )
    const full = total >= 1 - OCCUPANCY_TOL
    const fractions = [
      ...slots.map(({ occu }) => (full ? occu / total : occu)),
      full ? 0 : 1 - total,
    ]
    const group: SiteGroup = {
      site_idx,
      source_site_indices,
      slots,
      fractions,
      counts: fractions.map(() => 0),
      picks: [],
    }
    groups.push(group)
    const pool_key = [...slots.map(species_slot_key), `vacancy`]
      .map((key, idx) => `${key}:${fractions[idx].toPrecision(12)}`)
      .join(` `)
    const pool = pools.get(pool_key)
    if (pool) pool.push(group)
    else pools.set(pool_key, [group])
  }
  if (groups.length === 0) return { structure: supercell, report }

  for (const pool of pools.values()) {
    const counts = largest_remainder_counts(pool[0].fractions, n_images * pool.length, rand)
    const dealt_to = shuffle([...pool], rand)
    let deal_idx = 0
    for (const [slot_idx, count] of counts.entries()) {
      for (let copy = 0; copy < count; copy++) {
        const group = dealt_to[deal_idx++ % pool.length]
        group.counts[slot_idx]++
        group.picks.push(group.slots[slot_idx])
      }
    }
    for (const group of pool) {
      if (group.source_site_indices.length > 1) assign_split_sources(group, source_rand)
      shuffle(group.picks, rand)
    }
  }

  const group_of = new Map<number, SiteGroup>()
  for (const group of groups) {
    const { site_idx, source_site_indices, slots, fractions, counts } = group
    for (const source_idx of source_site_indices) group_of.set(source_idx, group)
    const vacancy = {
      requested: fractions[slots.length],
      realised: counts[slots.length] / n_images,
    }
    let max_deviation = Math.abs(vacancy.realised - vacancy.requested)
    const species = slots.map(({ element, oxidation_state }, idx) => {
      const requested = fractions[idx]
      const realised = counts[idx] / n_images
      max_deviation = Math.max(max_deviation, Math.abs(realised - requested))
      return {
        element,
        ...(oxidation_state !== undefined && { oxidation_state }),
        requested,
        realised,
      }
    })
    report.sites.push({
      site_idx,
      source_site_indices,
      n_images,
      species,
      vacancy,
      max_deviation,
    })
    report.n_vacancies += counts[slots.length]
    report.max_deviation = Math.max(report.max_deviation, max_deviation)
  }
  // make_supercell writes copy after copy of the input sites, so supercell site k is copy
  // floor(k / n_sites) of input site k % n_sites (its provenance says so for real tilings)
  const new_sites: Site[] = []
  const bonds = supercell.properties?.bonds
  const removed = bonds && new Set<number>()
  for (const [super_idx, super_site] of supercell.sites.entries()) {
    const site_idx = super_idx % n_sites
    const copy_idx = Math.floor(super_idx / n_sites)
    const tiled_from = super_site.provenance?.unit_cell_idx
    if (supercell !== structure && tiled_from !== site_idx)
      throw new Error(`Supercell site ${super_idx} tiles site ${tiled_from}, not ${site_idx}`)
    const group = group_of.get(site_idx)
    if (!group) {
      new_sites.push(super_site)
      continue
    }
    // Keep the chosen source in its own slot so its explicit bonds survive reindexing.
    const slot = group.picks[copy_idx]
    if (slot?.source_idx === site_idx) {
      const { element, oxidation_state } = slot
      new_sites.push({
        ...super_site,
        species: [
          { element, occu: 1, ...(oxidation_state !== undefined && { oxidation_state }) },
        ],
      })
    } else removed?.add(super_idx)
  }
  const ordered: Crystal = {
    ...supercell,
    sites: new_sites,
    ...(bonds &&
      removed && {
        properties: {
          ...supercell.properties,
          bonds: remap_bonds_after_deletion(bonds, removed),
        },
      }),
  }
  return { structure: ordered, report }
}
