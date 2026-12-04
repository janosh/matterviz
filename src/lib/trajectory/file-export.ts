// Serialize trajectory frames back to files. Frames are pulled one at a time through a
// resolver rather than read off `trajectory.frames`, because an indexed trajectory keeps only
// a handful of frames in memory and would otherwise export a truncated file.
import { EV_PER_A3_TO_GPA } from '#lib/constants.ts'
import { strip_compression_extensions } from '#lib/io/decompress.ts'
import { display_idx, trajectory_property_config } from '#lib/labels.ts'
import { structure_to_poscar_str, structure_to_xyz_str } from '#lib/structure/export.ts'
import { is_finite_matrix3x3, partition_point, transpose_3x3 } from '#lib/math.ts'
import { is_finite_number } from '#lib/utils.ts'
import { to_error, yield_turn } from 'svelte-widgets/utils'
import { rows_to_csv } from 'svelte-widgets/format'
import { zipSync } from 'fflate'
import { frame_property_row } from './extract.ts'
import type { TrajectoryFrame, TrajectoryMetadata } from './index.ts'
import { extract_label_and_unit } from './plotting.ts'
import { ASE_3X3_KEYS } from './parse/xyz.ts'
import type { TrajectoryRun } from './run.ts'

// Resolve one frame by index; null when the index is out of range or the load failed.
export type TrajectoryFrameResolver = (
  frame_idx: number,
  signal?: AbortSignal,
) => TrajectoryFrame | null | Promise<TrajectoryFrame | null>

// Strip compression and known trajectory suffixes so `run.extxyz.gz` exports as `run`, then
// keep only filename-safe characters. Leading and trailing separators go too, so `run (1).traj`
// exports as `run_1` rather than `run_1_`.
export function trajectory_export_basename(filename: string): string {
  // Case-preserving: this names a file the user sees
  const base = strip_compression_extensions(filename.split(/[/\\]/).pop() ?? ``, {
    lowercase: false,
  })
    .replace(/\.(?:extxyz|xyz|traj|h5|hdf5|lammpstrj|dump|xml|json)$/i, ``)
    .replaceAll(/[^A-Za-z0-9._-]+/g, `_`)
    .replaceAll(/^[._-]+|[._-]+$/g, ``)
  return base || `trajectory`
}

// 1-based frame number, zero-padded so `ls` or `cat *.vasp` sorts in trajectory order
export function poscar_frame_filename(
  filename: string,
  frame_idx: number,
  total_frames: number,
): string {
  const width = Math.max(4, String(total_frames).length)
  const padded = String(display_idx(frame_idx)).padStart(width, `0`)
  return `${trajectory_export_basename(filename)}_frame_${padded}.vasp`
}

// Recomputed from the cell on read, or written explicitly below, so re-emitting them in the
// comment would duplicate or contradict the file.
const SKIP_METADATA_KEYS = new Set([`step`, `volume`])

// A finite flat vector or 3x3 matrix as ASE writes it: plain values, or JSON where plain text
// would read back as something else (a 1-vector as a scalar, a 9-vector of a 3x3 key as a
// matrix, any other key's matrix as a flat 9-vector); 3x3 keys (stress, virial) column-major
function extxyz_array_value(key: string, value: unknown): string | undefined {
  const is_3x3_key = ASE_3X3_KEYS.has(key)
  if (Array.isArray(value) && value.length > 0 && value.every(Number.isFinite)) {
    const ambiguous = value.length === 1 || (value.length === 9 && is_3x3_key)
    return ambiguous ? `_JSON ${JSON.stringify(value)}` : value.join(` `)
  }
  if (!is_finite_matrix3x3(value)) return undefined
  return is_3x3_key ? transpose_3x3(value).flat().join(` `) : `_JSON ${JSON.stringify(value)}`
}

// ASE infers numbers and booleans even inside quotes. Its _JSON form preserves ambiguous
// strings, and lets a line break stay inside a single-line header. ASE always reads uid as text.
function extxyz_label_value(key: string, value: string): string {
  const uid = key.toLowerCase() === `uid`
  if (uid && /[\r\n]/u.test(value))
    throw new Error(`An extXYZ uid cannot contain a line break`)
  // An initial word outside ASE's numeric and boolean vocabularies makes a plain value text.
  const word = value.trimStart().split(/[\s,]/u, 1)[0]
  const plain =
    /^[a-z]/iu.test(word) && !/^(?:nan|inf(?:inity)?|true|false|[tf])$/iu.test(word)
  const text =
    uid || (plain && !/[\r\n]/u.test(value)) ? value : `_JSON ${JSON.stringify(value)}`
  return text.replaceAll(/[\\"]/gu, `\\$&`)
}

// Serialize one frame as an extXYZ block, preserving the metadata that lives on the frame
// rather than its structure. Single-structure export reads forces off site properties and
// knows nothing about energy or step, so both are merged in here. Vectors go out as quoted
// arrays; stress as ASE expects it (eV/Å³, tensile positive, 9 values), and only when it is
// in the readers' shared convention (GPa, compressive positive), which stress_frobenius marks:
// pymatgen's unitless raw stress is left out rather than mislabelled.
export function trajectory_frame_to_extxyz_str(frame: TrajectoryFrame): string {
  const xyz = structure_to_xyz_str(frame.structure)
  const extra = [`step=${frame.step}`]
  let empty_uid = ``
  const metadata = frame.metadata ?? {}
  for (let [key, value] of Object.entries(metadata)) {
    if (SKIP_METADATA_KEYS.has(key)) continue
    if (key === `stress`) {
      if (typeof metadata.stress_frobenius !== `number` || !is_finite_matrix3x3(value))
        continue
      value = value.map((row) => row.map((gpa) => -gpa / EV_PER_A3_TO_GPA))
    }
    const name = key.replaceAll(/[^\w-]/gu, `_`)
    // Number.isFinite, not typeof: a NaN or Infinity would emit `energy=NaN` into the comment,
    // which every downstream extXYZ reader parses back as a number that isn't one.
    if (typeof value === `boolean` || Number.isFinite(value)) extra.push(`${name}=${value}`)
    // ASE's parser consumes the next pair after an empty uid unless it ends the header.
    else if (value === `` && name.toLowerCase() === `uid`) empty_uid = ` ${name}=""`
    else if (typeof value === `string`)
      extra.push(`${name}="${extxyz_label_value(name, value)}"`)
    else {
      const array_value = extxyz_array_value(name, value)
      if (array_value) extra.push(`${name}="${array_value}"`)
    }
  }
  // Only the header changes; keep atom rows intact instead of splitting and joining them all.
  return xyz.replace(/^[^\n]*\n[^\n]*/, (header) => `${header} ${extra.join(` `)}${empty_uid}`)
}

// Walk an inclusive frame range, resolving one frame at a time. The event loop gets a turn
// every YIELD_EVERY_FRAMES so a long export doesn't freeze the tab; awaiting a macrotask per
// frame would instead dominate the serialization itself.
const YIELD_EVERY_FRAMES = 16

// Frame count of an inclusive range, throwing on anything a caller could mistake for a
// successful short export (reversed, fractional, negative, or NaN bounds).
function frame_range_length(start_frame: number, end_frame: number): number {
  if (
    !Number.isInteger(start_frame) ||
    !Number.isInteger(end_frame) ||
    start_frame < 0 ||
    end_frame < start_frame
  ) {
    throw new Error(`Invalid trajectory frame range ${start_frame}-${end_frame}`)
  }
  return end_frame - start_frame + 1
}

async function* iter_export_frames(
  start_frame: number,
  end_frame: number,
  resolve_frame: TrajectoryFrameResolver,
  on_progress?: (completed: number, total: number) => void,
  signal?: AbortSignal,
): AsyncGenerator<[frame_idx: number, frame: TrajectoryFrame]> {
  const total = frame_range_length(start_frame, end_frame)
  for (let frame_idx = start_frame; frame_idx <= end_frame; frame_idx++) {
    signal?.throwIfAborted()
    // Same reason as serialize_frame below: a lazy resolver reading frame 3127 off disk fails
    // with an I/O or parse message that names no frame.
    let frame: TrajectoryFrame | null | undefined
    try {
      frame = await resolve_frame(frame_idx, signal)
    } catch (error) {
      signal?.throwIfAborted()
      throw new Error(
        `Failed to load trajectory frame ${display_idx(frame_idx)}: ${to_error(error).message}`,
        { cause: error },
      )
    }
    signal?.throwIfAborted()
    // Emitting a short file would look like a successful export of a shorter run
    if (!frame?.structure?.sites) {
      throw new Error(`Trajectory frame ${display_idx(frame_idx)} is not available for export`)
    }
    yield [frame_idx, frame]
    const completed = frame_idx - start_frame + 1
    on_progress?.(completed, total)
    signal?.throwIfAborted()
    if (completed < total && completed % YIELD_EVERY_FRAMES === 0) await yield_turn()
  }
}

// Name the frame a serializer choked on. Its own errors ("No lattice information for POSCAR
// export") say nothing about where in a 5000-frame range the bad frame is.
const serialize_frame = <T>(frame_idx: number, serialize: () => T): T => {
  try {
    return serialize()
  } catch (error) {
    throw new Error(
      `Failed to serialize trajectory frame ${display_idx(frame_idx)}: ${to_error(error).message}`,
      { cause: error },
    )
  }
}

// Serialize an inclusive frame range as multi-frame extXYZ. Only the emitted text is retained,
// so a lazily-loaded trajectory can be exported without holding every decoded frame at once.
// A Blob of per-frame texts, as one string tops out near 512 MB (10k frames of 1k atoms).
export async function serialize_extxyz_frame_range(
  start_frame: number,
  end_frame: number,
  resolve_frame: TrajectoryFrameResolver,
  on_progress?: (completed: number, total: number) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const chunks: string[] = []
  for await (const [frame_idx, frame] of iter_export_frames(
    start_frame,
    end_frame,
    resolve_frame,
    on_progress,
    signal,
  ))
    chunks.push(`${serialize_frame(frame_idx, () => trajectory_frame_to_extxyz_str(frame))}\n`)
  return new Blob(chunks)
}

// Build a ZIP of one numbered POSCAR per frame over the inclusive range.
export async function create_poscar_frame_range_zip(
  start_frame: number,
  end_frame: number,
  resolve_frame: TrajectoryFrameResolver,
  filename: string,
  total_frames: number,
  on_progress?: (completed: number, total: number) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const encoder = new TextEncoder()
  const files: Record<string, Uint8Array> = {}
  for await (const [frame_idx, frame] of iter_export_frames(
    start_frame,
    end_frame,
    resolve_frame,
    on_progress,
    signal,
  )) {
    files[poscar_frame_filename(filename, frame_idx, total_frames)] = encoder.encode(
      serialize_frame(frame_idx, () => `${structure_to_poscar_str(frame.structure)}\n`),
    )
  }
  return new Blob([zipSync(files)], { type: `application/zip` })
}

// === Per-frame property tables (CSV/JSON) ===

// One frame's numbers: the 0-based frame index (1-based only in the CSV/JSON written below)
// and MD step that identify it, plus every numeric property the extractor (or the pre-extracted plot metadata) yielded for it.
export interface TrajectoryPropertyRow {
  frame: number
  step: number
  properties: Record<string, number>
  labels?: Record<string, string>
}

export interface TrajectoryPropertyTable {
  start_frame: number
  end_frame: number
  // Where the numbers came from: whole frames pulled through the resolver, or the run's
  // property rows when they hold an entry for every frame in the range.
  source: `frames` | `properties`
  rows: TrajectoryPropertyRow[]
}

// `Step` duplicates the row's own step column. Non-finite values are dropped rather than
// written as `NaN`/`Infinity` text, leaving the cell empty - same rule the extXYZ comment
// writer applies.
function export_row({
  frame_number: frame,
  step,
  properties,
  labels,
}: TrajectoryMetadata): TrajectoryPropertyRow {
  const numeric: Record<string, number> = Object.create(null)
  for (const [key, value] of Object.entries(properties)) {
    if (key !== `Step` && is_finite_number(value)) numeric[key] = value
  }
  return { frame, step, properties: numeric, ...(labels && { labels }) }
}

// Rows straight off the run's property rows, or null when they miss even one frame of the
// range. Partial coverage must not silently export fewer rows than the range has frames.
function property_rows(
  metadata_rows: readonly TrajectoryMetadata[],
  start_frame: number,
  end_frame: number,
): TrajectoryPropertyRow[] | null {
  const start = partition_point(metadata_rows, (row) => row.frame_number < start_frame)
  const rows: TrajectoryPropertyRow[] = []
  for (let frame_idx = start_frame; frame_idx <= end_frame; frame_idx++) {
    const meta = metadata_rows[start + frame_idx - start_frame]
    if (meta?.frame_number !== frame_idx) return null
    rows.push(export_row(meta))
  }
  return rows
}

// Build a per-frame property table over an inclusive range. Prefers the run's already
// extracted property rows (no frame reads at all), else walks the range through the resolver
// so a sampled (HDF5) run exports every frame rather than its plot sample.
export async function collect_frame_property_rows(
  start_frame: number,
  end_frame: number,
  resolve_frame: TrajectoryFrameResolver,
  run: TrajectoryRun,
  on_progress?: (completed: number, total: number) => void,
  signal?: AbortSignal,
): Promise<TrajectoryPropertyTable> {
  signal?.throwIfAborted()
  const total = frame_range_length(start_frame, end_frame)

  const ready_rows = property_rows(run.properties.rows, start_frame, end_frame)
  if (ready_rows) {
    on_progress?.(total, total)
    signal?.throwIfAborted()
    return { start_frame, end_frame, source: `properties`, rows: ready_rows }
  }

  const rows: TrajectoryPropertyRow[] = []
  for await (const [frame_idx, frame] of iter_export_frames(
    start_frame,
    end_frame,
    resolve_frame,
    on_progress,
    signal,
  )) {
    rows.push(
      serialize_frame(frame_idx, () => export_row(frame_property_row(frame, frame_idx))),
    )
  }
  return { start_frame, end_frame, source: `frames`, rows }
}

// Name columns over the whole range. Numbers take precedence, so a label cannot overwrite
// a property, a unit-bearing CSV header, or the row's own frame and step.
function property_table_data(rows: TrajectoryPropertyRow[], csv: boolean) {
  const headers = new Set([`frame`, `step`])
  const names: Record<string, string> = Object.create(null)
  const label_names: Record<string, string> = Object.create(null)
  const units: Record<string, string> = Object.create(null)
  const add_header = (name: string, prefix: string) => {
    while (headers.has(name)) name = `${prefix}:${name}`
    headers.add(name)
    return name
  }
  for (const { properties } of rows) {
    for (const key of Object.keys(properties)) {
      if (key in names) continue
      const { unit } = extract_label_and_unit(key, trajectory_property_config)
      const name = add_header(csv && unit ? `${key} (${unit})` : key, `property`)
      names[key] = name
      if (unit) units[name] = unit
    }
  }
  const records = rows.map(({ frame, step, properties, labels }) => {
    const record: Record<string, string | number> = Object.create(null)
    for (const [key, value] of Object.entries(properties)) record[names[key]] = value
    record.frame = display_idx(frame)
    record.step = step
    if (labels) {
      for (const [key, value] of Object.entries(labels)) {
        label_names[key] ??= add_header(key, `label`)
        record[label_names[key]] = value
      }
    }
    return record
  })
  return { headers, records, units }
}

export function frame_rows_to_csv({ rows }: TrajectoryPropertyTable): string {
  const { headers, records } = property_table_data(rows, true)
  // Explicit headers keep frame and step ahead of integer-like property names.
  return rows_to_csv(records, [...headers])
}

export function frame_rows_to_json(table: TrajectoryPropertyTable): string {
  const { start_frame, end_frame, source, rows } = table
  const { records, units } = property_table_data(rows, false)
  return `${JSON.stringify(
    {
      frame_range: [start_frame, end_frame].map(display_idx),
      n_frames: rows.length,
      source,
      units,
      rows: records,
    },
    null,
    2,
  )}\n`
}
