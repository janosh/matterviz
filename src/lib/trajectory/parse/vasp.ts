// VASP XDATCAR trajectory parsing: frames are located by line and decoded on demand (the eager
// parser decodes them all), so the eager and indexed paths read identical frames
import type { ElementSymbol } from '#lib/element/types.ts'
import { symbol_to_atomic_number } from '#lib/element/helpers.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import { LineScanner } from '#lib/structure/parsers/shared.ts'
import { parse_vasp_header } from '#lib/structure/parsers/vasp-header.ts'
import {
  create_plot_row_frame,
  create_trajectory_frame,
  expand_ion_types,
  decode_finite_frames,
  holds_numbers,
  NonFiniteFrameError,
  TextLines,
} from '#lib/trajectory/helpers.ts'
import type { TrajectoryFrame } from '#lib/trajectory/index.ts'
import { frame_property_row, numeric_row_frame } from '../extract.ts'
import { create_numeric_md_frame } from '../frame.ts'
import type { AseFrames } from './ase.ts'
import type { ParsedTrajectory, WarnFn } from './shared.ts'

// The XDATCAR header is the POSCAR one minus the coordinate-mode line, because its
// `Direct configuration= N` line doubles as the frame marker and the frame loop needs to
// read it. `strict_species` keeps XDATCAR's refusal to invent element symbols: they end up
// in the trajectory metadata, where an indexed fallback would be a silent lie.
const parse_xdatcar_header = (lines: TextLines, start: number) => {
  let index = start
  const cursor = {
    peek: (lookahead = 0) => lines.line(index + lookahead),
    advance: (count = 1) => {
      index += count
    },
    position: () => index,
  }
  const result = parse_vasp_header(cursor, {
    format: `XDATCAR`,
    coord_mode: `skip`,
    strict_species: true,
    line_offset: start,
  })
  // `end` is normally start + 7, but a wrapped element-symbol block makes the header longer
  return { result, end: cursor.position() }
}

// One cell/species block: the file header, or a variable-cell run's repeated one
type XdatcarCell = {
  lattice: Matrix3x3
  elements: ElementSymbol[]
  // header symbols are validated elements, so each has an atomic number
  numbers: Uint8Array
  frac_to_cart: (frac: Vec3, target?: Vec3) => Vec3
}
// `line` is the 0-based index of the frame's first coordinate line
type XdatcarFrameSpec = { line: number; step: number; cell: XdatcarCell }

const make_cell = (lattice: Matrix3x3, elements: ElementSymbol[]): XdatcarCell => ({
  lattice,
  elements,
  numbers: new Uint8Array(elements.map((element) => symbol_to_atomic_number(element) ?? 0)),
  frac_to_cart: math.create_frac_to_cart(lattice),
})

// A line of VASP's 8-decimal coordinates cut off inside its third number
const TORN_COORDINATE_RE = /\.\d{8}\s+\S*\.\d{8}\s+-?\d*\.?\d{0,7}$/
// Cartesian positions of a frame's ions, 3 per ion, or null when its last coordinate line is
// the file's half-written final line. Tokenized in place: a split per line cost 2/3 of a
// frame's decode.
function read_positions(
  lines: TextLines,
  { line, step, cell }: XdatcarFrameSpec,
  scanner = new LineScanner(),
): Float64Array | null {
  const n_ions = cell.elements.length
  const positions = new Float64Array(n_ions * 3)
  const frac: Vec3 = [0, 0, 0]
  const cart: Vec3 = [0, 0, 0]
  for (let ion_idx = 0; ion_idx < n_ions; ion_idx++) {
    const line_idx = line + ion_idx
    if (
      lines.is_last_open &&
      line_idx === lines.count - 1 &&
      TORN_COORDINATE_RE.test(lines.line(line_idx) ?? ``)
    )
      return null
    lines.scan(scanner, line_idx)
    frac[0] = scanner.num(0)
    frac[1] = scanner.num(1)
    frac[2] = scanner.num(2)
    if (!Number.isFinite(frac[0]) || !Number.isFinite(frac[1]) || !Number.isFinite(frac[2])) {
      if (holds_numbers(scanner, [0, 1, 2]))
        throw new NonFiniteFrameError(
          `Non-finite XDATCAR coordinates in frame ${step} line ${line_idx + 1} "${lines.line(line_idx)}"`,
        )
      if (line_idx === lines.count - 1) return null
      throw new Error(
        `XDATCAR frame ${step} line ${line_idx + 1} is not a fractional coordinate triple: "${lines.line(line_idx) ?? ``}"`,
      )
    }
    cell.frac_to_cart(frac, cart)
    positions[ion_idx * 3] = cart[0]
    positions[ion_idx * 3 + 1] = cart[1]
    positions[ion_idx * 3 + 2] = cart[2]
  }
  return positions
}

// The frame marker of each XDATCAR dialect: `Direct configuration= N` (VASP 5.3 on), `Konfig=
// N` (older builds) or null for a blank line before each frame (older VASP 5, as pymatgen reads)
const MODERN_MARKER = `Direct configuration=`
const KONFIG_RE = /^\s*Konfig\s*=/m
const xdatcar_marker = (head: string): ((line: string) => boolean) | null => {
  if (head.includes(MODERN_MARKER)) return (line) => line.includes(MODERN_MARKER)
  return KONFIG_RE.test(head) ? (line) => KONFIG_RE.test(line) : null
}

// Frames of a blank-line separated XDATCAR, numbered from 1. A variable-cell run repeats the
// header before a frame: any non-blank line that is no coordinate triple starts one.
function index_blank_separated_frames(
  lines: TextLines,
  warn: WarnFn,
  line_budget: { max_ions: number; source: string },
): XdatcarFrameSpec[] {
  const scanner = new LineScanner()
  const is_coordinate_line = (line_idx: number): boolean =>
    lines.scan(scanner, line_idx) >= 3 && holds_numbers(scanner, [0, 1, 2])
  let cell: XdatcarCell | null = null
  const frames: XdatcarFrameSpec[] = []
  for (let line_idx = 0; ;) {
    const blank_start = line_idx
    while (line_idx < lines.count && !lines.line(line_idx)?.trim()) line_idx++
    if (line_idx >= lines.count) break
    if (!cell || !is_coordinate_line(line_idx)) {
      // the title line itself may be blank, so also try the header from the line before
      const starts = line_idx > blank_start ? [line_idx, line_idx - 1] : [line_idx]
      const attempts = starts.map((start) => parse_xdatcar_header(lines, start))
      const header = attempts.find(({ result }) => result.ok) ?? attempts[0]
      if (!header.result.ok)
        throw new Error(
          `XDATCAR line ${line_idx + 1} starts neither a frame's coordinates nor a cell header (and the file has no "${MODERN_MARKER}" or "Konfig=" frame markers): ${header.result.error}`,
        )
      const { lattice, elements, counts } = header.result.header
      cell = make_cell(lattice, expand_ion_types(elements, counts, line_budget))
      line_idx = header.end
      continue
    }
    const step = frames.length + 1
    const n_ions = cell.elements.length
    if (line_idx + n_ions > lines.count) {
      warn(
        `Dropping truncated final XDATCAR frame ${step} (line ${line_idx + 1}): ${lines.count - line_idx} of ${n_ions} coordinate lines`,
      )
      break
    }
    frames.push({ line: line_idx, step, cell })
    line_idx += n_ions
  }
  return frames
}

// Locate every frame by walking frame markers and headers, reading no coordinate line but the
// last frames'. A frame cut off by the end of the file (missing lines, or a half-written final
// line) is a writer still appending: it is dropped with a warning, as are the trailing frames
// of an MD blow-up (`nan`/`inf` from its onset on; the first frame is kept, failing its read).
// A malformed coordinate line anywhere else (the last frame's too) fails that frame's read.
function index_xdatcar_frames(lines: TextLines, warn: WarnFn): XdatcarFrameSpec[] {
  // title, scale, 3 lattice rows, symbols, counts and one ion (+ a marker line, if any)
  if (lines.count < 8) throw new Error(`XDATCAR file too short`)

  // One fractional-coordinate line per ion, so no file can hold more ions than it has lines
  const line_budget = { max_ions: lines.count, source: `XDATCAR lines` }
  const is_marker = xdatcar_marker(lines.head(1 << 20))
  const frames: XdatcarFrameSpec[] = is_marker
    ? index_marked_frames(lines, warn, line_budget, is_marker)
    : index_blank_separated_frames(lines, warn, line_budget)
  let [n_non_finite, onset] = [0, ``]
  for (let last = frames.at(-1); last; last = frames.at(-1)) {
    try {
      if (read_positions(lines, last)) break
      warn(
        `Dropping truncated final XDATCAR frame ${last.step}: partial coordinate line ${lines.count} "${lines.line(lines.count - 1)}"`,
      )
    } catch (error) {
      if (!(error instanceof NonFiniteFrameError) || frames.length === 1) break
      ;[n_non_finite, onset] = [n_non_finite + 1, error.message]
    }
    frames.pop()
  }
  if (n_non_finite > 0)
    warn(`Skipping ${n_non_finite} trailing XDATCAR frame(s) after an MD blow-up: ${onset}`)
  if (frames.length === 0) throw new Error(`XDATCAR contains no complete frame`)
  return frames
}

// Frames of a marker dialect: each frame's coordinate lines follow its marker, after the file
// header or a variable-cell run's repeated one
function index_marked_frames(
  lines: TextLines,
  warn: WarnFn,
  line_budget: { max_ions: number; source: string },
  is_marker: (line: string) => boolean,
): XdatcarFrameSpec[] {
  let cell: XdatcarCell | null = null
  const frames: XdatcarFrameSpec[] = []
  let line_idx = 0

  while (line_idx < lines.count) {
    // Scan forward from the cursor, never from line 0: a whole-file search per frame would be
    // quadratic in the frame count on long MD runs
    let config_idx = line_idx
    while (config_idx < lines.count) {
      if (is_marker(lines.line(config_idx) ?? ``)) break
      config_idx++
    }
    if (config_idx === lines.count) break

    // The file header, and the full header a variable-cell run repeats per frame (wrapped
    // species blocks exceed seven lines), possibly after blank lines. Anything else before a
    // marker is corruption: keeping the previous cell would misplace every atom of an NPT frame.
    let header_idx = line_idx
    while (header_idx < config_idx && !lines.line(header_idx)?.trim()) header_idx++
    if (header_idx < config_idx) {
      // the title line itself may be blank, so also try the header from the line before
      const starts = header_idx > line_idx ? [header_idx, header_idx - 1] : [header_idx]
      const attempts = starts.map((start) => parse_xdatcar_header(lines, start))
      const header = attempts.find(
        ({ result, end }) => result.ok && end === config_idx,
      )?.result
      if (!header?.ok) {
        const { result } = attempts[0]
        throw new Error(
          `XDATCAR lines ${header_idx + 1}-${config_idx} before frame marker "${lines.line(config_idx)?.trim()}" are ` +
            `not a cell header${result.ok ? `` : `: ${result.error}`}`,
        )
      }
      const { lattice, elements, counts } = header.header
      cell = make_cell(lattice, expand_ion_types(elements, counts, line_budget))
    }
    if (!cell) throw new Error(`XDATCAR has no cell header before line ${config_idx + 1}`)

    const config_line = lines.line(config_idx) ?? ``
    line_idx = config_idx + 1
    const step_match = /(?:configuration|Konfig)\s*=\s*(?<step>\d+)/.exec(config_line)
    const step = step_match ? Math.trunc(Number(step_match[1])) : frames.length + 1

    const n_ions = cell.elements.length
    if (line_idx + n_ions > lines.count) {
      warn(
        `Dropping truncated final XDATCAR frame ${step} (line ${config_idx + 1}): ${lines.count - line_idx} of ${n_ions} coordinate lines`,
      )
      break
    }
    frames.push({ line: line_idx, step, cell })
    line_idx += n_ions
  }
  return frames
}

// Indexed XDATCAR: open walks only headers and frame markers; a frame's coordinate lines are
// read on demand, straight into a numeric frame (what encode_frame makes of the decoded one).
// Plot rows take lattice and species from the header, but still parse the coordinates so a
// frame that cannot be read gets no plot point either.
export function open_xdatcar_frames(
  lines: TextLines,
  warn: WarnFn,
): AseFrames & { decode: (frame_idx: number) => TrajectoryFrame } {
  const frames = index_xdatcar_frames(lines, warn)
  const scanner = new LineScanner()
  const positions_of = (frame_idx: number): Float64Array => {
    // only the last frame can hold the torn final line, and a torn last frame was dropped
    const positions = read_positions(lines, frames[frame_idx], scanner)
    if (!positions)
      throw new Error(`XDATCAR frame ${frames[frame_idx].step} ends in a partial line`)
    return positions
  }
  return {
    frame_count: frames.length,
    // fresh numbers, lattice and pbc per frame: frames of one cell sharing them would let an
    // edit to one frame show in the others
    read: (frame_idx) => {
      const { step, cell } = frames[frame_idx]
      return create_numeric_md_frame(
        positions_of(frame_idx),
        cell.numbers.slice(),
        structuredClone(cell.lattice),
        [true, true, true],
        step,
        {},
        [],
        { fixed_order: false, warn },
      )
    },
    decode: (frame_idx) => {
      const { step, cell } = frames[frame_idx]
      const positions = positions_of(frame_idx)
      const coords = Array.from({ length: cell.elements.length }, (_unused, idx): Vec3 => [
        positions[idx * 3],
        positions[idx * 3 + 1],
        positions[idx * 3 + 2],
      ])
      return create_trajectory_frame(
        coords,
        cell.elements,
        cell.lattice,
        [true, true, true],
        step,
        {},
        undefined,
        warn,
      )
    },
    plot_row_frame: (frame_idx) => {
      const { step, cell } = frames[frame_idx]
      positions_of(frame_idx)
      return create_plot_row_frame(
        cell.numbers,
        cell.lattice,
        [true, true, true],
        step,
        {},
        warn,
      )
    },
  }
}

export function parse_vasp_xdatcar(
  content: string | TextLines,
  warn: WarnFn,
): ParsedTrajectory {
  const { frame_count, decode } = open_xdatcar_frames(TextLines.of(content), warn)
  const frames = decode_finite_frames(frame_count, decode, `XDATCAR`, warn)
  return { format: `xdatcar`, frames, metadata: {} }
}

// The eager open: parse_vasp_xdatcar's frames as trajectory_from_frames encodes them, plus
// their plot rows, read without Site records (10k atoms x 200 frames: 1.6 -> 0.35 s)
export function read_xdatcar_snapshots(content: string | TextLines, warn: WarnFn) {
  const { frame_count, read } = open_xdatcar_frames(TextLines.of(content), warn)
  const snapshots = decode_finite_frames(frame_count, read, `XDATCAR`, warn)
  // Its plot rows without re-reading lines; the reads already reported a singular lattice
  const properties = snapshots.map((snapshot, frame_idx) =>
    frame_property_row(
      numeric_row_frame(snapshot, () => {}),
      frame_idx,
    ),
  )
  return { snapshots, properties }
}
