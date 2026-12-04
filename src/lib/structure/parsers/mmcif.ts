// mmCIF (PDBx/mmCIF): macromolecular CIF with Cartesian atom sites (`_atom_site.Cartn_x`),
// shown as deposited (first model, first conformer per atom, no symop expansion or
// wrapping), which is why it has its own atom-site loop reader rather than parse_cif's.
import type { ElementSymbol } from '#lib/element/index.ts'
import type { AnyStructure, Site } from '#lib/structure/index.ts'
import { make_site } from '#lib/structure/site.ts'
import { parse_warn } from '#lib/trajectory/parse/shared.ts'
import {
  cell_frame,
  cif_block_ids,
  cif_lines,
  drop_placeholder_cell,
  element_from_candidates,
  is_cif_data_header,
  is_cif_loop_header,
  is_cif_unset,
  iter_cif_loops,
  keep_first_alt_locs,
  leading_letters,
  parsed_result,
  parse_cif_uncertain_number,
  read_cell_params,
  split_cif_tokens,
  vec3_from_values,
} from './shared.ts'

// Cartesian dot-notation atom sites mark macromolecular mmCIF. A small-molecule CIF2 file
// spells its tags with dots too (`_atom_site.fract_x`) but stores fractional coordinates
// plus symops, which only parse_cif expands. Horizontal whitespace only, never `\s`: under
// /m, `^\s*` rescans every newline run from each line start, quadratic on blank-line files.
export const is_mmcif_content = (content: string): boolean => {
  let in_text_field = false
  for (const [marker] of content.matchAll(/^;|^[ \t]*_atom_site\.cartn_[xyz]\b/gim)) {
    if (marker === `;`) in_text_field = !in_text_field
    else if (!in_text_field) return true
  }
  return false
}

// Map the part after `_atom_site_` (names normalized from `_atom_site.`) to the field we need,
// lowercased for case-insensitive matching (mmCIF mixes cases, e.g. `Cartn_x`)
const ATOM_SITE_FIELDS: Record<string, string> = {
  type_symbol: `symbol`,
  label_atom_id: `label`,
  cartn_x: `cart_x`,
  cartn_y: `cart_y`,
  cartn_z: `cart_z`,
  occupancy: `occupancy`,
  label_alt_id: `alt_id`,
  label_comp_id: `residue`,
  label_seq_id: `label_seq_id`,
  auth_seq_id: `auth_seq_id`,
  pdbx_pdb_ins_code: `ins_code`,
  label_asym_id: `asym_id`,
  auth_asym_id: `chain`,
  b_iso_or_equiv: `b_factor`,
  pdbx_pdb_model_num: `model`,
}

const build_atom_site_indices = (headers: string[]): Record<string, number> => {
  const indices: Record<string, number> = {}
  headers.forEach((header, col_idx) => {
    const name = header.trim().toLowerCase()
    const field = name.startsWith(`_atom_site_`)
      ? ATOM_SITE_FIELDS[name.slice(`_atom_site_`.length)]
      : undefined
    if (field && indices[field] === undefined) indices[field] = col_idx
  })
  return indices
}

// type_symbol is an element symbol, so its two-character reading wins (`FE` is iron).
// label_atom_id is the unpadded PDB atom name, where the element is the FIRST character
// unless the two-character reading is the only valid one — a protein's `CA` is the alpha
// carbon, not calcium.
const mmcif_element = (
  raw_symbol: string | undefined,
  raw_label: string | undefined,
  atom_idx: number,
): ElementSymbol => {
  const symbol = leading_letters(raw_symbol)
  const label = leading_letters(raw_label)
  return element_from_candidates(
    [symbol.slice(0, 2), symbol.slice(0, 1), label.slice(0, 1), label.slice(0, 2)],
    atom_idx,
  )
}

export const parse_mmcif = (content: string): AnyStructure => {
  const lines = cif_lines(content)

  const block_ids = cif_block_ids(lines)
  let headers: string[] = []
  let data_rows: string[][] = []
  let atom_block_id = 0
  for (const loop of iter_cif_loops(lines)) {
    const is_atom_site = (header: string) =>
      header.trim().toLowerCase().startsWith(`_atom_site_`)
    if (!loop.headers.some(is_atom_site)) continue
    headers = loop.headers
    atom_block_id = block_ids[loop.data_start]
    for (let row_idx = loop.data_start; row_idx < lines.length; row_idx++) {
      const line = lines[row_idx].trim()
      // CIF whitespace is free-form: a blank line inside the loop is not its end
      if (!line) continue
      if (line.startsWith(`#`) || line === `;`) continue
      if (line.startsWith(`_`) || is_cif_loop_header(line) || is_cif_data_header(line)) break
      const tokens = split_cif_tokens(line)
      // Loop values are a token stream: one line may hold several whole rows
      const n_columns = headers.length
      if (tokens.length > n_columns && tokens.length % n_columns === 0) {
        for (let start = 0; start < tokens.length; start += n_columns)
          data_rows.push(tokens.slice(start, start + n_columns))
      } else data_rows.push(tokens)
    }
    break
  }

  if (headers.length === 0) throw new Error(`No _atom_site loop found in mmCIF file`)
  if (data_rows.length === 0) throw new Error(`mmCIF _atom_site loop has no data rows`)

  const indices = build_atom_site_indices(headers)
  // Fractional-only atom sites are small-molecule CIF2, which parse_cif reads
  if ([`x`, `y`, `z`].some((axis) => indices[`cart_${axis}`] === undefined))
    throw new Error(
      `mmCIF _atom_site loop missing Cartn_x/y/z coordinates, got tags: ${headers.join(`, `)}`,
    )
  const coord_indices = [indices.cart_x, indices.cart_y, indices.cart_z]
  // type_symbol is mandatory in the PDBx dictionary; without it elements have to come
  // from the atom names, which are ambiguous (`CA` is an alpha carbon in a protein but
  // calcium in a ligand)
  if (indices.symbol === undefined)
    parse_warn(
      `mmCIF _atom_site loop has no type_symbol column; inferring elements from label_atom_id`,
    )

  // A row too short to reach its coordinate columns wrapped a quoted/semicolon value onto
  // a continuation line; multi-line CIF records are not supported, so the atom is dropped.
  // Trailing columns may be absent without shifting the coordinates, so the threshold is
  // the last coordinate index rather than the full header count.
  const last_coord_col = Math.max(...coord_indices)
  const n_raw_rows = data_rows.length
  data_rows = data_rows.filter((row) => row.length > last_coord_col)
  if (data_rows.length < n_raw_rows)
    parse_warn(
      `mmCIF: skipped ${n_raw_rows - data_rows.length} _atom_site row(s) that stop short ` +
        `of the coordinate columns (multi-line records are not supported)`,
    )

  // Only the first model of an NMR / MD ensemble is parsed; later models are skipped
  const model_col = indices.model
  const first_model = model_col === undefined ? undefined : data_rows[0]?.[model_col]
  const model_rows =
    model_col === undefined
      ? data_rows
      : data_rows.filter((row) => row[model_col] === first_model)
  if (model_rows.length < data_rows.length) {
    const model_count = new Set(data_rows.map((row) => row[model_col])).size
    parse_warn(
      `mmCIF contains ${model_count} models; parsed model ${first_model} and skipped ${data_rows.length - model_rows.length} atom rows from the rest`,
    )
  }

  // Read a row's value for a field the loop may not declare at all
  const text_at = (row: string[], field: string): string | undefined =>
    indices[field] === undefined ? undefined : row[indices[field]]
  const alt_col = indices.alt_id
  const rows =
    alt_col === undefined
      ? model_rows
      : keep_first_alt_locs(
          model_rows,
          (row) => (is_cif_unset(row[alt_col]) ? undefined : row[alt_col]),
          // label_seq_id is `.` for waters/ligands and residue names differ under
          // microheterogeneity, so a residue is keyed on author numbering, with
          // label_seq_id only standing in when auth_seq_id is absent
          (row) => {
            const auth_seq = text_at(row, `auth_seq_id`)
            const seq = is_cif_unset(auth_seq) ? text_at(row, `label_seq_id`) : auth_seq
            // join() writes undefined (an undeclared column) as an empty part
            const parts = [text_at(row, `chain`), text_at(row, `asym_id`), seq]
            return [...parts, text_at(row, `ins_code`)].join(`|`)
          },
          (row) => text_at(row, `label`) ?? ``,
        )
  if (rows.length < model_rows.length)
    parse_warn(
      `mmCIF: skipped ${model_rows.length - rows.length} atom(s) with alternate location indicators`,
    )
  if (rows.length === 0)
    throw new Error(
      `mmCIF _atom_site loop has no usable atoms left: every row was dropped as too ` +
        `short, from a later model, or an alternate conformer`,
    )

  // Same scoping as parse_cif: a multi-block file declares a cell and space group per block,
  // so read only the atoms' block, not whichever block (e.g. `data_global`) came first
  const block_lines = lines.filter((_line, idx) => block_ids[idx] === atom_block_id)

  if (block_lines.some((line) => /^\s*_(?:space_group_symop|symmetry_equiv)\./i.test(line)))
    parse_warn(
      `mmCIF: symmetry operations and assembly generation are not applied; showing the deposited coordinates only`,
    )

  // The `_cell` block, or null for a molecule: absent cell tags, or the 1 1 1 90 90 90
  // placeholder MD and docking tools write for aperiodic systems
  const { lattice_matrix, to_frac } = cell_frame(
    drop_placeholder_cell(read_cell_params(block_lines, `mmCIF`), `mmCIF`, `_cell`),
    `mmCIF _cell`,
  )
  // Cartesian mmCIF coordinates are left unwrapped so macromolecules stay intact

  const number_at = (row: string[], field: string): number | null =>
    parse_cif_uncertain_number(text_at(row, field) ?? ``)

  const sites: Site[] = []
  for (const [atom_idx, row] of rows.entries()) {
    const xyz = vec3_from_values(
      coord_indices.map((col_idx) => {
        const token = row[col_idx]
        if (is_cif_unset(token)) throw new Error(`Missing coordinate in row: ${row.join(` `)}`)
        const value = parse_cif_uncertain_number(token)
        if (value === null) throw new Error(`Invalid coordinate '${token}'`)
        return value
      }),
      `mmCIF atom coordinates`,
    )

    const element = mmcif_element(text_at(row, `symbol`), text_at(row, `label`), atom_idx)

    const occupancy = number_at(row, `occupancy`)
    const b_factor = number_at(row, `b_factor`)
    const residue = text_at(row, `residue`)
    const chain = text_at(row, `chain`)
    // Refinement occupancy is model metadata, not compositional disorder (see parse_pdb)
    const properties: Record<string, unknown> = {
      ...(!is_cif_unset(residue) && { residue }),
      ...(!is_cif_unset(chain) && { chain }),
      ...(occupancy !== null && { occupancy }),
      ...(b_factor !== null && { b_factor }),
    }

    sites.push(make_site(element, to_frac(xyz), xyz, `${element}${atom_idx + 1}`, properties))
  }

  return parsed_result(sites, [], lattice_matrix)
}
