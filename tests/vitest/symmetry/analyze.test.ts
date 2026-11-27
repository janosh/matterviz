import type { Vec3 } from '#lib/math.ts'
import type { CellType, SymmetryDataset } from '#lib/symmetry/index.ts'
import {
  spacegroup_settings,
  spacegroup_wyckoff_positions,
  transform_cell,
} from '#lib/symmetry/analyze.ts'
import type { MoyoCell } from '@spglib/moyo-wasm'
import { describe, expect, test } from 'vite-plus/test'
import { cubic_matrix, make_crystal } from '../test-fixtures.ts'

// Helper to create a MoyoCell
const make_moyo_cell = (
  basis: [number, number, number, number, number, number, number, number, number],
  positions: Vec3[],
  numbers: number[],
): MoyoCell => ({ lattice: { basis }, positions, numbers })

// Helper to create a mock SymmetryDataset analyzed from a 1-site input cell
const make_mock_sym_data = (
  std_cell: MoyoCell,
  prim_std_cell: MoyoCell,
  input_cell: SymmetryDataset[`input_cell`] = {
    lattice: cubic_matrix(1),
    positions: [[0, 0, 0]],
    numbers: [11],
  },
): SymmetryDataset => ({
  input_cell,
  orig_site_indices_by_input_idx: input_cell.positions.map((_, idx) => [idx]),
  site_species_keys: input_cell.numbers.map(() => ``),
  std_cell,
  prim_std_cell,
  // Minimal required fields for MoyoDataset
  number: 225,
  hall_number: 523,
  hm_symbol: `Fm-3m`,
  operations: [],
  orbits: [],
  wyckoffs: [],
  site_symmetry_symbols: [],
  std_linear: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  std_origin_shift: [0, 0, 0],
  std_rotation_matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  pearson_symbol: `cF8`,
  prim_std_linear: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  prim_std_origin_shift: [0, 0, 0],
  mapping_std_prim: [],
  symprec: 1e-5,
  angle_tolerance: { type: `Default` },
})

// The cell conversion only reads pbc/charge/id/properties (and the site count charge scales
// by) from the original structure.
// Distinct lattice parameter (a=4) detects whether a transformation happened.
const original = make_crystal(4, [])
const to_structure = (std_cell: MoyoCell, structure = original) =>
  transform_cell(structure, `conventional`, make_mock_sym_data(std_cell, std_cell))

describe(`moyo cell → structure`, () => {
  test(`converts cubic cell and keeps the original's pbc`, () => {
    const moyo_cell = make_moyo_cell(
      [5, 0, 0, 0, 5, 0, 0, 0, 5], // 5Å cubic cell
      [
        [0, 0, 0],
        [0.5, 0.5, 0.5],
      ],
      [14, 8], // Si, O
    )
    const original_2d = make_crystal(4, [], { pbc: [true, true, false] })

    const result = to_structure(moyo_cell, original_2d)

    expect(result.lattice.matrix).toEqual(cubic_matrix(5))
    const [length, angle] = [expect.closeTo(5, 5), expect.closeTo(90, 5)]
    expect(result.lattice).toMatchObject({ a: length, b: length, c: length })
    expect(result.lattice).toMatchObject({ alpha: angle, beta: angle, gamma: angle })
    expect(result.sites.map((site) => site.species[0].element)).toEqual([`Si`, `O`])
    expect(result.lattice.pbc).toEqual([true, true, false])
  })

  test(`handles non-orthogonal lattice`, () => {
    // Hexagonal cell: a=3, b=3, c=5, gamma=120°
    const moyo_cell = make_moyo_cell([3, 0, 0, -1.5, 2.598, 0, 0, 0, 5], [[0, 0, 0]], [6])

    const result = to_structure(moyo_cell)

    expect(result.lattice.matrix[0][0]).toBeCloseTo(3, 3)
    expect(result.lattice.matrix[1][0]).toBeCloseTo(-1.5, 3)
    expect(result.lattice.matrix[1][1]).toBeCloseTo(2.598, 3)
    expect(result.lattice.a).toBeCloseTo(3, 3)
    expect(result.lattice.gamma).toBeCloseTo(120, 1)
  })

  test(`throws error for unknown atomic number`, () => {
    const moyo_cell = make_moyo_cell([5, 0, 0, 0, 5, 0, 0, 0, 5], [[0, 0, 0]], [999])

    expect(() => to_structure(moyo_cell)).toThrow(`Unknown atomic number: 999`)
  })

  test(`wraps fractional coordinates outside [0, 1) to unit cell`, () => {
    // moyo-wasm may return fractional coordinates outside [0, 1) range
    const moyo_cell = make_moyo_cell(
      [4, 0, 0, 0, 4, 0, 0, 0, 4],
      [
        [1.2, -0.3, 0.5], // Outside [0, 1) range
        [2.5, 1.7, -1.1], // Far outside range
      ],
      [26, 26], // Fe
    )

    const { sites } = to_structure(moyo_cell)
    const expected_abc = [
      [0.2, 0.7, 0.5], // 1.2 -> 0.2, -0.3 -> 0.7, 0.5 stays
      [0.5, 0.7, 0.9], // 2.5 -> 0.5, 1.7 -> 0.7, -1.1 -> 0.9
    ]
    const close_to = (scale: number) =>
      expected_abc.map((abc) => abc.map((coord) => expect.closeTo(coord * scale, 5)))
    expect(sites.map((site) => site.abc)).toEqual(close_to(1))
    // Cartesian coordinates match wrapped fractional * lattice
    expect(sites.map((site) => site.xyz)).toEqual(close_to(4))
  })
})

describe(`transform_cell`, () => {
  // Conventional: 2 Na sites in a 5Å cube; primitive: 1 Na site in a 3Å cube — both
  // differ from the 4Å original so tests detect which cell was returned
  const std_cell = make_moyo_cell(
    [5, 0, 0, 0, 5, 0, 0, 0, 5],
    [
      [0, 0, 0],
      [0.5, 0.5, 0.5],
    ],
    [11, 11],
  )
  const prim_cell = make_moyo_cell([3, 0, 0, 0, 3, 0, 0, 0, 3], [[0, 0, 0]], [11])
  const sym_data = make_mock_sym_data(std_cell, prim_cell)

  test.each<[string, CellType, SymmetryDataset | null]>([
    [`original cell_type`, `original`, sym_data],
    [`null sym_data`, `conventional`, null],
  ])(`returns original structure for %s`, (_label, cell_type, sym_data_arg) => {
    expect(transform_cell(original, cell_type, sym_data_arg)).toBe(original)
  })

  test(`throws for an unknown cell_type instead of silently returning the input`, () => {
    expect(() => transform_cell(original, `bogus` as CellType, sym_data)).toThrow(
      `Unknown cell_type "bogus"`,
    )
  })

  // charge is per cell, scaled by the site count ratio to the 1-site original: it used to be
  // copied unchanged, then divided by orbits.length (Infinity for the mock's empty orbits)
  test.each([
    [`conventional`, 5, 2],
    [`primitive`, 3, 1],
  ] as const)(`returns %s cell with a=%d and %d sites`, (cell_type, expected_a, n_sites) => {
    const bonds = [{ site_idx_1: 0, site_idx_2: 1, order: 2 as const }]
    const structure = {
      ...make_crystal(4, [{ element: `Na`, abc: [0, 0, 0] }]),
      charge: 2,
      properties: { bonds, custom_metadata: `kept` },
    }
    const result = transform_cell(structure, cell_type, sym_data)
    expect(result).not.toBe(structure)
    expect(result.lattice.a).toBeCloseTo(expected_a, 5)
    expect(result.sites).toHaveLength(n_sites)
    expect(result.charge).toBe(2 * n_sites)
    expect(result.properties).toEqual({ custom_metadata: `kept` }) // bonds dropped
    expect(transform_cell(original, cell_type, sym_data).charge).toBeUndefined()
  })

  // moyo sees split partial sites as one merged site, so the charge ratio must count the
  // analyzed input cell: dividing by the raw site count halved this structure's charge
  test(`charge of split partial sites scales by the merged input cell`, () => {
    const structure = {
      ...make_crystal(4, [
        { element: `Na`, abc: [0, 0, 0], occu: 0.5 },
        { element: `K`, abc: [0, 0, 0], occu: 0.5 },
      ]),
      charge: 2,
    }
    expect(transform_cell(structure, `primitive`, sym_data).charge).toBe(2)
    expect(transform_cell(structure, `conventional`, sym_data).charge).toBe(4)
  })
})

describe(`wasm database wrappers without initialized module`, () => {
  // In happy-dom unit tests the moyo WASM module is never initialized, so the
  // wrappers must degrade to empty results instead of throwing
  test.each([
    [`spacegroup_wyckoff_positions`, () => spacegroup_wyckoff_positions(523)],
    [`spacegroup_settings`, () => spacegroup_settings(225)],
  ])(`%s returns [] when WASM is not ready`, (_name, getter) => {
    expect(getter()).toEqual([])
  })
})
