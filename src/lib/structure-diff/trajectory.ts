// Structure diffs along a trajectory, read from a collected position stream: stepping reads no
// frames and rewrites two scratch structures in place instead of building structures per step.
// Frames share one atom order, so sites pair by index.
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import type { TrajectoryMetadata, TrajectoryPositionStream } from '#lib/trajectory/index.ts'
import { unwrapped_positions_of } from '#lib/trajectory/positions.ts'
import { compute_structure_diff, type StructureDiffResult } from './compute.ts'

// What each frame is compared against: the first collected frame or the one before it
export type DiffReference = `off` | `first` | `previous`

// Diffs along a trajectory's collected position stream (`template` gives the sites): `rows`,
// the RMSD of every collected frame against the first as plot rows under `rmsd`, and `frame`,
// the displayed frame against the first or the latest collected frame before it (a message
// for the first frame in `previous` mode). Displacements follow each atom's path, so one that
// moved by more than half a cell keeps its full length, and leave out the motion of the cell.
export function trajectory_diffs(
  stream: TrajectoryPositionStream,
  template: AnyStructure,
  remove_drift: boolean,
) {
  if (template.sites.length !== stream.n_atoms) {
    throw new Error(
      `Frame has ${template.sites.length} sites but the position stream ${stream.n_atoms} atoms`,
    )
  }
  const { coords } = unwrapped_positions_of(stream)
  // structures with the trajectory's sites whose positions and cell the loaders rewrite (their
  // fractional coordinates go stale: compute_structure_diff reads xyz only)
  const scratch_structure = (): AnyStructure => ({
    ...template,
    sites: template.sites.map((site) => ({ ...site, xyz: [0, 0, 0] as Vec3 })),
  })
  const [ref_scratch, target_scratch] = [scratch_structure(), scratch_structure()]
  const load = (
    scratch: AnyStructure,
    row: number,
    positions: Float64Array,
    cell_row: number,
    scale: number,
  ): AnyStructure => {
    const offset = row * stream.n_atoms * 3
    for (const [idx, { xyz }] of scratch.sites.entries()) {
      for (const axis of [0, 1, 2]) xyz[axis] = positions[offset + idx * 3 + axis]
    }
    if (`lattice` in scratch && scratch.lattice && `lattice` in template) {
      const cell = stream.lattice_matrices?.[cell_row] ?? template.lattice.matrix
      const matrix = cell.map((vec) => vec.map((val) => val * scale)) as Matrix3x3
      scratch.lattice = { ...scratch.lattice, matrix }
    }
    return scratch
  }
  // Collected frame `row` as stored
  const load_stored = (scratch: AnyStructure, row: number) =>
    load(scratch, row, stream.positions, row, 1)
  // Collected frame `row` on the atoms' continuous paths, in a cell so large that the shortest
  // image is the plain difference. Unwrapping already left out the motion of the cell.
  const load_path = (scratch: AnyStructure, row: number) =>
    load(scratch, row, coords, coords === stream.positions ? row : 0, 2 ** 20)
  const diff = (reference: AnyStructure, target: AnyStructure, drift = remove_drift) =>
    compute_structure_diff(reference, target, { matching: `index`, remove_drift: drift })
  const first = load_path(ref_scratch, 0)
  const rows: TrajectoryMetadata[] = stream.steps.map((step, row) => ({
    frame_number: row * stream.frame_stride,
    step,
    properties: { rmsd: diff(first, load_path(target_scratch, row)).rmsd },
  }))
  const frame = (
    target: AnyStructure,
    frame_idx: number,
    reference: Exclude<DiffReference, `off`>,
  ): { diff: StructureDiffResult; reference_frame: number } | string => {
    const row = reference === `first` ? 0 : Math.floor((frame_idx - 1) / stream.frame_stride)
    if (row < 0) return `The first frame has no previous frame`
    const target_row = Math.floor(frame_idx / stream.frame_stride)
    const path_target = load_path(target_scratch, target_row)
    // a frame that wasn't collected is one short hop past the latest collected one
    if (frame_idx % stream.frame_stride !== 0) {
      const hop = diff(load_stored(ref_scratch, target_row), target, false)
      for (const [idx, { vector }] of hop.displacements.entries()) {
        for (const axis of [0, 1, 2]) path_target.sites[idx].xyz[axis] += vector[axis]
      }
    }
    const { lattice } = diff(load_stored(ref_scratch, row), target)
    return {
      diff: { ...diff(load_path(ref_scratch, row), path_target), lattice },
      reference_frame: row * stream.frame_stride,
    }
  }
  return { rows, frame }
}
