// Run over an open h5wasm file (TorchSim / Reference MD layouts). The parser hands over a
// LazyTrajectorySource whose `dispose` closes the handle; this wraps it in the run contract.
import { yield_turn } from 'svelte-widgets/utils'
import { with_stream_progress } from '../parse/h5-utils.ts'
import type { LazyTrajectorySource } from '../parse/shared.ts'
import { raise_vector_maxima } from '../frame.ts'
import type { TrajectoryProvenance, TrajectoryRun } from '../run.ts'
import { sync_run, TrajectoryProperties } from '../run.ts'

// After the open, a scan raises the run's vector maxima to every frame's site vectors: all
// frames up to this many and this much vector data, else frames at an even stride plus the
// last, a lower bound that each frame's own max still tops (arrows never overshoot). The frame
// cap matches the plot rows' sampling (sampled_property_rows). It reads frames for a few ms
// per event-loop turn, so a million-atom file opens on its sampled preview and arrows scale
// per frame until it finishes; disposal (which finishes the properties) stops it.
export const VECTOR_SCAN_FRAMES = 1000
const VECTOR_SCAN_BYTES = 64 * 2 ** 20
const VECTOR_SCAN_BUDGET_MS = 8

const scan_vector_maxima = async (
  { frame_count, read_frame }: LazyTrajectorySource,
  properties: TrajectoryProperties,
): Promise<void> => {
  const maxima: Record<string, number> = {}
  let scanned = false
  try {
    await yield_turn()
    if (properties.complete) return
    const first = read_frame(0)
    raise_vector_maxima(first, maxima)
    const frame_bytes = 24 * first.sites.length * Object.keys(maxima).length
    const stride = Math.max(
      Math.ceil(frame_count / VECTOR_SCAN_FRAMES),
      Math.ceil((frame_count * frame_bytes) / VECTOR_SCAN_BYTES),
    )
    const frame_indices: number[] = []
    if (frame_bytes > 0) {
      for (let frame_idx = stride; frame_idx < frame_count; frame_idx += stride)
        frame_indices.push(frame_idx)
      if ((frame_count - 1) % stride !== 0) frame_indices.push(frame_count - 1)
    }
    for (let idx = 0; idx < frame_indices.length;) {
      await yield_turn()
      if (properties.complete) return
      const deadline = performance.now() + VECTOR_SCAN_BUDGET_MS
      do raise_vector_maxima(read_frame(frame_indices[idx++]), maxima)
      while (idx < frame_indices.length && performance.now() < deadline)
    }
    scanned = true
  } finally {
    properties.finish(scanned ? maxima : undefined)
  }
}

export const hdf5_run = (
  source: LazyTrajectorySource,
  provenance: TrajectoryProvenance,
  warnings: readonly string[],
): TrajectoryRun => {
  const { frame_count, time_step, atom_masses, signals, metadata } = source
  const properties = new TrajectoryProperties(source.properties)
  const run = sync_run({
    label: `HDF5 trajectory`,
    frame_count,
    read: source.read_frame,
    read_atoms: source.read_atoms,
    atom_count: source.atom_count,
    preview: source.preview,
    provenance: { ...provenance, format: source.format },
    properties,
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
  scan_vector_maxima(source, properties).catch((error: unknown) =>
    console.warn(`HDF5 vector maxima scan failed, arrows scale per frame`, error),
  )
  return run
}
