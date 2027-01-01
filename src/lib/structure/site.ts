// Shared single-species Site construction used by all structure/trajectory/volumetric parsers,
// plus the site-provenance reads every consumer of supercell/image-atom copies shares
import { display_idx } from '#lib/labels.ts'
import type { ElementSymbol } from '#lib/element/index.ts'
import { type Vec3, is_valid_index } from '#lib/math.ts'
import type { AnyStructure, Site, Species } from '#lib/structure/index.ts'
import { element_from_atomic_number } from '#lib/element/helpers.ts'
import type { PreparedVectorGeometry } from './vectors.ts'

// pymatgen-compatible JSON data. Species are written as stored: undecorated ones carry no
// oxidation_state key and 0 round-trips as pymatgen's Fe0+. A site without species fails
// here, as pymatgen and parse_structure_file reject one on read.
export const structure_json_data = (structure: AnyStructure): object => ({
  ...structure,
  sites: structure.sites.map((site, idx) => {
    if (!site.species.length)
      throw new Error(`Site ${display_idx(idx)} has no species, so it has no JSON form`)
    return site
  }),
})

// Only immutable viewer snapshots register a topology identity. Editable structures use
// their actual site records; copying or editing a snapshot deliberately drops this identity.
export const snapshot_topologies = new WeakMap<AnyStructure, object>()
// Channel names survive selective reads so controls can request unloaded properties.
export const available_site_vector_keys = new WeakMap<AnyStructure, readonly string[]>()

// Settings-independent measurements of one immutable display snapshot. Magnitudes keep
// site indices aligned; NaN marks missing data, including invalid scalar overrides.
export type DisplayMetrics = {
  vector_magnitudes: Record<string, { values: Float64Array<ArrayBuffer>; max: number }>
  characteristic_atom_spacing: number
}

// Immutable numeric display snapshots expose individual records only to cold consumers
// (picking, editing, exports). Rendering can read columns without allocating Sites.
export class NumericSites {
  display_metrics?: DisplayMetrics
  vector_geometry?: PreparedVectorGeometry
  private readonly records: Site[] = []
  private readonly positions: Vec3[] = []
  private materialized = false
  private keys: string[] | undefined
  constructor(
    readonly numbers: Uint8Array,
    readonly coordinates: Float64Array,
    readonly vector_keys: readonly string[],
    private readonly identities: Pick<Site, 'species' | 'label'>[],
    readonly scalar_columns?: Record<string, Float64Array>,
  ) {}
  get length(): number {
    return this.numbers.length
  }
  get stride(): number {
    return site_stride(this.vector_keys)
  }
  property_keys(): readonly string[] {
    if (this.keys) return this.keys
    const keys: string[] = []
    for (const [key, values] of Object.entries(this.scalar_columns ?? {}))
      if (values.some(Number.isFinite)) keys.push(key)
    for (const [column, key] of this.vector_keys.entries()) {
      if (Object.hasOwn(this.scalar_columns ?? {}, key)) continue
      for (let idx = 0; idx < this.length; idx++) {
        const offset = idx * this.stride + vector_offset(column)
        if (
          Number.isFinite(this.coordinates[offset]) &&
          Number.isFinite(this.coordinates[offset + 1]) &&
          Number.isFinite(this.coordinates[offset + 2])
        ) {
          keys.push(key)
          break
        }
      }
    }
    return (this.keys = keys)
  }
  position(idx: number): Vec3 {
    const offset = idx * this.stride
    return (this.positions[idx] ??= [
      this.coordinates[offset],
      this.coordinates[offset + 1],
      this.coordinates[offset + 2],
    ])
  }
  element(idx: number): ElementSymbol {
    const element = element_from_atomic_number(this.numbers[idx])
    if (!element)
      throw new Error(`Invalid atomic number ${this.numbers[idx]} at site ${display_idx(idx)}`)
    return element
  }
  get(idx: number): Site | undefined {
    if (!is_valid_index(idx, this.length)) return undefined
    if (this.records[idx]) return this.records[idx]
    let identity = this.identities[idx]
    if (!identity) {
      const element = this.element(idx)
      identity = { species: [{ element, occu: 1 }], label: `${element}${idx + 1}` }
      this.identities[idx] = identity
    }
    const offset = idx * this.stride
    const properties: Record<string, unknown> = {}
    write_site_properties(this, idx, properties)
    return (this.records[idx] = {
      ...identity,
      xyz: this.position(idx),
      abc: [
        this.coordinates[offset + 3],
        this.coordinates[offset + 4],
        this.coordinates[offset + 5],
      ],
      properties,
    })
  }
  materialize(): Site[] {
    if (!this.materialized) {
      for (let idx = 0; idx < this.length; idx++) this.get(idx)
      this.materialized = true
    }
    return this.records
  }
}

// Packed coordinate columns hold xyz and abc per site, then 3 floats per vector property:
// vector_offset is where a vector column starts within a site, site_stride the floats per site
export const vector_offset = (column: number): number => 6 + 3 * column
export const site_stride = (vector_keys: readonly string[]): number =>
  vector_offset(vector_keys.length)

// Display snapshots and editable exports decode the same columns. Scalar values override
// dense vectors of the same name; unrelated record properties remain untouched.
export function write_site_properties(
  columns: Pick<NumericSites, 'coordinates' | 'vector_keys' | 'scalar_columns'>,
  idx: number,
  properties: Record<string, unknown>,
): void {
  const { coordinates, vector_keys, scalar_columns } = columns
  const offset = idx * site_stride(vector_keys)
  for (let column = 0; column < vector_keys.length; column++) {
    const start = offset + vector_offset(column)
    properties[vector_keys[column]] = [
      coordinates[start],
      coordinates[start + 1],
      coordinates[start + 2],
    ]
  }
  for (const key in scalar_columns)
    if (Object.hasOwn(scalar_columns, key)) properties[key] = scalar_columns[key][idx]
}

export const numeric_sites = new WeakMap<object, NumericSites>()
export const site_count = (structure: AnyStructure | null | undefined): number =>
  structure ? (numeric_sites.get(structure)?.length ?? structure.sites?.length ?? 0) : 0
export const get_site = (
  structure: AnyStructure | null | undefined,
  idx: number,
): Site | undefined => {
  if (!structure || idx < 0) return undefined
  const columns = numeric_sites.get(structure)
  return columns ? columns.get(idx) : structure.sites[idx]
}

// A species-only scan of a numeric frame needs one fully occupied species per distinct
// atomic number, without decoding coordinates, labels or properties for every site.
export function site_species(
  structure: AnyStructure,
): (idx: number) => readonly Readonly<Species>[] {
  const columns = numeric_sites.get(structure)
  if (!columns) {
    const { sites } = structure
    return (idx) => sites[idx].species
  }
  const by_number: Species[][] = []
  return (idx) =>
    (by_number[columns.numbers[idx]] ??= [{ element: columns.element(idx), occu: 1 }])
}

export const make_site = (
  element: ElementSymbol,
  abc: Vec3,
  xyz: Vec3,
  label: string,
  properties: Record<string, unknown> = {},
  occu = 1,
): Site => ({ species: [{ element, occu }], abc, xyz, label, properties })

// Only viewer-generated provenance identifies copies; source properties are ordinary data.
export const is_image_site = (site: Site | undefined): boolean =>
  site?.provenance?.image_of !== undefined

// Remove viewer-generated copies, retaining real supercell sites. When filtering, record
// each retained site's input index for highlighting in the original structure.
export function without_image_sites(
  structure: AnyStructure,
  source_indices?: number[],
): AnyStructure {
  if (numeric_sites.has(structure) || !structure.sites.some(is_image_site)) return structure
  const sites = structure.sites.filter((site, idx) => {
    if (is_image_site(site)) return false
    source_indices?.push(idx)
    return true
  })
  return { ...structure, sites }
}

// Index of the site a PBC image copies; every other site is its own source
export const get_image_source_idx = (site: Site | undefined, site_idx: number): number =>
  site?.provenance?.image_of ?? site_idx

// Index of the unit-cell site a displayed site descends from: make_supercell stamps
// `unit_cell_idx` (into the cell it tiled), get_pbc_image_sites stamps `image_of`
// (into the structure it imaged, inheriting any `unit_cell_idx`). Sites with neither are
// their own ancestor.
export const get_orig_site_idx = (site: Site | undefined, site_idx: number): number =>
  site?.provenance?.unit_cell_idx ?? get_image_source_idx(site, site_idx)

// Copy of `structure` with `rows[row_of(site)]` (e.g. host-tool predictions) merged over each
// site's properties
export const merge_site_properties = <Structure extends AnyStructure>(
  structure: Structure,
  rows: readonly (Record<string, unknown> | undefined)[],
  row_of = (_site: Site, site_idx: number): number => site_idx,
): Structure => ({
  ...structure,
  sites: structure.sites.map((site, site_idx) => ({
    ...site,
    properties: { ...site.properties, ...rows[row_of(site, site_idx)] },
  })),
})

// Per-axis motion flags in another basis, `rows` being its vectors in components of the flags'
// own. A new vector is free when it has no component along a fixed axis, and the free ones must
// span what the free axes do (as many of each), else null: that basis cannot express them.
// `rows` must be independent.
export function rebase_motion_flags(
  flags: readonly boolean[],
  rows: readonly (readonly number[])[],
): boolean[] | null {
  const fixed = [0, 1, 2].filter((axis) => !flags[axis]) // extra flags name no axis
  const free = rows.map((vec) => {
    const tol = 1e-8 * Math.hypot(...vec)
    return fixed.every((axis) => Math.abs(vec[axis]) <= tol)
  })
  return free.filter(Boolean).length === 3 - fixed.length ? free : null
}

// Species, isotopes, occupancies and oxidation states of a site, order-independent
export const species_key = (species: Site[`species`]): string =>
  species
    .map(
      ({ element, isotope, occu, oxidation_state }) =>
        `${isotope ?? element}${oxidation_state ?? ``}:${occu}`,
    )
    .toSorted()
    .join(` `)
