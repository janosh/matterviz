import type { Vec2, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import { quantile as d3_quantile } from 'd3-array'
import { describe, expect, it, test } from 'vite-plus/test'

// Per-axis periodicity flags, structurally the Pbc type math.ts takes but does not re-export
type Pbc3 = [boolean, boolean, boolean]

describe(`combinations`, () => {
  // oxfmt-ignore
  test.each([
    [[], 0, [[]]],
    [[`a`, `b`, `c`], 0, [[]]],
    [[], 1, []],
    [[`a`], 2, []],
    [[`La`, `Ni`, `O`], 3, [[`La`, `Ni`, `O`]]],
    [[`A`, `B`, `C`], 2, [[`A`, `B`], [`A`, `C`], [`B`, `C`]]],
    [[`A`, `B`, `C`, `D`], 1, [[`A`], [`B`], [`C`], [`D`]]],
    [[1, 2, 3], 2, [[1, 2], [1, 3], [2, 3]]],
  ])(`C(%j, %i) -> %j`, (arr, order, expected) => {
    expect(math.combinations(arr as unknown[], order)).toStrictEqual(expected)
  })

  // Neither base case catches a negative k - `k === 0` never fires and `arr.length < k` is
  // false - so the recursion ran away and blew the stack instead of naming the bad argument
  test.each([-1, -5, 1.5])(`rejects k=%s instead of recursing forever`, (bad_k) => {
    expect(() => math.combinations([1, 2, 3], bad_k)).toThrow(/non-negative integer k/)
  })

  test(`C(5,3) returns 10 unique 3-element combos`, () => {
    const result = math.combinations([`A`, `B`, `C`, `D`, `E`], 3)
    expect(result).toHaveLength(10)
    const keys = new Set(result.map((combo) => combo.join(`-`)))
    expect(keys.size).toBe(10)
    for (const combo of result) expect(combo).toHaveLength(3)
  })
})

test.each([
  [[1, 2, 3], 3, [3, 6, 9]],
  [[1, 2, 3], -1, [-1, -2, -3]],
  [[1, 2, 3], 0, [0, 0, 0]],
])(`scale(%j, %i) = %j`, (vec, factor, expected) => {
  expect(math.scale(vec, factor)).toStrictEqual(expected)
})

test.each([
  [0, 0],
  [Math.PI / 4, 45],
  [Math.PI / 2, 90],
  [Math.PI, 180],
  [2 * Math.PI, 360],
  [-Math.PI / 2, -90],
  [2.5, 143.2394],
  [-1.5, -85.9437],
])(`angle conversion round trip: %f rad ↔ %f deg`, (radians, degrees) => {
  expect(math.to_degrees(radians)).toBeCloseTo(degrees, 3)
  expect(math.to_radians(degrees)).toBeCloseTo(radians, 5)
})

test.each([
  [[], 2, 0],
  [[1, 2, 2, 4], 0, 0],
  [[1, 2, 2, 4], 2, 1],
  [[1, 2, 2, 4], 3, 3],
  [[1, 2, 2, 4], 5, 4],
] as [number[], number, number][])(
  `partition_point(%j, value < %d) = %d`,
  (values, target, expected) => {
    expect(math.partition_point(values, (value) => value < target)).toBe(expected)
  },
)

// oxfmt-ignore
test.each([
  [[0, 0, 0], [1, 0, 0], 1.0], // unit distance along one axis
  [[0, 0, 0], [1, 1, 1], Math.sqrt(3)], // diagonal
  [[1, 2, 3], [4, 6, 8], Math.hypot(3, 4, 5)], // arbitrary points
  [[1, 2, 3], [1, 2, 3], 0.0], // identical points
])(`euclidean_dist(%j, %j) = %f`, (point1, point2, expected) => {
  expect(math.euclidean_dist(point1, point2)).toBeCloseTo(expected, 6)
})

// oxfmt-ignore
test.each([
  [[], [], []],
  [[0, -0], [-0, -0], [0, 0]],
  [[Infinity, NaN, Number.MAX_VALUE], [-Infinity, 1, Number.MAX_VALUE], [NaN, NaN, Infinity]],
  [[1, 2], [3, 4], [4, 6]],
  [[1, 2, 3], [4, 5, 6], [5, 7, 9]],
  [[1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12], [8, 10, 12, 14, 16, 18]],
])(`add(%j, %j) = %j`, (vec1, vec2, expected) => {
  expect(math.add(vec1, vec2)).toStrictEqual(expected)
})

test(`add sums more than two vectors; add/subtract reject arity/length mismatches`, () => {
  expect(math.add([1, 2], [3, 4], [5, 6])).toStrictEqual([9, 12])
  expect(math.add([1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12])).toStrictEqual([22, 26, 30])
  const sparse: number[] = []
  sparse[1] = 2
  expect(math.add(sparse, [3, 4])).toStrictEqual([NaN, 6])
  expect(() => math.add()).toThrow(/zero\s+vectors/i)
  expect(() => math.add([1, 2], [3, 4, 5])).toThrow(/same\s+length/i)
  expect(() => math.add([1, 2, 3], [4, 5], [6, 7, 8])).toThrow(/same\s+length/i)
  expect(() => math.subtract([1, 2, 3], [4, 5])).toThrow(/same\s+length/i)
})

// The 3-vector fast paths must match the general .map/loop forms value for value: a zero-seeded
// sum (-0 + -0 reads +0, as for any other length), a fresh result array, and typed arrays
// staying typed (.map keeps the array type, a literal would not)
test(`Vec3 fast paths of add/subtract/scale/normalize_vec match the general path`, () => {
  expect(math.add([-0, -0, -0], [-0, -0, -0])).toStrictEqual([0, 0, 0])
  expect(math.add([-0, -0], [-0, -0])).toStrictEqual([0, 0])
  const vec: Vec3 = [1, -2, 0.5]
  expect(math.add(vec)).not.toBe(vec)
  expect(math.scale(vec, -0)).toStrictEqual([-0, 0, -0])
  expect(math.subtract(vec, vec)).toStrictEqual([0, 0, 0])
  expect(math.subtract([NaN, Infinity, 1], [1, Infinity, 1])).toStrictEqual([NaN, NaN, 0])
  expect(math.normalize_vec([3, 0, -4])).toStrictEqual([0.6, 0, -0.8])
  expect(math.normalize_vec([NaN, 0, 1])).toStrictEqual([NaN, NaN, NaN])
  const typed = new Float32Array([1, 2, 3]) as unknown as number[]
  expect(math.scale(typed, 2)).toStrictEqual(new Float32Array([2, 4, 6]))
  expect(math.subtract(typed, typed)).toStrictEqual(new Float32Array(3))
  expect(math.normalize_vec(new Float32Array([0, 3, 4]) as unknown as number[])).toStrictEqual(
    new Float32Array([0, 0.6, 0.8]),
  )
})

// oxfmt-ignore
test.each([
  [[5, 7, 9], [2, 3, 4], [3, 4, 5]],
  [[10, 20], [3, 7], [7, 13]],
  [[0, 0, 0], [1, 2, 3], [-1, -2, -3]],
  [[-1, -2, -3], [-4, -5, -6], [3, 3, 3]],
])(`subtract(%j, %j) = %j`, (vec1, vec2, expected) => {
  expect(math.subtract(vec1, vec2)).toStrictEqual(expected)
  expect(math.add(math.subtract(vec1, vec2), vec2)).toStrictEqual(vec1)
})

test.each([
  [[1, 2], [3, 4], 11],
  [[1, 2, 3], [4, 5, 6], 32],
  [[1], [5], 5], // Single element vectors
  [[-1, 2, -3], [4, -5, 6], -32], // Negative numbers
])(`dot(%j, %j) = %j`, (vec1, vec2, expected) => {
  expect(math.dot(vec1, vec2)).toStrictEqual(expected)
})

test(`dot handles matrix operands and rejects malformed shapes`, () => {
  // oxfmt-ignore
  const matrix: math.Matrix3x3 = [[1, 2, 3], [4, 5, 6], [7, 8, 9]]
  const vector = [2, 3, 4]
  // oxfmt-ignore
  const matrix1 = [[1, 2, 3], [4, 5, 6]]
  // oxfmt-ignore
  const matrix2 = [[7, 8], [9, 10], [11, 12]]

  expect(math.dot(matrix, vector)).toStrictEqual([20, 47, 74])
  // oxfmt-ignore
  expect(math.dot(matrix1, matrix2)).toStrictEqual([[58, 64], [139, 154]])

  expect(() => math.dot([1, 2], [3, 4, 5])).toThrow(`Vectors must be of same length`)
  expect(() => math.dot([], [1, 2])).toThrow(`Vectors must be of same length`)
  expect(() => math.dot(matrix1, [[1, 2, 3]])).toThrow(
    `First matrix columns must equal second matrix rows`,
  )

  // oxfmt-ignore
  const jagged_matrix = [[1, 2], [3, 4, 5], [6, 7]]
  const zero_cols_matrix: number[][] = [[], [], []]
  const undefined_cols_matrix = [[1, 2], undefined, [3, 4]]

  expect(() => math.dot(matrix1, jagged_matrix)).toThrow(`Second matrix must be rectangular`)
  // Zero-column matrix triggers validation
  expect(() => math.dot([[1], [2], [3]], zero_cols_matrix)).toThrow(
    `Second matrix must have at least one column`,
  )
  // @ts-expect-error bad input, checking for expected error
  expect(() => math.dot(matrix1, undefined_cols_matrix)).toThrow(
    `Second matrix must contain only array rows`,
  )
})

// oxfmt-ignore
test.each([
  [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [3, 4, 5], [3, 4, 5]],
  [[[1, 2, 3], [4, 5, 6], [7, 8, 9]], [1, 2, 3], [14, 32, 50]],
  [[[2, 0, 0], [0, 3, 0], [0, 0, 4]], [1, 2, 3], [2, 6, 12]],
  [[[0, -1, 0], [1, 0, 0], [0, 0, 1]], [1, 0, 0], [0, 1, 0]], // 90° about z
  [[[1, 2, 3], [0, 1, 4], [5, 6, 0]], [2, 3, 1], [11, 7, 28]],
])(`mul_3x3_vec3 case %#`, (matrix, vector, expected) => {
  expect(math.mul_3x3_vec3(matrix as math.Matrix3x3, vector as Vec3)).toStrictEqual(expected)
  const aliased = [...vector] as Vec3
  expect(math.mul_3x3_vec3(matrix as math.Matrix3x3, aliased, aliased)).toBe(aliased)
  expect(aliased).toStrictEqual(expected)
})

// oxfmt-ignore
test.each([
  // Cubic lattices
  [[[5, 0, 0], [0, 5, 0], [0, 0, 5]],
    { a: 5, b: 5, c: 5, alpha: 90, beta: 90, gamma: 90, volume: 125 }],
  // Orthorhombic
  [[[4, 0, 0], [0, 5, 0], [0, 0, 6]],
    { a: 4, b: 5, c: 6, alpha: 90, beta: 90, gamma: 90, volume: 120 }],
  // Hexagonal (60° angle)
  [[[4, 0, 0], [2, 2 * Math.sqrt(3), 0], [0, 0, 8]],
    { a: 4, b: 4, c: 8, alpha: 90, beta: 90, gamma: 60, volume: 110.85 }],
  // Triclinic
  [[[3, 0, 0], [1, 2, 0], [0.5, 1, 2]],
    { a: 3, b: Math.sqrt(5), c: Math.sqrt(5.25), alpha: 60.79, beta: 77.4, gamma: 63.43, volume: 12 }],
])(`compute_lattice_params case %#`, (matrix, expected) => {
  const result = math.compute_lattice_params(matrix as math.Matrix3x3)
  for (const [key, want] of Object.entries(expected)) {
    const digits = [`a`, `b`, `c`].includes(key) ? 2 : 1
    expect(result[key as keyof typeof expected], key).toBeCloseTo(want, digits)
  }
})

// acos of a ratio that floating point pushed past 1, and division by a zero-length axis,
// both used to return NaN and propagate silently into every derived quantity. A zero third
// vector is exactly what 2D/slab/molecule parse paths produce.
// oxfmt-ignore
test.each([
  [`parallel a and b`, [[1, 1, 1], [1, 1, 1], [0, 0, 1]], { gamma: 0 }],
  [`zero-length c`, [[3, 0, 0], [0, 3, 0], [0, 0, 0]], { alpha: 90, beta: 90, gamma: 90 }],
])(`compute_lattice_params stays finite for degenerate cells: %s`, (_label, matrix, expected) => {
  const result = math.compute_lattice_params(matrix as math.Matrix3x3)
  for (const key of [`a`, `b`, `c`, `alpha`, `beta`, `gamma`, `volume`] as const) {
    expect(Number.isFinite(result[key]), `${key} = ${result[key]}`).toBe(true)
  }
  for (const [key, want] of Object.entries(expected)) {
    expect(result[key as `alpha`]).toBeCloseTo(want, 6)
  }
})

// The 90 degree sentinel for a zero-length axis must not be "fixed" to match
// angle_between_vectors (which returns 0): alpha = beta = 0 drives the triclinic volume factor
// negative, so cell_to_lattice_matrix rejects the cell and 2D/slab/molecule lattices stop
// round-tripping.
test(`a degenerate slab cell survives a compute_lattice_params round-trip`, () => {
  // oxfmt-ignore
  const slab: math.Matrix3x3 = [[3, 0, 0], [0, 3, 0], [0, 0, 0]]
  const { a, b, c, alpha, beta, gamma } = math.compute_lattice_params(slab)
  const round_tripped = math.cell_to_lattice_matrix(a, b, c, alpha, beta, gamma)
  expect(round_tripped).toStrictEqual(
    slab.map((row) => row.map((val) => expect.closeTo(val, 12))),
  )
  // the sentinel that would break it
  expect(() => math.cell_to_lattice_matrix(a, b, c, 0, 0, gamma)).toThrow(/realizable/)
})

describe(`pbc_dist`, () => {
  test(`hexagonal lattice PBC wrapping`, () => {
    // oxfmt-ignore
    const hex_lattice: math.Matrix3x3 = [[4, 0, 0], [2, 3.464, 0], [0, 0, 8]]
    expect(math.pbc_dist([0.2, 0.2, 1], [3.8, 3.264, 7], hex_lattice)).toBeCloseTo(2.592, 3)
  })

  // oxfmt-ignore
  test.each([
    { pos1: [5, 5, 5], pos2: [5, 5, 5], expected: 0, desc: `identical atoms` },
    { pos1: [0, 0, 0], pos2: [10, 0, 0], expected: 0, desc: `boundary atoms` },
    { pos1: [0, 0, 0], pos2: [5, 0, 0], expected: 5, desc: `exactly 0.5 fractional` },
    { pos1: [0.01, 5, 5], pos2: [9.99, 5, 5], expected: 0.02, desc: `face-to-face wrap` },
    { pos1: [1e-7, 0, 0], pos2: [9.9999999, 0, 0], expected: 2e-7, desc: `numerical precision` },
  ])(`edge cases: $desc`, ({ pos1, pos2, expected }) => {
    // oxfmt-ignore
    const lattice: math.Matrix3x3 = [[10, 0, 0], [0, 10, 0], [0, 0, 10]]
    const result = math.pbc_dist(pos1 as Vec3, pos2 as Vec3, lattice)
    const precision = expected < 0.001 ? 7 : expected < 0.1 ? 4 : 3
    expect(result).toBeCloseTo(expected, precision)
  })

  // oxfmt-ignore
  test.each([
    [`orthorhombic`, [[8, 0, 0], [0, 12, 0], [0, 0, 6]],
      [0.5, 0.5, 0.5], [7.7, 11.7, 5.7], 1.386, 14.294],
    [`triclinic with 60° angle`, [[5, 0, 0], [2.5, 4.33, 0], [1, 1, 4]],
      [0.2, 0.2, 0.2], [7.3, 4.9, 3.9], 1.564, 9.284],
    [`anisotropic layered material`, [[3, 0, 0], [0, 3, 0], [0, 0, 30]],
      [0.1, 0.1, 1], [2.9, 2.9, 29], 2.02, 28.279],
    [`polymer chain with extreme aspect ratio`, [[50, 0, 0], [0, 4, 0], [0, 0, 4]],
      [1, 2, 2], [49, 2, 2], 2, 48],
  ] as [string, math.Matrix3x3, Vec3, Vec3, number, number][])(
    `crystal systems and scenarios: %s`,
    (_name, lattice, pos1, pos2, expected_pbc, expected_direct) => {
      expect(math.pbc_dist(pos1, pos2, lattice)).toBeCloseTo(expected_pbc, 3)
      expect(math.euclidean_dist(pos1, pos2)).toBeCloseTo(expected_direct, 3)
    },
  )

  // Math.round wrapping at 0.5 fractional boundary — unit lattice
  // oxfmt-ignore
  test.each([
    // sqrt(0.75) is the same for the +0.5 and -0.5 tie-break because the cubic norm is symmetric.
    { pos2: [0.5, 0.5, 0.5], expected: Math.sqrt(0.75), desc: `exactly 0.5` },
    { pos2: [0.499999, 0.499999, 0.499999], expected: Math.sqrt(0.75), desc: `just below 0.5` },
    { pos2: [0.500001, 0.500001, 0.500001], expected: Math.sqrt(0.75), desc: `just above 0.5` },
    { pos2: [0.999999, 0.999999, 0.999999], expected: 0.000001732, desc: `near boundary` },
    { pos2: [0.000001, 0.000001, 0.000001], expected: 0.000001732, desc: `near origin` },
  ])(`minimal-image wrapping: $desc`, ({ pos2, expected }) => {
    // oxfmt-ignore
    const unit: math.Matrix3x3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
    expect(math.pbc_dist([0, 0, 0] as Vec3, pos2 as Vec3, unit)).toBeCloseTo(expected, 4)
  })

  test(`guards against explosive minimum-image enumeration for ill-conditioned lattices`, () => {
    // oxfmt-ignore
    const ill_conditioned: math.Matrix3x3 = [[1, 0, 0], [0.999999, 0.000001, 0], [0, 0, 1]]

    expect(() =>
      math.pbc_dist([0, 0, 0] as Vec3, [0.49, 0.49, 0.49] as Vec3, ill_conditioned),
    ).toThrow(/Minimum-image search would test/)
  })

  // oxfmt-ignore
  const slab_lattice: math.Matrix3x3 = [[10, 0, 0], [0, 10, 0], [0, 0, 20]]
  // oxfmt-ignore
  const wire_lattice: math.Matrix3x3 = [[20, 0, 0], [0, 20, 0], [0, 0, 10]]

  test.each([0, 500, 1e9])(`keeps the nearest in-plane image at height %d`, (height) => {
    // Subtracting the first lattice row gives the unique nearest in-plane image.
    // oxfmt-ignore
    const sheared: math.Matrix3x3 = [[2, 0, 0], [1, 2, 0], [0, 0, 1]]
    const target: Vec3 = [1.25, 0.75, height]
    const pbc: Pbc3 = [true, true, false]
    expect(
      math.min_image_displacement([0, 0, 0], target, sheared, undefined, pbc),
    ).toStrictEqual([-0.75, 0.75, height])
  })

  // oxfmt-ignore
  test.each([
    [`slab: z not periodic`, slab_lattice, [5, 5, 1], [5, 5, 19], [true, true, false], 18],
    [`slab: fully periodic`, slab_lattice, [5, 5, 1], [5, 5, 19], [true, true, true], 2],
    [`slab: x wraps`, slab_lattice, [0.5, 5, 10], [9.5, 5, 10], [true, true, false], 1],
    [`no PBC at all`, slab_lattice, [0.5, 5, 10], [9.5, 5, 10], [false, false, false], 9],
    [`nanowire: z periodic`, wire_lattice, [10, 10, 1], [10, 10, 9], [false, false, true], 2],
    [`only x periodic`, slab_lattice, [0.5, 10, 10], [9.5, 10, 10], [true, false, false], 1],
  ] as [string, math.Matrix3x3, Vec3, Vec3, Pbc3, number][])(
    `axis-specific PBC flags: %s`,
    (_name, lattice, pos1, pos2, pbc, expected) => {
      expect(math.pbc_dist(pos1, pos2, lattice, undefined, pbc)).toBeCloseTo(expected, 5)
    },
  )

  // Exhaustive cross-check: the reciprocal-bound search must find the same minimum as a
  // brute-force scan over ±8 images on every axis, for any PBC mask. The sheared cells are
  // the ones where round-to-nearest fractional wrapping alone gives the wrong image.
  // oxfmt-ignore
  test.each([
    [`cubic`, [[6, 0, 0], [0, 6, 0], [0, 0, 6]]],
    [`rectangular with negative vectors`, [[-6, 0, 0], [0, 8, 0], [0, 0, -12]]],
    [`triclinic`, [[5, 0, 0], [2.5, 4.33, 0], [1, 1, 4]]],
    [`sheared`, [[4, 0, 0], [3.2, 2.4, 0], [1.6, 2.0, 3.5]]],
  ] as [string, math.Matrix3x3][])(`matches brute-force image search: %s`, (_name, lattice) => {
    const frac_to_cart = math.create_frac_to_cart(lattice)
    const cart_to_frac = math.create_cart_to_frac(lattice)
    const converters = math.create_lattice_converters(lattice)
    const rng = math.mulberry32(7)
    const rand = () => rng() * 20 - 10
    const masks: Pbc3[] = [[true, true, true], [true, false, true], [false, true, false]]
    for (let trial = 0; trial < 25; trial++) {
      const from: Vec3 = [rand(), rand(), rand()]
      const target: Vec3 = [rand(), rand(), rand()]
      const frac_diff = math.subtract(cart_to_frac(target), cart_to_frac(from))
      for (const pbc of masks) {
        // scan ±8 images around the round-to-nearest guess on each periodic axis; partial
        // masks need the range, since an unwrapped axis can only shrink via the others
        const wrapped = frac_diff.map((val, axis) =>
          pbc[axis] ? val - Math.round(val) : val,
        ) as Vec3
        let brute = Infinity
        for (let shift_a = -8; shift_a <= 8; shift_a++) {
          for (let shift_b = -8; shift_b <= 8; shift_b++) {
            for (let shift_c = -8; shift_c <= 8; shift_c++) {
              const shift: Vec3 = [shift_a, shift_b, shift_c]
              for (let axis = 0; axis < 3; axis++) if (!pbc[axis]) shift[axis] = 0
              const image = frac_to_cart(math.add(wrapped, shift))
              brute = Math.min(brute, Math.hypot(...image))
            }
          }
        }
        const displacement = math.min_image_displacement(from, target, lattice, converters, pbc)
        expect(Math.hypot(...displacement)).toBeCloseTo(brute, 10)
        expect(math.pbc_dist(from, target, lattice, undefined, pbc)).toBeCloseTo(brute, 10)
        // antisymmetry
        const reverse = math.min_image_displacement(target, from, lattice, converters, pbc)
        expect(reverse).toStrictEqual(displacement.map((val) => expect.closeTo(-val, 10)))
      }
    }
  })

  // Off-diagonals <= 1e-12 of the row norm (parser round-off) take the diagonal fast path and
  // must match the full candidate search (forced by clearing `diagonal`; measured max |a-b| = 0)
  test(`near-diagonal lattices take the fast path and match the full search`, () => {
    const rng = math.mulberry32(3)
    for (let trial = 0; trial < 200; trial++) {
      const lattice = [0, 1, 2].map((row) =>
        [0, 1, 2].map((col) => (row === col ? 2 + 20 * rng() : (rng() - 0.5) * 1e-12)),
      ) as math.Matrix3x3
      const converters = math.create_lattice_converters(lattice)
      const pbc: Pbc3 = [rng() > 0.2, rng() > 0.2, rng() > 0.2]
      expect(converters.search_basis(pbc).diagonal).toBe(true)
      const general: math.LatticeConverters = {
        ...converters,
        search_basis: (mask) => ({ ...converters.search_basis(mask), diagonal: false }),
      }
      for (let pair = 0; pair < 50; pair++) {
        const [from, target] = [0, 1].map(() => [0, 1, 2].map(() => 100 * rng() - 50) as Vec3)
        // bit-identical: the fast path is the search's own starting guess
        expect(
          math.min_image_displacement(from, target, lattice, converters, pbc),
        ).toStrictEqual(math.min_image_displacement(from, target, lattice, general, pbc))
      }
    }
    // just above the tolerance the general search runs
    // oxfmt-ignore
    const skewed = math.create_lattice_converters([[6, 1e-10, 0], [0, 8, 0], [0, 0, 12]])
    expect(skewed.search_basis([true, true, true]).diagonal).toBe(false)
  })

  // A strongly sheared cell's own basis needed >100k candidate shifts and threw, breaking
  // RDF/MSD on such supercells; the search now runs in the reduced basis of the same lattice
  test(`finds the minimum image of a strongly sheared, fully periodic cell`, () => {
    // oxfmt-ignore
    const lattice: math.Matrix3x3 = [[1.26, 0, 0], [-6.56, 0.32, 0], [3.37, 0.07, 0.58]]
    const frac_to_cart = math.create_frac_to_cart(lattice)
    const cart_to_frac = math.create_cart_to_frac(lattice)
    const from: Vec3 = [0, 0, 0]
    // oxfmt-ignore
    const targets: Vec3[] = [[-0.41, -3.66, -2.63], [-2.26, -2.66, -4.94], [2.53, -3.82, 1.43]]
    for (const target of targets) {
      // each threw on the cell's own basis
      const wrapped = math
        .subtract(cart_to_frac(target), cart_to_frac(from))
        .map((val) => val - Math.round(val)) as Vec3
      let brute = Infinity
      for (let shift_a = -30; shift_a <= 30; shift_a++) {
        for (let shift_b = -30; shift_b <= 30; shift_b++) {
          for (let shift_c = -30; shift_c <= 30; shift_c++) {
            const image = frac_to_cart(math.add(wrapped, [shift_a, shift_b, shift_c]))
            brute = Math.min(brute, Math.hypot(...image))
          }
        }
      }
      const displacement = math.min_image_displacement(from, target, lattice)
      expect(Math.hypot(...displacement)).toBeCloseTo(brute, 10)
      // a lattice image of the plain difference, not just any short vector
      const shift = math.subtract(
        cart_to_frac(displacement),
        cart_to_frac(math.subtract(target, from)),
      )
      for (const component of shift) expect(component).toBeCloseTo(Math.round(component), 8)
    }
  })

  // Basis reduction ran only for fully periodic cells, so a sheared slab searched its own basis
  // and threw (303756 > 100000 candidates). Expected: numpy brute force over ±3000 shifts on
  // the first periodic axis and ±80 on the second (/tmp script, not in the repo).
  // oxfmt-ignore
  test.each([
    [`sheared slab, z open`, [[3, 0, 0], [200, 3, 0], [0, 0, 30]], [100, 1.5, 10], [true, true, false], 10.161200716450788],
    [`sheared slab, fully periodic`, [[3, 0, 0], [200, 3, 0], [0, 0, 30]], [100, 1.5, 10], [true, true, true], 10.161200716450788],
    [`sheared slab with a sheared open axis`, [[3, 0, 0], [200, 3, 0], [150, 40, 30]], [100, 1.5, 10], [true, true, false], 10.161200716450788],
    [`sheared slab, y open`, [[3, 0, 0], [0, 30, 0], [0, 4, 200]], [1, 7, 101], [true, false, true], 99.05049217444606],
  ] as [string, math.Matrix3x3, Vec3, Pbc3, number][])(
    `partly periodic sheared cells use a reduced basis: %s`,
    (_name, lattice, target, pbc, expected) => {
      const dist = math.pbc_dist([0, 0, 0], target, lattice, undefined, pbc)
      expect(Math.abs(dist - expected) / expected).toBeLessThan(1e-12) // f64 noise ~1e-15
      // a lattice image of the plain difference along periodic axes only
      const cart_to_frac = math.create_cart_to_frac(lattice)
      const displacement = math.min_image_displacement([0, 0, 0], target, lattice, undefined, pbc)
      const shift = math.subtract(cart_to_frac(displacement), cart_to_frac(target))
      for (const [axis, component] of shift.entries()) {
        expect(Math.abs(component - Math.round(component))).toBeLessThan(1e-8)
        if (!pbc[axis]) expect(Math.round(component)).toBe(0)
      }
    },
  )

  test(`no periodic axis returns the plain difference without touching the lattice`, () => {
    // oxfmt-ignore
    const singular: math.Matrix3x3 = [[1, 0, 0], [1, 0, 0], [0, 0, 1]]
    const no_pbc: Pbc3 = [false, false, false]
    expect(
      math.min_image_displacement([1, 2, 3], [4, 6, 3], singular, undefined, no_pbc),
    ).toStrictEqual([3, 4, 0])
  })

  test.each([
    [10, [true, true, true], [-5, -6, -8]],
    [-10, [true, true, true], [5, -6, -8]],
    [10, [true, false, true], [-5, 6, -8]],
  ] as [number, Pbc3, Vec3][])(
    `preserves half-cell ties for x=%s and PBC=%j`,
    (length_x, pbc, expected) => {
      // oxfmt-ignore
      const lattice: math.Matrix3x3 = [[length_x, 0, 0], [0, 12, 0], [0, 0, 16]]
      expect(
        math.min_image_displacement([0, 0, 0], [5, 6, 8], lattice, undefined, pbc),
      ).toStrictEqual(expected)
    },
  )

  test.each([
    [NaN, 1],
    [Infinity, 1],
    [-Infinity, 1],
    [Number.MAX_VALUE, 1e-100],
  ])(
    `rejects non-finite diagonal displacement %s with cell length %s`,
    (coord_x, length_x) => {
      // oxfmt-ignore
      const lattice: math.Matrix3x3 = [[length_x, 0, 0], [0, 1, 0], [0, 0, 1]]
      expect(() => math.min_image_displacement([0, 0, 0], [coord_x, 1, 1], lattice)).toThrow(
        `Minimum-image`,
      )
    },
  )

  // Non-orthogonal lattice tests live in measure.test.ts where they exercise
  // displacement_pbc with additional invariants (antisymmetry, half-lattice guard, etc.)
})

describe(`3x3 matrix and lattice utilities`, () => {
  describe(`mat3x3_from_flat_row_major / mat3x3_from_flat_col_major`, () => {
    // oxfmt-ignore
    it.each([
      [`sequential array`, [1, 2, 3, 4, 5, 6, 7, 8, 9], [[1, 2, 3], [4, 5, 6], [7, 8, 9]]],
      [`float`, [1.1, 2.2, 3.3, 4.4, 5.5, 6.6, 7.7, 8.8, 9.9],
        [[1.1, 2.2, 3.3], [4.4, 5.5, 6.6], [7.7, 8.8, 9.9]]],
    ])(`converts %s to 3x3 tensor`, (_, input, expected) => {
      expect(math.mat3x3_from_flat_row_major(input)).toStrictEqual(expected)
      // column-major reads the same flat array as the transpose
      expect(math.mat3x3_from_flat_col_major(input)).toStrictEqual(
        math.transpose_3x3(expected as math.Matrix3x3),
      )
    })

    it.each([
      [`empty`, []],
      [`short`, [1, 2, 3]],
      [`long`, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]],
    ])(`throws for %s array`, (_, invalid_array) => {
      expect(() => math.mat3x3_from_flat_row_major(invalid_array)).toThrow(
        `Expected 9-element array`,
      )
      expect(() => math.mat3x3_from_flat_col_major(invalid_array)).toThrow(
        `Expected 9-element array`,
      )
    })
  })

  describe(`transpose_3x3`, () => {
    // oxfmt-ignore
    it.each([
      [`basic`, [[1, 2, 3], [4, 5, 6], [7, 8, 9]], [[1, 4, 7], [2, 5, 8], [3, 6, 9]]],
      [`negative`, [[-1, 2, -3], [4, -5, 6], [-7, 8, -9]],
        [[-1, 4, -7], [2, -5, 8], [-3, 6, -9]]],
    ])(`%s matrix (and back: A^T^T = A)`, (_, input, expected) => {
      expect(math.transpose_3x3(input as math.Matrix3x3)).toStrictEqual(expected)
      expect(math.transpose_3x3(expected as math.Matrix3x3)).toStrictEqual(input)
    })
  })

  describe(`cell_to_lattice_matrix`, () => {
    // oxfmt-ignore
    it.each([
      [`orthogonal`, [5, 6, 7, 90, 90, 90], [[5, 0, 0], [0, 6, 0], [0, 0, 7]]],
      // hexagonal: b*cos(120°) = -2, b*sin(120°) ≈ 3.4641016
      [`hexagonal`, [4, 4, 6, 90, 90, 120], [[4, 0, 0], [-2, 3.4641016, 0], [0, 0, 6]]],
    ] as [string, [number, number, number, number, number, number], number[][]][])(
      `creates %s lattice matrix`,
      (_name, cell_params, expected) => {
        const matrix = math.cell_to_lattice_matrix(...cell_params)
        expect(matrix).toStrictEqual(
          expected.map((row) => row.map((val) => expect.closeTo(val, 6))),
        )
      },
    )

    // A radicand below zero means the angle triple describes no realizable lattice, and
    // sin(gamma) = 0 means a and b are collinear. Both used to sail through as NaN:
    // (3,3,3,170,170,170) returned a c vector of [-2.95, -33.77, NaN], already nonsense at
    // c_y for a vector that should have length 3, so one mistyped CIF angle turned every
    // derived Cartesian coordinate into NaN with no diagnostic.
    it.each([
      [`angles violating the triclinic inequality`, [3, 3, 3, 170, 170, 170], /realizable/],
      [`gamma = 0 (collinear a and b)`, [3, 3, 3, 90, 90, 0], /degenerate/],
      [`gamma = 180 (collinear a and b)`, [3, 3, 3, 90, 90, 180], /degenerate/],
      // NaN failed both checks above silently, a negative length mirrored its axis
      // and an angle past [0, 180] (210 shares the cosine of 150) flipped sin(gamma)
      [`a NaN length`, [NaN, 3, 3, 90, 90, 90], /finite non-negative lengths/],
      [`a NaN angle`, [3, 3, 3, NaN, 90, 90], /finite non-negative lengths/],
      [`a negative length`, [3, -3, 3, 90, 90, 90], /finite non-negative lengths/],
      [`gamma past 180`, [3, 3, 3, 90, 90, 210], /angles in \[0°, 180°\]/],
      [`a negative angle`, [3, 3, 3, -90, 90, 90], /angles in \[0°, 180°\]/],
    ] as [string, [number, number, number, number, number, number], RegExp][])(
      `throws on %s`,
      (_name, cell_params, message) => {
        expect(() => math.cell_to_lattice_matrix(...cell_params)).toThrow(message)
      },
    )

    // Math.cos(90°) is 6.1e-17, so right-angled cells came out with ~1e-16 off-diagonals
    // ([[5,0,0],[3.7e-16,6,0],[4.3e-16,4.3e-16,7]]) and missed min_image_displacement's
    // exactly-diagonal fast path
    it(`right angles give exact zeros`, () => {
      // oxfmt-ignore
      expect(math.cell_to_lattice_matrix(5, 6, 7, 90, 90, 90)).toStrictEqual([[5, 0, 0], [0, 6, 0], [0, 0, 7]])
      const [vec_a, vec_b, vec_c] = math.cell_to_lattice_matrix(4, 4, 6, 90, 90, 120)
      expect(vec_a).toStrictEqual([4, 0, 0])
      expect(vec_b[2]).toBe(0)
      expect(vec_c.slice(0, 2)).toStrictEqual([0, 0])
      // monoclinic (unique axis b): only c_x is off-diagonal
      const mono = math.cell_to_lattice_matrix(5, 6, 7, 90, 100, 90)
      expect(mono[1]).toStrictEqual([0, 6, 0])
      expect(mono[2][1]).toBe(0)
    })

    it(`creates triclinic lattice matrix`, () => {
      const matrix = math.cell_to_lattice_matrix(5, 6, 7, 80, 85, 95)

      // First vector should be along x-axis
      expect(matrix[0]).toStrictEqual([5, 0, 0])

      // Second vector should be in xy-plane
      expect(matrix[1][0]).toBeCloseTo(6 * Math.cos((95 * Math.PI) / 180), 6)
      expect(matrix[1][1]).toBeCloseTo(6 * Math.sin((95 * Math.PI) / 180), 6)
      expect(matrix[1][2]).toBeCloseTo(0, 10)

      // Third vector has all three components
      expect(matrix[2][0]).toBeCloseTo(7 * Math.cos((85 * Math.PI) / 180), 6)
      // |c| = 7, c·b = b·c·cos(alpha), and c_z > 0 keeps the cell right-handed
      expect(Math.hypot(...matrix[2])).toBeCloseTo(7, 10)
      expect(math.dot(matrix[1], matrix[2])).toBeCloseTo(
        6 * 7 * Math.cos((80 * Math.PI) / 180),
        10,
      )
      expect(matrix[2][2]).toBeGreaterThan(0)
    })

    it(`round-trip consistency with compute_lattice_params`, () => {
      const cell = [4.5, 5.2, 6.8, 85, 92, 105] as const
      const params = math.compute_lattice_params(math.cell_to_lattice_matrix(...cell))
      const { a, b, c, alpha, beta, gamma } = params
      // lengths round-trip to ~1e-15 Å; angles go through acos, which loses digits
      expect([a, b, c, alpha, beta, gamma]).toStrictEqual(
        cell.map((val, idx) => expect.closeTo(val, idx < 3 ? 10 : 6)),
      )
    })
  })

  describe(`inverse_3x3`, () => {
    // oxfmt-ignore
    it.each([
      [`diagonal matrix`, [[2, 0, 0], [0, 3, 0], [0, 0, 4]],
        [[0.5, 0, 0], [0, 0.333333, 0], [0, 0, 0.25]]],
      [`simple matrix`, [[1, 2, 3], [0, 1, 4], [5, 6, 0]],
        [[-24, 18, 5], [20, -15, -4], [-5, 4, 1]]],
      [`symmetric matrix`, [[4, 2, 1], [2, 5, 3], [1, 3, 6]],
        [[0.313433, -0.134328, 0.014925], [-0.134328, 0.343284, -0.149254],
          [0.014925, -0.149254, 0.238806]]],
      // Singularity is judged on the shape of the cell, not its size: a tiny or huge
      // determinant from uniform scaling is not ill-conditioning
      [`tiny diagonal (det 1e-30)`, [[1e-10, 0, 0], [0, 1e-10, 0], [0, 0, 1e-10]],
        [[1e10, 0, 0], [0, 1e10, 0], [0, 0, 1e10]]],
      [`huge diagonal (det 1e30)`, [[1e10, 0, 0], [0, 1e10, 0], [0, 0, 1e10]],
        [[1e-10, 0, 0], [0, 1e-10, 0], [0, 0, 1e-10]]],
      [`one short axis`, [[1e-12, 0, 0], [0, 1, 0], [0, 0, 1]],
        [[1e12, 0, 0], [0, 1, 0], [0, 0, 1]]],
    ])(`inverts %s`, (_, matrix, expected) => {
      const inverse = math.inverse_3x3(matrix as math.Matrix3x3)
      expect(inverse).toStrictEqual(
        expected.map((row) => row.map((val) => expect.closeTo(val, Math.abs(val) > 1e9 ? -5 : 5))),
      )
    })

    // oxfmt-ignore
    it.each([
      [`singular (det = 0)`, [[1, 2, 3], [2, 4, 6], [3, 6, 9]]],
      [`all zero`, [[0, 0, 0], [0, 0, 0], [0, 0, 0]]],
      [`parallel a and b`, [[1, 0, 0], [1, 0, 0], [0, 0, 1]]],
      [`nearly parallel a and b (angle 1e-11 rad)`, [[1, 0, 0], [1, 1e-11, 0], [0, 0, 1]]],
      [`NaN entry`, [[NaN, 0, 0], [0, 1, 0], [0, 0, 1]]],
    ] as [string, math.Matrix3x3][])(`throws for %s`, (_name, matrix) => {
      expect(() => math.inverse_3x3(matrix)).toThrow(
        `Matrix is singular or ill-conditioned; cannot invert`,
      )
    })

    it(`random matrices: A * inv(A) ≈ I and det(inv) = 1/det`, () => {
      const rand = math.mulberry32(0)
      for (let trial = 0; trial < 50; trial++) {
        const matrix: math.Matrix3x3 = [
          [1 + rand(), rand(), rand()],
          [rand(), 1 + rand(), rand()],
          [rand(), rand(), 1 + rand()],
        ]
        const inv = math.inverse_3x3(matrix)
        const identity = math.dot(matrix, inv)
        for (let row_idx = 0; row_idx < 3; row_idx++) {
          for (let col_idx = 0; col_idx < 3; col_idx++) {
            expect(identity[row_idx][col_idx]).toBeCloseTo(row_idx === col_idx ? 1 : 0, 10)
          }
        }
        expect(math.det_3x3(inv)).toBeCloseTo(1 / math.det_3x3(matrix), 10)
      }
    })
  })

  describe(`reciprocal_lattice`, () => {
    // oxfmt-ignore
    const lattices: [string, math.Matrix3x3][] = [
      [`cubic`, [[5, 0, 0], [0, 5, 0], [0, 0, 5]]],
      [`fcc primitive`, [[0, 2.5, 2.5], [2.5, 0, 2.5], [2.5, 2.5, 0]]],
      [`triclinic`, [[4.2, 0, 0], [1.1, 5.3, 0], [-0.7, 1.9, 6.4]]],
      [`nm-scale cell`, [[0.42, 0, 0], [0.11, 0.53, 0], [-0.07, 0.19, 0.64]]],
    ]
    it.each(lattices)(
      `%s: a_i · b_j = δ_ij (2π δ_ij with two_pi) and B(B(A)) = A`,
      (_name, lattice) => {
        for (const two_pi of [false, true]) {
          const recip = math.reciprocal_lattice(lattice, { two_pi })
          const scale = two_pi ? 2 * Math.PI : 1
          // A · Bᵀ = scale · I
          const products = math.dot(lattice, math.transpose_3x3(recip))
          const expected = lattice.map((_row, idx_i) =>
            [0, 1, 2].map((idx_j) => expect.closeTo(idx_i === idx_j ? scale : 0, 12)),
          )
          expect(products).toStrictEqual(expected)
        }
        const twice = math.reciprocal_lattice(math.reciprocal_lattice(lattice))
        expect(twice).toStrictEqual(
          lattice.map((row) => row.map((val) => expect.closeTo(val, 12))),
        )
      },
    )

    it(`is the Cartesian→fractional matrix used by create_cart_to_frac`, () => {
      const lattice = lattices[2][1]
      const cart: math.Vec3 = [1.3, -0.4, 2.9]
      expect(math.mul_3x3_vec3(math.reciprocal_lattice(lattice), cart)).toStrictEqual(
        math
          .create_cart_to_frac(lattice)(cart)
          .map((val) => expect.closeTo(val, 14)),
      )
    })

    it(`throws for a singular lattice`, () => {
      // oxfmt-ignore
      expect(() => math.reciprocal_lattice([[1, 0, 0], [2, 0, 0], [0, 0, 1]])).toThrow(/singular/)
    })
  })
})

// oxfmt-ignore
test.each([
  [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], 1, `identity`],
  [[[0, 0, 0], [0, 0, 0], [0, 0, 0]], 0, `zero`],
  [[[1, 2, 3], [2, 4, 6], [3, 6, 9]], 0, `singular`],
  [[[2, 0, 0], [0, 3, 0], [0, 0, 4]], 24, `diagonal`],
  [[[1, 2, 3], [0, 4, 5], [0, 0, 6]], 24, `upper triangular`],
  [[[0, -1, 0], [1, 0, 0], [0, 0, 1]], 1, `rotation`],
  [[[1, 2, 3], [0, 1, 4], [5, 6, 0]], 1, `positive det`],
  [[[2, 1, 1], [1, 3, 2], [1, 0, 0]], -1, `negative det`],
])(`det_3x3 and det_nxn agree: $3`, (matrix, expected) => {
  expect(math.det_3x3(matrix as math.Matrix3x3)).toBeCloseTo(expected, 10)
  expect(math.det_nxn(matrix)).toBeCloseTo(expected, 10)
})

// oxfmt-ignore
test.each([
  { values: [], expected: 0, desc: `empty array` },
  { values: [5], expected: 0, desc: `single value` },
  { values: [5, 5, 5, 5], expected: 0, desc: `constant values` },
  { values: [10, 20], expected: 1 / 3, desc: `simple case` }, // std=5, mean=15, CoV=5/15=1/3
  { values: [1, 2, 3, 4, 5], expected: Math.sqrt(2) / 3, desc: `sequential values` }, // std=sqrt(2), mean=3
  { values: [-2, -1, 0, 1, 2], expected: Infinity, desc: `zero mean varying` },
  // scale-free: the same spread as [1, 2, 3], not its bare std of 8e-12
  { values: [1e-11, 2e-11, 3e-11], expected: Math.sqrt(2 / 3) / 2, desc: `tiny values` },
  // std=sqrt(20000/3), mean=200
  { values: [100, 200, 300], expected: Math.sqrt(20000 / 3) / 200, desc: `large values` },
])(`$desc: get_coefficient_of_variation($values) = $expected`, ({ values, expected }) => {
  expect(math.get_coefficient_of_variation(values)).toBeCloseTo(expected, 3)
})

test.each([
  [1, [0, 2], true],
  [1, [2, 0], true], // inverted range
  [0, [0, 2], true], // closed ends
  [2, [2, 0], true],
  [3, [0, 2], false],
  [NaN, [0, 2], false],
] as const)(`in_range(%f, %j) = %s`, (value, range, expected) => {
  expect(math.in_range(value, [...range])).toBe(expected)
})

test.each([
  [[true, false, true], true],
  [[true, true], false],
  [[true, true, true, true], false],
  [Array<boolean>(3), false],
  [[1, 0, 1], false],
  [new Uint8Array([1, 0, 1]), false],
  [null, false],
])(`is_pbc(%j) = %s`, (value, expected) => {
  expect(math.is_pbc(value)).toBe(expected)
})

test.each([
  [[1, -0, 3], true, true],
  [new Float64Array([1, 2, 3]), true, false], // typed arrays are only array-like
  [{ length: 3, 0: 1, 1: 2, 2: 3 }, true, false],
  [[1, NaN, 3], false, false],
  [[Infinity, 0, 0], false, false],
  [[`1`, 2, 3], false, false], // no string coercion
  [Object.assign([], { 0: 1, 2: 3, length: 3 }), false, false], // sparse hole at 1
  [[1, 2], false, false],
  [[1, 2, 3, 4], false, false],
  [null, false, false],
])(`is_finite_vec3_like(%j) = %s, is_finite_vec3 = %s`, (value, like, vec3) => {
  expect(math.is_finite_vec3_like(value)).toBe(like)
  expect(math.is_finite_vec3(value)).toBe(vec3)
  const row = [0, 0, 1]
  expect(math.is_finite_matrix3x3([row, row, value])).toBe(vec3)
})

// oxfmt-ignore
test.each([
  [[[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0]]],
  [[[1, 0, 0], [0, 1, 0]]],
  [`not an array`],
  [null],
  [[1, 0, 0]],
  [Object.assign([], { 0: [1, 0, 0], 2: [0, 0, 1], length: 3 })], // sparse row
  [{ 0: [1, 0, 0], 1: [0, 1, 0], 2: [0, 0, 1], length: 3 }], // array-like, not an array
])(`is_finite_matrix3x3 rejects %j`, (value) => {
  expect(math.is_finite_matrix3x3(value)).toBe(false)
})

// mean / sample_std / median agree with the textbook definitions and with d3-array
test.each([
  { values: [1, 2, 3, 4], mean: 2.5, std: Math.sqrt(5 / 3), median: 2.5 },
  { values: [7], mean: 7, std: 0, median: 7 },
  { values: [3, 1, 2], mean: 2, std: 1, median: 2 },
  { values: [9, 1, 1, 1], mean: 3, std: 4, median: 1 },
  { values: [-2, 2], mean: 0, std: Math.SQRT2 * 2, median: 0 },
  { values: [], mean: NaN, std: 0, median: NaN },
])(`descriptive stats of $values`, ({ values, mean, std, median }) => {
  expect(math.mean(values)).toBe(mean)
  expect(math.sample_std(values)).toBeCloseTo(std, 12)
  const quantile = (prob: number) => d3_quantile(values, prob) ?? NaN
  expect(math.median(Object.freeze(values))).toBe(quantile(0.5))
  const deviations = values.map((value) => Math.abs(value - median))
  const mad = d3_quantile(deviations, 0.5) ?? NaN
  expect(math.median_and_mad([...values])).toStrictEqual([median, mad])
  if (values.length)
    expect(math.iqr_unordered([...values])).toBe(quantile(0.75) - quantile(0.25))
})

describe(`det_nxn`, () => {
  // oxfmt-ignore
  test.each([
    [`empty matrix`, [], 1],
    [`1x1`, [[5]], 5],
    [`1x1 negative`, [[-3]], -3],
    [`2x2`, [[1, 2], [3, 4]], -2],
    [`2x2 positive det`, [[4, 6], [3, 8]], 14],
  ] as [string, number[][], number][])(`%s -> det=%d`, (_name, matrix, expected) => {
    expect(math.det_nxn(matrix)).toBeCloseTo(expected, 10)
  })

  // 5x5 and 6x6 for N-element convex hulls
  const make_diagonal = (size: number, diag_at: (idx: number) => number) =>
    Array.from({ length: size }, (_row, row) =>
      Array.from({ length: size }, (_col, col) => (row === col ? diag_at(row) : 0)),
    )

  const factorial = (num: number): number => (num <= 1 ? 1 : num * factorial(num - 1))

  test.each([5, 6])(`%dx%d diagonal: det=1 for identity, det=n! for 1..n`, (size) => {
    expect(math.det_nxn(make_diagonal(size, () => 1))).toBeCloseTo(1, 10)
    expect(math.det_nxn(make_diagonal(size, (idx) => idx + 1))).toBeCloseTo(
      factorial(size),
      10,
    )
    // row-relative singularity test: one tiny row is well-posed, not singular
    const tiny = math.det_nxn(make_diagonal(size, (idx) => (idx === 0 ? 1e-20 : 1)))
    expect(tiny / 1e-20).toBeCloseTo(1, 12)
  })

  test(`5x5 singular matrix → det=0`, () => {
    const singular = Array.from({ length: 5 }, (_row, idx) =>
      Array.from({ length: 5 }, (_col, jdx) => idx + jdx + 1),
    )
    expect(math.det_nxn(singular)).toBeCloseTo(0, 5)
    // A NaN entry must not disable the singularity check: with a Math.max scan the pivot floor
    // is NaN, every `max_val <= floor` is false, and det_nxn returns NaN instead of 0.
    const with_nan = singular.map((row) => [...row])
    with_nan[0][1] = NaN
    expect(math.det_nxn(with_nan)).toBe(0)
  })

  test(`throws for non-square matrix`, () => {
    // oxfmt-ignore
    expect(() => math.det_nxn([[1, 2, 3], [4, 5, 6]])).toThrow(/square matrix/)
    // oxfmt-ignore
    expect(() => math.det_nxn([[1, 2], [3, 4], [5, 6]])).toThrow(/square matrix/)
  })

  test(`numerical stability for near-singular matrix`, () => {
    // Matrix with small but non-zero determinant
    // oxfmt-ignore
    const near_singular = [
      [1, 1, 1, 1, 1], [1, 1.0001, 1, 1, 1], [1, 1, 1.0001, 1, 1],
      [1, 1, 1, 1.0001, 1], [1, 1, 1, 1, 1.0001],
    ]
    // matrix = ones + diag(0, d, d, d, d) with d = 1e-4; matrix determinant lemma with the
    // singular diagonal gives det = d^4 = 1e-16 exactly. LU with cond ~ 5e4 lands within
    // ~eps*cond ~ 1e-11 relative (observed 4e-13), so 5e-27 absolute is a loose bound that
    // still rejects both 0 and any O(eps) garbage
    expect(math.det_nxn(near_singular)).toBeCloseTo(1e-16, 26)
  })

  test.each([
    [[2, 0, 0, 0], [0, 3, 0, 0], [0, 0, 4, 0], [0, 0, 0, 5], 120, `diagonal`],
    [[1, 2, 3, 4], [0, 5, 6, 7], [0, 0, 8, 9], [0, 0, 0, 10], 400, `upper triangular`],
    [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], 0, `singular`],
    [[3, 1, 0, 2], [1, 4, 2, 1], [0, 2, 5, 3], [2, 1, 3, 6], 112, `symmetric PD`],
    [[1, 2, 3, 4], [2, 3, 4, 1], [3, 4, 1, 2], [4, 1, 2, 3], 160, `general`],
    [[1e10, 0, 0, 0], [0, 1e10, 0, 0], [0, 0, 1e10, 0], [0, 0, 0, 1e10], 1e40, `large`],
  ])(`4x4 fast path: %s`, (row_0, row_1, row_2, row_3, expected) => {
    expect(math.det_nxn([row_0, row_1, row_2, row_3])).toBeCloseTo(expected, 10)
  })
})

describe(`cross_3d`, () => {
  test.each([
    [[1, 0, 0], [0, 1, 0], [0, 0, 1], `x × y = z`],
    [[1, 0, 0], [0, 0, 1], [0, -1, 0], `x × z = -y`],
    [[1, 0, 0], [-1, 0, 0], [0, 0, 0], `anti-parallel`],
    [[2, 3, 4], [5, 6, 7], [-3, 6, -3], `general`],
    [[0, 0, 0], [1, 2, 3], [0, 0, 0], `zero vector`],
    [[1e10, 0, 0], [0, 1e10, 0], [0, 0, 1e20], `large numbers`],
  ])(`%s`, (vector_1, vector_2, expected) => {
    const result = math.cross_3d(vector_1, vector_2)
    // For large values (≥1e10), use lower precision due to floating-point precision limits
    const precision = expected.some((val) => Math.abs(val) >= 1e10) ? 5 : 10
    expect(result).toStrictEqual(expected.map((val) => expect.closeTo(val, precision)))
  })

  test(`mathematical properties`, () => {
    const vec_a: Vec3 = [2, 3, 4]
    const vec_b: Vec3 = [5, 6, 7]
    const vec_c: Vec3 = [1, 2, 3]
    const cross_ab = math.cross_3d(vec_a, vec_b)
    const cross_ba = math.cross_3d(vec_b, vec_a)

    // Anti-commutative: a × b = -(b × a)
    expect(cross_ab).toStrictEqual(cross_ba.map((val) => expect.closeTo(-val, 10)))

    // Orthogonality: (a × b) ⊥ a and (a × b) ⊥ b
    expect(math.dot(cross_ab, vec_a)).toBeCloseTo(0, 10)
    expect(math.dot(cross_ab, vec_b)).toBeCloseTo(0, 10)

    // Distributive: a × (b + c) = a × b + a × c
    const left = math.cross_3d(vec_a, math.add(vec_b, vec_c))
    const right = math.add(cross_ab, math.cross_3d(vec_a, vec_c))
    expect(left).toStrictEqual(right.map((val) => expect.closeTo(val, 10)))
  })
})

describe(`cell_heights`, () => {
  // oxfmt-ignore
  test.each([
    [`unit cube`, [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [1, 1, 1]],
    [`orthorhombic → vector lengths`, [[2, 0, 0], [0, 3, 0], [0, 0, 4]], [2, 3, 4]],
    // Oblique: heights drop below the vector lengths (|a|=2, |b|=√5, |c|=3) on the
    // two sheared axes; the orthogonal c-axis stays at 3.
    [`oblique`, [[2, 0, 0], [1, 2, 0], [0, 0, 3]], [12 / Math.sqrt(45), 2, 3]],
  ] satisfies [string, math.Matrix3x3, Vec3][])(`%s`, (_name, matrix, expected) => {
    const heights = math.cell_heights(matrix)
    expect(heights).toStrictEqual(expected.map((val) => expect.closeTo(val, 12)))
    // Height is never larger than the corresponding lattice vector length
    heights.forEach((height_value, idx) => expect(height_value).toBeLessThanOrEqual(Math.hypot(...matrix[idx])))
  })

  test(`degenerate (zero-volume) cell → Infinity heights`, () => {
    // parallel a, b → no enclosed volume → ill-defined heights
    // oxfmt-ignore
    const heights = math.cell_heights([[1, 0, 0], [2, 0, 0], [0, 0, 1]])
    expect(heights).toStrictEqual([Infinity, Infinity, Infinity])
  })
})

describe(`frac_cutoff_per_axis`, () => {
  // oxfmt-ignore
  test.each([
    // Orthorhombic: pad = dist / vector length
    [`orthorhombic`, [[2, 0, 0], [0, 3, 0], [0, 0, 4]], [5 / 2, 5 / 3, 5 / 4]],
    // Degenerate (zero-volume) cell → 0 pad (no images)
    [`degenerate`, [[1, 0, 0], [2, 0, 0], [0, 0, 1]], [0, 0, 0]],
    // Oblique: pad = dist / height, which exceeds the naive dist / |vec| on the sheared a and
    // b axes, so neighbors the old 5/|vec| cutoff missed get imaged
    [`oblique`, [[2, 0, 0], [1, 2, 0], [0, 0, 3]], [(5 * Math.sqrt(45)) / 12, 5 / 2, 5 / 3]],
  ] satisfies [string, math.Matrix3x3, Vec3][])(`%s`, (_name, matrix, expected) => {
    expect(math.frac_cutoff_per_axis(matrix, 5)).toStrictEqual(
      expected.map((val) => expect.closeTo(val, 12)),
    )
  })
})

test.each([
  [0, 10, 0, 0, `t=0 returns start`],
  [0, 10, 1, 10, `t=1 returns end`],
  [0, 10, 0.5, 5, `t=0.5 returns midpoint`],
  [-5, 5, 0.5, 0, `negative to positive midpoint`],
  [10, 0, 0.5, 5, `reversed order midpoint`],
  [0, 10, 2, 20, `extrapolation t>1`],
  [0, 10, -0.5, -5, `extrapolation t<0`],
])(`lerp(%f, %f, %f) = %f - %s`, (start, end, fraction, expected) => {
  expect(math.lerp(start, end, fraction)).toBeCloseTo(expected)
})

// oxfmt-ignore
it.each([
  [[0, 0, 0], [10, 20, 30], 0, [0, 0, 0]],
  [[0, 0, 0], [10, 20, 30], 1, [10, 20, 30]],
  [[0, 0, 0], [10, 20, 30], 0.5, [5, 10, 15]],
  [[-10, -20, -30], [10, 20, 30], 0.5, [0, 0, 0]],
] as [Vec3, Vec3, number, Vec3][])(`lerp_vec3(%j, %j, %d) = %j`, (start, end, fraction, expect_v) => {
  expect(math.lerp_vec3(start, end, fraction)).toStrictEqual(expect_v)
})

describe(`normalize_vec`, () => {
  const inv_sqrt3 = 1 / Math.sqrt(3)
  // oxfmt-ignore
  it.each([
    [`x-axis vector`, [5, 0, 0], undefined, [1, 0, 0]],
    [`diagonal vector`, [1, 1, 1], undefined, [inv_sqrt3, inv_sqrt3, inv_sqrt3]],
    [`zero vector → zeros`, [0, 0, 0], undefined, [0, 0, 0]],
    [`zero vector → fallback`, [0, 0, 0], [0, 1, 0], [0, 1, 0]],
  ] as [string, Vec3, Vec3 | undefined, Vec3][])(`%s`, (_name, vec, fallback, expected) => {
    const result = math.normalize_vec(vec, fallback)
    expect(result).toStrictEqual(expected.map((val) => expect.closeTo(val, 10)))
  })
})

// u ⟂ v ⟂ normal, all unit length, right-handed (u × v = normal); the x-axis normal takes
// the ŷ reference since x̂ would be parallel
it.each<[Vec3]>([[[0, 0, 1]], [[1, 0, 0]], [[0.95, 0.2, 0.1]], [[-0.6, 0.48, 0.64]]])(
  `compute_in_plane_basis(%j) is an orthonormal right-handed frame`,
  (raw) => {
    const normal = math.normalize_vec(raw)
    const [u_vec, v_vec] = math.compute_in_plane_basis(normal)
    expect(Math.hypot(...u_vec)).toBeCloseTo(1, 12)
    expect(Math.hypot(...v_vec)).toBeCloseTo(1, 12)
    expect(math.dot(u_vec, normal)).toBeCloseTo(0, 12)
    expect(math.dot(v_vec, normal)).toBeCloseTo(0, 12)
    expect(math.dot(u_vec, v_vec)).toBeCloseTo(0, 12)
    expect(math.cross_3d(u_vec, v_vec)).toStrictEqual(
      normal.map((val) => expect.closeTo(val, 12)),
    )
  },
)

describe(`create_frac_to_cart and create_cart_to_frac`, () => {
  // oxfmt-ignore
  const cubic: math.Matrix3x3 = [[5, 0, 0], [0, 5, 0], [0, 0, 5]]
  // oxfmt-ignore
  const triclinic: math.Matrix3x3 = [[5, 0, 0], [2.5, 4.33, 0], [1, 1, 4]]
  // oxfmt-ignore
  const hexagonal: math.Matrix3x3 = [[4, 0, 0], [2, 3.464, 0], [0, 0, 8]]

  // oxfmt-ignore
  test.each([
    { frac: [0, 0, 0], lattice: cubic, expected: [0, 0, 0], desc: `origin` },
    { frac: [0.5, 0.5, 0.5], lattice: cubic, expected: [2.5, 2.5, 2.5], desc: `body center` },
    { frac: [0.5, 0.5, 0], lattice: hexagonal, expected: [3, 1.732, 0], desc: `hexagonal face` },
    { frac: [1, 1, 1], lattice: triclinic, expected: [8.5, 5.33, 4], desc: `triclinic corner` },
  ])(`create_frac_to_cart: $desc`, ({ frac, lattice, expected }) => {
    const result = math.create_frac_to_cart(lattice)(frac as Vec3)
    result.forEach((val, idx) => expect(val).toBeCloseTo(expected[idx], 2))
    const target = [...frac] as Vec3
    expect(math.create_frac_to_cart(lattice)(target, target)).toBe(target)
    expect(target).toStrictEqual(result)
  })

  test.each([
    { lattice: cubic, name: `cubic` },
    { lattice: triclinic, name: `triclinic` },
    { lattice: hexagonal, name: `hexagonal` },
  ])(`round-trips frac↔cart for $name`, ({ lattice }) => {
    const frac_to_cart = math.create_frac_to_cart(lattice)
    const cart_to_frac = math.create_cart_to_frac(lattice)
    const frac: Vec3 = [0.25, 0.5, 0.75]
    cart_to_frac(frac_to_cart(frac)).forEach((val, idx) =>
      expect(val).toBeCloseTo(frac[idx], 10),
    )
    const cart: Vec3 = [2.5, 3.5, 1.5]
    const fractional = cart_to_frac(cart)
    const target = [...cart] as Vec3
    expect(cart_to_frac(target, target)).toBe(target)
    expect(target).toStrictEqual(fractional)
    frac_to_cart(cart_to_frac(cart)).forEach((val, idx) =>
      expect(val).toBeCloseTo(cart[idx], 10),
    )
  })
})

describe(`point_in_polygon`, () => {
  // oxfmt-ignore
  const square: Vec2[] = [[0, 0], [4, 0], [4, 4], [0, 4]]
  // oxfmt-ignore
  const tri: Vec2[] = [[0, 0], [10, 0], [5, 10]]

  // oxfmt-ignore
  test.each([
    { point_x: 2, point_y: 2, poly: square, expected: true, label: `inside square` },
    { point_x: 5, point_y: 5, poly: square, expected: false, label: `outside square` },
    { point_x: 5, point_y: 3, poly: tri, expected: true, label: `inside triangle` },
    { point_x: 0, point_y: 10, poly: tri, expected: false, label: `outside triangle` },
    { point_x: 0, point_y: 0, poly: [] as Vec2[], expected: false, label: `empty polygon` },
    { point_x: 0, point_y: 0, poly: [[0, 0], [1, 1]] as Vec2[], expected: false, label: `< 3 vertices` },
  ])(`$label`, ({ point_x, point_y, poly, expected }) => {
    expect(math.point_in_polygon(point_x, point_y, poly)).toBe(expected)
  })
})

// oxfmt-ignore
test.each([
  { name: `unit square`, pts: [[0, 0], [1, 0], [1, 1], [0, 1]], min: [0, 0], max: [1, 1], width: 1, height: 1 },
  { name: `negative coords`, pts: [[-3, -2], [1, 4]], min: [-3, -2], max: [1, 4], width: 4, height: 6 },
  { name: `empty`, pts: [], min: [0, 0], max: [0, 0], width: 0, height: 0 },
  { name: `single point`, pts: [[5, 7]], min: [5, 7], max: [5, 7], width: 0, height: 0 },
])(`compute_bounding_box_2d: $name`, ({ name: _name, pts, ...expected }) => {
  expect(math.compute_bounding_box_2d(pts as Vec2[])).toStrictEqual(expected)
})

describe(`solve_linear_system`, () => {
  // Every fast path (1x1 via LU, 2x2 Cramer, 3x3 inverse) plus general LU, each checked by
  // substituting the solution back. The 1e-8-scaled copies pin the scale-invariant
  // singularity test: an absolute pivot threshold returned null for all of them.
  // oxfmt-ignore
  const systems: [string, number[][], number[]][] = [
    [`1x1`, [[3]], [9]],
    [`2x2`, [[2, 1], [1, 3]], [3, 5]],
    [`3x3`, [[4, -2, 1], [3, 6, -4], [2, 1, 8]], [12, -25, 32]],
    [`5x5`, [[2, 1, 0, 0, 1], [1, 3, 1, 0, 0], [0, 1, 4, 1, 0], [0, 0, 1, 5, 1], [1, 0, 0, 1, 6]],
      [1, 2, 3, 4, 5]],
    // a row-relative singularity floor keeps these well-posed; a global-max one rejected 4x4
    [`diag(1e-20, 1, 1)`, [[1e-20, 0, 0], [0, 1, 0], [0, 0, 1]], [1, 2, 3]],
    [`diag(1e-20, 1, 1, 1)`, [[1e-20, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], [1, 2, 3, 4]],
  ]
  test.each(systems)(`solves %s and its 1e-8-scaled copy`, (_name, coefficients, rhs) => {
    for (const factor of [1, 1e-8]) {
      const scaled = coefficients.map((row) => row.map((val) => val * factor))
      const solution = math.solve_linear_system(scaled, rhs)
      if (!solution) throw new Error(`expected a solution at scale ${factor}`)
      expect(math.dot(scaled, solution)).toStrictEqual(
        rhs.map((val) => expect.closeTo(val, 8)),
      )
    }
  })

  // oxfmt-ignore
  test.each([
    [`non-square`, [[1, 2, 3], [4, 5, 6]], [1, 2]],
    [`rhs length mismatch`, [[1, 2], [3, 4]], [1]],
    [`singular 2x2`, [[1, 2], [2, 4]], [1, 2]],
    [`singular 3x3`, [[1, 2, 3], [2, 4, 6], [1, 0, 1]], [1, 2, 3]],
    [`singular 5x5 (row 3 = row 1 + row 2)`,
      [[1, 0, 0, 0, 1], [0, 1, 0, 0, 1], [1, 1, 0, 0, 2], [0, 0, 0, 1, 0], [0, 0, 1, 0, 0]],
      [1, 1, 2, 1, 1]],
    // Cramer and LU returned all-NaN arrays here while the 3x3 inverse returned null
    [`NaN in 2x2`, [[NaN, 1], [1, 1]], [1, 2]],
    [`NaN in 3x3`, [[NaN, 1, 0], [1, 1, 0], [0, 0, 1]], [1, 2, 3]],
    [`NaN in 5x5`, [[NaN, 0, 0, 0, 0], [0, 1, 0, 0, 0], [0, 0, 1, 0, 0], [0, 0, 0, 1, 0], [0, 0, 0, 0, 1]],
      [1, 1, 1, 1, 1]],
    [`NaN rhs in 2x2`, [[2, 1], [1, 3]], [NaN, 5]],
    [`NaN rhs in 3x3`, [[4, -2, 1], [3, 6, -4], [2, 1, 8]], [12, NaN, 32]],
    [`Infinity rhs in 5x5`, [[2, 1, 0, 0, 1], [1, 3, 1, 0, 0], [0, 1, 4, 1, 0], [0, 0, 1, 5, 1], [1, 0, 0, 1, 6]],
      [1, 2, Infinity, 4, 5]],
  ])(`returns null for %s`, (_name, coefficients, rhs) => {
    expect(math.solve_linear_system(coefficients, rhs)).toBeNull()
  })
})

describe(`convex_hull_2d`, () => {
  // oxfmt-ignore
  test.each([
    // last point is interior, so the hull keeps only the 5 outer vertices
    [`pentagon with interior point`, [[0, 0], [4, 0], [5, 3], [2.5, 5], [0, 3], [2.5, 2]], 5],
    [`duplicate points`, [[0, 0], [1, 0], [1, 0], [0, 1], [0, 1]], 3],
    // collinear interior points have zero cross product and are dropped from the chain
    [`collinear points`, [[0, 0], [1, 1], [3, 3], [2, 2]], 2],
    // fully degenerate input collapses to a zero-length segment (both chain endpoints)
    [`all same point`, [[3, 3], [3, 3], [3, 3]], 2],
  ] as [string, Vec2[], number][])(`%s -> %i vertices`, (_name, pts, expected_len) => {
    expect(math.convex_hull_2d(pts)).toHaveLength(expected_len)
  })

  test(`counter-clockwise winding`, () => {
    // oxfmt-ignore
    const hull = math.convex_hull_2d([[0, 0], [1, 0], [1, 1], [0, 1]])
    // Shoelace signed area should be positive for CCW
    expect(math.polygon_signed_area(hull)).toBeGreaterThan(0)
  })
})

// oxfmt-ignore
test.each([
  [`face z=0`, [0, 0, 1], 0, 4],
  [`face z=1`, [0, 0, 1], 1, 4],
  [`interior square`, [0, 0, 1], 0.5, 4],
  [`touching only the edge x=y=0`, [1, 1, 0], 0, 0],
  [`diagonal rectangle through two edges`, [1, 1, 0], 1, 4],
  [`touching only the vertex 0`, [1, 1, 1], 0, 0],
  [`triangle through three vertices`, [1, 1, 1], 1, 3],
  [`regular hexagon`, [1, 1, 1], 1.5, 6],
  [`non-unit normal (same hexagon)`, [2, 2, 2], 3, 6],
  [`flipped normal (same hexagon, reverse winding)`, [-1, -1, -1], -1.5, 6],
  [`just past the far vertex`, [1, 1, 1], 3 + 1e-8, 0],
  [`missing the cube`, [0, 1, 0], -0.5, 0],
] as [string, Vec3, number, number][])(
  `plane_polyhedron_section: %s -> %i corners`,
  (_name, normal, offset, n_corners) => {
    const polygon = math.plane_polyhedron_section(math.UNIT_CUBE_EDGES, normal, offset)
    expect(polygon).toHaveLength(n_corners)
    for (const [idx, corner] of polygon.entries()) {
      expect(math.dot(normal, corner)).toBeCloseTo(offset, 12)
      // counter-clockwise about the normal: every consecutive turn points along it
      const [next, after] = [1, 2].map((step) => polygon[(idx + step) % n_corners])
      const turn = math.cross_3d(math.subtract(next, corner), math.subtract(after, next))
      expect(math.dot(turn, normal)).toBeGreaterThan(0)
    }
  },
)

// oxfmt-ignore
test.each(([
  [`rectangle`, [[0, 0], [4, 0], [4, 2], [0, 2]], [2, 1]],
  // zero signed area, so the shoelace formula falls back to the vertex average
  [`degenerate collinear polygon`, [[0, 0], [1, 0], [2, 0]], [1, 0]],
  [`triangle`, [[0, 0], [3, 0], [0, 3]], [1, 1]],
  [`single vertex`, [[5, 10]], [5, 10]],
  [`two vertices`, [[0, 0], [10, 10]], [5, 5]],
  [`empty polygon (must not throw)`, [], [0, 0]],
  // the collinear (1, 0) pulls the vertex average to y = 0.8
  [`pentagon with a collinear vertex`, [[0, 0], [1, 0], [2, 0], [2, 2], [0, 2]], [1, 1]],
] as [string, Vec2[], Vec2][]).flatMap(([name, ...row]) => [1, 1e-6].map((scale) => [name, scale, ...row] as const)))(
  `polygon_centroid: %s at scale %s`,
  (_name, scale, vertices, expected) => {
    const scaled = vertices.map(([x_val, y_val]): Vec2 => [x_val * scale, y_val * scale])
    expect(math.polygon_centroid(scaled)).toStrictEqual(
      expected.map((val) => expect.closeTo(val * scale, 6 - Math.log10(scale))),
    )
  },
)

describe(`polygon_signed_area and polygon_label_point`, () => {
  // oxfmt-ignore
  const square: Vec2[] = [[0, 0], [1, 0], [1, 1], [0, 1]]
  // The collinear midpoint makes the vertex average differ from the area centroid.
  const extra_vertex: Vec2[] = [square[0], [0.5, 0], ...square.slice(1)]
  // oxfmt-ignore
  const c_shape: Vec2[] = [[0, 0], [3, 0], [3, 1], [1, 1], [1, 2], [3, 2], [3, 3], [0, 3]]

  test(`signed area accounts for concavity`, () => {
    expect(math.polygon_signed_area(c_shape)).toBe(7)
  })

  test.each<[number, number, Vec2[]]>([
    [0, 10, square],
    [1e9, 2, extra_vertex],
    [-1e9, 2, extra_vertex],
  ])(`square at %d with side %d retains its geometry`, (offset, size, vertices) => {
    const polygon = vertices.map(([col, row]): Vec2 => [
      offset + col * size,
      offset + row * size,
    ])
    const center = [offset + size / 2, offset + size / 2]
    expect(math.polygon_signed_area(polygon)).toBe(size ** 2)
    expect(math.polygon_signed_area(polygon.toReversed())).toBe(-(size ** 2))
    expect(math.polygon_centroid(polygon)).toStrictEqual(center)
    expect(math.polygon_label_point(polygon)).toStrictEqual({
      at: center,
      width: size,
      height: size,
    })
  })

  // L-shape: area 36, centroid (29/9, 29/9) lies in the notch outside the polygon, so the
  // anchor moves to the middle of the horizontal span through the centroid's height
  test(`polygon_label_point moves into a concave L-shaped region`, () => {
    // oxfmt-ignore
    const l_shape: Vec2[] = [[0, 0], [10, 0], [10, 2], [2, 2], [2, 10], [0, 10]]
    const anchor = math.polygon_label_point(l_shape)
    if (!anchor) throw new Error(`no anchor for the L-shape`)
    // centroid y is 116/36; a few flops on O(10) values: 12 digits is far above f64 eps
    expect(anchor.at[0]).toBeCloseTo(1, 12)
    expect(anchor.at[1]).toBeCloseTo(116 / 36, 12)
    expect(math.point_in_polygon(anchor.at[0], anchor.at[1], l_shape)).toBe(true)
    expect(anchor.width).toBeCloseTo(2, 12)
    // centered on the anchor, which sits below the middle of the 10 high upright
    expect(anchor.height).toBeCloseTo((2 * 116) / 36, 12)
  })

  // oxfmt-ignore
  test.each([
    [`fewer than 3 vertices`, [[0, 0], [1, 1]]],
    [`collinear`, [[0, 0], [1, 1], [2, 2]]],
  ] satisfies [string, Vec2[]][])(`polygon_label_point is null for %s`, (_label, vertices) => {
    expect(math.polygon_label_point(vertices)).toBeNull()
  })

  // The degeneracy check is relative to the bounding box, so the label point of a C-shape
  // whose centroid falls in its notch stays inside at any scale (an absolute area threshold
  // returned a point outside at 1e-6)
  test.each([1, 1e-6, 1e6])(`C-shape label point stays inside at scale %d`, (scale) => {
    const scaled = c_shape.map(([coord_x, coord_y]): Vec2 => [
      coord_x * scale,
      coord_y * scale,
    ])
    const anchor = math.polygon_label_point(scaled)
    if (!anchor) throw new Error(`no label point at scale ${scale}`)
    expect(math.point_in_polygon(anchor.at[0], anchor.at[1], scaled)).toBe(true)
    // relative to the scale, a handful of flops: 12 digits sits far above f64 eps
    expect(anchor.at[0] / scale).toBeCloseTo(0.5, 12)
  })
})

describe(`merge_coplanar_triangles`, () => {
  // Nothing to merge: output keeps the input vertex set (order may differ within a fan)
  // oxfmt-ignore
  test.each([
    [`empty input`, [], 0],
    [`single triangle on the xy-plane`, [0, 0, 0, 1, 0, 0, 0, 1, 0], 9],
    // Two triangles sharing edge (0,0,0)-(1,0,0) but at 90° dihedral
    [`two non-coplanar adjacent triangles`,
      [0, 0, 0, 1, 0, 0, 0.5, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, 0, 1], 18],
    // All 3 vertices are the same point
    [`degenerate zero-area triangle`, [1, 1, 1, 1, 1, 1, 1, 1, 1], 9],
  ] as [string, number[], number][])(`%s passes through`, (_name, coords, expected_len) => {
    const input = new Float32Array(coords)
    const result = math.merge_coplanar_triangles(input)
    expect(result).toBeInstanceOf(Float32Array)
    expect(result).toHaveLength(expected_len)
    expect(same_vertex_set(extract_triangle_verts(input), extract_triangle_verts(result)))
      .toBe(true)
  })

  // DoubleSide rendering hides an inward face on screen, but exported geometry and anything that
  // culls by winding gets a corrupt mesh
  test(`keeps every face of a closed cube wound outward`, () => {
    // oxfmt-ignore
    const corners: Vec3[] = [
      [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
    ]
    // oxfmt-ignore
    const quads = [
      [0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [0, 4, 7, 3], [1, 2, 6, 5],
    ]
    const coords: number[] = []
    for (const [corner_a, bounds, corner_c, corner_d] of quads) {
      for (const idx of [corner_a, bounds, corner_c, corner_a, corner_c, corner_d])
        coords.push(...corners[idx])
    }
    const input = new Float32Array(coords)
    // the cube is centred on (0.5, 0.5, 0.5), so a face's centroid points away from it
    const outward_count = (positions: Float32Array) =>
      triangles(positions).filter((tri) => {
        const outward_dir = [0, 1, 2].map(
          (axis) => (tri[0][axis] + tri[1][axis] + tri[2][axis]) / 3 - 0.5,
        )
        return math.dot(tri_normal(tri), outward_dir) > 0
      }).length
    expect(outward_count(input)).toBe(12) // the input is wound correctly to begin with
    expect(outward_count(math.merge_coplanar_triangles(input))).toBe(12)
  })

  // Regular hexagon on z=0 centered at origin, triangulated as a fan from vertex 0
  // oxfmt-ignore
  const hex_verts: Vec3[] = [
    [1, 0, 0], [0.5, 0.866, 0], [-0.5, 0.866, 0],
    [-1, 0, 0], [-0.5, -0.866, 0], [0.5, -0.866, 0],
  ]
  // oxfmt-ignore
  const hex_input = new Float32Array([
    ...hex_verts[0], ...hex_verts[1], ...hex_verts[2],
    ...hex_verts[0], ...hex_verts[2], ...hex_verts[3],
    ...hex_verts[0], ...hex_verts[3], ...hex_verts[4],
    ...hex_verts[0], ...hex_verts[4], ...hex_verts[5],
  ])

  // Coplanar groups that merge and then re-triangulate as a fan over all hull vertices, so
  // every output triangle starts at the same fan origin
  // oxfmt-ignore
  test.each([
    // Quad A-B-C + C-D-A: the input triangles start at different vertices (A and C), so a
    // shared fan origin in the output proves the merge ran
    [`quad from two coplanar triangles`,
      new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0]),
      2 * 9, [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], 1e-4],
    // Convex hull gives 6 vertices → 4 fan triangles. 0.866 is not exact in Float32,
    // hence the looser 0.01 vertex-match tolerance.
    [`hexagonal face from four coplanar triangles`, hex_input, 4 * 9, hex_verts, 0.01],
    // Two triangles on the x=5 plane
    [`axis-aligned plane despite winding differences`,
      new Float32Array([
        5, 0, 0, 5, 1, 0, 5, 1, 1, // tri1
        5, 1, 1, 5, 0, 0, 5, 0, 1, // tri2 (opposite winding)
      ]),
      2 * 9, [[5, 0, 0], [5, 1, 0], [5, 1, 1], [5, 0, 1]], 1e-4],
    // Normal (0, 0.6, 0.8): Float32 corners leave its x component at about ±1e-8, either sign
    [`tilted plane parallel to x`,
      new Float32Array([
        0.1, 0.04, 1.22, 1.1, 0.68, 0.74, 0.1, 1.48, 0.14,
        0.1, 1.48, 0.14, -1.1, 0.76, 0.68, 0.1, 0.04, 1.22,
      ]),
      2 * 9, [[0.1, 0.04, 1.22], [1.1, 0.68, 0.74], [0.1, 1.48, 0.14], [-1.1, 0.76, 0.68]], 1e-4],
    // Pentagon A-B-C-D-E split into 3 fan triangles from A
    [`three coplanar triangles sharing a fan vertex`,
      new Float32Array([
        0, 0, 0, 2, 0, 0, 2, 1, 0, // A-B-C
        0, 0, 0, 2, 1, 0, 1, 2, 0, // A-C-D
        0, 0, 0, 1, 2, 0, 0, 1, 0, // A-D-E
      ]),
      3 * 9, [[0, 0, 0], [2, 0, 0], [2, 1, 0], [1, 2, 0], [0, 1, 0]], 1e-4],
  ] as [string, Float32Array, number, Vec3[], number][])(
    `%s`,
    (_name, input, expected_len, expected_verts, tol) => {
      const result = math.merge_coplanar_triangles(input)
      expect(result).toHaveLength(expected_len)
      const out_verts = extract_triangle_verts(result)
      for (const expected_vertex of expected_verts) {
        expect(out_verts.some((output_vertex) => vec3_close(output_vertex, expected_vertex, tol))).toBe(true)
      }
      for (let idx = 0; idx < out_verts.length; idx += 3) {
        expect(vec3_close(out_verts[idx], out_verts[0])).toBe(true)
      }
    },
  )

  test(`mixed coplanar and non-coplanar triangles`, () => {
    // Two coplanar triangles on z=0 (a quad) + one triangle on z=1
    // oxfmt-ignore
    const input = new Float32Array([
      0, 0, 0, 1, 0, 0, 1, 1, 0, // quad tri1
      0, 0, 0, 1, 1, 0, 0, 1, 0, // quad tri2
      0, 0, 1, 1, 0, 1, 0.5, 1, 1, // separate triangle on z=1
    ])
    const result = math.merge_coplanar_triangles(input)
    expect(result).toHaveLength(3 * 9)
  })

  test(`concave coplanar patch preserves total area`, () => {
    // Concave dart quad on z=0: 2 triangles, total area 1.0.
    // Regression: re-triangulating the convex hull filled the notch → area 2.0.
    const input = new Float32Array([
      0, 0, 0, 2, 0, 0, 0.5, 0.5, 0, 0, 0, 0, 0.5, 0.5, 0, 0, 2, 0,
    ])
    const area = triangles(math.merge_coplanar_triangles(input)).reduce(
      (sum, tri) => sum + 0.5 * Math.hypot(...tri_normal(tri)),
      0,
    )
    expect(area).toBeCloseTo(1.0, 6)
  })
})

describe(`gcd and Miller index reduction`, () => {
  it.each([
    [0, 0, 0],
    [0, 5, 5],
    [5, 0, 5],
    [12, 18, 6],
    [-12, 18, 6],
    [-12, -18, 6],
    [7, 13, 1],
    [2 ** 20, 2 ** 15, 2 ** 15],
  ])(`gcd(%i, %i) = %i`, (val_a, val_b, expected) => {
    expect(math.gcd(val_a, val_b)).toBe(expected)
  })

  it.each([1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 2])(
    `gcd throws for non-integer %p`,
    (val) => {
      expect(() => math.gcd(val, 6)).toThrow(/requires safe integers/)
      expect(() => math.gcd(6, val)).toThrow(/requires safe integers/)
    },
  )

  it.each([
    { values: [], expected: 0 },
    { values: [0, 0, 0], expected: 0 },
    { values: [9], expected: 9 },
    { values: [-9], expected: 9 },
    { values: [4, 6, 8], expected: 2 },
    { values: [4, 6, 9], expected: 1 },
    { values: [0, 6, 9], expected: 3 },
    { values: [-6, -9, -12], expected: 3 },
  ])(`gcd_all($values) = $expected`, ({ values, expected }) => {
    expect(math.gcd_all(values)).toBe(expected)
  })

  it.each([
    { hkl: [0, 0, 0] as Vec3, expected: [0, 0, 0] as Vec3 },
    { hkl: [1, 1, 0] as Vec3, expected: [1, 1, 0] as Vec3 },
    { hkl: [2, 2, 0] as Vec3, expected: [1, 1, 0] as Vec3 },
    { hkl: [4, 6, 8] as Vec3, expected: [2, 3, 4] as Vec3 },
    { hkl: [-2, 4, 0] as Vec3, expected: [-1, 2, 0] as Vec3 },
    { hkl: [6, -3, 9] as Vec3, expected: [2, -1, 3] as Vec3 },
  ])(`reduce_miller_indices($hkl) = $expected`, ({ hkl, expected }) => {
    expect(math.reduce_miller_indices(hkl)).toStrictEqual(expected)
  })

  it.each([
    { hkl: [0, 0, 0] as Vec3, message: `do not define a plane` },
    { hkl: [1, 0.5, 0] as Vec3, message: `must be integers, got [0.5]` },
    { hkl: [1, Number.NaN, 0] as Vec3, message: `must be integers, got [null]` },
    { hkl: [1, 0] as unknown as Vec3, message: `must be 3 numbers` },
  ])(`validate_miller_indices($hkl) throws "$message"`, ({ hkl, message }) => {
    expect(() => math.validate_miller_indices(hkl)).toThrow(message)
  })

  it(`unimodular_completion frames a primitive vector and rejects others`, () => {
    // U · vec = e₁ and det U = ±1, so rows 1 and 2 generate the whole annihilator, Gauss-reduced
    const vec: Vec3 = [5, -1, 0] // cubic [110] in a sheared cell
    const unimodular = math.unimodular_completion(vec)
    expect(math.mul_3x3_vec3(unimodular, vec)).toStrictEqual([1, 0, 0])
    expect(Math.abs(math.det_3x3(unimodular))).toBe(1)
    const [, first, second] = unimodular
    expect(2 * Math.abs(math.dot(first, second))).toBeLessThanOrEqual(math.dot(first, first))
    expect(math.dot(first, first)).toBeLessThanOrEqual(math.dot(second, second))
    expect(() => math.unimodular_completion([2, 4, 0])).toThrow(`primitive integer vector`)
  })

  // |a| = |b| hexagonal cells sit on a ±1/2 Gauss tie that float error split, so the reduction
  // swung between ±short and threw after 64 steps (make_slab(mp-12712, [0, 0, 1]))
  it.each([
    [
      `mp-12712, γ = 120°`,
      [
        [6.279279366746268, -10.876030898123462, 0],
        [6.279279366746268, 10.876030898123462, 0],
        [0, 0, 5.560004668537685],
      ],
    ],
    [`a = 2.0411, γ = 60°`, math.cell_to_lattice_matrix(2.0411, 2.0411, 5, 90, 90, 60)],
    [`a = 2.685, γ = 60°`, math.cell_to_lattice_matrix(2.685, 2.685, 5, 90, 90, 60)],
  ] as [string, math.Matrix3x3][])(
    `unimodular_completion reduces (001) of %s`,
    (_name, cell) => {
      const to_cart = math.create_frac_to_cart(cell)
      const unimodular = math.unimodular_completion([0, 0, 1], to_cart)
      expect(math.mul_3x3_vec3(unimodular, [0, 0, 1])).toStrictEqual([1, 0, 0])
      expect(Math.abs(math.det_3x3(unimodular))).toBe(1)
      const [first, second] = unimodular.slice(1).map((row) => to_cart(row))
      const norm_first = math.dot(first, first)
      expect(2 * Math.abs(math.dot(first, second))).toBeLessThanOrEqual(
        norm_first * (1 + 1e-9),
      )
      expect(norm_first).toBeLessThanOrEqual(math.dot(second, second) * (1 + 1e-9))
    },
  )

  it(`validate_miller_indices accepts unreduced indices`, () => {
    expect(() => math.validate_miller_indices([2, 2, 0])).not.toThrow()
  })

  // hexagonal a = 3, c = 5: d_100 = a·√3/2, d_001 = c, and the (100) normal is 30° off a
  it(`miller_plane_normal is the reciprocal vector with |G| = 1 / d_hkl`, () => {
    // oxfmt-ignore
    const hexagonal: math.Matrix3x3 = [[3, 0, 0], [-1.5, (3 * Math.sqrt(3)) / 2, 0], [0, 0, 5]]
    const normal_100 = math.miller_plane_normal(hexagonal, [1, 0, 0])
    expect(1 / Math.hypot(...normal_100)).toBeCloseTo((3 * Math.sqrt(3)) / 2, 12)
    const cos_to_a = math.dot(normal_100, [1, 0, 0]) / Math.hypot(...normal_100)
    expect(cos_to_a).toBeCloseTo(Math.cos(Math.PI / 6), 12)
    const normal_001 = math.miller_plane_normal(hexagonal, [0, 0, 1])
    expect(normal_001[0]).toBe(0)
    expect(normal_001[1]).toBe(0)
    expect(normal_001[2]).toBeCloseTo(1 / 5, 15)
  })
})

// === Test helpers for merge_coplanar_triangles ===

// Extract all triangle vertices as Vec3[] from flat Float32Array
const extract_triangle_verts = (positions: Float32Array): Vec3[] =>
  Array.from({ length: positions.length / 3 }, (_, idx) => [
    positions[3 * idx],
    positions[3 * idx + 1],
    positions[3 * idx + 2],
  ])

// Group the vertices of a flat position array into triangles
const triangles = (positions: Float32Array): Vec3[][] => {
  const verts = extract_triangle_verts(positions)
  return Array.from({ length: verts.length / 3 }, (_, idx) =>
    verts.slice(3 * idx, 3 * idx + 3),
  )
}

// Unnormalized right-hand normal of a triangle; its length is twice the area
const tri_normal = ([vert_a, vert_b, vert_c]: Vec3[]): Vec3 =>
  math.cross_3d(math.subtract(vert_b, vert_a), math.subtract(vert_c, vert_a))

// Check if two Vec3 are close within tolerance
const vec3_close = (vertex_a: Vec3, vertex_b: Vec3, tol = 1e-4): boolean =>
  Math.abs(vertex_a[0] - vertex_b[0]) < tol &&
  Math.abs(vertex_a[1] - vertex_b[1]) < tol &&
  Math.abs(vertex_a[2] - vertex_b[2]) < tol

// Check if two vertex sets contain the same vertices (unordered, within tolerance)
function same_vertex_set(set_a: Vec3[], set_b: Vec3[]): boolean {
  if (set_a.length !== set_b.length) return false
  const used = new Set<number>()
  for (const vertex_a of set_a) {
    const match_idx = set_b.findIndex(
      (vertex_b, idx) => !used.has(idx) && vec3_close(vertex_a, vertex_b),
    )
    if (match_idx === -1) return false
    used.add(match_idx)
  }
  return true
}

describe(`array_min, array_max and array_extent`, () => {
  test.each([
    [[3, 1, 2], 1, 3],
    [[-5, -2, -9], -9, -2],
    [[42], 42, 42],
    [[0.1, 0.5, 0.3], 0.1, 0.5],
    [[], Infinity, -Infinity], // callers guard length first
  ] as [number[], number, number][])(
    `%j → min %d, max %d`,
    (values, expected_min, expected_max) => {
      expect(math.array_min(values)).toBe(expected_min)
      expect(math.array_max(values)).toBe(expected_max)
      expect(math.array_extent(values)).toStrictEqual([expected_min, expected_max])
    },
  )

  // A values[0] seed would return [NaN, NaN] for a leading NaN; the ±Infinity seed skips it.
  test(`array_extent skips NaN wherever it appears`, () => {
    expect(math.array_extent([NaN, 2, 5])).toStrictEqual([2, 5])
    expect(math.array_extent(new Float64Array([NaN, 2, 5]))).toStrictEqual([2, 5])
    expect(math.array_extent([2, NaN, 5])).toStrictEqual([2, 5])
  })

  // Math.min/max(...arr) blows the stack on large arrays; these helpers don't.
  test(`handles large arrays without stack overflow`, () => {
    const large_values = Array.from({ length: 500_000 }, (_, idx) => idx)
    expect(math.array_min(large_values)).toBe(0)
    expect(math.array_max(large_values)).toBe(499_999)
    expect(math.array_extent(large_values)).toStrictEqual([0, 499_999])
  })
})

describe(`index helpers`, () => {
  // Reaction coordinates are physical distances, so a hovered x maps back by nearest
  // image — rounding would only be correct if x were the image index.
  const coords = [0, 0.25, 0.5, 1.75, 3.0]

  // oxfmt-ignore
  test.each(
    [[0.0, 0], [0.3, 1], [0.4, 2], [1.2, 3], [2.9, 4], [-5, 0], [99, 4], [0.125, 0]],
  )(`nearest_value_idx maps %f to index %i (ties to the earlier)`, (coord, expected_idx) => {
    expect(math.nearest_value_idx(coords, coord)).toBe(expected_idx)
  })

  test(`nearest_value_idx throws on an empty array`, () => {
    expect(() => math.nearest_value_idx([], 0)).toThrow(/empty array/)
  })

  test.each([
    [0, 3, true],
    [2, 3, true],
    [3, 3, false],
    [-1, 3, false],
    [1.5, 3, false],
    [Number.NaN, 3, false],
    [0, 0, false],
  ])(`is_valid_index(%f, %i) is %s`, (idx, length, expected) => {
    expect(math.is_valid_index(idx, length)).toBe(expected)
  })

  test(`sorted_numbers sorts any iterable numerically`, () => {
    expect(math.sorted_numbers(new Set([10, 2, 33, 1]))).toStrictEqual([1, 2, 10, 33])
    expect(math.sorted_numbers([])).toStrictEqual([])
  })

  // In order, one-to-one, least Σ(Δ²): 1185 takes 1200, not the first entry 1000; 1.4 and 1.6
  // both nearest 1 split onto 1 and 3; extra long values stay unused wherever they sit
  // oxfmt-ignore
  test.each([
    [[1185], [1000, 1200], [1]],
    [[1000, 1200], [1185, 1300], [0, 1]],
    [[1.4, 1.6], [1, 3], [0, 1]],
    [[0.6, 1.2], [0, 1, 2], [0, 1]],
    [[5], [1, 2, 6, 9], [2]],
    [[], [1, 2], []],
    [[3, 3], [3, 3], [0, 1]],
    [[2, 4], [1, 3, 5], [0, 1]], // tied costs keep the earliest assignment
    [[1e190], [0, 1e190], [1]], // unused candidate's squared cost overflows
  ])(`match_sorted(%j, %j) -> %j`, (short, long, expected) => {
    expect(math.match_sorted(short, long)).toStrictEqual(expected)
  })

  test(`match_sorted rejects impossible assignments`, () => {
    expect(() => math.match_sorted([1, 2], [1])).toThrow(/no longer than long/)
    expect(() => math.match_sorted([1e190], [0, 1e100])).toThrow(/finite squared deviation/)
  })
})

describe(`quantile_unordered`, () => {
  const sorted = Array.from({ length: 11 }, (_, idx) => idx * 3)

  // Must agree with d3's type-7 interpolation (numpy/pandas default)
  test.each([0, 0.05, 0.25, 0.5, 0.75, 0.95, 1])(`matches d3 at p=%s`, (prob) => {
    const expected = d3_quantile(sorted, prob) as number
    expect(math.quantile_unordered(sorted.toReversed(), prob)).toBeCloseTo(expected, 12)
  })

  // Interpolating as lo + (hi - lo) * frac overflows here: the difference is 2 * MAX_VALUE,
  // i.e. Infinity, so the median of a symmetric pair would come back Infinity instead of 0.
  test.each([
    [[-Number.MAX_VALUE, Number.MAX_VALUE], 0],
    [[Number.MAX_VALUE, Number.MAX_VALUE], Number.MAX_VALUE],
    [[Number.MIN_VALUE, Number.MIN_VALUE], Number.MIN_VALUE],
    [[Number.MIN_VALUE, 2 * Number.MIN_VALUE], 2 * Number.MIN_VALUE],
    [[-2 * Number.MIN_VALUE, -Number.MIN_VALUE], -2 * Number.MIN_VALUE],
  ])(`keeps the midpoint of %j representable`, (values, expected) => {
    expect(math.quantile_unordered([...values], 0.5)).toBe(expected)
    expect(math.median(values)).toBe(expected)
  })
})

describe(`solve_linear_program`, () => {
  // `tolerance` is an absolute cutoff in the ratio test and the linear-dependence check, so a
  // small but perfectly good pivot read as zero. Rows are equilibrated before the tableau is
  // built, which leaves the feasible set alone and makes the answer independent of how the
  // caller happened to scale its constraints.
  test.each([1, 1e-6, 1e-8, 1e-9, 1e-10, 1e-12])(
    `solves a uniformly scaled program the same way at s=%s`,
    (scale) => {
      // min -x0 s.t. s*x0 + s*x1 = s, x >= 0 → x0 = 1, objective -1 for every s
      const result = math.solve_linear_program([-1, 0], [[scale, scale]], [scale])
      expect(result.status).toBe(`optimal`) // reported `unbounded` from s = 1e-9 down
      expect(result.objective).toBeCloseTo(-1, 9)
      expect(result.solution[0]).toBeCloseTo(1, 9)
    },
  )

  test.each([1, 1e-6, 1e-9, 1e-10, 1e-12])(
    `keeps a constraint row scaled by %s instead of dropping it`,
    (scale) => {
      // min -x0 s.t. x0 + x1 = 2 and s*x0 - s*x1 = 0 → x = [1, 1], objective -1
      // oxfmt-ignore
      const result = math.solve_linear_program([-1, 0], [[1, 1], [scale, -scale]], [2, 0])
      expect(result.status).toBe(`optimal`)
      // the second row used to be dropped as linearly dependent, giving x = [2, 0], obj -2
      expect(result.objective).toBeCloseTo(-1, 9)
      expect(result.solution[0]).toBeCloseTo(1, 9)
      expect(result.solution[1]).toBeCloseTo(1, 9)
    },
  )

  test(`finds the optimal vertex of a small LP`, () => {
    // min -x - 2y  s.t. x + y + s1 = 4, x + 3y + s2 = 6, all >= 0  → x = 3, y = 1, obj = -5
    // oxfmt-ignore
    const result = math.solve_linear_program([-1, -2, 0, 0], [[1, 1, 1, 0], [1, 3, 0, 1]], [4, 6])
    expect(result.status).toBe(`optimal`)
    expect(result.solution[0]).toBeCloseTo(3, 9)
    expect(result.solution[1]).toBeCloseTo(1, 9)
    expect(result.objective).toBeCloseTo(-5, 9)
  })

  test(`reports infeasible and unbounded problems`, () => {
    // x + y = -1 with x, y >= 0 has no solution
    expect(math.solve_linear_program([1, 1], [[1, 1]], [-1]).status).toBe(`infeasible`)
    // min -x s.t. y = 1: x is free to grow
    expect(math.solve_linear_program([-1, 0], [[0, 1]], [1]).status).toBe(`unbounded`)
  })

  test(`drops linearly dependent but consistent rows`, () => {
    // oxfmt-ignore
    const result = math.solve_linear_program([1, 2], [[1, 1], [2, 2]], [1, 2])
    expect(result.status).toBe(`optimal`)
    expect(result.solution).toStrictEqual([1, 0])
    expect(result.objective).toBeCloseTo(1, 12)
  })

  test(`convex-hull decomposition: lowest-energy mixture reproducing a composition`, () => {
    // Phases as atom-fraction columns (A, B) with energies; query composition A0.5 B0.5
    // AB at -1 eV/atom beats the A + B mixture (0) and the A3B + AB3 mixture (-0.5)
    // oxfmt-ignore
    const compositions = [[1, 0], [0, 1], [0.5, 0.5], [0.75, 0.25], [0.25, 0.75]]
    const energies = [0, 0, -1, -0.5, -0.5]
    const result = math.solve_linear_program(
      energies,
      [0, 1].map((el_idx) => compositions.map((comp) => comp[el_idx])),
      [0.5, 0.5],
    )
    expect(result.status).toBe(`optimal`)
    expect(result.solution[2]).toBeCloseTo(1, 9)
    expect(result.objective).toBeCloseTo(-1, 9)
  })

  // The float32 copy's pivot differs from the exact column by 1e-8 only: dividing by that
  // rounding difference reported `unbounded`. A coefficient that small in a column without
  // larger ones is real and still bounds x.
  test(`ignores rounding differences between near-equal columns as pivots`, () => {
    const exact = [0.6, 0.2, 0.2]
    // oxfmt-ignore
    const phases = [[0, 1, 0], [1, 0, 0], [0.125, 0.375, 0.5], exact.map(Math.fround), exact, [0, 0, 1]]
    const result = math.solve_linear_program(
      [0, 0, -0.3, -1.3, -1.9, 0],
      exact.map((_, row_idx) => phases.map((phase) => phase[row_idx])),
      exact,
    )
    expect(result.status).toBe(`optimal`)
    expect(result.objective).toBeCloseTo(-1.9, 6)
    expect(result.solution[4]).toBeCloseTo(1, 6)

    const tiny = math.solve_linear_program([-1, 0], [[1e-8, 1]], [1])
    expect(tiny.status).toBe(`optimal`)
    expect(tiny.solution[0] / 1e8).toBeCloseTo(1, 12)
  })

  // The step times the coefficient rounds to just below 1024, which once left no row to pivot on
  test(`finds the only limiting row despite round-off`, () => {
    const result = math.solve_linear_program([-1, 0], [[0.0019, 1]], [1024])
    expect(result.objective * 0.0019).toBeCloseTo(-1024, 9)
  })

  // Three elements and a phase with 28 ppb of the third, which alone limits how much can form
  test(`keeps trace amounts non-negative`, () => {
    // oxfmt-ignore
    const fractions = [[1, 0, 0, 0.33], [0, 1, 0, 0.67], [0, 0, 1, 2.8e-8]]
    const result = math.solve_linear_program([0, 0, 0, -1.3], fractions, [0.4, 0.6, 1.8e-8])
    const amount = 18 / 28 // 0.896 of the phase before, with -7e-9 of the third element
    expect(result.objective).toBeCloseTo(-1.3 * amount, 12)
    const expected = [0.4 - 0.33 * amount, 0.6 - 0.67 * amount, 0, amount]
    expected.forEach((value, idx) => expect(result.solution[idx]).toBeCloseTo(value, 12))
  })

  test(`handles degenerate ties without cycling`, () => {
    const n_cols = 40
    const objective = Array.from({ length: n_cols }, (_, idx) => (idx % 7) - 3)
    const constraints = [
      Array.from({ length: n_cols }, () => 1),
      Array.from({ length: n_cols }, (_, idx) => idx % 2),
      Array.from({ length: n_cols }, (_, idx) => (idx % 3 === 0 ? 1 : 0)),
    ]
    const result = math.solve_linear_program(objective, constraints, [1, 0.5, 0.25])
    expect(result.status).toBe(`optimal`)
    expect(result.solution.every((value) => value >= 0)).toBe(true)
    for (const [row_idx, row] of constraints.entries()) {
      const lhs = row.reduce((sum, coeff, col) => sum + coeff * result.solution[col], 0)
      expect(lhs).toBeCloseTo([1, 0.5, 0.25][row_idx], 9)
    }
    expect(result.objective).toBeCloseTo(-3, 9) // scipy linprog reference
  })

  // Picking the steepest column and the largest pivot goes round in circles here, so only the
  // switch to Bland's rule ends it
  test(`leaves a cycle of degenerate pivots`, () => {
    // oxfmt-ignore
    const constraints = [
      [4, -6, 5, -8, -9, -9, 1, 0, 0, 0],
      [-2, -5, -8, -8, 5, -8, 0, 1, 0, 0],
      [-5, -9, -4, -1, 2, -5, 0, 0, 1, 0],
      [1, 1, 1, 1, 1, 1, 0, 0, 0, 1],
    ]
    const objective = [3, -9, 9, -1, 7, -4, 0, 0, 0, 0]
    const result = math.solve_linear_program(objective, constraints, [0, 0, 0, 1])
    const expected = [0, 1, 0, 0, 0, 0, 6, 5, 9, 0]
    expected.forEach((value, idx) => expect(result.solution[idx]).toBeCloseTo(value, 12))
  })
})

test(`mulberry32 is deterministic per seed and uniform on [0, 1)`, () => {
  const draw = (seed: number) => Array.from({ length: 10_000 }, math.mulberry32(seed))
  const draws = draw(3)
  expect(draws).toStrictEqual(draw(3))
  expect(draws).not.toStrictEqual(draw(4))
  expect(Math.min(...draws)).toBeGreaterThanOrEqual(0)
  expect(Math.max(...draws)).toBeLessThan(1)
  // U(0, 1) has std 1/sqrt(12), so the mean of 10k draws has std 2.9e-3; 0.01 is ~3.5 sigma
  expect(Math.abs(draws.reduce((sum, val) => sum + val, 0) / draws.length - 0.5)).toBeLessThan(
    0.01,
  )
})

describe(`leading_number`, () => {
  test.each([
    [`2px`, 2],
    [`600 K`, 600],
    [`.5px`, 0.5],
    [`+3`, 3],
    [`-1.5e2x`, -150],
    [`1e`, 1], // a dangling exponent marker is not part of the number
    [`  7 `, 7],
    [`Infinity`, NaN], // unlike parseFloat, only digits count
    [``, NaN],
    [`px`, NaN],
    [null, NaN],
    [undefined, NaN],
  ])(`%j -> %d`, (text, expected) => {
    expect(math.leading_number(text)).toBe(expected)
  })
})

describe(`assert_non_negative`, () => {
  test.each<[number, true | undefined]>([
    ...[0, -0, 1e-12, 2.5, Number.MAX_VALUE].flatMap((value): [number, true | undefined][] => [
      [value, undefined],
      [value, true],
    ]),
    [Infinity, true], // only allow_infinity lets +Infinity through
  ])(`returns %d as is (allow_infinity=%s)`, (value, allow_infinity) => {
    // toBe compares with Object.is, so -0 must come back as -0
    expect(math.assert_non_negative(value, `size`, allow_infinity)).toBe(value)
  })

  test.each([
    [-1, false, `non-negative finite number, got -1`],
    [NaN, false, `non-negative finite number, got NaN`],
    [-Infinity, false, `non-negative finite number, got -Infinity`],
    [Infinity, false, `non-negative finite number, got Infinity`],
    [-1, true, `non-negative number, got -1`],
    [NaN, true, `non-negative number, got NaN`],
    [-Infinity, true, `non-negative number, got -Infinity`],
  ])(
    `%d (allow_infinity=%s) throws a RangeError naming it`,
    (value, allow_infinity, message) => {
      const call = () => math.assert_non_negative(value, `size`, allow_infinity)
      expect(call).toThrow(RangeError)
      expect(call).toThrow(`size must be a ${message}`)
    },
  )
})

test.each([
  [4, 3, Infinity, 4], // fits: same buffer
  [0, 5, Infinity, 5], // empty start jumps to `needed`
  [4, 5, Infinity, 8], // doubles
  [4, 20, Infinity, 20], // past double: exactly `needed`
  [4, 5, 6, 6], // doubling stops at `cap`
])(
  `grow_buffer(length %i, needed %i, cap %s) has length %i`,
  (length, needed, cap, expected) => {
    for (const BufferType of [Float32Array, Float64Array, Int32Array, Uint32Array]) {
      const buffer = new BufferType(Array.from({ length }, (_, idx) => idx + 1))
      const grown = math.grow_buffer(buffer, needed, cap)
      expect(grown).toBeInstanceOf(BufferType)
      expect(grown).toHaveLength(expected)
      if (expected === length) expect(grown).toBe(buffer)
      expect([...grown.subarray(0, length)]).toStrictEqual([...buffer])
    }
  },
)

// per-axis mean in the points' own dimension (simplex rotation centres, polyhedron targets)
test.each([
  [[[1, 2]], [1, 2]],
  [
    [
      [0, 0],
      [1, 0],
      [0.5, 1],
    ],
    [0.5, 1 / 3],
  ],
  [
    [
      [0, 0, 0],
      [2, 4, 6],
    ],
    [1, 2, 3],
  ],
  [
    [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ],
    [0.25, 0.25, 0.25, 0.25],
  ],
])(`mean_point(%j) = %j`, (points, expected) => {
  expect(math.mean_point(points)).toStrictEqual(expected)
})

// Object.is per element (Svelte's equality): NaN entries never read as a change, -0 and 0 do
test.each([
  [[1, 2, 3], [1, 2, 3], true],
  [[1, 2], [1, 2, 3], false],
  [[NaN, 1], [NaN, 1], true],
  [[0], [-0], false],
  [[`a`, `b`], [`a`, `b`], true],
  [new Float64Array([1, NaN]), new Float64Array([1, NaN]), true],
])(`same_values(%j, %j) = %s`, (left, right, expected) => {
  expect(math.same_values<unknown>(left, right)).toBe(expected)
})
