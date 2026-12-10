// In-memory run: every frame encoded once. Built by the eager parsers, from JSON payloads
// (anywidget / JupyterLab), by PhononModeExplorer and by tests.
import { is_finite_number } from '#lib/utils.ts'
import { display_idx } from '#lib/labels.ts'
import { encode_frame, vector_maxima, type NumericFrame, type VectorMaxima } from '../frame.ts'
import { first_non_increasing_index, is_finite_vec3_like } from '#lib/math.ts'
import { frame_property_row } from '../extract.ts'
import { is_supported_trajectory_signal_shape, values_per_sample } from '../helpers.ts'
import type { TrajectoryFrame, TrajectoryMetadata, TrajectorySignal } from '../index.ts'
import type { TrajectoryProvenance, TrajectoryRun } from '../run.ts'
import { sync_run, TrajectoryProperties } from '../run.ts'
import { accumulate_positions } from './accumulate.ts'
import { frame_atom_batch, type ReadAtoms } from '../atom-batches.ts'

export interface MemoryRunExtras {
  provenance?: TrajectoryProvenance
  metadata?: Record<string, unknown>
  time_step?: { value: number; unit: string }
  atom_masses?: readonly number[]
  signals?: Record<string, TrajectorySignal>
  warnings?: readonly string[]
  // Pre-extracted per-frame rows; otherwise full_data_extractor runs over every frame
  properties?: TrajectoryMetadata[]
}

// Structural invariants every consumer relies on: at least one frame, finite steps and
// coordinates, masses and signals that match frame 0's atoms. The atom count may vary between
// frames (a bag of generated structures dumped into one XYZ); only collect_positions needs it
// constant and rejects such runs itself when an analysis asks.
function validate_frames(
  frames: readonly TrajectoryFrame[],
  extras: Pick<MemoryRunExtras, `atom_masses` | `signals`> = {},
): void {
  if (frames.length === 0) throw new Error(`Trajectory must have at least one frame`)
  const n_atoms = frames[0].structure?.sites?.length ?? 0
  for (let frame_idx = 0; frame_idx < frames.length; frame_idx++) {
    const frame = frames[frame_idx]
    if (!is_finite_number(frame.step)) {
      throw new TypeError(`Frame ${display_idx(frame_idx)} has invalid step ${frame.step}`)
    }
    const sites = frame.structure?.sites
    if (!sites?.length) throw new Error(`Frame ${display_idx(frame_idx)} has no sites`)
    // indexed loop, no iterator or closure: this runs over every site of every frame
    for (let atom_idx = 0; atom_idx < sites.length; atom_idx++) {
      if (!is_finite_vec3_like(sites[atom_idx].xyz)) {
        throw new Error(
          `Frame ${display_idx(frame_idx)} atom ${display_idx(atom_idx)} has invalid Cartesian coordinates`,
        )
      }
    }
    if (
      `lattice` in frame.structure &&
      !frame.structure.lattice.matrix.flat().every(is_finite_number)
    ) {
      throw new Error(`Frame ${display_idx(frame_idx)} has an invalid lattice`)
    }
  }
  const { atom_masses, signals } = extras
  if (atom_masses !== undefined) {
    if (atom_masses.length !== n_atoms) {
      throw new Error(`atom_masses has ${atom_masses.length} entries for ${n_atoms} atoms`)
    }
    const bad_idx = atom_masses.findIndex((mass) => !is_finite_number(mass) || mass <= 0)
    if (bad_idx !== -1) {
      throw new Error(
        `atom_masses[${bad_idx}] must be finite and > 0, got ${atom_masses[bad_idx]}`,
      )
    }
  }
  for (const [key, signal] of Object.entries(signals ?? {})) {
    const { sample_shape, values, steps, unit } = signal
    if (!is_supported_trajectory_signal_shape(sample_shape, n_atoms)) {
      throw new Error(
        `signals.${key}.sample_shape must be scalar, [3], [3, 3], [n_atoms], or [n_atoms, 3], ` +
          `got ${JSON.stringify(sample_shape)}`,
      )
    }
    const sample_size = values_per_sample(sample_shape)
    if (!(values instanceof Float64Array) || values.length !== steps.length * sample_size) {
      throw new Error(
        `signals.${key} needs a Float64Array of ${steps.length * sample_size} values for ` +
          `${steps.length} samples of shape [${sample_shape.join(`, `)}]`,
      )
    }
    if (!values.every(Number.isFinite))
      throw new Error(`signals.${key}.values are not all finite`)
    if (!steps.every(is_finite_number) || first_non_increasing_index(steps) !== null) {
      throw new Error(`signals.${key}.steps must be finite and strictly increasing`)
    }
    if (unit !== undefined && (typeof unit !== `string` || !unit.trim())) {
      throw new Error(`signals.${key}.unit must be a non-empty string when supplied`)
    }
  }
}

// In-memory run over already-parsed frames, e.g. for Trajectory's `trajectory` prop
export function trajectory_from_frames(
  frames: TrajectoryFrame[],
  extras: MemoryRunExtras = {},
): TrajectoryRun {
  validate_frames(frames, extras)
  return trajectory_from_snapshots(frames.map(encode_frame), {
    ...extras,
    properties: extras.properties ?? frames.map(frame_property_row),
  })
}

// Frames already encoded by a reader that checked validate_frames' other invariants
export function trajectory_from_snapshots(
  snapshots: NumericFrame[],
  extras: Omit<NumericRunExtras, `vector_max_magnitudes`>,
): TrajectoryRun {
  const bad_idx = snapshots.findIndex(({ header }) => !is_finite_number(header.step))
  if (bad_idx !== -1)
    throw new TypeError(
      `Frame ${display_idx(bad_idx)} has invalid step ${snapshots[bad_idx].header.step}`,
    )
  return numeric_run(snapshots.length, (frame_idx) => snapshots[frame_idx], {
    ...extras,
    vector_max_magnitudes: vector_maxima(
      snapshots.keys(),
      (frame_idx) => snapshots[frame_idx],
    ),
    read_atoms: (options, signal) => {
      signal?.throwIfAborted()
      return frame_atom_batch(
        snapshots[options.frame_idx],
        options,
        extras.atom_masses,
        extras.signals,
      )
    },
  })
}

type NumericRunExtras = MemoryRunExtras & {
  properties: TrajectoryMetadata[]
  // over every frame (see vector_maxima)
  vector_max_magnitudes: VectorMaxima
  read_atoms?: ReadAtoms
}

// Synchronous frame source that is not materialised up front (phonon mode animation builds
// each frame from a displacement pattern on read). Nothing is validated here: the caller
// guarantees a constant site count and supplies the property rows and vector maxima.
export const trajectory_from_frame_source = (
  frame_count: number,
  read: (frame_idx: number) => TrajectoryFrame,
  extras: NumericRunExtras,
): TrajectoryRun =>
  numeric_run(frame_count, (frame_idx) => encode_frame(read(frame_idx)), extras)

// Same, for sources that write each frame's columns directly (phonon modes). Frames are
// immutable snapshots, so a source may hand every frame the same cell and site records;
// FrameView then clones those once instead of per frame.
export function numeric_run(
  frame_count: number,
  read: (frame_idx: number) => NumericFrame,
  extras: NumericRunExtras,
): TrajectoryRun {
  const {
    provenance = {},
    metadata = {},
    warnings = [],
    properties,
    vector_max_magnitudes,
    ...fields
  } = extras
  return sync_run({
    ...fields,
    label: `In-memory trajectory`,
    frame_count,
    read,
    provenance,
    metadata,
    warnings,
    properties: new TrajectoryProperties(properties, vector_max_magnitudes),
    collect_positions: (options) => accumulate_positions(frame_count, read, options),
  })
}
