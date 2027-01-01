import { decode_binary_array, BINARY_FORMAT } from '#lib/io/binary-arrays.ts'
import { volume_from_binary } from '#lib/isosurface/binary.ts'
import { volume_from_json } from '#lib/isosurface/types.ts'
import type { Matrix3x3 } from '#lib/math.ts'
import { structures_from_binary } from '#lib/structure/binary.ts'
import { AMU_PER_A3_TO_G_PER_CM3 } from '#lib/constants.ts'
import { trajectory_from_binary } from '#lib/trajectory/binary.ts'
import { trajectory_from_json } from '#lib/trajectory/open.ts'
import { materialize_frame, type NumericFrame } from '#lib/trajectory/frame.ts'
import { describe, expect, test } from 'vite-plus/test'

type Typed = Float32Array | Float64Array | Int32Array | Uint8Array
// One array entry as the Python package sends it: the raw bytes arrive as a DataView
const arr = (values: Typed, shape: number[], dtype?: string) => ({
  dtype: dtype ?? values.constructor.name.replace(`Array`, ``).toLowerCase(),
  shape,
  data: new DataView(values.buffer, values.byteOffset, values.byteLength),
})
const envelope = (kind: string, arrays: Record<string, unknown>, fields = {}) => ({
  format: BINARY_FORMAT,
  kind,
  arrays,
  ...fields,
})

// 3 frames x 2 atoms (Si, O) in a cell that grows each frame, with forces and energies
const [n_frames, n_atoms] = [3, 2]
const positions = Float64Array.from(
  { length: n_frames * n_atoms * 3 },
  (_, idx) => 0.1 * idx + 0.05,
)
const forces = Float64Array.from(positions, (value) => -2 * value)
const cells = Float64Array.from({ length: n_frames * 9 }, (_, idx) => {
  const [frame_idx, entry] = [Math.floor(idx / 9), idx % 9]
  return entry % 4 === 0 ? 4 + frame_idx : entry === 1 ? 0.3 : 0
})
const energy = Float64Array.of(-10.5, -10.25, -10.125)
const steps = Int32Array.of(0, 10, 20)
const numbers = Uint8Array.of(14, 8)
// overrides set to undefined drop that array
const traj_arrays = (overrides: Record<string, unknown> = {}) => {
  const arrays: Record<string, unknown> = {
    positions: arr(positions, [n_frames, n_atoms, 3]),
    numbers: arr(numbers, [n_atoms]),
    lattice: arr(cells, [n_frames, 3, 3]),
    steps: arr(steps, [n_frames]),
    force: arr(forces, [n_frames, n_atoms, 3]),
    energy: arr(energy, [n_frames]),
    ...overrides,
  }
  return Object.fromEntries(Object.entries(arrays).filter(([, spec]) => spec !== undefined))
}

describe(`decode_binary_array`, () => {
  // views at an aligned byte offset decode in place, misaligned ones into an exact copy
  test.each([
    [Float64Array.of(1.5, -2, 3e300), 0, true],
    [Float64Array.of(1.5, -2, 3e300), 1, false],
    [Float32Array.of(0.1, -7, 3.25), 8, true],
    [Float32Array.of(0.1, -7, 3.25), 2, false],
  ])(`%o at byte offset %i decodes zero-copy: %s`, (values, offset, zero_copy) => {
    const host = new Uint8Array(offset + values.byteLength + 4)
    host.set(new Uint8Array(values.buffer), offset)
    const spec = arr(values, [3])
    const view = new DataView(host.buffer, offset, values.byteLength)
    const decoded = decode_binary_array({ ...spec, data: view }, `x`)
    expect(decoded.values).toStrictEqual(values)
    expect(decoded.values.buffer === host.buffer).toBe(zero_copy)
    if (zero_copy) expect(decoded.values.byteOffset).toBe(offset)
    // a bare ArrayBuffer works too
    expect(decode_binary_array({ ...spec, data: values.buffer }, `x`).values).toStrictEqual(
      values,
    )
  })

  test.each([
    [{ dtype: `float16`, shape: [1], data: new ArrayBuffer(2) }, /unknown dtype "float16"/],
    [{ dtype: `int64`, shape: [1], data: new ArrayBuffer(8) }, /unknown dtype "int64"/],
    [
      { dtype: `float32`, shape: [2, 3], data: new ArrayBuffer(20) },
      /has 20 bytes but float32 shape \[2, 3\] needs 24/,
    ],
    [
      { dtype: `float32`, shape: [-1], data: new ArrayBuffer(4) },
      /shape must be a list of non-negative integers/,
    ],
    [
      { dtype: `float32`, shape: Array<number>(1), data: new ArrayBuffer(4) },
      /shape must be a list/,
    ],
    [{ dtype: `float32`, shape: [1.5], data: new ArrayBuffer(4) }, /shape must be a list/],
    [{ dtype: `float32`, shape: [1], data: [1] }, /data must be an ArrayBuffer/],
    [null, /must be an object/],
  ])(`rejects malformed array spec %#`, (spec, message) => {
    expect(() => decode_binary_array(spec, `x`)).toThrow(message)
  })
})

describe(`trajectory_from_binary`, () => {
  test(`matches the JSON path frame for frame, without per-frame Site records`, () => {
    // a supplied density wins over the computed one, a scalar named Step never replaces step
    const density = Float64Array.of(1.5, 1.25, 1)
    const fake_steps = Float64Array.of(7, 8, 9)
    const scalars = { density: arr(density, [n_frames]), Step: arr(fake_steps, [n_frames]) }
    const run = trajectory_from_binary(
      envelope(`trajectory`, traj_arrays(scalars), { metadata: { source: `md` } }),
    )
    expect([run.frame_count, run.atom_count]).toStrictEqual([n_frames, n_atoms])
    expect(run.metadata).toStrictEqual({ source: `md` })
    expect(run.provenance.format).toBe(`binary`)
    // the same frames as the Python package's JSON trait would carry them
    const json_frames = Array.from({ length: n_frames }, (_, frame_idx) => {
      const flat_cell = Array.from(cells.subarray(frame_idx * 9, frame_idx * 9 + 9))
      const cell = [0, 3, 6].map((start) => flat_cell.slice(start, start + 3)) as Matrix3x3
      const sites = [`Si`, `O`].map((element, atom_idx) => {
        const offset = (frame_idx * n_atoms + atom_idx) * 3
        return {
          species: [{ element, occu: 1 }],
          xyz: Array.from(positions.subarray(offset, offset + 3)),
          properties: { force: Array.from(forces.subarray(offset, offset + 3)) },
        }
      })
      return {
        step: steps[frame_idx],
        metadata: {
          energy: energy[frame_idx],
          density: density[frame_idx],
          Step: fake_steps[frame_idx],
        },
        structure: { lattice: { matrix: cell, pbc: [true, true, true] }, sites },
      }
    })
    const json_run = trajectory_from_json({ frames: json_frames })
    for (let frame_idx = 0; frame_idx < n_frames; frame_idx++) {
      const binary = run.read_frame(frame_idx) as NumericFrame
      const json = json_run.read_frame(frame_idx) as NumericFrame
      expect(binary.header.step).toBe(steps[frame_idx])
      expect(binary.header.metadata?.energy).toBe(energy[frame_idx])
      expect(binary.vector_keys).toStrictEqual([`force`])
      expect(json.vector_keys).toStrictEqual([`force`])
      // xyz, fractional abc and forces column for column: bit-identical
      expect(binary.coordinates).toStrictEqual(json.coordinates)
      expect(binary.sites).toStrictEqual(numbers)
      expect(binary.structure.lattice?.matrix).toStrictEqual(json.structure.lattice?.matrix)
    }
    // plot rows: same keys, values within 1e-12 relative (density sums masses either way)
    for (const [row_idx, row] of run.properties.rows.entries()) {
      const json_row = json_run.properties.rows[row_idx]
      expect(row.step).toBe(json_row.step)
      expect(row.properties).toMatchObject({ Step: steps[row_idx], density: density[row_idx] })
      expect(Object.keys(row.properties).toSorted()).toStrictEqual(
        Object.keys(json_row.properties).toSorted(),
      )
      for (const [key, value] of Object.entries(row.properties))
        expect(Math.abs(value - json_row.properties[key])).toBeLessThanOrEqual(
          1e-12 * Math.abs(value),
        )
    }
    const preview_elements = run.preview.structure.sites.map(
      ({ species }) => species[0].element,
    )
    expect(preview_elements).toStrictEqual([`Si`, `O`])
  })

  // as the file parsers record them; a given finite value wins, a NaN one is filled in. The
  // given ones stay plot values: arrows scale to the forces' own run max
  test.each([undefined, Float64Array.of(11, 12, Infinity)])(
    `fills missing force stats with supplied norms %j`,
    (given) => {
      const force_norm = given && arr(given, [n_frames])
      const force_max = arr(Float64Array.of(9, Number.NaN, 7), [n_frames])
      // momentum is no vector key: a vec3 channel the arrows never read, so it gets no maximum
      const momentum = arr(
        Float64Array.from(forces, (value) => 1e3 * value),
        [n_frames, n_atoms, 3],
      )
      const run = trajectory_from_binary(
        envelope(`trajectory`, traj_arrays({ force_max, force_norm, momentum })),
      )
      const norms = (frame_idx: number) =>
        [0, 1].map((atom_idx) => {
          const offset = (frame_idx * n_atoms + atom_idx) * 3
          return Math.hypot(forces[offset], forces[offset + 1], forces[offset + 2])
        })
      const rows = run.properties.rows.map(({ properties }) => properties)
      expect(rows.map((row) => row.force_max)).toStrictEqual([9, Math.max(...norms(1)), 7])
      const run_max = Math.max(...[0, 1, 2].flatMap(norms))
      expect(run_max).toBeLessThan(7)
      expect(Object.keys(run.properties.vector_max_magnitudes ?? {})).toStrictEqual([`force`])
      // squared-norm scan vs Math.hypot: a few f64 eps (2.2e-16) apart
      const scanned = run.properties.vector_max_magnitudes?.force ?? NaN
      expect(Math.abs(scanned - run_max) / run_max).toBeLessThan(1e-15)
      for (const [frame_idx, row] of rows.entries()) {
        const rms = Math.sqrt(norms(frame_idx).reduce((sum, norm) => sum + norm ** 2, 0) / 2)
        if (given && frame_idx < 2) expect(row.force_norm).toBe(11 + frame_idx)
        else expect(row.force_norm).toBeCloseTo(rms, 14)
        const { metadata } = (run.read_frame(frame_idx) as NumericFrame).header
        expect(metadata?.force_norm).toBe(row.force_norm)
        expect(metadata?.force_max).toBe(row.force_max)
      }
      if (given) expect(given[2]).toBe(Infinity)
    },
  )

  test(`float32 positions and vectors widen exactly, a shared cell and default steps apply to every frame`, async () => {
    const positions_f32 = Float32Array.from(positions)
    const forces_f32 = Float32Array.from(forces)
    const cell = Float64Array.of(5, 0, 0, 0, 5, 0, 0, 0, 5)
    const arrays = {
      positions: arr(positions_f32, [n_frames, n_atoms, 3]),
      force: arr(forces_f32, [n_frames, n_atoms, 3]),
      numbers: arr(Int32Array.of(1, 1), [n_atoms]),
      masses: arr(Float64Array.of(2.014, 1.008), [n_atoms]),
      lattice: arr(cell, [3, 3]),
    }
    const fields = {
      pbc: [true, true, false],
      time_step: { value: 2, unit: `fs` },
      metadata: { source: `md` },
    }
    const run = trajectory_from_binary(envelope(`trajectory`, arrays, fields))
    // the run keeps its own copy of the metadata
    fields.metadata.source = `edited`
    expect(run.metadata).toStrictEqual({ source: `md` })
    // File Size counts every decoded buffer: 72 + 72 + 8 + 16 + 72 bytes
    expect(run.provenance.source_bytes).toBe(
      positions_f32.byteLength + forces_f32.byteLength + 8 + 16 + cell.byteLength,
    )
    expect(run.atom_masses).toStrictEqual([2.014, 1.008])
    expect(run.properties.rows[0].properties.density).toBeCloseTo(
      (AMU_PER_A3_TO_G_PER_CM3 * 3.022) / 125,
      12,
    )
    expect(run.properties.rows.map((row) => row.step)).toStrictEqual([0, 1, 2])
    expect(run.properties.rows.map((row) => row.properties.volume)).toStrictEqual([
      125, 125, 125,
    ])
    expect(run.time_step).toStrictEqual({ value: 2, unit: `fs` })
    const frame = run.read_frame(2) as NumericFrame
    expect(frame.structure.lattice?.pbc).toStrictEqual([true, true, false])
    // the decoded float32 buffers are read in place: frame 2's sites hold their exact widening
    const sites = materialize_frame(frame).structure.sites
    for (const [atom_idx, site] of sites.entries()) {
      const offset = (2 * n_atoms + atom_idx) * 3
      expect(site.xyz).toStrictEqual(Array.from(positions_f32.subarray(offset, offset + 3)))
      expect(site.properties.force).toStrictEqual(
        Array.from(forces_f32.subarray(offset, offset + 3)),
      )
    }
    const stream = await run.collect_positions?.()
    expect(stream?.positions).toStrictEqual(Float64Array.from(positions_f32))
    expect(stream?.elements).toStrictEqual([`H`, `H`])
  })

  test.each([6, 9])(`reads %i-component frame stress into metadata`, (width) => {
    const stress = Float64Array.from(
      { length: n_frames * width },
      (_, idx) => 1 + (idx + 1) * 2 ** -40,
    )
    const arrays = traj_arrays({
      frame_stress: arr(stress, [n_frames, width]),
      stress: arr(forces, [n_frames, n_atoms, 3]),
    })
    const run = trajectory_from_binary(envelope(`trajectory`, arrays))
    for (const [frame_idx, row] of run.properties.rows.entries()) {
      const frame = run.read_frame(frame_idx) as NumericFrame
      const values = Array.from(stress.subarray(frame_idx * width, (frame_idx + 1) * width))
      expect(frame.header.metadata?.stress).toStrictEqual(
        width === 6 ? values : [values.slice(0, 3), values.slice(3, 6), values.slice(6)],
      )
      expect(frame.vector_keys).toContain(`stress`)
      expect(row.properties).not.toHaveProperty(`stress`)
      expect(row.properties).not.toHaveProperty(`frame_stress`)
    }
  })

  test.each([
    [{ positions: undefined }, /needs a 'positions' array/],
    [{ numbers: undefined }, /needs a 'numbers' array/],
    [
      { positions: arr(positions, [n_frames * n_atoms, 3]) },
      /'positions' must have shape \[\*, \*, 3\], got \[6, 3\]/,
    ],
    [{ positions: arr(new Float64Array(0), [0, n_atoms, 3]) }, /at least 1 frame and 1 atom/],
    [
      {
        positions: arr(
          Float64Array.from(positions, (v, idx) => (idx === 4 ? NaN : v)),
          [n_frames, n_atoms, 3],
        ),
      },
      /'positions' has non-finite value at flat index 4/,
    ],
    [
      { positions: arr(Int32Array.from(positions), [n_frames, n_atoms, 3]) },
      /'positions' dtype must be float, got int32/,
    ],
    [
      { numbers: arr(Float64Array.of(14, 8), [n_atoms]) },
      /'numbers' dtype must be integer, got float64/,
    ],
    [{ numbers: arr(Int32Array.of(14, 0), [n_atoms]) }, /invalid atomic number 0 at atom 2/],
    [
      { numbers: arr(Int32Array.of(270, 8), [n_atoms]) },
      /invalid atomic number 270 at atom 1/,
    ],
    [{ numbers: arr(Uint8Array.of(14, 8, 8), [3]) }, /'numbers' must have shape \[2\]/],
    [
      { lattice: arr(cells.subarray(0, 18), [2, 3, 3]) },
      /'lattice' must have shape \[3, 3, 3\]/,
    ],
    [{ masses: arr(Float64Array.of(1), [1]) }, /'masses' must have shape \[2\]/],
    [
      { masses: arr(Float64Array.of(1, 0), [n_atoms]) },
      /'masses' must be > 0, got 0 at atom 2/,
    ],
    [{ steps: arr(steps.subarray(0, 2), [2]) }, /'steps' must have shape \[3\]/],
    [{ frame_stress: arr(new Float64Array(12), [3, 4]) }, /needs 6 or 9 components/],
    [{ frame_stress: arr(new Float64Array(6), [1, 6]) }, /must have shape \[3, \*\]/],
    [{ frame_stress: arr(energy, [n_frames]) }, /must have shape \[3, \*\]/],
    [{ frame_stress: arr(new Int32Array(18), [3, 6]) }, /dtype must be float/],
    [{ frame_stress: arr(new Float64Array(18).fill(NaN), [3, 6]) }, /non-finite value/],
    [
      { frame_stress: arr(new Float64Array(18), [3, 6]), stress: arr(energy, [3]) },
      /conflicts with scalar channel 'stress'/,
    ],
    [{ force: arr(forces.subarray(0, 6), [1, 2, 3]) }, /'force' must have shape \[3, 2, 3\]/],
    [
      { stress: arr(new Float64Array(9), [n_frames, 3]) },
      /'stress' must have shape \[3, 2, 3\], got \[3, 3\]/,
    ],
  ])(`rejects malformed trajectory arrays %#`, (overrides, message) => {
    const payload = envelope(`trajectory`, traj_arrays(overrides))
    expect(() => trajectory_from_binary(payload)).toThrow(message)
  })

  test.each<[unknown, RegExp]>([
    [
      { format: `matterviz-binary-v0`, kind: `trajectory`, arrays: {} },
      /format must be 'matterviz-binary-v1'/,
    ],
    [envelope(`volume`, {}), /kind must be 'trajectory', got "volume"/],
    [{ format: BINARY_FORMAT, kind: `trajectory` }, /needs an arrays map/],
    [
      envelope(`trajectory`, traj_arrays({ lattice: undefined }), { pbc: [true, true, true] }),
      /pbc needs a lattice/,
    ],
    [
      envelope(`trajectory`, traj_arrays(), { pbc: Array<boolean>(3) }),
      /pbc must be 3 booleans/,
    ],
    [
      envelope(`trajectory`, traj_arrays(), { pbc: [true, 1, true] }),
      /pbc must be 3 booleans/,
    ],
    [envelope(`trajectory`, traj_arrays(), { metadata: [1] }), /metadata must be an object/],
    ...[
      { value: -1, unit: `fs` },
      { value: Infinity, unit: `fs` },
      { value: `2`, unit: `fs` },
      { value: 2, unit: `s` },
      { value: 2 },
      2,
      null,
    ].map((time_step): [unknown, RegExp] => [
      envelope(`trajectory`, traj_arrays(), { time_step }),
      /time_step must be \{ value: finite > 0, unit: fs \| ps \| ns \}/,
    ]),
    [
      envelope(`trajectory`, traj_arrays(), { timestep: { value: 2, unit: `fs` } }),
      /unknown field 'timestep', expected pbc, metadata, time_step/,
    ],
  ])(`rejects malformed envelope %#`, (payload, message) => {
    expect(() => trajectory_from_binary(payload)).toThrow(message)
  })
})

describe(`volume_from_binary`, () => {
  const geometry = {
    id: `rho`,
    lattice: [
      [4, 0, 0],
      [0, 4, 0],
      [0, 0, 4],
    ],
    origin: [0, 0, 0],
    periodic: true,
    units: `e/A^3`,
  }
  const grid = Float64Array.from({ length: 2 * 3 * 4 }, (_, idx) => Math.sin(idx) * 0.5)

  test.each([`float64`, `float32`] as const)(`%s grid matches the JSON path`, (dtype) => {
    const values = dtype === `float64` ? grid : Float32Array.from(grid)
    const volume = volume_from_binary(
      envelope(`volume`, { values: arr(values, [2, 3, 4]) }, geometry),
    )
    const json = volume_from_json({ ...geometry, values: Array.from(values), dims: [2, 3, 4] })
    expect(volume).toStrictEqual(json)
    expect(volume.dims).toStrictEqual([2, 3, 4])
    expect(volume.values instanceof Float64Array).toBe(true)
    // float64 is used in place, float32 widened once
    expect(volume.values.buffer === grid.buffer).toBe(dtype === `float64`)
  })

  test.each<[Record<string, unknown>, RegExp, object?]>([
    [
      { values: arr(grid, [2, 3, 4]), extra: arr(grid, [24]) },
      /exactly one 'values' array, got \[values, extra\]/,
    ],
    [{}, /exactly one 'values' array, got \[\]/],
    [{ values: arr(grid, [6, 4]) }, /'values' must have shape \[\*, \*, \*\], got \[6, 4\]/],
    [
      { values: arr(Int32Array.from(grid), [2, 3, 4]) },
      /'values' dtype must be float, got int32/,
    ],
    [{ values: arr(grid, [2, 3, 4]) }, /dims from the values shape/, { dims: [2, 3, 4] }],
    [{ values: arr(grid, [2, 3, 4]) }, /needs a 3x3 lattice/, { lattice: [[1, 0, 0]] }],
    [
      {
        values: arr(
          Float64Array.from(grid, (val, idx) => (idx === 5 ? Infinity : val)),
          [2, 3, 4],
        ),
      },
      /must be finite, got Infinity at flat index 5/,
    ],
    [
      {
        values: arr(
          Float32Array.from(grid, (val, idx) => (idx === 0 ? NaN : val)),
          [2, 3, 4],
        ),
      },
      /must be finite, got NaN at flat index 0/,
    ],
  ])(`rejects malformed volume %#`, (arrays, message, fields = {}) => {
    expect(() =>
      volume_from_binary(envelope(`volume`, arrays, { ...geometry, ...fields })),
    ).toThrow(message)
  })
})

describe(`structures_from_binary`, () => {
  // FeO in a slab cell and an O atom without one. Gaps: no moment on O, no side on the last site
  const structure_arrays = (overrides: Record<string, unknown> = {}) => ({
    n_sites: arr(Int32Array.of(2, 1), [2]),
    numbers: arr(Uint8Array.of(26, 8, 8), [3]),
    positions: arr(Float32Array.of(0, 0, 0, 2, 2, 2, 1, 0, 0.5), [3, 3]),
    lattice: arr(
      Float64Array.of(4, 0, 0, 0, 4, 0, 0, 0, 8, ...Array.from({ length: 9 }, () => NaN)),
      [2, 3, 3],
    ),
    pbc: arr(Uint8Array.of(1, 1, 0, 0, 0, 0), [2, 3]),
    'sites.magmom': arr(Float64Array.of(2.5, NaN, NaN), [3]),
    'sites.force': arr(Float32Array.of(0, 0, 1, 0, 0, -1, NaN, NaN, NaN), [3, 3]),
    ...overrides,
  })
  const structure_fields = {
    structures: [{ properties: { energy: -3 } }, { properties: {}, charge: -1 }],
    site_lists: { side: [`substrate`, `film`, null] },
  }
  const decode = (overrides = {}, fields = {}) =>
    structures_from_binary(
      envelope(`structures`, structure_arrays(overrides), { ...structure_fields, ...fields }),
    )

  test(`splits packed columns into crystals and molecules, leaving gaps out`, () => {
    const [slab, atom] = decode()
    expect(slab).toMatchObject({
      properties: { energy: -3 },
      lattice: { a: 4, c: 8, gamma: 90, volume: 128, pbc: [true, true, false] },
    })
    const site = (element: string, xyz: number[], abc: number[], properties: object) => ({
      species: [{ element, occu: 1 }],
      xyz,
      abc,
      label: element,
      properties,
    })
    expect(slab.sites).toStrictEqual([
      site(`Fe`, [0, 0, 0], [0, 0, 0], { magmom: 2.5, force: [0, 0, 1], side: `substrate` }),
      site(`O`, [2, 2, 2], [0.5, 0.5, 0.25], { force: [0, 0, -1], side: `film` }),
    ])
    expect(atom).toStrictEqual({
      properties: {},
      charge: -1,
      sites: [site(`O`, [1, 0, 0.5], [0, 0, 0], {})],
    })
  })

  test.each<[Record<string, unknown>, object, RegExp]>([
    [{ numbers: arr(Uint8Array.of(26, 8), [2]) }, {}, /'numbers' must have shape \[3\]/],
    [{ numbers: arr(Uint8Array.of(26, 0, 8), [3]) }, {}, /invalid atomic number 0 at site 2/],
    [{ velocity: arr(Float32Array.of(0), [1]) }, {}, /unknown entries velocity/],
    [{}, { cells: 1 }, /unknown entries cells/],
    [{}, { structures: [{}] }, /'n_sites' must have shape \[1\]/],
    [{}, { structures: undefined }, /need a list of their JSON fields/],
    [{}, { site_lists: { side: [`film`] } }, /site property 'side' must list 3 values/],
    [
      { positions: arr(Float32Array.of(0, 0, 0, 2, NaN, 2, 1, 0, 0.5), [3, 3]) },
      {},
      /'positions' has non-finite value at flat index 4/,
    ],
  ])(`rejects malformed structures %#`, (overrides, fields, message) => {
    expect(() => decode(overrides, fields)).toThrow(message)
  })
})
