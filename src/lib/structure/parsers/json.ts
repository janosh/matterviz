import { species_symbol } from '#lib/element/helpers.ts'
import { display_idx } from '#lib/labels.ts'
import * as math from '#lib/math.ts'
import { is_pbc, type Vec3 } from '#lib/math.ts'
import type { AnyStructure, Site, Species } from '#lib/structure/index.ts'
import {
  cart_to_frac_with_fallback,
  make_lattice,
  mat3x3_from_rows,
} from '#lib/structure/parsers/shared.ts'
import { normalize_fractional_coords } from '#lib/structure/pbc.ts'
import { is_finite_number } from '#lib/utils.ts'
import { is_plain_object } from 'svelte-widgets/utils'

// A serialized structure as pymatgen writes it: sites carry species plus abc and/or xyz, a
// lattice only its matrix is authoritative (pymatgen writes matrix + pbc by default)
export type StructureLike = Omit<AnyStructure, `sites` | `lattice`> & {
  sites: (Omit<Site, `abc` | `xyz` | `label` | `properties`> & {
    abc?: Vec3
    xyz?: Vec3
    label?: string
    properties?: Site[`properties`]
  })[]
  lattice?: { matrix: math.Matrix3x3; pbc?: unknown }
}

// Type guard for structure-like objects (non-empty sites array with species + coordinates)
export function is_structure_like(obj: unknown): obj is StructureLike {
  const sites = obj && typeof obj === `object` && `sites` in obj ? obj.sites : undefined
  if (!Array.isArray(sites) || sites.length === 0) return false

  const first_site: unknown = sites[0]
  if (!first_site || typeof first_site !== `object`) return false
  const { species, abc, xyz } = first_site as Record<`species` | `abc` | `xyz`, unknown>
  return (
    Array.isArray(species) && species.length > 0 && (Array.isArray(abc) || Array.isArray(xyz))
  )
}

// Why a JSON species entry is unusable, else undefined. A non-element symbol is most likely a
// pymatgen DummySpecies (`X`, `Xa`), which has no element to draw.
const json_species_issue = (entry: Record<string, unknown>): string | undefined => {
  const { element, occu, oxidation_state } = entry
  if (!species_symbol(entry)) {
    return typeof element === `string` && element
      ? `${element} is not an element (pymatgen DummySpecies are not supported)`
      : `expected an element symbol`
  }
  if (occu != null && !(is_finite_number(occu) && occu >= 0))
    return `occu must be a finite number >= 0`
  if (oxidation_state != null && !Number.isFinite(oxidation_state))
    return `oxidation_state must be a finite number or null`
  return undefined
}

// A JSON site's species as Species: pymatgen writes oxidation_state null or not at all for
// undecorated species (read as absent; 0 is Fe0+ and kept) and hydrogen isotopes as elements D
// and T, hand-written JSON may omit occu or give bare symbols. Values are checked since export and rendering do arithmetic on them.
export function json_species(species: unknown, where: string): Species[] {
  if (!Array.isArray(species) || !species.length) throw new Error(`${where} has no species`)
  return species.map((raw: unknown) => {
    const given = typeof raw === `string` ? { element: raw } : raw
    const invalid = (issue: string) =>
      new Error(`${where} has an invalid species: ${JSON.stringify(raw)} (${issue})`)
    if (!is_plain_object(given)) throw invalid(`expected an element symbol or object`)
    const { element } = given
    const entry =
      element === `D` || element === `T` ? { ...given, element: `H`, isotope: element } : given
    const issue = json_species_issue(entry)
    if (issue) throw invalid(issue)
    const { occu, oxidation_state, ...rest } = entry
    return {
      ...rest,
      occu: occu ?? 1,
      ...(oxidation_state == null ? {} : { oxidation_state }),
    } as Species
  })
}

// Validate the supplied coordinates before conversion: multiplying a null component by a
// lattice length silently places that atom at zero. Older pymatgen sites may omit the label.
const json_site = (site: StructureLike['sites'][number], idx: number) => {
  const where = `JSON site ${display_idx(idx)}`
  if (!is_plain_object(site)) throw new Error(`${where} is not an object`)
  for (const key of [`abc`, `xyz`] as const) {
    if (site[key] != null && !math.is_finite_vec3(site[key]))
      throw new Error(`${where} ${key} must contain 3 finite numbers`)
  }
  const species = json_species(site.species, where)
  const label = typeof site.label === `string` ? site.label : `${species[0].element}${idx + 1}`
  return { ...site, species, label, properties: site.properties ?? {} }
}

// Promote a structure-like JSON object to an AnyStructure: the lattice is rebuilt from its
// matrix (pbc kept when declared), every site gets abc and xyz, and periodic fractional
// coordinates wrap into [0, 1) unless `wrap: false` (trajectory frames stay as written).
export function structure_from_json(
  raw: StructureLike,
  { wrap = true }: { wrap?: boolean } = {},
): AnyStructure {
  const { lattice: raw_lattice, sites: raw_sites, ...rest } = raw
  if (!raw_lattice) {
    const sites = raw_sites.map((raw_site, idx) => {
      const site = json_site(raw_site, idx)
      if (!site.xyz)
        throw new Error(
          `JSON site ${display_idx(idx)} has no xyz and the structure has no lattice`,
        )
      return { ...site, xyz: site.xyz, abc: site.abc ?? ([0, 0, 0] as Vec3) }
    })
    return { ...rest, sites }
  }
  const matrix = mat3x3_from_rows(raw_lattice.matrix, `JSON lattice matrix`)
  const pbc = raw_lattice.pbc ?? undefined
  if (pbc !== undefined && !is_pbc(pbc))
    throw new Error(`JSON lattice pbc must be 3 booleans, got ${JSON.stringify(pbc)}`)
  const lattice = make_lattice(matrix, pbc)
  const frac_to_cart = math.create_frac_to_cart(lattice.matrix)
  const cart_to_frac = cart_to_frac_with_fallback(matrix, { context: `JSON lattice` }).convert
  const sites = raw_sites.map((raw_site, idx) => {
    const site = json_site(raw_site, idx)
    if (site.abc && site.xyz) return { ...site, abc: site.abc, xyz: site.xyz }
    if (site.abc) return { ...site, abc: site.abc, xyz: frac_to_cart(site.abc) }
    if (site.xyz) return { ...site, xyz: site.xyz, abc: cart_to_frac(site.xyz) }
    throw new Error(`JSON site ${display_idx(idx)} has neither abc nor xyz coordinates`)
  })
  const structure = { ...rest, lattice, sites }
  return wrap ? normalize_fractional_coords(structure) : structure
}
