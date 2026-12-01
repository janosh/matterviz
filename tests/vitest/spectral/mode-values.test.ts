import type { Matrix3x3, Vec2, Vec3 } from '#lib/math.ts'
import {
  det_3x3,
  dot,
  inverse_3x3,
  mat3x3_from_flat_row_major,
  reciprocal_lattice,
  transpose_3x3,
} from '#lib/math.ts'
import {
  band_basis_symmetry,
  band_sampler,
  model_deviations,
  normalize_experimental,
  project_experimental,
  qpoints_to_band_basis,
  to_reciprocal_basis,
} from '#lib/spectral/experimental.ts'
import { branch_segment_keys, branch_x, plotted_branches } from '#lib/spectral/helpers.ts'
import { analyze_structure_symmetry } from '#lib/symmetry/analyze.ts'
import {
  mode_value_markers,
  MODE_MARKER_BINS,
  thin_mode_markers,
  normalize_mode_values,
  project_qpoints_onto_path,
} from '#lib/spectral/mode-values.ts'
import type { PathProjection } from '#lib/spectral/mode-values.ts'
import type { BaseBandStructure } from '#lib/spectral/types.ts'
import { describe, expect, test } from 'vite-plus/test'
import {
  cubic_matrix,
  fcc_primitive_matrix,
  IDENTITY_MATRIX3,
  init_moyo_for_tests,
  make_crystal,
} from '../test-fixtures.ts'

// Paths in a reciprocal lattice of 2·identity (Cartesian = 2 × frac) with x = path distance in
// fractional units (Bands scales each segment to its distance span)
const SQRT_HALF = Math.SQRT1_2
const path_struct = (frac_coords: Vec3[], branches: Vec2[]): BaseBandStructure => {
  const distance = frac_coords.map(() => 0)
  for (const [start, end] of branches) {
    for (let idx = start + 1; idx <= end; idx++) {
      const step = Math.hypot(
        ...frac_coords[idx].map((coord, axis) => coord - frac_coords[idx - 1][axis]),
      )
      distance[idx] = distance[idx - 1] + step
    }
    const next = end + 1
    if (next < distance.length) distance[next] = distance[end]
  }
  return {
    type: `phonon`,
    qpoints: frac_coords.map((coords) => ({ label: null, frac_coords: coords })),
    branches: branches.map(([start_index, end_index]) => ({
      start_index,
      end_index,
      name: `${start_index}-${end_index}`,
    })),
    labels_dict: {},
    distance,
    nb_bands: 1,
    bands: [frac_coords.map(() => 1)],
  }
}
// x-ranges laid end to end as Bands does: a jump advances nothing
const x_positions_of = (band_struct: BaseBandStructure): Record<string, Vec2> => {
  const keys = branch_segment_keys(band_struct)
  let current = 0
  return Object.fromEntries(
    band_struct.branches.map(({ start_index, end_index }, idx) => {
      const span = band_struct.distance[end_index] - band_struct.distance[start_index]
      current += span
      return [keys[idx], [current - span, current]]
    }),
  )
}
// Γ→X, a jump X|M, then M→Γ
const recip = IDENTITY_MATRIX3.map((row) => row.map((val) => 2 * val)) as Matrix3x3
// oxfmt-ignore
const jump_path = path_struct(
  [[0, 0, 0], [0.25, 0, 0], [0.5, 0, 0], [0.5, 0.5, 0], [0.25, 0.25, 0], [0, 0, 0]],
  [[0, 2], [3, 5]],
)
// Γ→X→M with X duplicated at the joint of two branches, so the path is continuous there
// oxfmt-ignore
const joint_path = path_struct(
  [[0, 0, 0], [0.25, 0, 0], [0.5, 0, 0], [0.5, 0, 0], [0.5, 0.25, 0], [0.5, 0.5, 0]],
  [[0, 2], [3, 5]],
)
// one half-period segment Γ→X (a path through its labels only)
// oxfmt-ignore
const coarse_path = path_struct([[0, 0, 0], [0.5, 0, 0]], [[0, 1]])
// median step 2 × 0.25√2 = 0.707 (Cartesian), so the default tolerance (0.1 steps) is 0.0707,
// 0.035 in fractional units
const m_gamma_end = 0.5 + SQRT_HALF

describe(`project_qpoints_onto_path`, () => {
  // oxfmt-ignore
  test.each<[string, BaseBandStructure, Vec3, number[]]>([
    [`on a segment`, jump_path, [0.1, 0, 0], [0.1]],
    [`at an interior path q-point, once`, jump_path, [0.25, 0, 0], [0.25]],
    [`off the path within tolerance`, jump_path, [0.375, 0.02, 0], [0.375]],
    [`off the path beyond tolerance`, jump_path, [0.3, 0.1, 0], []],
    [`a periodic image of a path point`, jump_path, [-0.9, 1, 2], [0.1]],
    [`a point the path visits twice (Γ at both ends)`, jump_path, [0, 0, 0], [0, m_gamma_end]],
    [`the end of the branch before a jump (X)`, jump_path, [0.5, 0, 0], [0.5]],
    [`the start of the branch after a jump (M)`, jump_path, [0.5, 0.5, 0], [0.5]],
    [`just before the jump`, jump_path, [0.49, 0, 0], [0.49]],
    [`just after the jump`, jump_path, [0.49, 0.49, 0], [0.5 + 0.01 * Math.SQRT2]],
    [`beyond a branch end along its line`, jump_path, [0.52, 0, 0], [0.5]],
    [`the duplicated joint of continuous branches, once`, joint_path, [0.5, 0, 0], [0.5]],
    [`near the joint of continuous branches, once`, joint_path, [0.48, 0.01, 0], [0.48]],
    [`on the branch after the joint`, joint_path, [0.5, 0.2, 0], [0.7]],
    [`the end of a half-period segment`, coarse_path, [0.5, 0, 0], [0.5]],
    [`the end of a half-period segment, as its periodic image`, coarse_path, [-0.5, 0, 0], [0.5]],
  ])(`%s`, (_desc, band_struct, qpoint, expected) => {
    const xs = project_qpoints_onto_path(band_struct, recip, [qpoint], x_positions_of(band_struct))
    expect(xs.map(({ q_idx }) => q_idx)).toEqual(expected.map(() => 0))
    // exact arithmetic up to a few ulps of the path's ~1 x-span
    for (const [idx, { x }] of xs.entries()) expect(Math.abs(x - expected[idx])).toBeLessThan(1e-12)
  })

  // a jump's two sides share one x, told apart by the branch each projection names
  // oxfmt-ignore
  test.each<[Vec3, string]>([[[0.5, 0, 0], `branch:0`], [[0.5, 0.5, 0], `branch:1`], [[0.1, 0.1, 0], `branch:1`]])(
    `%j lies on %s`,
    (qpoint, segment_key) => {
      const [projection] = project_qpoints_onto_path(jump_path, recip, [qpoint], x_positions_of(jump_path))
      expect(projection.segment_key).toBe(segment_key)
    },
  )

  test(`keeps q-point indices, skips unplotted branches and scales with rel_tol`, () => {
    const qpoints: Vec3[] = [
      [0.3, 0.1, 0],
      [0.2, 0, 0],
      [0.4, 0.4, 0],
    ]
    const x_positions = x_positions_of(jump_path)
    const [first_key] = Object.keys(x_positions)
    const project = (positions: Record<string, Vec2>, rel_tol?: number) =>
      project_qpoints_onto_path(jump_path, recip, qpoints, positions, rel_tol).map(
        ({ q_idx }) => q_idx,
      )
    expect(project(x_positions)).toEqual([1, 2])
    // 0.1 off Γ→X is 0.2 Cartesian, within 0.3 × the 0.707 median step (M→Γ stays 0.28 away)
    expect(project(x_positions, 0.3)).toEqual([0, 1, 2])
    expect(project({ [first_key]: x_positions[first_key] })).toEqual([1])
  })

  // The grid pruning must not change a single projection: compare against the all-pairs scan it
  // replaced, on sheared lattices, paths with jumps and revisits, mesh points on cell edges,
  // shifted images near the path and tolerances whose boxes outgrow a period
  test.each([0.05, 0.1, 0.5, 3])(`matches the all-pairs scan at rel_tol %s`, (rel_tol) => {
    let seed = 7
    const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
    for (let trial = 0; trial < 12; trial++) {
      const lattice = [0, 1, 2].map((row) =>
        [0, 1, 2].map((col) => (row === col ? 1 + rand() : rand() - 0.5)),
      ) as Matrix3x3
      const n_path = 6 + Math.floor(rand() * 30)
      const path: Vec3[] = []
      for (let idx = 0; idx < n_path; idx++) {
        const prev = path.at(-1) ?? [0, 0, 0]
        // revisit an earlier point now and then, else step a little
        path.push(
          idx > 3 && rand() < 0.15
            ? path[Math.floor(rand() * idx)]
            : (prev.map((coord) => coord + (rand() - 0.5) * 0.3) as Vec3),
        )
      }
      const cut = 2 + Math.floor(rand() * (n_path - 4))
      const band_struct = path_struct(path, [
        [0, cut],
        [cut + 1, n_path - 1],
      ])
      const n_mesh = 4 + Math.floor(rand() * 5)
      const mesh: Vec3[] = Array.from(
        { length: n_mesh ** 3 },
        (_, flat) =>
          [n_mesh ** 2, n_mesh, 1].map(
            (stride) => (Math.floor(flat / stride) % n_mesh) / n_mesh,
          ) as Vec3,
      )
      const near_path = path.map(
        (point) =>
          point.map(
            (coord) => coord + (rand() - 0.5) * 0.02 + Math.round(rand() * 4 - 2),
          ) as Vec3,
      )
      const qpoints = [...mesh, ...near_path, ...path]
      const positions = x_positions_of(band_struct)
      const fast = project_qpoints_onto_path(band_struct, lattice, qpoints, positions, rel_tol)
      expect(fast).toEqual(
        all_pairs_projection(band_struct, lattice, qpoints, positions, rel_tol),
      )
    }
  })
})

// The projection as one scan of every q-point against every path segment (the reference for
// the pruned version above)
function all_pairs_projection(
  band_struct: BaseBandStructure,
  lattice: Matrix3x3,
  qpoints: readonly Vec3[],
  x_positions: Record<string, Vec2>,
  rel_tol: number,
): PathProjection[] {
  const to_cart = (frac: readonly number[]): Vec3 =>
    [0, 1, 2].map((col) =>
      frac.reduce((sum, coord, row) => sum + coord * lattice[row][col], 0),
    ) as Vec3
  const path = band_struct.qpoints.map(({ frac_coords }) => frac_coords)
  const segments: {
    origin: Vec3
    end: number
    vec: Vec3
    len_sq: number
    x_range: Vec2
    key: string
    continues: boolean
  }[] = []
  const keys = branch_segment_keys(band_struct)
  const branches = plotted_branches(band_struct, x_positions)
    .map(([branch, x_range]) => ({
      branch,
      x_range,
      key: keys[band_struct.branches.indexOf(branch)],
    }))
    .toSorted((lhs, rhs) => lhs.x_range[0] - rhs.x_range[0])
  for (const { branch, x_range, key } of branches) {
    const prev = segments.at(-1)
    let continues =
      prev !== undefined &&
      Math.abs(prev.x_range[1] - x_range[0]) <= 1e-9 * (1 + Math.abs(x_range[0])) &&
      path[prev.end].every(
        (coord, axis) => Math.abs(coord - path[branch.start_index][axis]) <= 1e-9,
      )
    for (
      let idx = branch.start_index;
      idx <= Math.max(branch.start_index, branch.end_index - 1);
      idx++
    ) {
      const end = Math.min(idx + 1, branch.end_index)
      const vec = to_cart(path[end].map((coord, axis) => coord - path[idx][axis]))
      segments.push({
        origin: path[idx],
        end,
        vec,
        len_sq: vec[0] ** 2 + vec[1] ** 2 + vec[2] ** 2,
        x_range: [idx, end].map((q_idx) =>
          branch_x(band_struct, branch, x_range, q_idx),
        ) as Vec2,
        key,
        continues,
      })
      continues = true
    }
  }
  const steps = segments
    .map(({ len_sq }) => Math.sqrt(len_sq))
    .filter((step) => step > 0)
    .toSorted((a, b) => a - b)
  const tol_sq = (rel_tol * (steps[Math.floor(steps.length / 2)] ?? 0)) ** 2
  const projections: PathProjection[] = []
  for (const [q_idx, qpoint] of qpoints.entries()) {
    let [best_sq, best_x, best_key] = [Infinity, NaN, ``]
    const end_run = () => {
      if (best_sq > tol_sq) return
      projections.push({
        q_idx,
        x: best_x,
        segment_key: best_key,
        distance: Math.sqrt(best_sq),
      })
    }
    for (const { origin, end, vec, len_sq, x_range, key, continues } of segments) {
      const rel = to_cart(
        qpoint.map((coord, axis) => {
          const diff = coord - origin[axis]
          return diff - Math.round(diff - (path[end][axis] - origin[axis]) / 2)
        }),
      )
      const along = rel[0] * vec[0] + rel[1] * vec[1] + rel[2] * vec[2]
      const frac = len_sq > 0 ? Math.min(1, Math.max(0, along / len_sq)) : 0
      const dist_sq = rel.reduce(
        (sum, coord, axis) => sum + (coord - frac * vec[axis]) ** 2,
        0,
      )
      if (!continues || dist_sq > tol_sq) {
        end_run()
        best_sq = Infinity
      }
      if (dist_sq <= tol_sq && dist_sq < best_sq) {
        best_sq = dist_sq
        best_x = x_range[0] + frac * (x_range[1] - x_range[0])
        best_key = key
      }
    }
    end_run()
  }
  return projections
}

describe(`normalize_mode_values`, () => {
  const valid = {
    label: `λ_qν`,
    qpoints: [
      [0, 0, 0],
      [0.5, 0, 0],
    ],
    frequencies: [
      [0, 1],
      [-0.5, 2],
    ],
    values: [
      [null, 0.3],
      [NaN, 0.1],
    ],
  }
  test(`accepts NaN and null (JSON's NaN) as no value, imaginary frequencies`, () => {
    const parsed = normalize_mode_values(valid)
    expect(parsed.values).toEqual([
      [NaN, 0.3],
      [NaN, 0.1],
    ])
    expect(parsed.frequencies).toEqual(valid.frequencies)
    // NaN values draw no marker
    const projections = [
      { q_idx: 0, x: 0, segment_key: `branch:0`, distance: 0 },
      { q_idx: 1, x: 0.5, segment_key: `branch:0`, distance: 0 },
    ]
    expect(mode_value_markers(parsed, projections)).toEqual([
      { x: 0, frequency: 1, value: 0.3, q_idx: 0, mode_idx: 1 },
      { x: 0.5, frequency: 2, value: 0.1, q_idx: 1, mode_idx: 1 },
    ])
  })
  // oxfmt-ignore
  test.each<[string, object, string]>([
    [`an unknown field`, { extra: 1 }, `extra: unknown field`],
    [`a numeric label`, { label: 1 }, `label must be a string`],
    [`a 2D q-point`, { qpoints: [[0, 0], [0.5, 0, 0]] }, `qpoints must be an array of 3 finite`],
    [`a q-point without frequencies`, { frequencies: [[0, 1]] }, `frequencies must have one row per q-point (2), got 1`],
    [`ragged frequencies`, { frequencies: [[0, 1], [2]] }, `frequencies[1] must be 2 finite numbers`],
    [`a NaN frequency`, { frequencies: [[0, 1], [NaN, 2]] }, `frequencies[1] must be 2 finite numbers`],
    [`values unlike frequencies`, { values: [[0.1, 0.3], [0.1]] }, `values[1] must be 2 numbers`],
    [`an infinite value`, { values: [[0.1, 0.3], [Infinity, 0.1]] }, `values[1] must be 2 numbers`],
    [`a string value`, { values: [[0.1, `0.3`], [0.1, 0.1]] }, `values[0] must be 2 numbers`],
    [`values missing`, { values: undefined }, `values must have one row per q-point (2), got undefined`],
  ])(`rejects %s`, (_desc, patch, message) => {
    expect(() => normalize_mode_values({ ...valid, ...patch })).toThrow(message)
  })
})

// a q mesh meeting the path every few pixels would fill the bands with triangles: each mode
// keeps its strongest marker per 1/MODE_MARKER_BINS of the path, so strong coupling stays
describe(`thin_mode_markers`, () => {
  const marker = (x: number, mode_idx: number, value: number) => ({
    x,
    frequency: mode_idx,
    value,
    q_idx: Math.round(x * 1000),
    mode_idx,
  })
  const bin = 1 / MODE_MARKER_BINS
  test(`keeps the strongest |value| per mode in each stretch of the path`, () => {
    const markers = [
      marker(0.1 * bin, 0, 0.2),
      marker(0.5 * bin, 0, -3), // the strongest in the first stretch, by |value|
      marker(0.9 * bin, 0, 1),
      marker(0.5 * bin, 1, 0.1), // another mode: kept on its own
      marker(1.5 * bin, 0, 0.1), // the next stretch
      marker(1, 0, 0.4), // the path's end falls in the last stretch
    ]
    expect(thin_mode_markers(markers, [0, 1])).toEqual([
      markers[1],
      markers[3],
      markers[4],
      markers[5],
    ])
  })
  test(`thins a dense mesh to one marker per mode and stretch`, () => {
    const dense = Array.from({ length: 1000 }, (_, idx) => marker(idx / 999, idx % 3, idx))
    expect(thin_mode_markers(dense, [0, 1])).toHaveLength(3 * MODE_MARKER_BINS)
  })
  test(`a path without extent keeps every marker`, () => {
    const markers = [marker(0, 0, 1), marker(0, 0, 2)]
    expect(thin_mode_markers(markers, [0, 0])).toEqual(markers)
  })
})

// === Measured dispersions ===

// q·B (row vector) in Cartesian
const to_cart = (qpoint: Vec3, lattice: Matrix3x3): Vec3 =>
  [0, 1, 2].map((col) =>
    qpoint.reduce((sum, coord, row) => sum + coord * lattice[row][col], 0),
  ) as Vec3
// the reciprocal metric G = B·Bᵀ a point-group rotation Q preserves: Qᵀ·G·Q = G
const preserves_metric = (rotation: Matrix3x3, lattice: Matrix3x3): boolean => {
  const metric = dot(lattice, transpose_3x3(lattice))
  const image = dot(dot(transpose_3x3(rotation), metric), rotation)
  return image.flat().every((val, idx) => Math.abs(val - metric.flat()[idx]) < 1e-9)
}
// Γ→X in quarters, as path_struct (x = fractional path distance)
const gamma_x_path = (x_point: Vec3): BaseBandStructure =>
  path_struct(
    [0, 0.25, 0.5, 0.75, 1].map((frac) => x_point.map((coord) => coord * frac) as Vec3),
    [[0, 4]],
  )
// moyo's analysis of simple cubic (a = 1): O_h, its cell already the conventional one
await init_moyo_for_tests()
const sc_data = await analyze_structure_symmetry(make_crystal(1, [[`Cu`, [0, 0, 0]]]))

describe(`measured dispersions onto the band path`, () => {
  // SC's fcc primitive cell (a = 1) and its cubic cell's rows in it: a_conv = P·a
  const fcc_recip = reciprocal_lattice(fcc_primitive_matrix(1), { two_pi: true })
  // oxfmt-ignore
  const fcc_conv: Matrix3x3 = [[-1, 1, 1], [1, -1, 1], [1, 1, -1]]
  const fcc_rotations = band_basis_symmetry(sc_data, cubic_matrix(1), fcc_recip).rotations
  // SC's Γ→X runs to X = [0.5, 0, 0.5] = 2π/a (0, 1, 0), a conventional [0, ξ, 0] line
  const fcc_path = gamma_x_path([0.5, 0, 0.5])
  const fcc_span = Math.SQRT1_2 // path_struct's fractional distance of Γ→X

  // SC's symmetric basis, and a skewed one (a_3' = a_1 + a_2 + a_3) whose non-symmetric
  // matrices catch a transposition the symmetric one hides
  // oxfmt-ignore
  test.each<[string, Matrix3x3]>([
    [`SC primitive`, IDENTITY_MATRIX3],
    [`skewed primitive`, [[1, 0, 0], [0, 1, 0], [1, 1, 1]]],
  ])(`O_h of the cubic cell in the %s fcc basis: conventional cell, 48 rotations`, (_desc, basis) => {
    const basis_recip = reciprocal_lattice(dot(basis, fcc_primitive_matrix(1)), { two_pi: true })
    const { conventional, rotations } = band_basis_symmetry(sc_data, cubic_matrix(1), basis_recip)
    // a_conv = P·a' = P·U·a, so P = fcc_conv·U⁻¹
    expect(conventional).toEqual(dot(fcc_conv, inverse_3x3(basis)).map((row) => row.map((val) => Math.round(val) + 0)))
    expect(rotations).toHaveLength(48)
    for (const rotation of rotations) {
      expect(preserves_metric(rotation, basis_recip)).toBe(true)
      expect(Math.abs(det_3x3(rotation))).toBe(1)
    }
    // conventional X = 2π/a (1, 0, 0), and each of its images a cubic X
    const [conv_x] = qpoints_to_band_basis([[1, 0, 0]], conventional)
    for (const rotation of rotations) {
      const image = to_cart(dot(rotation, conv_x), basis_recip).map((coord) => Math.abs(coord / (2 * Math.PI)))
      for (const [axis, coord] of image.toSorted((lhs, rhs) => lhs - rhs).entries()) expect(Math.abs(coord - (axis === 2 ? 1 : 0))).toBeLessThan(1e-12)
    }
  })

  // images matched: `O_h` ±Q·q, `±q` q and -q, `q` q alone (no time reversal)
  // oxfmt-ignore
  test.each<[string, Vec3[], Matrix3x3, `O_h` | `±q` | `q`, (number | null)[]]>([
    // conventional [ξ, 0, 0] runs along x, the path along y: only a rotation brings them together
    [`conventional [ξ,0,0] onto a Γ→X along y through O_h`, [[0.25, 0, 0], [0.5, 0, 0], [1, 0, 0]], fcc_conv, `O_h`, [0.25, 0.5, 1]],
    [`conventional [ξ,0,0] without O_h only at Γ`, [[0, 0, 0], [0.5, 0, 0], [1, 0, 0]], fcc_conv, `±q`, [0, null, null]],
    [`conventional [0,ξ,0] along the path itself without O_h`, [[0, 0.5, 0], [0, 1, 0]], fcc_conv, `±q`, [0.5, 1]],
    [`conventional [0,-ξ,0] through time reversal alone`, [[0, -0.25, 0]], fcc_conv, `±q`, [0.25]],
    [`conventional [0,-ξ,0] dropped without time reversal`, [[0, -0.25, 0], [0, 0.5, 0]], fcc_conv, `q`, [null, 0.5]],
    [`conventional [0,0,-ξ] through O_h`, [[0, 0, -0.75]], fcc_conv, `O_h`, [0.75]],
    // several images land by Γ within the tolerance: one point counts once, where it is closest
    [`conventional [ξ,0,0] by Γ once`, [[0.004, 0, 0]], fcc_conv, `O_h`, [0.004]],
    // [ξ, ξ, 0] (Σ, toward K) and a general point lie on no Γ→X image
    [`off-path conventional q-points dropped`, [[0.3, 0.3, 0], [0.3, 0.2, 0.1]], fcc_conv, `O_h`, [null, null]],
    [`primitive-basis X`, [[0.5, 0.5, 0]], IDENTITY_MATRIX3, `O_h`, [1]],
  ])(`fcc: %s`, (_desc, qpoints, cell, images, expected) => {
    const projections = project_experimental(fcc_path, fcc_recip, qpoints_to_band_basis(qpoints, cell), images === `O_h` ? fcc_rotations : [], x_positions_of(fcc_path), { time_reversal: images !== `q` })
    // each placed q-point lands once (Γ→X passes each class once)
    const xs = expected.map((frac) => frac === null ? null : frac * fcc_span)
    expect(projections.map(({ q_idx }) => q_idx)).toEqual(xs.flatMap((x, q_idx) => (x === null ? [] : [q_idx])))
    for (const { q_idx, x } of projections) expect(Math.abs(x - (xs[q_idx] ?? NaN))).toBeLessThan(1e-12)
  })

  // q = X + 0.01·ŷ lands on X→M at 0.51 and, as its -q image 0.02 (Cartesian) off the path, at
  // X on Γ→X across the joint: the closer landing counts. Across a jump between equivalent
  // points (X | X - [1, 0, 0]) both sides share x 0.5, and both keep the point.
  // oxfmt-ignore
  const equivalent_jump = path_struct(
    [[0, 0, 0], [0.25, 0, 0], [0.5, 0, 0], [-0.5, 0, 0], [-0.5, 0.25, 0], [-0.5, 0.5, 0]],
    [[0, 2], [3, 5]],
  )
  // oxfmt-ignore
  test.each<[string, BaseBandStructure, Vec3, [number, number][]]>([
    [`the closest of one point's landings across a joint`, joint_path, [0.5, 0.01, 0], [[1, 0.51]]],
    [`both sides of a jump between equivalent points`, equivalent_jump, [0.5, 0, 0], [[0, 0.5], [1, 0.5]]],
  ])(`project_experimental keeps %s`, (_desc, path, qpoint, expected) => {
    const positions = x_positions_of(path)
    const keys = Object.keys(positions)
    const projections = project_experimental(path, recip, [qpoint], [], positions)
    expect(projections.map(({ segment_key, x }) => [keys.indexOf(segment_key), Number(x.toFixed(12))])).toEqual(expected)
  })

  // moyo's own analysis of hexagonal (hcp turned in space, polar wurtzite) and centred
  // (rhombohedral, body-centred tetragonal, C-centred orthorhombic) primitive cells, and a
  // conventional fcc cell whose 4 centrings repeat each of moyo's 48 rotations: every
  // rotation an isometry of the reciprocal lattice, P·a the cell moyo standardizes to (its metric,
  // as moyo may turn it), and the conventional (hexagonal) T = (0, 0, 3/2) of R-3m at (½, ½, ½)
  const hexagonal = (len_a: number, len_c: number): Matrix3x3 => [
    [len_a, 0, 0],
    [-len_a / 2, (len_a * Math.sqrt(3)) / 2, 0],
    [0, 0, len_c],
  ]
  const [cos, sin] = [Math.cos(0.4), Math.sin(0.4)]
  const turned = (rows: Matrix3x3) =>
    rows.map(([x, y, z]) => [x * cos - y * sin, x * sin + y * cos, z]) as Matrix3x3
  // oxfmt-ignore
  test.each<[string, Matrix3x3, [string, Vec3][], number, [Vec3, Vec3] | null]>([
    [`hcp turned 0.4 rad about c`, turned(hexagonal(3.21, 5.21)), [[`Mg`, [1 / 3, 2 / 3, 0.25]], [`Mg`, [2 / 3, 1 / 3, 0.75]]], 24, null],
    [`wurtzite`, hexagonal(3.19, 5.19), [[`Ga`, [1 / 3, 2 / 3, 0]], [`Ga`, [2 / 3, 1 / 3, 0.5]], [`N`, [1 / 3, 2 / 3, 0.375]], [`N`, [2 / 3, 1 / 3, 0.875]]], 12, null],
    [`rhombohedral Bi`, dot([[2 / 3, 1 / 3, 1 / 3], [-1 / 3, 1 / 3, 1 / 3], [-1 / 3, -2 / 3, 1 / 3]], hexagonal(4.5, 11.8)), [[`Bi`, [0.234, 0.234, 0.234]], [`Bi`, [-0.234, -0.234, -0.234]]], 12, [[0, 0, 1.5], [0.5, 0.5, 0.5]]],
    [`body-centred tetragonal`, [[-1.5, 1.5, 2.5], [1.5, -1.5, 2.5], [1.5, 1.5, -2.5]], [[`Sn`, [0, 0, 0]]], 16, null],
    [`C-centred orthorhombic`, [[1.5, -2.5, 0], [1.5, 2.5, 0], [0, 0, 4]], [[`Ga`, [0, 0, 0]]], 8, null],
    [`conventional fcc Cu`, cubic_matrix(3.6), [[`Cu`, [0, 0, 0]], [`Cu`, [0.5, 0.5, 0]], [`Cu`, [0.5, 0, 0.5]], [`Cu`, [0, 0.5, 0.5]]], 48, null],
  ])(`moyo: point group and conventional cell of %s`, async (_desc, lattice, sites, n_rotations, conv_point) => {
    const sym_data = await analyze_structure_symmetry(make_crystal(lattice, sites))
    const band_recip = reciprocal_lattice(lattice, { two_pi: true })
    const { rotations, conventional } = band_basis_symmetry(sym_data, lattice, band_recip)
    expect(rotations).toHaveLength(n_rotations)
    for (const rotation of rotations) expect(preserves_metric(rotation, band_recip)).toBe(true)
    const [ours, std] = [dot(conventional, lattice), mat3x3_from_flat_row_major(sym_data.std_cell.lattice.basis)].map((rows) => dot(rows, transpose_3x3(rows)))
    for (const [idx, val] of ours.flat().entries()) expect(Math.abs(val - std.flat()[idx])).toBeLessThan(1e-9)
    if (conv_point) expect(qpoints_to_band_basis([conv_point[0]], conventional)).toEqual([conv_point[1]])
  })

  test(`a frame or lattice mismatch between structure and bands throws`, () => {
    // oxfmt-ignore
    const rotated: Matrix3x3 = [[Math.cos(0.3), Math.sin(0.3), 0], [-Math.sin(0.3), Math.cos(0.3), 0], [0, 0, 1]]
    expect(() => band_basis_symmetry(sc_data, rotated, fcc_recip)).toThrow(
      /not integer in the band structure's basis \(an entry is 0\.46 off\)/,
    )
  })

  // SC in another setting, b_2' = b_1 + b_2: q' = M·q with M = [[1, -1, 0], [0, 1, 0], [0, 0, 1]],
  // and each rotation acts on k alike in both; a strained copy's basis is not another setting
  test(`to_reciprocal_basis re-expresses q-points and rotations in another setting`, () => {
    const sc_recip = reciprocal_lattice(cubic_matrix(1), { two_pi: true })
    // oxfmt-ignore
    const skewed = dot([[1, 0, 0], [1, 1, 0], [0, 0, 1]], sc_recip)
    const sc_rotations = band_basis_symmetry(sc_data, cubic_matrix(1), sc_recip).rotations
    const qpoint: Vec3 = [0.3, 0.3, 0.1]
    const in_skewed = to_reciprocal_basis([qpoint], sc_rotations, sc_recip, skewed)
    expect(in_skewed.qpoints).toEqual([[0, 0.3, 0.1]])
    for (const [idx, rotation] of in_skewed.rotations.entries()) {
      const lhs = to_cart(dot(rotation, in_skewed.qpoints[0]), skewed)
      const rhs = to_cart(dot(sc_rotations[idx], qpoint), sc_recip)
      for (const axis of [0, 1, 2]) expect(Math.abs(lhs[axis] - rhs[axis])).toBeLessThan(1e-12)
    }
    const strained = sc_recip.map((row) => row.map((val) => val * 1.1)) as Matrix3x3
    expect(() => to_reciprocal_basis([qpoint], [], sc_recip, strained)).toThrow(
      /the band structures must describe one lattice/,
    )
  })

  // moyo's own analysis of a primitive fcc input: std_linear maps it to the cubic cell
  test(`moyo: conventional cell and point group of a primitive fcc Cu cell`, async () => {
    const lattice = fcc_primitive_matrix(3.6)
    const sym_data = await analyze_structure_symmetry(
      make_crystal(lattice, [[`Cu`, [0, 0, 0]]]),
    )
    const cu_recip = reciprocal_lattice(lattice, { two_pi: true })
    const { conventional, rotations } = band_basis_symmetry(sym_data, lattice, cu_recip)
    // a cubic cell of edge 3.6 Å, 4 primitive cells in volume
    expect(Math.abs(det_3x3(conventional))).toBe(4)
    const conv_lattice = dot(conventional, lattice)
    const metric = dot(conv_lattice, transpose_3x3(conv_lattice))
    for (const [idx, val] of metric.flat().entries()) {
      expect(Math.abs(val - (idx % 4 === 0 ? 3.6 ** 2 : 0))).toBeLessThan(1e-9)
    }
    expect(rotations).toHaveLength(48)
    // conventional [ξ, 0, 0] on SC's Γ→X of this cell
    const path = gamma_x_path([0.5, 0, 0.5])
    // oxfmt-ignore
    const qpoints = qpoints_to_band_basis([[0.4, 0, 0], [1, 0, 0]], conventional)
    const projections = project_experimental(
      path,
      cu_recip,
      qpoints,
      rotations,
      x_positions_of(path),
    )
    expect(projections.map(({ q_idx }) => q_idx)).toEqual([0, 1])
    const expected = [0.4 * Math.SQRT1_2, Math.SQRT1_2]
    for (const [idx, { x }] of projections.entries()) {
      expect(Math.abs(x - expected[idx])).toBeLessThan(1e-12)
    }
  })
})

describe(`model deviations from measured points`, () => {
  // jump_path's Γ→X | M→Γ (keys branch:0, branch:1) with band 0 = [0, 1, 2 | 3, 2, 0] and a
  // flat band 1 at 10
  const model = { ...jump_path, nb_bands: 2, bands: [[0, 1, 2, 3, 2, 0], Array(6).fill(10)] }
  // the same model without M→Γ (union mode)
  const partial = {
    ...path_struct(
      jump_path.qpoints.slice(0, 3).map(({ frac_coords }) => frac_coords),
      [[0, 2]],
    ),
    nb_bands: 2,
    bands: [
      [0.5, 1.5, 2.5],
      [10, 10, 10],
    ],
  }
  const x_positions = x_positions_of(model)
  // half-way Γ→X (band 0 interpolates to 0.5), half-way M→Γ's first step (2.5), Γ (visited
  // twice, band 0 = 0 at both), a general point off the path, and X/4 nearer band 1 (10) than
  // band 0 (1)
  // oxfmt-ignore
  const qpoints: Vec3[] = [[0.125, 0, 0], [0.375, 0.375, 0], [0, 0, 0], [0.2, 0.3, 0.1], [0.25, 0, 0]]
  const measured = [0.4, 2, 0.3, 5, 9]
  const points = project_experimental(model, recip, qpoints, [], x_positions)
  const [full, part] = model_deviations(
    [
      { label: `full`, band_struct: model },
      { label: `partial`, band_struct: partial },
    ],
    points,
    { qpoints, frequencies: measured },
    x_positions,
  )
  // modes measured at X/8, alternate ones (`apart`) written as its time-reversed image -X/8
  const deviations_at = (
    band_struct: BaseBandStructure,
    frequencies: number[],
    apart = false,
  ) => {
    const at_q = frequencies.map((_, idx): Vec3 => [apart && idx % 2 ? -0.125 : 0.125, 0, 0])
    const at_points = project_experimental(band_struct, recip, at_q, [], x_positions)
    const models = [{ label: `model`, band_struct }]
    return model_deviations(models, at_points, { qpoints: at_q, frequencies }, x_positions)[0]
  }

  test(`projects each measured q-point where the path passes it`, () => {
    expect(points.map(({ q_idx, segment_key }) => [q_idx, segment_key])).toEqual([
      [0, `branch:0`],
      [1, `branch:1`],
      [2, `branch:0`],
      [2, `branch:1`],
      [4, `branch:0`],
    ])
    const expected_x = [0.125, 0.5 + 0.125 * Math.SQRT2, 0, 0.5 + Math.SQRT1_2, 0.25]
    for (const [idx, { x }] of points.entries()) {
      expect(Math.abs(x - expected_x[idx])).toBeLessThan(1e-12)
    }
  })

  test(`ω_model − ω_exp from a lone measured mode's nearest band, RMS per branch and q-point`, () => {
    // 0.5 − 0.4, 2.5 − 2, 0 − 0.3 (twice), 10 − 9
    const deltas = [0.1, 0.5, -0.3, -0.3, 1]
    for (const [idx, delta] of full.deltas.entries()) {
      expect(Math.abs((delta ?? NaN) - deltas[idx])).toBeLessThan(1e-12)
    }
    const expected_segments = {
      'branch:0': { rms: Math.sqrt((0.01 + 0.09 + 1) / 3), count: 3 },
      'branch:1': { rms: Math.sqrt((0.25 + 0.09) / 2), count: 2 },
    }
    expect(Object.keys(full.segments)).toEqual(Object.keys(expected_segments))
    for (const [key, { rms, count }] of Object.entries(expected_segments)) {
      expect(full.segments[key].count).toBe(count)
      expect(Math.abs(full.segments[key].rms - rms)).toBeLessThan(1e-15)
    }
    // Γ counts once overall (its mean square over both visits)
    expect(full.overall?.count).toBe(4)
    expect(
      Math.abs((full.overall?.rms ?? NaN) - Math.sqrt((0.01 + 0.25 + 0.09 + 1) / 4)),
    ).toBeLessThan(1e-15)
  })

  test(`a model without a branch has no deviation there`, () => {
    // band 0 shifted +0.5: 1.0 − 0.4, 0.5 − 0.3, 10 − 9 (band 1 still nearer)
    const expected = [0.6, null, 0.2, null, 1]
    expect(
      part.deltas.map((delta) => (delta === null ? null : Number(delta.toFixed(12)))),
    ).toEqual(expected)
    expect(Object.keys(part.segments)).toEqual([`branch:0`])
    expect(part.overall?.count).toBe(3)
  })

  // measured modes at one q (two q-points alike) take one band each, in frequency order at least
  // summed squared deviation, where each nearest band would pair 1.4 and 1.6 both with 1, and
  // 0.6 and 1.2 both with 1 (Δ 0.4, −0.2) instead of with 0 and 1. Equivalent q-points written
  // apart (±q) are measured apart: each takes its nearest band, both of them band 3.
  // oxfmt-ignore
  test.each<[number[], number[], boolean, number[]]>([
    [[1, 3], [1.4, 1.6], false, [-0.4, 1.4]],
    [[0, 1, 2], [1.2, 0.6], false, [-0.2, -0.6]],
    [[2, 3], [3, 3], false, [-1, 0]],
    [[2, 3], [3, 3], true, [0, 0]],
  ])(`bands %j match measured %j (apart %s): Δ %j`, (band_values, at_q_values, apart, expected) => {
    const flat = { ...jump_path, nb_bands: band_values.length, bands: band_values.map((val) => Array(6).fill(val)) }
    const { deltas, overall } = deviations_at(flat, at_q_values, apart)
    expect(deltas.map((delta) => Number(delta?.toFixed(12)))).toEqual(expected)
    const rms = Math.sqrt(expected.reduce((sum, delta) => sum + delta ** 2, 0) / expected.length)
    expect(Math.abs((overall?.rms ?? NaN) - rms)).toBeLessThan(1e-12)
  })

  test(`more measured modes at one q than a model's bands throw`, () => {
    expect(() => deviations_at(model, [1, 2, 3])).toThrow(
      `3 measured modes at q = [0.125, 0, 0] but model has 2 bands`,
    )
  })

  // A non-reciprocal magnon: the field-polarized ferromagnetic chain with a Dzyaloshinskii–
  // Moriya vector along the field, ω(q) = 2JS(1 − cos qa) + 2DS sin qa + gμ_B·B from linear
  // spin-wave theory (meV: J = 1, D/J = 0.2, S = 1, g = 2, B = 1 T), so ω(q) ≠ ω(−q). Along
  // −X→Γ→X (ξ = −½…½, 10 steps a branch), its "measured" points are the model's own at every
  // ξ/0.05 plus a seeded noise of amplitude σ = 0.05.
  describe(`non-reciprocal magnons (DMI)`, () => {
    const [exchange, dmi, spin, zeeman, sigma] = [1, 0.2, 1, 0.1158, 0.05]
    const omega = (xi: number, chirality = 1) =>
      2 * exchange * spin * (1 - Math.cos(2 * Math.PI * xi)) +
      chirality * 2 * dmi * spin * Math.sin(2 * Math.PI * xi) +
      zeeman
    const path_xi = [...Array(11).keys(), ...Array(11).keys()].map(
      (step, idx) => (idx < 11 ? -0.5 : 0) + step / 20,
    )
    // one band per chirality (of two, they cross at Γ and X), by band or sorted by frequency
    const chain = (chiralities: number[], sorted = false): BaseBandStructure => {
      const by_band = chiralities.map((chirality) => path_xi.map((xi) => omega(xi, chirality)))
      const by_frequency = by_band.map((_, rank) =>
        path_xi.map(
          (_xi, idx) =>
            by_band.map((band) => band[idx]).toSorted((lhs, rhs) => lhs - rhs)[rank],
        ),
      )
      return {
        ...path_struct(
          path_xi.map((xi): Vec3 => [xi, 0, 0]),
          [
            [0, 10],
            [11, 21],
          ],
        ),
        nb_bands: chiralities.length,
        bands: sorted ? by_frequency : by_band,
      }
    }
    const measured_xi = Array.from({ length: 21 }, (_, idx) => (idx - 10) / 20)
    const noise = measured_xi.map((_, idx) => sigma * Math.sin(12.9898 * (idx + 1)))
    const mean_square = (values: number[]) =>
      values.reduce((sum, val) => sum + val ** 2, 0) / values.length
    // `time_reversal` as Bands passes it: on for symmetry `crystal`, off for `none`
    const deviation_of = (
      magnons: BaseBandStructure,
      xis: number[],
      frequencies: number[],
      time_reversal: boolean,
    ) => {
      const at_q = xis.map((xi): Vec3 => [xi, 0, 0])
      const positions = x_positions_of(magnons)
      const landed = project_experimental(magnons, recip, at_q, [], positions, {
        time_reversal,
      })
      const models = [{ label: `LSWT`, band_struct: magnons }]
      const [deviation] = model_deviations(
        models,
        landed,
        { qpoints: at_q, frequencies },
        positions,
      )
      return { landed, deviation }
    }
    const frequencies = measured_xi.map((xi, idx) => omega(xi) + noise[idx])

    test(`as given (symmetry none) the RMS is the noise, folded onto −q (crystal) it is 2DS`, () => {
      const as_given = deviation_of(chain([1]), measured_xi, frequencies, false)
      // each point once, but Γ at the joint once and the zone boundary at both path ends
      expect(as_given.landed).toHaveLength(23)
      expect(as_given.deviation.overall?.count).toBe(21)
      const noise_rms = Math.sqrt(mean_square(noise))
      expect(Math.abs((as_given.deviation.overall?.rms ?? NaN) - noise_rms)).toBeLessThan(
        1e-14,
      )

      // with q → −q each point also lands at its mirror image, against ω(−q) = ω(q) −
      // 4DS sin qa there: the measured dispersion's own asymmetry reads as model error
      const folded = deviation_of(chain([1]), measured_xi, frequencies, true)
      expect(folded.landed).toHaveLength(41)
      const mirrored = measured_xi.map((xi, idx) => {
        const asymmetry = 4 * dmi * spin * Math.sin(2 * Math.PI * xi)
        return (noise[idx] ** 2 + (asymmetry + noise[idx]) ** 2) / 2
      })
      const folded_rms = Math.sqrt(mirrored.reduce((sum, val) => sum + val, 0) / 21)
      expect(Math.abs((folded.deviation.overall?.rms ?? NaN) - folded_rms)).toBeLessThan(1e-14)
      expect(Number(noise_rms.toFixed(4))).toBe(0.0364)
      expect(Number(folded_rms.toFixed(4))).toBe(0.3911) // ≈ 2DS = 0.4, 11× the noise
    })

    // both chiral domains measured: the modes at one q take one band each in frequency order,
    // whichever way the model's crossing bands are stored
    test.each([false, true])(
      `crossing bands (sorted by frequency: %s) match in order`,
      (sorted) => {
        const both_xi = [...measured_xi, ...measured_xi]
        const both = [
          ...frequencies,
          ...measured_xi.map((xi, idx) => omega(xi, -1) - noise[idx]),
        ]
        const { deviation } = deviation_of(chain([1, -1], sorted), both_xi, both, false)
        expect(deviation.overall?.count).toBe(42)
        const noise_rms = Math.sqrt(mean_square(noise))
        expect(Math.abs((deviation.overall?.rms ?? NaN) - noise_rms)).toBeLessThan(1e-14)
      },
    )
  })

  test(`band_sampler interpolates every band linearly and clamps past the branch ends`, () => {
    const sample = band_sampler(model, x_positions)
    expect(sample(`branch:0`, 0.375)).toEqual([1.5, 10])
    expect(sample(`branch:0`, 0.6)).toEqual([2, 10])
    expect(sample(`branch:0`, -0.1)).toEqual([0, 10])
    expect(sample(`missing`, 0.1)).toBeNull()
    // a spin-polarized model's spin-down bands follow its spin-up ones
    const polarized = band_sampler(
      { ...model, spin_down_bands: [[4, 5, 6, 7, 6, 4]] },
      x_positions,
    )
    expect(polarized(`branch:0`, 0.375)).toEqual([1.5, 10, 5.5])
  })
})

describe(`normalize_experimental`, () => {
  const valid = {
    label: `INS`,
    qpoints: [
      [0, 0, 0],
      [0.5, 0, 0],
    ],
    frequencies: [0, 4.1357],
  }
  test(`converts frequencies and uncertainties to THz`, () => {
    const parsed = normalize_experimental(
      { ...valid, frequencies: [0, 20], uncertainties: [0, 1], unit: `meV` },
      true,
    )
    // 1 THz = 4.135667696 meV
    const thz_per_mev = 1 / 4.135667696923859
    expect(Math.abs(parsed.frequencies[1] - 20 * thz_per_mev)).toBeLessThan(1e-12)
    expect(Math.abs((parsed.uncertainties?.[1] ?? NaN) - thz_per_mev)).toBeLessThan(1e-12)
    expect(normalize_experimental(valid, true)).toEqual({
      ...valid,
      uncertainties: null,
      cell: `primitive`,
      symmetry: `crystal`,
    })
    expect(normalize_experimental({ ...valid, symmetry: `none` }, true).symmetry).toBe(`none`)
  })
  // oxfmt-ignore
  test.each<[string, object, boolean, string]>([
    [`an unknown field`, { extra: 1 }, true, `extra: unknown field`],
    [`a 2D q-point`, { qpoints: [[0, 0], [0.5, 0, 0]] }, true, `qpoints must be an array of 3 finite`],
    [`a frequency short`, { frequencies: [1] }, true, `frequencies must be 2 finite numbers`],
    [`a NaN frequency`, { frequencies: [1, NaN] }, true, `frequencies must be 2 finite numbers`],
    [`a negative uncertainty`, { uncertainties: [0.1, -0.1] }, true, `uncertainties must be 2 finite numbers`],
    [`an unknown unit`, { unit: `furlongs` }, true, `Invalid unit: furlongs`],
    [`a unit on electronic bands`, { unit: `meV` }, false, `unit applies to phonon frequencies only`],
    [`an unknown cell`, { cell: `supercell` }, true, `cell must be 'primitive', 'conventional' or a non-singular`],
    [`a singular cell`, { cell: [[1, 0, 0], [1, 0, 0], [0, 0, 1]] }, true, `non-singular 3x3 matrix`],
    [`an unknown symmetry`, { symmetry: `magnetic` }, true, `symmetry must be 'crystal' or 'none'`],
  ])(`rejects %s`, (_desc, override, is_phonon, message) => {
    expect(() => normalize_experimental({ ...valid, ...override }, is_phonon)).toThrow(message)
  })
})
