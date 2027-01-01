import type { ElementSymbol } from '#lib/element/index.ts'
import type { Matrix3x3, Vec2, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import type { RadiationType } from '#lib/scattering/index.ts'
import { electron_form_factor, xray_form_factor } from '#lib/scattering/index.ts'
import type { Crystal } from '#lib/structure/index.ts'
import { get_density } from '#lib/structure/density.ts'
import { parse_structure_file } from '#lib/structure/parse.ts'
import { make_supercell } from '#lib/structure/supercell.ts'
import { apply_symmetry_operations } from '#lib/symmetry/wyckoff.ts'
import {
  structure_xrd_pattern,
  xrd_symmetry_rotations,
} from '#lib/xrd/async-compute.svelte.ts'
import {
  compute_xrd_pattern,
  electron_wavelength,
  enumerate_reciprocal_points,
  KA2_KA1_INTENSITY_RATIO,
  structure_factors_squared,
  WAVELENGTHS,
  xray_source_lines,
} from '#lib/xrd/compute-xrd.ts'
import type { HklObj, RecipPoint, XrdOptions, XrdPattern } from '#lib/xrd/index.ts'
import { operations_from_number } from '@spglib/moyo-wasm'
import file_system from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { beforeAll, describe, expect, test } from 'vite-plus/test'
import { fixture_id, xrd_patterns } from '../fixtures/xrd/index.ts'
import {
  fcc_cell,
  init_moyo_for_tests,
  make_crystal,
  make_rocksalt,
  read_maybe_gz,
} from '../test-fixtures.ts'

beforeAll(init_moyo_for_tests)

const structures_dir = path.resolve(process.cwd(), `src/site/structures`)

// pymatgen's single Cu/Mo Kα wavelengths (the 2:1 Kα1/Kα2 centroids), which its reference
// patterns were computed at. The `CuKa` key now emits the doublet instead.
const CU_KA = 1.54184
const MO_KA = 0.71073

const make_simple_cubic_structure = (a_len: number, element: ElementSymbol = `H`): Crystal =>
  make_crystal(a_len, [{ element, abc: [0, 0, 0], label: `${element}1` }])

// One peak's families in output order (sorted by representative) as `h,k,l×multiplicity; ...`
const families_text = (families: HklObj[] | undefined): string =>
  (families ?? []).map(({ hkl, multiplicity }) => `${hkl}×${multiplicity}`).join(`; `)

// hexagonal lattice in pymatgen's Lattice.hexagonal orientation
const hexagonal_lattice = (a_len: number, c_len: number): Matrix3x3 => [
  [a_len, 0, 0],
  [-a_len / 2, (a_len * Math.sqrt(3)) / 2, 0],
  [0, 0, c_len],
]

// Intensity of the peak whose hkl family list contains `target`. Throws rather than
// returning null so a missing reflection names itself instead of failing a later comparison.
const intensity_of = (pattern: XrdPattern, target: string): number => {
  const peak_idx = (pattern.hkls ?? []).findIndex((families) =>
    families.some((family) => family.hkl.join(``) === target),
  )
  if (peak_idx === -1) throw new Error(`no ${target} peak among ${pattern.x.length} peaks`)
  return pattern.y[peak_idx]
}

// Families from first principles: within a peak, each family's ±W⁻ᵀ orbit under the
// point-group rotations W has `multiplicity` members and is labelled by its lexicographically
// largest member, a peak's families are disjoint, and together they are exactly the brute-force
// hkl that reflect at the peak's 2θ (single line, within the 1e-5° merge tolerance). Returns
// how many orbit members reflect outside their family's peak: 0 for an exactly symmetric
// metric, more when a cell that is symmetric only to symprec splits nominally equal lines.
const expect_orbit_families = (
  structure: Crystal,
  pattern: XrdPattern,
  rotations: Matrix3x3[],
  two_theta_max: number,
) => {
  const recip_ops = rotations.map((rot) => math.transpose_3x3(math.inverse_3x3(rot)))
  const orbit_of = (hkl: Vec3): Vec3[] => {
    const images = recip_ops.flatMap((op) => {
      // `|| 0` folds -0 into 0 so images compare equal to the pattern's hkl
      const image = math.dot(op, hkl).map((val) => Math.round(val) || 0) as Vec3
      return [image, image.map((val) => -val || 0) as Vec3]
    })
    return [...new Map(images.map((image) => [String(image), image])).values()]
  }
  // |h_i| = |a_i·g| ≤ |a_i|·|g| bounds every reflection with |g| ≤ g_max
  const { matrix } = structure.lattice
  const recip_cols = math.inverse_3x3(matrix)
  const g_max = (2 * Math.sin(math.to_radians(two_theta_max / 2))) / CU_KA
  const [h_max, k_max, l_max] = matrix.map((row) => Math.ceil(g_max * Math.hypot(...row)))
  const brute = pattern.x.map(() => new Set<string>())
  for (let h_idx = -h_max; h_idx <= h_max; h_idx++) {
    for (let k_idx = -k_max; k_idx <= k_max; k_idx++) {
      for (let l_idx = -l_max; l_idx <= l_max; l_idx++) {
        const g_norm = Math.hypot(...math.dot(recip_cols, [h_idx, k_idx, l_idx]))
        if (g_norm === 0 || g_norm > g_max) continue
        const two_theta = math.to_degrees(2 * Math.asin((CU_KA * g_norm) / 2))
        const peak_idx = pattern.x.findIndex((angle) => Math.abs(angle - two_theta) < 1e-5)
        if (peak_idx !== -1) brute[peak_idx].add(String([h_idx, k_idx, l_idx]))
      }
    }
  }
  const lex_desc = (hkl_1: Vec3, hkl_2: Vec3) =>
    hkl_2[0] - hkl_1[0] || hkl_2[1] - hkl_1[1] || hkl_2[2] - hkl_1[2]
  let n_split = 0
  for (const [peak_idx, families] of (pattern.hkls ?? []).entries()) {
    const union = new Set<string>()
    for (const { hkl, multiplicity } of families) {
      const full_orbit = orbit_of(hkl)
      const orbit = full_orbit.filter((member) => brute[peak_idx].has(String(member)))
      n_split += full_orbit.length - orbit.length
      expect(orbit).toHaveLength(multiplicity ?? -1)
      expect(hkl).toStrictEqual(orbit.toSorted(lex_desc)[0])
      for (const member of orbit) {
        expect(union.has(String(member)), `${member} in two families`).toBe(false)
        union.add(String(member))
      }
    }
    expect([...union].toSorted(), `hkls at 2θ=${pattern.x[peak_idx]}`).toStrictEqual(
      [...brute[peak_idx]].toSorted(),
    )
  }
  return n_split
}

describe(`compute_xrd_pattern parity with pymatgen JSON`, () => {
  // Pair each structure file with its precomputed XRD pattern from ../fixtures/xrd. These pin
  // what no invariant can: the form-factor tables (8 elements over cubic, tetragonal, trigonal
  // and monoclinic cells, mp-1183089 at γ = 32°), the Lorentz-polarization convention and
  // (mp-10018 only) the 1e-5° peak-merge tolerance, which every other test lets range from
  // 1e-6° to 1e-3°.
  const file_pairs = file_system
    .readdirSync(structures_dir)
    .filter((name) => /\.json(?:\.gz)?$/.test(name) && xrd_patterns[fixture_id(name)])
    .map((name) => ({ name, expected: xrd_patterns[fixture_id(name)] }))
  // pymatgen merges hkl whose absolute indices are permutations of each other, wrong for these
  // cells (mp-10018 is Fm-3m in a primitive basis, mp-12712 is R-3); orbits cover them instead
  const pymatgen_misgrouped = new Set([`mp-10018-Ac1-cubic`, `mp-12712`])
  // a cell symmetric only to symprec: its nominally equal lines split by ~1e-4° at high 2θ,
  // more than the 1e-5° merge tolerance, so some orbits span two adjacent peaks
  const near_symmetric = new Set([`mp-10018-Ac1-cubic`])

  // Guards the table below against silently becoming empty
  test(`found structure/XRD JSON pairs`, () => {
    expect(file_pairs.length).toBeGreaterThan(0)
  })

  test.each(file_pairs.map((pair) => [pair.name, pair] as const))(
    `compare XRD for %s`,
    async (name, { expected }) => {
      const structure_json = read_maybe_gz(path.join(structures_dir, name))
      const structure = parse_structure_file(structure_json, name) as Crystal | null
      expect(structure).not.toBeNull()
      if (!structure) return
      const symmetry_rotations = await xrd_symmetry_rotations(structure)
      const computed = compute_xrd_pattern(structure, {
        wavelength: CU_KA,
        scaled: true,
        two_theta_range: [0, 90],
        symmetry_rotations,
      })
      expect(computed.family_grouping).toBe(`symmetry`)

      // Peak for peak in both directions: same count, 2θ, d and normalized intensity (both
      // scaled to max=100). Measured gaps ≤ 6e-14° and ≤ 9e-14 in y over every fixture, so
      // a missing, extra or shifted peak fails, as does the Z − 41.78214·s² prefactor missing
      // from the atomic scattering factor (which skewed relative heights 38.3 vs 51.0)
      expect(computed.x).toHaveLength(expected.x.length)
      for (const [idx, two_theta] of expected.x.entries()) {
        expect(Math.abs(computed.x[idx] - two_theta), `2θ=${two_theta}`).toBeLessThan(1e-10)
        expect(Math.abs(computed.y[idx] - expected.y[idx]), `y at ${two_theta}`).toBeLessThan(
          1e-10,
        )
        const [computed_d, expected_d] = [computed.d_hkls?.[idx], expected.d_hkls?.[idx]]
        if (expected_d !== undefined) {
          expect(Math.abs((computed_d ?? NaN) - expected_d)).toBeLessThan(1e-10)
        }
      }

      const n_split = expect_orbit_families(structure, computed, symmetry_rotations, 90)
      expect(n_split > 0).toBe(near_symmetric.has(fixture_id(name)))
      if (pymatgen_misgrouped.has(fixture_id(name))) return
      const family_text = (families: XrdPattern[`hkls`], idx: number) =>
        (families?.[idx] ?? [])
          .map(({ hkl, multiplicity }) => `${hkl}×${multiplicity}`)
          .toSorted()
          .join(`; `)
      for (const idx of expected.x.keys()) {
        expect(family_text(computed.hkls, idx), `hkls at 2θ=${expected.x[idx]}`).toBe(
          family_text(expected.hkls, idx),
        )
      }
    },
  )
})

// Asymmetric unit expanded by the ITA standard setting of space group `number`, matching
// pymatgen's Structure.from_spacegroup for these settings
const from_spacegroup = (
  number: number,
  lattice: number | Matrix3x3, // number → cubic
  asym_unit: [ElementSymbol, Vec3][],
): Crystal => {
  const operations = operations_from_number(number, { type: `Standard` }, false)
  return make_crystal(
    lattice,
    asym_unit.flatMap(([element, abc]) =>
      apply_symmetry_operations(abc, operations).map((pos): [ElementSymbol, Vec3] => [
        element,
        pos,
      ]),
    ),
  )
}

// pymatgen merges every hkl whose absolute indices are permutations of each other, wrong
// whenever the point group is smaller than the lattice's holohedry: e.g. quartz {101} ×12 is
// really 101 ×6 + 10-1 ×6 (P3₂21 has no mirror taking l to -l at fixed h, k), corundum
// {102} ×12 is 102 ×6 + 10-2 ×6 and pyrite {210} ×24 is 210 ×12 + 201 ×12 (Pa-3 lacks the
// 4-fold axes). Families must be the orbits of the Laue group (point group + inversion).
// oxfmt-ignore
test.each<[string, number, number | Matrix3x3, [ElementSymbol, Vec3][], number, [number, string]]>([
  [`quartz`, 154, hexagonal_lattice(4.913, 5.405), [[`Si`, [0.4697, 0, 0]], [`O`, [0.4135, 0.2669, 0.1191]]], 12, [26.66395, `1,0,-1×6; 1,0,1×6`]],
  [`corundum`, 167, hexagonal_lattice(4.759, 12.99), [[`Al`, [0, 0, 0.35216]], [`O`, [0.30624, 0, 0.25]]], 12, [25.598189, `1,0,-2×6; 1,0,2×6`]],
  [`pyrite`, 205, 5.417, [[`Fe`, [0, 0, 0]], [`S`, [0.385, 0.385, 0.385]]], 24, [37.111334, `2,0,1×12; 2,1,0×12`]],
])(`%s hkl families follow the point group, not index permutations`, async (_name, spg_num, lattice, asym_unit, laue_order, [split_angle, split_text]) => {
  const structure = from_spacegroup(spg_num, lattice, asym_unit)
  const options: XrdOptions = { wavelength: CU_KA, two_theta_range: [0, 90] }
  const symmetry_rotations = await xrd_symmetry_rotations(structure)
  // -3m (quartz 32 and corundum -3m) and m-3 (pyrite): 12 and 24 operations ±W⁻ᵀ
  const laue_ops = symmetry_rotations.flatMap((rot) => [rot, rot.map((row) => row.map((val) => -val))])
  expect(new Set(laue_ops.map(String)).size).toBe(laue_order)
  const pattern = compute_xrd_pattern(structure, { ...options, symmetry_rotations })
  expect(pattern.family_grouping).toBe(`symmetry`)
  expect(expect_orbit_families(structure, pattern, symmetry_rotations, 90)).toBe(0)
  const split_idx = pattern.x.findIndex((angle) => Math.abs(angle - split_angle) < 1e-5)
  expect(families_text(pattern.hkls?.[split_idx])).toBe(split_text)

  // Without rotations only Friedel pairs merge, and the result says so. Positions and
  // intensities stay bit-identical: grouping only relabels the summed reflections.
  const friedel = compute_xrd_pattern(structure, options)
  expect(friedel.family_grouping).toBe(`friedel`)
  expect([friedel.x, friedel.y, friedel.d_hkls]).toStrictEqual([
    pattern.x,
    pattern.y,
    pattern.d_hkls,
  ])
  const total = (families: HklObj[]) =>
    families.reduce((sum, { multiplicity = 0 }) => sum + multiplicity, 0)
  for (const [idx, families] of (friedel.hkls ?? []).entries()) {
    expect(families.every(({ multiplicity }) => multiplicity === 2)).toBe(true)
    expect(total(families)).toBe(total(pattern.hkls?.[idx] ?? []))
  }
})

// Exact invariants of kinematic diffraction, on 2θ and on intensities on the 0–100 scale.
// Measured gaps ≤ 3e-14° and ≤ 7e-14, so 1e-10 leaves 3 orders of margin.
describe(`compute_xrd_pattern invariants`, () => {
  const options: XrdOptions = { wavelength: CU_KA, two_theta_range: [10, 90] }
  // largest 2θ or intensity gap, peak for peak (Infinity when the peak counts differ)
  const pattern_gap = (pattern: XrdPattern, reference: XrdPattern): number =>
    pattern.x.length === reference.x.length
      ? Math.max(
          ...reference.x.flatMap((two_theta, idx) => [
            Math.abs(pattern.x[idx] - two_theta),
            Math.abs(pattern.y[idx] - reference.y[idx]),
          ]),
        )
      : Infinity
  const nacl = make_rocksalt(5.64)
  const half = 5.64 / 2
  const nacl_primitive = make_crystal(
    [
      [0, half, half],
      [half, 0, half],
      [half, half, 0],
    ],
    [
      [`Na`, [0, 0, 0]],
      [`Cl`, [0.5, 0.5, 0.5]],
    ],
  )
  const conventional = compute_xrd_pattern(nacl, options)

  // the pattern belongs to the crystal, not to the cell chosen to describe it
  test.each([
    [`primitive`, nacl_primitive],
    [`2×1×3 conventional supercell`, make_supercell(nacl, [2, 1, 3])],
    [`2×2×2 primitive supercell`, make_supercell(nacl_primitive, [2, 2, 2])],
  ])(`rock salt %s gives the conventional cell's pattern`, (_label, cell) => {
    expect(pattern_gap(compute_xrd_pattern(cell, options), conventional)).toBeLessThan(1e-10)
  })

  // |F(g)|² is unchanged by a rigid translation, which only multiplies F by a phase
  test(`an origin shift leaves the pattern unchanged`, () => {
    const shift: Vec3 = [0.137, 0.291, 0.403]
    const shifted = make_crystal(
      5.64,
      nacl.sites.map(({ species, abc }) => [
        species[0].element,
        abc.map((coord, idx) => (coord + shift[idx]) % 1) as Vec3,
      ]),
    )
    expect(pattern_gap(compute_xrd_pattern(shifted, options), conventional)).toBeLessThan(
      1e-10,
    )
  })

  // Lattice centring extinctions: F-centring kills mixed-parity hkl, I-centring odd h+k+l.
  // Diamond's (0,0,0)/(¼,¼,¼) basis further kills all-even hkl with h+k+l = 4n+2 (200, 222).
  const silicon = make_crystal(
    5.431,
    [
      [0, 0, 0],
      [0, 0.5, 0.5],
      [0.5, 0, 0.5],
      [0.5, 0.5, 0],
      [0.25, 0.25, 0.25],
      [0.25, 0.75, 0.75],
      [0.75, 0.25, 0.75],
      [0.75, 0.75, 0.25],
    ].map((abc): [ElementSymbol, Vec3] => [`Si`, abc as Vec3]),
  )
  const bcc_iron = make_crystal(2.87, [
    [`Fe`, [0, 0, 0]],
    [`Fe`, [0.5, 0.5, 0.5]],
  ])
  const all_hkls = (pattern: XrdPattern) =>
    (pattern.hkls ?? []).flat().map(({ hkl }) => hkl.map(Math.abs))
  test.each([
    [
      `fcc rock salt: h, k, l unmixed`,
      nacl,
      ([h_idx, k_idx, l_idx]: Vec3) => h_idx % 2 === k_idx % 2 && k_idx % 2 === l_idx % 2,
    ],
    [
      `bcc iron: h + k + l even`,
      bcc_iron,
      ([h_idx, k_idx, l_idx]: Vec3) => (h_idx + k_idx + l_idx) % 2 === 0,
    ],
  ])(`systematic absences, %s`, (_label, structure, allowed) => {
    const hkls = all_hkls(compute_xrd_pattern(structure, options))
    expect(hkls.length).toBeGreaterThanOrEqual(3)
    expect(hkls.filter((hkl) => !allowed(hkl as Vec3))).toStrictEqual([])
  })

  test(`diamond shows 111, 220, 311, 400, 331, 422 and no 200 or 222`, () => {
    const pattern = compute_xrd_pattern(silicon, options)
    const labels = (pattern.hkls ?? []).map((families) => [
      ...new Set(
        families.map(({ hkl }) =>
          hkl
            .map(Math.abs)
            .toSorted((idx_1, idx_2) => idx_2 - idx_1)
            .join(``),
        ),
      ),
    ])
    expect(labels).toStrictEqual([[`111`], [`220`], [`311`], [`400`], [`331`], [`422`]])
  })
})

describe(`compute_xrd_pattern edge cases`, () => {
  test.each([
    [`Cu`, CU_KA],
    [`Mo`, MO_KA],
  ] as const)(
    `exact back-reflection is excluded so real peaks keep the normalization (%s Kα)`,
    (_anode, wavelength) => {
      // a = λ puts (200) exactly at 2θ = 180° (reachable with two_theta_range: null), where
      // sin²θ·|cosθ| = 0 once reported ~2e12, took the normalization max and pushed every real
      // peak under scaled_intensity_tol. Si, not H: H's form factor floors to 0 by s = 1.4 A^-1,
      // zeroing the artifact for Mo Kα so that row would test nothing.
      const pattern = compute_xrd_pattern(make_simple_cubic_structure(wavelength, `Si`), {
        wavelength,
        two_theta_range: null,
      })
      expect(pattern.x.length).toBeGreaterThan(0)
      expect([...pattern.x, ...pattern.y].every(Number.isFinite)).toBe(true)
      expect(pattern.x.every((angle) => angle < 180 - 1e-6)).toBe(true)
      // (100) survives AND anchors the 0..100 scale (`scaled` makes some peak 100 regardless)
      const at_60 = pattern.x.findIndex((angle) => Math.abs(angle - 60) < 1e-6)
      expect(at_60).toBeGreaterThanOrEqual(0)
      expect(pattern.y[at_60]).toBe(100)
    },
  )

  test(`default two_theta_range stops short of the Lorentz singularity`, () => {
    // The Lorentz factor 1/(sin²θ·|cosθ|) diverges as 2θ → 180°: a peak a hair short of it
    // (a·(1 + 1e-9) puts one at 179.995°) took the max and scaled real peaks to ~0.04. Only the
    // 90° default keeps that class out. With a = λ the (100) peak sits at 60°.
    const pattern = compute_xrd_pattern(make_simple_cubic_structure(CU_KA), {
      wavelength: CU_KA,
    })
    expect(pattern.x).toHaveLength(1)
    expect(pattern.x[0]).toBeCloseTo(60, 6)
    expect(pattern.y[0]).toBe(100)
  })

  test(`x-ray form factor decays monotonically instead of returning to Z`, () => {
    // f_x(s) = Z − 41.78·s²·Σaᵢexp(−bᵢs²) inverts Doyle–Turner electron amplitudes, valid only
    // at small s: unclamped it climbs back to +Z (H dipped to −0.0021 at s = 0.85, back to 1 by
    // s = 4), inverting Mo/Ag Kα patterns whose s_max = 1/λ reaches 1.41 and 1.78.
    for (const element of [`H`, `C`, `Si`, `Fe`, `Cs`] as const) {
      let prev = Infinity
      for (let s_val = 0; s_val <= 6; s_val += 0.005) {
        const val = xray_form_factor(element, s_val)
        expect(val).toBeGreaterThanOrEqual(0)
        expect(val).toBeLessThanOrEqual(prev + 1e-12)
        prev = val
      }
    }
  })

  test(`Ag Ka pattern is led by a real reflection, not a back-reflection artifact`, () => {
    const nacl = make_crystal(5.64, [
      { element: `Na`, abc: [0, 0, 0] },
      { element: `Cl`, abc: [0.5, 0.5, 0.5] },
    ])
    const pattern = compute_xrd_pattern(nacl, {
      wavelength: `AgKa`,
      two_theta_range: [0, 180],
    })
    const strongest = pattern.x[pattern.y.indexOf(Math.max(...pattern.y))]
    expect(strongest).toBeLessThan(20) // was a spurious 176° peak
  })

  test(`intensities scale to 100 even when raw values are below 1`, () => {
    // Raw |F|² is in fm² for neutrons: V's b_coh of −0.3824 fm puts every peak under 1, where a
    // Math.max(1, ...) normalization floor capped the pattern at 92
    const structure = make_crystal(
      [
        [3.1, 0, 0],
        [0.7, 3.3, 0],
        [0.4, 0.9, 3.7],
      ],
      [{ element: `V`, abc: [0, 0, 0] }],
    )
    const pattern = compute_xrd_pattern(structure, {
      radiation: `neutron`,
      wavelength: 1.5,
      two_theta_range: [80, 100],
    })
    expect(Math.max(...pattern.y)).toBeCloseTo(100, 10)
  })

  test(`scaled_intensity_tol filters peaks as configured`, () => {
    // 101 is above any scaled intensity, 0 keeps everything
    const with_tol = (scaled_intensity_tol: number) =>
      compute_xrd_pattern(make_simple_cubic_structure(3), { scaled_intensity_tol }).x
    expect(with_tol(101)).toHaveLength(0)
    expect(with_tol(0).length).toBeGreaterThan(0)
  })

  // hkl bounds from reciprocal-row norms (max_radius/|b_i| + 2) dropped 82 of 2132 in-sphere
  // reflections of this monoclinic cell (γ ≈ 32°); direct rows give |h_i| ≤ R·|a_i|
  test(`skewed monoclinic cell enumerates every in-sphere reflection`, () => {
    const file_name = `mp-1183089-Ac4Mg2-monoclinic.json`
    const structure = parse_structure_file(
      read_maybe_gz(path.join(structures_dir, file_name)),
      file_name,
    ) as Crystal
    const pattern = compute_xrd_pattern(structure, {
      wavelength: CU_KA,
      two_theta_range: [0, 180],
      scaled_intensity_tol: 0, // keep every peak so multiplicities are complete
    })
    const total_multiplicity = (pattern.hkls ?? [])
      .flat()
      .reduce((sum, fam) => sum + (fam.multiplicity ?? 0), 0)

    // Brute-force count with generous index bound 25 (exact bound is ≤ 11 for this cell)
    const recip_cols = math.inverse_3x3(structure.lattice.matrix) // bᵢ as columns
    const max_radius = 2 / CU_KA // 2·sin(90°)/λ
    const span = Array.from({ length: 51 }, (_, idx) => idx - 25)
    const brute_count = span
      .flatMap((h_idx) =>
        span.flatMap((k_idx) =>
          span.map((l_idx) => Math.hypot(...math.dot(recip_cols, [h_idx, k_idx, l_idx]))),
        ),
      )
      .filter((g_norm) => g_norm > 0 && g_norm <= max_radius).length

    expect(brute_count).toBeGreaterThan(2000) // sanity: full sphere covered
    expect(total_multiplicity).toBe(brute_count)
  })

  // the old max(h, k, l) < 512 cap missed electron wavelengths: TiC at 200 kV over [0, 90]°
  // gives h_max 246 but 6.1e7 points, so electrons default to [0, 5]° instead
  test(`enumeration safety cap throws for pathological ranges`, () => {
    // huge direct lattice => dense reciprocal grid; two_theta_range null reaches 2/λ
    expect(() =>
      compute_xrd_pattern(make_simple_cubic_structure(1e4), {
        wavelength: `AgKa`,
        scaled: true,
        two_theta_range: null,
      }),
    ).toThrow(/reciprocal lattice points, past the 2000000 cap/i)
    const tic = make_rocksalt(4.328, `Ti`, `C`)
    const electron = { radiation: `electron`, accelerating_voltage: 200 } as const
    const pattern = compute_xrd_pattern(tic, electron)
    expect(pattern.x.length).toBeGreaterThan(0)
    expect(Math.max(...pattern.x)).toBeLessThanOrEqual(5)
    expect(pattern.y.every(Number.isFinite)).toBe(true)
    // asking for the X-ray default explicitly is what now gets refused
    expect(() => compute_xrd_pattern(tic, { ...electron, two_theta_range: [0, 90] })).toThrow(
      /reciprocal lattice points, past the 2000000 cap/i,
    )
  })
})

describe(`enumerate_reciprocal_points`, () => {
  // This module's reciprocal rows are transpose(inverse(A)) with NO 2π factor, unlike
  // src/lib/brillouin/compute.ts. Tests below assume that convention.
  const triclinic_rows: Matrix3x3 = [
    [4.1, 0, 0],
    [1.3, 3.7, 0],
    [0.8, -1.1, 5.2],
  ]
  const recip_rows = math.transpose_3x3(math.inverse_3x3(triclinic_rows))

  test(`g_norm is |h·b1 + k·b2 + l·b3|, within the shell, sorted with h, k, l descending`, () => {
    const [row_b1, row_b2, row_b3] = recip_rows
    const [min_radius, max_radius] = [0.2, 1.5]
    const points = enumerate_reciprocal_points(
      recip_rows,
      triclinic_rows,
      max_radius,
      min_radius,
    )
    expect(points.length).toBeGreaterThan(500) // many points, not a degenerate sample

    let max_rel_dev = 0
    for (const [idx, { hkl, g_norm }] of points.entries()) {
      const [h_idx, k_idx, l_idx] = hkl
      expect(g_norm).toBeGreaterThanOrEqual(min_radius)
      expect(g_norm).toBeLessThanOrEqual(max_radius)
      const expected = Math.hypot(
        ...[0, 1, 2].map(
          (axis) => h_idx * row_b1[axis] + k_idx * row_b2[axis] + l_idx * row_b3[axis],
        ),
      )
      max_rel_dev = Math.max(max_rel_dev, Math.abs(g_norm - expected) / g_norm)
      // pymatgen ordering: g_norm ascending, ties broken by descending h, then k, then l
      const prev = points[idx - 1]
      if (!prev) continue
      expect(prev.g_norm).toBeLessThanOrEqual(g_norm)
      if (prev.g_norm === g_norm && prev.hkl[0] === h_idx) {
        expect(prev.hkl[1]).toBeGreaterThanOrEqual(k_idx)
      }
    }
    // A few ulps of reassociation land near 1e-16; anything structural is far larger
    expect(max_rel_dev).toBeLessThan(1e-14)
  })

  // The SAED path passes a Laue bound so it never has to materialise the full sphere. It
  // must select exactly the sub-list an unbounded enumeration would have filtered by hand.
  test.each([0, 1, 3])(
    `a Laue bound of %i selects the same points as filtering`,
    (max_laue) => {
      const zone_axis: Vec3 = [1, 0, 2]
      const unbounded = enumerate_reciprocal_points(recip_rows, triclinic_rows, 1.5, 0)
      const bounded = enumerate_reciprocal_points(recip_rows, triclinic_rows, 1.5, 0, {
        zone_axis,
        max_laue,
      })
      const expected = unbounded.filter(
        ({ hkl }) =>
          Math.abs(hkl[0] * zone_axis[0] + hkl[1] * zone_axis[1] + hkl[2] * zone_axis[2]) <=
          max_laue,
      )
      expect(bounded).toStrictEqual(expected)
      expect(bounded.length).toBeGreaterThan(0)
      expect(bounded.length).toBeLessThan(unbounded.length)
    },
  )
})

describe(`electron_wavelength`, () => {
  // Relativistic wavelengths from Williams & Carter Table 1.1 / De Graef Table 2.1, quoted to 4
  // significant figures, which sets the tolerance below
  // oxfmt-ignore
  test.each([
    [80, 0.04176], [100, 0.03701], [120, 0.03349], [200, 0.02508], [300, 0.01969],
    [400, 0.01644], [1000, 0.008719],
  ])(`%i kV gives the tabulated wavelength %f Å`, (voltage_kv, tabulated) => {
    const computed = electron_wavelength(voltage_kv)
    // 1.5e-4 relative covers half a unit in the last quoted digit of every entry above, and
    // rules out the non-relativistic h/sqrt(2·m0·e·V), 9.3% long (0.02741 at 200 kV)
    expect(Math.abs(computed - tabulated) / tabulated).toBeLessThan(1.5e-4)
  })

  test.each([0, -100, NaN, Infinity])(`invalid voltage %p throws`, (voltage_kv) => {
    expect(() => electron_wavelength(voltage_kv)).toThrow(/Invalid accelerating voltage/)
  })
})

describe(`radiation types`, () => {
  const tic = make_rocksalt(4.328, `Ti`, `C`)

  test(`omitting radiation is exactly the X-ray path`, () => {
    const implicit = compute_xrd_pattern(tic, { wavelength: CU_KA })
    const explicit = compute_xrd_pattern(tic, { wavelength: CU_KA, radiation: `xray` })
    expect(implicit).toStrictEqual(explicit)
    // The pymatgen-parity fixtures above pin the absolute values; this pins the branch
    expect(implicit.x.length).toBeGreaterThan(0)
  })

  // The same structure through the X-ray and neutron paths. scaled_intensity_tol -1 keeps
  // every merged peak, so the position arrays of both radiations line up index by index.
  const xray_and_neutron = (structure: Crystal) =>
    ([`xray`, `neutron`] as const).map((radiation) =>
      compute_xrd_pattern(structure, {
        wavelength: CU_KA,
        two_theta_range: [0, 90],
        scaled_intensity_tol: -1,
        radiation,
      }),
    )

  // Ti (b_coh = −3.438 fm) and Mn (−3.73 fm) scatter neutrons with a 180° phase shift, so in a
  // rock-salt MX all-even hkl see the near-cancelling b_M + b_X and all-odd hkl b_M − b_X: the
  // reverse of X-rays, which only see positive electron density
  test.each([
    [`TiC`, 4.328, `Ti`, `C`],
    [`MnO`, 4.445, `Mn`, `O`],
  ] as const)(
    `%s rock salt: same Bragg geometry, but 200 dominates for X-rays and 111 for neutrons`,
    (_label, a_len, cation, anion) => {
      const [xray, neutron] = xray_and_neutron(make_rocksalt(a_len, cation, anion))
      // Bragg geometry is radiation-independent: identical 2θ, identical d, identical hkls
      for (const key of [`x`, `d_hkls`, `hkls`] as const)
        expect(neutron[key]).toStrictEqual(xray[key])

      const [xray_111, xray_200] = [intensity_of(xray, `111`), intensity_of(xray, `200`)]
      const neutron_111 = intensity_of(neutron, `111`)
      const neutron_200 = intensity_of(neutron, `200`)

      expect(xray_200).toBeGreaterThan(xray_111)
      expect(neutron_111).toBeGreaterThan(neutron_200)
      // a large effect: the 200/111 ratio drops over 10x from X-rays to neutrons
      expect(xray_200 / xray_111 / (neutron_200 / neutron_111)).toBeGreaterThan(10)
    },
  )

  // Rock salt, so |F|² is 16 (b_Na ∓ b)² for odd/even hkl, with b_Na = 3.63, b_H = −3.739 and
  // b_D = 6.671 fm; times multiplicity / (sin²θ cosθ) and scaled to 100
  // oxfmt-ignore
  test.each([
    [`H`, 1.3826, [100, 0.0125, 0.0132, 92.4334]],
    [`D`, 1.4406, [14.4073, 94.2731, 100, 13.3171]],
  ])(`Na%s read from a CIF: isotope scattering length and mass`, (symbol, density, expected) => {
    const rows = [[0, 0, 0], [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5]].flatMap((abc) => [
      `Na Na ${abc.join(` `)}`, `${symbol}1 ${symbol} ${abc.map((coord) => (coord + 0.5) % 1).join(` `)}`,
    ])
    const lengths = [`a`, `b`, `c`].map((axis) => `_cell_length_${axis} 4.867`)
    const angles = [`alpha`, `beta`, `gamma`].map((name) => `_cell_angle_${name} 90`)
    const columns = [`label`, `type_symbol`, `fract_x`, `fract_y`, `fract_z`].map((name) => `_atom_site_${name}`)
    const structure = parse_structure_file([`data_x`, ...lengths, ...angles, `loop_`, ...columns, ...rows].join(`\n`), `x.cif`) as Crystal
    const pattern = compute_xrd_pattern(structure, {
      radiation: `neutron`, wavelength: 1.54, scaled_intensity_tol: -1, two_theta_range: [0, 90],
    })
    const intensities = [`111`, `200`, `220`, `311`].map((hkl) => intensity_of(pattern, hkl))
    expect(intensities).toStrictEqual(expected.map((val) => expect.closeTo(val, 3)))
    expect(get_density(structure)).toBeCloseTo(density, 4)
  })

  // b_Ti + b_Al = −3.438 + 3.449 = 0.011 fm, a 99.7% cancellation: the strongest X-ray
  // reflection is essentially extinct for neutrons
  test(`TiAl rock salt: 200 is the strongest X-ray line and neutron-extinct`, () => {
    const [xray, neutron] = xray_and_neutron(make_rocksalt(4.3, `Ti`, `Al`))

    expect(intensity_of(xray, `200`)).toBeCloseTo(100, 6) // strongest X-ray reflection
    // (b_Ti + b_Al)² / (b_Ti − b_Al)² = (0.011/6.887)² = 2.6e-6, so on a 0-100 scale the
    // 200 line lands well below 0.01 — extinct for any practical measurement
    expect(intensity_of(neutron, `200`)).toBeLessThan(0.01)
    expect(intensity_of(neutron, `111`)).toBeCloseTo(100, 6)
  })

  test.each([`xray`, `neutron`, `electron`] as const)(
    `%s intensities are all finite and positive`,
    (radiation: RadiationType) => {
      const pattern = compute_xrd_pattern(tic, {
        radiation,
        // electron wavelengths are 60x shorter, so cap 2θ to keep the reflection count sane
        wavelength: radiation === `electron` ? electron_wavelength(200) : CU_KA,
        two_theta_range: radiation === `electron` ? [0, 3] : [0, 90],
      })
      expect(pattern.x.length).toBeGreaterThan(0)
      expect(
        pattern.y.every((intensity) => Number.isFinite(intensity) && intensity >= 0),
      ).toBe(true)
      const mixed = make_crystal(6, [
        { element: `Ti`, abc: [0.13, 0.37, 0.51], occu: 0.3 },
        { element: `O`, abc: [0.71, 0.29, 0.43] },
      ])
      mixed.sites[0].species.push({ element: `Fe`, occu: 0.7 })
      const reflections: RecipPoint[] = [
        { hkl: [1, -2, 3], g_norm: 0.7 },
        { hkl: [-1, 2, -3], g_norm: 0.7 },
        { hkl: [-1, 2, -3], g_norm: 1.1 },
        { hkl: [1, -2, 3], g_norm: 1.1 },
        { hkl: [1, -2, 3], g_norm: 0.7 },
        { hkl: [0, 0, 0], g_norm: 0 },
        { hkl: [-0, 0, -0], g_norm: 0 },
        { hkl: [4, 1, 2], g_norm: 0.9 },
        // the Friedel partner row of (4, 1, l) with only an l the other row lacks
        { hkl: [-4, -1, 5], g_norm: 1.2 },
      ]
      const thermal = { Ti: 0.4, O: 0.8, Fe: 0.2 }
      // Friedel mates, repeats and unpaired reflections agree exactly with separate calls, which
      // share each (h, k) row's sums with the (−h, −k) row. Equal indices with different
      // supplied norms must retain their own scattering factors.
      for (const repeats of [1, 32]) {
        const structure = {
          ...mixed,
          sites: Array.from({ length: repeats }, () => mixed.sites).flat(),
        }
        const f_squared = (points: RecipPoint[]) => [
          ...structure_factors_squared(structure, radiation, thermal, points),
        ]
        const expected = reflections.map((point) => f_squared([point])[0])
        const batched = f_squared(reflections)
        expect(batched).toStrictEqual(expected)
        expect(batched[0]).toBe(batched[1])
        expect(batched[2]).toBe(batched[3])
        expect(batched[0]).not.toBe(batched[2])
        expect(f_squared(reflections.toReversed())).toStrictEqual(expected.toReversed())
      }
    },
  )

  test.each([0.5, Number.NaN, Infinity])(`rejects invalid Miller index %s`, (h_idx) => {
    expect(() =>
      structure_factors_squared(tic, `xray`, {}, [{ hkl: [h_idx, 0, 0], g_norm: 0.5 }]),
    ).toThrow(/Miller indices must be finite integers/)
  })

  // Mott–Bethe divides (Z − f_x) by s², which naively diverges at forward scattering. The
  // s² cancels analytically in #lib/scattering, and this asserts it survives our call path.
  test(`electron structure factor is finite at s = 0`, () => {
    const forward = structure_factors_squared(tic, `electron`, {}, [
      { hkl: [0, 0, 0], g_norm: 0 },
      { hkl: [1, 1, 1], g_norm: 1e-12 }, // just off zero, where a literal 1/s² also blows up
    ])
    // Forward scattering adds every atom in phase, so |F(0)|² must be finite and positive
    expect(forward.every((f_sq) => Number.isFinite(f_sq) && f_sq > 0)).toBe(true)
  })

  test(`neutron pattern of a nucleus with no tabulated b_coh throws with context`, () => {
    // Po has no natural-abundance bound coherent scattering length in the NIST table
    const structure = make_crystal(3.35, [{ element: `Po`, abc: [0, 0, 0], label: `Po1` }])
    expect(() =>
      compute_xrd_pattern(structure, { radiation: `neutron`, wavelength: 1.54 }),
    ).toThrow(/neutron.*Po|Po.*neutron/is)
    // The same structure is perfectly fine for X-rays
    expect(compute_xrd_pattern(structure, { wavelength: CU_KA }).x.length).toBeGreaterThan(0)
  })

  // oxfmt-ignore
  test.each([
    [`neutron with an X-ray anode key`, { radiation: `neutron`, wavelength: `CuKa` }, /CuKa is an X-ray anode wavelength/],
    [`neutron without a wavelength`, { radiation: `neutron` }, /Neutron patterns require an explicit options.wavelength/],
    [`electron with an X-ray anode key`, { radiation: `electron`, wavelength: `MoKa` }, /MoKa is an X-ray anode wavelength/],
    [`electron with neither voltage nor wavelength`, { radiation: `electron` }, /Electron patterns require options.accelerating_voltage/],
    [`electron with both voltage and wavelength`, { radiation: `electron`, wavelength: 0.025, accelerating_voltage: 200 }, /not both/],
    [`X-ray with an accelerating voltage`, { radiation: `xray`, accelerating_voltage: 200 }, /only meaningful for radiation: 'electron'/],
    [`unknown radiation type`, { radiation: `positron` }, /Unknown radiation type positron/],
    [`unknown X-ray anode key`, { wavelength: `FooBar` }, /Unknown radiation key/i],
    [`empty symmetry_rotations`, { symmetry_rotations: [] }, /symmetry_rotations is empty/],
    [`non-unimodular symmetry rotation`, { symmetry_rotations: [[[2, 0, 0], [0, 1, 0], [0, 0, 1]]] }, /integer rotation parts W \(det ±1\).*with det 2/],
  ] as const)(`%s throws`, (_label, options, expected) => {
    expect(() => compute_xrd_pattern(make_simple_cubic_structure(3), options as never)).toThrow(expected)
  })

  test(`electron pattern accepts an accelerating voltage and uses that wavelength`, () => {
    const electron = (options: XrdOptions) =>
      compute_xrd_pattern(tic, { radiation: `electron`, two_theta_range: [0, 3], ...options })
    const by_voltage = electron({ accelerating_voltage: 200 })
    expect(by_voltage.x.length).toBeGreaterThan(0)
    expect(by_voltage).toStrictEqual(electron({ wavelength: electron_wavelength(200) }))
  })

  // Only X-rays are polarized by scattering. Both non-X-ray branches are pinned: with only
  // neutrons covered, widening `radiation === xray` to `radiation !== neutron` went unnoticed.
  test.each([
    // b_coh for H is −3.739 fm and carries no s dependence at all
    [`neutron` as const, () => (-3.739) ** 2],
    [`electron` as const, (s_val: number) => electron_form_factor(`H`, s_val) ** 2],
  ])(`%s intensities carry no polarization factor`, (radiation, f_squared_at) => {
    const structure = make_simple_cubic_structure(3)
    const pattern = compute_xrd_pattern(structure, {
      radiation,
      wavelength: CU_KA,
      two_theta_range: [0, 150],
      scaled: false,
      scaled_intensity_tol: -1,
    })

    // Single-atom cell: |F|² = f(s)²·exp(0), so the only 2θ dependence left in the intensity
    // beyond the form factor must be the bare Lorentz factor 1/(sin²θ·|cosθ|)
    let max_rel_dev = 0
    for (let idx = 0; idx < pattern.x.length; idx++) {
      const theta = (pattern.x[idx] / 2) * (Math.PI / 180)
      const expected =
        f_squared_at(Math.sin(theta) / CU_KA) /
        Math.max(Math.sin(theta) ** 2 * Math.abs(Math.cos(theta)), 1e-12)
      // Merged peaks accumulate several reflections, so divide the multiplicity back out
      const n_reflections = (pattern.hkls?.[idx] ?? []).reduce(
        (sum, family) => sum + (family.multiplicity ?? 0),
        0,
      )
      const dev = Math.abs(pattern.y[idx] / n_reflections / expected - 1)
      if (dev > max_rel_dev) max_rel_dev = dev
    }
    // 1e-12 relative: θ round-trips through 2θ in degrees, so s carries a few ulps that the
    // Gaussian sum amplifies by b·s² ≲ 30. A polarization factor would be off by 2x.
    expect(max_rel_dev).toBeLessThan(1e-12)
    expect(pattern.x.length).toBeGreaterThan(5)
  })
})

describe(`X-ray source lines`, () => {
  // NIST SRM 640 silicon: a = 5.431020511 Å, d(220) = a/√8 = 1.920156 Å
  const silicon = fcc_cell(5.431020511, `Si`)
  const at_angle = (pattern: XrdPattern, two_theta: number) =>
    pattern.x.findIndex((angle) => Math.abs(angle - two_theta) < 1e-9)
  // Powder Lorentz-polarization factor (1 + cos²2θ) / (sin²θ·cosθ) at 2θ in degrees
  const lorentz_polarization = (two_theta: number) => {
    const theta = math.to_radians(two_theta / 2)
    return (1 + Math.cos(2 * theta) ** 2) / (Math.sin(theta) ** 2 * Math.cos(theta))
  }

  test(`Cu Kα emits the Kα1/Kα2 doublet at the Bragg angles of each line`, () => {
    const pattern = compute_xrd_pattern(silicon, { wavelength: `CuKa` })
    // 2θ = 2·asin(λ / 2d) with Hölzer 1997 λ(Kα1) = 1.5405929, λ(Kα2) = 1.544414 Å, evaluated
    // independently in Python. Kα1 sits at SRM 640's certified 47.302°, Kα2 0.1245° above it.
    const [ka1_idx, ka2_idx] = [47.301873370453514, 47.42637627297074].map((angle) =>
      at_angle(pattern, angle),
    )
    expect(ka1_idx).toBeGreaterThanOrEqual(0)
    expect(ka2_idx).toBe(ka1_idx + 1)
    expect(pattern.hkls?.[ka2_idx]).toStrictEqual(pattern.hkls?.[ka1_idx])
    expect([pattern.peak_lines?.[ka1_idx], pattern.peak_lines?.[ka2_idx]]).toStrictEqual([
      0, 1,
    ])
    expect(pattern.d_hkls?.[ka2_idx]).toBeCloseTo(1.920155716, 8)
    // Same |F(g)|², so the heights differ by the 1:2 weights and the Lorentz-polarization
    // factor at each angle, nothing else
    const [two_theta_1, two_theta_2] = [pattern.x[ka1_idx], pattern.x[ka2_idx]]
    const expected_ratio =
      (KA2_KA1_INTENSITY_RATIO * lorentz_polarization(two_theta_2)) /
      lorentz_polarization(two_theta_1)
    const ratio = pattern.y[ka2_idx] / pattern.y[ka1_idx]
    expect(Math.abs(ratio / expected_ratio - 1)).toBeLessThan(1e-12)
    expect(ratio).toBeCloseTo(0.5, 2)
    // every Kα1 peak (line 0) has its Kα2 echo (line 1), and the labels stay on line 0
    expect(pattern.lines).toStrictEqual(xray_source_lines(`CuKa`))
    const counts = [0, 1].map(
      (line) => pattern.peak_lines?.filter((idx) => idx === line).length,
    )
    expect(counts[0]).toBe(counts[1])
  })

  test(`a doublet's Kα1 peaks are the single-line pattern at 2/3 of its weight`, () => {
    const options = { scaled: false, two_theta_range: [20, 90] } satisfies XrdOptions
    const single = compute_xrd_pattern(silicon, { ...options, wavelength: `CuKa1` })
    const doublet = compute_xrd_pattern(silicon, { ...options, wavelength: `CuKa` })
    const ka1_peaks = doublet.x.flatMap((angle, idx) =>
      doublet.peak_lines?.[idx] === 0 ? [[angle, doublet.y[idx]]] : [],
    )
    expect(ka1_peaks.map(([angle]) => angle)).toStrictEqual(single.x)
    for (const [idx, [, intensity]] of ka1_peaks.entries()) {
      expect(Math.abs(intensity / ((2 / 3) * single.y[idx]) - 1)).toBeLessThan(1e-14)
    }
    expect(single.lines).toStrictEqual([{ wavelength: WAVELENGTHS.CuKa1, weight: 1 }])
    expect(single.peak_lines?.every((line) => line === 0)).toBe(true)
  })

  test.each([`Cu`, `Mo`, `Cr`, `Fe`, `Co`, `Ag`] as const)(
    `%sKa is its Kα1 + Kα2 at 2:1`,
    (anode) => {
      // oxfmt-ignore
      expect(xray_source_lines(`${anode}Ka`)).toStrictEqual([{ wavelength: WAVELENGTHS[`${anode}Ka1`], weight: 2 / 3 }, { wavelength: WAVELENGTHS[`${anode}Ka2`], weight: 1 / 3 }])
    },
  )

  test(`explicit lines are normalized, strongest first`, () => {
    // oxfmt-ignore
    const wavelength = [{ wavelength: 0.5, weight: 1 }, { wavelength: 1, weight: 3 }]
    // oxfmt-ignore
    expect(compute_xrd_pattern(silicon, { wavelength }).lines).toStrictEqual([{ wavelength: 1, weight: 0.75 }, { wavelength: 0.5, weight: 0.25 }])
  })

  test.each([0, 1e-5])(
    `coincident lines preserve Friedel multiplicities at merge tolerance %s`,
    (peak_merge_tol) => {
      const line = { wavelength: WAVELENGTHS.CuKa1, weight: 1 }
      const options = { wavelength: [line, line], peak_merge_tol }
      const { hkls } = compute_xrd_pattern(silicon, options)
      expect(hkls).toStrictEqual(
        compute_xrd_pattern(silicon, { ...options, symmetry_rotations: [math.IDENTITY_3X3] })
          .hkls,
      )
      expect(new Set(hkls?.flat().map(({ multiplicity }) => multiplicity))).toStrictEqual(
        new Set([peak_merge_tol ? 4 : 1]),
      )
    },
  )

  test.each([
    [[], /lists no lines/],
    [[{ wavelength: 1, weight: 0 }], /Invalid line weight: 0/],
    [[{ wavelength: -1, weight: 1 }], /Invalid wavelength: -1/],
  ] as const)(`invalid lines %j throw`, (lines, message) => {
    expect(() => compute_xrd_pattern(silicon, { wavelength: lines })).toThrow(message)
  })
})

describe(`structure_xrd_pattern`, () => {
  // Bragg angle of the (100) line of the a = 3 Å simple cubic cell: 2θ = 2·asin(λ / 2a)
  const two_theta_100 = (wavelength: number) => (2 * Math.asin(wavelength / 6) * 180) / Math.PI

  // null wavelength → compute_xrd_pattern's Cu Kα doublet default, led by its Kα1 line
  test.each([
    [null, WAVELENGTHS.CuKa1],
    [MO_KA, MO_KA],
  ])(`computes a pattern at wavelength %s`, async (wavelength, expected) => {
    const pattern = await structure_xrd_pattern(make_simple_cubic_structure(3), wavelength)
    expect(pattern.x[0]).toBeCloseTo(two_theta_100(expected), 6)
    // dropped structures get their point group analyzed: Pm-3m merges all six (100)
    expect(pattern.family_grouping).toBe(`symmetry`)
    expect(pattern.hkls?.[0]).toStrictEqual([{ hkl: [1, 0, 0], multiplicity: 6 }])
  })

  test(`throws for a structure without a lattice`, async () => {
    const { lattice: _lattice, ...molecule } = make_simple_cubic_structure(3)
    await expect(structure_xrd_pattern(molecule, null)).rejects.toThrow(/must have a lattice/)
  })
})

// Option handling shared by every radiation branch
describe(`compute_xrd_pattern options`, () => {
  test.each([0, -1.5, NaN, Infinity, -Infinity])(
    `invalid wavelength %p throws`,
    (wavelength) => {
      // message must name the problem, echo the value, and state the requirement
      expect(() =>
        compute_xrd_pattern(make_simple_cubic_structure(2), { wavelength }),
      ).toThrow(`Invalid wavelength: ${wavelength}. Must be a finite positive number.`)
    },
  )

  // fcc Al over [20, 33]° at Cu Kα has 18 reflections, none allowed, largest raw |F|²·L
  // 2.14e-27 — relative scaling emitted that as a forbidden (100) at 21.9465°, y = 100
  test(`an all-extinct 2θ window returns nothing instead of scaling round-off to 100`, () => {
    const fcc_al = fcc_cell(4.05, `Al`)
    expect(
      compute_xrd_pattern(fcc_al, { wavelength: CU_KA, two_theta_range: [20, 33] }),
    ).toStrictEqual({ x: [], y: [] })
    // the allowed (111) at 38.47° is untouched
    const full = compute_xrd_pattern(fcc_al, { wavelength: CU_KA })
    expect(full.x[0]).toBeCloseTo(38.47, 1)
    expect(full.y[0]).toBeCloseTo(100, 6)
  })

  test(`unknown element symbol throws`, () => {
    const structure = make_crystal(2, [{ element: `Xx`, abc: [0, 0, 0], label: `Xx` }])
    expect(() => compute_xrd_pattern(structure, { wavelength: CU_KA })).toThrow(
      /No atomic number for Xx/i,
    )
  })

  // D has no ELEM_SYMBOLS entry but shares H's electronic structure; the Z lookup used to
  // reject it, even for Z-free electrons
  test.each([
    { wavelength: CU_KA },
    { radiation: `electron`, accelerating_voltage: 200 },
  ] as const)(`deuterium diffracts as hydrogen for %j`, (options) => {
    const hydride = (element: string) =>
      compute_xrd_pattern(
        make_crystal(3, [
          { element, abc: [0, 0, 0], label: element },
          { element: `O`, abc: [0.5, 0.5, 0.5], label: `O` },
        ]),
        options,
      )
    expect(hydride(`D`)).toStrictEqual(hydride(`H`))
  })

  // Both wavelength input forms are accepted, x comes out sorted inside two_theta_range and
  // every parallel array lines up with it. a = 4 puts (100) at 22.2°, inside both windows.
  test.each<[XrdOptions[`wavelength`], Vec2]>([
    [CU_KA, [0, 30]],
    [`CuKa`, [10, 60]],
    [
      [
        { wavelength: 1.5, weight: 1 },
        { wavelength: 0.75, weight: 0.1 },
      ],
      [10, 60],
    ],
  ])(`wavelength %p over two_theta_range %j`, (wavelength, two_theta_range) => {
    const { x: angles, ...rest } = compute_xrd_pattern(make_simple_cubic_structure(4), {
      wavelength,
      two_theta_range,
    })
    const [min_angle, max_angle] = two_theta_range
    expect(angles.length).toBeGreaterThan(0)
    expect(angles.every((angle) => angle >= min_angle && angle <= max_angle)).toBe(true)
    expect(angles).toStrictEqual(angles.toSorted((ang_a, ang_b) => ang_a - ang_b))
    for (const key of [`y`, `hkls`, `d_hkls`, `peak_lines`] as const) {
      expect(rest[key]).toHaveLength(angles.length)
    }
  })

  // 2·sin(θ)/λ turns over at 180°, so [0, 200] would act as a silent 160° cap
  // oxfmt-ignore
  test.each([[0, 200], [-10, 90], [60, 30], [30, 30], [0, NaN]] as Vec2[])(`two_theta_range [%d, %d] throws`, (min_angle, max_angle) => {
    expect(() =>
      compute_xrd_pattern(make_simple_cubic_structure(1.3404), {
        two_theta_range: [min_angle, max_angle],
      }),
    ).toThrow(/Invalid two_theta_range/)
  })

  test(`scaled false returns raw intensities, which Debye-Waller factors damp`, () => {
    const structure = make_simple_cubic_structure(2)
    const max_y = (options: XrdOptions) =>
      Math.max(0, ...compute_xrd_pattern(structure, { wavelength: CU_KA, ...options }).y)
    const raw_max = max_y({ scaled: false })
    expect(raw_max).toBeGreaterThan(0)
    expect(raw_max).not.toBeCloseTo(100, 6)
    expect(max_y({ scaled: true })).toBeCloseTo(100, 12)
    expect(max_y({ scaled: false, debye_waller_factors: { H: 10 } })).toBeLessThan(raw_max)
  })
})
