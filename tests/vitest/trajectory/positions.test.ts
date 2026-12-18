// Kernels shared by MSD, VACF, spectroscopy and the trajectory trails; each consumer's own
// suite covers its numerics, this one pins the contracts they all lean on.
import type { ElementSymbol } from '#lib/element/index.ts'
import {
  curve_slots,
  lag_range,
  resolve_lag_time_unit,
  unwrapped_positions_of,
  unwrap_flat_positions,
  validate_position_stream_layout,
} from '#lib/trajectory/positions.ts'
import {
  create_frac_to_cart,
  type Matrix3x3,
  min_image_displacement_into,
  scale_lattice_matrix,
  type Vec3,
} from '#lib/math.ts'
import type { Pbc } from '#lib/structure/index.ts'
import { make_rng, max_abs_error } from '../numeric-helpers.ts'
import type { TrajectoryPositionStream } from '#lib/trajectory/index.ts'
import { accumulate_positions, suggest_trail_stride } from '#lib/trajectory/runs/accumulate.ts'
import { encode_frame, materialize_frame, type NumericFrame } from '#lib/trajectory/frame.ts'
import { describe, expect, it, onTestFinished, vi } from 'vite-plus/test'
import {
  cubic_matrix,
  IDENTITY_MATRIX3,
  make_frame,
  make_position_stream,
} from '../test-fixtures.ts'

it(`includes lattice and step storage when sampling trails at the budget boundary`, () => {
  const max_bytes = 64 * 1024 * 1024
  // 55,000 frames fit at stride 2 for positions alone, and need 3 with HDF5 metadata.
  expect(suggest_trail_stride(55_000, 100, max_bytes)).toBe(3)
  expect(suggest_trail_stride(54_000, 100, max_bytes)).toBe(2)
})

it(`invalidates the shared unwrap for replaced and mutated cells or periodicity`, () => {
  const box = cubic_matrix(8)
  const cells: TrajectoryPositionStream['lattice_matrices'] = [box, box]
  const stream = make_position_stream([[[1, 0, 0]], [[7, 0, 0]]], [`Li`], {
    lattice_matrices: cells,
  })
  const coords = (input = stream) => unwrapped_positions_of(input).coords
  for (const overrides of [
    { lattice_matrices: [cubic_matrix(32), cubic_matrix(32)] },
    { pbc: [false, true, true] },
  ] satisfies Partial<TrajectoryPositionStream>[]) {
    expect(coords()[3]).toBe(-1)
    expect(coords({ ...stream, ...overrides })).toEqual(stream.positions)
  }
  expect(coords()[3]).toBe(-1)
  box[0][0] = 32
  expect(coords()[3]).toBe(7)
  cells[1] = cubic_matrix(8) // x = 1 moves to 0.25 with the cell, x = 7 is its image at -1
  expect(coords()[3]).toBe(-0.25)
  cells.fill(null)
  expect(coords()).toBe(stream.positions)
  expect(unwrapped_positions_of(stream).unwrapped).toBe(false)
})

// Orthogonal cells take an inlined per-frame loop; it must reproduce the generic
// minimum-image path, including a cell that changes mid-run (NPT) and open axes
describe(`unwrap_flat_positions`, () => {
  const [n_frames, n_atoms] = [12, 7]
  // negative c axis: rounding must still pick the nearest image
  const lattices = Array.from({ length: n_frames }, (_, idx) =>
    scale_lattice_matrix(IDENTITY_MATRIX3, idx < 6 ? [4, 5, -6] : [4.4, 5.5, -6.6]),
  )
  const rng = make_rng(3)
  // Wrapped coordinates: every frame redraws positions inside the cell, so steps cross faces
  const positions = Float64Array.from({ length: n_frames * n_atoms * 3 }, (_, idx) => {
    const lattice = lattices[Math.floor(idx / (n_atoms * 3))]
    return rng() * lattice[idx % 3][idx % 3]
  })
  const vec = (off: number): Vec3 => [positions[off], positions[off + 1], positions[off + 2]]
  const reference = (pbc: Pbc): Float64Array => {
    const out = positions.slice()
    const step: Vec3 = [0, 0, 0]
    for (let off = n_atoms * 3; off < positions.length; off += 3) {
      const [prev, frame_idx] = [off - n_atoms * 3, Math.floor(off / (n_atoms * 3))]
      const [old_cell, lattice] = [lattices[frame_idx - 1], lattices[frame_idx]]
      // the previous position as if it had moved with the cell along the periodic axes
      const from = vec(prev).map((val, axis) =>
        pbc[axis]
          ? val + (val / old_cell[axis][axis]) * (lattice[axis][axis] - old_cell[axis][axis])
          : val,
      ) as Vec3
      min_image_displacement_into(from, vec(off), lattice, undefined, pbc, step)
      for (let axis = 0; axis < 3; axis++) out[off + axis] = out[prev + axis] + step[axis]
    }
    return out
  }
  it.each<Pbc>([
    [true, true, true],
    [true, false, true],
  ])(`matches the generic minimum-image unwrap for pbc %j`, (...pbc) => {
    const unwrapped = unwrap_flat_positions(positions, n_frames, n_atoms, lattices, pbc)
    expect(max_abs_error(unwrapped, reference(pbc))).toBeLessThan(1e-12)
    expect(unwrapped).not.toEqual(positions) // steps did cross cell faces
  })
  // A vibrating crystal in a box a barostat breathes: the truth sums each atom's own steps, which
  // leave out the motion of the cell. Atoms resting on a cell face wrap back and forth, so adding
  // the cell change per wrap (image flags, or Cartesian steps) makes them diffuse.
  it.each([
    [`orthogonal`, 0, 0, false],
    [`orthogonal, centered origin`, 0, 0.5, false],
    [`orthogonal, atoms off the faces`, 0.3, 0, false],
    [`sheared`, 0, 0, false],
    [`sheared with tilt flips`, 0.1, 0, true],
  ])(`atoms don't diffuse in a breathing %s cell`, (label, shift, origin, flips) => {
    const [n_steps, n_sites] = [400, 4]
    const noise = make_rng(11)
    const cells = Array.from({ length: n_steps }, (_, idx) => {
      const len = 10 * (1 + 0.01 * (noise() - 0.5))
      if (!label.startsWith(`sheared`))
        return scale_lattice_matrix(IDENTITY_MATRIX3, [len, len, len])
      const tilt = flips && idx % 2 ? -0.51 : 0.49 // the same crystal: b - a
      return [
        [len, 0, 0],
        [tilt * len, len, 0],
        [0.2 * len, -0.25 * len, len],
      ] as Matrix3x3
    })
    const wrapped = new Float64Array(n_steps * n_sites * 3)
    const stored = wrapped.slice() // never wrapped, 3 cells from the origin
    const truth = new Float64Array(wrapped.length)
    const fracs = Array.from({ length: n_sites }, (_, idx) => [shift + idx / 4, shift, shift])
    for (const [idx, cell] of cells.entries()) {
      const to_cart = create_frac_to_cart(cell)
      for (const [site, frac] of fracs.entries()) {
        const step = frac.map(() => (idx ? 0.02 * (noise() - 0.5) : 0)) as Vec3
        if (flips && idx) frac[0] += (idx % 2 ? 1 : -1) * frac[1] // in this frame's basis
        for (let axis = 0; axis < 3; axis++) frac[axis] += step[axis]
        const off = (idx * n_sites + site) * 3
        const folded = frac.map((val) => val - Math.floor(val + origin)) as Vec3
        wrapped.set(to_cart(folded), off)
        stored.set(to_cart(frac.map((val) => val + 3) as Vec3), off)
        const moved = to_cart(step)
        for (let axis = 0; axis < 3; axis++)
          truth[off + axis] = idx ? truth[off - n_sites * 3 + axis] + moved[axis] : 0
      }
    }
    for (const [input, coords_unwrapped] of [
      [wrapped, false],
      [stored, false],
      // files never hold unwrapped coordinates in a basis that flips
      ...(flips ? [] : [[stored, true] as const]),
    ] as const) {
      const { coords, unwrapped } = unwrapped_positions_of(
        make_position_stream([], [`Cu`, `Cu`, `Cu`, `Cu`], {
          positions: input,
          n_frames: n_steps,
          n_atoms: n_sites,
          lattice_matrices: cells,
          coords_unwrapped,
        }),
      )
      const errors = coords.map((val, idx) =>
        Math.abs(val - input[idx % (n_sites * 3)] - truth[idx]),
      )
      expect(Math.max(...errors)).toBeLessThan(1e-11)
      expect(unwrapped).toBe(!coords_unwrapped)
    }
  })
  it(`keeps steps beyond half a changing cell for coordinates flagged as unwrapped`, () => {
    const stream = make_position_stream([[[10, 1, 1]], [[20, 1.1, 1.1]]], [`Li`], {
      lattice_matrices: [cubic_matrix(10), cubic_matrix(11)],
      coords_unwrapped: true,
    })
    // 10 A less the 1 A that the cell carried the atom
    const { coords } = unwrapped_positions_of(stream)
    expect(max_abs_error(coords, Float64Array.of(10, 1, 1, 19, 1, 1))).toBeLessThan(1e-12)
    const fixed = { ...stream, lattice_matrices: [cubic_matrix(10), cubic_matrix(10)] }
    expect(unwrapped_positions_of(fixed).coords).toBe(stream.positions)
  })
  // Fractional steps are checked one by one: 1e308 + 1e308 overflows, each alone is finite
  it(`accepts huge but finite steps like the generic path`, () => {
    const huge = Float64Array.of(0, 0, 0, 1e308, 1e308, 0)
    const cells = [IDENTITY_MATRIX3, IDENTITY_MATRIX3]
    expect(unwrap_flat_positions(huge, 2, 1, cells, [true, true, true])).toEqual(
      new Float64Array(6),
    )
  })
})

describe(`curve_slots`, () => {
  it.each([
    // a lone species adds nothing over the total, so only the total slot is reported
    [[`Li`], [{ label: `Total`, slot: 1 }]],
    [
      // total first, then elements alphabetically, each pointing at its first-seen group id
      [`O`, `Li`, `Si`],
      [
        { label: `Total`, slot: 3 },
        { label: `Li`, slot: 1 },
        { label: `O`, slot: 0 },
        { label: `Si`, slot: 2 },
      ],
    ],
  ])(`orders %j as total first then sorted elements`, (labels, expected) => {
    expect(curve_slots(labels)).toEqual(expected)
  })
})

describe(`resolve_lag_time_unit`, () => {
  it.each([
    [undefined, undefined, `frame`],
    [undefined, `frame`, `frame`],
    [0.5, `fs`, `fs`],
  ])(`dt=%s time_unit=%s labels the lag axis %s`, (delta_time, time_unit, expected) => {
    expect(resolve_lag_time_unit(`compute_msd`, delta_time, time_unit, `fs`)).toBe(expected)
  })

  it.each([
    [0, `fs`, /compute_msd: dt must be positive and finite, got 0/],
    [-1, `fs`, /dt must be positive and finite, got -1/],
    [Number.NaN, `fs`, /dt must be positive and finite, got NaN/],
    [0.5, undefined, /dt was supplied \(0\.5\) without time_unit; pass e.g. time_unit: 'fs'/],
    [0.5, ``, /without time_unit/],
    [0.5, `frame`, /time_unit 'frame' cannot be combined with dt/],
    [undefined, `ps`, /time_unit .ps. was supplied without dt/],
  ])(`rejects dt=%s with time_unit=%s`, (delta_time, time_unit, expected) => {
    expect(() => resolve_lag_time_unit(`compute_msd`, delta_time, time_unit, `fs`)).toThrow(
      expected,
    )
  })
})

describe(`lag_range`, () => {
  it.each([
    [11, 0.5, 5],
    [11, 1, 10],
    // never below one lag, however short the run or small the fraction
    [2, 0.1, 1],
    [1, 1, 1],
  ])(`%d frames at fraction %s give %d lags`, (n_frames, fraction, expected) => {
    expect(lag_range(`compute_vacf`, n_frames, fraction)).toBe(expected)
  })

  it.each([0, -0.5, 1.5, Number.NaN])(`rejects max_lag_fraction %s`, (fraction) => {
    expect(() => lag_range(`compute_vacf`, 10, fraction)).toThrow(
      `compute_vacf: max_lag_fraction must be in (0, 1], got ${fraction}`,
    )
  })
})

describe(`validate_position_stream_layout`, () => {
  const two_atoms = (n_frames: number, overrides: Partial<TrajectoryPositionStream> = {}) =>
    make_position_stream(
      Array.from({ length: n_frames }, () => [
        [0, 0, 0],
        [1, 1, 1],
      ]),
      [`Li`, `O`] as ElementSymbol[],
      overrides,
    )

  it(`accepts a consistent stream, with or without lattices`, () => {
    expect(() => validate_position_stream_layout(two_atoms(3), `compute_msd`, 2)).not.toThrow()
    expect(() =>
      validate_position_stream_layout(
        two_atoms(3, { lattice_matrices: null, pbc: null }),
        `compute_msd`,
        2,
      ),
    ).not.toThrow()
  })

  // oxfmt-ignore
  it.each([
    [`too few frames`, two_atoms(1), /compute_msd: need at least 2 frames, got 1/],
    [`no atoms`, two_atoms(3, { n_atoms: 0 }), /need at least 1 atom, got 0/],
    [`element count`, two_atoms(3, { elements: [`Li`] }),
      /got 1 element labels for 2 atoms; atom order is the atom identity/],
    [`buffer length`, two_atoms(3, { positions: new Float64Array(17) }),
      /positions has 17 entries but 3 frames x 2 atoms x 3 requires 18/],
    [`lattice count`, two_atoms(3, { lattice_matrices: [null] }), /got 1 lattice matrices for 3 frames/],
  ])(`rejects %s`, (_label, stream, expected) => {
    expect(() => validate_position_stream_layout(stream, `compute_msd`, 2)).toThrow(expected)
  })
})

describe(`accumulate_positions validation`, () => {
  // `task` aborts from a macrotask (click, worker message): a sync sweep must yield to see it
  it.each([`read`, `progress`, `task`])(`rejects a %s cancellation`, async (phase) => {
    const controller = new AbortController()
    const frame = make_frame(0, [[0, 0, 0]])
    const abort = () => controller.abort(new Error(`collection cancelled`))
    let clock_ms = 0
    const now = vi.spyOn(performance, `now`).mockImplementation(() => (clock_ms += 1))
    onTestFinished(() => now.mockRestore()) // also when an assertion fails
    if (phase === `task`) setTimeout(abort, 0)
    await expect(
      accumulate_positions(
        500,
        (frame_idx) => {
          if (phase === `read` && frame_idx === 499) abort()
          return frame
        },
        { signal: controller.signal, on_progress: phase === `progress` ? abort : undefined },
      ),
    ).rejects.toThrow(`collection cancelled`)
  })

  it.each([
    [2, 2],
    [3, 1],
    [-1, 3],
    [0, 4],
    [0.5, 2],
    [0, Infinity],
  ])(`rejects range [%s, %s) before reading`, async (start_frame, end_frame) => {
    const load = () => {
      throw new Error(`must not read`)
    }
    await expect(accumulate_positions(3, load, { start_frame, end_frame })).rejects.toThrow(
      `Frame range`,
    )
  })
})

describe.each([false, true])(`step plausibility (numeric: %s)`, (numeric) => {
  // 10 A cubic cell, four atoms; `shift` moves every atom by the same vector between frames
  const frames_with_shift = (
    shift: number | readonly number[],
    coords_unwrapped?: boolean,
    pbc?: Pbc,
  ) => {
    const step_vec = typeof shift === `number` ? [shift, shift, shift] : shift
    const start = [1, 2, 3, 4].map((val) => [val, val, val])
    const moved = start.map((xyz) => xyz.map((coord, axis) => coord + step_vec[axis]))
    const last = moved.map((xyz) => xyz.map((coord, axis) => coord + step_vec[axis]))
    return [start, moved, last].map((xyz_list, step) => {
      const frame = make_frame(step, xyz_list, { box_length: 10, coords_unwrapped })
      if (pbc && `lattice` in frame.structure) frame.structure.lattice.pbc = pbc
      return frame
    })
  }
  const collect = (frames: ReturnType<typeof make_frame>[], frame_stride = 1) =>
    accumulate_positions(
      frames.length,
      (idx) => (numeric ? encode_frame(frames[idx]) : frames[idx]),
      { frame_stride },
    )

  // [label, shift, coords_unwrapped, frame_stride, accepted]
  // oxfmt-ignore
  it.each([
    [`half-cell jump of wrapped coords`, 5, false, 1, false],
    [`half-cell jump of unwrapped coords`, 5, true, 1, false],
    [`small step`, 1, false, 1, true],
    // 9 A through the boundary is a 1 A minimum-image step for wrapped coordinates
    [`wrap-around of wrapped coords`, 9, false, 1, true],
    // a stride weakens the bound, so unwrapped coordinates skip the check
    [`strided unwrapped coords`, 5, true, 2, true],
    // only periodic axes count, each against its own reciprocal row
    [`half-cell jump along the open axis of a slab`, [0, 0, 5], false, 1, true, [true, true, false]],
    [`half-cell jump along the one periodic axis`, [0, 5, 0], false, 1, false, [false, true, false]],
  ] as const)(
    `%s (shift %s, unwrapped %s, stride %s): accepted=%s`,
    async (_label, shift, unwrapped, stride, accepted, pbc?: Pbc) => {
      const collecting = collect(frames_with_shift(shift, unwrapped, pbc), stride)
      if (accepted) expect((await collecting).n_frames).toBe(Math.ceil(3 / stride))
      else await expect(collecting).rejects.toThrow(/moved more than a quarter of the cell/)
    },
  )
})

describe(`numeric position input`, () => {
  it.each([
    [false, 1, [10, 20, 30, 40, 50]],
    [false, 2, [10, 30, 50]],
    [true, 1, [10, 20, 30, 40, 50]],
    [true, 2, [10, 30, 50]],
    [true, 10, [10]],
  ] as const)(
    `matches record input (rich: %s, stride: %s)`,
    async (rich, frame_stride, steps) => {
      const frames = Array.from({ length: 6 }, (_unused, idx) => {
        const frame = make_frame(
          idx * 10,
          // oxfmt-ignore
          [[(9 + idx) % 10, 1, 2], [2, 3, 4]],
          {
            elements: [`Si`, `Ge`],
            box_length: 10 + idx / 10,
            velocities: [
              [idx, 2, 3],
              [4, 5, 6],
            ],
          },
        )
        if (`lattice` in frame.structure) frame.structure.lattice.pbc = [true, false, true]
        // a LAMMPS box whose origin drifts as a barostat grows the cell
        frame.metadata = {
          dipole: [idx, 0, 1],
          temperature: 300 + idx,
          box_origin: [idx / 4, idx / 2, 0],
        }
        frame.structure.sites.forEach((site, site_idx) => {
          site.label = `${site.species[0].element}${site_idx + 1}`
          // a numeric id travels as a scalar column; a string property keeps the records
          if (rich) Object.assign(site.properties, { id: site_idx + 1, tag: `t${site_idx}` })
        })
        return encode_frame(frame)
      })
      expect(frames[0].sites instanceof Uint8Array).toBe(!rich)
      const options = {
        start_frame: 1,
        end_frame: 6,
        frame_stride,
        vector_keys: [`velocity`],
        signal_keys: [`dipole`, `temperature`],
      }
      const numeric = await accumulate_positions(frames.length, (idx) => frames[idx], options)
      const records = await accumulate_positions(
        frames.length,
        (idx) => materialize_frame(frames[idx]),
        options,
      )
      expect(numeric).toEqual(records)
      expect(numeric.steps).toEqual(steps)
      expect(numeric.positions).toHaveLength(steps.length * 6)
      // positions shift to the first collected frame's origin along the open y axis only: along
      // periodic x the origin moves with the cell, whose motion is no displacement
      for (const [frame_idx, step] of steps.entries()) {
        const [pos_x, pos_y] = numeric.positions.subarray(frame_idx * 6 + 3)
        expect(pos_x).toBe(2)
        expect(pos_y).toBeCloseTo(3 + (step / 10 - 1) / 2, 12)
      }
      // Returning an analysis result must not expose a source snapshot for mutation.
      expect(numeric.pbc).not.toBe(frames[1].structure.lattice?.pbc)
      const matrix = numeric.lattice_matrices?.[0]
      if (matrix) matrix[0][0] = 0
      expect(frames[1].structure.lattice?.pbc[0]).toBe(true)
      expect(frames[1].structure.lattice?.matrix[0][0]).toBe(10.1)
    },
  )

  it(`shifts positions by the moves of a box that keeps its size`, async () => {
    const frames = [0, 1, 2].map((step) => {
      const frame = make_frame(step, [[2 - step / 4, 3, 4]], {
        elements: [`Si`],
        box_length: 10,
      })
      frame.metadata = { box_origin: [step / 4, 0, 0] }
      return encode_frame(frame)
    })
    const { positions } = await accumulate_positions(3, (idx) => frames[idx])
    expect(Array.from(positions)).toEqual([2, 3, 4, 2, 3, 4, 2, 3, 4])
  })

  // oxfmt-ignore
  it.each([
    [`species`, (frame: NumericFrame) => { frame.sites = new Uint8Array([8, 1]) }, /Atom ordering changed/],
    [`ID`, (frame: NumericFrame) => { frame.scalar_columns = { id: new Float64Array([2, 1]) } },
      /Atom identity changed/],
    [`invalid vector`, (frame: NumericFrame) => { frame.coordinates[6] = Infinity },
      /no finite vec3 property "velocity"/],
    [`scalar override`, (frame: NumericFrame) => {
      frame.scalar_columns = { id: new Float64Array([1, 2]), velocity: new Float64Array([1, 2]) }
    }, /no finite vec3 property "velocity"/],
    [`wrapping convention`, (frame: NumericFrame) => { frame.header.metadata = { coords_unwrapped: true } },
      /coords_unwrapped flipped/],
  ] as const)(`preserves rejection of changed %s`, async (_label, mutate, error) => {
    const frames = [0, 1].map((step) => {
      // oxfmt-ignore
      const frame = encode_frame(make_frame(step, [[1, 2, 3], [3, 4, 5]], { velocities: [[1, 2, 3], [4, 5, 6]] }))
      frame.scalar_columns = { id: new Float64Array([1, 2]) }
      return frame
    })
    mutate(frames[1])
    const options = { vector_keys: [`velocity`] }
    await expect(accumulate_positions(2, (idx) => frames[idx], options)).rejects.toThrow(error)
    await expect(
      accumulate_positions(2, (idx) => materialize_frame(frames[idx]), options),
    ).rejects.toThrow(error)
  })
})
