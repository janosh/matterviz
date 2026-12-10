import { is_finite_number } from '#lib/utils.ts'
import type { NumericFrame, FrameChannels, VectorMaxima } from '../frame.ts'
import { EV_PER_A3_TO_GPA } from '#lib/constants.ts'
import type { Matrix3x3 } from '#lib/math.ts'
import type { ReadAtoms } from '../atom-batches.ts'
import { to_error } from 'svelte-widgets/utils'
import type {
  PositionStreamOptions,
  TrajectoryFrame,
  TrajectoryMetadata,
  TrajectoryPositionStream,
  TrajectoryRun,
  TrajectoryRunSignal,
  TrajectorySignal,
} from '#lib/trajectory/index.ts'

export type WarnFn = (message: string, error?: unknown) => void

export interface WarningCollector {
  warn: WarnFn
  // Emit a message at most once per key (e.g. one "invalid pbc" warning per file)
  warn_once: (key: string, message: string) => void
  readonly warnings: string[]
  // Hear a copy of every warning so far, at most once per microtask that added some
  subscribe: (listener: (warnings: readonly string[]) => void) => () => void
}

const log_to_console: WarnFn = (message, error) => {
  if (error === undefined) console.warn(message)
  else console.warn(`${message}:`, error)
}

// Per-call collector for non-fatal parse warnings (skipped atoms, dropped torn frames, …) so
// they reach the UI on the run instead of living in module-global state. Fatal failures throw.
// `log` also sees every warning: the console by default, since a lazy run's later frame reads
// warn after its summary has crossed to the UI, or an enclosing collector (a structure parser
// reading XYZ through the trajectory reader forwards into the file's own collector)
export const create_warning_collector = (
  log: WarnFn = log_to_console,
  warnings: string[] = [],
): WarningCollector => {
  const seen_keys = new Set<string>()
  const listeners = new Set<(warnings: readonly string[]) => void>()
  let flush_queued = false
  const flush = (): void => {
    flush_queued = false
    for (const listener of listeners) listener([...warnings])
  }
  const warn: WarnFn = (message, error) => {
    const detail = error === undefined ? `` : `: ${to_error(error).message}`
    warnings.push(`${message}${detail}`)
    log(message, error)
    if (!flush_queued) {
      flush_queued = true
      queueMicrotask(flush)
    }
  }
  return {
    warn,
    warn_once: (key, message) => {
      if (seen_keys.has(key)) return
      seen_keys.add(key)
      warn(message)
    },
    warnings,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

// The two ends of a run's warnings served across a boundary (worker port, embedding host).
// The far side posts only what was added since it subscribed: it subscribes in the same tick
// it snapshots the run summary, which carries the earlier ones. The near side's mirror appends
// them to `warnings` silently, since the far side already logged each one.
export const post_new_warnings = (
  run: Pick<TrajectoryRun, `warnings` | `subscribe_warnings`>,
  post: (added: readonly string[]) => void,
): (() => void) | undefined => {
  let sent = run.warnings.length
  return run.subscribe_warnings?.((warnings) => {
    // a warning added the tick it subscribed is in the summary already, not new
    if (warnings.length > sent) post(warnings.slice(sent))
    sent = warnings.length
  })
}

export const mirror_warning_collector = (
  warnings: string[],
): Pick<WarningCollector, `subscribe`> & { receive: (added: readonly string[]) => void } => {
  const { warn, subscribe } = create_warning_collector(() => {}, warnings)
  return {
    subscribe,
    receive: (added) => {
      for (const message of added) warn(message)
    },
  }
}

// Synchronous parsers report recoverable issues (skipped rows, guessed elements, placeholder
// cells) through parse_warn instead of threading a warn argument through every signature.
// It logs to the console unless collect_parse_warnings has installed a collector. Lazy
// trajectory readers, which warn after their run has opened, keep an explicit WarnFn.
let active_warn: WarnFn = log_to_console
export const parse_warn: WarnFn = (message, error) => active_warn(message, error)

// Run a synchronous parse with its parse_warn calls collected onto the result rather than
// logged. A nested collection also forwards each warning to the enclosing one.
export const collect_parse_warnings = <Value>(
  parse: () => Value,
): { value: Value; warnings: string[] } => {
  const outer = active_warn
  const collector = create_warning_collector(outer === log_to_console ? () => {} : outer)
  active_warn = collector.warn
  try {
    return { value: parse(), warnings: collector.warnings }
  } finally {
    active_warn = outer
  }
}

// Run-level facts a file records, in the shape TrajectoryRun carries them
interface ParsedRunFacts {
  // Short format tag for provenance: 'xyz' | 'lammps' | 'xdatcar' | 'ase' | 'pymatgen-json' | …
  format: string
  metadata: Record<string, unknown>
  // Simulation time per MD step
  time_step?: { value: number; unit: string }
  atom_masses?: number[]
}

// What every format parser returns: plain frames plus whatever run-level facts the file
// records. open_trajectory turns it into a TrajectoryRun.
export interface ParsedTrajectory extends ParsedRunFacts {
  frames: TrajectoryFrame[]
  // Frames are all in memory, so every run-level signal is too
  signals?: Record<string, TrajectorySignal>
}

// A parser that keeps its source open (HDF5 handle) and decodes frames on demand instead of
// materialising them. open_trajectory wraps it in an hdf5_run that owns `dispose`.
export interface LazyTrajectorySource extends ParsedRunFacts {
  atom_count?: number
  read_atoms?: ReadAtoms
  preview?: TrajectoryFrame
  frame_count: number
  read_frame: (frame_idx: number, channels?: FrameChannels) => NumericFrame
  // Sampled per-frame scalars (at most ~1000 rows) for the plot pane
  properties: TrajectoryMetadata[]
  // The run's exact vector maxima, from readers whose open pass sees every vector anyway;
  // without them hdf5_run scans a frame sample after the open
  vector_max_magnitudes?: VectorMaxima
  collect_positions: (options: PositionStreamOptions) => TrajectoryPositionStream
  // Descriptors for what collect_positions can stream, plus any signal read eagerly
  signals?: Record<string, TrajectoryRunSignal>
  dispose?: () => void
}

// === VASP text outputs (OUTCAR, vasprun.xml) ===

// VASP prints stress in kB; the trajectory labels declare pressure and stress in GPa
const KBAR_TO_GPA = 0.1

type StressMetadata = {
  stress: Matrix3x3
  pressure: number
  stress_max: number
  stress_frobenius: number
}
// Frame metadata for a stress tensor in the one convention every reader stores: GPa,
// positive = compressive (VASP's sign). The pressure is the trace mean. The 3x3 matrix is not
// plottable, so the two magnitudes come along (stress_frobenius, a default-visible series,
// otherwise had no producer).
const stress_metadata = (stress: Matrix3x3): StressMetadata => ({
  stress,
  pressure: (stress[0][0] + stress[1][1] + stress[2][2]) / 3,
  stress_max: Math.max(...stress.map((row, idx) => Math.abs(row[idx]))),
  stress_frobenius: Math.hypot(...stress.flat()),
})

// Stress as VASP prints it: kB, positive = compressive
export const vasp_stress_metadata = (stress_kbar: Matrix3x3): StressMetadata =>
  stress_metadata(stress_kbar.map((row) => row.map((val) => val * KBAR_TO_GPA)) as Matrix3x3)

// Stress as ASE stores it (.traj results, extXYZ `stress=`): eV/Å³, positive = tensile, as a
// 6-component Voigt vector [xx, yy, zz, yz, xz, xy] or a 3x3 tensor. Undefined if malformed.
export const ase_stress_metadata = (stress: unknown): StressMetadata | undefined => {
  const values = Array.isArray(stress) ? stress.flat() : []
  if (!values.every((value) => is_finite_number(value))) {
    return undefined
  }
  const to_gpa = (value: number) => -value * EV_PER_A3_TO_GPA
  if (values.length === 9) {
    return stress_metadata(
      [0, 3, 6].map((row) => values.slice(row, row + 3).map(to_gpa)) as Matrix3x3,
    )
  }
  if (values.length !== 6) return undefined
  const [xx, yy, zz, yz, xz, xy] = values.map(to_gpa)
  // oxfmt-ignore
  return stress_metadata([[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]])
}

// POTIM is the time step (fs) only when IBRION = 0; relaxations reuse the tag as a step scale
type VaspRunTags = { ibrion: number | null; potim: number | null; version?: string }

// The run-level facts every VASP output records, in ParsedTrajectory shape
export const vasp_run = (
  format: string,
  frames: TrajectoryFrame[],
  atom_masses: number[] | undefined,
  { ibrion, potim, version }: VaspRunTags,
): ParsedTrajectory => {
  const metadata: Record<string, unknown> = {}
  if (atom_masses) metadata.mass_unit = `amu`
  if (ibrion !== null) metadata.ibrion = ibrion
  if (version) metadata.vasp_version = version
  return {
    format,
    frames,
    metadata,
    ...(ibrion === 0 &&
      potim !== null &&
      potim > 0 && { time_step: { value: potim, unit: `fs` } }),
    ...(atom_masses && { atom_masses }),
  }
}
