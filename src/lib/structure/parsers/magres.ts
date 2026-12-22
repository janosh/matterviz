// MAGRES v1 and its JSON representation (CCP-NC/crystvis-js, schemas/magres.json).
// The site tensors use Cartesian coordinates. Keep the matrix as written, including
// the antisymmetric part, until the renderer diagonalizes it.
import { is_plain_object } from 'svelte-widgets/utils'
import { is_elem_symbol } from '#lib/element/helpers.ts'
import {
  create_cart_to_frac,
  is_finite_matrix3x3,
  is_finite_vec3,
  mat3x3_from_flat_row_major,
  type Matrix3x3,
} from '#lib/math.ts'
import type { AnyStructure, Site } from '#lib/structure/index.ts'
import { make_site } from '#lib/structure/site.ts'
import { read_cartesian_tensor } from './nmr-output.ts'
import { make_lattice, parse_float_token } from './shared.ts'

// Only one-site data. Susceptibility is a bulk property and indirect spin
// couplings belong to pairs of sites. Keep decompositions like efg_local distinct.
const quantities = new Map([
  [`ms`, { key: `shielding`, field: `sigma`, unit: `ppm` }],
  [`efg`, { key: `electric_field_gradient`, field: `V`, unit: `au` }],
  [`hf`, { key: `hyperfine`, field: `A`, unit: `MHz` }],
])

export function magres_tensor(tag: string) {
  const [base] = tag.split(`_`, 1)
  const quantity = quantities.get(base)
  if (quantity) return { ...quantity, base, key: quantity.key + tag.slice(base.length) }
}

export const is_magres_content = (content: string) =>
  content.trimStart().startsWith(`#$magres-abinitio-v`)

export const is_magres_json = (raw: unknown) =>
  is_plain_object(raw) &&
  is_plain_object(raw.atoms) &&
  (`magres` in raw || (Array.isArray(raw.atoms.atom) && Array.isArray(raw.atoms.units)))

function read_units(rows: unknown): Map<string, string> {
  const units = new Map<string, string>()
  if (!Array.isArray(rows)) throw new TypeError(`MAGRES expected a list of units`)
  for (const pair of rows) {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      typeof pair[0] !== `string` ||
      typeof pair[1] !== `string`
    )
      throw new Error(`MAGRES expected a quantity and a unit`)
    const [tag, unit] = pair
    if (units.has(tag) && units.get(tag) !== unit)
      throw new Error(`MAGRES conflicting units for ${tag}`)
    units.set(tag, unit)
  }
  return units
}

function atom_ref(ref: unknown): { key: string; label: string; index: number } {
  if (
    !is_plain_object(ref) ||
    typeof ref.label !== `string` ||
    !ref.label.trim() ||
    typeof ref.index !== `number` ||
    !Number.isSafeInteger(ref.index) ||
    ref.index < 0
  )
    throw new Error(`MAGRES expected a site label and a nonnegative integer index`)
  const { label, index } = ref
  return { key: `${label} ${index}`, label, index }
}

export function parse_magres_json(raw: unknown): AnyStructure {
  if (!is_plain_object(raw) || !is_plain_object(raw.atoms))
    throw new Error(`MAGRES missing atoms block`)
  const { atoms, magres = {}, version } = raw
  if (version !== undefined && version !== `1.0`)
    throw new Error(`Unsupported MAGRES JSON version ${JSON.stringify(version)}`)
  const { atom, lattice = [] } = atoms
  if (!Array.isArray(atom) || !atom.length) throw new Error(`MAGRES contains no atoms`)
  if (
    !Array.isArray(lattice) ||
    lattice.length > 1 ||
    (version && !lattice.length) ||
    (lattice.length && !is_finite_matrix3x3(lattice[0]))
  )
    throw new Error(`MAGRES expected one 3×3 lattice`)
  const atom_units = read_units(atoms.units)
  for (const tag of lattice.length ? [`atom`, `lattice`] : [`atom`])
    if (atom_units.get(tag) !== `Angstrom` && atom_units.get(tag) !== `ang`)
      throw new Error(`MAGRES expected units ${tag} Angstrom`)

  const matrix: Matrix3x3 | undefined = lattice[0]
  const to_frac = matrix && create_cart_to_frac(matrix)
  // Index numbers can repeat across labels. The tensor rows may be sparse or
  // shuffled, so neither the index alone nor position in the file identifies a site.
  const sites = new Map<string, Site>()
  for (const row of atom) {
    const { key, label, index } = atom_ref(row)
    if (sites.has(key)) throw new Error(`MAGRES duplicate atom ${key}`)
    const { species, position } = row
    if (typeof species !== `string` || !is_finite_vec3(position))
      throw new Error(`MAGRES expected species and three finite coordinates for ${key}`)
    // CASTEP supports custom species such as H:Mu.
    const [element] = species.split(`:`)
    if (!is_elem_symbol(element)) throw new Error(`MAGRES invalid species ${species}`)
    sites.set(
      key,
      make_site(element, to_frac ? to_frac(position) : [0, 0, 0], position, label, {
        magres_index: index,
        ...(species !== element && { magres_species: species }),
      }),
    )
  }

  if (!is_plain_object(magres)) throw new Error(`MAGRES invalid magres block`)
  const units = read_units(magres.units ?? [])
  const tensor_units: Record<string, string> = {}
  for (const [tag, rows] of Object.entries(magres)) {
    const quantity = magres_tensor(tag)
    if (!quantity) continue
    const { key, field, unit, base } = quantity
    if (!Array.isArray(rows)) throw new TypeError(`MAGRES expected a list of ${tag} tensors`)
    if (!rows.length) continue
    if ((units.get(tag) ?? units.get(base)) !== unit)
      throw new Error(`MAGRES expected units ${tag} ${unit}`)
    tensor_units[key] = unit
    for (const raw_row of rows) {
      const row = is_plain_object(raw_row) ? raw_row : {}
      const { key: ref } = atom_ref(row.atom)
      const site = sites.get(ref)
      if (!site) throw new Error(`MAGRES ${tag} references unknown atom ${ref}`)
      if (Object.hasOwn(site.properties, key))
        throw new Error(`MAGRES duplicate ${tag} tensor for ${ref}`)
      const tensor = row[field]
      if (!is_finite_matrix3x3(tensor))
        throw new Error(`MAGRES expected a finite 3×3 ${tag} tensor for ${ref}`)
      site.properties[key] = tensor
    }
  }
  return {
    sites: [...sites.values()],
    ...(matrix && { lattice: make_lattice(matrix) }),
    properties: { tensor_units },
  }
}

// CASTEP also writes hyperfine matrices in its free-text [magres_old] block.
// Require the MHz marker so a shielding or EFG summary cannot become a hyperfine tensor.
function read_hyperfine(lines: string[]) {
  const rows = []
  for (const section of lines
    .join(`\n`)
    .split(/^Atom:\s*/m)
    .slice(1)) {
    if (!/Iso:.*\(MHz\)/.test(section)) continue
    const [head, ...data] = section.split(`\n`)
    const [label, index] = head.split(/\s+/)
    const start = data.indexOf(`TOTAL tensor`)
    if (start === -1) throw new Error(`MAGRES missing hyperfine tensor for ${head}`)
    const matrix = read_cartesian_tensor(data, start + 1, `MAGRES hyperfine ${head}`)
    rows.push({ atom: { label, index: Number(index) }, A: matrix })
  }
  return rows
}

// Collect the same records as Magres JSON so both formats use one validator and site mapping.
export function parse_magres(content: string): AnyStructure {
  const [header, ...lines] = content.trim().split(/\r?\n/)
  if (header.trimEnd() !== `#$magres-abinitio-v1.0`)
    throw new Error(`MAGRES expected #$magres-abinitio-v1.0 header`)
  const atoms: { units: string[][]; atom: unknown[]; lattice: Matrix3x3[] } = {
    units: [],
    atom: [],
    lattice: [],
  }
  const magres: Record<string, unknown[]> = { units: [] }
  const old_lines: string[] = []
  let block = ``
  for (const raw of lines) {
    const line = raw.split(`#`, 1)[0].trim()
    if (!line) continue
    if (/^(?:\[\/?\w+\]|<\/?\w+>)$/.test(line)) {
      const closing = line[1] === `/`
      const tag = line.slice(closing ? 2 : 1, -1)
      if (closing ? tag !== block : block)
        throw new Error(`MAGRES unexpected block marker ${line}`)
      block = closing ? `` : tag
      continue
    }
    if (block === `magres_old`) old_lines.push(line)
    if (block !== `atoms` && block !== `magres`) continue
    const [tag, ...values] = line.split(/\s+/)
    if (tag === `units`) {
      if (block === `atoms`) atoms.units.push(values)
      else magres.units.push(values)
    } else if (block === `atoms`) {
      if (tag === `lattice`)
        atoms.lattice.push(mat3x3_from_flat_row_major(values.map(parse_float_token)))
      if (tag === `atom`) {
        const [species, label, index, ...xyz] = values
        atoms.atom.push({
          species,
          label,
          index: Number(index),
          position: xyz.map(parse_float_token),
        })
      }
    } else {
      const quantity = magres_tensor(tag)
      if (!quantity) continue
      const [label, index, ...matrix] = values
      magres[tag] ??= []
      magres[tag].push({
        atom: { label, index: Number(index) },
        [quantity.field]: mat3x3_from_flat_row_major(matrix.map(parse_float_token)),
      })
    }
  }
  if (block) throw new Error(`MAGRES unclosed [${block}] block`)
  if (old_lines.length) {
    const hf = read_hyperfine(old_lines)
    if (hf.length) {
      magres.units.push([`hf`, `MHz`])
      magres.hf = [...(magres.hf ?? []), ...hf]
    }
  }
  return parse_magres_json({ atoms, magres })
}
