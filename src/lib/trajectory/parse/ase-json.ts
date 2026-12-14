// ASE's JSON database, what ase.io.write('x.json', atoms) and ase.db's json backend write:
// `{ "1": row, …, "ids": [1, …], "nextid": n }` with arrays as `{ __ndarray__: [shape, dtype,
// flat] }` or plain lists and calculator results flat on each row. A row reads like an ASE
// .traj frame. SQLite `.db` files are not read.
import * as math from '#lib/math.ts'
import type { StructureLike } from '#lib/structure/parse.ts'
import { checked_site_forces, convert_atomic_numbers } from '#lib/trajectory/helpers.ts'
import { is_plain_object } from 'svelte-widgets/utils'
import { ase_cell, ase_pbc, decode_ndarray } from './ase.ts'
import { ase_stress_metadata, type WarnFn } from './shared.ts'

type AseJsonDb = Record<string, unknown> & { ids: unknown[]; nextid: number }

// At least one row, and every id must key a row object, so an unrelated `{ ids, nextid }`
// payload (a paginated API response) is not taken for one.
export const is_ase_json = (value: unknown): value is AseJsonDb =>
  is_plain_object(value) &&
  Array.isArray(value.ids) &&
  value.ids.length > 0 &&
  Number.isInteger(value.nextid) &&
  value.ids.every((id) => is_plain_object(value[String(id)]))

const ase_json_row = (db: AseJsonDb, idx: number) => {
  const id = db.ids[idx]
  const row = db[String(id)]
  if (!is_plain_object(row)) throw new Error(`ASE JSON row ${id} is missing`)
  return { id, row }
}

// Row `idx`'s cell, undefined for a molecule: its missing cell is all zeros, as in .traj. Lets
// structure-type detection skip decoding the sites.
export const ase_json_cell = (db: AseJsonDb, idx: number): math.Matrix3x3 | undefined => {
  const { cell } = ase_json_row(db, idx).row
  return ase_cell(decode_ndarray(is_plain_object(cell) ? (cell.array ?? cell) : cell))
}

// Row `idx` (0-based into `ids`) as a structure plus metadata. Per-atom forces go on the sites;
// other per-atom arrays (momenta, magmoms, charges) are dropped: ASE's JSON backend rewrites
// the whole file per row, so it holds snapshots, not MD runs.
export function ase_json_frame(
  db: AseJsonDb,
  idx: number,
  warn: WarnFn,
): { structure: StructureLike; metadata: Record<string, unknown> } {
  const { id, row } = ase_json_row(db, idx)
  const numbers = decode_ndarray(row.numbers)
  if (!Array.isArray(numbers)) throw new TypeError(`ASE JSON row ${id} has no valid numbers`)
  const elements = convert_atomic_numbers(numbers)
  const n_atoms = elements.length
  const positions = decode_ndarray(row.positions)
  if (!Array.isArray(positions) || !positions.every(math.is_finite_vec3))
    throw new Error(`ASE JSON row ${id} positions must be finite 3-vectors`)
  if (positions.length !== n_atoms)
    throw new Error(
      `ASE JSON row ${id} has ${positions.length} positions for ${n_atoms} atoms`,
    )
  const matrix = ase_json_cell(db, idx)
  const pbc = ase_pbc(decode_ndarray(row.pbc))
  const forces = checked_site_forces(
    decode_ndarray(row.forces),
    n_atoms,
    `ASE JSON row ${id} forces`,
    warn,
  )
  const sites = elements.map((element, site_idx) => ({
    species: [{ element, occu: 1 }],
    xyz: positions[site_idx],
    properties: forces ? { force: forces[site_idx] } : {},
  }))
  const lattice = matrix && { matrix, pbc }
  const structure: StructureLike = { sites, ...(lattice && { lattice }) }
  const [energy, free_energy, magmom, dipole, stress] = [
    row.energy,
    row.free_energy,
    row.magmom,
    row.dipole,
    row.stress,
  ].map(decode_ndarray)
  const key_value_pairs = is_plain_object(row.key_value_pairs) ? row.key_value_pairs : {}
  const metadata = Object.fromEntries(
    Object.entries({
      energy,
      free_energy,
      magmom,
      dipole,
      ...ase_stress_metadata(stress),
      ...key_value_pairs,
    }).filter(([, value]) => value !== undefined),
  )
  return { structure, metadata }
}
