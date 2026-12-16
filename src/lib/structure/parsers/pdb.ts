// PDB (Protein Data Bank) format: fixed-column ATOM/HETATM records, an optional CRYST1
// unit cell and CONECT connectivity records.
import type { ElementSymbol } from '#lib/element/index.ts'
import type { AnyStructure, Site } from '#lib/structure/index.ts'
import { make_site } from '#lib/structure/site.ts'
import { parse_warn } from '#lib/trajectory/parse/shared.ts'
import { parse_num_token } from '#lib/utils.ts'
import {
  cell_frame,
  drop_placeholder_cell,
  element_from_candidates,
  is_real_cell,
  keep_first_alt_locs,
  parsed_result,
  record_atom_id,
  resolve_bonds,
  vec3_from_values,
  with_isotope,
} from './shared.ts'
import type { RawBond } from './shared.ts'

// Read a fixed-width numeric field; blank fields are NaN rather than Number('') === 0
const num_field = (line: string, start: number, end: number): number =>
  parse_num_token(line.slice(start, end))

// CRYST1 columns per the PDB spec: a(7-15) b(16-24) c(25-33) alpha(34-40) beta(41-47)
// gamma(48-54). Falls back to whitespace splitting for files that don't pad the record.
const CRYST1_FIELD_BOUNDS = [6, 15, 24, 33, 40, 47, 54]
const read_cryst1_params = (line: string): number[] | null => {
  const fixed = CRYST1_FIELD_BOUNDS.slice(1).map((end, idx) =>
    num_field(line, CRYST1_FIELD_BOUNDS[idx], end),
  )
  const values = fixed.every(Number.isFinite)
    ? fixed
    : line.trim().split(/\s+/).slice(1, 7).map(Number)
  return values.length === 6 && values.every(Number.isFinite) ? values : null
}

// Whether a PDB declares a real (non-placeholder) unit cell — drives crystal/molecule
// classification in detect_structure_type without running the full parse.
export const pdb_has_lattice = (content: string): boolean => {
  for (const [line] of content.matchAll(/^(?:CRYST1|END(?=[ \t\r\n]|$))[^\r\n]*/gim)) {
    if (line.slice(0, 6).trim().toUpperCase() === `END`) break
    if (line.slice(0, 6).toUpperCase() === `CRYST1` && is_real_cell(read_cryst1_params(line)))
      return true
  }
  return false
}

// Element symbol from columns 77-78, falling back to the atom-name convention: a 2-char
// symbol starts in column 13 and a 1-char symbol is right-justified into column 14,
// except that names filling all four columns (`HG12`) start in column 13 whatever their
// symbol length, so they are read as 1-char symbols.
const pdb_element = (line: string, atom_idx: number): ElementSymbol => {
  const name_field = line.slice(12, 16).padEnd(4)
  const letters = name_field.replaceAll(/[^A-Za-z]/g, ``)
  const starts_in_col_13 = /[A-Za-z]/.test(name_field[0]) && name_field[3] === ` `
  const from_name = starts_in_col_13
    ? [name_field.slice(0, 2).trim(), letters.slice(0, 1)]
    : [letters.slice(0, 1), name_field.slice(0, 2).trim()]
  return element_from_candidates([line.slice(76, 78).trim(), ...from_name], atom_idx)
}

export const parse_pdb = (content: string): AnyStructure => {
  const all_lines = content.split(/\r?\n/)
  // `END` terminates a PDB entry, and files get concatenated (VMD multi-frame output, docking
  // ensembles, `cat a.pdb b.pdb`). Only the first entry is parsed, as parse_mol does for
  // `$$$$`, so entries' atoms and CONECT records never fuse. MODEL/ENDMDL is counted separately below.
  const end_idx = all_lines.findIndex(
    (line) => line.slice(0, 6).trim().toUpperCase() === `END`,
  )
  const lines = end_idx === -1 ? all_lines : all_lines.slice(0, end_idx)
  const has_further_entry =
    end_idx !== -1 &&
    all_lines.slice(end_idx + 1).some((line) => line.slice(0, 6).trim() !== ``)
  if (has_further_entry)
    parse_warn(`PDB contains multiple END-terminated entries; parsed the first`)

  let cell_params: readonly number[] | null = null
  let model_count = 0
  const model_lines: string[] = []
  const raw_bonds: RawBond[] = []

  for (const line of lines) {
    const record = line.slice(0, 6).trim().toUpperCase()

    if (record === `CRYST1` && cell_params === null) {
      const params = read_cryst1_params(line)
      if (params === null)
        throw new Error(`PDB CRYST1 record has invalid cell parameters: '${line.trim()}'`)
      cell_params = drop_placeholder_cell(params, `PDB`, `CRYST1 cell`)
      continue
    }

    if (record === `MODEL`) {
      model_count++
      continue
    }

    // CONECT records live outside MODEL blocks and reference atom serials, so they are
    // collected regardless of which model is being read
    if (record === `CONECT`) {
      // Read on its own: filtering a combined list first lets a blank central column
      // promote the first partner into the central slot, bonding the wrong pair
      const central = num_field(line, 6, 11)
      if (!Number.isFinite(central)) {
        parse_warn(`PDB CONECT record has no central atom serial: '${line}'`)
        continue
      }
      const partners = [11, 16, 21, 26]
        .map((start) => num_field(line, start, start + 5))
        .filter(Number.isFinite)
      // PDB carries no bond orders: repeated CONECT entries are how some writers encode
      // multiplicity, but that is not part of the spec, so every bond is recorded single
      for (const partner of partners)
        raw_bonds.push({ atom_id_1: central, atom_id_2: partner, order: 1 })
      continue
    }

    if (record !== `ATOM` && record !== `HETATM`) continue
    // Only the first model of an NMR / MD ensemble is parsed; later models are skipped
    if (model_count > 1) continue

    if (line.length < 54)
      throw new Error(
        `PDB ${record} record too short for fixed-column coordinates (need 54 chars, got ${line.length}): '${line}'`,
      )
    model_lines.push(line)
  }

  if (model_lines.length === 0) throw new Error(`No ATOM or HETATM records found in PDB file`)
  if (model_count > 1)
    parse_warn(
      `PDB contains ${model_count} models; parsed the first and skipped ${model_count - 1}`,
    )
  // altLoc is column 17; a residue is chain + resSeq + iCode (columns 22-27). resName
  // stays out of the key: microheterogeneity lists different residues per conformer.
  const atom_lines = keep_first_alt_locs(
    model_lines,
    (line) => (line[16] === ` ` ? undefined : line[16]),
    (line) => line.slice(21, 27),
    (line) => line.slice(12, 16),
  )
  if (atom_lines.length < model_lines.length)
    parse_warn(
      `PDB: skipped ${model_lines.length - atom_lines.length} atom(s) with alternate location indicators`,
    )
  const atom_serials = atom_lines.map((line) => num_field(line, 6, 11))

  // Cartesian coordinates stay authoritative and are NOT wrapped into the cell:
  // wrapping would tear molecules apart across periodic boundaries
  const { lattice_matrix, to_frac } = cell_frame(cell_params, `PDB CRYST1 cell`)

  const sites: Site[] = []
  const site_idx_by_serial = new Map<number, number>()

  for (const [atom_idx, line] of atom_lines.entries()) {
    const element = pdb_element(line, atom_idx)
    const xyz = vec3_from_values(
      [30, 38, 46].map((start) => num_field(line, start, start + 8)),
      `PDB atom coordinates on '${line.trim()}'`,
    )
    const occupancy = num_field(line, 54, 60)
    const b_factor = num_field(line, 60, 66)
    const residue = line.slice(17, 20).trim()
    const chain = line.slice(21, 22).trim()
    // The occupancy column is refinement metadata (alt-loc weights, unmodeled atoms at 0),
    // not compositional disorder, so it stays a site property and the species is whole
    const properties: Record<string, unknown> = {
      ...(residue && { residue }),
      ...(chain && { chain }),
      ...(Number.isFinite(occupancy) && { occupancy }),
      ...(Number.isFinite(b_factor) && { b_factor }),
    }

    const site = make_site(element, to_frac(xyz), xyz, `${element}${atom_idx + 1}`, properties)
    sites.push(with_isotope(site, line.slice(76, 78).trim()))
    record_atom_id(site_idx_by_serial, atom_serials[atom_idx], sites.length - 1)
  }

  const bonds = resolve_bonds(raw_bonds, site_idx_by_serial, `PDB CONECT`)

  return parsed_result(sites, bonds, lattice_matrix)
}
