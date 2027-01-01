// Structure diffs along a trajectory reuse two scratch structures. Frames share one atom
// order, so sites pair by index.
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import { type AnyStructure, is_crystal } from '#lib/structure/index.ts'
import type { TrajectoryMetadata, TrajectoryPositionStream } from '#lib/trajectory/index.ts'
import {
  unwrapped_positions_of,
  validate_position_stream_layout,
} from '#lib/trajectory/positions.ts'
import {
  check_inputs,
  compute_structure_diff,
  lattice_change,
  type StructureDiffResult,
} from './compute.ts'

// What each frame is compared against: the first or the immediately preceding source frame
export type DiffReference = `off` | `first` | `previous`

export function validate_adjacent_frames(
  pair: TrajectoryPositionStream,
  n_atoms: number,
): void {
  if (pair.n_frames !== 2 || pair.frame_stride !== 1 || pair.n_atoms !== n_atoms)
    throw new Error(`Expected two consecutive frames with ${n_atoms} atoms`)
  validate_position_stream_layout(pair, `Displacements`, 2)
}

// Diffs along a trajectory's collected position stream (`template` gives the sites): `rows`,
// the RMSD of every collected frame against the first as plot rows under `rmsd`, and `frame`,
// the displayed frame against its reference. For a sampled stream, previous-frame diffs use
// a separate two-frame window. Displacements follow each atom's path, so one that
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
  const path = (source: TrajectoryPositionStream) => ({
    ...source,
    ...unwrapped_positions_of(source),
  })
  const full = path(stream)
  // structures with the trajectory's sites whose positions and cell the loaders rewrite (their
  // fractional coordinates go stale: compute_structure_diff reads xyz only)
  const scratch_structure = (): AnyStructure => ({
    ...template,
    sites: template.sites.map((site) => ({ ...site, xyz: [0, 0, 0] as Vec3 })),
  })
  const [ref_scratch, target_scratch] = [scratch_structure(), scratch_structure()]
  // By default load positions on continuous paths, in a large cell so the shortest image is
  // the plain difference. Use stored positions and the real cell for lattice changes and hops.
  const load = (scratch: AnyStructure, row: number, source = full, stored = false) => {
    const positions = stored ? source.positions : source.coords
    const offset = row * source.n_atoms * 3
    for (const [idx, { xyz }] of scratch.sites.entries()) {
      for (const axis of [0, 1, 2]) xyz[axis] = positions[offset + idx * 3 + axis]
    }
    if (`lattice` in scratch && scratch.lattice && `lattice` in template) {
      // Unwrapping already left out the motion of the cell.
      const cell_row = positions === source.positions ? row : 0
      const cell = source.lattice_matrices?.[cell_row] ?? template.lattice.matrix
      const matrix = stored
        ? cell
        : (cell.map((vec) => vec.map((val) => val * 2 ** 20)) as Matrix3x3)
      scratch.lattice = { ...scratch.lattice, matrix }
    }
    return scratch
  }
  const diff = (reference: AnyStructure, target: AnyStructure, drift = remove_drift) =>
    compute_structure_diff(reference, target, { matching: `index`, remove_drift: drift })
  // Without a periodic axis, removing drift also undoes a rotation, which takes a full diff
  const undo_rotation =
    remove_drift && !(is_crystal(template) && template.lattice.pbc.some(Boolean))
  // RMSD of a collected frame against the first
  const rmsd_of = (row: number): number => {
    const { coords, n_atoms } = full
    const offset = row * n_atoms * 3
    let sum_sq = 0
    for (const axis of [0, 1, 2]) {
      let drift = 0
      if (remove_drift) {
        for (let idx = axis; idx < n_atoms * 3; idx += 3)
          drift += coords[offset + idx] - coords[idx]
        drift /= n_atoms
      }
      for (let idx = axis; idx < n_atoms * 3; idx += 3)
        sum_sq += (coords[offset + idx] - coords[idx] - drift) ** 2
    }
    const rmsd = Math.sqrt(sum_sq / n_atoms)
    // the full diff names the site of a non-finite position
    return undo_rotation || !Number.isFinite(rmsd)
      ? diff(load(ref_scratch, 0), load(target_scratch, row)).rmsd
      : rmsd
  }
  const rows: TrajectoryMetadata[] = stream.steps.map((step, row) => ({
    frame_number: row * stream.frame_stride,
    step,
    properties: { rmsd: rmsd_of(row) },
  }))
  const frame = (
    target: AnyStructure,
    frame_idx: number,
    reference: Exclude<DiffReference, `off`>,
    adjacent?: TrajectoryPositionStream,
  ): { diff: StructureDiffResult; reference_frame: number } | string => {
    const reference_frame = reference === `first` ? 0 : frame_idx - 1
    if (reference_frame < 0) return `The first frame has no previous frame`
    let source = full
    let row = reference_frame
    let target_row = Math.floor(frame_idx / stream.frame_stride)
    if (reference === `previous` && stream.frame_stride > 1) {
      if (!adjacent) return `Loading adjacent frames…`
      validate_adjacent_frames(adjacent, stream.n_atoms)
      source = path(adjacent)
      row = 0
      target_row = 1
    }
    const path_target = load(target_scratch, target_row, source)
    // An unsampled target in first-frame mode is one hop past the latest collected frame.
    if (frame_idx % source.frame_stride !== 0) {
      const hop = diff(load(ref_scratch, target_row, source, true), target, false)
      for (const [idx, { vector }] of hop.displacements.entries()) {
        for (const axis of [0, 1, 2]) path_target.sites[idx].xyz[axis] += vector[axis]
      }
    }
    const stored_ref = load(ref_scratch, row, source, true)
    check_inputs(stored_ref, target, `index`)
    const lattice = lattice_change(stored_ref, target)
    return {
      diff: { ...diff(load(ref_scratch, row, source), path_target), lattice },
      reference_frame,
    }
  }
  return { rows, frame }
}
