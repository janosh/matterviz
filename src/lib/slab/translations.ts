// Search a periodic site set for the fractional translations that map it onto itself.
// Used to shrink a surface cell to its primitive in-plane form and to spot terminations
// that are related by a lattice translation and therefore not distinct surfaces.
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import type { Site } from '#lib/structure/index.ts'
import { wrap_to_unit_cell } from '#lib/structure/pbc.ts'
import { create_site_index } from '#lib/structure/site-index.ts'
import { species_key } from '#lib/structure/site.ts'
import { MAX_TRANSLATION_PROBES, SLAB_POSITION_TOLERANCE } from './types.ts'

export const species_keys_of = (sites: Site[]): string[] =>
  sites.map(({ species }) => species_key(species))

// Fractional offset folded into [-0.5, 0.5): the nearest periodic image of a coordinate
// difference along one axis.
export const centered_frac = (frac: number): number => frac - Math.round(frac)

// Cartesian distance between two fractional positions via the nearest periodic image on
// every axis. The positions compared here are meant to coincide, so the nearest image is
// the only one that can be within tolerance and no full minimum-image search is needed.
export const image_distance = (
  frac_1: Vec3,
  frac_2: Vec3,
  frac_to_cart: (frac: Vec3) => Vec3,
): number => {
  const diff: Vec3 = [
    centered_frac(frac_1[0] - frac_2[0]),
    centered_frac(frac_1[1] - frac_2[1]),
    centered_frac(frac_1[2] - frac_2[2]),
  ]
  return Math.hypot(...frac_to_cart(diff))
}

// Periodic lookup of the site of a species within SLAB_POSITION_TOLERANCE of a position. `keys`
// holds the species of every site that is ever added, the `sites` passed right away.
export const make_site_grid = (matrix: Matrix3x3, keys: string[], sites: Site[] = []) => {
  const { add, site_at } = create_site_index(matrix, SLAB_POSITION_TOLERANCE, keys.length)
  for (const [idx, { abc }] of sites.entries()) add(abc, idx)
  return { add, site_at: (abc: Vec3, key: string) => site_at(abc, (idx) => keys[idx] === key) }
}

export type TranslationSearchOptions = {
  // Keep only translations that leave every atom's height along c unchanged. Those are
  // the ones that survive cleaving, so only they may be used to shrink a surface cell.
  in_plane_only?: boolean
  // `sites` after a point operation (same order, same species). The search then returns
  // the translations that complete that operation into a symmetry of the site set, the
  // identity translation included. Defaults to `sites` itself, i.e. pure translations,
  // where the identity is skipped as trivial.
  images?: Site[]
}

// Every fractional translation that maps `images` onto `sites`, i.e. for which every
// image plus the translation coincides with a site of the same species. Pure translations
// form a finite group under addition mod 1, so their count plus one is the index of the
// given cell over the true primitive cell (restricted to the searched directions).
// Candidates come from the rarest species, because a translation must in particular map
// one of those sites onto another.
export function find_lattice_translations(
  sites: Site[],
  matrix: Matrix3x3,
  options: TranslationSearchOptions = {},
): Vec3[] {
  const { in_plane_only = false, images = sites } = options
  const pure_translations = images === sites
  if (sites.length < (pure_translations ? 2 : 1)) return []

  const keys = species_keys_of(sites)
  const counts = new Map<string, number>()
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
  let [rarest_key, rarest_count] = [keys[0], Infinity]
  for (const [key, count] of counts) {
    if (count < rarest_count) [rarest_key, rarest_count] = [key, count]
  }
  const target_idxs = keys.flatMap((key, idx) => (key === rarest_key ? [idx] : []))
  // Every candidate shift is checked against every image, so this product is the real cost
  const probes = target_idxs.length * images.length
  if (probes > MAX_TRANSLATION_PROBES) {
    throw new Error(
      `Lattice-translation search needs ${probes} probes (${target_idxs.length} shifts x ${images.length} sites), past the ${MAX_TRANSLATION_PROBES} limit. Reduce the cell to its primitive form first: a supercell has the same surfaces as the cell it repeats.`,
    )
  }
  const anchor = images[target_idxs[0]]

  const frac_to_cart = math.create_frac_to_cart(matrix)
  const height_c = math.cell_heights(matrix)[2]
  // The site set is the same for every candidate shift, so index it once
  const grid = make_site_grid(matrix, keys, sites)
  const is_identity = (shift: Vec3) =>
    image_distance(shift, [0, 0, 0], frac_to_cart) <= SLAB_POSITION_TOLERANCE

  const translations: Vec3[] = []
  for (const idx of target_idxs) {
    const shift = wrap_to_unit_cell(math.subtract(sites[idx].abc, anchor.abc))
    if (in_plane_only) {
      if (Math.abs(centered_frac(shift[2])) * height_c > SLAB_POSITION_TOLERANCE) continue
      shift[2] = 0
    }
    // dropping the c component of a purely vertical offset also leaves the identity
    if (pure_translations && is_identity(shift)) continue
    const maps_onto_sites = images.every(
      (image, image_idx) =>
        grid.site_at(math.add(image.abc, shift), keys[image_idx]) !== undefined,
    )
    if (maps_onto_sites) translations.push(shift)
  }
  return translations
}
