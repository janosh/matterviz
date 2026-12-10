// Run over an open h5wasm file (TorchSim / Reference MD layouts). The parser hands over a
// LazyTrajectorySource whose `dispose` closes the handle; this wraps it in the run contract.
import { yield_turn } from 'svelte-widgets/utils'
import { display_idx } from '#lib/labels.ts'
import { with_stream_progress } from '../parse/h5-utils.ts'
import type { LazyTrajectorySource, WarnFn, WarningCollector } from '../parse/shared.ts'
import { type NumericFrame, raise_vector_maxima } from '../frame.ts'
import type { TrajectoryProvenance, TrajectoryRun } from '../run.ts'
import { sync_run, TrajectoryProperties } from '../run.ts'

// Unless the source brings exact vector maxima from its open pass (Reference MD), a scan after
// the open raises the run's vector maxima to the site vectors of up to this
// many frames and this much read data (a whole frame each), spread evenly from the first to
// the last frame; past those caps the maxima are a lower bound that each frame's own max still
// tops (arrows never overshoot), down to the first frame alone for million-atom frames. The
// frame cap matches the plot rows' sampling (sampled_property_rows). It reads for a few ms per
// event-loop turn, so arrows scale per frame until it finishes; disposal (which settles the
// maxima unknown) stops it.
export const VECTOR_SCAN_FRAMES = 1000
const VECTOR_SCAN_BYTES = 64 * 2 ** 20
const VECTOR_SCAN_BUDGET_MS = 8

const scan_vector_maxima = async (
  { frame_count, read_frame }: LazyTrajectorySource,
  properties: TrajectoryProperties,
  warn: WarnFn,
): Promise<void> => {
  const maxima: Record<string, number> = {}
  let scanned = false
  // a failed read costs that frame's vectors, not the whole scan
  const raise = (frame_idx: number): NumericFrame | undefined => {
    try {
      const frame = read_frame(frame_idx)
      raise_vector_maxima(frame, maxima)
      return frame
    } catch (error) {
      warn(`Skipping vector maxima of frame ${display_idx(frame_idx)}`, error)
      return undefined
    }
  }
  try {
    await yield_turn()
    if (!properties.vector_maxima_pending) return
    const first = raise(0)
    // the keys the file declares, since a signal on its own step axis may skip frame 0
    const n_keys = Math.max(
      first?.available_vector_keys?.length ?? 0,
      Object.keys(maxima).length,
    )
    // positions and each vector key, as float64 triples
    const frame_bytes = 24 * (first?.sites.length ?? 0) * (1 + n_keys)
    const n_scanned = Math.min(
      frame_count,
      VECTOR_SCAN_FRAMES,
      Math.floor(VECTOR_SCAN_BYTES / frame_bytes),
    )
    // evenly spread from frame 1 to the last; none without vectors or past the byte budget
    const frame_indices =
      n_keys && n_scanned > 1
        ? Array.from({ length: n_scanned - 1 }, (_unused, idx) =>
            Math.round(((idx + 1) * (frame_count - 1)) / (n_scanned - 1)),
          )
        : []
    for (let idx = 0; idx < frame_indices.length;) {
      await yield_turn()
      if (!properties.vector_maxima_pending) return
      const deadline = performance.now() + VECTOR_SCAN_BUDGET_MS
      do raise(frame_indices[idx++])
      while (idx < frame_indices.length && performance.now() < deadline)
    }
    scanned = true
  } finally {
    properties.settle_vector_maxima(scanned ? maxima : undefined)
  }
}

export const hdf5_run = (
  source: LazyTrajectorySource,
  provenance: TrajectoryProvenance,
  collector: WarningCollector,
): TrajectoryRun => {
  const { frame_count, time_step, atom_masses, signals, metadata } = source
  const maxima = source.vector_max_magnitudes ?? `pending`
  const properties = new TrajectoryProperties(source.properties, true, maxima)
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
    warnings: collector.warnings,
    subscribe_warnings: collector.subscribe,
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
  if (properties.vector_maxima_pending)
    scan_vector_maxima(source, properties, collector.warn).catch((error: unknown) =>
      collector.warn(`HDF5 vector maxima scan failed, arrows scale per frame`, error),
    )
  return run
}
