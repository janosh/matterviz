// Public surface of the trajectory subsystem: the run contract, the two components, the
// analysis panes and the shared types every consumer needs.
import type { ElementSymbol } from '#lib/element/index.ts'
import type { FileLoadData } from '#lib/io/index.ts'
import type { Matrix3x3 } from '#lib/math.ts'
import type { AnyStructure, Pbc } from '#lib/structure/index.ts'
import type { TrajectoryRun } from './run.ts'
import type { NumericFrame } from './frame.ts'

export * from './analysis.ts'
export { trajectory_from_binary } from './binary.ts'
export {
  group_atoms_by_element,
  unwrap_flat_positions,
  unwrapped_positions_of,
} from './positions.ts'
export * from './hotspots.ts'
export {
  create_local_order_tracker,
  LOCAL_ORDER_COLORINGS,
  local_order_color_config,
  type LocalOrderColoring,
  SOLID_FRACTION_KEY,
} from './local-order.svelte.ts'
export * from './movie.ts'
export {
  Hdf5GroupSelectionRequiredError,
  open_trajectory,
  type OpenTrajectoryOptions,
  trajectory_from_frame_source,
  trajectory_from_frames,
  trajectory_from_json,
  VaspoutElectronicOnlyError,
} from './open.ts'
export {
  is_loaded_signal,
  is_signal_descriptor,
  summarize_run,
  sync_run,
  TrajectoryProperties,
  type SyncRunSource,
  type TrajectoryProvenance,
  type TrajectoryRun,
  type TrajectoryRunSummary,
} from './run.ts'
export {
  encode_frame,
  materialize_frame,
  materialize_frame_result,
  type NumericFrame,
  type FrameChannels,
} from './frame.ts'
export type { MemoryRunExtras } from './runs/memory.ts'
export { default as Trajectory } from './Trajectory.svelte'
export { default as TrajectoryAnalysisPane } from './TrajectoryAnalysisPane.svelte'
export { default as TrajectoryDataInspector } from './TrajectoryDataInspector.svelte'
export { default as TrajectoryError } from './TrajectoryError.svelte'
export { default as TrajectoryExportPane } from './TrajectoryExportPane.svelte'
export { default as TrajectoryFramesPane } from './TrajectoryFramesPane.svelte'
export { default as TrajectoryInfoPane } from './TrajectoryInfoPane.svelte'
export { full_data_extractor, structural_data_extractor } from './extract.ts'
export type {
  TrajectoryFrameResolver,
  TrajectoryPropertyRow,
  TrajectoryPropertyTable,
} from './file-export.ts'
export type {
  FrameStepSamples,
  PlotSeriesOptions,
  TrajectoryXMap,
  TrajectoryXQuantity,
} from './plotting.ts'

// LAMMPS atom type -> element symbol, e.g. { 1: 'Na', 2: 'Cl' }
export type AtomTypeMapping = Record<number, ElementSymbol>

// Core trajectory types
export interface ParseProgress {
  current: number
  total: number
  stage: string
}

export interface TrajectoryFrame {
  structure: AnyStructure
  // MD/ionic step recorded in the file. A LAMMPS dump written every 500 steps counts
  // 0, 500, 1000, … so this is NOT the frame's position in the trajectory.
  step: number
  metadata?: Record<string, unknown>
}

export interface TrajectoryMetadata {
  frame_number: number
  step: number
  properties: Record<string, number>
  // The frame's text values (extXYZ `icsd_id=...`, `config_type=...`): for lookup, not plots
  labels?: Record<string, string>
}

// Contiguous samples with an independent MD-step axis.
export interface TrajectorySignal {
  values: Float64Array
  sample_shape: number[]
  steps: number[]
  unit?: string
}

// A signal the run can stream on request (collect_positions `signal_keys`, or `vector_keys`
// for a per-atom [n_atoms, 3] signal with one sample per frame) but has not loaded
export interface TrajectorySignalDescriptor {
  sample_shape: number[]
  sample_count: number
  unit?: string
  // true when the signal's step axis is the geometry's (one sample per frame, same steps),
  // decided by the parser that has both axes. Only then may a [n_atoms, 3] signal be
  // streamed strided beside positions via `vector_keys`; `sample_count === frame_count`
  // alone does not imply it (a velocity on steps [1, 2, 3, 4] beside frames on [0, 1, 2, 3])
  frame_aligned?: boolean
}

// One entry of `TrajectoryRun.signals`: loaded (`values` present) or a lazy descriptor. Use
// `is_loaded_signal` / `is_signal_descriptor` from run.ts to tell them apart.
export type TrajectoryRunSignal = TrajectorySignal | TrajectorySignalDescriptor

export type TrajectorySource = string | ArrayBuffer | Blob

// What every viewer event handler receives
export interface TrajHandlerData extends FileLoadData {
  trajectory?: TrajectoryRun
  step_idx?: number
  frame_count?: number
  // Read-only numeric snapshot; prepared frames use display-wrapped coordinates.
  // Use trajectory.read_frame() for source coordinates, materialize_frame() for editable sites.
  frame?: NumericFrame
  error_msg?: string
  file_size?: number
  total_atoms?: number
}

// Imperative navigation handle for hosts (VS Code, JupyterLab); see on_controller
export interface TrajectoryController {
  set_step: (step_idx: number) => number
  state: () => { current_step_idx: number; total_frames: number }
  play: () => void
  pause: () => void
}

// Per-frame scalar extraction feeding the plot rows of an in-memory run
export type TrajectoryDataExtractor = (frame: TrajectoryFrame) => Record<string, number>

// Flat frame-major Cartesian positions.
export interface TrajectoryPositionStream {
  positions: Float64Array
  n_frames: number
  n_atoms: number
  elements: ElementSymbol[]
  // One cell per frame; null if none exist.
  lattice_matrices: (Matrix3x3 | null)[] | null
  pbc: Pbc | null
  coords_unwrapped: boolean
  frame_stride: number
  steps: number[]
  // Opt-in per-atom vec3 site properties (velocities), parallel to positions.
  vectors?: Record<string, Float64Array>
  // Requested frame-level signals on their native step axes.
  signals?: Record<string, TrajectorySignal>
}

// Zero-based source frames, start inclusive and end exclusive; omitted bounds select all.
export interface FrameRange {
  start_frame?: number
  end_frame?: number
}

export interface PositionStreamOptions extends FrameRange {
  // Collect every Nth frame. Use `suggest_frame_stride` to stay inside a memory budget.
  frame_stride?: number
  // Hard ceiling on the allocated position buffer; the sweep throws (with the stride
  // that would fit) rather than attempting a multi-GB allocation.
  max_bytes?: number
  // Required per-atom vec3 properties.
  vector_keys?: string[]
  // Frame metadata keys to collect as scalar, vec3, or 3x3 signals.
  signal_keys?: string[]
}

// What a run's collect_positions takes: the sweep options plus the progress / cancellation
// plumbing of one particular call
export interface CollectPositionsOptions extends PositionStreamOptions {
  on_progress?: (progress: ParseProgress) => void
  // Rejects with the signal's reason once aborted, so an analysis pane that no longer wants
  // the answer stops the frame reads
  signal?: AbortSignal
}
