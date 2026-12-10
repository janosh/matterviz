// Run over an open h5wasm file (TorchSim / Reference MD layouts). The parser hands over a
// LazyTrajectorySource whose `dispose` closes the handle; this wraps it in the run contract.
import { with_stream_progress } from '../parse/h5-utils.ts'
import type { LazyTrajectorySource } from '../parse/shared.ts'
import { raise_vector_maxima, type VectorMaxima } from '../frame.ts'
import type { TrajectoryProvenance, TrajectoryRun } from '../run.ts'
import { sync_run, TrajectoryProperties } from '../run.ts'

// The open reads every frame's vectors for the run's maxima up to this many frames and this
// much vector data, else frames at an even stride plus the last, making the maxima a lower
// bound that each frame's own max still tops (arrows never overshoot). The frame cap matches
// the plot rows' sampling (sampled_property_rows); each read is a hyperslab per dataset.
export const VECTOR_SCAN_FRAMES = 1000
export const VECTOR_SCAN_BYTES = 64 * 2 ** 20

const scan_vector_maxima = (source: LazyTrajectorySource): VectorMaxima => {
  const { frame_count, read_frame } = source
  const maxima: Record<string, number> = {}
  const first = read_frame(0)
  raise_vector_maxima(first, maxima)
  const frame_bytes = 24 * first.sites.length * Object.keys(maxima).length
  if (frame_bytes === 0) return maxima
  const stride = Math.max(
    Math.ceil(frame_count / VECTOR_SCAN_FRAMES),
    Math.ceil((frame_count * frame_bytes) / VECTOR_SCAN_BYTES),
  )
  for (let frame_idx = stride; frame_idx < frame_count; frame_idx += stride)
    raise_vector_maxima(read_frame(frame_idx), maxima)
  if ((frame_count - 1) % stride !== 0)
    raise_vector_maxima(read_frame(frame_count - 1), maxima)
  return maxima
}

export const hdf5_run = (
  source: LazyTrajectorySource,
  provenance: TrajectoryProvenance,
  warnings: readonly string[],
): TrajectoryRun => {
  const { frame_count, time_step, atom_masses, signals, metadata } = source
  return sync_run({
    label: `HDF5 trajectory`,
    frame_count,
    read: source.read_frame,
    read_atoms: source.read_atoms,
    atom_count: source.atom_count,
    preview: source.preview,
    provenance: { ...provenance, format: source.format },
    properties: new TrajectoryProperties(source.properties, scan_vector_maxima(source)),
    time_step,
    atom_masses,
    signals,
    metadata,
    warnings,
    // Sync hyperslab reads, in 8 MB slices that each report progress (in a worker, its
    // messages reach the page while the reads run)
    collect_positions: async ({ on_progress, signal, ...options }) => {
      signal?.throwIfAborted()
      const report = (current: number) =>
        on_progress?.({ current, total: 100, stage: `Reading HDF5 datasets` })
      return with_stream_progress(report, () => source.collect_positions(options))
    },
    release: source.dispose,
  })
}
