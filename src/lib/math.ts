import { clamp } from 'svelte-widgets/utils'
import type { LatticeParams, Pbc } from '#lib/structure/index.ts'

export type Vec2 = [number, number]
export type Vec3 = [number, number, number]
export type Vec4 = [number, number, number, number]
export type Point2D = { x: number; y: number }
export type Point3D = Point2D & { z: number }
export type Matrix3x3 = [Vec3, Vec3, Vec3]
type Matrix4x4 = [Vec4, Vec4, Vec4, Vec4]

// Grow buffers geometrically to absorb small increases without reallocating on every frame.
export const grow_capacity = (capacity: number, required: number): number =>
  required > capacity ? Math.max(required, Math.ceil(capacity * 1.5)) : capacity

type GrowableBuffer = Float32Array | Float64Array | Int32Array | Uint32Array
// Typed array holding at least `needed` entries (contents kept): amortized doubling, never
// past `cap` (so a capped buffer fills exactly to its budget; callers keep `needed <= cap`)
export const grow_buffer = <Buffer extends GrowableBuffer>(
  buffer: Buffer,
  needed: number,
  cap = Infinity,
): Buffer => {
  if (needed <= buffer.length) return buffer
  const BufferType = buffer.constructor as new (length: number) => Buffer
  const next = new BufferType(Math.min(cap, Math.max(needed, buffer.length * 2)))
  next.set(buffer)
  return next
}

// Any array-like (Array, typed array, arguments) holding exactly three finite numbers
export const is_finite_vec3_like = (values: unknown): values is ArrayLike<number> => {
  if (typeof values !== `object` || values === null) return false
  const array_like = values as ArrayLike<unknown>
  // Number.isFinite does not coerce; unrolled so per-site hot loops allocate nothing
  return (
    array_like.length === 3 &&
    Number.isFinite(array_like[0]) &&
    Number.isFinite(array_like[1]) &&
    Number.isFinite(array_like[2])
  )
}

// Plain arrays for JSON-like input kept as-is. Index explicitly as .every skips holes.
export const is_finite_vec2 = (values: unknown): values is Vec2 =>
  Array.isArray(values) &&
  values.length === 2 &&
  Number.isFinite(values[0]) &&
  Number.isFinite(values[1])

export const is_finite_vec3 = (values: unknown): values is Vec3 =>
  Array.isArray(values) && is_finite_vec3_like(values)

// Indexed rather than .every so a sparse [row, , row] is rejected instead of skipped
export const is_finite_matrix3x3 = (value: unknown): value is Matrix3x3 =>
  Array.isArray(value) &&
  value.length === 3 &&
  is_finite_vec3(value[0]) &&
  is_finite_vec3(value[1]) &&
  is_finite_vec3(value[2])

export const finite_vec3_from_values = (values: unknown): Vec3 | undefined => {
  if (!is_finite_vec3_like(values)) return undefined
  return [values[0], values[1], values[2]]
}

// Exactly three boolean periodicity flags
export const is_pbc = (value: unknown): value is Pbc =>
  Array.isArray(value) &&
  value.length === 3 &&
  typeof value[0] === `boolean` &&
  typeof value[1] === `boolean` &&
  typeof value[2] === `boolean`

// Column-major 4x4 matrix as flat 16-element tuple (for Three.js/WebGL)
// oxfmt-ignore
export type Matrix4Tuple = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
]

// Generate all k-element combinations from an array.
export function combinations<T>(arr: T[], order: number): T[][] {
  // neither base case catches a negative k, which would recurse into a stack overflow
  if (!Number.isInteger(order) || order < 0) {
    throw new RangeError(`combinations needs a non-negative integer k, got ${order}`)
  }
  if (order === 0) return [[]]
  if (arr.length < order) return []
  // Backtracking in lexicographic order: 12x faster than recursive spread/concat (n=30 k=5)
  const out: T[][] = []
  const combo: T[] = Array.from({ length: order })
  const walk = (start: number, depth: number): void => {
    if (depth === order) {
      out.push(combo.slice())
      return
    }
    // stop once too few elements remain to fill the rest of the combination
    for (let idx = start; idx <= arr.length - (order - depth); idx++) {
      combo[depth] = arr[idx]
      walk(idx + 1, depth + 1)
    }
  }
  walk(0, 0)
  return out
}

export const LOG_EPS = 1e-9
export const EPS = 1e-10
const RAD_TO_DEG = 180 / Math.PI
export const DEG_TO_RAD = Math.PI / 180
const MAX_MIN_IMAGE_CANDIDATES = 100_000

export const to_degrees = (radians: number): number => radians * RAD_TO_DEG
export const to_radians = (degrees: number): number => degrees * DEG_TO_RAD

// Seeded uniform PRNG on [0, 1) (mulberry32): deterministic layouts and test data. Uint32
// state holds the same bits as the reference int32 one for every ^ and Math.imul below.
export const mulberry32 = (seed: number): (() => number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

// Whether value lies in the closed interval between the range ends, in either order
export const in_range = (value: number, [bound_a, bound_b]: Vec2): boolean =>
  value >= Math.min(bound_a, bound_b) && value <= Math.max(bound_a, bound_b)

// Whether idx is an integer in [0, length), i.e. a valid index into that many items
export const is_valid_index = (idx: number, length: number): boolean =>
  Number.isInteger(idx) && idx >= 0 && idx < length

// Leading numeric prefix like parseFloat (`2px` -> 2, `600 K` -> 600, else NaN)
export const leading_number = (text: string | null | undefined): number => {
  const match = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(text?.trim() ?? ``)
  return match ? Number(match[0]) : NaN
}

// Returns value if it is >= 0 and finite (or +Infinity when allowed), else throws naming it
export const assert_non_negative = (
  value: number,
  name: string,
  allow_infinity = false,
): number => {
  if (value >= 0 && (allow_infinity || Number.isFinite(value))) return value
  const kind = allow_infinity ? `non-negative number` : `non-negative finite number`
  throw new RangeError(`${name} must be a ${kind}, got ${value}`)
}

// Ascending array of the given numbers, e.g. a Set of site indices
export const sorted_numbers = (values: Iterable<number>): number[] =>
  [...values].toSorted((val_a, val_b) => val_a - val_b)

// Index of the value closest to `target` (ties go to the earlier index), e.g. to map a hovered
// position on a non-index axis (reaction coordinate, sampled frames) to its nearest data point
export function nearest_value_idx(values: readonly number[], target: number): number {
  if (values.length === 0) throw new Error(`nearest_value_idx got an empty array`)
  return values.reduce(
    (best, val, idx) =>
      Math.abs(val - target) < Math.abs(values[best] - target) ? idx : best,
    0,
  )
}

// Index of the first value for which an initial-prefix predicate is false.
export const partition_point = <Value>(
  values: ArrayLike<Value>,
  comes_before: (value: Value) => boolean,
): number => {
  let lower_idx = 0
  let upper_idx = values.length
  while (lower_idx < upper_idx) {
    const middle_idx = Math.floor((lower_idx + upper_idx) / 2)
    if (comes_before(values[middle_idx])) lower_idx = middle_idx + 1
    else upper_idx = middle_idx
  }
  return lower_idx
}

// The order-preserving one-to-one assignment of ascending `short` values to as many or more
// ascending `long` values with the least summed squared deviation (for a convex cost the best of
// all one-to-one assignments), e.g. measured modes to a model's bands or a row's transitions to
// a reference's: each short value's index into `long`. Throws when `short` is the longer.
// Only long.length - short.length values can be skipped in a complete assignment.
export function match_sorted(short: readonly number[], long: readonly number[]): number[] {
  const [n_short, n_long] = [short.length, long.length]
  if (n_short > n_long) {
    throw new RangeError(
      `match_sorted needs short (${n_short}) no longer than long (${n_long})`,
    )
  }
  if (n_short === 0) return []
  if (n_short === n_long) return Array.from({ length: n_short }, (_, idx) => idx)
  const width = n_long - n_short + 1
  const cost = new Float64Array(width)
  const take = new Uint8Array(n_short * width)
  for (let row = 0; row < n_short; row++) {
    let best = Infinity
    for (let skipped = 0; skipped < width; skipped++) {
      // cost[skipped] is still the previous row. Skipping the current long value keeps
      // this row's previous best and wins ties, selecting the earlier index.
      const matched = cost[skipped] + (long[row + skipped] - short[row]) ** 2
      if (matched < best) {
        best = matched
        take[row * width + skipped] = 1
      }
      cost[skipped] = best
    }
  }
  if (!Number.isFinite(cost[width - 1])) {
    throw new RangeError(`match_sorted has no assignment with finite squared deviation`)
  }
  const assigned = Array<number>(n_short)
  let skipped = width - 1
  for (let row = n_short - 1; row >= 0; row--) {
    while (!take[row * width + skipped]) skipped--
    assigned[row] = row + skipped
  }
  return assigned
}

// Index of the first entry not strictly greater than its predecessor (NaN fails too), or null
// when the sequence increases strictly
export const first_non_increasing_index = (values: ArrayLike<number>): number | null => {
  for (let idx = 1; idx < values.length; idx++) {
    if (!(values[idx] > values[idx - 1])) return idx
  }
  return null
}

// Same point up to float noise (1e-6 Å): e.g. a periodic image reached via a + (b - a), or a
// shell neighbor at its bond endpoint vs its polyhedron vertex, which can differ by an ulp
export const same_position = (left: Vec3, right: Vec3): boolean =>
  left.every((value, axis) => Math.abs(value - right[axis]) < 1e-6)

// Element-wise Object.is of two array-likes (Svelte's equality: NaN matches itself, so NaN
// entries never read as a change); cheaper than hashing for hot "column changed?" checks
export const same_values = <Value>(
  left: ArrayLike<Value>,
  right: ArrayLike<Value>,
): boolean => {
  if (left.length !== right.length) return false
  for (let idx = 0; idx < left.length; idx++)
    if (!Object.is(left[idx], right[idx])) return false
  return true
}

// Calculate all lattice parameters in a single efficient pass
export function compute_lattice_params(matrix: Matrix3x3): LatticeParams & { volume: number } {
  const [a_vec, b_vec, c_vec] = matrix
  const [length_a, length_b, length_c] = matrix.map((vec) => Math.hypot(...vec))
  const volume = Math.abs(det_3x3(matrix))

  // Clamped since parallel vectors can round the cosine past 1 ((1,1,1)·(1,1,1) gives
  // 1.0000000000000002, acos NaN). Zero-length axes (2D/slab/molecule parses) get 90, not 0
  // as in measure.ts: alpha = beta = 0 drives the triclinic radicand to -1 so
  // cell_to_lattice_matrix would reject the cell, while 90 keeps it at 1 and round-trips.
  const safe_angle = (dot: number, len_1: number, len_2: number): number => {
    const denom = len_1 * len_2
    if (denom === 0) return 90
    return Math.acos(clamp(dot / denom, -1, 1)) * RAD_TO_DEG
  }
  const alpha = safe_angle(dot(b_vec, c_vec), length_b, length_c)
  const beta = safe_angle(dot(a_vec, c_vec), length_a, length_c)
  const gamma = safe_angle(dot(a_vec, b_vec), length_a, length_b)

  return { a: length_a, b: length_b, c: length_c, alpha, beta, gamma, volume }
}

// Vec3 inputs (the per-site/per-vertex case) take a literal instead of .map: same values,
// 2.4-4.5x faster per call. Array.isArray keeps typed arrays on .map, which preserves their type.
export const scale = <T extends number[]>(vec: T, factor: number): T =>
  (vec.length === 3 && Array.isArray(vec)
    ? [vec[0] * factor, vec[1] * factor, vec[2] * factor]
    : vec.map((component) => component * factor)) as T

export function euclidean_dist(vec1: readonly number[], vec2: readonly number[]): number {
  if (vec1.length !== vec2.length) throw new Error(`Vectors must be of same length`)
  let sum_sq = 0
  for (let idx = 0; idx < vec1.length; idx++) {
    const delta = vec1[idx] - vec2[idx]
    sum_sq += delta * delta
  }
  return Math.sqrt(sum_sq)
}

// Exact minimum-image displacement `target - from` for row-vector lattices. Rounded fractional
// wrapping (only approximate for skewed cells) is the starting guess, then integer shifts that
// reciprocal-space bounds say could beat it are searched in LatticeConverters.search_basis.
// Runs per atom pair in RDF/MSD/bonding loops, so it works in scalars.
export const min_image_displacement = (
  from: Vec3,
  target: Vec3,
  lattice_matrix: Matrix3x3,
  converters?: LatticeConverters,
  pbc: Pbc = [true, true, true],
): Vec3 =>
  min_image_displacement_into(from, target, lattice_matrix, converters, pbc, [0, 0, 0])

const cartesian_norm_sq = (
  lattice: Matrix3x3,
  coord_a: number,
  coord_b: number,
  coord_c: number,
  out?: Vec3,
) => {
  const vec_a = lattice[0]
  const vec_b = lattice[1]
  const vec_c = lattice[2]
  const cart_x = coord_a * vec_a[0] + coord_b * vec_b[0] + coord_c * vec_c[0]
  const cart_y = coord_a * vec_a[1] + coord_b * vec_b[1] + coord_c * vec_c[1]
  const cart_z = coord_a * vec_a[2] + coord_b * vec_b[2] + coord_c * vec_c[2]
  const length_sq = cart_x * cart_x + cart_y * cart_y + cart_z * cart_z
  if (out && Number.isFinite(length_sq)) {
    out[0] = cart_x
    out[1] = cart_y
    out[2] = cart_z
  }
  return length_sq
}

// Allocation-free variant for frame-major unwrap loops: writes the displacement into `out`
// and returns it
export function min_image_displacement_into(
  from: Vec3,
  target: Vec3,
  lattice_matrix: Matrix3x3,
  converters: LatticeConverters | undefined,
  pbc: Pbc,
  out: Vec3,
): Vec3 {
  const delta_x = target[0] - from[0]
  const delta_y = target[1] - from[1]
  const delta_z = target[2] - from[2]
  if (!pbc[0] && !pbc[1] && !pbc[2]) {
    out[0] = delta_x
    out[1] = delta_y
    out[2] = delta_z
    return out
  }

  const { lattice, reciprocal, reciprocal_axis_norms, diagonal } = (
    converters ?? create_lattice_converters(lattice_matrix)
  ).search_basis(pbc)
  const [[ra0, ra1, ra2], [rb0, rb1, rb2], [rc0, rc1, rc2]] = reciprocal
  // fractional displacement: frac_i = b_i · delta
  const frac_a = ra0 * delta_x + ra1 * delta_y + ra2 * delta_z
  const frac_b = rb0 * delta_x + rb1 * delta_y + rb2 * delta_z
  const frac_c = rc0 * delta_x + rc1 * delta_y + rc2 * delta_z

  const wrapped_a = pbc[0] ? frac_a - Math.round(frac_a) : 0
  const wrapped_b = pbc[1] ? frac_b - Math.round(frac_b) : 0
  const wrapped_c = pbc[2] ? frac_c - Math.round(frac_c) : 0
  const save_image = (coord_a: number, coord_b: number, coord_c: number) =>
    cartesian_norm_sq(
      lattice,
      pbc[0] ? coord_a : frac_a,
      pbc[1] ? coord_b : frac_b,
      pbc[2] ? coord_c : frac_c,
      out,
    )
  let best_dist_sq = save_image(wrapped_a, wrapped_b, wrapped_c)
  if (!Number.isFinite(best_dist_sq)) {
    throw new TypeError(
      `Minimum-image displacement is non-finite: from=[${from}], target=[${target}], ` +
        `fractional=[${frac_a}, ${frac_b}, ${frac_c}]`,
    )
  }
  // (Near-)diagonal cell (ordinary MD boxes): axes are independent, so rounding each periodic
  // fractional component already minimizes the distance, no candidate search needed
  if (diagonal) return out
  // In the search basis the open part is orthogonal to the periodic plane or line. It is
  // the same for every image and would only inflate the radius and mask in-plane differences.
  if (!(pbc[0] && pbc[1] && pbc[2]))
    best_dist_sq = cartesian_norm_sq(lattice, wrapped_a, wrapped_b, wrapped_c)
  const search_radius = Math.sqrt(best_dist_sq) + EPS

  // |frac_i + shift_i| <= |b_i| * radius for any candidate within the radius
  const bound_a = pbc[0] ? reciprocal_axis_norms[0] * search_radius : 0
  const bound_b = pbc[1] ? reciprocal_axis_norms[1] * search_radius : 0
  const bound_c = pbc[2] ? reciprocal_axis_norms[2] * search_radius : 0
  // If even a unit shift lies outside the radius on every axis, only the starting image fits.
  if (
    bound_a < 1 - Math.abs(wrapped_a) &&
    bound_b < 1 - Math.abs(wrapped_b) &&
    bound_c < 1 - Math.abs(wrapped_c)
  )
    return out
  const a_min = Math.ceil(-wrapped_a - bound_a)
  const a_max = Math.floor(-wrapped_a + bound_a)
  const b_min = Math.ceil(-wrapped_b - bound_b)
  const b_max = Math.floor(-wrapped_b + bound_b)
  const c_min = Math.ceil(-wrapped_c - bound_c)
  const c_max = Math.floor(-wrapped_c + bound_c)
  const candidate_count = (a_max - a_min + 1) * (b_max - b_min + 1) * (c_max - c_min + 1)
  if (!(candidate_count <= MAX_MIN_IMAGE_CANDIDATES)) {
    const norms = JSON.stringify(reciprocal_axis_norms)
    throw new Error(
      `Minimum-image search would test ${candidate_count} > ${MAX_MIN_IMAGE_CANDIDATES} ` +
        `candidates for lattice ${JSON.stringify(lattice_matrix)}; reciprocal norms=${norms}`,
    )
  }

  for (let shift_a = a_min; shift_a <= a_max; shift_a++) {
    const cand_a = wrapped_a + shift_a
    for (let shift_b = b_min; shift_b <= b_max; shift_b++) {
      const cand_b = wrapped_b + shift_b
      for (let shift_c = c_min; shift_c <= c_max; shift_c++) {
        if (shift_a === 0 && shift_b === 0 && shift_c === 0) continue // starting image
        const cand_c = wrapped_c + shift_c
        const cand_dist_sq = cartesian_norm_sq(lattice, cand_a, cand_b, cand_c)
        if (cand_dist_sq < best_dist_sq) {
          best_dist_sq = cand_dist_sq
          save_image(cand_a, cand_b, cand_c)
        }
      }
    }
  }
  return out
}

// Minimum distance between two points under periodic boundary conditions.
export const pbc_dist = (
  pos1: Vec3,
  pos2: Vec3,
  lattice_matrix: Matrix3x3,
  converters?: LatticeConverters,
  pbc: Pbc = [true, true, true],
): number => Math.hypot(...min_image_displacement(pos1, pos2, lattice_matrix, converters, pbc))

export function det_3x3(matrix: Matrix3x3): number {
  // cofactor expansion along the first row
  const [[m00, m01, m02], [m10, m11, m12], [m20, m21, m22]] = matrix
  return (
    m00 * (m11 * m22 - m12 * m21) -
    m01 * (m10 * m22 - m12 * m20) +
    m02 * (m10 * m21 - m11 * m20)
  )
}

// Inverse, or null when the rows are (numerically) linearly dependent. |det| is compared to
// the product of row norms, so the test is scale-invariant: an absolute threshold would reject
// small-entry lattices (nm units, large-supercell reciprocals) yet pass ill-conditioned big ones.
const invert_3x3 = (matrix: Matrix3x3): Matrix3x3 | null => {
  const [[m11, m12, m13], [m21, m22, m23], [m31, m32, m33]] = matrix
  const det = det_3x3(matrix)
  const row_norm_product =
    Math.hypot(m11, m12, m13) * Math.hypot(m21, m22, m23) * Math.hypot(m31, m32, m33)
  if (!Number.isFinite(det) || Math.abs(det) <= EPS * row_norm_product) return null
  const inv_det = 1 / det
  return [
    [
      (m22 * m33 - m23 * m32) * inv_det,
      (m13 * m32 - m12 * m33) * inv_det,
      (m12 * m23 - m13 * m22) * inv_det,
    ],
    [
      (m23 * m31 - m21 * m33) * inv_det,
      (m11 * m33 - m13 * m31) * inv_det,
      (m13 * m21 - m11 * m23) * inv_det,
    ],
    [
      (m21 * m32 - m22 * m31) * inv_det,
      (m12 * m31 - m11 * m32) * inv_det,
      (m11 * m22 - m12 * m21) * inv_det,
    ],
  ]
}

export function inverse_3x3(matrix: Matrix3x3): Matrix3x3 {
  const inverse = invert_3x3(matrix)
  if (!inverse) {
    throw new Error(
      `Matrix is singular or ill-conditioned; cannot invert: ${JSON.stringify(matrix)}`,
    )
  }
  return inverse
}

// Minkowski reduction: subtract the nearest integer multiple of one row from another, or add or
// subtract both others, while that shortens it. Steps are unimodular (same lattice), and the ±1 shell
// of the result bounds a near-true Wigner-Seitz cell: for a sheared basis the G enumeration of
// compute_brillouin_zone otherwise grows as s⁴ (out of memory by shear s = 30), and the {-1,0,1}
// search of lattice_point_group_matrices assumes it. `rows` restricts reduction to those rows.
export function reduce_basis(
  basis: Matrix3x3,
  rows: readonly number[] = [0, 1, 2],
): Matrix3x3 {
  const reduced = basis.map((row) => [...row]) as Matrix3x3
  for (let iter = 0; iter < 64; iter++) {
    let changed = false
    for (const idx_i of rows) {
      for (const idx_j of rows) {
        if (idx_i === idx_j) continue
        const len_sq_j = dot(reduced[idx_j], reduced[idx_j])
        const coeff = Math.round(dot(reduced[idx_i], reduced[idx_j]) / len_sq_j)
        if (coeff === 0) continue
        const candidate = subtract(reduced[idx_i], scale(reduced[idx_j], coeff))
        const len_sq_i = dot(reduced[idx_i], reduced[idx_i])
        if (dot(candidate, candidate) < len_sq_i * (1 - 1e-12)) {
          reduced[idx_i] = candidate
          changed = true
        }
      }
    }
    // Three pairwise reduced rows can still combine into a shorter one
    for (const idx of changed || rows.length < 3 ? [] : rows) {
      const [other_1, other_2] = [reduced[(idx + 1) % 3], reduced[(idx + 2) % 3]]
      for (const [sign_1, sign_2] of [
        [1, 1],
        [1, -1],
        [-1, 1],
        [-1, -1],
      ]) {
        const candidate = add(reduced[idx], scale(other_1, sign_1), scale(other_2, sign_2))
        if (dot(candidate, candidate) >= dot(reduced[idx], reduced[idx]) * (1 - 1e-12))
          continue
        reduced[idx] = candidate
        changed = true
      }
    }
    if (!changed) break
  }
  return reduced
}

// Multiply a 3x3 matrix by a 3D vector
export function mul_3x3_vec3(matrix: Matrix3x3, vector: Vec3, target: Vec3 = [0, 0, 0]): Vec3 {
  const [row_a, row_b, row_c] = matrix
  const [coord_x, coord_y, coord_z] = vector
  target[0] = row_a[0] * coord_x + row_a[1] * coord_y + row_a[2] * coord_z
  target[1] = row_b[0] * coord_x + row_b[1] * coord_y + row_b[2] * coord_z
  target[2] = row_c[0] * coord_x + row_c[1] * coord_y + row_c[2] * coord_z
  return target
}

// Add up any number of same-length vectors
export function add<T extends number[]>(...vecs: T[]): T {
  if (vecs.length === 0) throw new Error(`Cannot add zero vectors`)

  const length = vecs[0].length
  if (vecs.some((vec) => vec.length !== length)) {
    throw new Error(`All vectors must have the same length`)
  }
  // Vec3 fast path (see scale); sums start at 0 like the general loop, so -0 + -0 stays +0
  if (length === 3) {
    let [sum_x, sum_y, sum_z] = [0, 0, 0]
    for (const vec of vecs) {
      sum_x += vec[0]
      sum_y += vec[1]
      sum_z += vec[2]
    }
    return [sum_x, sum_y, sum_z] as T
  }

  // oxlint-disable-next-line unicorn/no-new-array -- Allocate once without Array.from's element iteration.
  const result = new Array<number>(length).fill(0)
  for (const vec of vecs) {
    for (let idx = 0; idx < length; idx++) {
      result[idx] += vec[idx]
    }
  }
  return result as T
}

export function subtract<T extends number[]>(vec1: T, vec2: T): T {
  if (vec1.length !== vec2.length) throw new Error(`Vectors must be of same length`)
  // Vec3 fast path (see scale)
  if (vec1.length === 3 && Array.isArray(vec1)) {
    return [vec1[0] - vec2[0], vec1[1] - vec2[1], vec1[2] - vec2[2]] as T
  }
  return vec1.map((val, idx) => val - vec2[idx]) as T
}

// Validate matrix structure and return column count
function validate_matrix(mat: number[][], name: string): number {
  if (mat.length === 0) throw new Error(`${name} must have at least one row`)
  if (!mat.every((row) => Array.isArray(row))) {
    throw new Error(`${name} must contain only array rows (no undefined/non-array elements)`)
  }
  const cols = mat[0].length
  if (cols === 0) throw new Error(`${name} must have at least one column`)
  if (!mat.every((row) => row.length === cols)) throw new Error(`${name} must be rectangular`)
  return cols
}

// Tuple-preserving overloads first: 3x3 inputs keep their Matrix3x3/Vec3 shape
export function dot(vec1: Matrix3x3, vec2: Matrix3x3): Matrix3x3
export function dot(vec1: Matrix3x3, vec2: Vec3): Vec3
export function dot(vec1: readonly number[], vec2: readonly number[]): number
export function dot(vec1: number[][], vec2: readonly number[]): number[]
export function dot(vec1: number[][], vec2: number[][]): number[][]
export function dot(
  vec1: readonly number[] | number[][],
  vec2: readonly number[] | number[][],
): number | number[] | number[][] {
  const vec1_is_matrix = Array.isArray(vec1[0])
  const vec2_is_matrix = Array.isArray(vec2[0])

  // Vector dot product: the per-site hot path, so a plain loop rather than reduce
  if (!vec1_is_matrix && !vec2_is_matrix) {
    const left_vec = vec1 as readonly number[]
    const right_vec = vec2 as readonly number[]
    if (left_vec.length !== right_vec.length) throw new Error(`Vectors must be of same length`)
    let sum = 0
    for (let idx = 0; idx < left_vec.length; idx++) sum += left_vec[idx] * right_vec[idx]
    return sum
  }

  // Matrix-vector multiplication
  if (vec1_is_matrix && !vec2_is_matrix) {
    const mat = vec1 as number[][]
    const vec = vec2 as readonly number[]
    const cols = validate_matrix(mat, `Matrix`)
    if (cols !== vec.length) throw new Error(`Matrix columns must equal vector length`)
    return mat.map((row) => dot(row, vec))
  }

  // Matrix-matrix multiplication
  if (vec1_is_matrix && vec2_is_matrix) {
    const mat1 = vec1 as number[][]
    const mat2 = vec2 as number[][]
    const mat1_cols = validate_matrix(mat1, `First matrix`)
    const mat2_cols = validate_matrix(mat2, `Second matrix`)
    if (mat1_cols !== mat2.length) {
      throw new Error(`First matrix columns must equal second matrix rows`)
    }
    return mat1.map((row) =>
      Array.from({ length: mat2_cols }, (_col, col_idx) => {
        let sum = 0
        for (let idx = 0; idx < mat1_cols; idx++) sum += row[idx] * mat2[idx][col_idx]
        return sum
      }),
    )
  }

  throw new Error(`Unsupported input types for dot product`)
}

// 3x3 matrix from a flat 9-element array in row-major order ([a00, a01, a02, a10, ...])
export function mat3x3_from_flat_row_major(flat: readonly number[]): Matrix3x3 {
  if (flat.length !== 9)
    throw new Error(`Expected 9-element array, got ${flat.length} elements`)
  return [
    [flat[0], flat[1], flat[2]],
    [flat[3], flat[4], flat[5]],
    [flat[6], flat[7], flat[8]],
  ]
}

// 3x3 matrix from a flat 9-element array in column-major order ([a00, a10, a20, a01, ...]),
// how moyo-wasm serializes nalgebra matrices
export const mat3x3_from_flat_col_major = (flat: readonly number[]): Matrix3x3 =>
  transpose_3x3(mat3x3_from_flat_row_major(flat))

// Shared instance, aliased not copied by callers: never mutate, build a literal instead
// oxfmt-ignore
export const IDENTITY_3X3: Matrix3x3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

// Transpose a 3x3 matrix
export const transpose_3x3 = (matrix: Matrix3x3): Matrix3x3 => [
  [matrix[0][0], matrix[1][0], matrix[2][0]],
  [matrix[0][1], matrix[1][1], matrix[2][1]],
  [matrix[0][2], matrix[1][2], matrix[2][2]],
]

// R·M·Rᵀ. A multiple of the identity is rotation invariant. Remove the common
// diagonal offset first so rounded axes cannot turn it into spurious anisotropy.
export function rotate_tensor(
  tensor: Matrix3x3,
  rotation: Matrix3x3,
  transpose = transpose_3x3(rotation),
): Matrix3x3 {
  const [xx, yy, zz] = [tensor[0][0], tensor[1][1], tensor[2][2]]
  // Use the diagonal closest to zero, or zero for mixed signs, to avoid cancellation.
  const offset = clamp(0, Math.min(xx, yy, zz), Math.max(xx, yy, zz))
  if (!offset) return dot(dot(rotation, tensor), transpose)
  const residual = tensor.map((row) => [...row]) as Matrix3x3
  for (let idx = 0; idx < 3; idx++) residual[idx][idx] -= offset
  const rotated = dot(dot(rotation, residual), transpose)
  for (let idx = 0; idx < 3; idx++) rotated[idx][idx] += offset
  return rotated
}

// Scale each row of a 3x3 matrix by the corresponding element of a Vec3.
// Used to scale lattice vectors by supercell factors.
export const scale_lattice_matrix = (orig_matrix: Matrix3x3, scaling_factors: Vec3) =>
  orig_matrix.map((row, idx) => scale(row, scaling_factors[idx])) as Matrix3x3

// Reciprocal lattice of a row-vector lattice A (rows a_i), returned as rows b_i with
// a_i · b_j = δ_ij (crystallographic convention, the default) or 2π δ_ij (`two_pi`, the
// solid-state convention Brillouin zones and band paths use). B = (A⁻¹)ᵀ = (Aᵀ)⁻¹, so the
// 2π-free form is also the Cartesian→fractional matrix: frac_i = b_i · cart.
export function reciprocal_lattice(
  lattice: Matrix3x3,
  options: { two_pi?: boolean } = {},
): Matrix3x3 {
  const factor = options.two_pi ? 2 * Math.PI : 1
  const inverse_transposed = transpose_3x3(inverse_3x3(lattice))
  return inverse_transposed.map((row) => scale(row, factor)) as Matrix3x3
}

// Curried fractional→Cartesian converter: cart = frac · lattice (row-vector convention)
export const create_frac_to_cart = (lattice: Matrix3x3) => {
  const transposed = transpose_3x3(lattice)
  return (frac: Vec3, target?: Vec3): Vec3 => mul_3x3_vec3(transposed, frac, target)
}

// Curried Cartesian→fractional converter: frac_i = b_i · cart with b_i the reciprocal rows
export const create_cart_to_frac = (lattice: Matrix3x3) => {
  const reciprocal = reciprocal_lattice(lattice)
  return (cart: Vec3, target?: Vec3): Vec3 => mul_3x3_vec3(reciprocal, cart, target)
}

// A basis with its reciprocal (rows b_i with b_i · a_j = δ_ij) and the reciprocal row norms
// `diagonal` when every off-diagonal entry is <= 1e-12 of its row norm (min-image fast path)
type LatticeBasis = {
  lattice: Matrix3x3
  reciprocal: Matrix3x3
  reciprocal_axis_norms: Vec3
  diagonal: boolean
}

// Paired converters for a lattice, built once and reused across every site or frame. Raw
// matrices are exposed for scalar hot loops; reciprocal_axis_norms[i] = |b_i| bounds how far a
// Cartesian radius reaches along fractional axis i.
export type LatticeConverters = LatticeBasis & {
  // Basis the minimum-image search under `pbc` runs in (see min_image_search_basis), built on
  // first use per periodicity
  search_basis: (pbc: Pbc) => LatticeBasis
  cart_to_frac: (cart: Vec3) => Vec3
  frac_to_cart: (frac: Vec3) => Vec3
}

const lattice_basis = (lattice: Matrix3x3): LatticeBasis => {
  const reciprocal = reciprocal_lattice(lattice)
  const reciprocal_axis_norms = reciprocal.map((row) => Math.hypot(...row)) as Vec3
  const diagonal = lattice.every((row, row_idx) => {
    const tol = 1e-12 * Math.hypot(...row)
    return row.every((val, col_idx) => col_idx === row_idx || Math.abs(val) <= tol)
  })
  return { lattice, reciprocal, reciprocal_axis_norms, diagonal }
}

// Images only shift along periodic rows, so any basis whose periodic rows span the same lattice
// gives the same minimum image: Gauss-reduce the periodic rows and replace each non-periodic row
// by its component orthogonal to them. That keeps the candidate box small for sheared slabs
// ([[3,0,0],[200,3,0],[0,0,30]] with z open otherwise tested 303756 candidates and threw).
function min_image_search_basis(lattice: Matrix3x3, pbc: Pbc): Matrix3x3 {
  const periodic = [0, 1, 2].filter((axis) => pbc[axis])
  const basis = reduce_basis(lattice, periodic)
  if (periodic.length === 0 || periodic.length === 3) return basis
  // project out the periodic row, or keep only the component along two rows' normal. Already
  // orthogonal rows stay bit-identical so orthogonal boxes keep the diagonal fast path.
  const [first, second] = periodic.map((axis) => basis[axis])
  const normal = second ? cross_3d(first, second) : undefined
  for (const axis of [0, 1, 2]) {
    const row = basis[axis]
    if (pbc[axis] || periodic.every((periodic_axis) => dot(row, basis[periodic_axis]) === 0))
      continue
    basis[axis] = normal
      ? scale(normal, dot(row, normal) / dot(normal, normal))
      : subtract(row, scale(first, dot(row, first) / dot(first, first)))
  }
  return basis
}

export const create_lattice_converters = (lattice: Matrix3x3): LatticeConverters => {
  const basis = lattice_basis(lattice)
  // indexed by the pbc bit mask: per-pair callers must not rebuild a basis each call
  const search_bases: (LatticeBasis | undefined)[] = []
  return {
    ...basis,
    search_basis: (pbc: Pbc): LatticeBasis => {
      const mask = (pbc[0] ? 1 : 0) | (pbc[1] ? 2 : 0) | (pbc[2] ? 4 : 0)
      return (search_bases[mask] ??= lattice_basis(min_image_search_basis(lattice, pbc)))
    },
    cart_to_frac: (cart: Vec3): Vec3 => mul_3x3_vec3(basis.reciprocal, cart),
    frac_to_cart: create_frac_to_cart(lattice),
  }
}

// Convert unit cell parameters to lattice matrix (crystallographic convention)
export function cell_to_lattice_matrix(
  len_a: number,
  len_b: number,
  len_c: number,
  alpha: number,
  beta: number,
  gamma: number,
): Matrix3x3 {
  // built only for the error messages: parsers call this once per frame or file
  const cell_desc = () =>
    `a=${len_a} b=${len_b} c=${len_c} alpha=${alpha} beta=${beta} gamma=${gamma}`
  // NaN, negative lengths and angles outside [0°, 180°] would silently corrupt coordinates.
  // Zero lengths and 0°/180° stay valid: compute_lattice_params reports 2D/slab cells that way.
  if (
    ![len_a, len_b, len_c].every((len) => len >= 0 && Number.isFinite(len)) ||
    ![alpha, beta, gamma].every((angle) => angle >= 0 && angle <= 180)
  ) {
    throw new Error(
      `Cell parameters need finite non-negative lengths and angles in [0°, 180°] (${cell_desc()})`,
    )
  }
  // Exact right angles (Math.cos(π/2) is 6.1e-17): orthogonal cells must stay exactly diagonal
  // to hit the 2.4x faster diagonal path of min_image_displacement_into
  const cos_deg = (angle: number): number => (angle === 90 ? 0 : Math.cos(angle * DEG_TO_RAD))
  const cos_alpha = cos_deg(alpha)
  const cos_beta = cos_deg(beta)
  const cos_gamma = cos_deg(gamma)
  const sin_gamma = gamma === 90 ? 1 : Math.sin(gamma * DEG_TO_RAD)

  // Triclinic volume factor. A negative radicand or sin_gamma = 0 would make every coordinate
  // NaN. sin_gamma is checked first (with a tolerance: Math.sin(Math.PI) is 1.22e-16) since at
  // 180° the radicand is also negative and "collinear" is the more actionable diagnosis.
  const radicand =
    1 - cos_alpha ** 2 - cos_beta ** 2 - cos_gamma ** 2 + 2 * cos_alpha * cos_beta * cos_gamma
  if (Math.abs(sin_gamma) < 1e-12) {
    throw new Error(
      `Cell has gamma=${gamma}° (${cell_desc()}), making the a and b axes collinear and the ` +
        `cell degenerate. Lattice vectors are undefined.`,
    )
  }
  if (radicand < 0) {
    throw new Error(
      `Cell angles do not describe a realizable lattice (${cell_desc()}): the triclinic ` +
        `volume factor 1 - cos²α - cos²β - cos²γ + 2cosαcosβcosγ is ${radicand}, which ` +
        `must be >= 0. Check for a mistyped angle.`,
    )
  }
  const vol_factor = Math.sqrt(radicand)

  // Standard crystallographic lattice vectors
  const c_x = len_c * cos_beta
  const c_y = (len_c * (cos_alpha - cos_beta * cos_gamma)) / sin_gamma
  const c_z = (len_c * vol_factor) / sin_gamma
  return [
    [len_a, 0, 0],
    [len_b * cos_gamma, len_b * sin_gamma, 0],
    [c_x, c_y, c_z],
  ]
}

// Greatest common divisor of two integers, taken on absolute values. gcd(0, 0) = 0.
export function gcd(val_a: number, val_b: number): number {
  if (!Number.isSafeInteger(val_a) || !Number.isSafeInteger(val_b)) {
    throw new TypeError(`gcd requires safe integers, got (${val_a}, ${val_b})`)
  }
  let [left, right] = [Math.abs(val_a), Math.abs(val_b)]
  while (right !== 0) [left, right] = [right, left % right]
  return left
}

// n-ary gcd. Empty input gives 0, gcd's identity element (consistent with gcd(0, 0)).
export const gcd_all = (values: number[]): number =>
  values.reduce((acc, val) => gcd(acc, val), 0)

// Smallest equivalent integer triple, e.g. (2,2,0) → (1,1,0); (0,0,0) is returned unchanged.
// Signs are kept: (h,k,l) and (-h,-k,-l) are opposite surfaces.
export function reduce_miller_indices(hkl: Vec3): Vec3 {
  const divisor = gcd_all(hkl)
  if (divisor === 0) return [hkl[0], hkl[1], hkl[2]]
  return [hkl[0] / divisor, hkl[1] / divisor, hkl[2] / divisor]
}

// Euclid/Lagrange reduction converge in a few steps; the cap fails loudly instead of hanging
const MAX_REDUCTION_STEPS = 64

// Unimodular integer U with U · vec = (1, 0, 0) for a primitive integer `vec`: row 0 is a dual
// d · vec = 1, rows 1, 2 the Lagrange-Gauss-reduced basis of {n ∈ ℤ³ : n · vec = 0} with lengths
// measured through `embed` (e.g. frac → Cartesian). Extended Euclid: every row operation that
// shrinks the working copy of vec is mirrored on U, so det U = ±1 throughout.
export function unimodular_completion(
  vec: Vec3,
  embed: (int_vec: Vec3) => Vec3 = (int_vec) => int_vec,
): Matrix3x3 {
  const working: Vec3 = [...vec]
  const rows = IDENTITY_3X3.map((row) => [...row]) as Matrix3x3
  // Repeatedly reduce every entry modulo the smallest non-zero one until one entry is left.
  // Scalar loops: symmetry classification runs this for every distinct rotation matrix.
  for (let step = 0; step < MAX_REDUCTION_STEPS; step++) {
    let [pivot, n_non_zero] = [-1, 0]
    for (let axis = 0; axis < 3; axis++) {
      if (working[axis] === 0) continue
      n_non_zero++
      if (pivot === -1 || Math.abs(working[axis]) < Math.abs(working[pivot])) pivot = axis
    }
    if (n_non_zero <= 1) break
    for (let axis = 0; axis < 3; axis++) {
      if (axis === pivot || working[axis] === 0) continue
      const quotient = Math.trunc(working[axis] / working[pivot])
      working[axis] -= quotient * working[pivot]
      for (let col = 0; col < 3; col++) rows[axis][col] -= quotient * rows[pivot][col]
    }
  }
  const pivot = working.findIndex((val) => val !== 0)
  if (pivot === -1 || Math.abs(working[pivot]) !== 1) {
    throw new Error(
      `Expected a primitive integer vector, got ${JSON.stringify(vec)} (Euclid ended at ${JSON.stringify(working)})`,
    )
  }
  if (working[pivot] < 0) rows[pivot] = scale(rows[pivot], -1)
  let [short, long] = rows.filter((_, axis) => axis !== pivot)
  // Hexagonal cells put dot/norm on a ±1/2 tie that float error splits, swinging `long` between
  // ±short until the step cap, so near-ties snap to the half-integer and equal lengths don't
  // swap. 1e-9 >> ~1e-15 dot error, yet exact integer inputs (norms < 5e8) stay bit-identical.
  const tie_eps = 1e-9
  for (let step = 0; step < MAX_REDUCTION_STEPS; step++) {
    const [cart_short, cart_long] = [embed(short), embed(long)]
    const norm_short = dot(cart_short, cart_short)
    if (dot(cart_long, cart_long) < norm_short * (1 - tie_eps)) {
      ;[short, long] = [long, short]
      continue
    }
    const twice_ratio = (2 * dot(cart_short, cart_long)) / norm_short
    const near_tie = Math.abs(twice_ratio - Math.round(twice_ratio)) <= 2 * tie_eps
    const factor = Math.round((near_tie ? Math.round(twice_ratio) : twice_ratio) / 2)
    if (factor === 0) return [rows[pivot], short, long]
    long = subtract(long, scale(short, factor))
  }
  throw new Error(
    `Basis reduction did not converge in ${MAX_REDUCTION_STEPS} steps for ${vec}`,
  )
}

// Miller indices that pick out a plane: three safe integers, not all zero. Not gcd-reduced
// here: (222) is a valid half-spacing stack for lattice planes.
export function validate_miller_indices(hkl: Vec3): void {
  if (hkl?.length !== 3) {
    throw new Error(`Miller indices must be 3 numbers, got ${JSON.stringify(hkl)}`)
  }
  const non_integer = hkl.filter((val) => !Number.isSafeInteger(val))
  if (non_integer.length > 0) {
    throw new Error(
      `Miller indices must be integers, got ${JSON.stringify(non_integer)} in ${JSON.stringify(hkl)}`,
    )
  }
  if (hkl.every((val) => val === 0)) {
    throw new Error(`Miller indices (0, 0, 0) do not define a plane`)
  }
}

// Normal of the (hkl) planes of a row-vector lattice A: the reciprocal vector
// G = h·b1 + k·b2 + l·b3, which with the rows b_i of transpose(inv(A)) is inv(A) · hkl. Not
// normalized: |G| = 1 / d_hkl.
export const miller_plane_normal = (lattice: Matrix3x3, hkl: Vec3): Vec3 =>
  dot(inverse_3x3(lattice), hkl)

// === Descriptive statistics ===
// Plain loops, not reduce: these run over per-frame trajectory series and box-plot samples.

// Keep input order for density estimates and collect the extent during filtering.
export function finite_samples(samples: Iterable<number>, positive_only = false) {
  const values: number[] = []
  let min = Infinity
  let max = -Infinity
  for (const value of samples) {
    if (!Number.isFinite(value) || (positive_only && value <= 0)) continue
    values.push(value)
    if (value < min) min = value
    if (value > max) max = value
  }
  return { values, min, max }
}

// Per-axis mean of points (their centroid), in the points' dimension
export function mean_point(points: readonly Vec3[]): Vec3
export function mean_point(points: readonly (readonly number[])[]): number[]
export function mean_point(points: readonly (readonly number[])[]): number[] {
  return points[0].map(
    (_, axis) => points.reduce((sum, point) => sum + point[axis], 0) / points.length,
  )
}

// Arithmetic mean; NaN for empty input (0/0), matching the mathematical convention
export function mean(values: readonly number[]): number {
  let sum = 0
  for (const value of values) sum += value
  return sum / values.length
}

// Sample standard deviation (n - 1 denominator); 0 for fewer than two values.
export function sample_std(values: readonly number[]): number {
  const n_vals = values.length
  if (n_vals < 2) return 0
  const avg = mean(values)
  let variance_sum = 0
  for (const value of values) {
    const delta = value - avg
    variance_sum += delta * delta
  }
  return Math.sqrt(variance_sum / (n_vals - 1))
}

// Median without mutating the input; NaN for empty input.
export function median(values: readonly number[]): number {
  if (values.length === 0) return NaN
  return quantile_unordered([...values], 0.5)
}

// Both statistics reuse the caller's scratch array. The second median leaves it
// holding the absolute deviations in partition order.
export function median_and_mad(scratch: number[]): [median: number, mad: number] {
  if (!scratch.length) return [NaN, NaN]
  const center = quantile_unordered(scratch, 0.5)
  for (let idx = 0; idx < scratch.length; idx++) scratch[idx] = Math.abs(scratch[idx] - center)
  return [center, quantile_unordered(scratch, 0.5)]
}

// Interquartile range of a nonempty sample, permuted in place.
export const iqr_unordered = (scratch: number[]): number =>
  quantile_unordered(scratch, 0.75) - quantile_unordered(scratch, 0.25)

// Population std / |mean|, scale-free (Infinity for a varying zero-mean series): a bare-std
// fallback under |mean| 1e-10 scored [1e-11, 2e-11, 3e-11] 8e-12, hiding it as constant
export function get_coefficient_of_variation(values: number[]): number {
  if (values.length <= 1) return 0
  const avg = mean(values)
  const variance = values.reduce((sum, val) => sum + (val - avg) ** 2, 0) / values.length
  return variance === 0 ? 0 : Math.sqrt(variance) / Math.abs(avg)
}

// Compute 4x4 determinant (used for 4D barycentric coordinates)
function det_4x4(matrix: Matrix4x4): number {
  const [row_a, row_b, row_c, row_d] = matrix
  return (
    row_a[0] *
      (row_b[1] * (row_c[2] * row_d[3] - row_c[3] * row_d[2]) -
        row_b[2] * (row_c[1] * row_d[3] - row_c[3] * row_d[1]) +
        row_b[3] * (row_c[1] * row_d[2] - row_c[2] * row_d[1])) -
    row_a[1] *
      (row_b[0] * (row_c[2] * row_d[3] - row_c[3] * row_d[2]) -
        row_b[2] * (row_c[0] * row_d[3] - row_c[3] * row_d[0]) +
        row_b[3] * (row_c[0] * row_d[2] - row_c[2] * row_d[0])) +
    row_a[2] *
      (row_b[0] * (row_c[1] * row_d[3] - row_c[3] * row_d[1]) -
        row_b[1] * (row_c[0] * row_d[3] - row_c[3] * row_d[0]) +
        row_b[3] * (row_c[0] * row_d[1] - row_c[1] * row_d[0])) -
    row_a[3] *
      (row_b[0] * (row_c[1] * row_d[2] - row_c[2] * row_d[1]) -
        row_b[1] * (row_c[0] * row_d[2] - row_c[2] * row_d[0]) +
        row_b[2] * (row_c[0] * row_d[1] - row_c[1] * row_d[0]))
  )
}

// LU decomposition with partial pivoting on a copy: L below the diagonal, U on and above it,
// `perm` the row order, `n_swaps` its parity. Pivots are chosen and judged relative to their
// original row's norm (scaled partial pivoting), like invert_3x3's row-norm test: null when no
// candidate exceeds EPS of its row norm. A global-max floor rejected well-posed
// diag(1e-20, 1, 1, 1).
const lu_decompose = (
  matrix: number[][],
): { lu: number[][]; perm: number[]; n_swaps: number } | null => {
  const size = matrix.length
  const lu_matrix = matrix.map((row) => [...row])
  const perm = Array.from({ length: size }, (_, idx) => idx)
  const row_norms = matrix.map((row) => Math.hypot(...row))
  let n_swaps = 0

  for (let col = 0; col < size; col++) {
    let [max_row, max_ratio] = [col, -1]
    for (let row = col; row < size; row++) {
      const ratio = Math.abs(lu_matrix[row][col]) / row_norms[perm[row]]
      if (ratio > max_ratio) [max_ratio, max_row] = [ratio, row]
    }
    // `!(x > EPS)` so NaN entries (and zero rows, 0/0) count as singular too
    if (!(max_ratio > EPS)) return null

    if (max_row !== col) {
      ;[lu_matrix[col], lu_matrix[max_row]] = [lu_matrix[max_row], lu_matrix[col]]
      ;[perm[col], perm[max_row]] = [perm[max_row], perm[col]]
      n_swaps++
    }

    // Eliminate below pivot
    const pivot = lu_matrix[col][col]
    for (let row = col + 1; row < size; row++) {
      const factor = lu_matrix[row][col] / pivot
      lu_matrix[row][col] = factor
      for (let inner = col + 1; inner < size; inner++) {
        lu_matrix[row][inner] -= factor * lu_matrix[col][inner]
      }
    }
  }
  return { lu: lu_matrix, perm, n_swaps }
}

// NxN determinant: closed forms up to 4x4, else LU with partial pivoting (0 when singular)
export function det_nxn(matrix: number[][]): number {
  const mat_size = matrix.length
  if (mat_size === 0) return 1
  if (!matrix.every((row) => row.length === mat_size)) {
    throw new Error(`det_nxn requires a square matrix`)
  }
  if (mat_size === 1) return matrix[0][0]
  if (mat_size === 2) return matrix[0][0] * matrix[1][1] - matrix[0][1] * matrix[1][0]
  if (mat_size === 3) return det_3x3(matrix as Matrix3x3)
  if (mat_size === 4) return det_4x4(matrix as Matrix4x4)

  const decomposed = lu_decompose(matrix)
  if (!decomposed) return 0
  // Determinant is product of diagonal elements × (-1)^swaps
  let det = decomposed.n_swaps % 2 === 0 ? 1 : -1
  for (let idx = 0; idx < mat_size; idx++) det *= decomposed.lu[idx][idx]
  return det
}

// 3D cross product. ArrayLike so typed-array subarrays from flat position buffers work.
export const cross_3d = (vec1: ArrayLike<number>, vec2: ArrayLike<number>): Vec3 => [
  vec1[1] * vec2[2] - vec1[2] * vec2[1],
  vec1[2] * vec2[0] - vec1[0] * vec2[2],
  vec1[0] * vec2[1] - vec1[1] * vec2[0],
]

// Perpendicular distance between opposite cell faces per axis (volume / face area), the right
// denominator for fractional reach in oblique cells. Zero-volume cells → Infinity.
export function cell_heights(matrix: Matrix3x3): Vec3 {
  const [a_vec, b_vec, c_vec] = matrix
  const cross_bc = cross_3d(b_vec, c_vec)
  const volume = Math.abs(dot(a_vec, cross_bc))
  if (volume === 0) return [Infinity, Infinity, Infinity]
  // height along axis k = volume / area of the face spanned by the OTHER two vectors
  const height_a = volume / Math.hypot(...cross_bc) // face b×c ⟂ a
  const height_b = volume / Math.hypot(...cross_3d(a_vec, c_vec)) // face a×c ⟂ b
  const height_c = volume / Math.hypot(...cross_3d(a_vec, b_vec)) // face a×b ⟂ c
  return [height_a, height_b, height_c]
}

// `dist` Å of real-space reach as a fractional pad per axis (via cell heights,
// correct for oblique cells). Degenerate cells → 0 (no images).
export const frac_cutoff_per_axis = (matrix: Matrix3x3, dist: number): Vec3 =>
  cell_heights(matrix).map((height) => dist / height) as Vec3

// Scalar linear interpolation
export const lerp = (start: number, end: number, fraction: number): number =>
  start + fraction * (end - start)

// Vec3 linear interpolation
export const lerp_vec3 = (start: Vec3, end: Vec3, fraction: number): Vec3 => [
  start[0] + fraction * (end[0] - start[0]),
  start[1] + fraction * (end[1] - start[1]),
  start[2] + fraction * (end[2] - start[2]),
]

// Vec3 -> Vec3, number[] -> number[] (same length, mutable)
type Normalized<T extends readonly number[]> = { -readonly [K in keyof T]: number }

// Normalize a vector of any length to unit length; returns `fallback` (or zeros) when ~zero.
export function normalize_vec<T extends readonly number[]>(
  vec: T,
  fallback?: NoInfer<T>,
): Normalized<T> {
  let sum_sq = 0
  for (const coord of vec) sum_sq += coord * coord
  const len = Math.sqrt(sum_sq)
  // Vec3 fast path (see scale)
  if (len >= EPS && vec.length === 3 && Array.isArray(vec)) {
    return [vec[0] / len, vec[1] / len, vec[2] / len] as Normalized<T>
  }
  const unit = len < EPS ? (fallback ?? vec.map(() => 0)) : vec.map((coord) => coord / len)
  return unit as Normalized<T>
}

// Orthonormal basis of the plane perpendicular to a UNIT `normal` (Gram-Schmidt + cross
// product, so a non-unit normal yields a skewed, non-unit pair).
export function compute_in_plane_basis(normal: Vec3): [Vec3, Vec3] {
  const ref_vec: Vec3 = Math.abs(normal[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0]
  const u_raw = subtract(ref_vec, scale(normal, dot(normal, ref_vec)))
  const u_vec = normalize_vec(u_raw, [0, 1, 0])
  return [u_vec, cross_3d(normal, u_vec)]
}

// === Plane sections ===

// The 12 edges of the unit cube [0,1]³: each corner (bit 0 of its index sets x, bit 1 y, bit 2
// z) joins, along each of its zero coordinates, the corner with that coordinate set to 1
export const UNIT_CUBE_EDGES: readonly (readonly [Vec3, Vec3])[] = Array.from(
  { length: 8 },
  (_, idx): Vec3 => [idx & 1, (idx >> 1) & 1, (idx >> 2) & 1],
).flatMap((corner) =>
  corner.flatMap((val, dim) =>
    val === 0 ? [[corner, corner.with(dim, 1) as Vec3] as const] : [],
  ),
)

// Corners of the convex polygon where the plane normal·x = offset (normal need not be unit)
// cuts a convex polyhedron given by its edges, counter-clockwise about `normal`. Empty when the
// plane misses it or only touches a vertex or an edge. Endpoints with |normal·x − offset| <
// plane_tol lie on the plane; corners closer than merge_tol merge.
export function plane_polyhedron_section(
  edges: readonly (readonly Vec3[])[],
  normal: Vec3,
  offset: number,
  {
    plane_tol = 1e-9 * Math.max(1, Math.abs(offset)),
    merge_tol = 1e-7,
  }: { plane_tol?: number; merge_tol?: number } = {},
): Vec3[] {
  const corners: Vec3[] = []
  const push_unique = (point: Vec3) => {
    if (!corners.some((corner) => euclidean_dist(corner, point) < merge_tol)) {
      corners.push(point)
    }
  }
  for (const [start, end] of edges) {
    const start_dist = dot(normal, start) - offset
    const end_dist = dot(normal, end) - offset
    const start_on = Math.abs(start_dist) < plane_tol
    const end_on = Math.abs(end_dist) < plane_tol
    if (start_on) push_unique(start)
    if (end_on) push_unique(end)
    // An edge with an endpoint on the plane contributes only that endpoint: its crossing
    // could land just beyond merge_tol of it (edges nearly parallel to the plane) and add a
    // near-duplicate sliver corner
    if (!start_on && !end_on && start_dist * end_dist < 0) {
      push_unique(lerp_vec3(start, end, start_dist / (start_dist - end_dist)))
    }
  }
  if (corners.length < 3) return []
  const [axis_u, axis_v] = compute_in_plane_basis(normalize_vec(normal))
  const center = scale(add(...corners), 1 / corners.length)
  const angle = (point: Vec3) => {
    const rel = subtract(point, center)
    return Math.atan2(dot(rel, axis_v), dot(rel, axis_u))
  }
  return corners.toSorted((first, second) => angle(first) - angle(second))
}

// Merge coplanar adjacent triangles in a flat non-indexed position array (9 floats per
// triangle): union-find groups them, then each group is fan-triangulated to drop diagonals.
export function merge_coplanar_triangles(
  positions: Float32Array,
  tolerance = 1e-4,
): Float32Array {
  const n_triangles = Math.floor(positions.length / 9)
  if (n_triangles === 0) return new Float32Array(positions)

  // === Step 1: Extract triangles and compute plane for each ===
  type TriPlane = {
    verts: [Vec3, Vec3, Vec3]
    normal: Vec3
    plane_d: number
    degenerate: boolean
    // whether canonicalizing `normal` negated it, i.e. the face's real outward normal is -normal
    canon_flipped: boolean
  }
  const tri_planes: TriPlane[] = []
  for (let tri_idx = 0; tri_idx < n_triangles; tri_idx++) {
    const base = tri_idx * 9
    const vert_a: Vec3 = [positions[base], positions[base + 1], positions[base + 2]]
    const vert_b: Vec3 = [positions[base + 3], positions[base + 4], positions[base + 5]]
    const vert_c: Vec3 = [positions[base + 6], positions[base + 7], positions[base + 8]]
    const verts: [Vec3, Vec3, Vec3] = [vert_a, vert_b, vert_c]
    const raw_normal = cross_3d(subtract(vert_b, vert_a), subtract(vert_c, vert_a))
    const len = Math.hypot(raw_normal[0], raw_normal[1], raw_normal[2])
    if (len < tolerance) {
      // oxfmt-ignore
      tri_planes.push({ verts, normal: [0, 0, 0], plane_d: 0, degenerate: true, canon_flipped: false })
      continue
    }
    // Normalize and canonicalize: first non-zero component must be positive
    let normal: Vec3 = [raw_normal[0] / len, raw_normal[1] / len, raw_normal[2] / len]
    const CANON_EPS = 1e-12
    const first_nonzero =
      Math.abs(normal[0]) > CANON_EPS
        ? normal[0]
        : Math.abs(normal[1]) > CANON_EPS
          ? normal[1]
          : normal[2]
    const canon_flipped = first_nonzero < 0
    if (canon_flipped) normal = [-normal[0], -normal[1], -normal[2]]
    const plane_d = dot(normal, vert_a)
    tri_planes.push({ verts, normal, plane_d, degenerate: false, canon_flipped })
  }

  // === Step 2: Build adjacency via edge hash map ===
  // Quantize vertex to integer grid for hashing (only used for equality, not coords)
  const vert_key = (vert: Vec3): string =>
    vert.map((coord) => Math.round(coord / tolerance)).join(`,`)
  const edge_key = (vert_a: Vec3, vert_b: Vec3): string => {
    const key_a = vert_key(vert_a)
    const key_b = vert_key(vert_b)
    return key_a < key_b ? `${key_a}|${key_b}` : `${key_b}|${key_a}`
  }
  // Map edge -> list of triangle indices sharing that edge
  const edge_to_tris = new Map<string, number[]>()
  for (let tri_idx = 0; tri_idx < n_triangles; tri_idx++) {
    const { verts, degenerate } = tri_planes[tri_idx]
    if (degenerate) continue
    const edges = [
      edge_key(verts[0], verts[1]),
      edge_key(verts[1], verts[2]),
      edge_key(verts[0], verts[2]),
    ]
    for (const edge of edges) {
      const existing = edge_to_tris.get(edge)
      if (existing) existing.push(tri_idx)
      else edge_to_tris.set(edge, [tri_idx])
    }
  }

  // === Step 3: Union-Find grouping of coplanar adjacent triangles ===
  const parent = new Int32Array(n_triangles)
  const rank = new Int32Array(n_triangles)
  for (let idx = 0; idx < n_triangles; idx++) parent[idx] = idx
  const find = (start: number): number => {
    let node = start
    while (parent[node] !== node) {
      parent[node] = parent[parent[node]] // path compression
      node = parent[node]
    }
    return node
  }
  const union = (idx_a: number, idx_b: number): void => {
    const root_a = find(idx_a)
    const root_b = find(idx_b)
    if (root_a === root_b) return
    if (rank[root_a] < rank[root_b]) parent[root_a] = root_b
    else if (rank[root_a] > rank[root_b]) parent[root_b] = root_a
    else {
      parent[root_b] = root_a
      rank[root_a]++
    }
  }
  for (const tri_list of edge_to_tris.values()) {
    if (tri_list.length !== 2) continue
    const [idx_a, idx_b] = tri_list
    const plane_a = tri_planes[idx_a]
    const plane_b = tri_planes[idx_b]
    // Check coplanarity: same canonical normal direction AND same plane distance
    if (Math.abs(dot(plane_a.normal, plane_b.normal)) < 1 - tolerance) continue
    if (Math.abs(plane_a.plane_d - plane_b.plane_d) > tolerance) continue
    union(idx_a, idx_b)
  }

  // === Step 4: Collect groups ===
  const groups = Map.groupBy(Array(n_triangles).keys(), find)

  // === Step 5: Merge each group and re-triangulate ===
  const output: number[] = []
  const emit_tri = (vert_a: Vec3, vert_b: Vec3, vert_c: Vec3): void => {
    output.push(...vert_a, ...vert_b, ...vert_c)
  }
  const emit_original = (members: number[]): void => {
    for (const tri_idx of members) emit_tri(...tri_planes[tri_idx].verts)
  }
  const tri_area = (vert_a: Vec3, vert_b: Vec3, vert_c: Vec3): number =>
    0.5 * Math.hypot(...cross_3d(subtract(vert_b, vert_a), subtract(vert_c, vert_a)))
  for (const members of groups.values()) {
    if (members.length === 1) {
      emit_original(members)
      continue
    }

    const { normal } = tri_planes[members[0]]
    // Collect all unique vertices from the group
    const seen_keys = new Map<string, Vec3>()
    for (const tri_idx of members) {
      for (const vert of tri_planes[tri_idx].verts) {
        const key = vert_key(vert)
        if (!seen_keys.has(key)) seen_keys.set(key, vert)
      }
    }
    const unique_verts = [...seen_keys.values()]
    if (unique_verts.length < 3) {
      emit_original(members)
      continue
    }

    // Project to 2D using in-plane basis
    const [u_vec, v_vec] = compute_in_plane_basis(normal)
    const pts_2d = unique_verts.map((vertex): Vec2 => [dot(u_vec, vertex), dot(v_vec, vertex)])

    const hull = convex_hull_2d(pts_2d)
    if (hull.length < 3) {
      emit_original(members)
      continue
    }

    // Map 2D hull vertices back to nearest 3D vertex
    const hull_3d: Vec3[] = hull.map((point) => {
      let best_dist = Infinity
      let best_idx = 0
      for (let idx = 0; idx < pts_2d.length; idx++) {
        const dist = (pts_2d[idx][0] - point[0]) ** 2 + (pts_2d[idx][1] - point[1]) ** 2
        if (dist < best_dist) {
          best_dist = dist
          best_idx = idx
        }
      }
      return unique_verts[best_idx]
    })

    // Convex hull fills notches of concave patches, inventing area — keep originals then
    let group_area = 0
    let fan_area = 0
    for (const tri_idx of members) group_area += tri_area(...tri_planes[tri_idx].verts)
    for (let idx = 1; idx < hull_3d.length - 1; idx++) {
      fan_area += tri_area(hull_3d[0], hull_3d[idx], hull_3d[idx + 1])
    }
    if (Math.abs(fan_area - group_area) > Math.max(group_area, 1e-12) * 1e-6) {
      emit_original(members)
      continue
    }

    // Fan-triangulate from hull vertex 0, reversed when canonicalization flipped the normal:
    // the hull winds CCW about the canonical normal, so those fans would otherwise face inward.
    const reverse = tri_planes[members[0]].canon_flipped
    for (let idx = 1; idx < hull_3d.length - 1; idx++) {
      if (reverse) emit_tri(hull_3d[0], hull_3d[idx + 1], hull_3d[idx])
      else emit_tri(hull_3d[0], hull_3d[idx], hull_3d[idx + 1])
    }
  }

  return new Float32Array(output)
}

// === 2D geometry ===

// Whether point (x, y) is inside the polygon (ray casting)
export function point_in_polygon(
  point_x: number,
  point_y: number,
  vertices: readonly Vec2[],
): boolean {
  if (vertices.length < 3) return false
  let [inside, prev_idx] = [false, vertices.length - 1]

  for (let idx = 0; idx < vertices.length; idx++) {
    const [x_i, y_i] = vertices[idx]
    const [x_j, y_j] = vertices[prev_idx]

    // Check if horizontal ray from point crosses this edge
    if (y_i !== y_j && y_i > point_y !== y_j > point_y) {
      const x_intersect = ((x_j - x_i) * (point_y - y_i)) / (y_j - y_i) + x_i
      if (point_x < x_intersect) inside = !inside
    }
    prev_idx = idx
  }

  return inside
}

// Compute axis-aligned bounding box of 2D vertices
export function compute_bounding_box_2d(vertices: readonly Vec2[]): {
  min: Vec2
  max: Vec2
  width: number
  height: number
} {
  if (vertices.length === 0) {
    return { min: [0, 0], max: [0, 0], width: 0, height: 0 }
  }

  let [min_x, min_y] = vertices[0]
  let [max_x, max_y] = vertices[0]

  for (const [coord_x, coord_y] of vertices) {
    if (coord_x < min_x) min_x = coord_x
    if (coord_x > max_x) max_x = coord_x
    if (coord_y < min_y) min_y = coord_y
    if (coord_y > max_y) max_y = coord_y
  }

  const width = max_x - min_x
  const height = max_y - min_y
  return { min: [min_x, min_y], max: [max_x, max_y], width, height }
}

// Polygon centroid via the shoelace formula; vertex average for < 3 vertices or zero area
// relative to the bounding box (an absolute cutoff misjudged polygons under 1e-5 wide)
export function polygon_centroid(vertices: readonly Vec2[]): Vec2 {
  if (vertices.length === 0) return [0, 0]
  const vertex_average = (): Vec2 => [
    vertices.reduce((acc, [coord_x]) => acc + coord_x, 0) / vertices.length,
    vertices.reduce((acc, [, coord_y]) => acc + coord_y, 0) / vertices.length,
  ]
  if (vertices.length < 3) return vertex_average()
  const [origin_x, origin_y] = vertices[0]
  let [twice_area, moment_x, moment_y] = [0, 0, 0]
  // Triangle fan about the first vertex. Local coordinates keep the products on the scale
  // of the polygon even when the diagram's axes have a large offset.
  for (let idx = 1; idx + 1 < vertices.length; idx++) {
    const [left, right] = [vertices[idx], vertices[idx + 1]]
    const cross = cross_2d(vertices[0], left, right)
    twice_area += cross
    moment_x += (left[0] - origin_x + (right[0] - origin_x)) * cross
    moment_y += (left[1] - origin_y + (right[1] - origin_y)) * cross
  }
  const { width, height } = compute_bounding_box_2d(vertices)
  if (Math.abs(twice_area) / 2 <= EPS * width * height) return vertex_average()
  return [origin_x + moment_x / (3 * twice_area), origin_y + moment_y / (3 * twice_area)]
}

// Signed polygon area via the shoelace formula, positive for counter-clockwise vertices
export function polygon_signed_area(vertices: readonly Vec2[]): number {
  let area = 0
  for (let idx = 1; idx + 1 < vertices.length; idx++) {
    area += cross_2d(vertices[0], vertices[idx], vertices[idx + 1])
  }
  return area / 2
}

// Extent of a polygon along the horizontal (axis 0) or vertical (axis 1) line through
// `point`: the inside interval holding it, else the widest one. null when the line misses.
function polygon_span(vertices: readonly Vec2[], point: Vec2, axis: 0 | 1): Vec2 | null {
  const other = 1 - axis
  const crossings: number[] = []
  vertices.forEach((from, idx) => {
    const to = vertices[(idx + 1) % vertices.length]
    if (from[other] > point[other] !== to[other] > point[other]) {
      const frac = (point[other] - from[other]) / (to[other] - from[other])
      crossings.push(from[axis] + frac * (to[axis] - from[axis]))
    }
  })
  crossings.sort((val_a, val_b) => val_a - val_b)
  let widest: Vec2 | null = null
  for (let idx = 0; idx + 1 < crossings.length; idx += 2) {
    const span: Vec2 = [crossings[idx], crossings[idx + 1]]
    if (span[0] <= point[axis] && point[axis] <= span[1]) return span
    if (!widest || span[1] - span[0] > widest[1] - widest[0]) widest = span
  }
  return widest
}

// Label point inside a polygon: middle of the horizontal span through its centroid (see
// polygon_span), with the width and height of what fits centered on it along either axis. null
// if degenerate.
export function polygon_label_point(
  vertices: readonly Vec2[],
): { at: Vec2; width: number; height: number } | null {
  if (vertices.length < 3) return null
  const { width: box_w, height: box_h } = compute_bounding_box_2d(vertices)
  if (Math.abs(polygon_signed_area(vertices)) <= EPS * box_w * box_h) return null
  const centroid = polygon_centroid(vertices)
  const row = polygon_span(vertices, centroid, 0)
  if (!row) return null
  const at: Vec2 = [(row[0] + row[1]) / 2, centroid[1]]
  const col = polygon_span(vertices, at, 1)
  const height = col ? 2 * Math.min(at[1] - col[0], col[1] - at[1]) : 0
  return { at, width: row[1] - row[0], height }
}

// Solve `coefficients · x = rhs` (Cramer for 2x2, inverse for 3x3, else LU with partial
// pivoting). null when singular relative to the coefficient scale, or for any non-finite
// input (Cramer and LU would otherwise return all-NaN "solutions").
export function solve_linear_system(
  coefficients: number[][], // NxN coefficient matrix
  rhs: number[], // N-element right-hand side
): number[] | null {
  const size = coefficients.length
  if (
    size === 0 ||
    rhs.length !== size ||
    !rhs.every(Number.isFinite) ||
    !coefficients.every((row) => row.length === size && row.every(Number.isFinite))
  ) {
    return null
  }

  // 2x2 fast path via Cramer's rule
  if (size === 2) {
    const [[m00, m01], [m10, m11]] = coefficients
    const det = m00 * m11 - m01 * m10
    if (Math.abs(det) <= EPS * Math.hypot(m00, m01) * Math.hypot(m10, m11)) return null
    return [(rhs[0] * m11 - rhs[1] * m01) / det, (m00 * rhs[1] - m10 * rhs[0]) / det]
  }

  // 3x3 fast path via matrix inverse
  if (size === 3) {
    const inverse = invert_3x3(coefficients as Matrix3x3)
    return inverse && mul_3x3_vec3(inverse, rhs as Vec3)
  }

  // General NxN: LU decomposition with partial pivoting + forward/back substitution
  const decomposed = lu_decompose(coefficients)
  if (!decomposed) return null
  const { lu: lu_matrix, perm } = decomposed

  // Apply permutation to rhs, then forward substitution (L y = P rhs)
  const solution = perm.map((idx) => rhs[idx])
  for (let row = 1; row < size; row++) {
    for (let col = 0; col < row; col++) {
      solution[row] -= lu_matrix[row][col] * solution[col]
    }
  }

  // Back substitution (U x = y), in place
  for (let row = size - 1; row >= 0; row--) {
    for (let col = row + 1; col < size; col++) {
      solution[row] -= lu_matrix[row][col] * solution[col]
    }
    solution[row] /= lu_matrix[row][row]
  }

  return solution
}

const cross_2d = (origin: Vec2, point_a: Vec2, point_b: Vec2): number =>
  (point_a[0] - origin[0]) * (point_b[1] - origin[1]) -
  (point_a[1] - origin[1]) * (point_b[0] - origin[0])

// One half of Andrew's monotone chain over items pre-sorted by their point's x, then y: the
// lower chain, or the upper one for reversed input. A middle item leaves unless the turn is
// strictly convex (cross > tolerance), so collinear points are dropped.
export function monotone_chain<T>(
  sorted: readonly T[],
  point_of: (item: T) => Vec2,
  tolerance = 0,
): T[] {
  const chain: T[] = []
  for (const item of sorted) {
    while (
      chain.length >= 2 &&
      cross_2d(
        point_of(chain[chain.length - 2]),
        point_of(chain[chain.length - 1]),
        point_of(item),
      ) <= tolerance
    ) {
      chain.pop()
    }
    chain.push(item)
  }
  return chain
}

// 2D convex hull via Andrew's monotone chain, counter-clockwise
export function convex_hull_2d(points: Vec2[], tolerance = 0): Vec2[] {
  if (points.length < 3) return [...points]

  const sorted = points.toSorted((pt_a, pt_b) => pt_a[0] - pt_b[0] || pt_a[1] - pt_b[1])
  const as_point = (point: Vec2) => point
  const lower = monotone_chain(sorted, as_point, tolerance)
  const upper = monotone_chain(sorted.toReversed(), as_point, tolerance)

  // Remove last point of each half (it's the first point of the other)
  lower.pop()
  upper.pop()

  return [...lower, ...upper]
}

// Loop-based min/max — Math.min/max(...arr) throws RangeError past ~125k arguments, which
// is reachable for per-frame trajectory metadata and phase-diagram entry lists. Empty input
// yields the identity element (±Infinity), so callers needing a real value must length-check.
export const array_min = (values: Iterable<number>): number => array_extent(values)[0]

export const array_max = (values: Iterable<number>): number => array_extent(values)[1]

// Single pass for callers that need both ends. NaN never wins either comparison, so it is
// skipped rather than poisoning the result the way a values[0] seed would.
export function array_extent(values: Iterable<number>): Vec2 {
  let [min, max] = [Infinity, -Infinity]
  for (const value of values) {
    if (value < min) min = value
    if (value > max) max = value
  }
  return [min, max]
}

// Quantile + selection helpers. quickselect partially sorts in place, so quantile_unordered
// mutates its input. Unguarded: callers must ensure values.length > 0 and 0 <= p <= 1.
export function quickselect(values: number[], kth: number): number {
  let left = 0
  let right = values.length - 1
  while (left < right) {
    const pivot = values[(left + right) >>> 1]
    let scan_lo = left
    let scan_hi = right
    while (scan_lo <= scan_hi) {
      while (values[scan_lo] < pivot) scan_lo++
      while (values[scan_hi] > pivot) scan_hi--
      if (scan_lo <= scan_hi) {
        const tmp = values[scan_lo]
        values[scan_lo] = values[scan_hi]
        values[scan_hi] = tmp
        scan_lo++
        scan_hi--
      }
    }
    if (kth <= scan_hi) right = scan_hi
    else if (kth >= scan_lo) left = scan_lo
    else return values[kth]
  }
  return values[kth]
}

export function quantile_unordered(values: number[], point_value: number): number {
  const idx = (values.length - 1) * point_value
  const lower = Math.floor(idx)
  const upper = Math.ceil(idx)
  const lo_val = quickselect(values, lower)
  if (upper === lower) return lo_val
  const hi_val = quickselect(values, upper)
  const frac = idx - lower
  // Weighting both ends avoids overflowing hi - lo. For midpoints, add before halving
  // to preserve subnormals when the sum is finite; otherwise keep the weighted form.
  const sum = lo_val + hi_val
  return frac === 0.5 && Number.isFinite(sum) ? sum / 2 : lo_val * (1 - frac) + hi_val * frac
}

// === Linear programming ===

export type LinearProgramStatus = `optimal` | `infeasible` | `unbounded`

export interface LinearProgramResult {
  status: LinearProgramStatus
  // Primal solution (length = number of columns); all zeros unless status is `optimal`
  solution: number[]
  // Objective value c · x at the solution (NaN unless `optimal`)
  objective: number
}

// Solve the linear program `minimize c · x subject to A x = b, x >= 0` with a dense two-phase
// tableau simplex: steepest column first, then Bland's rule (smallest index) in case that
// cycles. Sized for small problems (a few constraints, up to a few thousand columns) such as
// convex-hull decompositions and reaction balancing. Rows of `A` that turn out linearly
// dependent are dropped during phase 1 when consistent and flagged infeasible otherwise.
export function solve_linear_program(
  objective: number[], // c, one entry per column
  constraints: number[][], // A, one row per equality constraint
  rhs: number[], // b, one entry per row
): LinearProgramResult {
  const tolerance = 1e-9
  const n_cols = objective.length
  const n_rows = constraints.length
  if (rhs.length !== n_rows || constraints.some((row) => row.length !== n_cols)) {
    throw new Error(
      `solve_linear_program: shape mismatch (c: ${n_cols}, A: ${n_rows}x${
        constraints[0]?.length ?? 0
      }, b: ${rhs.length})`,
    )
  }
  const zeros = () => Array.from({ length: n_cols }, () => 0)
  if (n_rows === 0) {
    // Only x >= 0 remains: unbounded if any cost is negative, else x = 0 is optimal
    if (objective.some((cost) => cost < -tolerance)) {
      return { status: `unbounded`, solution: zeros(), objective: NaN }
    }
    return { status: `optimal`, solution: zeros(), objective: 0 }
  }

  // Tableau columns: [original (n_cols) | artificial (n_rows) | rhs]. Rows flipped so b >= 0
  // and divided by their largest coefficient (same constraint): `tolerance` is an absolute
  // cutoff in the ratio test and dependence check, so unscaled tiny rows were read as zero
  // (`s*x0 + s*x1 = s` was `unbounded` for s <= 1e-9, 1e-10 rows were dropped as dependent).
  const n_art = n_rows
  const rhs_col = n_cols + n_art
  const tableau = constraints.map((row, row_idx) => {
    let row_scale = 0
    for (const value of row) row_scale = Math.max(row_scale, Math.abs(value))
    const sign =
      (rhs[row_idx] < 0 ? -1 : 1) / (row_scale > 0 && isFinite(row_scale) ? row_scale : 1)
    const full = Array.from({ length: rhs_col + 1 }, () => 0)
    for (let col = 0; col < n_cols; col++) full[col] = sign * row[col]
    full[n_cols + row_idx] = 1
    full[rhs_col] = sign * rhs[row_idx]
    return full
  })
  const basis = Array.from({ length: n_rows }, (_, row_idx) => n_cols + row_idx)

  const pivot = (pivot_row: number, pivot_col: number): void => {
    const row = tableau[pivot_row]
    const inv = 1 / row[pivot_col]
    for (let col = 0; col <= rhs_col; col++) row[col] *= inv
    for (let other_idx = 0; other_idx < tableau.length; other_idx++) {
      if (other_idx === pivot_row) continue
      const other = tableau[other_idx]
      const factor = other[pivot_col]
      if (factor === 0) continue
      for (let col = 0; col <= rhs_col; col++) other[col] -= factor * row[col]
    }
    basis[pivot_row] = pivot_col
  }

  // Reduced costs for a cost vector over the active columns: z_j = c_j - c_B · B^-1 A_j
  const reduced_costs = (costs: number[], active_cols: number): number[] => {
    const reduced = costs.slice(0, active_cols)
    for (let row_idx = 0; row_idx < tableau.length; row_idx++) {
      const basic_cost = costs[basis[row_idx]]
      if (basic_cost === 0) continue
      const row = tableau[row_idx]
      for (let col = 0; col < active_cols; col++) reduced[col] -= basic_cost * row[col]
    }
    return reduced
  }

  // Run simplex iterations for `costs` over the first `active_cols` columns. Returns false if the
  // problem is unbounded in that direction.
  const iterate = (costs: number[], active_cols: number): boolean => {
    for (let iteration = 0; iteration < 50_000; iteration++) {
      const reduced = reduced_costs(costs, active_cols)
      const use_bland = iteration >= 1000
      const entering = use_bland
        ? reduced.findIndex((cost) => cost < -tolerance)
        : reduced.indexOf(array_min(reduced))
      if (entering === -1 || reduced[entering] >= -tolerance) return true
      // Near-equal columns (float32 next to exact fractions) and trace amounts leave tiny entries,
      // and dividing by one gives a wrong optimum. So of the rows that reach zero first, give or
      // take round-off, pivot on the largest entry (Harris ratio test). Bland's rule takes the first
      const rows = [...tableau.keys()].filter((idx) => tableau[idx][entering] > 1e-11)
      if (rows.length === 0) return false
      const step = (idx: number, slack: number) =>
        (Math.max(0, tableau[idx][rhs_col]) * (1 + slack) + slack) / tableau[idx][entering]
      const max_step = array_min(rows.map((idx) => step(idx, use_bland ? 0 : 1e-13)))
      const leaving = rows
        .filter((idx) => step(idx, 0) <= max_step)
        .reduce((best, idx) => {
          const is_better = use_bland
            ? basis[idx] < basis[best]
            : tableau[idx][entering] > tableau[best][entering]
          return is_better ? idx : best
        })
      pivot(leaving, entering)
    }
    throw new Error(`solve_linear_program: simplex did not converge within 50000 pivots`)
  }

  // Phase 1: minimize the sum of artificial variables
  const phase1_costs = Array.from({ length: rhs_col }, (_, col) => (col >= n_cols ? 1 : 0))
  iterate(phase1_costs, rhs_col)
  const infeasibility = tableau.reduce(
    (sum, row, row_idx) => sum + (basis[row_idx] >= n_cols ? row[rhs_col] : 0),
    0,
  )
  if (infeasibility > tolerance * Math.max(1, n_rows)) {
    return { status: `infeasible`, solution: zeros(), objective: NaN }
  }

  // Drive remaining (zero-level) artificials out of the basis; rows with no original column to
  // pivot on are linearly dependent on the others and can be dropped.
  for (let row_idx = tableau.length - 1; row_idx >= 0; row_idx--) {
    if (basis[row_idx] < n_cols) continue
    const sizes = tableau[row_idx].slice(0, n_cols).map(Math.abs)
    const pivot_col = sizes.indexOf(array_max(sizes))
    if (!(sizes[pivot_col] > tolerance)) {
      tableau.splice(row_idx, 1)
      basis.splice(row_idx, 1)
    } else pivot(row_idx, pivot_col)
  }

  // Phase 2: minimize the real objective over the original columns only
  const phase2_costs = [...objective, ...Array.from({ length: n_art }, () => 0)]
  if (!iterate(phase2_costs, n_cols)) {
    return { status: `unbounded`, solution: zeros(), objective: NaN }
  }
  const solution = zeros()
  for (let row_idx = 0; row_idx < tableau.length; row_idx++) {
    const value = tableau[row_idx][rhs_col]
    solution[basis[row_idx]] = Math.abs(value) <= tolerance ? 0 : value
  }
  const objective_value = solution.reduce((sum, value, col) => sum + value * objective[col], 0)
  return { status: `optimal`, solution, objective: objective_value }
}

// Vec2 linear interpolation
export const lerp_vec2 = (start: Vec2, end: Vec2, fraction: number): Vec2 => [
  start[0] + fraction * (end[0] - start[0]),
  start[1] + fraction * (end[1] - start[1]),
]

// Clip a polygon to the half-plane a·x + b·y + c <= 0 (one Sutherland–Hodgman pass).
// Vertices on the line stay once: only strict sign changes add a crossing point.
export function clip_to_half_plane(
  vertices: readonly Vec2[],
  [a, b, c]: readonly [number, number, number],
): Vec2[] {
  const value = ([x, y]: Vec2) => a * x + b * y + c
  const clipped: Vec2[] = []
  vertices.forEach((current, idx) => {
    const prev = vertices[(idx + vertices.length - 1) % vertices.length]
    const [v_prev, v_cur] = [value(prev), value(current)]
    if (v_prev * v_cur < 0) clipped.push(lerp_vec2(prev, current, v_prev / (v_prev - v_cur)))
    if (v_cur <= 0) clipped.push(current)
  })
  return clipped
}

// Parameters [t_a, t_b] where the lines through segments a and b cross,
// a_0 + t_a (a_1 - a_0) = b_0 + t_b (b_1 - b_0), unbounded; null for (near-)parallel or
// zero-length segments (|sin| of the angle between them at most 1e-12)
export function segment_intersection_params(
  [a_0, a_1]: readonly [Vec2, Vec2],
  [b_0, b_1]: readonly [Vec2, Vec2],
): Vec2 | null {
  const [dir_a, dir_b, offset] = [subtract(a_1, a_0), subtract(b_1, b_0), subtract(b_0, a_0)]
  const perp_dot = (vec_a: Vec2, vec_b: Vec2) => vec_a[0] * vec_b[1] - vec_a[1] * vec_b[0]
  const denom = perp_dot(dir_a, dir_b)
  if (Math.abs(denom) <= 1e-12 * Math.hypot(...dir_a) * Math.hypot(...dir_b)) return null
  return [perp_dot(offset, dir_b) / denom, perp_dot(offset, dir_a) / denom]
}
