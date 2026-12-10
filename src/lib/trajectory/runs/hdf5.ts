// Run over an open h5wasm file (TorchSim / Reference MD layouts). The parser hands over a
// LazyTrajectorySource whose `dispose` closes the handle; this wraps it in the run contract.
import { yield_turn } from 'svelte-widgets/utils'
import { with_stream_progress } from '../parse/h5-utils.ts'
import type { LazyTrajectorySource } from '../parse/shared.ts'
import { raise_vector_maxima } from '../frame.ts'
import type { TrajectoryProvenance, TrajectoryRun } from '../run.ts'
import { sync_run, TrajectoryProperties } from '../run.ts'

// After the open, a scan raises the run's vector maxima to the site vectors of up to this
// many frames and this much read data (a whole frame each), spread evenly from the first to
// the last frame; past those caps the maxima are a lower bound that each frame's own max still
// tops (arrows never overshoot), down to the first frame alone for million-atom frames. The
// frame cap matches the plot rows' sampling (sampled_property_rows). It reads for a few ms per
// event-loop turn, so arrows scale per frame until it finishes; disposal (which finishes the
// properties) stops it.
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
    const n_keys = Object.keys(maxima).length
    // positions and each vector key, as float64 triples
    const frame_bytes = 24 * first.sites.length * (1 + n_keys)
    const n_scanned = n_keys
      ? Math.max(
          1,
          Math.min(
            frame_count,
            VECTOR_SCAN_FRAMES,
            Math.floor(VECTOR_SCAN_BYTES / frame_bytes),
          ),
        )
      : 1
    const spacing = (frame_count - 1) / (n_scanned - 1)
    const frame_indices = Array.from({ length: n_scanned - 1 }, (_unused, idx) =>
      Math.round((idx + 1) * spacing),
    )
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
