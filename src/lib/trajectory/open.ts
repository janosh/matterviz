// The one way to turn bytes into a TrajectoryRun. Format detection stays direct (no plugin
// registry); large text files and all ASE files are indexed lazily instead of materialised.
// Text arrives as a string or as bytes; bytes past the JS string limit decode into line-aligned
// chunks (TextLines), so such a file still opens as XYZ, LAMMPS or XDATCAR.
// Decompression and HDF5 group choice belong to the caller (the file viewer): an ambiguous
// HDF5 file throws Hdf5GroupSelectionRequiredError.
import { display_idx } from '#lib/labels.ts'
import { HDF5_EXT_REGEX, INDEX_ABOVE_BYTES } from '#lib/constants.ts'
import { decode_text_chunks, MAX_STRING_CHARS, text_encoding_of } from '#lib/io/decompress.ts'
import { is_binary } from '#lib/io/is-binary.ts'
import { is_plain_object, to_error } from 'svelte-widgets/utils'
import type { AnyStructure } from '#lib/structure/index.ts'
import { is_structure_like, structure_from_json } from '#lib/structure/parsers/json.ts'
import { FORMAT_PATTERNS, xyz_ext_hint } from './format-detect.ts'
import {
  attach_frame_forces,
  has_multiple_xyz_frames,
  starts_with_xyz_frame,
  TextLines,
} from './helpers.ts'
import type { NumericFrame } from './frame.ts'
import type {
  AtomTypeMapping,
  ParseProgress,
  TrajectoryFrame,
  TrajectoryMetadata,
  TrajectorySource,
} from './index.ts'
import { ase_json_frame, is_ase_json } from './parse/ase-json.ts'
import { read_lammps_snapshots } from './parse/lammps.ts'
import { is_vasp_nmr_output, parse_vasp_outcar } from './parse/outcar.ts'
import { parse_pymatgen_trajectory } from './parse/pymatgen.ts'
import type { ParsedTrajectory, WarnFn, WarningCollector } from './parse/shared.ts'
import { collect_parse_warnings, create_warning_collector } from './parse/shared.ts'
import { read_xdatcar_snapshots } from './parse/vasp.ts'
import { parse_vasprun_xml } from './parse/vasprun.ts'
import { parse_xyz_trajectory, read_xyz_snapshots } from './parse/xyz.ts'
import type { TrajectoryProvenance, TrajectoryRun } from './run.ts'
import { indexed_text_run } from './runs/indexed-text.ts'
import { trajectory_from_frames, trajectory_from_snapshots } from './runs/memory.ts'

export {
  Hdf5GroupSelectionRequiredError,
  VaspoutElectronicOnlyError,
} from './parse/hdf5-errors.ts'
export { trajectory_from_frames } from './runs/memory.ts'

export interface OpenTrajectoryOptions {
  filename?: string
  signal?: AbortSignal
  on_progress?: (progress: ParseProgress) => void
  hdf5_group_path?: string
  // Map LAMMPS atom types to element symbols, e.g. { 1: 'Na', 2: 'Cl' }
  atom_type_mapping?: AtomTypeMapping
  // Index (decode on demand) XYZ, XDATCAR and LAMMPS payloads above this many bytes instead
  // of parsing every frame up front. Defaults to INDEX_ABOVE_BYTES.
  index_above_bytes?: number
}

// Bytes of a text payload the VASP/LAMMPS/single-XYZ detectors look at. A single frame of 30k
// atoms is ~1.5 MB, so this must hold one whole frame to recognise a lone XYZ structure.
const SNIFF_BYTES = 8 * 1024 * 1024

// UTF-8 size of a payload without encoding it: a 400 MB string would otherwise be copied
// into a throwaway Uint8Array just to compare against the threshold. Every UTF-16 unit is
// 1-3 UTF-8 bytes, so only the 1x-3x band needs the exact count.
const source_byte_size = (data: TrajectorySource, threshold = Infinity): number => {
  if (data instanceof Blob) return data.size
  if (data instanceof ArrayBuffer) return data.byteLength
  if (data.length > threshold || data.length * 3 <= threshold) return data.length
  return new TextEncoder().encode(data).byteLength
}

const run_from_parsed = (
  parsed: ParsedTrajectory,
  provenance: TrajectoryProvenance,
  collector: WarningCollector,
): TrajectoryRun =>
  trajectory_from_frames(parsed.frames, {
    provenance: { ...provenance, format: parsed.format },
    metadata: parsed.metadata,
    time_step: parsed.time_step,
    atom_masses: parsed.atom_masses,
    signals: parsed.signals,
    warnings: collector.warnings,
  })

// A JSON frame's structure as a real AnyStructure: pymatgen's default verbosity writes
// matrix + pbc and no scalar lattice params, older dumps no pbc at all, so the lattice is
// rebuilt from its matrix. Coordinates stay as written, like every other reader's frames.
const frame_structure = (structure: unknown, label: string | number): AnyStructure => {
  const context = typeof label === `number` ? `trajectory frame ${display_idx(label)}` : label
  if (!is_structure_like(structure)) {
    throw new Error(
      `Invalid structure in ${context}: expected non-empty 'sites' array with species and coordinates`,
    )
  }
  try {
    return structure_from_json(structure, { wrap: false })
  } catch (error) {
    throw new Error(`Invalid structure in ${context}: ${to_error(error).message}`, {
      cause: error,
    })
  }
}

// Frame objects or bare structures from a JSON array or `{ frames }`; step defaults to index.
// Per-atom forces in frame metadata move to the sites, with force_max/force_norm recorded.
const json_frames = (entries: unknown[], warn: WarnFn): TrajectoryFrame[] =>
  entries.map((entry, idx) => {
    const frame = entry as Record<string, unknown> | null
    const structure = frame_structure(frame?.structure ?? frame, idx)
    const metadata = attach_frame_forces(
      structure,
      (frame?.metadata as Record<string, unknown> | undefined) ?? {},
      `trajectory frame ${display_idx(idx)}`,
      warn,
    )
    return { structure, step: typeof frame?.step === `number` ? frame.step : idx, metadata }
  })

// Structure parsers report through parse_warn: route a successful parse's warnings onto the
// run (a failed one's describe no run)
const parse_json_value = (value: unknown, collector: WarningCollector): ParsedTrajectory => {
  const parsed = collect_parse_warnings(() => parse_json_frames(value, collector))
  for (const message of parsed.warnings) collector.warn(message)
  return parsed.value
}

const parse_json_frames = (value: unknown, collector: WarningCollector): ParsedTrajectory => {
  if (Array.isArray(value))
    return { format: `json`, frames: json_frames(value, collector.warn), metadata: {} }
  if (!is_plain_object(value)) throw new Error(`Invalid data format`)
  // an ASE JSON database: each row a frame, its index the step
  if (is_ase_json(value)) {
    const rows = value.ids.map((_id, row_idx) =>
      ase_json_frame(value, row_idx, collector.warn),
    )
    return { format: `ase-json`, frames: json_frames(rows, collector.warn), metadata: {} }
  }
  // `lattice` is null (not absent) for a pymatgen molecule trajectory
  if (
    value[`@class`] === `Trajectory` &&
    value.species &&
    value.coords &&
    `lattice` in value
  ) {
    return parse_pymatgen_trajectory(value, collector.warn)
  }
  if (Array.isArray(value.frames)) {
    const metadata = (value.metadata ?? {}) as Record<string, unknown>
    return { format: `json`, frames: json_frames(value.frames, collector.warn), metadata }
  }
  if (value.sites) {
    const frames = [
      { structure: frame_structure(value, `single structure`), step: 0, metadata: {} },
    ]
    return { format: `json`, frames, metadata: {} }
  }
  throw new Error(`Unrecognized trajectory format`)
}

// Run from an already-parsed JSON value: a pymatgen Trajectory, an ASE JSON database,
// `{ frames: [...] }`, an array of structures/frames, or a single structure. Synchronous; used
// by anywidget and JupyterLab.
export const trajectory_from_json = (
  value: unknown,
  provenance: TrajectoryProvenance = {},
): TrajectoryRun => {
  const collector = create_warning_collector()
  return run_from_parsed(parse_json_value(value, collector), provenance, collector)
}

const parse_text = (
  text: string | TextLines,
  options: OpenTrajectoryOptions,
  provenance: TrajectoryProvenance,
  collector: WarningCollector,
  index_above_bytes: number,
): TrajectoryRun => {
  const { filename, atom_type_mapping } = options
  const xyz_hint = xyz_ext_hint(filename)
  // Eager parsing materialises every frame's sites (a 74 MB XDATCAR grew the heap by 800 MB),
  // so large multi-frame text is indexed and decoded on demand
  const index = (provenance.source_bytes ?? 0) > index_above_bytes
  const indexed = (format: `xyz` | `xdatcar` | `lammps`): TrajectoryRun =>
    indexed_text_run(text, format, provenance, collector, atom_type_mapping)
  const parsed = (result: ParsedTrajectory): TrajectoryRun =>
    run_from_parsed(result, provenance, collector)
  // XYZ, XDATCAR and LAMMPS read the text line by line in either form; every other format
  // parses one string, which text in TextLines chunks is too long to be
  const whole = (): string => {
    if (typeof text === `string`) return text
    throw new Error(
      `${filename ?? `Text`} (${provenance.source_bytes} bytes) is too long for one JS string; only XYZ/EXTXYZ, LAMMPS dump and XDATCAR trajectories open past ${MAX_STRING_CHARS} bytes`,
    )
  }
  // Frames a reader already encoded, with their plot rows (no Site records in between)
  const snapshots_run = (
    format: string,
    {
      snapshots,
      ...extras
    }: {
      snapshots: NumericFrame[]
      properties: TrajectoryMetadata[]
      metadata?: Record<string, unknown>
    },
  ): TrajectoryRun =>
    trajectory_from_snapshots(snapshots, {
      ...extras,
      provenance: { ...provenance, format },
      warnings: collector.warnings,
    })
  if (xyz_hint !== false && has_multiple_xyz_frames(text)) {
    return index ? indexed(`xyz`) : snapshots_run(`xyz`, read_xyz_snapshots(text, collector))
  }
  const head = typeof text === `string` ? text.slice(0, SNIFF_BYTES) : text.head(SNIFF_BYTES)
  if (FORMAT_PATTERNS.vasp(head, filename)) {
    if (index) return indexed(`xdatcar`)
    return snapshots_run(`xdatcar`, read_xdatcar_snapshots(text, collector.warn))
  }
  if (FORMAT_PATTERNS.vasprun(head, filename)) {
    return parsed(parse_vasprun_xml(whole(), collector.warn))
  }
  // Renamed static NMR runs may have only the initial coordinates, no force table.
  if (
    FORMAT_PATTERNS.outcar(head, filename) ||
    (typeof text === `string` && is_vasp_nmr_output(text, filename))
  ) {
    return parsed(parse_vasp_outcar(whole(), collector.warn))
  }
  if (FORMAT_PATTERNS.lammpstrj(head, filename)) {
    if (index) return indexed(`lammps`)
    return snapshots_run(
      `lammps`,
      read_lammps_snapshots(text, collector.warn, atom_type_mapping),
    )
  }
  const data = whole()
  if (xyz_hint || (xyz_hint === null && starts_with_xyz_frame(head))) {
    // The trajectory reader, as for two frames: the structure parser dropped a lone EXTXYZ
    // frame's energy, forces and step, and wrapped its sites into the cell
    try {
      return parsed(parse_xyz_trajectory(data, collector))
    } catch (error) {
      // A declared XYZ format is authoritative; an unrecognized name can still hold JSON.
      if (xyz_hint)
        throw new Error(`Failed to parse ${filename} as XYZ: ${to_error(error).message}`, {
          cause: error,
        })
    }
  }
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch (error) {
    throw new Error(`Unsupported text format`, { cause: error })
  }
  return parsed(parse_json_value(value, collector))
}

// Leading bytes of a binary source, enough for is_binary's sniff
const BINARY_SNIFF_BYTES = 8192

// Parse on the calling thread (Trajectory's `source` prop uses a worker). The caller owns the
// returned run and must dispose() it.
export async function open_trajectory(
  input: TrajectorySource,
  options: OpenTrajectoryOptions = {},
): Promise<TrajectoryRun> {
  const {
    filename,
    signal,
    on_progress,
    hdf5_group_path,
    index_above_bytes = INDEX_ABOVE_BYTES,
  } = options
  signal?.throwIfAborted()
  // TextLines keeps a BOM, which hid a lone XYZ frame and frame 1 of a longer file
  const source =
    typeof input === `string` && input.startsWith(`\uFEFF`) ? input.slice(1) : input
  const report = (current: number, stage: string): void =>
    on_progress?.({ current, total: 100, stage })
  report(0, `Detecting format…`)
  const collector = create_warning_collector()
  const source_bytes = source_byte_size(source, index_above_bytes)
  const provenance: TrajectoryProvenance = { filename, source_bytes }

  const open_hdf5 = async (data: ArrayBuffer | Blob): Promise<TrajectoryRun> => {
    report(10, `Reading HDF5…`)
    // on demand: the HDF5 parsers are only needed for HDF5 files
    const [{ open_hdf5_trajectory }, { hdf5_run }] = await Promise.all([
      import('./parse/hdf5.ts'),
      import('./runs/hdf5.ts'),
    ])
    const result = await open_hdf5_trajectory(data, collector, filename, hdf5_group_path)
    const hdf5_provenance = {
      ...provenance,
      ...(hdf5_group_path && { hdf5_group: hdf5_group_path }),
    }
    if (result.kind === `parsed`) {
      signal?.throwIfAborted()
      return run_from_parsed(result.parsed, hdf5_provenance, collector)
    }
    // inside the try: an abort before the run owns the lazy source must still free its file copy
    try {
      signal?.throwIfAborted()
      return hdf5_run(result.lazy, hdf5_provenance, collector)
    } catch (error) {
      result.lazy.dispose?.()
      throw error
    }
  }

  let run: TrajectoryRun
  if (typeof source === `string`) {
    report(10, `Parsing trajectory…`)
    run = parse_text(source, options, provenance, collector, index_above_bytes)
  } else if (source instanceof Blob && HDF5_EXT_REGEX.test(filename ?? ``)) {
    run = await open_hdf5(source)
  } else if (source instanceof ArrayBuffer && FORMAT_PATTERNS.ase(source, filename)) {
    report(10, `Parsing ASE trajectory…`)
    run = indexed_text_run(source, `ase`, provenance, collector)
  } else if (source instanceof ArrayBuffer && FORMAT_PATTERNS.hdf5(source, filename)) {
    run = await open_hdf5(source)
  } else {
    // Any other bytes are text
    const head = new Uint8Array(
      source instanceof Blob
        ? await source.slice(0, BINARY_SNIFF_BYTES).arrayBuffer()
        : source.slice(0, BINARY_SNIFF_BYTES),
    )
    // sniffed as decoded text: every other byte of UTF-16 ASCII is NUL
    if (is_binary(new TextDecoder(text_encoding_of(head)).decode(head))) {
      throw new Error(`Unsupported binary format${filename ? `: ${filename}` : ``}`)
    }
    report(10, `Parsing trajectory…`)
    // Text that fits one string reads exactly like a string source; past that, only as lines
    const chunks = await decode_text_chunks(source)
    signal?.throwIfAborted()
    const text = chunks.length > 1 ? new TextLines(chunks) : chunks[0]
    run = parse_text(text, options, provenance, collector, index_above_bytes)
  }
  if (signal?.aborted) {
    run.dispose()
    throw signal.reason
  }
  report(100, `Complete`)
  return run
}
