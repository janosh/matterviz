import { type Vec3, subtract } from '#lib/math.ts'
import type { Site } from '#lib/structure/index.ts'
import { is_image_site } from '#lib/structure/site.ts'

const PARTIAL_OCCUPANCY_SLICE_GAP_RAD = 1e-3
// One tolerance for "fully occupied" in rendering and export: admits occupancies printed to 3
// decimals (3 x 0.333) and float sums like 0.7 + 0.2 + 0.1 = 0.9999999999999999
export const OCCUPANCY_TOL = 1e-3
const NO_HIDDEN_ELEMENTS: ReadonlySet<string> = new Set()
const MIN_PHI_LENGTH = 1e-4
export const MERGE_DISTANCE_TOLERANCE = 1e-8
// Bucket edge for the merge lookup, far wider than the tolerance so a group almost never sits
// close enough to a face for a coincident partner to land in the next bucket along
const MERGE_BUCKET_SIZE = MERGE_DISTANCE_TOLERANCE * 1e3
const bucket_of = (coord: number) => Math.round(coord / MERGE_BUCKET_SIZE)
// Include both endpoints, even when the tolerance reaches a bucket face exactly.
const touched_buckets = (coord: number) => {
  const low = bucket_of(coord - MERGE_DISTANCE_TOLERANCE)
  const high = bucket_of(coord + MERGE_DISTANCE_TOLERANCE)
  return low === high ? [low] : [low, high]
}

export type RenderSite = {
  site_idx: number
  site: Site
  is_image_atom: boolean
  source_site_indices: number[]
}

export type SliceGeometry = {
  element: string
  occupancy: number
  start_phi: number
  end_phi: number
  phi_length: number
  render_start_cap: boolean
  render_end_cap: boolean
}

// Summed occupancy of a site's species when the visible ones all name one element (Fe2+ and
// Fe3+ count as one Fe), else NaN (several elements, or none visible). Answers "one element,
// fully occupied?" for rendering and export alike. Allocation-free: runs for every site of
// every trajectory frame.
export const single_element_occupancy = (
  species: Site[`species`],
  hidden_elements: ReadonlySet<string> = NO_HIDDEN_ELEMENTS,
): number => {
  if (species.length === 1 && !hidden_elements.size) return species[0].occu ?? 1
  let visible_element: string | undefined
  let occupancy = 0
  for (const { element, occu } of species) {
    if (hidden_elements.size > 0 && hidden_elements.has(element)) continue
    if (visible_element === undefined) visible_element = element
    else if (element !== visible_element) return NaN
    occupancy += occu ?? 1 // hand-built sites may omit occu
  }
  return visible_element === undefined ? NaN : occupancy
}

export const is_full_occupancy = (occupancy: number): boolean =>
  occupancy >= 1 - OCCUPANCY_TOL && occupancy <= 1 + OCCUPANCY_TOL

// Disordered: several elements on the site, or a total occupancy below 1. Species differing
// only in oxidation state (Fe2+ 0.5 + Fe3+ 0.5) still name one fully occupied element.
export const is_disordered_site = ({ species }: Pick<Site, `species`>): boolean =>
  species.length > 0 && !(single_element_occupancy(species) >= 1 - OCCUPANCY_TOL)

// A site's species as drawn: each element once with its occupancies summed, so mixed-valence
// Fe2+ 0.5 / Fe3+ 0.5 is one full Fe sphere rather than two half wedges with a seam. Returns
// the input itself when no element repeats (the common case allocates nothing).
export const merge_species_by_element = (species: Site[`species`]): Site[`species`] => {
  if (species.length < 2) return species
  const repeats = species.some(
    (spec, idx) => species.findIndex(({ element }) => element === spec.element) !== idx,
  )
  if (!repeats) return species
  const merged = new Map<string, Site[`species`][number]>()
  for (const spec of species) {
    const prev = merged.get(spec.element)
    const occu = spec.occu ?? 1
    if (prev) prev.occu += occu
    else merged.set(spec.element, { ...spec, occu })
  }
  return [...merged.values()]
}

function render_site(sites: Site[], indices: number[]): RenderSite {
  const site_idx = indices[0]
  const site = sites[site_idx]
  const single = indices.length === 1
  return {
    site_idx,
    site: single ? site : { ...site, species: indices.flatMap((idx) => sites[idx].species) },
    is_image_atom: single
      ? is_image_site(site)
      : indices.some((idx) => is_image_site(sites[idx])),
    source_site_indices: indices,
  }
}

// Coordination and bond angles need only the group indices. Rendering also collects
// the ungrouped sites in input order, before the partial groups.
function partial_site_groups(
  sites: Site[],
  ungrouped?: RenderSite[],
  hidden_elements: ReadonlySet<string> = NO_HIDDEN_ELEMENTS,
  mergeable = (site: Site): boolean =>
    single_element_occupancy(site.species, hidden_elements) < 1 - OCCUPANCY_TOL,
) {
  const groups: number[][] = []
  // Register each group in every bucket touched by its tolerance radius for one lookup per site.
  const groups_by_bucket = new Map<string, number[][]>()
  for (let site_idx = 0; site_idx < sites.length; site_idx++) {
    const site = sites[site_idx]
    if (!mergeable(site)) {
      ungrouped?.push(render_site(sites, [site_idx]))
      continue
    }
    const [pos_x, pos_y, pos_z] = site.xyz
    const candidates = groups_by_bucket.get(
      `${bucket_of(pos_x)},${bucket_of(pos_y)},${bucket_of(pos_z)}`,
    )
    const group = candidates?.find(([first]) => {
      const [dx, dy, dz] = subtract(sites[first].xyz, site.xyz)
      return dx * dx + dy * dy + dz * dz <= MERGE_DISTANCE_TOLERANCE ** 2
    })
    if (group) {
      group.push(site_idx)
      continue
    }
    const members = [site_idx]
    groups.push(members)
    for (const bucket_x of touched_buckets(pos_x)) {
      for (const bucket_y of touched_buckets(pos_y)) {
        for (const bucket_z of touched_buckets(pos_z)) {
          const key = `${bucket_x},${bucket_y},${bucket_z}`
          const bucket = groups_by_bucket.get(key)
          if (bucket) bucket.push(members)
          else groups_by_bucket.set(key, [members])
        }
      }
    }
  }
  return groups
}

// Draw split partial sites at one position as one atom, retaining every source index.
export const merge_split_partial_sites = (
  sites: Site[],
  hidden_elements?: ReadonlySet<string>,
  mergeable?: (site: Site) => boolean,
): RenderSite[] => {
  const render_sites: RenderSite[] = []
  const groups = partial_site_groups(sites, render_sites, hidden_elements, mergeable)
  for (const indices of groups) render_sites.push(render_site(sites, indices))
  return render_sites
}

// Bond partners as coordination and bond-angle analysis count them: split partial sites that
// merge_split_partial_sites draws as one atom are one neighbor too. `groups` maps each such
// atom's render site to its source sites; `partner_of` gives `partner`'s render site the first
// time `center` meets its group at `cell_shift` (negated for a bond read from its second end),
// else -1.
export const split_site_partners = (
  sites: Site[],
): {
  groups: Map<number, number[]>
  partner_of: (center: number, partner: number, negate: boolean, cell_shift?: Vec3) => number
} => {
  const groups = new Map<number, number[]>()
  for (const members of partial_site_groups(sites))
    if (members.length > 1) groups.set(members[0], members)
  if (!groups.size) return { groups, partner_of: (_center, partner) => partner }
  const representative = new Int32Array(sites.length).fill(-1)
  for (const [site_idx, members] of groups)
    for (const member of members) representative[member] = site_idx
  const seen = new Set<string>()
  const partner_of = (
    center: number,
    partner: number,
    negate: boolean,
    cell_shift: Vec3 = [0, 0, 0],
  ): number => {
    const group = representative[partner]
    if (group === -1) return partner
    // join writes -0 as 0, so a negated zero shift keys like an unshifted one
    const shift = negate ? cell_shift.map((val) => -val) : cell_shift
    const key = `${center}:${group}@${shift.join(`,`)}`
    if (seen.has(key)) return -1
    seen.add(key)
    return group
  }
  return { groups, partner_of }
}

export const compute_slice_geometry = (site_species: Site[`species`]): SliceGeometry[] => {
  const visible_species = merge_species_by_element(site_species)
  if (visible_species.length === 0) return []
  // Ordered site (the common case): one full turn, no gap, no caps. Occupancy is exactly 1, not
  // a merged float sum like 0.9999999999999999 that consumers comparing to 1 would read partial
  const [only] = visible_species
  if (visible_species.length === 1 && is_full_occupancy(only.occu ?? 1)) {
    return [
      {
        element: only.element,
        occupancy: 1,
        start_phi: 0,
        end_phi: 2 * Math.PI,
        phi_length: 2 * Math.PI,
        render_start_cap: false,
        render_end_cap: false,
      },
    ]
  }
  const total = visible_species.reduce((sum, { occu }) => sum + (occu ?? 1), 0)
  // Fill one turn unless there is a real vacancy. Otherwise a rounded total like 0.999
  // leaves an uncapped gap, and 1.001 overlaps the first wedge.
  const has_vacancy_gap = total < 1 - OCCUPANCY_TOL
  const occupancy_scale_factor = has_vacancy_gap ? 1 : 1 / total
  const last_visible_species_idx = visible_species.length - 1
  let start_angle = 0
  return visible_species.map(({ element, occu }, species_idx) => {
    const occupancy = (occu ?? 1) * occupancy_scale_factor
    const start_phi_raw = 2 * Math.PI * start_angle
    const end_phi_raw = 2 * Math.PI * (start_angle += occupancy)
    // Keep neighboring wedges from sharing the exact same plane (z-fighting).
    const phi_span_raw = Math.max(0, end_phi_raw - start_phi_raw)
    const max_safe_gap = Math.max(0, phi_span_raw - MIN_PHI_LENGTH)
    const desired_gap =
      visible_species.length > 1
        ? Math.min(PARTIAL_OCCUPANCY_SLICE_GAP_RAD, phi_span_raw * 0.25)
        : 0
    const phi_gap = Math.min(desired_gap, max_safe_gap)
    const start_phi = start_phi_raw + phi_gap / 2
    const end_phi = end_phi_raw - phi_gap / 2
    return {
      element,
      occupancy,
      start_phi,
      end_phi,
      phi_length: Math.max(MIN_PHI_LENGTH, end_phi - start_phi),
      render_start_cap: has_vacancy_gap && species_idx === 0,
      render_end_cap: has_vacancy_gap && species_idx === last_visible_species_idx,
    }
  })
}
