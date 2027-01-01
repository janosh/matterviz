// Tests for symmetry-element classification: analytic single-operation cases plus
// whole-group inventories generated from moyo's operations_from_number (real WASM).

import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import { diagonal_matrix } from '#lib/structure/supercell.ts'
import { analyze_structure_symmetry, transform_cell } from '#lib/symmetry/analyze.ts'
import {
  classify_symmetry_op,
  clip_axis_family,
  clip_line_to_cell,
  clip_plane_family,
  dash_segments,
  frac_to_cart_direction,
  MAX_TILED_SYM_ELEMENTS,
  piece_key,
  symmetry_elements_from_ops,
  symmetry_tiling_reason,
  tile_symmetry_elements,
} from '#lib/symmetry/symmetry-elements.ts'
import type { SymmetryElement } from '#lib/symmetry/index.ts'
import SymmetryElements from '#lib/symmetry/SymmetryElements.svelte'
import { type MoyoDataset, operations_from_number } from '@spglib/moyo-wasm'
import { flushSync } from 'svelte'
import { beforeAll, describe, expect, onTestFinished, test } from 'vite-plus/test'
import { mount_scene } from '../scene/mount.ts'
import {
  col_major,
  cubic_matrix,
  fcc_primitive_matrix,
  IDENTITY_MATRIX3 as IDENTITY,
  init_moyo_for_tests,
  make_crystal,
} from '../test-fixtures.ts'

// Operations already in moyo's standardized frame (std_linear = I, no origin shift)
// Unit-cube Cartesian basis, so label_frame keeps this frame
const standard = (operations: MoyoDataset[`operations`]) => ({
  operations,
  std_linear: col_major(IDENTITY) as MoyoDataset[`std_linear`],
  std_origin_shift: [0, 0, 0] as Vec3,
  std_rotation_matrix: col_major(IDENTITY) as MoyoDataset[`std_rotation_matrix`],
  std_cell: { lattice: { basis: IDENTITY.flat() as MoyoDataset[`std_linear`] } },
})

const INVERSION = diagonal_matrix([-1, -1, -1])
const ROT2_Z = diagonal_matrix([-1, -1, 1])
const ROT2_Y = diagonal_matrix([-1, 1, -1])
const MIRROR_Z = diagonal_matrix([1, 1, -1])
const MIRROR_Y = diagonal_matrix([1, -1, 1])
const ROTOINV4_Z: Matrix3x3 = [
  [0, 1, 0],
  [-1, 0, 0],
  [0, 0, -1],
]
// 3-fold about c in a hexagonal cell (non-symmetric in fractional coords)
const ROT3_HEX: Matrix3x3 = [
  [0, -1, 0],
  [1, -1, 0],
  [0, 0, 1],
]
// Mirror swapping the two hexagonal in-plane axes
const MIRROR_HEX_SWAP: Matrix3x3 = [
  [0, 1, 0],
  [1, 0, 0],
  [0, 0, 1],
]

describe(`classify_symmetry_op`, () => {
  test(`identity and pure translations yield no element`, () => {
    expect(classify_symmetry_op(col_major(IDENTITY), [0, 0, 0])).toBeNull()
    // F-centering translation
    expect(classify_symmetry_op(col_major(IDENTITY), [0, 0.5, 0.5])).toBeNull()
  })

  test(`inversion center sits at w/2`, () => {
    const elem = classify_symmetry_op(col_major(INVERSION), [0.5, 0.5, 0.5])
    expect(elem).toMatchObject({ kind: `inversion`, label: `-1`, axis: null })
    expect(elem?.point).toStrictEqual([0.25, 0.25, 0.25])
  })

  // The 2-fold about z (ROT2_Z) decomposes a translation into an in-axis screw part and a
  // perpendicular part that only shifts the axis location, covering every branch of the
  // proper-rotation classifier in one place:
  test.each([
    // [name, translation, expected {kind,label,point,translation}]
    [`pure rotation`, [0, 0, 0], `rotation`, `2`, [0, 0, 0], null],
    // perpendicular translation → same axis direction, shifted location at (1/4,1/4,z)
    [`perpendicular shift`, [0.5, 0.5, 0], `rotation`, `2`, [0.25, 0.25, 0], null],
    // half-period along axis → 2_1 screw with intrinsic (0,0,1/2)
    [`half-period screw`, [0, 0, 0.5], `screw`, `2_1`, [0, 0, 0], [0, 0, 0.5]],
    // full lattice period along axis is NOT intrinsic → still a pure rotation
    [`full-period not screw`, [0, 0, 1], `rotation`, `2`, [0, 0, 0], null],
  ] as [string, Vec3, string, string, Vec3, Vec3 | null][])(
    `2-fold about z: %s`,
    (_, translation, kind, label, point, intrinsic) => {
      const elem = classify_symmetry_op(col_major(ROT2_Z), translation)
      expect(elem).toMatchObject({ kind, order: 2, label, axis: [0, 0, 1], point })
      expect(elem?.translation).toStrictEqual(intrinsic)
    },
  )

  // ITA #14: (−x, y+1/2, −z+1/2) and (x, −y+1/2, z+1/2)
  test.each([
    [ROT2_Y, `screw`, `2_1`, [0, 0.5, 0], [0, 0, 0.25]],
    [MIRROR_Y, `glide`, `c`, [0, 0, 0.5], [0, 0.25, 0]],
  ] as const)(`P2_1/c %j yields %s %s`, (rotation, kind, label, translation, point) => {
    const elem = classify_symmetry_op(col_major(rotation), [0, 0.5, 0.5])
    expect(elem).toMatchObject({ kind, label, axis: [0, 1, 0], translation, point })
  })

  test.each([
    [`mirror`, [0, 0, 0], `m`, null],
    [`a-glide`, [0.5, 0, 0], `a`, [0.5, 0, 0]],
    [`b-glide`, [0, 0.5, 0], `b`, [0, 0.5, 0]],
    [`n-glide`, [0.5, 0.5, 0], `n`, [0.5, 0.5, 0]],
    [`d-glide`, [0.25, 0.25, 0], `d`, [0.25, 0.25, 0]],
    // a quarter + a half is no diamond vector 1/4(±a ± b): ITA writes such glides g(1/4,1/2,0)
    [`g-glide`, [0.25, 0.5, 0], `g`, [0.25, 0.5, 0]],
  ] as [string, Vec3, string, Vec3 | null][])(
    `%s normal to z`,
    (_, translation, label, glide_vec) => {
      const elem = classify_symmetry_op(col_major(MIRROR_Z), translation)
      expect(elem?.label).toBe(label)
      expect(elem?.axis).toStrictEqual([0, 0, 1])
      expect(elem?.translation).toStrictEqual(glide_vec)
    },
  )

  test(`-4 rotoinversion about z`, () => {
    const elem = classify_symmetry_op(col_major(ROTOINV4_Z), [0, 0, 0])
    expect(elem).toMatchObject({
      kind: `rotoinversion`,
      order: 4,
      label: `-4`,
      axis: [0, 0, 1],
      point: [0, 0, 0],
      translation: null,
    })
    // (I-W) has determinant 4: two x/y positions, each with centers at z=0 and 1/2.
    const elements = symmetry_elements_from_ops(
      standard(
        [0, 2 - 2e-9].map((shift) => ({
          rotation: col_major(ROTOINV4_Z),
          translation: [0, 0, shift],
        })) as MoyoDataset[`operations`],
      ),
    )
    expect(elements.map(({ point }) => point)).toStrictEqual([
      [0, 0, 0],
      [0, 0, 0.5],
      [0.5, 0.5, 0],
      [0.5, 0.5, 0.5],
    ])
    expect(new Set(elements.map(({ locus }) => locus)).size).toBe(2)
  })

  test(`3-fold and 3_1/3_2 screws in a hexagonal cell`, () => {
    expect(classify_symmetry_op(col_major(ROT3_HEX), [0, 0, 0])).toMatchObject({
      kind: `rotation`,
      order: 3,
      label: `3`,
      axis: [0, 0, 1],
    })
    const screw_1 = classify_symmetry_op(col_major(ROT3_HEX), [0, 0, 1 / 3])
    expect(screw_1?.label).toBe(`3_1`)
    expect(screw_1?.translation?.[2]).toBeCloseTo(1 / 3, 10)
    const screw_2 = classify_symmetry_op(col_major(ROT3_HEX), [0, 0, 2 / 3])
    expect(screw_2?.label).toBe(`3_2`)
    // ITA's N_p advances p/N of the period per +2π/N turn, so 3⁻ with 2/3 c lies on a 3_1 axis
    const rot3_inverse = math.dot(ROT3_HEX, ROT3_HEX)
    expect(classify_symmetry_op(col_major(rot3_inverse), [0, 0, 2 / 3])?.label).toBe(`3_1`)
  })

  test(`hexagonal mirror: fractional normal converts to a true Cartesian normal`, () => {
    const elem = classify_symmetry_op(col_major(MIRROR_HEX_SWAP), [0, 0, 0])
    expect(elem).toMatchObject({ kind: `mirror`, label: `m`, axis: [1, -1, 0] })

    // The plane of the a1↔a2 swap mirror contains (a1+a2) and c. Its fractional normal
    // [1,-1,0] must convert via the DIRECT lattice to a Cartesian vector orthogonal to
    // both in-plane directions — this is the subtle part for non-orthogonal cells.
    const [a_len, c_len] = [2.5, 4]
    const hex_lattice: Matrix3x3 = [
      [a_len, 0, 0],
      [-a_len / 2, (a_len * Math.sqrt(3)) / 2, 0],
      [0, 0, c_len],
    ]
    const normal_cart = frac_to_cart_direction(elem?.axis as Vec3, hex_lattice)
    const in_plane_1 = math.add(hex_lattice[0], hex_lattice[1]) // a1 + a2
    const in_plane_2 = hex_lattice[2] // c
    expect(math.dot(normal_cart, in_plane_1)).toBeCloseTo(0, 10)
    expect(math.dot(normal_cart, in_plane_2)).toBeCloseTo(0, 10)
  })
})

describe(`symmetry_elements_from_ops: space group inventories`, () => {
  beforeAll(init_moyo_for_tests)

  const standard_ops = (spg: number) =>
    operations_from_number(spg, { type: `Standard` }, false)
  const elements_for = (spg: number): SymmetryElement[] =>
    symmetry_elements_from_ops(standard(standard_ops(spg)))

  // A group's operations re-expressed in the sheared basis b' = b + 50a (x = M·x'), with the
  // standardized frame x = std_linear⁻¹·x' moyo would report for that input
  const to_old = math.IDENTITY_3X3.with(0, [1, 50, 0]) as Matrix3x3
  const to_new = math.IDENTITY_3X3.with(0, [1, -50, 0]) as Matrix3x3
  const sheared_ops = (spg: number) => ({
    ...standard(
      standard_ops(spg).map(({ rotation, translation }) => {
        const rot = math.dot(to_new, math.mat3x3_from_flat_col_major(rotation))
        return {
          rotation: col_major(math.dot(rot, to_old)),
          translation: math.dot(to_new, translation),
        }
      }) as MoyoDataset[`operations`],
    ),
    std_linear: col_major(to_new) as MoyoDataset[`std_linear`],
  })

  // Orbits of two generic points (Si, O) in the standard setting: exactly the group's
  // symmetry (one orbit alone can carry extra, e.g. any 2-site orbit is centrosymmetric)
  const generic_points = { Si: [0.11, 0.23, 0.37], O: [0.31, 0.07, 0.19] } as const
  const orbit_sites = (spg: number) =>
    Object.entries(generic_points).flatMap(([element, point]) => {
      const orbit = new Map<string, Vec3>()
      for (const { rotation, translation } of standard_ops(spg)) {
        const abc = math
          .add(
            math.mul_3x3_vec3(math.mat3x3_from_flat_col_major(rotation), [...point]),
            translation,
          )
          .map((coord) => coord - Math.floor(coord + 1e-9)) as Vec3
        orbit.set(abc.map((coord) => coord.toFixed(6)).join(`,`), abc)
      }
      return [...orbit.values()].map((abc) => ({ element, abc }))
    })

  const count_by = (elements: SymmetryElement[], key: `kind` | `label`) =>
    elements.reduce<Record<string, number>>((acc, elem) => {
      acc[elem[key]] = (acc[elem[key]] ?? 0) + 1
      return acc
    }, {})

  test(`P-1 (#2) has exactly the 8 inversion centers at half-lattice points`, () => {
    const elements = elements_for(2)
    expect(elements).toHaveLength(8)
    expect(elements.every((elem) => elem.kind === `inversion`)).toBe(true)
    const centers = new Set(elements.map((elem) => elem.point.join(`,`)))
    for (const coord_x of [0, 0.5]) {
      for (const coord_y of [0, 0.5]) {
        for (const coord_z of [0, 0.5])
          expect(centers).toContain([coord_x, coord_y, coord_z].join(`,`))
      }
    }
  })

  // A center at 1 - 1e-9 (below wrap_to_unit_cell's 1e-10 snap) is the lattice image of the
  // one at 0 and must share its locus key, else the same point shows up twice
  test(`inversion centers at 1 - 1e-9 and 0 dedupe to one element`, () => {
    const inversion = col_major(INVERSION)
    const elements = symmetry_elements_from_ops(
      standard([
        { rotation: inversion, translation: [0, 0, 0] },
        { rotation: inversion, translation: [2 - 2e-9, 0, 0] }, // center at w/2 = 1 - 1e-9
      ] as MoyoDataset[`operations`]),
    )
    expect(elements).toHaveLength(8)
    expect(elements.every((elem) => elem.kind === `inversion`)).toBe(true)
  })

  test(`P2_1/c (#14): 8 inversion centers, 4 screw axes, 2 c-glide planes`, () => {
    const elements = elements_for(14)
    expect(count_by(elements, `kind`)).toStrictEqual({ inversion: 8, screw: 4, glide: 2 })

    const screws = elements.filter((elem) => elem.kind === `screw`)
    expect(screws.every((elem) => elem.label === `2_1`)).toBe(true)
    // ITA: 2_1 axes along b at (x, z) ∈ {0, 1/2} × {1/4, 3/4}
    expect(screws.every((elem) => String(elem.axis) === `0,1,0`)).toBe(true)
    const axis_positions = new Set(screws.map((elem) => `${elem.point[0]},${elem.point[2]}`))
    expect(axis_positions).toStrictEqual(new Set([`0,0.25`, `0.5,0.25`, `0,0.75`, `0.5,0.75`]))

    const glides = elements.filter((elem) => elem.kind === `glide`)
    expect(glides.every((elem) => elem.label === `c`)).toBe(true)
    // ITA: c-glides normal to b at y = 1/4 and 3/4
    expect(new Set(glides.map((elem) => elem.point[1]))).toStrictEqual(new Set([0.25, 0.75]))
  })

  test(`P2_12_12_1 (#19) is chiral: only 2_1 screw axes`, () => {
    const elements = elements_for(19)
    // 4 screw axes per direction x 3 directions; nothing but 2_1 screws
    expect(count_by(elements, `label`)).toStrictEqual({ '2_1': 12 })
    expect(count_by(elements, `kind`)).toStrictEqual({ screw: 12 })
    const directions = new Set(elements.map((elem) => String(elem.axis)))
    expect(directions).toStrictEqual(new Set([`1,0,0`, `0,1,0`, `0,0,1`]))
  })

  // Plane letters per plane-equation normal (sorted, one per plane in the cell) vs ITA A: e double
  // glides in centred cells, g for (a+b)/2 and (-1/4,1/4,1/2) on diagonal planes, d only in
  // diamond-type groups. Expected letters are read off ITA A's symmetry-element listings for
  // these 13 groups (moyo's standard settings), one entry per plane in the cell.
  // Tied glide vectors (a/2 vs b/2, c/2 vs (1/3,-1/3,1/6)) must not list a plane twice.
  test.each([
    [`Fm-3m`, 225, { '0,0,1': `e e m m`, '1,-1,0': `g g m m` }],
    [`Fd-3m`, 227, { '0,0,1': `d d d d`, '1,-1,0': `g g m m` }],
    [`Pm-3m`, 221, { '0,0,1': `m m`, '1,-1,0': `g m` }],
    [`Im-3m`, 229, { '0,0,1': `m m n n`, '1,-1,0': `e m` }],
    [`Ia-3d`, 230, { '0,0,1': `a a b b`, '1,-1,0': `d d` }],
    [`I4_1/amd`, 141, { '0,0,1': `a a b b`, '1,0,0': `m m n n`, '1,-1,0': `d d` }],
    [`I4/mmm`, 139, { '0,0,1': `m m n n`, '1,-1,0': `e m` }],
    [`Pnma`, 62, { '1,0,0': `n n`, '0,1,0': `m m`, '0,0,1': `a a` }],
    [`Cmce`, 64, { '1,0,0': `b b m m`, '0,1,0': `c c n n`, '0,0,1': `e e` }],
    [`P2_1/c`, 14, { '0,1,0': `c c` }],
    [`C2/c`, 15, { '0,1,0': `c c n n` }],
    [`R3c`, 161, { '1,1,0': `c g`, '1,-2,0': `c g` }],
    [`R-3c`, 167, { '1,1,0': `c g`, '2,-1,0': `c g` }],
  ])(`%s (#%i) ITA plane letters`, (_, spg, expected) => {
    const letters: Record<string, string[]> = {}
    for (const { plane_normal, label } of elements_for(spg)) {
      if (plane_normal) (letters[String(plane_normal)] ??= []).push(label)
    }
    for (const [normal, expected_letters] of Object.entries(expected))
      expect(letters[normal]?.toSorted().join(` `), normal).toBe(expected_letters)
  })

  test(`P2_13 (#198): 3-fold axes along ⟨111⟩ + 2_1 screws, no improper elements`, () => {
    const elements = elements_for(198)
    const kinds = new Set(elements.map((elem) => elem.kind))
    expect(kinds).toStrictEqual(new Set([`rotation`, `screw`]))
    expect(elements.some((elem) => elem.order === 3 && String(elem.axis) === `1,1,1`)).toBe(
      true,
    )
    expect(elements.some((elem) => elem.label === `2_1`)).toBe(true)
  })

  // 4-fold axes along cell edges, 3-fold along body diagonals, 2-fold along face diagonals,
  // mirrors normal to ⟨100⟩ and ⟨110⟩, inversion at the origin (glides: see the table above)
  test(`Fm-3m (#225) contains the full cubic element inventory`, () => {
    const elements = elements_for(225)
    const signatures = new Set(
      elements.map(({ kind, order, axis, point }) =>
        axis ? `${kind} ${order} [${axis}]` : `${kind} (${point})`,
      ),
    )
    for (const signature of [
      `rotation 4 [0,0,1]`,
      `rotation 3 [1,1,1]`,
      `rotation 2 [1,1,0]`,
      `mirror 2 [0,0,1]`,
      `mirror 2 [1,1,0]`,
      `inversion (0,0,0)`,
    ])
      expect(signatures).toContain(signature)
    expect(elements.some((elem) => elem.kind === `rotoinversion`)).toBe(true)
  })

  // moyo's Standard setting for diamond is origin choice 2, with -1 at the origin
  test(`Fd-3m (#227, diamond) has d-glides, 4_1 screws, -3 rotoinversions, inversion`, () => {
    const labels = new Set(elements_for(227).map((elem) => elem.label))
    for (const label of [`d`, `4_1`, `-3`, `-1`]) expect(labels).toContain(label)
  })

  // Exact in-cell counts pin element_locus_key dedup and the centering handling (R-3m's
  // exact per-label counts are pinned below):
  // - P4mm=14: dropping the plane-offset wrap splits lattice-equivalent mirrors
  // - Cm=4: the C-centering alternates mirrors (y = 0, 1/2) with a-glides (y = 1/4, 3/4)
  test.each([
    [`P1`, 1, 0],
    [`P4mm`, 99, 14],
    [`Cm`, 8, 4],
  ])(`%s (#%i) has exactly %i distinct in-cell elements`, (_, spg, expected) => {
    expect(elements_for(spg)).toHaveLength(expected)
  })

  // R-3m is the metric-sensitive case: in the hexagonal setting the plane-equation normal
  // is G·axis, not axis, and keying the offset off the direct-space normal used the wrong
  // period. The hexagonal cell holds 3 primitive rhombohedral cells, so every element
  // family appears 3 times in it and each per-kind count must be divisible by 3. Locus-key
  // precision and the centerings lifted into mirror planes also show up in these counts.
  test(`R-3m (#166) element counts respect the 3-fold R-centering multiplicity`, () => {
    const elements = elements_for(166)
    const by_kind = count_by(elements, `label`)
    expect(by_kind).toStrictEqual({
      '3': 3,
      '2': 18,
      '3_1': 3,
      '3_2': 3,
      '2_1': 18,
      // det(I - W) = 2 for -3, times three R-centering translations: six centers.
      '-3': 6,
      m: 3,
      g: 3,
      '-1': 24,
    })
    for (const [label, count] of Object.entries(by_kind)) {
      expect(count % 3, `${label} count ${count} is not a multiple of 3`).toBe(0)
    }
    // The 3 label-`g` elements are the rhombohedral diagonal glides: reduced glide vector
    // (1/6, 1/3, 1/3) is no half cell-axis (a/b/c), half diagonal (n) or quarter diagonal
    // (d), so ita_glide_letter falls back to "g" — and
    // they must still classify as order-2 glide planes, not something mislabeled
    const g_glides = elements.filter((elem) => elem.label === `g`)
    expect(g_glides.map((elem) => [elem.kind, elem.order])).toStrictEqual([
      [`glide`, 2],
      [`glide`, 2],
      [`glide`, 2],
    ])
  })

  test(`hexagonal mirror x, x-y, z: lattice-equivalent planes collapse to one family`, () => {
    // The direct-space normal (elem.axis) of this mirror is (0, 1, 0), but the plane
    // EQUATION normal is the −1 eigenvector of Wᵀ, proportional to (−1, 2, 0). Keying the
    // offset off the former halved the period, so the planes through (0, 0, 0) and
    // (0, 1/2, 0) — one lattice translation apart — were emitted as two families, as were
    // those through (0, 1/4, 0) and (0, 3/4, 0). Four planes where there are two.
    const mirror: Matrix3x3 = [
      [1, 0, 0],
      [1, -1, 0],
      [0, 0, 1],
    ]
    const elements = symmetry_elements_from_ops(
      standard(
        [IDENTITY, mirror].map((rot) => ({
          rotation: col_major(rot),
          translation: [0, 0, 0],
        })) as MoyoDataset[`operations`],
      ),
    )
    const planes = elements.filter(
      (element) => element.kind === `mirror` || element.kind === `glide`,
    )
    expect(planes).toHaveLength(2)
  })

  test(`every space group yields classifiable operations`, () => {
    // Smoke test: classification must not throw for ANY operation of ANY space group,
    // and every non-trivial op must classify to an element with a valid label
    for (let num = 1; num <= 230; num++) {
      const ops = standard_ops(num)
      // centering vectors (needed to reduce screw/glide translations in centered cells)
      const centerings = ops
        .filter(
          (operation) =>
            String(operation.rotation) === `1,0,0,0,1,0,0,0,1` &&
            operation.translation.some((val) => Math.abs(val - Math.round(val)) > 1e-6),
        )
        .map((operation) => operation.translation)
      for (const operation of ops) {
        const elem = classify_symmetry_op(
          operation.rotation,
          operation.translation,
          centerings,
        )
        if (elem === null) continue
        expect(elem.label).toMatch(/^(?:-?[1-6](?:_[1-5])?|[mabcndeg])$/)
        if (elem.axis) {
          // axes are reduced integer vectors with canonical sign
          expect(elem.axis.every((val) => Number.isInteger(val))).toBe(true)
          expect(elem.axis.find((val) => val !== 0)).toBeGreaterThan(0)
        }
        // points are wrapped to [0, 1)
        for (const coord of elem.point) {
          expect(coord).toBeGreaterThanOrEqual(0)
          expect(coord).toBeLessThan(1)
        }
      }
    }
  })

  test(`primitive diamond frame: every order-4 axis line carries an order-2 axis with the same locus`, async () => {
    // W² of any order-4 operation (4, 4_1, -4) is an order-2 proper operation about the same
    // line, so each order-4 locus must also appear as an order-2 locus — the invariant
    // hide_redundant_axes relies on. In a primitive (non-standard) frame the two operations'
    // fixed points can differ by a lattice vector that is not along the axis; a perpendicular
    // -foot intercept keyed such lines differently and left 5 of 12 sub-axes drawn inside
    // their enclosing axes, while the covector-based locus is lattice-invariant.
    const prim_diamond = make_crystal(fcc_primitive_matrix(5.43), [
      { element: `Si`, abc: [0, 0, 0] },
      { element: `Si`, abc: [0.25, 0.25, 0.25] },
    ])
    const axes = symmetry_elements_from_ops(
      await analyze_structure_symmetry(prim_diamond),
    ).filter((elem) => elem.axis && elem.kind !== `mirror` && elem.kind !== `glide`)
    const order_4 = axes.filter((elem) => elem.order === 4)
    const order = axes.filter((elem) => elem.order === 2)
    expect(order_4.length).toBeGreaterThan(0)
    const two_fold_loci = new Set(order.map((elem) => elem.locus))
    for (const elem of order_4) expect(two_fold_loci).toContain(elem.locus)
    // the legacy intercept key (point − λ·axis, unwrapped) misses some of these coincidences
    const intercept_key = (elem: SymmetryElement): string => {
      const axis = elem.axis as Vec3
      const lambda = math.dot(elem.point, axis) / math.dot(axis, axis)
      const intercept = elem.point.map((val, idx) => val - lambda * axis[idx])
      return `${axis.join(`,`)}|${intercept.map((val) => val.toFixed(4)).join(`,`)}`
    }
    const two_fold_intercepts = new Set(order.map(intercept_key))
    expect(order_4.some((elem) => !two_fold_intercepts.has(intercept_key(elem)))).toBe(true)
  })

  // Labels are read in moyo's standardized frame, so one crystal given as its conventional cell,
  // its primitive cell or rotated in Cartesian space with cyclically permuted axes shows the
  // same letters on every plane orientation (input-frame letters gave primitive diamond a/b/c/n
  // and no d). The rotated input's normals are rotated back before comparing.
  // Generic rotation (Rz(0.7)·Rx(0.4)): no Cartesian axis of the input stays put
  const [cos_z, sin_z, cos_x, sin_x] = [
    Math.cos(0.7),
    Math.sin(0.7),
    Math.cos(0.4),
    Math.sin(0.4),
  ]
  // oxfmt-ignore
  const rotation = math.dot([[cos_z, -sin_z, 0], [sin_z, cos_z, 0], [0, 0, 1]], [[1, 0, 0], [0, cos_x, -sin_x], [0, sin_x, cos_x]])
  test.each([
    [`Fm-3m`, 225, cubic_matrix(5)],
    [`Fd-3m`, 227, cubic_matrix(5)],
    [`Pm-3m`, 221, cubic_matrix(5)],
    [`Ia-3d`, 230, cubic_matrix(5)],
    [`I4_1/amd`, 141, diagonal_matrix([4, 4, 7])],
    [`Pnma`, 62, diagonal_matrix([5, 6, 7])],
    [`Cmce`, 64, diagonal_matrix([5, 6, 7])],
    // oxfmt-ignore
    [`C2/c`, 15, [[5, 0, 0], [0, 6, 0], [-1.2, 0, 6.9]] as Matrix3x3],
    // oxfmt-ignore
    [`R-3c`, 167, [[5, 0, 0], [-2.5, 2.5 * Math.sqrt(3), 0], [0, 0, 13]] as Matrix3x3],
  ])(
    `%s (#%i): conventional, primitive and rotated + permuted inputs label alike`,
    async (_, spg, lattice) => {
      const sites = orbit_sites(spg)
      const conventional = make_crystal(lattice, sites)
      const sym_data = await analyze_structure_symmetry(conventional)
      expect(sym_data.number).toBe(spg)
      const primitive = transform_cell(conventional, `primitive`, sym_data)
      // lattice rows rotated (Cartesian v -> R·v) and cycled (a, b, c) -> (b, c, a)
      const rotated = make_crystal(
        [lattice[1], lattice[2], lattice[0]].map((row) =>
          math.mul_3x3_vec3(rotation, row),
        ) as Matrix3x3,
        sites.map(({ element, abc: [x_val, y_val, z_val] }) => ({
          element,
          abc: [y_val, z_val, x_val],
        })),
      )
      // Cartesian plane normal L⁻¹·n (unit, canonical sign, mapped back by `to_reference`)
      // -> letters on planes of that orientation
      const letters_by_orientation = async (
        crystal: typeof conventional,
        to_reference: Matrix3x3 = math.IDENTITY_3X3,
      ) => {
        const inv_lattice = math.inverse_3x3(crystal.lattice.matrix)
        const out: Record<string, Set<string>> = {}
        const elements = symmetry_elements_from_ops(await analyze_structure_symmetry(crystal))
        for (const { plane_normal, label } of elements) {
          if (!plane_normal) continue
          let normal = math.normalize_vec(
            math.mul_3x3_vec3(to_reference, math.mul_3x3_vec3(inv_lattice, plane_normal)),
          )
          if ((normal.find((val) => Math.abs(val) > 1e-6) ?? 1) < 0)
            normal = math.scale(normal, -1)
          ;(out[
            normal.map((val) => (Math.round(val * 1e3) / 1e3 + 0).toFixed(3)).join(`,`)
          ] ??= new Set()).add(label)
        }
        return out
      }
      const reference = await letters_by_orientation(conventional)
      expect(Object.keys(reference).length).toBeGreaterThan(0)
      expect(await letters_by_orientation(primitive)).toStrictEqual(reference)
      expect(
        await letters_by_orientation(rotated, math.transpose_3x3(rotation)),
      ).toStrictEqual(reference)
    },
  )

  // Sheared frames read cubic [110] as [51,-1,0]; labels come from the standardized frame, so
  // even glide letters match. Each group's generic orbit (conventional and primitive cell) is
  // given to moyo in the sheared basis b' = b + 50a, so ops, std_linear and the standardized
  // cell are moyo's own, not this test's transform.
  const lattice_for = (spg: number): Matrix3x3 => {
    // oxfmt-ignore
    if (spg <= 2) return [[5, 0, 0], [0.7, 6, 0], [-1.2, 0.9, 6.9]]
    // oxfmt-ignore
    if (spg <= 15) return [[5, 0, 0], [0, 6, 0], [-1.2, 0, 6.9]]
    if (spg <= 74) return diagonal_matrix([5, 6, 7])
    if (spg <= 142) return diagonal_matrix([5, 5, 7])
    // oxfmt-ignore
    if (spg <= 194) return [[5, 0, 0], [-2.5, 2.5 * Math.sqrt(3), 0], [0, 0, 7]]
    return cubic_matrix(5)
  }
  const shear = (crystal: ReturnType<typeof make_crystal>) => {
    const [vec_a, vec_b, vec_c] = crystal.lattice.matrix
    return make_crystal(
      [vec_a, math.add(vec_b, math.scale(vec_a, 50)), vec_c],
      crystal.sites.map(({ species, abc: [x_val, y_val, z_val] }) => ({
        element: species[0].element,
        abc: [x_val - 50 * y_val, y_val, z_val],
      })),
    )
  }
  test(`sheared cell (b' = b + 50a) keeps every element inventory and label`, async () => {
    const tally = (elements: SymmetryElement[]) => count_by(elements, `label`)
    for (let spg = 1; spg <= 230; spg++) {
      const conventional = make_crystal(lattice_for(spg), orbit_sites(spg))
      const sym_data = await analyze_structure_symmetry(conventional)
      expect(sym_data.number, `#${spg}`).toBe(spg)
      const primitive = transform_cell(conventional, `primitive`, sym_data)
      // references: the standard-setting ops as given, and moyo's labels of the unsheared
      // primitive cell, which must name the same letters (counts shrink with the centering)
      const reference = tally(elements_for(spg))
      const prim_reference = tally(
        symmetry_elements_from_ops(await analyze_structure_symmetry(primitive)),
      )
      expect(Object.keys(prim_reference).toSorted(), `#${spg} primitive labels`).toStrictEqual(
        Object.keys(reference).toSorted(),
      )
      for (const [crystal, expected, cell] of [
        [conventional, reference, `conventional`],
        [primitive, prim_reference, `primitive`],
      ] as const) {
        const sheared_data = await analyze_structure_symmetry(shear(crystal))
        expect(sheared_data.std_linear).not.toStrictEqual(col_major(math.IDENTITY_3X3))
        expect(
          tally(symmetry_elements_from_ops(sheared_data)),
          `#${spg} ${cell}`,
        ).toStrictEqual(expected)
      }
    }
  })

  test(`P321 (#150): hexagonal in-plane 2-fold axes have correct directions`, () => {
    // The 2-fold Ws here are non-symmetric in fractional coords, so a transposed
    // (row-major) decode yields wrong axes like [2,-1,0]
    const elements = elements_for(150)
    const two_fold_axes = new Set(
      elements
        .filter((elem) => elem.kind === `rotation` && elem.order === 2)
        .map((elem) => String(elem.axis)),
    )
    expect(two_fold_axes).toStrictEqual(new Set([`1,0,0`, `0,1,0`, `1,1,0`]))
    expect(
      elements.some((element) => element.order === 3 && String(element.axis) === `0,0,1`),
    ).toBe(true)
  })

  test(`I2_13 (#199): body centering halves the <111> axis period`, () => {
    // Without centering-aware reduction, ops composed with the (1/2,1/2,1/2) centering
    // get intrinsic translation 5/6 along <111> and a bogus "3_0" label
    const elements = elements_for(199)
    for (const elem of elements) {
      expect(elem.label).toMatch(/^(?:-?[1-6](?:_[1-5])?|[mabcndeg])$/)
    }
    const labels = new Set(elements.map((elem) => elem.label))
    expect(labels).toContain(`3`)
    expect(labels).toContain(`2_1`)
  })

  // Brute force: a translate meeting the cell is offset by t ∈ −point + [0, 1]³ − [0, 1]·axis
  test(`clip_axis_family draws every in-cell piece of sheared Im-3m axes`, () => {
    // oxfmt-ignore
    const lattice: Matrix3x3 = [[4, 0, 0], [200, 4, 0], [0, 0, 4]]
    for (const { point, axis, plane_normal } of symmetry_elements_from_ops(sheared_ops(229))) {
      if (!axis || plane_normal) continue
      const [range_x, range_y, range_z] = point.map((coord, dim) => [
        Math.floor(-coord - Math.max(axis[dim], 0)),
        Math.ceil(1 - coord - Math.min(axis[dim], 0)),
      ])
      const expected = new Set<string>()
      for (let t_x = range_x[0]; t_x <= range_x[1]; t_x++)
        for (let t_y = range_y[0]; t_y <= range_y[1]; t_y++)
          for (let t_z = range_z[0]; t_z <= range_z[1]; t_z++) {
            const segment = clip_line_to_cell(math.add(point, [t_x, t_y, t_z]), axis, lattice)
            if (segment) expected.add(piece_key(segment))
          }
      const pieces = clip_axis_family(point, axis, lattice)
      expect(pieces).toHaveLength(expected.size)
      expect(new Set(pieces.map(piece_key))).toStrictEqual(expected)
    }
  })
})

describe(`cell clipping helpers`, () => {
  const cubic_2 = cubic_matrix(2)

  // [name, point, direction, low and high endpoint, null for a miss]. clip_line_to_cell
  // promises no endpoint ordering, so the returned pair is sorted by z before comparing.
  test.each([
    [`axis along z through origin`, [0, 0, 0], [0, 0, 1], [0, 0, 0], [0, 0, 2]],
    [`shifted axis`, [0.25, 0.25, 0.5], [0, 0, 1], [0.5, 0.5, 0], [0.5, 0.5, 2]],
    [`body diagonal`, [0, 0, 0], [1, 1, 1], [0, 0, 0], [2, 2, 2]],
    [`line outside the cell`, [1.5, 0.5, 0], [0, 0, 1], null, null],
  ] as [string, Vec3, Vec3, Vec3 | null, Vec3 | null][])(
    `clip_line_to_cell: %s`,
    (_name, point, direction, low_end, high_end) => {
      const seg = clip_line_to_cell(point, direction, cubic_2)
      const sorted = seg?.toSorted((vec_a, vec_b) => vec_a[2] - vec_b[2]) ?? null
      expect(sorted).toStrictEqual(low_end && [low_end, high_end])
    },
  )

  test(`clip_plane_family: the z = 0 mirror family is the bottom and top faces`, () => {
    const polygons = clip_plane_family([0.5, 0.5, 0], [0, 0, 1], cubic_2)
    const heights = [0, 2].map((height) => Array(4).fill(expect.closeTo(height, 12)))
    expect(polygons.map((poly) => poly.map((vert) => vert[2]))).toStrictEqual(heights)
    const corner_keys = new Set(polygons[0].map((vert) => `${vert[0]},${vert[1]}`))
    expect(corner_keys).toStrictEqual(new Set([`0,0`, `2,0`, `0,2`, `2,2`]))
  })

  test(`clip_plane_family: the [110] family crosses the cell once, through its center`, () => {
    // x + y = 0 and x + y = 2 (fractional) only touch cell edges and are dropped
    const polygons = clip_plane_family([0.5, 0.5, 0.5], [1, 1, 0], cubic_2)
    expect(polygons).toHaveLength(1)
    for (const vert of polygons[0]) expect(vert[0] + vert[1]).toBeCloseTo(2, 10)
  })

  test(`skew mirror: plane_normal is the plane covector, not the normal direction`, () => {
    // Mirror mapping a2 ↦ a1 − a2 (a symmetry of oblique lattices with |a2| = |a1 − a2|): its
    // normal direction [1,-2,0] is not the covector (0,1,0) of its plane y = const
    const skew_mirror: Matrix3x3 = [
      [1, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
    ]
    const elem = classify_symmetry_op(col_major(skew_mirror), [0, 0, 0])
    expect(elem).toMatchObject({ kind: `mirror`, label: `m`, axis: [1, -2, 0] })
    expect(elem?.plane_normal).toStrictEqual([0, 1, 0])
  })

  test(`clip_plane_family returns vertices in convex winding order`, () => {
    // The body-diagonal plane through the center cuts a regular hexagon, whose vertices must
    // be angle-sorted (else the polygon self-intersects): every turn has the same sign.
    const polygons = clip_plane_family([0.5, 0.5, 0.5], [1, 1, 1], cubic_2)
    // triangles at x + y + z = 1/2 and 5/2 around the hexagonal cross-section at 3/2
    expect(polygons.map((poly) => poly.length)).toStrictEqual([3, 6, 3])
    const poly = polygons[1]
    const normal = math.normalize_vec([1, 1, 1])
    const turn_signs = poly.map((vert, idx) => {
      const [next, after] = [1, 2].map((step) => poly[(idx + step) % poly.length])
      const [edge_a, edge_b] = [math.subtract(next, vert), math.subtract(after, next)]
      return Math.sign(math.dot(math.cross_3d(edge_a, edge_b), normal))
    })
    expect(new Set(turn_signs)).toStrictEqual(new Set([1])) // all same-sign → convex, no crossings
  })
})

describe(`dash_segments`, () => {
  test(`dashes touch both segment ends and never overlap`, () => {
    const segs = dash_segments(10, 0.45, 0.3)
    // floor((10 + 0.3) / (0.45 + 0.3)) = 13 dashes fit
    expect(segs).toHaveLength(13)
    // first dash starts at 0, last dash ends exactly at the segment length
    expect(segs[0].center - segs[0].length / 2).toBeCloseTo(0, 10)
    const last = segs[segs.length - 1]
    expect(last.center + last.length / 2).toBeCloseTo(10, 10)
    // uniform dash length, monotone centers, gaps >= requested gap
    for (let idx = 0; idx < segs.length; idx++) {
      expect(segs[idx].length).toBeCloseTo(0.45, 10)
      if (idx > 0) {
        const gap =
          segs[idx].center -
          segs[idx].length / 2 -
          (segs[idx - 1].center + segs[idx - 1].length / 2)
        expect(gap).toBeGreaterThanOrEqual(0.3 - 1e-10)
      }
    }
  })

  // Below two dash periods (2*0.45 + 0.3 = 1.2) only a single dash fits: it spans the whole
  // segment while shorter than one dash length, and is centered once it is capped at 0.45
  test.each([
    [`shorter than one dash`, 0.3, [{ center: 0.15, length: 0.3 }]],
    [`exactly one dash`, 0.45, [{ center: 0.225, length: 0.45 }]],
    [`between one and two dash periods`, 0.9, [{ center: 0.45, length: 0.45 }]],
  ])(`%s: a single segment`, (_label, length, expected) => {
    expect(dash_segments(length, 0.45, 0.3)).toStrictEqual(expected)
  })

  test.each([
    { length: 0, dash: 0.4, gap: 0.2 },
    { length: -1, dash: 0.4, gap: 0.2 },
    { length: 5, dash: 0, gap: 0.2 },
    { length: 5, dash: 0.4, gap: -0.1 },
  ])(`degenerate input (len=$length dash=$dash gap=$gap) gives no segments`, (args) => {
    expect(dash_segments(args.length, args.dash, args.gap)).toStrictEqual([])
  })

  test(`zero gap tiles the segment completely`, () => {
    const segs = dash_segments(2, 0.5, 0)
    const covered = segs.reduce((sum, seg) => sum + seg.length, 0)
    expect(covered).toBeCloseTo(2, 10)
  })
})

describe(`tile_symmetry_elements`, () => {
  // diagonal supercells as per-axis tile counts
  const tile = (elements: SymmetryElement[], counts: Vec3) =>
    tile_symmetry_elements(elements, diagonal_matrix(counts))
  const tiling_reason = (elements: SymmetryElement[], counts: Vec3) =>
    symmetry_tiling_reason(elements, diagonal_matrix(counts))
  const cell = cubic_matrix(4)
  const mirror: SymmetryElement = {
    kind: `mirror`,
    order: 2,
    label: `m`,
    axis: [1, 0, 0],
    plane_normal: [1, 0, 0],
    point: [0.25, 0, 0],
    translation: null,
    locus: `m-x`,
  }
  const screw: SymmetryElement = {
    kind: `screw`,
    order: 2,
    label: `2_1`,
    axis: [0, 0, 1],
    plane_normal: null,
    point: [0.5, 0.5, 0],
    translation: [0, 0, 0.5],
    locus: `screw-z`,
  }

  test.each([
    [2, 1, 3],
    [4001, 1, 1],
    [1, 1e9, 1e9],
    [Infinity, 1, 1],
  ] as Vec3[])(`preflights %s,%s,%s without allocating translated elements`, (...tiling) => {
    const elements = [mirror, screw]
    const expected = tile(elements, tiling).unavailable_reason
    expect(
      tiling_reason(
        elements.map((element) => ({
          ...element,
          get point(): Vec3 {
            throw new Error(
              `Preflight must not read coordinates to allocate translated elements`,
            )
          },
        })),
        tiling,
      ),
    ).toBe(expected)
  })

  test(`repeats each element per tile at unchanged Cartesian positions`, () => {
    const elements = [mirror, screw]
    expect(tile(elements, [1, 1, 1]).elements).toBe(elements)
    const tiling: Vec3 = [2, 1, 3]
    const block = math.scale_lattice_matrix(cell, tiling)
    // Along-plane/axis translations must not add coincident geometry.
    const tiled = tile([mirror, screw], tiling).elements
    expect(tiled.filter((copy) => copy.locus === mirror.locus)).toHaveLength(2)
    expect(tiled.filter((copy) => copy.locus === screw.locus)).toHaveLength(2)

    for (const element of [mirror, screw]) {
      const cart = frac_to_cart_direction(element.point, cell)
      const matches = tiled.filter(
        (copy) =>
          copy.locus === element.locus &&
          math.euclidean_dist(frac_to_cart_direction(copy.point, block), cart) < 1e-9,
      )
      expect(matches, `${element.label} at its original place`).toHaveLength(1)
    }
    const mirror_x = tiled
      .filter((copy) => copy.locus === mirror.locus)
      .map((copy) => frac_to_cart_direction(copy.point, block)[0])
      .toSorted((one, two) => one - two)
    expect(mirror_x.map((coord) => Number(coord.toFixed(9)))).toStrictEqual([1, 5])
    // the screw line runs along c, so tiling along c alone adds nothing
    expect(tile([screw], [1, 1, 4]).elements).toHaveLength(1)
    expect(tile([mirror], [1, 4, 4]).elements).toHaveLength(1)

    // Cartesian screw/glide translations survive the basis change.
    for (const copy of tiled) {
      const source = copy.locus === mirror.locus ? mirror : screw
      if (!source.translation) continue
      expect(frac_to_cart_direction(copy.translation as Vec3, block)).toStrictEqual(
        frac_to_cart_direction(source.translation, cell).map((val) => expect.closeTo(val, 9)),
      )
    }
    // while directions stay primitive integer vectors for the family clippers
    const oblique: SymmetryElement = { ...mirror, axis: [1, 1, 0], plane_normal: [1, 1, 0] }
    expect(tile([oblique], tiling).elements[0]).toMatchObject({
      axis: [1, 2, 0],
      plane_normal: [2, 1, 0],
    })
  })

  // A plane shifts by the exact integer plane_normal · offset, whatever the metric
  test(`tiles planes by their integer covector, independent of the metric`, () => {
    const hexagonal: Matrix3x3 = [
      [3, 0, 0],
      [-1.5, (3 * Math.sqrt(3)) / 2, 0],
      [0, 0, 5],
    ]
    // Cartesian normal along x: direction [1, 0, 0], plane (2 -1 0) in this cell
    const mirror_x: SymmetryElement = { ...mirror, plane_normal: [2, -1, 0], point: [0, 0, 0] }
    const tiled = tile([mirror_x], [1, 2, 1]).elements
    expect(tiled).toHaveLength(2)
    // the two planes really do sit at different distances along the normal
    const block = math.scale_lattice_matrix(hexagonal, [1, 2, 1])
    const to_cart = math.create_frac_to_cart(block)
    const offsets = tiled.map((copy) => to_cart(copy.point)[0])
    expect(Math.abs(offsets[0] - offsets[1])).toBeCloseTo(1.5, 9)
    // while a translation that genuinely lies in the plane still dedups away
    expect(tile([mirror_x], [1, 1, 3]).elements).toHaveLength(1)
    const planes: SymmetryElement[] = [mirror, { ...mirror, kind: `glide`, label: `g` }]
    expect(tile(planes, [1, 1e9, 1e9])).toStrictEqual({
      elements: planes,
      unavailable_reason: null,
    })
  })

  // Rotoinversion centers repeat along the axis, unlike plain rotation lines.
  test(`repeats a rotoinversion along its axis but not a rotation`, () => {
    const rotation: SymmetryElement = {
      ...screw,
      kind: `rotation`,
      order: 4,
      label: `4`,
      point: [0, 0, 0],
      translation: null,
      locus: `line-z`,
    }
    const roto: SymmetryElement = { ...rotation, kind: `rotoinversion`, label: `-4` }
    expect(tile([rotation], [1, 1, 3]).elements).toHaveLength(1)
    expect(tile([roto], [1, 1, 3]).elements).toHaveLength(3)
    const centers = [roto, { ...roto, point: [0, 0, 0.5] as Vec3 }]
    const center_z = tile(centers, [1, 1, 3]).elements.map(({ point }) => point[2])
    expect(center_z).toStrictEqual([0, 1 / 3, 2 / 3, 1 / 6, 0.5, 5 / 6])
    // Custom source centers outside the unit cell remain outside it; coincident copies dedup.
    expect(
      tile([roto, { ...roto, point: [0, 0, 1] }], [1, 1, 2]).elements.map(
        ({ point }) => point[2],
      ),
    ).toStrictEqual([0, 0.5, 1])
    // and the two never collapse into each other despite sharing a locus
    expect(tile([rotation, roto], [1, 1, 2]).elements).toHaveLength(3)
  })

  test(`deduplicates before enforcing the cap and refuses oversized overlays`, () => {
    const many = Array.from({ length: 200 }, (_, idx) => ({ ...mirror, locus: `m-${idx}` }))
    expect(many.length * 64).toBeGreaterThan(MAX_TILED_SYM_ELEMENTS)
    expect(tile(many, [4, 4, 4]).elements).toHaveLength(800)
    expect(tile(many, [2, 1, 1]).elements).toHaveLength(400)
    expect(tile(many, [20, 1, 1]).elements).toHaveLength(MAX_TILED_SYM_ELEMENTS)
    const refused = tile(many, [21, 1, 1])
    expect(refused.elements).toStrictEqual([])
    expect(refused.unavailable_reason).toContain(
      `exceeds ${MAX_TILED_SYM_ELEMENTS} unique elements`,
    )
    expect(tile([], [1e9, 1e9, 1e9]).elements).toStrictEqual([])
    expect(tile([mirror], [1, 1e9, 1e9]).elements).toHaveLength(1)
    expect(tile([screw], [1, 1, 1e9]).elements).toHaveLength(1)
    const diagonal: SymmetryElement = { ...mirror, axis: [1, 1, 1], plane_normal: [1, 1, 1] }
    // 298 base-cell levels, but levels 100 apart are one (1 1 1) family of the supercell, and
    // each family element draws all its in-cell planes
    expect(tile([diagonal], [100, 100, 100]).elements).toHaveLength(100)
  })

  test(`treats a null axis (inversion centre) and fractional counts safely`, () => {
    const centre: SymmetryElement = {
      kind: `inversion`,
      order: 1,
      label: `-1`,
      axis: null,
      plane_normal: null,
      point: [0, 0, 0],
      translation: null,
      locus: `inv`,
    }
    const tiled = tile([centre], [2, 1, 1]).elements
    expect(tiled.map((copy) => copy.axis)).toStrictEqual([null, null])
    expect(tiled.map((copy) => copy.point[0])).toStrictEqual([0, 0.5])
    expect(tile([centre], [0.5, 1, 1]).elements).toStrictEqual([centre])
    // a sheared det-2 supercell holds base cells 0 and b, whose centre (0, 1, 0) · M⁻¹ lands
    // at (½, ½, 0); a mirror ⟂ a becomes the (1 -1 0) plane of the supercell basis
    // oxfmt-ignore
    const sheared: Matrix3x3 = [[1, 1, 0], [-1, 1, 0], [0, 0, 1]]
    const centres = tile_symmetry_elements([centre], sheared).elements
    expect(centres.map(({ point }) => point)).toStrictEqual([
      [0, 0, 0],
      [0.5, 0.5, 0],
    ])
    const mirror_a: SymmetryElement = { ...centre, kind: `mirror`, plane_normal: [1, 0, 0] }
    const [plane] = tile_symmetry_elements([mirror_a], sheared).elements
    expect(plane.plane_normal).toStrictEqual([1, -1, 0])
    // the 4001 base-cell levels of a mirror ⟂ b are one (1 1 0) family of this supercell
    const mirror_b: SymmetryElement = { ...mirror_a, plane_normal: [0, 1, 0] }
    // oxfmt-ignore
    const long_shear: Matrix3x3 = [[1, 1, 0], [-4000, 1, 0], [0, 0, 1]]
    expect(tile_symmetry_elements([mirror_b], long_shear)).toMatchObject({
      elements: [{ plane_normal: [1, 1, 0] }],
      unavailable_reason: null,
    })
    // input-cell centres wrap into the supercell; a det-1 shear still changes the basis
    const off_axis = { ...centre, point: [0.5, 0.25, 0.5] as Vec3 }
    const wrapped = tile_symmetry_elements([off_axis], sheared).elements.map(
      ({ point }) => point,
    )
    expect(wrapped.toSorted((one, two) => one[0] - two[0])).toStrictEqual([
      [0.375, 0.875, 0.5],
      [0.875, 0.375, 0.5],
    ])
    // a det-1 shear far from the identity keeps axes exact: a ⟂-free 2-fold along a becomes
    // M⁻ᵀ·a = (N+1, N, 0), which a float ratio search rounded to (1, 1, 0)
    const far_shear = (big_n: number): Matrix3x3 => [
      [1, -big_n, 0],
      [-1, big_n + 1, 0],
      [0, 0, 1],
    ]
    const two_fold: SymmetryElement = {
      ...centre,
      kind: `rotation`,
      order: 2,
      label: `2`,
      axis: [1, 0, 0],
    }
    const [far] = tile_symmetry_elements([two_fold], far_shear(100_000)).elements
    expect(far.axis).toStrictEqual([100_001, 100_000, 0])
    // drawing such an axis clips ~(2N+2)·2 translates (one per crossing of the cell), and
    // [1, -N, N²] (N = 10⁴) clips ~N²: both are refused before rendering, by the preflight too
    const clip_limit = `exceeds the axis and plane clipping work limit`
    const wrap_n = 10_000
    // oxfmt-ignore
    const wrap_shear: Matrix3x3 = [[1, wrap_n, 0], [0, 1, wrap_n], [0, 0, 1]]
    for (const supercell of [far_shear(2_000_000), wrap_shear]) {
      expect(symmetry_tiling_reason([two_fold], supercell)).toContain(clip_limit)
      expect(tile_symmetry_elements([two_fold], supercell)).toMatchObject({
        elements: [],
        unavailable_reason: expect.stringContaining(clip_limit),
      })
    }
    // an already-sheared input cell hands over such an axis directly: no supercell, still refused
    const sheared_axis: SymmetryElement = { ...two_fold, axis: [1, -wrap_n, wrap_n ** 2] }
    expect(tile_symmetry_elements([sheared_axis], math.IDENTITY_3X3)).toMatchObject({
      elements: [],
      unavailable_reason: expect.stringContaining(clip_limit),
    })
    // det 1, though its Number products N² and N² - 1 both round to 10000000200000000
    const det_n = 100_000_001
    // oxfmt-ignore
    const det_shear: Matrix3x3 = [[det_n, det_n - 1, 0], [det_n + 1, det_n, 0], [0, 0, 1]]
    expect(tile_symmetry_elements([centre], det_shear).elements[0].point).toStrictEqual([
      0, 0, 0,
    ])
    // cofactors like N² pass 2^53 and must stay exact: M⁻ᵀ·(1, N, 0) = (1, 0, 0)
    const huge_n = 100_000_001
    // oxfmt-ignore
    const huge_shear: Matrix3x3 = [[1, huge_n, 0], [0, 1, huge_n], [0, 0, 1]]
    const huge_axis: SymmetryElement = { ...two_fold, axis: [1, huge_n, 0] }
    const [exact] = tile_symmetry_elements([huge_axis], huge_shear).elements
    expect(exact.axis).toStrictEqual([1, 0, 0])
    // the 4001 base-cell translates of an a-axis 2-fold are one line family of this supercell
    // oxfmt-ignore
    const tall_shear: Matrix3x3 = [[1, 1, 0], [0, 4001, 0], [0, 0, 1]]
    expect(tile_symmetry_elements([two_fold], tall_shear)).toMatchObject({
      elements: [{ axis: [4001, -1, 0] }],
      unavailable_reason: null,
    })
    const unimodular = math.IDENTITY_3X3.with(0, [1, 1, 0]) as Matrix3x3
    const [moved] = tile_symmetry_elements(
      [{ ...centre, point: [0.5, 0.5, 0.5] }],
      unimodular,
    ).elements
    expect(moved.point).toStrictEqual([0.5, 0, 0.5])
  })
})

// The refusal notice is HTML over the canvas: it must let hovers and drags through to the scene
test(`SymmetryElements refusal notice passes pointer events through`, () => {
  const { unmount_scene } = mount_scene((anchor) =>
    SymmetryElements(anchor, {
      lattice: cubic_matrix(4),
      tiling_result: { elements: [], unavailable_reason: `Symmetry overlay refused` },
    }),
  )
  onTestFinished(unmount_scene)
  flushSync()
  const notice = document.querySelector<HTMLElement>(`[role="status"]`)
  expect(notice?.textContent?.trim()).toBe(`Symmetry overlay refused`)
  // on the HTML wrapper div threlte puts around it (the card inherits it in a browser)
  expect(notice?.parentElement?.style.pointerEvents).toBe(`none`)
})
