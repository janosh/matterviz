// Shared VASP POSCAR-family header parser: comment / scale / 3 lattice rows /
// [element symbols] / atom counts / [Selective dynamics] / coordinate mode.
// Callers supply either an array or text cursor and adapt the result to their error contract.
import type { ElementSymbol } from '#lib/element/index.ts'
import { is_elem_symbol } from '#lib/element/helpers.ts'
import { ELEM_SYMBOLS } from '#lib/element/types.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import {
  is_num_token,
  parse_coordinate,
  parse_float_token,
  strip_potcar_suffix,
  vec3_from_values,
} from '#lib/structure/parsers/shared.ts'
import { parse_warn } from '#lib/trajectory/parse/shared.ts'
import { parse_leading_num } from '#lib/utils.ts'
import { to_error } from 'svelte-widgets/utils'

// A VASP 4 header has no symbol line (species come from the POTCAR), so outside strict mode
// its species are drawn as placeholders (H to Ne), with a warning naming them
const VASP4_PLACEHOLDER_ELEMENTS = ELEM_SYMBOLS.slice(0, 10)

// === Line cursors ===

// `position` is the array index or character offset of the next unconsumed line.
interface VaspLineCursor {
  peek: (lookahead?: number) => string | undefined
  advance: (count?: number) => void
  position: () => number
}

export const lines_cursor = (lines: readonly string[]): VaspLineCursor => {
  let index = 0
  return {
    peek: (lookahead = 0) => lines[index + lookahead],
    advance: (count = 1) => {
      index += count
    },
    position: () => index,
  }
}

// Read one line, handling \n, \r\n and bare \r endings.
export const read_text_line = (
  text: string,
  offset: number,
): { line: string; next: number } => {
  let end = offset
  while (end < text.length && text.charCodeAt(end) !== 10 && text.charCodeAt(end) !== 13) end++
  const line = text.slice(offset, end)
  let next = end
  if (next < text.length && text.charCodeAt(next) === 13) next++ // skip \r
  if (next < text.length && text.charCodeAt(next) === 10) next++ // skip \n
  return { line, next }
}

// Text cursor keeps a CHGCAR's volumetric payload out of a line array.
export const text_cursor = (text: string, start = 0): VaspLineCursor => {
  let pos = start
  const offset_of = (lookahead: number): number => {
    let offset = pos
    for (let step = 0; step < lookahead && offset < text.length; step++)
      offset = read_text_line(text, offset).next
    return offset
  }
  return {
    peek: (lookahead = 0) => {
      const offset = offset_of(lookahead)
      return offset >= text.length ? undefined : read_text_line(text, offset).line
    },
    advance: (count = 1) => {
      pos = offset_of(count)
    },
    position: () => pos,
  }
}

// === Header parsing ===

type VaspHeaderOptions = {
  format: string
  // lenient reads an unknown mode as Direct, as VASP does (only C/K mean Cartesian); skip
  // leaves the mode line unconsumed.
  coord_mode?: `strict` | `lenient` | `skip`
  // 0-based comment-line index for errors in repeated XDATCAR headers.
  line_offset?: number
  // XDATCAR needs real species metadata instead of VASP 4 fallbacks; every other header
  // reports its placeholder species through parse_warn
  strict_species?: boolean
}

interface VaspHeader {
  // Resolved per-axis Cartesian factors.
  scale: Vec3
  lattice: Matrix3x3
  elements: ElementSymbol[]
  counts: number[]
  has_selective_dynamics: boolean
  is_direct: boolean
}

type VaspHeaderResult = { ok: true; header: VaspHeader } | { ok: false; error: string }

const fail = (error: string): VaspHeaderResult => ({ ok: false, error })

const split_tokens = (line: string): string[] => line.trim().split(/\s+/)
// Symbol and count lines may end in a `!` or `#` comment, as VASP's own example inputs write
// them (`1   ! number of atoms`)
const header_tokens = (line: string): string[] =>
  split_tokens(line.split(/[!#]/)[0]).filter(Boolean)

// Element symbols that are also common English words: a title like `No title`, `I made this`
// or `As relaxed` reads them as the lone species of a one-count header
const ENGLISH_WORD_SYMBOLS = new Set(`I In As Be No He At Am Is If Or So Do`.split(` `))

// A VASP 4 header has no symbol line, but its comment line often names the species in POTCAR
// order (`SiC`, `GaAs`, `fcc Si`), which ASE reads them from too. Each word that is a formula
// once digits and `-_,.=` are dropped (`Fe2O3`) contributes its symbols, other words (`fcc`)
// none. Only a list naming exactly one species per count is used: a longer one (`POSCAR`
// reads P, O, S, C, Ar) is a word that happens to spell elements, not the species. Unlike ASE,
// a lone symbol that is also an English word (see ENGLISH_WORD_SYMBOLS) keeps the placeholder.
const comment_line_species = (comment: string, n_species: number): ElementSymbol[] | null => {
  const symbols = split_tokens(comment).flatMap((word) => {
    const letters = word.replaceAll(/[-_,.=\d]/g, ``)
    const parts: string[] = letters.match(/[A-Z][a-z]?/g) ?? []
    const elements = parts.filter(is_elem_symbol)
    return parts.join(``) === letters && elements.length === parts.length ? elements : []
  })
  if (symbols.length === 1 && ENGLISH_WORD_SYMBOLS.has(symbols[0])) return null
  return symbols.length === n_species ? symbols : null
}

// Multiply a Cartesian vector by the header's per-axis scale factors
export const apply_axis_scale = (vec: Vec3, scale: Vec3): Vec3 =>
  vec.map((value, axis) => value * scale[axis]) as Vec3

export function parse_vasp_header(
  cursor: VaspLineCursor,
  options: VaspHeaderOptions,
): VaspHeaderResult {
  const { format, coord_mode = `strict`, line_offset = 0, strict_species = false } = options
  // The line `lookahead` lines ahead; the file ending first is an error naming `what` it lacks
  const peek_line = (what: string, lookahead = 0): string => {
    const line = cursor.peek(lookahead)
    if (line === undefined) throw new Error(`${format}: file ends ${what}`)
    return line
  }
  try {
    // kept for VASP 4 headers, which may name their species there
    const comment = peek_line(`before the comment line`)
    cursor.advance()

    // Scale line: one factor (negative means target volume) or three positive per-axis
    // Cartesian factors (Fortran `5.0D-01` included), optionally followed by a comment
    const scale_line = peek_line(`before the scale line`)
    cursor.advance()
    const scale_tokens = split_tokens(scale_line).map(parse_float_token)
    const non_numeric = scale_tokens.findIndex((value) => !Number.isFinite(value))
    const factors = non_numeric === -1 ? scale_tokens : scale_tokens.slice(0, non_numeric)
    const per_axis_scale =
      factors.length === 3 && factors.every((value) => value > 0) ? (factors as Vec3) : null
    if (factors.length !== 1 && !per_axis_scale)
      return fail(`Invalid scale factor in ${format}: '${scale_line.trim()}'`)
    let uniform_scale = factors[0]

    // Lattice rows sit on file lines 3-5 of the header and are named by that line in errors
    const lattice_rows = [0, 1, 2].map((row_idx) =>
      peek_line(`before lattice vector ${row_idx + 1}`, row_idx),
    )
    cursor.advance(3)
    // VASP reads the first 3 numbers of a lattice line, so a trailing comment (`3 0 0 ! a`)
    // is dropped; a 4th NUMBER still fails the 3-coordinate check as a malformed row
    const lattice_tokens = (row: string): string[] => {
      const tokens = split_tokens(row)
      return tokens.length > 3 && !is_num_token(tokens[3]) ? tokens.slice(0, 3) : tokens
    }
    const raw_lattice = lattice_rows.map((row, row_idx) =>
      vec3_from_values(
        lattice_tokens(row).map(parse_coordinate),
        `lattice vector on line ${line_offset + row_idx + 3}`,
      ),
    ) as Matrix3x3

    // A negative single factor is the target cell volume, not a multiplier
    if (!per_axis_scale && uniform_scale < 0) {
      const volume = Math.abs(math.det_3x3(raw_lattice))
      if (volume < math.EPS)
        return fail(`${format} target-volume scaling requires a non-singular lattice`)
      uniform_scale = (-uniform_scale / volume) ** (1 / 3)
    }
    const scale: Vec3 = per_axis_scale ?? [uniform_scale, uniform_scale, uniform_scale]
    const lattice = raw_lattice.map((row) => apply_axis_scale(row, scale)) as Matrix3x3

    const species_line = peek_line(`before the element/count lines`)

    const raw_symbols: string[] = []
    let counts: number[] = []
    if (Number.isNaN(parse_leading_num(species_line))) {
      // VASP 5+: element symbols, possibly wrapped over several lines and followed by as
      // many count lines. Look ahead for the first line that starts with a number.
      let symbol_lines = 1
      for (let lookahead = 1; lookahead < 10; lookahead++) {
        const line = cursor.peek(lookahead)
        if (line === undefined) break
        if (!Number.isNaN(parse_leading_num(line))) {
          symbol_lines = lookahead
          break
        }
      }
      for (let offset = 0; offset < symbol_lines; offset++) {
        const symbol_line = cursor.peek(offset)
        // a blank symbol line names no species (like VASP 4), not one empty symbol
        if (symbol_line !== undefined) raw_symbols.push(...header_tokens(symbol_line))
        const count_line = cursor.peek(symbol_lines + offset)
        if (count_line !== undefined) counts.push(...header_tokens(count_line).map(Number))
      }
      cursor.advance(2 * symbol_lines)
    } else {
      // VASP 4: atom counts only
      counts = header_tokens(species_line).map(Number)
      cursor.advance()
    }

    // VASP 5 symbols here; a VASP 4 header's species resolve on the first coordinate lines
    let elements: ElementSymbol[] | undefined
    if (raw_symbols.length > 0) {
      // POTCAR suffixes (`Si_GW`, `Fe/abc123` in VASP 6 headers) are dropped; a symbol naming no
      // element fails rather than being drawn as H, He, …, and the error keeps the raw value
      const cleaned = raw_symbols.map(strip_potcar_suffix)
      const invalid_idx = cleaned.findIndex((symbol) => !is_elem_symbol(symbol))
      if (invalid_idx !== -1)
        return fail(`Invalid element symbol in ${format}: ${raw_symbols[invalid_idx]}`)
      elements = cleaned as ElementSymbol[]
    } else if (strict_species) {
      return fail(`${format}: element symbols are missing (VASP 4 header)`)
    }

    const count_requirement = `finite ${strict_species ? `positive` : `non-negative`} integers`
    const min_count = strict_species ? 1 : 0
    if (
      counts.length === 0 ||
      counts.some((count) => !Number.isInteger(count) || count < min_count)
    )
      return fail(
        `${format} has invalid atom counts (need ${count_requirement}): [${counts.join(`, `)}]`,
      )
    if (elements && elements.length !== counts.length)
      return fail(
        `${format}: ${elements.length} element symbol(s) but ${counts.length} atom count(s)`,
      )

    let has_selective_dynamics = false
    let is_direct = true
    if (coord_mode !== `skip`) {
      let mode_line = peek_line(`before the coordinate mode line`)
      // VASP reads only the first letter: any line starting with s/S is `Selective dynamics`,
      // and a blank (or non-C/K) coordinate-mode line means Direct
      has_selective_dynamics = /^s/i.test(mode_line.trim())
      if (has_selective_dynamics) {
        cursor.advance()
        mode_line = peek_line(`after the selective dynamics line`)
      }
      const mode = mode_line.trim().toUpperCase()
      is_direct = !/^[CK]/.test(mode)
      if (coord_mode === `strict` && mode !== `` && !/^[CDK]/.test(mode))
        return fail(`Unknown coordinate mode in ${format}: ${mode}`)
      cursor.advance()
    }

    if (!elements) {
      // VASP 4 inputs often label coordinate lines after the coordinates (`0 0 0 Fe`, or past
      // the selective-dynamics flags), which pymatgen reads as species. Each block's species is
      // its first line's label, minus a POTCAR suffix (`Fe_pv`). This header models one species
      // per block, so a block whose last line names another species falls back (comment line,
      // else placeholders) with a warning. Not composition's parse_species_key: it maps integers
      // to elements (`26` -> Fe), and a 4th coordinate token of 26 is no species. Trailing
      // tokens that are all T/F are selective-dynamics flags (even without their header line),
      // not fluorine.
      const label_idx = has_selective_dynamics ? 6 : 3
      const line_label = (offset: number) => {
        const tokens = split_tokens(cursor.peek(offset) ?? ``)
        if (tokens.slice(3).every((token) => /^[TF]$/.test(token))) return undefined
        const symbol = tokens[label_idx] && strip_potcar_suffix(tokens[label_idx])
        return symbol && is_elem_symbol(symbol) ? symbol : undefined
      }
      // every block labelled on its first line, and its last line naming no other species
      const labels: ElementSymbol[] = []
      if (!counts.includes(0)) {
        let start = 0
        for (const count of counts) {
          const [first, last] = [line_label(start), line_label(start + count - 1)]
          if (!first || (last && last !== first)) break
          labels.push(first)
          start += count
        }
      }
      if (labels.length === counts.length) elements = labels
      else {
        const named = comment_line_species(comment, counts.length)
        elements =
          named ??
          counts.map(
            (_count, idx) =>
              VASP4_PLACEHOLDER_ELEMENTS[idx % VASP4_PLACEHOLDER_ELEMENTS.length],
          )
        parse_warn(
          `${format}: no element symbols (VASP 4 header), ${
            named ? `read` : `falling back to`
          } ${elements.join(`, `)}${named ? ` from the comment line` : ``}`,
        )
      }
    }

    return {
      ok: true,
      header: { scale, lattice, elements, counts, has_selective_dynamics, is_direct },
    }
  } catch (error) {
    // parse_coordinate/vec3_from_values throw with the message the callers already report
    return fail(to_error(error).message)
  }
}
