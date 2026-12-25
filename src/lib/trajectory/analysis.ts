// Shared entry points of the whole-trajectory analyses (MSD, VACF, structure-id,
// spectroscopy, trails): one place that turns a run into a position sweep, and the frame
// accounting the analysis panes display before a sweep starts.
import { materialize_frame_result } from '#lib/trajectory/frame.ts'
import type { ViewerPaneOptions } from '#lib/overlays/index.ts'
import type {
  CollectPositionsOptions,
  FrameRange,
  ParseProgress,
  TrajectoryFrame,
  TrajectoryPositionStream,
} from './index.ts'
import { is_crystal } from '#lib/structure/validation.ts'
import { csv_line } from 'svelte-widgets/format'
import type { TrajectoryRun } from './run.ts'
import {
  DEFAULT_POSITION_STREAM_MAX_BYTES,
  resolve_frame_range,
  suggest_frame_stride,
} from './runs/accumulate.ts'

// The stream options an analysis's collector exposes to its pane
export type AnalysisStreamOptions = Pick<
  CollectPositionsOptions,
  `frame_stride` | `max_bytes` | `on_progress` | `signal` | `start_frame` | `end_frame`
>

// Frame stride that keeps `buffers` position-sized arrays per frame inside `max_bytes`, or
// null for an empty topology
export function suggest_analysis_frame_stride(
  run: TrajectoryRun,
  max_bytes = DEFAULT_POSITION_STREAM_MAX_BYTES,
  buffers = 1,
  frame_count = run.frame_count,
): number | null {
  const n_atoms = run.atom_count
  return n_atoms ? suggest_frame_stride(frame_count, n_atoms * buffers, max_bytes) : null
}

// Position-sized buffers a lag analysis holds for the run's positions: 2 when
// unwrapped_positions_of will cache an unwrapped copy of wrapped ones in a cell
export const position_buffers = ({ preview }: TrajectoryRun): 1 | 2 =>
  is_crystal(preview.structure) && preview.metadata?.coords_unwrapped !== true ? 2 : 1

export type CollectTrajectoryPositionsOptions = CollectPositionsOptions & {
  // Names the analysis in the errors below, e.g. `MSD`
  analysis_name: string
  // Frames the analysis needs at all (2 for a displacement, 3 for a central difference)
  min_frames?: number
}

export const UNEVEN_STEPS_MESSAGE = `Frames must have finite, increasing, uniformly spaced steps`

// Finished sweeps per run and request, held weakly through their position buffer: while one
// consumer keeps the buffer (the MSD pane its input, VACF its wrapped copy), another asking
// for the same frames and channels (VACF without stored velocities) shares it instead of
// re-reading every frame into a second one, and nothing here keeps it alive past its last
// consumer. Each hit returns a fresh object so a recollect still recomputes. Only settled
// sweeps are shared, so no consumer inherits another's abort signal or progress callback.
const collected_buffers = new WeakMap<TrajectoryRun, Map<string, WeakRef<Float64Array>>>()
const stream_of_buffer = new WeakMap<Float64Array, TrajectoryPositionStream>()

// Async so the guards below reject like a failing sweep does, and one catch covers both
export const collect_trajectory_positions = async (
  run: TrajectoryRun,
  { analysis_name, min_frames = 1, ...options }: CollectTrajectoryPositionsOptions,
): Promise<TrajectoryPositionStream> => {
  const { start_frame, end_frame } = resolve_frame_range(run.frame_count, options)
  const { frame_stride = 1, max_bytes, vector_keys, signal_keys, signal } = options
  const collected_frames = Math.ceil((end_frame - start_frame) / frame_stride)
  if (collected_frames < min_frames) {
    throw new Error(
      `${analysis_name}: need at least ${min_frames} frames, got ${collected_frames}`,
    )
  }
  if (!run.collect_positions) throw new Error(no_full_pass_message(run, analysis_name))
  // max_bytes belongs to the request: a budget a fresh sweep would refuse must still refuse
  const key = JSON.stringify([
    start_frame,
    end_frame,
    frame_stride,
    max_bytes,
    vector_keys,
    signal_keys,
  ])
  const buffers = collected_buffers.get(run) ?? new Map<string, WeakRef<Float64Array>>()
  collected_buffers.set(run, buffers)
  const buffer = buffers.get(key)?.deref()
  const cached = buffer && stream_of_buffer.get(buffer)
  if (cached) {
    signal?.throwIfAborted()
    return { ...cached }
  }
  const stream = await run.collect_positions(options)
  stream_of_buffer.set(stream.positions, stream)
  buffers.set(key, new WeakRef(stream.positions))
  return stream
}

// Why a run without collect_positions cannot be analysed; shown by the panes and thrown by
// collect_trajectory_positions so the two never drift apart
export const no_full_pass_message = (run: TrajectoryRun, analysis_name: string): string =>
  `${analysis_name} needs a pass over all ${run.frame_count} frames, but this ` +
  `${run.provenance.format ?? `host-served`} trajectory only serves frames one at a time. ` +
  `Open the file directly (not through the host) to analyse it.`

// Integer >= 1 from a numeric input, else `fallback`: <input type="number"> writes null when
// cleared and Infinity for a `1e999` entry, and the sweep/stride helpers reject both outright
export const positive_int = (value: number | null | undefined, fallback: number): number =>
  value != null && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback

// undefined = steps not yet known; null = known irregular/invalid sampling. Scan only the
// selected samples, without allocating another step array for a potentially large window.
export function analysis_step_interval(
  step_at: (idx: number) => number | undefined,
  n_frames: number,
): number | null | undefined {
  if (n_frames < 2) return undefined
  const first = step_at(0)
  const last = step_at(n_frames - 1)
  if (first === undefined || last === undefined) return undefined
  const delta = (last - first) / (n_frames - 1)
  if (!Number.isFinite(first) || !Number.isFinite(delta) || delta <= 0) return null
  let previous = first
  for (let idx = 1; idx < n_frames; idx++) {
    const step = step_at(idx)
    if (step === undefined) return undefined
    // Allow four f64 epsilons at the step scale for subtraction/multiplication rounding.
    const tolerance =
      4 * Number.EPSILON * Math.max(Math.abs(first), Math.abs(step), idx * delta)
    if (
      !Number.isFinite(step) ||
      step <= previous ||
      Math.abs(step - first - idx * delta) > tolerance
    )
      return null
    previous = step
  }
  return delta
}

// Physical times only when every source step is known: sparse previews must not invent an
// interpolated window, and an MD timestep scales recorded steps, never frame indices.
export function analysis_frame_times(
  run: TrajectoryRun | undefined,
): { values: number[]; unit: string } | null {
  if (!run?.time_step || run.properties.rows.length !== run.frame_count) return null
  const { time_step } = run
  const values = run.properties.rows.map(({ frame_number, step }, idx) =>
    frame_number === idx ? step * time_step.value : NaN,
  )
  const increasing = values.every(
    (value, idx) => Number.isFinite(value) && (idx === 0 || value > values[idx - 1]),
  )
  return increasing ? { values, unit: time_step.unit } : null
}

// Adapts a sweep's (done, total) callback to the pane's progress shape
export const sweep_progress =
  (on_progress: (progress: ParseProgress) => void) =>
  (done: number, total: number): void =>
    on_progress({ current: done, total, stage: `frame ${done} of ${total}` })

// === TrajectoryAnalysisPane contract ===

// What the pane hands to a module's `controls`, `hint` and `children` snippets. Every field
// is a live getter onto its own signal, so read only what you need: reading `dt_collected`
// subscribes to the frame stride, and a fresh options object re-runs the module's compute.
export type AnalysisPaneContext<Input> = {
  input: Input | undefined
  // True once a usable timestep is entered; `dt_collected` is then the time between two
  // COLLECTED frames (source dt × frame stride) in `time_unit`
  has_valid_dt: boolean
  dt_collected: number
  time_unit: string
  collected_frames: number
  n_atoms: number
  // True while `collect` is running, for plots that show their own in-progress state
  collecting: boolean
}

// Props of a lag-analysis pane (MSD, VACF); all but `result` and `on_curve_hover` are the
// shared pane's
export type LagAnalysisPaneProps<Result> = ViewerPaneOptions & {
  run?: TrajectoryRun
  pane_open?: boolean
  result?: Result
  // Time between source frames as recorded in the file, seeding a real time axis (a VDOS in
  // THz) instead of lags in frames; the user can still override it
  default_dt?: number | null
  default_time_unit?: string
  // Curve under the pointer (element symbol or `Total`), for highlighting its atoms
  on_curve_hover?: (label: string | null) => void
}

// What the pane passes to a module's collector
export type AnalysisCollectOptions = FrameRange & {
  frame_stride: number
  on_progress: (progress: ParseProgress) => void
  // Aborted once the answer can no longer be used (a newer collect, a trajectory swap, or the
  // pane unmounting), so collectors that honour it stop reading frames early
  signal: AbortSignal
}

export function analysis_pane_setup(
  run: TrajectoryRun | undefined,
  // Receives the selected frame count for budgeting. Omit for frame-at-a-time analyses.
  suggest_stride?: (run: TrajectoryRun, frame_count: number) => number | null,
  frame_stride: number | null = 1,
  range: FrameRange = {},
) {
  const safe_stride = positive_int(frame_stride, 1)
  const total_frames = run?.frame_count ?? 0
  const { start_frame, end_frame } = total_frames
    ? resolve_frame_range(total_frames, range)
    : { start_frame: 0, end_frame: 0 }
  const selected_frames = end_frame - start_frame
  return {
    total_frames,
    n_atoms: run?.atom_count ?? 0,
    safe_stride,
    collected_frames: Math.ceil(selected_frames / safe_stride),
    suggested_stride: run ? (suggest_stride?.(run, selected_frames) ?? null) : null,
    can_collect: run?.collect_positions !== undefined,
  }
}

const check_positive_ints = (fn_name: string, values: Record<string, number>): void => {
  for (const [name, value] of Object.entries(values)) {
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`${fn_name}: ${name} must be a positive integer, got ${value}`)
    }
  }
}

// Stride and sample size of at most `max_frames` evenly spaced frames out of `n_frames`. ceil,
// not floor: a stride that rounds down would let ceil(n_frames / stride) exceed the cap
const strided_sample = (
  n_frames: number,
  max_frames: number,
): { n_frames: number; frame_stride: number } => {
  const frame_stride = Math.max(1, Math.ceil(n_frames / max_frames))
  return { n_frames: Math.ceil(n_frames / frame_stride), frame_stride }
}

// Evenly spaced source-frame indices, at most `max_frames` of them, for the frame-at-a-time
// sweeps (structure-id, RDF) whose per-frame cost caps the sample rather than memory.
export function sweep_frame_plan(
  total_frames: number,
  max_frames: number,
  range: FrameRange = {},
): { frame_numbers: number[]; frame_stride: number } {
  check_positive_ints(`sweep_frame_plan`, { total_frames, max_frames })
  const { start_frame, end_frame } = resolve_frame_range(total_frames, range)
  const { n_frames, frame_stride } = strided_sample(end_frame - start_frame, max_frames)
  const frame_numbers = Array.from(
    { length: n_frames },
    (_unused, idx) => start_frame + idx * frame_stride,
  )
  return { frame_numbers, frame_stride }
}

// Size of `sweep_frame_plan` over a pane's selected window, counted without building the frame
// list (the panes' controls re-render on every input), plus their `N of M frames (every k)` hint.
// Zero frames while the window is empty: the hints render before a trajectory (or a non-empty
// window) is loaded.
export const window_sweep_size = (
  window_frames: number,
  max_frames: number,
): { n_frames: number; frame_stride: number; label: string } => {
  let sample = { n_frames: 0, frame_stride: 1 }
  if (window_frames > 0) {
    check_positive_ints(`window_sweep_size`, { window_frames, max_frames })
    sample = strided_sample(window_frames, max_frames)
  }
  const { n_frames, frame_stride } = sample
  const every = frame_stride > 1 ? ` (every ${frame_stride})` : ``
  return { n_frames, frame_stride, label: `${n_frames} of ${window_frames} frames${every}` }
}

export interface FrameSweepOptions extends FrameRange {
  max_frames: number
  // Visits in flight at once, for visitors backed by a worker pool (default one: a single
  // worker gains nothing from more, and each frame in flight is a structure held in memory)
  concurrency?: number
  on_progress?: (done: number, total: number) => void
  // Stops the sweep between frames; the visitor gets it too for its worker request
  signal?: AbortSignal
}

// Visit `sweep_frame_plan`'s frames. Frames are read and visits start in frame order (a
// visitor's synchronous prefix sees frames in sequence); results come back in frame order.
export async function sweep_frames<Result>(
  run: TrajectoryRun,
  { max_frames, on_progress, signal, concurrency = 1, ...range }: FrameSweepOptions,
  visit: (frame: TrajectoryFrame, frame_number: number) => Promise<Result>,
): Promise<{ results: Result[]; frame_numbers: number[]; frame_stride: number }> {
  const { frame_numbers, frame_stride } = sweep_frame_plan(run.frame_count, max_frames, range)
  const visits: Promise<Result>[] = []
  let done = 0
  for (const frame_number of frame_numbers) {
    // A slot frees once the visit `concurrency` frames back settles; a failure throws here
    await visits[visits.length - concurrency]
    signal?.throwIfAborted()
    const frame = await materialize_frame_result(run.read_frame(frame_number, signal))
    signal?.throwIfAborted()
    const visiting = visit(frame, frame_number).then((result) => {
      signal?.throwIfAborted()
      on_progress?.(++done, frame_numbers.length)
      return result
    })
    visiting.catch(() => {}) // rethrown by the slot wait or Promise.all, never unhandled
    visits.push(visiting)
  }
  const results = await Promise.all(visits)
  signal?.throwIfAborted()
  return { results, frame_numbers, frame_stride }
}

// Column-wise numbers to CSV (header row = keys, one row per index, empty past a short column),
// the shape every analysis result already has: a lag/r/frequency axis plus one column per curve.
export function columns_to_csv(columns: Record<string, ArrayLike<number>>): string {
  const keys = Object.keys(columns)
  const n_rows = Math.max(0, ...keys.map((key) => columns[key].length))
  const rows = Array.from({ length: n_rows }, (_unused, row_idx) =>
    keys.map((key) => columns[key][row_idx]),
  )
  return [keys, ...rows].map(csv_line).join(`\n`)
}
