// Integration tests for moyo-wasm symmetry analysis using the real WASM binary

import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import type { Crystal, Species } from '#lib'
import type { SimpleSite } from '../test-fixtures.ts'
import type { SymmetryDataset } from '#lib/symmetry/index.ts'
import type { MoyoCell } from '@spglib/moyo-wasm'
import {
  analyze_structure_symmetry,
  count_symmetry_op_kinds,
  set_symmetry_backend,
  spacegroup_settings,
  spacegroup_wyckoff_positions,
  transform_cell,
} from '#lib/symmetry/analyze.ts'
import {
  apply_symmetry_operations,
  enrich_wyckoff_rows,
  map_wyckoff_to_all_atoms,
  wyckoff_positions_from_moyo,
} from '#lib/symmetry/wyckoff.ts'
import {
  SPACEGROUP_SYMBOL_TO_NUM,
  spacegroup_to_crystal_sys,
  spacegroup_to_lattice_system,
} from '#lib/symmetry/spacegroups.ts'
import { structure_spacegroup } from '#lib/symmetry/structure-spacegroups.svelte.ts'
import { get_density } from '#lib/structure/density.ts'
import { diagonal_matrix } from '#lib/structure/supercell.ts'
import { structure_map } from '#site/structures.ts'
import {
  analyze_cell,
  hall_symbol_entries_from_number,
  space_group_type,
  wyckoff_positions,
} from '@spglib/moyo-wasm'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vite-plus/test'
import { make_rng } from '../numeric-helpers.ts'
import {
  FCC_FACE_CENTRES,
  fcc_primitive_matrix,
  init_moyo_for_tests,
  make_crystal,
  make_rocksalt,
} from '../test-fixtures.ts'

beforeAll(init_moyo_for_tests)

// Helper to get structure or throw with descriptive error
function get_structure(identifier: string) {
  const structure = structure_map.get(identifier)
  if (!structure) throw new Error(`Structure ${identifier} not found`)
  return structure
}

const analyze = (identifier: string, symprec = 1e-4) =>
  analyze_structure_symmetry(get_structure(identifier), { symprec })

const analyze_crystal = (crystal: Crystal, symprec = 1e-4) =>
  analyze_structure_symmetry(crystal, { symprec })

// Wyckoff multiplicities of all rows must sum to the std cell atom count
const expect_multiplicities_fill_std_cell = (sym_data: SymmetryDataset) => {
  const rows = wyckoff_positions_from_moyo(sym_data)
  const total = rows.reduce((sum, row) => sum + Number(/^\d+/.exec(row.wyckoff)?.[0]), 0)
  expect(total).toBe(sym_data.std_cell.positions.length)
}

// [letter, element, site indices] per Wyckoff row
const wyckoff_summary = (sym_data: SymmetryDataset) =>
  wyckoff_positions_from_moyo(sym_data).map(({ wyckoff, elem, site_indices }) => [
    wyckoff,
    elem,
    site_indices,
  ])

// Shared primitive/non-conventional input cells reused across the orbit-mapping tests.
// Each returns a fresh Crystal so tests can't cross-contaminate via shared references.
// primitive FCC Cu: 1-atom input expands to a 4-atom conventional cell
const prim_fcc_cu = () =>
  make_crystal(fcc_primitive_matrix(3.61), [{ element: `Cu`, abc: [0, 0, 0] }])

// primitive diamond Si: 2-atom input expands to an 8-atom conventional cell
const prim_diamond_si = (coord_x = 0.25) =>
  make_crystal(fcc_primitive_matrix(5.43), [
    { element: `Si`, abc: [0, 0, 0] },
    { element: `Si`, abc: [coord_x, 0.25, 0.25] },
  ])

const PO_A = 3.35 // 2x1x1 supercell of simple-cubic Po: 2-atom input reduces to a 1-atom std cell
const supercell_po = () =>
  make_crystal(diagonal_matrix([2 * PO_A, PO_A, PO_A]), [
    { element: `Po`, abc: [0, 0, 0] },
    { element: `Po`, abc: [0.5, 0, 0] },
  ])

// Reference structures with textbook answers (ITA): space group, point group, Wyckoff rows.
const NACL_A = 5.64
const WZ_A = 3.25
const WZ_C = 5.2
const WZ_U = 0.375
const wurtzite_zno = () =>
  make_crystal(
    [
      [WZ_A, 0, 0],
      [-WZ_A / 2, (WZ_A * Math.sqrt(3)) / 2, 0],
      [0, 0, WZ_C],
    ],
    [
      [`Zn`, [1 / 3, 2 / 3, 0]],
      [`Zn`, [2 / 3, 1 / 3, 0.5]],
      [`O`, [1 / 3, 2 / 3, WZ_U]],
      [`O`, [2 / 3, 1 / 3, 0.5 + WZ_U]],
    ],
  )
const TRICLINIC_LATTICE: Matrix3x3 = [
  [5, 0, 0],
  [1, 6, 0],
  [0.5, 1.5, 7],
]
const triclinic_p1 = () =>
  make_crystal(TRICLINIC_LATTICE, [
    [`C`, [0.1, 0.2, 0.3]],
    [`N`, [0.4, 0.7, 0.15]],
    [`O`, [0.8, 0.35, 0.6]],
  ])
// C pair related by inversion through the origin, N on the 1a and O on the 1h center
const triclinic_p_1 = () =>
  make_crystal(TRICLINIC_LATTICE, [
    [`C`, [0.1, 0.2, 0.3]],
    [`C`, [0.9, 0.8, 0.7]],
    [`N`, [0, 0, 0]],
    [`O`, [0.5, 0.5, 0.5]],
  ])

describe(`reference structures`, () => {
  test.each([
    {
      label: `NaCl rocksalt`,
      build: () => make_rocksalt(NACL_A),
      number: 225,
      hm_symbol: `F m -3 m`,
      point_group: `m-3m`,
      pearson: `cF8`,
      n_ops: 192,
      rows: [
        [`4a`, `Na`, `m-3m`, `0,0,0`, [0, 1, 2, 3]],
        [`4b`, `Cl`, `m-3m`, `1/2,1/2,1/2`, [4, 5, 6, 7]],
      ],
    },
    {
      label: `primitive diamond Si`,
      build: prim_diamond_si,
      number: 227,
      hm_symbol: `F d -3 m`,
      point_group: `m-3m`,
      pearson: `cF8`,
      n_ops: 48,
      rows: [[`8a`, `Si`, `-43m`, `1/8,1/8,1/8`, [0, 1]]],
    },
    {
      label: `wurtzite ZnO`,
      build: wurtzite_zno,
      number: 186,
      hm_symbol: `P 6_3 m c`,
      point_group: `6mm`,
      pearson: `hP4`,
      n_ops: 12,
      rows: [
        [`2b`, `Zn`, `3m.`, `1/3,2/3,z`, [0, 1]],
        [`2b`, `O`, `3m.`, `1/3,2/3,z`, [2, 3]],
      ],
    },
    {
      label: `triclinic P1`,
      build: triclinic_p1,
      number: 1,
      hm_symbol: `P 1`,
      point_group: `1`,
      pearson: `aP3`,
      n_ops: 1,
      rows: [
        [`1a`, `C`, `1`, `x,y,z`, [0]],
        [`1a`, `N`, `1`, `x,y,z`, [1]],
        [`1a`, `O`, `1`, `x,y,z`, [2]],
      ],
    },
    {
      label: `triclinic P-1`,
      build: triclinic_p_1,
      number: 2,
      hm_symbol: `P -1`,
      point_group: `-1`,
      pearson: `aP4`,
      n_ops: 2,
      rows: [
        [`1a`, `N`, `-1`, `0,0,0`, [2]],
        [`1h`, `O`, `-1`, `1/2,1/2,1/2`, [3]],
        [`2i`, `C`, `1`, `x,y,z`, [0, 1]],
      ],
    },
  ])(
    `$label: space group $number, point group $point_group, Wyckoff rows`,
    async ({ build, number, hm_symbol, point_group, pearson, n_ops, rows }) => {
      for (const symprec of [1e-5, 1e-4, 1e-2]) {
        const sym_data = await analyze_crystal(build(), symprec)
        expect(sym_data.symprec).toBe(symprec) // the tolerance really reaches moyo
        expect(sym_data.number).toBe(number)
        expect(sym_data.hm_symbol).toBe(hm_symbol)
        expect(space_group_type(sym_data.number).geometric_crystal_class).toBe(point_group)
        expect(sym_data.pearson_symbol).toBe(pearson)
        expect(sym_data.operations).toHaveLength(n_ops)
        const enriched = enrich_wyckoff_rows(
          wyckoff_positions_from_moyo(sym_data),
          spacegroup_wyckoff_positions(sym_data.hall_number),
        )
        expect(
          enriched.map((row) => [
            row.wyckoff,
            row.elem,
            row.site_symmetry,
            row.coordinates,
            row.site_indices,
          ]),
        ).toStrictEqual(rows)
        // moyo std positions can be negative (-0.125 for diamond), rows must wrap to [0, 1)
        for (const coord of enriched.flatMap((row) => row.abc)) {
          expect(coord).toBeGreaterThanOrEqual(0)
          expect(coord).toBeLessThan(1)
        }
      }
    },
  )

  test(`symprec decides whether a 0.011 A displacement breaks the symmetry`, async () => {
    const crystal = make_rocksalt(NACL_A)
    crystal.sites[0].abc = [0.002, 0, 0] // one Na nudged along x: polar tetragonal P4mm
    expect((await analyze_crystal(crystal, 1e-4)).number).toBe(99)
    expect((await analyze_crystal(crystal, 1e-1)).number).toBe(225)
  })

  // Fm-3m holds 48 operations times 4 centring vectors. 1e-6 Å of noise turned 47 of the 48
  // pure rotations into roto-translations.
  test.each([0, 1e-6])(`counts fcc operation kinds with %s A of noise`, async (noise) => {
    const crystal = make_rocksalt(NACL_A)
    crystal.sites[1].abc[0] += noise / NACL_A
    const { operations } = await analyze_crystal(crystal)
    expect(count_symmetry_op_kinds(operations)).toStrictEqual({
      translations: 3,
      rotations: 48,
      roto_translations: 141,
    })
  })

  test(`merges split disordered sites and rejects unknown elements`, async () => {
    const disordered = make_crystal(5, [
      { element: `O`, abc: [0, 0, 0], occu: 0.5 },
      { element: `F`, abc: [0, 0, 0], occu: 0.5 },
      { element: `Li`, abc: [0.5, 0.5, 0.5], occu: 1 },
    ])
    const sym_data = await analyze_crystal(disordered)
    const { input_cell, orig_site_indices_by_input_idx } = sym_data
    // merge_split_partial_sites lists ungrouped sites first, then the merged O/F site, whose
    // 50/50 tie resolves by alphabetical element symbol: F (9) over O
    expect(input_cell.positions).toStrictEqual([
      [0.5, 0.5, 0.5],
      [0, 0, 0],
    ])
    expect(input_cell.numbers).toStrictEqual([3, 9])
    expect(orig_site_indices_by_input_idx).toStrictEqual([[2], [0, 1]])
    expect(wyckoff_summary(sym_data)).toStrictEqual([
      [`1a`, `F`, [0, 1]],
      [`1b`, `Li`, [2]],
    ])
    await expect(
      analyze_crystal(make_crystal(5, [{ element: `Xx`, abc: [0, 0, 0] }])),
    ).rejects.toThrow(`Unknown element at site 1: Xx`)
    await expect(analyze_structure_symmetry({ sites: [] }, {})).rejects.toThrow(
      /requires a periodic structure/,
    )
    await expect(analyze_crystal(make_crystal(4, []))).rejects.toThrow(/at least one site/)
  })

  // moyo sees one label per distinct site composition, so a mixed site is never matched to a
  // pure site of its majority element: majority labels made this CsCl-type cell bcc Cu (229)
  test.each([
    [`pure Cu + Cu0.6Au0.4`, 1, 221],
    [`two Cu0.6Au0.4 sites`, 0.6, 229],
  ])(`labels disordered sites by composition: %s`, async (_label, corner_cu, expected) => {
    const corner =
      corner_cu === 1
        ? [{ element: `Cu`, abc: [0, 0, 0] as Vec3 }]
        : [
            { element: `Cu`, abc: [0, 0, 0] as Vec3, occu: 0.6 },
            { element: `Au`, abc: [0, 0, 0] as Vec3, occu: 0.4 },
          ]
    const sym_data = await analyze_crystal(
      make_crystal(3, [
        ...corner,
        { element: `Cu`, abc: [0.5, 0.5, 0.5], occu: 0.6 },
        { element: `Au`, abc: [0.5, 0.5, 0.5], occu: 0.4 },
      ]),
    )
    expect(sym_data.number).toBe(expected)
    // labels stay internal: every cell reports atomic numbers of the majority element
    for (const numbers of [sym_data.input_cell.numbers, sym_data.std_cell.numbers]) {
      expect(new Set(numbers)).toStrictEqual(new Set([29]))
    }
  })
})

// Space groups pymatgen's SpacegroupAnalyzer gives these disordered cells (checked when the
// Python package computed them with moyopy): mixed and partial sites count by composition
const body_centered = (abc: Readonly<Vec3>): Vec3 =>
  abc.map((coord) => (coord + 0.5) % 1) as Vec3
test.each([
  [
    `Fe0.5Ni0.5 fcc`,
    3.6,
    FCC_FACE_CENTRES.flatMap((abc) => [
      { element: `Fe`, abc, occu: 0.5 },
      { element: `Ni`, abc, occu: 0.5 },
    ]),
    225,
  ],
  [
    `Cs0.9Cl`,
    3,
    [
      { element: `Cs`, abc: [0, 0, 0] as Vec3, occu: 0.9 },
      { element: `Cl`, abc: [0.5, 0.5, 0.5] as Vec3 },
    ],
    221,
  ],
  [
    `Na0.5K0.5Cl rocksalt`,
    5.6,
    [
      ...FCC_FACE_CENTRES.flatMap((abc) => [
        { element: `Na`, abc, occu: 0.5 },
        { element: `K`, abc, occu: 0.5 },
      ]),
      ...FCC_FACE_CENTRES.map((abc) => ({ element: `Cl`, abc: body_centered(abc) })),
    ],
    225,
  ],
  [
    `Fe0.5 + Fe0.6 bcc`,
    3,
    [
      { element: `Fe`, abc: [0, 0, 0] as Vec3, occu: 0.5 },
      { element: `Fe`, abc: [0.5, 0.5, 0.5] as Vec3, occu: 0.6 },
    ],
    221,
  ],
])(`disordered %s has pymatgen's space group`, async (_label, lattice, sites, expected) => {
  expect((await analyze_crystal(make_crystal(lattice, sites))).number).toBe(expected)
})

describe(`moyo-wasm integration`, () => {
  // Issue #139: Mg atoms were missing from Wyckoff table. Root cause: moyo's wyckoffs
  // array indexes the INPUT cell, not std_cell — fixed by grouping input sites by orbit.
  test.each([
    [`mp-1183085-Ac4Mg2-orthorhombic`, [`Ac`, `Mg`]],
    [`mp-1183089-Ac4Mg2-monoclinic`, [`Ac`, `Mg`]],
  ])(`%s Wyckoff table includes expected elements`, async (identifier, expected) => {
    const sym_data = await analyze(identifier)
    expect_multiplicities_fill_std_cell(sym_data)
    const rows = wyckoff_positions_from_moyo(sym_data)
    expect(rows.map((pos) => pos.elem)).toStrictEqual(expect.arrayContaining(expected))
    // every row must carry a proper "multiplicity + letter" label (no bogus letter-less
    // rows from misindexing the input-cell wyckoffs array with std_cell indices)
    for (const row of rows) expect(row.wyckoff).toMatch(/^\d+[a-z]+$/)
  })

  // moyo-wasm returns HM symbols with spaces (e.g. "F m -3 m", not "Fm-3m")
  test.each([
    [`Cu-FCC`, 225, `F m -3 m`, [`4aCu`]],
    [`Fe-BCC`, 229, `I m -3 m`, [`2aFe`]],
    [`Po-simple-cubic`, 221, `P m -3 m`, [`1aPo`]],
    [`mp-862690-Ac4-hexagonal`, 194, `P 6_3/m m c`, [`2aAc`, `2cAc`]],
    [`mp-1207297-Ac2Br2O1-tetragonal`, 123, `P 4/m m m`, [`1cO`, `2hAc`, `2hBr`]],
    [`mp-1`, 229, `I m -3 m`, [`2aCs`]],
    [`mp-2`, 225, `F m -3 m`, [`4aPd`]],
    [`mp-1234`, 227, `F d -3 m`, [`8bLu`, `16cAl`]],
  ])(`%s has space group %i`, async (identifier, expected_sg, hm_symbol, rows) => {
    const sym_data = await analyze(identifier)
    expect(sym_data.number).toBe(expected_sg)
    expect(sym_data.hm_symbol).toBe(hm_symbol)
    expect(
      wyckoff_positions_from_moyo(sym_data).map((row) => row.wyckoff + row.elem),
    ).toStrictEqual(rows)
    expect_multiplicities_fill_std_cell(sym_data)
  })

  // Regression: moyo-wasm serializes operation.rotation as a flat 9-array in COLUMN-major
  // order (nalgebra). A row-major read applies Wᵀ instead of W, sending atoms off-site for
  // hexagonal/trigonal cells where W is not symmetric.
  test.each([`mp-862690-Ac4-hexagonal`, `mp-1183089-Ac4Mg2-monoclinic`])(
    `%s: every symmetry op maps each site onto a symmetry-equivalent site`,
    async (identifier) => {
      const structure = get_structure(identifier)
      const sym_data = await analyze(identifier) // throws if structure is not periodic
      expect(sym_data.operations.length).toBeGreaterThan(1)

      const frac_dist = (point_1: Vec3, point: Vec3) =>
        // minimum-image distance in frac coords
        Math.hypot(
          ...point_1.map(
            (value_c_1, idx) => value_c_1 - point[idx] - Math.round(value_c_1 - point[idx]),
          ),
        )

      for (const site of structure.sites) {
        for (const image of apply_symmetry_operations(site.abc, sym_data.operations)) {
          const on_site = structure.sites.some(
            (other) =>
              other.species[0]?.element === site.species[0]?.element &&
              frac_dist(image, other.abc) < 1e-3,
          )
          expect(on_site, `${site.species[0]?.element} image ${image} off-site`).toBe(true)
        }
      }
    },
  )

  test(`highly oblique TlBiSe2 cell: 28-atom P1 cell, one 1a row per atom`, async () => {
    const sym_data = await analyze(`TlBiSe2-highly-oblique-cell`, 1e-3)
    expect([sym_data.number, sym_data.std_cell.numbers.length]).toStrictEqual([1, 28])
    const rows = wyckoff_positions_from_moyo(sym_data)
    expect(rows).toHaveLength(28)
    expect(rows.every((row) => row.wyckoff === `1a` && row.site_indices.length === 1)).toBe(
      true,
    )
    expect(new Set(rows.map((row) => row.elem))).toStrictEqual(new Set([`Tl`, `Bi`, `Se`]))
  })
})

// Test structures with non-conventional input cells. moyo's per-site arrays (wyckoffs,
// orbits, site_symmetry_symbols) index the INPUT cell while std_cell may have a
// different size/order — these tests pin the orbit-based Wyckoff row construction.
describe(`Wyckoff rows for non-conventional input cells`, () => {
  test(`primitive FCC Cu (1 atom input, 4 atom std cell) → single 4a row`, async () => {
    const sym_data = await analyze_crystal(prim_fcc_cu())
    expect(sym_data.number).toBe(225)
    expect(sym_data.std_cell.positions).toHaveLength(4)

    // Regression: misindexing input-cell wyckoffs with std_cell indices produced one
    // "1a" row plus three bogus letter-less "1" rows
    const rows = wyckoff_positions_from_moyo(sym_data)
    expect(rows).toStrictEqual([
      { wyckoff: `4a`, elem: `Cu`, abc: [0, 0, 0], site_indices: [0], site_symmetry: `m-3m` },
    ])
  })

  test(`2x1x1 supercell of simple-cubic Po (2 atom input, 1 atom std cell) → single 1a row`, async () => {
    const sym_data = await analyze_crystal(supercell_po())
    expect(sym_data.number).toBe(221) // Pm-3m
    expect(sym_data.std_cell.positions).toHaveLength(1)

    // NOT 2a: multiplicity counts the conventional cell; both supercell copies map to the row
    expect(wyckoff_summary(sym_data)).toStrictEqual([[`1a`, `Po`, [0, 1]]])
  })

  test(`NaCl conventional cell with Cl listed first → 4a Na and 4b Cl rows`, async () => {
    const crystal = make_rocksalt(NACL_A)
    crystal.sites = [...crystal.sites.slice(4), ...crystal.sites.slice(0, 4)]
    const sym_data = await analyze_crystal(crystal)
    expect(sym_data.number).toBe(225)
    // site indices must track the input order (Cl occupies indices 0-3)
    expect(wyckoff_summary(sym_data)).toStrictEqual([
      [`4a`, `Na`, [4, 5, 6, 7]],
      [`4b`, `Cl`, [0, 1, 2, 3]],
    ])
  })

  // Regression: grouping rows by letter+element merged distinct orbits that share a Wyckoff
  // letter into a single row with inflated multiplicity ("3a")
  test(`P1 cell with 3 inequivalent same-element sites → 3 separate 1a rows`, async () => {
    const sites = triclinic_p1().sites.map(({ abc }): [string, Vec3] => [`Si`, abc])
    const sym_data = await analyze_crystal(make_crystal(TRICLINIC_LATTICE, sites))
    expect(sym_data.number).toBe(1)
    expect(wyckoff_summary(sym_data)).toStrictEqual([
      [`1a`, `Si`, [0]],
      [`1a`, `Si`, [1]],
      [`1a`, `Si`, [2]],
    ])
  })
})

// A slightly distorted fcc still analyzes as Fm-3m, but its std_cell volume is not exactly 4x
// the input's: the volume ratio gave a charge of 4.0000009 that bond-order perception, which
// looks charges up by exact key, could not use
test(`scales charge to an exact integer for a real moyo conventional cell`, async () => {
  const matrix = fcc_primitive_matrix(3.61)
  matrix[0][0] += 1e-6
  const prim = make_crystal(matrix, [{ element: `Cu`, abc: [0, 0, 0] }], { charge: 1 })
  const sym_data = await analyze_structure_symmetry(prim, { symprec: 1e-3 })
  expect(sym_data.number).toBe(225)
  expect(transform_cell(prim, `conventional`, sym_data).charge).toBe(4)
})

describe(`map_wyckoff_to_all_atoms across display frames`, () => {
  // Analyze `orig`, then re-express its Wyckoff rows onto the `displayed` cell (whatever
  // frame the viewer renders) and return the mapped rows.
  const map_rows = (orig: Crystal, displayed: Crystal, sym_data: SymmetryDataset) =>
    map_wyckoff_to_all_atoms(wyckoff_positions_from_moyo(sym_data), displayed, orig, sym_data)

  // Every displayed site lands in exactly one of the n_rows rows, that of its own element
  test.each([
    [`primitive FCC Cu`, `conventional`, 1e-4, 4, 1, prim_fcc_cu],
    [`primitive FCC Cu`, `primitive`, 1e-4, 1, 1, prim_fcc_cu],
    // diamond's std_origin_shift is (1/8,1/8,1/8), so the original-frame lattice match
    // is rejected (positions mismatch) and matching must run in the conventional frame,
    // where the F-centering copies are only reachable via the input-lattice translation
    // check (P·d ∈ ℤ³) — all 8 conventional-cell atoms must map to the single 8a row, even with
    // Si 1e-4 off 1/4: the symmetrized cell is within symprec 1e-3 of the input, not within 1e-5
    [`primitive diamond`, `conventional`, 1e-3, 8, 1, () => prim_diamond_si(0.2501)],
    // R-3: the original hexagonal lattice also fits the rotated std cell, which only matched
    // the two 3-fold-axis sites
    [`mp-12712`, `conventional`, 1e-4, 42, 4, () => get_structure(`mp-12712`)],
    // a per-axis fractional box several Å long in the oblique cell joined Bi/Se sites to a
    // second row
    [`TlBiSe2`, `original`, 0.1, 28, 16, () => get_structure(`TlBiSe2-highly-oblique-cell`)],
  ] as const)(
    `%s, %s display (symprec %s): %i sites in %i rows`,
    async (_name, cell_type, symprec, n_sites, n_rows, make_orig) => {
      const orig = make_orig()
      const sym_data = await analyze_crystal(orig, symprec)
      const displayed = transform_cell(orig, cell_type, sym_data)
      expect(displayed.sites).toHaveLength(n_sites)
      const rows = map_rows(orig, displayed, sym_data)
      expect(rows).toHaveLength(n_rows)
      const placed = rows.flatMap(({ elem, site_indices }) =>
        site_indices.map((idx) => [idx, elem] as const),
      )
      expect(placed.toSorted(([idx_1], [idx_2]) => idx_1 - idx_2)).toStrictEqual(
        displayed.sites.map((site, idx) => [idx, site.species[0].element]),
      )
    },
  )

  test(`supercell display: both copies of the original site are matched`, async () => {
    const orig = make_crystal(PO_A, [{ element: `Po`, abc: [0, 0, 0] }])
    const sym_data = await analyze_crystal(orig)
    // displayed = 2x1x1 supercell of the original 1-atom Po cell (both copies must match)
    const rows = map_rows(orig, supercell_po(), sym_data)
    expect(rows[0].site_indices).toStrictEqual([0, 1])
  })
})

// Cross-validate the hand-rolled space group tables against moyo's authoritative data
test(`crystal system, lattice system + HM symbols for all 230 space groups`, () => {
  for (let num = 1; num <= 230; num++) {
    const sg_type = space_group_type(num)
    expect(spacegroup_to_crystal_sys(num), `crystal system of ${num}`).toBe(
      sg_type.crystal_system.toLowerCase(),
    )
    expect(spacegroup_to_lattice_system(num), `lattice system of ${num}`).toBe(
      sg_type.lattice_system.toLowerCase(),
    )
    // condensed short Hermann-Mauguin symbol must round-trip through the symbol table
    const condensed_hm = sg_type.hm_short.replaceAll(/\s+/g, ``)
    expect(SPACEGROUP_SYMBOL_TO_NUM[condensed_hm], `symbol ${condensed_hm} → number`).toBe(num)
  }
})

// The WASM lookups take integer ids and panic (not throw) on anything else, which a malformed
// `sym_data` prop would trigger inside SymmetryStats' $derived; out-of-range ids return []
test.each([
  [`spacegroup_wyckoff_positions`, spacegroup_wyckoff_positions, 1, 530],
  [`spacegroup_settings`, spacegroup_settings, 1, 230],
] as const)(`%s returns rows for %i..%i and [] otherwise`, (_name, lookup, min, max) => {
  for (const valid of [min, max, Math.floor((min + max) / 2)])
    expect(lookup(valid).length, `id ${valid}`).toBeGreaterThan(0)
  for (const invalid of [0, -1, min - 1, max + 1, 1.5, NaN, Infinity, -Infinity])
    expect(lookup(invalid), `id ${invalid}`).toStrictEqual([])
})

// A host backend returns moyo-wasm's own shapes, so the dataset (labels mapped back, input cell,
// site map) and the synchronous database lookups match the WASM path exactly. This "host" wraps
// the real WASM functions, standing in for a native moyo build of the same version.
describe(`host symmetry backend`, () => {
  afterEach(() => set_symmetry_backend(null))

  const wasm_backend = () => ({
    analyze_cell: vi.fn((cell: MoyoCell, symprec: number, setting: string) =>
      Promise.resolve(analyze_cell(JSON.stringify(cell), symprec, setting)),
    ),
    space_group_database: vi.fn((number: number) => {
      const settings = hall_symbol_entries_from_number(number)
      return Promise.resolve({
        settings,
        wyckoff_positions: Object.fromEntries(
          settings.map(({ hall_number }) => [hall_number, wyckoff_positions(hall_number)]),
        ),
      })
    }),
  })

  test(`returns the WASM path's dataset and serves the lookups from the backend`, async () => {
    const structure = make_rocksalt(NACL_A)
    const direct = await analyze_crystal(structure)
    const backend = wasm_backend()
    set_symmetry_backend(backend)
    // Before any analysis the backend's database is unknown: [] like an uninitialized WASM.
    expect(spacegroup_settings(225)).toStrictEqual([])
    const via_backend = await analyze_crystal(structure)
    expect(via_backend).toStrictEqual(direct)
    expect(backend.analyze_cell).toHaveBeenCalledOnce()
    expect(backend.space_group_database).toHaveBeenCalledExactlyOnceWith(225)
    expect(spacegroup_settings(225)).toStrictEqual(hall_symbol_entries_from_number(225))
    expect(spacegroup_wyckoff_positions(523)).toStrictEqual(wyckoff_positions(523))
    // Lookups for space groups no analysis returned stay empty; the database is fetched once.
    expect(spacegroup_wyckoff_positions(1)).toStrictEqual([])
    await analyze_crystal(structure)
    expect(backend.space_group_database.mock.calls).toStrictEqual([[225]])
  })
})

// Cells used to come back with one full majority atom per site: Cu0.5Au0.5 as pure Au
// (24.81 g/cm^3) and LiD as LiH. Densities are 4 formula units per a^3 of the fcc cell.
describe(`transform_cell keeps composition and density`, () => {
  const [mass_cu, mass_au, mass_li, mass_d] = [63.546, 196.967, 6.94, 2.014]
  const lattice_a = 4
  const fcc = fcc_primitive_matrix(lattice_a)
  const with_species = (species: Species[], ...sites: SimpleSite[]) => {
    const crystal = make_crystal(fcc, [[`H`, [0, 0, 0]], ...sites])
    Object.assign(crystal.sites[0], { species, label: `M1` })
    return crystal
  }
  const mixed: Species[] = [
    { element: `Cu`, occu: 0.5, oxidation_state: 2 },
    { element: `Au`, occu: 0.5, oxidation_state: 3 },
  ]
  const split: Species[] = [
    { element: `Cu`, occu: 0.25 },
    { element: `Au`, occu: 0.5 },
  ]
  const deuterium: Species[] = [{ element: `H`, occu: 1, isotope: `D` }]
  // oxfmt-ignore
  test.each<[string, Crystal, Species[], number]>([
    [`mixed site`, with_species(mixed), mixed, 0.5 * mass_cu + 0.5 * mass_au],
    [`split site`, with_species([split[0]], { ...split[1], abc: [0, 0, 0] }), split, 0.25 * mass_cu + 0.5 * mass_au],
    [`isotope`, with_species(deuterium, [`Li`, [0.5, 0.5, 0.5]]), deuterium, mass_d + mass_li],
  ])(`%s`, async (_label, crystal, species, formula_mass) => {
    const sym_data = await analyze_crystal(crystal)
    expect(sym_data.number).toBe(225)
    const density = (4 * formula_mass * 1.6605390666) / lattice_a ** 3
    for (const [cell_type, n_cells] of [
      [`original`, 1],
      [`conventional`, 4],
      [`primitive`, 1],
    ] as const) {
      const cell = transform_cell(crystal, cell_type, sym_data)
      // 1e-4 covers the rounding of the atomic masses above
      expect(Math.abs(get_density(cell) / density - 1), cell_type).toBeLessThan(1e-4)
      if (cell_type === `original`) continue
      const sites = cell.sites.filter(({ label }) => label === `M1`)
      expect(sites.map((site) => site.species)).toStrictEqual(Array(n_cells).fill(species))
    }
  })

  test(`D and H sites are not equivalent`, async () => {
    const crystal = make_crystal(3, [
      [`H`, [0, 0, 0]],
      [`H`, [0.5, 0.5, 0.5]],
    ])
    expect((await analyze_crystal(crystal)).number).toBe(229)
    crystal.sites[0].species[0].isotope = `D`
    expect((await analyze_crystal(crystal)).number).toBe(221)
  })
})

describe(`transform_cell carries site properties`, () => {
  // Tetragonal cell with its unique 5 Å axis along x: the standardized cell puts it on c, so a
  // Cartesian property along x must follow that axis wherever moyo orients c
  const tetragonal = (properties: Record<string, unknown>) =>
    make_crystal(diagonal_matrix([5, 3, 3]), [{ element: `Fe`, abc: [0, 0, 0], properties }])

  test.each([`conventional`, `primitive`] as const)(
    `%s cell rotates vectors, tensors and motion flags, drops image flags, copies scalars`,
    async (cell_type) => {
      const properties = {
        force: [2, 0, 0],
        magmom: [0.5, 0, 0],
        spin: { moment: [0, 0, 0.5], saxis: [1, 0, 0] }, // pymatgen Magmom
        adp_U_cart: diagonal_matrix([0.03, 0.01, 0.01]),
        selective_dynamics: [true, false, false],
        image_flags: [2, 0, 0],
        Color: [1, 0.5, 0],
        charge: 0.7,
        label_note: `x-axis`,
      }
      const orig = tetragonal(properties)
      const result = transform_cell(orig, cell_type, await analyze_crystal(orig))
      const c_vec = result.lattice.matrix[2]
      expect(Math.hypot(...c_vec)).toBeCloseTo(5, 6)
      const c_hat = c_vec.map((comp) => comp / 5) as Vec3
      const [site] = result.sites
      const along_c = (length: number) =>
        c_hat.map((comp) => expect.closeTo(comp * length, 10))
      expect(site.properties.force).toStrictEqual(along_c(2))
      expect(site.properties.magmom).toStrictEqual(along_c(0.5))
      expect(site.properties.spin).toStrictEqual(along_c(0.5))
      // U = 0.01 I + 0.02 ĉĉᵀ: the large thermal axis follows the unique axis
      const expected_adp = c_hat.map((comp_i, row) =>
        c_hat.map((comp_j, col) =>
          expect.closeTo((row === col ? 0.01 : 0) + 0.02 * comp_i * comp_j, 10),
        ),
      )
      expect(site.properties.adp_U_cart).toStrictEqual(expected_adp)
      expect(site.properties.selective_dynamics).toStrictEqual([false, false, true])
      expect(site.properties).not.toHaveProperty(`image_flags`)
      // an RGB triple is no direction: it was rotated like one
      expect(site.properties).toMatchObject({
        Color: [1, 0.5, 0],
        charge: 0.7,
        label_note: `x-axis`,
      })
      // input untouched
      expect(orig.sites[0].properties).toStrictEqual(properties)
    },
  )

  test(`every conventional-cell copy gets its primitive site's properties`, async () => {
    const prim = make_crystal(fcc_primitive_matrix(3.61), [
      { element: `Cu`, abc: [0, 0, 0], properties: { magmom: 1.5 } },
    ])
    const result = transform_cell(prim, `conventional`, await analyze_crystal(prim))
    expect(result.sites.map((site) => site.properties.magmom)).toStrictEqual([
      1.5, 1.5, 1.5, 1.5,
    ])
  })

  // input sites are bucketed by fractional cell (8 bins per axis): match positions outside [0, 1)
  // and the nearer of two close input sites across a bin edge and across the cell boundary
  test(`each site of a large skewed cell gets its nearest input site's properties`, () => {
    // oxfmt-ignore
    const matrix: Matrix3x3 = [[20, 0, 0], [12, 16, 0], [10, 6, 14]]
    const rng = make_rng(3)
    const input_abc = Array.from({ length: 400 }, () =>
      [rng(), rng(), rng()].map((val) => val * 3 - 1),
    )
    // pairs 0.2 Å apart along a, the first of each nudged below into its partner's bin
    input_abc.push(
      [0.4998, 0.3, 0.3],
      [0.5098, 0.3, 0.3],
      [0.9998, 0.6, 0.6],
      [0.0098, 0.6, 0.6],
    )
    const orig = make_crystal(
      matrix,
      input_abc.map((abc, tag) => ({ element: `Si`, abc: abc as Vec3, properties: { tag } })),
    )
    // the input cell reversed (as moyo returns a P1 cell), nudged ~0.02 Å
    const positions = input_abc
      .map((abc) => abc.map((coord) => coord + 5e-4) as Vec3)
      .toReversed()
    const [eye, numbers] = [[1, 0, 0, 0, 1, 0, 0, 0, 1], positions.map(() => 14)]
    const result = transform_cell(orig, `conventional`, {
      std_cell: { lattice: { basis: matrix.flat() }, positions, numbers },
      input_cell: { lattice: matrix, positions, numbers },
      std_linear: eye,
      std_origin_shift: [0, 0, 0],
      std_rotation_matrix: eye,
    } as unknown as SymmetryDataset)
    expect(result.sites.map((site) => site.properties.tag)).toStrictEqual(
      [...input_abc.keys()].toReversed(),
    )
  })

  test(`throws when a transformed site has no input site nearby`, async () => {
    const orig = tetragonal({ force: [1, 0, 0] })
    const sym_data = await analyze_crystal(orig)
    const shifted: SymmetryDataset = { ...sym_data, std_origin_shift: [0.5, 0.5, 0.5] }
    expect(() => transform_cell(orig, `conventional`, shifted)).toThrow(/No input site within/)
  })
})

// one analysis per structure object, shared across plots; a failure is retried
test(`structure_spacegroup caches numbers, not failures`, async () => {
  const rocksalt = make_rocksalt()
  expect(structure_spacegroup(rocksalt)).toBe(structure_spacegroup(rocksalt))
  expect(await structure_spacegroup(rocksalt)).toBe(225)
  const slab = make_rocksalt()
  slab.lattice = { ...slab.lattice, pbc: [true, true, false] }
  const failed = structure_spacegroup(slab)
  await expect(failed).rejects.toThrow(`periodic along a, b and c`)
  expect(structure_spacegroup(slab)).not.toBe(failed)
  await expect(structure_spacegroup(slab)).rejects.toThrow(`periodic along a, b and c`)
  // aborting drops the analysis only once no caller waits on it any more
  const [kcl, rbcl] = [make_rocksalt(6.3, `K`), make_rocksalt(6.6, `Rb`)]
  const [first, second] = [new AbortController(), new AbortController()]
  const shared = structure_spacegroup(kcl, first.signal)
  const kept = structure_spacegroup(kcl)
  first.abort()
  expect(await kept).toBe(225)
  expect(await shared).toBe(225)
  const dropped = structure_spacegroup(rbcl, second.signal)
  second.abort()
  await Promise.resolve()
  const restarted = structure_spacegroup(rbcl) // forgotten on abort, before the rejection lands
  expect(restarted).not.toBe(dropped)
  await expect(dropped).rejects.toThrow(`aborted`)
  expect(await restarted).toBe(225)
  // a caller aborted before it asks takes no share, so a later abort still drops the work
  const cscl = make_rocksalt(6.9, `Cs`)
  await expect(structure_spacegroup(cscl, AbortSignal.abort())).rejects.toThrow(`aborted`)
  const late = new AbortController()
  const late_dropped = structure_spacegroup(cscl, late.signal)
  late.abort()
  await expect(late_dropped).rejects.toThrow(`aborted`)
  // a lattice without pbc (old pymatgen JSON) is named, not a TypeError
  const no_pbc = make_rocksalt()
  no_pbc.lattice = { ...no_pbc.lattice, pbc: undefined as never }
  await expect(structure_spacegroup(no_pbc)).rejects.toThrow(`lattice.pbc must be a`)
})
