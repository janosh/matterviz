import { add, mulberry32, scale, subtract, type Vec3 } from '#lib/math.ts'
import type { Crystal, Site } from '#lib/structure/index.ts'
import { trajectory_diffs } from '#lib/structure-diff/trajectory.ts'
import { describe, expect, test } from 'vite-plus/test'
import {
  cubic_matrix,
  make_crystal,
  make_molecule,
  make_position_stream,
} from '../test-fixtures.ts'

// Continuous paths of 4 atoms over six frames: a seeded random walk on top of a -0.3 Å/frame drift
// along x that carries atom 0 across the a face, and a flow along y that takes the outer atoms
// 9 Å in opposite directions, most of the 10 Å cell
const elements = [`Na`, `Cl`, `Na`, `Cl`] as const
const walk = (() => {
  const rand = mulberry32(3)
  let current: Vec3[] = [[0.2, 1, 1], [5, 5, 5], [2, 7, 3], [8, 2, 6]] // oxfmt-ignore
  return Array.from({ length: 6 }, () => {
    const frame = current
    current = current.map((xyz, atom_idx) => {
      const step = [-0.3, 1.2 * (atom_idx - 1.5), 0]
      return xyz.map((val, axis) => val + (rand() - 0.5) * 0.4 + step[axis]) as Vec3
    })
    return frame
  })
})()
// The frames wrapped into cubic cells of these lengths. A viewer shows each relative to its own
// LAMMPS box origin (`box_shift` along x), while the stream keeps the first frame's.
const crystals_of = (lengths: number[], box_shift = 0) =>
  walk.map((frame, frame_idx) => {
    const length = lengths[frame_idx]
    const sites = frame.map((xyz, idx) => ({
      element: elements[idx],
      xyz: xyz.map((val, axis) => {
        const shifted = val - (axis ? 0 : box_shift * frame_idx)
        return shifted - length * Math.floor(shifted / length)
      }) as Vec3,
    }))
    return make_crystal(length, sites)
  })
const positions_of = (crystals: Crystal[]) =>
  crystals.map(({ sites }) => sites.map(({ xyz }) => xyz))
const cells = {
  fixed: walk.map(() => 10),
  // NPT-like: the cubic cell grows 1% per frame
  growing: walk.map((_, frame_idx) => 10 * 1.01 ** frame_idx),
}
const cases = ([`fixed`, `growing`] as const).flatMap((cell) =>
  [false, true].flatMap((remove_drift) =>
    ([`wrapped`, `unwrapped`] as const).map((coords) => [cell, coords, remove_drift] as const),
  ),
)

describe(`trajectory_diffs`, () => {
  test.each(cases)(
    `%s cell, %s coordinates, remove_drift %s: RMSD rows and frames follow the atoms' paths`,
    (cell, coords, remove_drift) => {
      const lengths = cells[cell]
      const coords_unwrapped = coords === `unwrapped`
      const displayed = crystals_of(lengths, 0.4)
      const stream = make_position_stream(
        coords_unwrapped ? walk : positions_of(crystals_of(lengths)),
        [...elements],
        { lattice_matrices: lengths.map(cubic_matrix), coords_unwrapped },
      )
      const template = structuredClone(displayed[0])
      const { rows, frame } = trajectory_diffs(stream, template, remove_drift)

      // Motion relative to a cell that stretches what it holds, summed over successive frames
      const hop = (from: number, to: number) =>
        walk[to].map((xyz, idx) =>
          subtract(xyz, scale(walk[from][idx], lengths[to] / lengths[from])),
        )
      const expected_vectors = (ref_idx: number, frame_idx: number): Vec3[] => {
        let vectors: Vec3[] = walk[0].map(() => [0, 0, 0])
        for (let idx = ref_idx; idx < frame_idx; idx++)
          vectors = hop(idx, idx + 1).map((vec, atom_idx) => add(vectors[atom_idx], vec))
        const mean = scale(add(...vectors), remove_drift ? 1 / vectors.length : 0)
        return vectors.map((vec) => subtract(vec, mean))
      }
      const expected_rmsd = (ref_idx: number, frame_idx: number) =>
        Math.hypot(...expected_vectors(ref_idx, frame_idx).flat()) / Math.sqrt(elements.length)

      expect(rows).toStrictEqual(
        walk.map((_, idx) => ({
          frame_number: idx,
          step: idx,
          properties: { rmsd: expect.closeTo(expected_rmsd(0, idx), 8) },
        })),
      )
      expect(frame(displayed[0], 0, `previous`)).toBe(`The first frame has no previous frame`)
      for (const frame_idx of walk.keys()) {
        for (const reference of [`first`, `previous`] as const) {
          const ref_idx = reference === `first` ? 0 : frame_idx - 1
          if (ref_idx < 0) continue
          const result = frame(displayed[frame_idx], frame_idx, reference)
          if (typeof result === `string`) throw new TypeError(result)
          expect(result.reference_frame).toBe(ref_idx)
          const { displacements, rmsd, lattice } = result.diff
          const vectors = expected_vectors(ref_idx, frame_idx)
          for (const [idx, { vector }] of displacements.entries())
            expect(vector).toStrictEqual(vectors[idx].map((val) => expect.closeTo(val, 8)))
          expect(rmsd).toBeCloseTo(expected_rmsd(ref_idx, frame_idx), 8)
          expect(lattice?.reference.a).toBeCloseTo(lengths[ref_idx], 12)
          expect(lattice?.target.a).toBeCloseTo(lengths[frame_idx], 12)
        }
      }
      // the scratch structures are copies: the template keeps its positions
      expect(template).toStrictEqual(displayed[0])
    },
  )

  test(`a sampled trend uses consecutive source frames for previous-frame displacements`, () => {
    const crystals = crystals_of(cells.fixed)
    const collected = positions_of([0, 2, 4].map((idx) => crystals[idx]))
    const stream = make_position_stream(collected, [...elements], {
      frame_stride: 2,
      steps: [0, 2, 4],
    })
    const { rows, frame } = trajectory_diffs(stream, crystals[0], false)
    expect(rows.map(({ frame_number }) => frame_number)).toStrictEqual([0, 2, 4])
    expect(frame(crystals[2], 2, `previous`)).toBe(`Loading adjacent frames…`)
    expect(() => frame(crystals[2], 2, `previous`, stream)).toThrow(`two consecutive frames`)
    for (const frame_idx of [1, 2, 3, 5]) {
      const pair = make_position_stream(
        positions_of(crystals.slice(frame_idx - 1, frame_idx + 1)),
        [...elements],
      )
      for (const reference of [`first`, `previous`] as const) {
        const ref_idx = reference === `first` ? 0 : frame_idx - 1
        expect(frame(crystals[frame_idx], frame_idx, reference, pair)).toMatchObject({
          diff: {
            displacements: walk[frame_idx].map((xyz, idx) => ({
              vector: subtract(xyz, walk[ref_idx][idx]).map((val) => expect.closeTo(val, 8)),
            })),
          },
          reference_frame: ref_idx,
        })
      }
    }
  })

  // The rows skip the full diff except where drift includes a rotation or a position is broken
  test(`RMSD rows undo the rotation of a molecule and name a non-finite position`, () => {
    const turned = (angle: number): Vec3[] =>
      walk[0].map(([pos_x, pos_y, pos_z]) => [
        pos_x * Math.cos(angle) - pos_y * Math.sin(angle),
        pos_x * Math.sin(angle) + pos_y * Math.cos(angle),
        pos_z + angle,
      ])
    const frames = [0, 0.3, 1].map(turned)
    const molecule = make_molecule(
      frames[0].map((xyz, idx): [string, Vec3] => [elements[idx], xyz]),
    )
    const rmsds = (remove_drift: boolean) => {
      const stream = make_position_stream(frames, [...elements], {
        lattice_matrices: null,
        pbc: undefined,
      })
      const { rows } = trajectory_diffs(stream, molecule, remove_drift)
      return rows.map(({ properties }) => properties.rmsd)
    }
    expect(rmsds(true)).toStrictEqual([0, 0, 0].map((rmsd) => expect.closeTo(rmsd, 7)))
    expect(rmsds(false)[2]).toBeGreaterThan(1)
    frames[2][1][0] = Number.NaN
    expect(() => rmsds(false)).toThrow(`target site 2 has non-finite xyz`)
  })

  test(`a stream with a different atom count throws`, () => {
    const crystals = crystals_of(cells.fixed)
    const stream = make_position_stream([[[0, 0, 0]]], [`Na`])
    expect(() => trajectory_diffs(stream, crystals[0], true)).toThrow(
      `Frame has 4 sites but the position stream 1 atoms`,
    )
  })

  // The displayed frame's own positions only give its cell, so a wrong frame would go unnoticed
  test.each<[string, (sites: Site[]) => Site[], string]>([
    [`fewer sites`, (sites) => sites.slice(1), `different compositions`],
    [`another order`, (sites) => sites.toReversed(), `needs the same species order`],
    [
      `another element`,
      ([site, ...rest]) => [{ ...site, species: rest[0].species }, ...rest],
      `different compositions`,
    ],
    [
      `a NaN position`,
      ([site, ...rest]) => [{ ...site, xyz: [Number.NaN, 0, 0] }, ...rest],
      `target site 1 has non-finite xyz`,
    ],
  ])(`a displayed frame with %s throws`, (_desc, change, message) => {
    const crystals = crystals_of(cells.fixed)
    const stream = make_position_stream(positions_of(crystals), [...elements])
    const { frame } = trajectory_diffs(stream, crystals[0], false)
    const target = { ...crystals[1], sites: change(crystals[1].sites) }
    expect(() => frame(target, 1, `first`)).toThrow(message)
  })
})
