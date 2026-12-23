import { is_finite_number } from '#lib/utils.ts'
import { is_plain_object } from 'svelte-widgets/utils'
import { display_idx } from '#lib/labels.ts'
import { element_core } from '#lib/element/core.ts'
import { ase_velocity } from '#lib/trajectory/parse/ase.ts'
import { get_electro_neg_formula } from '#lib/composition/format.ts'
import { format_species_key } from '#lib/composition/parse.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import type { AnyStructure, Crystal, Site, Species } from '#lib/structure/index.ts'
import type { SymmetryDataset } from '#lib/symmetry/analyze.ts'
import {
  has_lattice_matrix,
  has_usable_lattice,
  lattice_unavailable_reason,
} from './validation.ts'
import { get_element_counts } from './density.ts'
import { is_disordered_site, OCCUPANCY_TOL } from './partial-occupancy.ts'
import { wrap_frac_coord } from './pbc.ts'
import { species_key, structure_json_data } from './site.ts'
import { ADP_COMPONENTS, site_adp } from './thermal-ellipsoids.ts'

// Filename-safe text: HTML tags stripped, filesystem-invalid characters replaced by `_`,
// underscore runs condensed, no leading or trailing underscore
const sanitize_filename_part = (text: string): string =>
  text
    .replaceAll(/<\/?[^>]+>/g, ``)
    .replaceAll(/[/\\:*?"<>|]/g, `_`)
    .replaceAll(/_+/g, `_`)
    .replaceAll(/^_|_$/g, ``)

// Plain-text formula (HTML subscripts would land in filenames and file headers), or undefined
// when the composition is unknown
const plain_formula = (structure: AnyStructure): string | undefined => {
  const formula = get_electro_neg_formula(structure, { plain_text: true })
  return formula && formula !== `Unknown` ? formula : undefined
}

// `<id>-<formula>-<space group>-<lattice system>-<n>sites.<extension>` from whatever metadata
// the structure carries; no extension yields the bare basename (for exporters that append
// their own, e.g. OBJ + MTL pairs)
export function create_structure_filename(
  structure: AnyStructure | undefined,
  extension?: string,
): string {
  const suffix = extension ? `.${extension}` : ``
  if (!structure) return `structure${suffix}`
  const symmetry =
    `symmetry` in structure && is_plain_object(structure.symmetry)
      ? structure.symmetry
      : undefined
  // widened: lattice_system is optional metadata that LatticeType does not declare
  const lattice: Record<string, unknown> | undefined =
    `lattice` in structure && is_plain_object(structure.lattice)
      ? structure.lattice
      : undefined
  const parts = [
    structure.id,
    plain_formula(structure)?.replaceAll(` `, ``),
    typeof symmetry?.space_group_symbol === `string`
      ? symmetry.space_group_symbol.replaceAll(` `, ``)
      : undefined,
    typeof lattice?.lattice_system === `string` ? lattice.lattice_system : undefined,
  ]
    .map((part) => (part ? sanitize_filename_part(part) : ``))
    .filter(Boolean)
  if (structure.sites.length > 0) parts.push(`${structure.sites.length}sites`)
  return `${parts.length > 0 ? parts.join(`-`) : `structure`}${suffix}`
}

// Shown by the export panes when XYZ export writes `occu` lines (HTML, see xyz_writes_occu)
export const XYZ_DISORDER_NOTE = `XYZ writes each disordered or mixed-valence site as one line per species with an <code>occu</code> column: matterviz merges them back into one site, ASE, OVITO and VMD show stacked full atoms.`

// Omit unoccupied species, except when they are the only records for a site.
const xyz_species = (species: Site[`species`]): Site[`species`] => {
  if (!species.some(({ occu }) => occu === 0)) return species
  const present = species.filter(({ occu }) => occu !== 0)
  return present.length ? present : species
}

// XYZ charges go in an `oxidation_state` column (ASE rejects pymatgen's `Fe2+` symbols), and
// only when every species has one, as the CIF writer's oxidation loop does
const xyz_writes_charges = ({ sites }: AnyStructure): boolean =>
  sites.every(({ species }) =>
    xyz_species(species).every(({ oxidation_state }) => Number.isFinite(oxidation_state)),
  )

// Whether XYZ export writes `occu` lines (see XYZ_DISORDER_NOTE): a disordered site is one
// line per species at the site's position, each with its `occu`, as is a mixed-valence one
// (Fe2+ 0.5, Fe3+ 0.5) when charges are written. An overfull site (Fe 1.5, or Fe2+ 0.8 with
// Fe3+ 0.8) is kept as written too.
export const xyz_writes_occu = (structure: AnyStructure): boolean => {
  const has_charges = xyz_writes_charges(structure)
  return structure.sites.some((site) => {
    const species = xyz_species(site.species)
    return (
      is_disordered_site({ species }) ||
      (has_charges && species.length > 1) ||
      species.reduce((sum, { occu }) => sum + occu, 0) > 1 + OCCUPANCY_TOL
    )
  })
}

// POSCAR holds one fully occupied element per site, so a disordered site has no faithful
// representation there: refuse it rather than silently write a full atom of its first species
// (extXYZ writes it as `occu` lines, see XYZ_DISORDER_NOTE).
const disordered_site_error = (site: Site, idx: number): string =>
  `Site ${display_idx(idx)} has partial or mixed occupancy (${site.species
    .map(({ element, occu }) => `${element}:${occu}`)
    .join(`, `)}); export as CIF or JSON to keep it`
// The first site a text format cannot write: one naming no element (the `X` written for it
// is a dummy no reader accepts back) or, for the one-element-per-site formats, a disordered one
const site_export_reason = (
  structure: AnyStructure,
  ordered_only: boolean,
): string | undefined => {
  for (const [idx, site] of structure.sites.entries()) {
    if (!site.species.length) return `Site ${display_idx(idx)} has no species`
    if (site.species.some((spec) => !spec?.element))
      return `Site ${display_idx(idx)} has a species with no element`
    if (site.species.some(({ occu }) => occu !== undefined && !Number.isFinite(occu)))
      return `Site ${display_idx(idx)} has a non-finite occupancy`
    if (ordered_only && is_disordered_site(site)) return disordered_site_error(site, idx)
  }
  return undefined
}

// cart→frac converter built on first use: a singular lattice (extXYZ `Lattice="... 0 0 0"`)
// has no inverse, and a site that already carries abc never needs one
const lazy_cart_to_frac = (matrix: Matrix3x3): ((xyz: Vec3) => Vec3) => {
  let convert: ((xyz: Vec3) => Vec3) | undefined
  return (xyz) => (convert ??= math.create_cart_to_frac(matrix))(xyz)
}

const has_coords = (coords: unknown): coords is number[] =>
  Array.isArray(coords) && coords.length >= 3
const coordinate_error = (idx: number): string =>
  `No valid coordinates found for site ${display_idx(idx)}; expected three finite numeric components`
// The requested coordinate kind when present, else the other one it would be converted from
const valid_export_coords = (site: Site, fractional: boolean): boolean => {
  const [preferred, fallback] = fractional ? [site.abc, site.xyz] : [site.xyz, site.abc]
  const coords = has_coords(preferred) ? preferred : fallback
  return Array.isArray(coords) && math.is_finite_vec3_like(coords.slice(0, 3))
}

function coordinate_export_unavailable_reason(
  structure: AnyStructure | undefined,
  fractional: boolean,
): string | undefined {
  if (!structure) return `No structure loaded`
  const invalid_idx = structure.sites.findIndex(
    (site) => !valid_export_coords(site, fractional),
  )
  if (invalid_idx !== -1) return coordinate_error(invalid_idx)
  // XYZ may omit a cell, but must validate one it writes or uses to convert abc.
  if (
    fractional ||
    (`lattice` in structure && structure.lattice) ||
    structure.sites.some((site) => !has_coords(site.xyz))
  ) {
    return lattice_unavailable_reason(
      structure,
      fractional && structure.sites.some((site) => !has_coords(site.abc)),
    )
  }
  return undefined
}

// Existing fractional coordinates allow exporting a singular cell without inverting it.
export const fractional_export_unavailable_reason = (
  structure?: AnyStructure,
): string | undefined =>
  coordinate_export_unavailable_reason(structure, true) ??
  (structure && site_export_reason(structure, false))
export const poscar_export_unavailable_reason = (
  structure?: AnyStructure,
): string | undefined =>
  fractional_export_unavailable_reason(structure) ??
  (structure && (site_export_reason(structure, true) ?? constraint_reason(structure, false)))
export const xyz_export_unavailable_reason = (structure?: AnyStructure): string | undefined =>
  coordinate_export_unavailable_reason(structure, false) ??
  (structure &&
    (site_export_reason(structure, false) ??
      xyz_column_clash(structure) ??
      constraint_reason(structure, true)))

// Fractional coordinates from abc, else converted from xyz. Invalid present abc must not
// silently switch the authoritative coordinate source or write NaN into the exported file.
function get_frac_coords(
  site: Site,
  cart_to_frac: (xyz: Vec3) => Vec3,
  idx: number,
): number[] {
  if (!valid_export_coords(site, true)) throw new Error(coordinate_error(idx))
  if (has_coords(site.abc)) return site.abc.slice(0, 3)
  return cart_to_frac(site.xyz.slice(0, 3) as Vec3)
}

// A site's force vector, or null when it carries none. Non-finite components disqualify the
// whole vector: half a force is not a force.
const site_force = (site: Site): number[] | null => {
  const force = site.properties?.force
  if (!Array.isArray(force) || force.length < 3) return null
  const vec = force.slice(0, 3).map(Number)
  return vec.every(Number.isFinite) ? vec : null
}

// The 8 free/fixed triples of a site's three axes, indexed by their bits (axis 0 lowest)
const FLAG_TRIPLES = Array.from({ length: 8 }, (_, bits) =>
  [1, 2, 4].map((bit) => (bits & bit) > 0),
)

// Every site's per-axis motion flags (default free) in the basis asked for, or undefined when
// no site has any. Flags are stored as their file gave them: per lattice vector (POSCAR), or
// per Cartesian axis and marked `constraint_basis: 'cartesian'` (extXYZ move_mask, QE,
// FHI-aims). Converting, a target vector is free when it has no component along a fixed source
// axis, and the free ones must span what the free source axes do (as many of each), else the
// site is `null`: that basis cannot express its constraint. Converted once per triple.
function site_move_flags(
  structure: AnyStructure,
  cartesian: boolean,
): (boolean[] | null)[] | undefined {
  const flagged = (site: Site) => Array.isArray(site.properties?.selective_dynamics)
  if (!structure.sites.some(flagged)) return undefined
  const matrix = `lattice` in structure ? structure.lattice?.matrix : undefined
  let converted: (boolean[] | null)[] | undefined
  const convert = (lattice: Matrix3x3) => {
    // The target basis vectors in source components. A singular cell gives the Cartesian axes
    // none: NaN rows are free only under all-free flags, so just the mixed triples are null.
    const rows = !cartesian
      ? lattice
      : has_usable_lattice(structure)
        ? math.inverse_3x3(lattice)
        : lattice.map((row) => row.map(() => NaN))
    return FLAG_TRIPLES.map((flags) => {
      const free = rows.map((vec) => {
        const tol = 1e-8 * Math.hypot(...vec)
        return flags.every((axis_free, axis) => axis_free || Math.abs(vec[axis]) <= tol)
      })
      return free.filter(Boolean).length === flags.filter(Boolean).length ? free : null
    })
  }
  return structure.sites.map((site) => {
    const stored: unknown = site.properties?.selective_dynamics
    if (!Array.isArray(stored)) return FLAG_TRIPLES[7]
    const bits = [1, 2, 4].reduce(
      (sum, bit, axis) => sum + (stored[axis] === false ? 0 : bit),
      0,
    )
    const in_basis = (site.properties?.constraint_basis === `cartesian`) === cartesian
    if (in_basis || matrix?.length !== 3) return FLAG_TRIPLES[bits]
    return (converted ??= convert(matrix))[bits]
  })
}
const constraint_reason = (
  structure: AnyStructure,
  cartesian: boolean,
): string | undefined => {
  const idx = site_move_flags(structure, cartesian)?.indexOf(null) ?? -1
  if (idx === -1) return undefined
  const [stored, target] = cartesian
    ? [`lattice vectors`, `Cartesian`]
    : [`Cartesian axes`, `lattice-vector`]
  return `Site ${display_idx(idx)} is constrained along ${stored} in a way ${target} flags cannot express`
}
const flag_columns = (flags?: boolean[] | null): string[] =>
  (flags ?? []).map((free) => (free ? `T` : `F`))

// Columns written by name elsewhere in the extXYZ header, or reserved by the format
const XYZ_RESERVED_PROPERTIES = new Set([
  `species`,
  `pos`,
  `occu`,
  `oxidation_state`,
  `force`,
  `forces`,
  `selective_dynamics`,
  `move_mask`,
])

// Other site properties that are a finite number (1 column) or 3-vector (3 columns) on EVERY
// site (velocities, charges, magmoms, LAMMPS ids), so an export keeps the file's per-atom data.
// The reader's `momentum` and `mass` go back out as ASE's `momenta` and `masses`, minus the
// `velocity` the reader derived from them (a differing explicit velocity is kept: on reimport
// it wins).
const ASE_COLUMN_NAMES = new Map([
  [`momentum`, `momenta`],
  [`mass`, `masses`],
])
function numeric_site_columns(
  structure: AnyStructure,
): { key: string; name: string; ncols: 1 | 3 }[] {
  const first = structure.sites[0]?.properties ?? {}
  const columns = Object.keys(first).flatMap((key) => {
    if (XYZ_RESERVED_PROPERTIES.has(key) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return []
    const ncols: 1 | 3 = typeof first[key] === `number` ? 1 : 3
    const fits = structure.sites.every(({ properties }) => {
      const value = properties?.[key]
      return ncols === 1
        ? is_finite_number(value)
        : Array.isArray(value) && math.is_finite_vec3_like(value)
    })
    return fits ? [{ key, name: ASE_COLUMN_NAMES.get(key) ?? key, ncols }] : []
  })
  const has_momenta = columns.some(({ key }) => key === `momentum`)
  // the reader divides by the masses the file holds: recorded ones only if written
  const mass_written = columns.some(({ key }) => key === `mass`)
  const derived =
    has_momenta &&
    structure.sites.every((site) => velocity_is_momentum_derived(site, mass_written))
  return derived ? columns.filter(({ key }) => key !== `velocity`) : columns
}

// Whether a site's velocity is exactly the one the extXYZ reader derives from its momentum
// (with the recorded mass if the file holds a mass column, else the standard atomic mass)
const velocity_is_momentum_derived = (
  { species, properties }: Site,
  mass_written: boolean,
): boolean => {
  const { velocity, momentum, mass } = properties ?? {}
  if (!Array.isArray(velocity) || !math.is_finite_vec3_like(momentum))
    return velocity === undefined
  const recorded = mass_written && typeof mass === `number` ? mass : undefined
  const atomic_mass = recorded ?? element_core.get(species[0]?.element)?.atomic_mass
  if (!atomic_mass) return false
  return velocity.every(
    (component, idx) => component === ase_velocity(momentum[idx], atomic_mass),
  )
}

// A written column the extXYZ readers would take for another: they match names
// case-insensitively and reject a repeat, so `magmom` and `MAGMOM` make the file unreadable
function xyz_column_clash(structure: AnyStructure): string | undefined {
  const taken = new Set(XYZ_RESERVED_PROPERTIES)
  for (const { key, name } of numeric_site_columns(structure)) {
    if (taken.has(name.toLowerCase()))
      return `Site property '${key}' clashes with another extXYZ column (names are case-insensitive); rename it`
    taken.add(name.toLowerCase())
  }
  return undefined
}

// Extended XYZ with a Properties= header so the columns beyond `species x y z` (forces,
// motion constraints) and the cell survive a round trip. The comment holds only key=value
// pairs: readers (ASE) take bare words such as an id or formula for boolean flags.
export function structure_to_xyz_str(structure?: AnyStructure): string {
  if (!structure?.sites) throw new Error(`No structure or sites to export`)
  const reason = xyz_export_unavailable_reason(structure)
  if (reason) throw new Error(`XYZ export: ${reason}`)
  const lattice = `lattice` in structure ? structure.lattice : undefined
  const lattice_matrix = lattice?.matrix?.length === 3 ? lattice.matrix : null

  // Forces are all-or-nothing: padding the sites that lack one with zeros would report a
  // relaxed atom where the data simply says nothing. Constraints do have a meaningful default
  // (free to move), which is the same assumption the POSCAR exporter makes.
  const forces = structure.sites.map(site_force)
  const has_forces = forces.length > 0 && forces.every((force) => force !== null)
  const move_flags = site_move_flags(structure, true)
  const extra_columns = numeric_site_columns(structure)
  const has_charges = xyz_writes_charges(structure)
  const has_occu = xyz_writes_occu(structure)

  const comment_parts: string[] = []
  if (lattice_matrix) {
    const values = lattice_matrix.flat().map((value) => value.toFixed(8))
    comment_parts.push(`Lattice="${values.join(` `)}"`)
  }
  const property_cols = [`species:S:1`, `pos:R:3`]
  if (has_occu) property_cols.push(`occu:R:1`)
  if (has_charges) property_cols.push(`oxidation_state:R:1`)
  if (has_forces) property_cols.push(`forces:R:3`)
  // Per-axis `move_mask:L:3`, which is what ASE itself writes for a FixCartesian constraint
  // and reads back as one. The whole-atom `move_mask:L:1` cannot express a partial `T F T`:
  // ASE collapses it to "this atom may move" and yields FixAtoms([]), i.e. no constraint.
  if (move_flags) property_cols.push(`move_mask:L:3`)
  for (const { name, ncols } of extra_columns) property_cols.push(`${name}:R:${ncols}`)
  comment_parts.push(`Properties=${property_cols.join(`:`)}`)
  // pbc rides along with the cell: an aperiodic axis is only meaningful when there is one
  if (lattice_matrix) {
    const pbc = lattice?.pbc ?? [true, true, true]
    comment_parts.push(`pbc="${pbc.map((flag) => (flag ? `T` : `F`)).join(` `)}"`)
  }

  const frac_to_cart = lattice_matrix ? math.create_frac_to_cart(lattice_matrix) : null
  const atom_lines: string[] = []
  for (const [site_idx, site] of structure.sites.entries()) {
    // xyz is authoritative; abc is converted when xyz is missing (see get_frac_coords for
    // why a site with neither throws)
    const coords = has_coords(site.xyz)
      ? site.xyz.slice(0, 3)
      : has_coords(site.abc)
        ? frac_to_cart?.(site.abc)
        : undefined
    if (!coords || !math.is_finite_vec3_like(coords))
      throw new Error(coordinate_error(site_idx))
    const position = coords.map((coord) => coord.toFixed(8)).join(` `)
    const columns: string[] = []
    if (has_forces) columns.push(...(forces[site_idx] ?? []).map((val) => val.toFixed(8)))
    columns.push(...flag_columns(move_flags?.[site_idx]))
    // full precision: arbitrary per-atom data, not coordinates on a 1e-8 grid
    for (const { key } of extra_columns)
      columns.push(...[site.properties[key]].flat().map(String))
    const tail = columns.length > 0 ? ` ${columns.join(` `)}` : ``
    const all_species = xyz_species(site.species)
    const written = has_occu ? all_species : all_species.slice(0, 1)
    for (const { element, occu, oxidation_state } of written) {
      const occu_col = has_occu ? ` ${occu ?? 1}` : ``
      const charge_col = has_charges ? ` ${oxidation_state}` : ``
      atom_lines.push(`${element} ${position}${occu_col}${charge_col}${tail}`)
    }
  }
  return [String(atom_lines.length), comment_parts.join(` `), ...atom_lines].join(`\n`)
}

// CIF data block name: the alphabetical formula with occupancies rounded to integers
// (`FeLiO4P`), else the id reduced to the alphanumerics and underscores a block name allows,
// else `structure`
function get_cif_block_name(structure: AnyStructure): string {
  const formula = Object.entries(get_element_counts(structure))
    .toSorted(([elem_a], [elem_b]) => elem_a.localeCompare(elem_b))
    .map(([element, amount]) => {
      const count = Math.round(amount ?? 0)
      return count === 0 ? `` : count === 1 ? element : `${element}${count}`
    })
    .join(``)
  if (formula) return formula
  return structure.id
    ? structure.id.replaceAll(/[^a-zA-Z0-9_]/g, `_`).replaceAll(/_+/g, `_`)
    : `structure`
}

// Quote a CIF value that whitespace would split, whose first char reads as syntax, that
// starts with a reserved word (an unquoted `data_1` label opens a new data block) or that is
// an unset placeholder (an unquoted `?` label reads back as no label)
const cif_token = (value: string): string =>
  !/\s|^[_#$'";[\]]|^(?:data|loop|save|global|stop)_|^[.?]$/i.test(value)
    ? value
    : value.includes(`'`)
      ? `"${value}"`
      : `'${value}'`

// `label` when free, else `${label}_k` with the smallest k not in `taken`; claims the result
const claim_free_label = (label: string, taken: Set<string>): string => {
  let unique = label
  for (let suffix = 1; taken.has(unique); suffix++) unique = `${label}_${suffix}`
  taken.add(unique)
  return unique
}

// Unique CIF site labels (_atom_site_label must identify one row): a label's first occurrence
// stays verbatim and repeats take the smallest free `_k` suffix (Na, Na_1, Na_2), as parse_cif
// names symmetry images. Every input label is reserved first, so no suffix clashes with one.
const unique_cif_labels = (labels: readonly string[]): string[] => {
  const taken = new Set(labels)
  const written = new Set<string>()
  return labels.map((label) => {
    if (written.has(label)) return claim_free_label(label, taken)
    written.add(label)
    return label
  })
}

// CIF and POSCAR write fractional coordinates against the cell, so both need a lattice matrix
function require_lattice(structure: AnyStructure | undefined, format: string): Crystal {
  if (!structure?.sites) throw new Error(`No structure or sites to export`)
  if (!has_lattice_matrix(structure)) {
    throw new Error(`${format} export: ${lattice_unavailable_reason(structure)}`)
  }
  return structure
}

// Why a structure can't be written as a symmetrized CIF. Moments and ADPs are P1-only:
// moyo's space group ignores magnetic order (an AFM cell's moments would be overwritten by their
// images), and ADPs would need checking against each site symmetry.
export const symmetrized_cif_unavailable_reason = (
  structure?: AnyStructure,
  sym_data?: SymmetryDataset | null,
): string | undefined => {
  if (!sym_data) return `No symmetry analysis available`
  if (
    structure?.sites.some(
      ({ properties }) =>
        math.is_finite_vec3(properties?.magmom) &&
        properties.magmom.some((comp) => comp !== 0),
    )
  )
    return `Magnetic moments need the P1 CIF (the space group ignores magnetic order)`
  if (structure?.sites.some((site) => site_adp(site)))
    return `Displacement parameters (ADPs) need the P1 CIF`
  return fractional_export_unavailable_reason(structure)
}

// Translation component as the shortest fraction within 1e-6 (`1/2`, `5/6`), else 8 decimals
function format_symop_shift(shift: number): string {
  for (let denominator = 1; denominator <= 1000; denominator++) {
    const numerator = Math.round(shift * denominator)
    if (Math.abs(shift - numerator / denominator) < 1e-6)
      return denominator === 1 ? `${numerator}` : `${numerator}/${denominator}`
  }
  return shift.toFixed(8)
}

// moyo operation (column-major W, w) as a CIF xyz triplet (`-y+1/2, x-y, z`). shift_sign −1 for
// the (-a, -b, -c) basis a left-handed lattice is written in: x' = −x keeps W and negates w.
function format_symop(rotation: readonly number[], translation: Vec3, shift_sign: number) {
  const mat = math.mat3x3_from_flat_col_major(rotation)
  return mat
    .map((row, dim) => {
      const terms = row.flatMap((coef, col) => {
        const value = Math.round(coef)
        if (value === 0) return []
        const magnitude = Math.abs(value) === 1 ? `` : Math.abs(value)
        return [`${value < 0 ? `-` : `+`}${magnitude}${`xyz`[col]}`]
      })
      const shift = wrap_frac_coord(shift_sign * translation[dim])
      if (Math.abs(shift) > 1e-6 && Math.abs(shift - 1) > 1e-6)
        terms.push(`+${format_symop_shift(shift)}`)
      return terms.join(``).replace(/^\+/, ``)
    })
    .join(`, `)
}

// Whether the operations are moyo's standard setting, so the H-M symbol names exactly the listed
// ops: same cell volume, and the input -> standardized map x_std = L⁻¹·(x − s) takes the op set
// onto itself (moyo may permute a cubic cell's axes even when the input is standard)
function is_standard_setting({ operations, std_linear, std_origin_shift }: SymmetryDataset) {
  const input_from_std = math.mat3x3_from_flat_col_major(std_linear)
  if (Math.abs(Math.abs(math.det_3x3(input_from_std)) - 1) > 1e-6) return false
  const std_from_input = math.inverse_3x3(input_from_std)
  const origin = math.scale(
    math.mul_3x3_vec3(std_from_input, [...std_origin_shift] as Vec3),
    -1,
  )
  const snap = (val: number) => Math.round(wrap_frac_coord(val) * 1e6) % 1e6
  const op_key = (mat: Matrix3x3, shift: Vec3) =>
    `${mat.flat().map(Math.round).join(`,`)}|${shift.map(snap).join(`,`)}`
  const ops = operations.map(({ rotation, translation }) => ({
    mat: math.mat3x3_from_flat_col_major(rotation),
    shift: translation,
  }))
  const keys = new Set(ops.map(({ mat, shift }) => op_key(mat, shift)))
  return ops.every(({ mat, shift }) => {
    const std_mat = math.dot(math.dot(std_from_input, mat), input_from_std)
    const std_origin_part = math.subtract(origin, math.mul_3x3_vec3(std_mat, origin))
    const std_shift = math.add(math.mul_3x3_vec3(std_from_input, shift), std_origin_part)
    return keys.has(op_key(std_mat, std_shift))
  })
}

// The Cartesian-shortest lattice image of fractional offset `delta` (an exact closest-lattice-
// vector search: in a skewed cell it can lie many cells from the per-component rounded one)
export function nearest_image(
  delta: Vec3,
  converters: math.LatticeConverters,
): { frac: Vec3; dist: number } {
  const { lattice, frac_to_cart, cart_to_frac } = converters
  const cart = math.min_image_displacement([0, 0, 0], frac_to_cart(delta), lattice, converters)
  // delta plus the integer shift the search applied, so it stays exact
  const shift = math.subtract(cart_to_frac(cart), delta).map(Math.round) as Vec3
  return { frac: math.add(delta, shift), dist: Math.hypot(...cart) }
}

// Symmetrized fractional position of orbit representative `rep_idx` (orbit `members`): the
// average of its images under the site stabilizer (ops mapping it nearest itself among its
// orbit, itself on a tie), each moved by a lattice vector onto it. Exactly stabilizer-fixed, so
// a loose-symprec analysis expands back to the structure's own site count instead of a cloud of
// near-duplicate images. An op is dropped at the first member nearer its image (measuring each
// image against the whole orbit took 5 s for 1000 sites).
function symmetrized_rep_abc(
  { operations, input_cell: { positions } }: SymmetryDataset,
  rep_idx: number,
  members: number[],
  lattice: Matrix3x3,
): Vec3 {
  const rep = positions[rep_idx]
  const converters = math.create_lattice_converters(lattice)
  const images = operations.flatMap(({ rotation, translation }) => {
    const image = math.add(
      math.mul_3x3_vec3(math.mat3x3_from_flat_col_major(rotation), rep),
      translation,
    )
    const { frac, dist: rep_dist } = nearest_image(math.subtract(image, rep), converters)
    const nearer = (idx: number) =>
      nearest_image(math.subtract(image, positions[idx]), converters).dist < rep_dist
    return members.some((idx) => idx !== rep_idx && nearer(idx)) ? [] : [math.add(rep, frac)]
  })
  return math.scale(math.add(...images), 1 / images.length)
}

// Original site indices of moyo's asymmetric unit (its `orbits` representatives, with
// split-partial sites merged in) with symmetrized fractional coords. Throws when sym_data was
// computed for another structure: its ops would expand different sites to nonsense.
function asymmetric_unit_sites(
  structure: Crystal,
  sym_data: SymmetryDataset,
): { idx: number; abc: number[] }[] {
  const { orbits, orig_site_indices_by_input_idx: by_input, input_cell } = sym_data
  const cart_to_frac = lazy_cart_to_frac(structure.lattice.matrix)
  const n_covered = by_input.reduce((sum, indices) => sum + indices.length, 0)
  if (n_covered !== structure.sites.length || orbits.length !== by_input.length) {
    throw new Error(
      `CIF export: symmetry data covers ${n_covered} sites, the structure has ${structure.sites.length}`,
    )
  }
  // the ops preserve distances only in the lattice they were found in
  const lattice_shift = Math.max(
    ...structure.lattice.matrix.flatMap((row, row_idx) =>
      row.map((val, col) => Math.abs(val - input_cell.lattice[row_idx][col])),
    ),
  )
  if (lattice_shift > 1e-6) {
    throw new Error(
      `CIF export: the lattice differs from the analyzed one by up to ${lattice_shift} A`,
    )
  }
  // each site's lattice offset from where the analysis saw it (input cell), kept on export
  const offsets = by_input.map((indices, input_idx) =>
    indices.map((idx) => {
      const site = structure.sites[idx]
      if (species_key(site.species) !== sym_data.site_species_keys[idx]) {
        throw new Error(
          `CIF export: site ${display_idx(idx)} is ${species_key(site.species)}, the symmetry analysis saw ${sym_data.site_species_keys[idx]}`,
        )
      }
      const abc = get_frac_coords(site, cart_to_frac, idx)
      const offset = math.subtract(abc, input_cell.positions[input_idx])
      if (offset.some((delta) => Math.abs(delta - Math.round(delta)) > 1e-6)) {
        throw new Error(
          `CIF export: site ${display_idx(idx)} at ${abc.join(`, `)} is not where the symmetry analysis saw it`,
        )
      }
      return { idx, offset }
    }),
  )
  const members = Map.groupBy(orbits.keys(), (idx) => orbits[idx])
  return offsets.flatMap((site_offsets, input_idx) => {
    if (orbits[input_idx] !== input_idx) return []
    const sym_abc = symmetrized_rep_abc(
      sym_data,
      input_idx,
      members.get(input_idx) ?? [],
      structure.lattice.matrix,
    )
    return site_offsets.map(({ idx, offset }) => ({ idx, abc: math.add(sym_abc, offset) }))
  })
}

// CIF of a crystal: P1 with every site, or given sym_data (null throws: analysis missing) the
// asymmetric unit plus the space group's operations, from which parse_cif and pymatgen
// regenerate every site. Written in the input setting, so the file keeps the user's exact cell
// and coordinates (moyo's standardized cell is rotated, refined and re-originated). The H-M
// symbol only appears when that setting is moyo's standard one (else it would name unlisted
// ops); the IT number is setting-independent. Images get parse_cif's `_k` label suffixes.
export function structure_to_cif_str(
  input?: AnyStructure,
  sym_data?: SymmetryDataset | null,
): string {
  const structure = require_lattice(input, `CIF`)
  const reason =
    sym_data === undefined
      ? fractional_export_unavailable_reason(structure)
      : symmetrized_cif_unavailable_reason(structure, sym_data)
  if (reason) throw new Error(`CIF export: ${reason}`)
  const { lattice } = structure
  const params = math.compute_lattice_params(lattice.matrix)
  // CIF stores only cell parameters, which readers rebuild as a right-handed cell, so a
  // left-handed lattice (det < 0) would come back mirrored. Its sites are written against
  // the right-handed basis (-a, -b, -c) with the same parameters instead: negated, wrapped
  // fractional coords keep every Cartesian position and the structure's handedness.
  const left_handed = math.det_3x3(lattice.matrix) < 0
  const cart_to_frac = lazy_cart_to_frac(lattice.matrix)
  const written = sym_data
    ? asymmetric_unit_sites(structure, sym_data)
    : structure.sites.map((site, idx) => ({
        idx,
        abc: get_frac_coords(site, cart_to_frac, idx),
      }))
  // The data block header is required by the CIF spec (and pymatgen)
  const lines = [
    `# CIF file generated by MatterViz`,
    `data_${get_cif_block_name(structure)}`,
    ``,
    ...([`a`, `b`, `c`, `alpha`, `beta`, `gamma`] as const).map(
      (key, idx) => `_cell_${idx < 3 ? `length` : `angle`}_${key} ${params[key].toFixed(8)}`,
    ),
  ]

  if (sym_data) {
    if (!left_handed && is_standard_setting(sym_data))
      lines.push(`_space_group_name_H-M_alt '${sym_data.hm_symbol}'`)
    lines.push(`_space_group_IT_number ${sym_data.number}`)
  } else if (`symmetry` in structure && is_plain_object(structure.symmetry)) {
    const { space_group_number, space_group_symbol } = structure.symmetry
    if (typeof space_group_symbol === `string` && space_group_symbol) {
      // Quote H-M symbols: their spaces (e.g. 'F m -3 m') would break CIF tokenization
      lines.push(`_space_group_name_H-M_alt '${space_group_symbol}'`)
    }
    if (
      (typeof space_group_number === `number` || typeof space_group_number === `string`) &&
      space_group_number
    ) {
      lines.push(`_space_group_IT_number ${space_group_number}`)
    }
  }

  // Elements only and occupancy-weighted, like pymatgen's CifWriter: without it pymatgen
  // cannot check a file with charged type symbols against its composition
  const formula = plain_formula(structure)
  if (formula) lines.push(`_chemical_formula_sum ${cif_token(formula)}`)

  // Decorated species always get charged type symbols (parse_cif reads them back). The
  // _atom_type loop pymatgen's CifParser decorates from is written only when every species is
  // decorated (like its CifWriter): it strips the loop keys' charges (a plain Fe next to Fe3+
  // would read back as Fe3+) and makes every species an ion
  const all_species = written.flatMap(({ idx }) => structure.sites[idx].species)
  const type_symbol = (species: Species): string =>
    format_species_key(species).replace(/^H(?![a-z])/, species.isotope ?? `H`)
  const decorated =
    all_species.length > 0 && all_species.every((spec) => spec.oxidation_state !== undefined)
  if (decorated) {
    const symbols = all_species.map(
      (species) => `${type_symbol(species)} ${species.oxidation_state}`,
    )
    lines.push(``, `loop_`, `_atom_type_symbol`, `_atom_type_oxidation_number`)
    for (const row of new Set(symbols)) lines.push(`  ${row}`)
  }

  const shift_sign = left_handed ? -1 : 1
  lines.push(
    ``,
    // P1: an explicit identity-only symmetry-ops loop (like pymatgen's CifWriter), since the
    // sites are the full list and parsers would otherwise re-apply the H-M ops
    `loop_`,
    ...(sym_data
      ? [
          `_space_group_symop_operation_xyz`,
          ...sym_data.operations.map(
            ({ rotation, translation }) =>
              `  '${format_symop(rotation, translation, shift_sign)}'`,
          ),
        ]
      : [`_symmetry_equiv_pos_as_xyz`, `  'x, y, z'`]),
    ``,
    `loop_`,
    `_atom_site_label`,
    `_atom_site_type_symbol`,
    `_atom_site_fract_x`,
    `_atom_site_fract_y`,
    `_atom_site_fract_z`,
    `_atom_site_occupancy`,
  )
  // An isotropic U = u·I (a CIF Uiso row reads back as one) is written as _U_iso_or_equiv
  // with adp_type Uiso, not as aniso rows; anisotropic sites list U_eq = tr(U)/3 as Uani.
  // Columns only appear when some site is isotropic, so other exports stay unchanged.
  const adp_info = structure.sites.map((site) => {
    const adp = site_adp(site)
    if (!adp) return null
    const u_eq = (adp[0][0] + adp[1][1] + adp[2][2]) / 3
    // relative 1e-10: parsing Uiso·I through the lattice leaves ~1e-16 relative round-off
    // a zero tensor stays an aniso row: parse_cif reads back only a positive Uiso
    const isotropic =
      u_eq > 0 &&
      adp.every((row, idx) =>
        row.every((val, col) => Math.abs(val - (idx === col ? u_eq : 0)) <= 1e-10 * u_eq),
      )
    return { u_eq, isotropic }
  })
  const has_u_iso = adp_info.some((info) => info?.isotropic)
  if (has_u_iso) lines.push(`_atom_site_U_iso_or_equiv`, `_atom_site_adp_type`)

  // One row per species entry so disordered (multi-species) sites keep every component with
  // its own occupancy. Labels must be unique: a species row's `${site_label}_${spec_idx}`
  // takes the next free `_k` suffix when a site label already uses it.
  const site_labels = unique_cif_labels(
    structure.sites.map((site, idx) => site.label || `${site.species[0].element}${idx + 1}`),
  )
  const taken = new Set(site_labels)
  for (const { idx, abc } of written) {
    const site = structure.sites[idx]
    const coords_str = abc
      .map((coord) => (left_handed ? wrap_frac_coord(-coord) : coord).toFixed(8))
      .join(` `)
    // parse_cif names a merged site after its first row, so that row keeps the site label
    const site_label = site_labels[idx]
    for (const [spec_idx, species] of site.species.entries()) {
      const symbol = type_symbol(species)
      const label = spec_idx
        ? claim_free_label(`${site_label}_${spec_idx}`, taken)
        : site_label
      const occu = (species.occu ?? 1).toFixed(8)
      const info = adp_info[idx]
      const adp_type = info?.isotropic ? `Uiso` : `Uani`
      const adp_cols = has_u_iso ? ` ${info ? `${info.u_eq} ${adp_type}` : `. .`}` : ``
      lines.push(`${cif_token(label)} ${symbol} ${coords_str} ${occu}${adp_cols}`)
    }
  }

  // mCIF moments (μB along a/|a|, b/|b|, c/|c|) and U_ij ADPs (Å²), inverting parse_cif's
  // reads: lattice-basis components f = cart_to_frac(m), and U_ij = ê*_i · U ê*_j with ê*_i
  // the unit reciprocal vectors (U* = N⁻¹ A⁻¹ U A⁻ᵀ N⁻¹, A⁻¹'s rows being a*, b*, c*). The
  // (-a, -b, -c) basis of a left-handed lattice negates f and keeps U.
  const site_loop = (
    tags: string[],
    values_of: (site: Site, idx: number) => number[] | null,
  ) => {
    // written sites only: a symmetrized CIF's rows must name its own labels
    const rows = written.flatMap(({ idx }) => {
      const values = values_of(structure.sites[idx], idx)
      return values ? [`${cif_token(site_labels[idx])} ${values.join(` `)}`] : []
    })
    if (rows.length > 0) lines.push(``, `loop_`, ...tags, ...rows)
  }
  const lengths = [params.a, params.b, params.c].map((len) => (left_handed ? -len : len))
  const moment_keys = [`label`, `crystalaxis_x`, `crystalaxis_y`, `crystalaxis_z`]
  site_loop(
    moment_keys.map((key) => `_atom_site_moment_${key}`),
    ({ properties: { magmom } }) =>
      math.is_finite_vec3(magmom)
        ? cart_to_frac(magmom).map((comp, axis) => comp * lengths[axis])
        : null,
  )
  site_loop(
    [`_atom_site_aniso_label`, ...ADP_COMPONENTS.map((ij) => `_atom_site_aniso_U_${ij}`)],
    (site, idx) => {
      const adp = site_adp(site)
      if (!adp || adp_info[idx]?.isotropic) return null
      // only when needed: a singular lattice can still write its sites' abc
      const units = math
        .reciprocal_lattice(lattice.matrix)
        .map((vec) => math.normalize_vec(vec))
      const along = (axis: string) => units[Number(axis) - 1]
      return ADP_COMPONENTS.map(([row, col]) =>
        math.dot(along(row), math.mul_3x3_vec3(adp, along(col))),
      )
    },
  )

  return lines.join(`\n`)
}

export function structure_to_poscar_str(input?: AnyStructure): string {
  if (!input?.sites) throw new Error(`No structure or sites to export`)
  const reason = poscar_export_unavailable_reason(input)
  if (reason) throw new Error(`POSCAR export: ${reason}`)
  const structure = require_lattice(input, `POSCAR`)
  const { lattice } = structure

  // Title line: the id, else the plain-text formula; scale factor 1.0 since coordinates are
  // written as Direct (fractional)
  // a line break in the id would push the scale factor down a line
  const title =
    [structure.id?.replaceAll(/\s+/g, ` `).trim(), plain_formula(structure)].find(Boolean) ??
    `Generated from structure`
  const lines = [
    title,
    `1.0`,
    // has_lattice_matrix guarantees exactly 3 rows of 3 finite numbers
    ...lattice.matrix.map((vec) => vec.map((coord) => coord.toFixed(8)).join(` `)),
  ]

  // VASP wants one block per species: site indices grouped by element in first-appearance order
  const sites_by_element = Map.groupBy(
    structure.sites.keys(),
    (idx) => structure.sites[idx].species[0].element,
  )
  lines.push(
    [...sites_by_element.keys()].join(` `),
    [...sites_by_element.values()].map((group) => group.length).join(` `),
  )
  const move_flags = site_move_flags(structure, false)
  if (move_flags) lines.push(`Selective dynamics`)
  lines.push(`Direct`)

  const cart_to_frac = lazy_cart_to_frac(lattice.matrix)
  for (const group of sites_by_element.values()) {
    for (const idx of group) {
      const site = structure.sites[idx]
      const columns = get_frac_coords(site, cart_to_frac, idx).map((coord) => coord.toFixed(8))
      columns.push(...flag_columns(move_flags?.[idx]))
      lines.push(columns.join(` `))
    }
  }

  return lines.join(`\n`)
}

export function structure_to_json_str(structure?: AnyStructure): string {
  if (!structure) throw new Error(`No structure to export`)
  return JSON.stringify(structure_json_data(structure), null, 2)
}

// Text export formats: serializer, file extension, MIME type, why a structure can't be written
// (shown as the export pane's disabled reason; the serializer throws it) and a pane label/hint
type StructTextFormatSpec = {
  // sym_data: the viewer's symmetry analysis of `structure` (read by the symmetrized CIF only)
  to_str: (structure?: AnyStructure, sym_data?: SymmetryDataset | null) => string
  ext: string
  mime: string
  unavailable_reason: (
    structure?: AnyStructure,
    sym_data?: SymmetryDataset | null,
  ) => string | undefined
  label: string
  hint: string
}
export const STRUCT_TEXT_FORMATS: Record<
  `json` | `xyz` | `cif` | `cif_symmetrized` | `poscar`,
  StructTextFormatSpec
> = {
  json: {
    to_str: structure_to_json_str,
    ext: `json`,
    mime: `application/json`,
    unavailable_reason: (structure?: AnyStructure) =>
      structure ? undefined : `No structure loaded`,
    label: `JSON`,
    hint: `<a href="https://pymatgen.org" target="_blank">Pymatgen</a> JSON format - Python Materials Genomics structure serialization, widely used in computational materials science`,
  },
  xyz: {
    to_str: structure_to_xyz_str,
    ext: `xyz`,
    mime: `text/plain`,
    unavailable_reason: xyz_export_unavailable_reason,
    label: `XYZ`,
    hint: `<a href="https://wiki.fysik.dtu.dk/ase" target="_blank">ASE</a> extended XYZ format - human-readable atomic coordinates used by the Atomic Simulation Environment`,
  },
  cif: {
    to_str: (structure?: AnyStructure) => structure_to_cif_str(structure),
    ext: `cif`,
    mime: `chemical/x-cif`,
    unavailable_reason: fractional_export_unavailable_reason,
    label: `CIF`,
    hint: `Crystallographic Information File - standard format from the <a href="https://iucr.org" target="_blank">IUCr</a> for crystal structure data exchange, listing every site (space group P1)`,
  },
  cif_symmetrized: {
    // an omitted dataset is missing analysis (undefined would select the P1 path)
    to_str: (structure, sym_data) => structure_to_cif_str(structure, sym_data ?? null),
    ext: `cif`,
    mime: `chemical/x-cif`,
    unavailable_reason: symmetrized_cif_unavailable_reason,
    label: `Symmetrized CIF`,
    hint: `CIF of the symmetry-distinct sites plus the space-group operations that regenerate the rest`,
  },
  poscar: {
    to_str: structure_to_poscar_str,
    ext: `poscar`,
    mime: `text/plain`,
    unavailable_reason: poscar_export_unavailable_reason,
    label: `POSCAR`,
    hint: `<a href="https://vasp.at" target="_blank">VASP</a> POSCAR format - input geometry file for the Vienna Ab initio Simulation Package`,
  },
}

export type StructTextFormat = keyof typeof STRUCT_TEXT_FORMATS
