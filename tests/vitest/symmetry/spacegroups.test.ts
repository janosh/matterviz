import type { CrystalSystem } from '#lib/symmetry/spacegroups.ts'
import * as spg from '#lib/symmetry/spacegroups.ts'
import { describe, expect, test, vi } from 'vite-plus/test'

// exact values: published space group plots use these colors
test(`CRYSTAL_SYSTEM_COLORS keep their values`, () => {
  expect(spg.CRYSTAL_SYSTEM_COLORS).toStrictEqual({
    triclinic: `red`,
    monoclinic: `teal`,
    orthorhombic: `blue`,
    tetragonal: `green`,
    trigonal: `orange`,
    hexagonal: `purple`,
    cubic: `darkred`,
  })
})

// Crystal system from symbol/numeric string; lattice system equals it except for the 7
// R-centered trigonal groups (rhombohedral). Every space-group NUMBER (hence the
// CRYSTAL_SYSTEM_RANGES boundaries) is cross-checked against moyo in moyo-integration.test.ts.
describe(`spacegroup_to_crystal_sys / spacegroup_to_lattice_system`, () => {
  test.each([
    [`P1`, `triclinic`, `triclinic`],
    [`C2/c`, `monoclinic`, `monoclinic`],
    [`Pnma`, `orthorhombic`, `orthorhombic`],
    [`I4/mmm`, `tetragonal`, `tetragonal`],
    [`P3`, `trigonal`, `hexagonal`],
    [`R-3m`, `trigonal`, `rhombohedral`],
    [`P6_3/mmc`, `hexagonal`, `hexagonal`],
    [`Fm-3m`, `cubic`, `cubic`],
    [`62`, `orthorhombic`, `orthorhombic`],
    [`146:R`, `trigonal`, `rhombohedral`],
    [`P2/m2/m2/m`, `orthorhombic`, `orthorhombic`],
    [`I4_1/a-32/d`, `cubic`, `cubic`],
  ] as const)(`%s → %s crystal system, %s lattice`, (input, crystal_sys, lattice_sys) => {
    expect(spg.spacegroup_to_crystal_sys(input)).toBe(crystal_sys)
    expect(spg.spacegroup_to_lattice_system(input)).toBe(lattice_sys)
  })

  // oxfmt-ignore
  test.each([
    0, -1, 231, 1000, 62.5, `invalid`, `P999`, ``, `0`, `231`, `-1`, `231:R`, `62.5`, `62x`,
    // Hall symbols, whose spaced digits are separate axes, not the screw axes P4_2, P3_2, P6_2
    `P 4 2`, `P 3 2`, `P 6 2`, `P4 2`, `P4_22`,
    // Prototype members: a plain-object lookup inherits Object.prototype, so these passed
    // the `!== undefined` test and came back as a function or object where the signature
    // promises `number | null`, then slipped past `num == null` checks downstream.
    `constructor`, `toString`, `__proto__`, `valueOf`, `hasOwnProperty`,
  ])(`returns null for invalid input %j`, (invalid) => {
    expect(spg.normalize_spacegroup(invalid)).toBeNull()
    expect(spg.spacegroup_to_crystal_sys(invalid)).toBeNull()
    expect(spg.spacegroup_to_lattice_system(invalid)).toBeNull()
  })
})

// Numbers and canonical symbols are covered by the all-230 round trip below
test.each([
  [`146`, 146],
  [`146:R`, 146], // setting-qualified numeric strings keep the leading integer
  [`62.0`, 62],
  // other tools' Hermann-Mauguin spellings: compact (ICSD, papers), ASE/CIF, full ITA (moyo)
  [`P21/c`, 14],
  [`P 21/c`, 14],
  [`P 1 21/c 1`, 14],
  [`P63/mmc`, 194],
  [`P 63/m m c`, 194],
  [`F m -3 m`, 225],
  [` Fm-3m `, 225],
  [`P 42 21 2`, 94],
  [`P 4 21 2`, 90],
  [`P 21 21 21`, 19],
  [`P4_2`, 77],
  [`P 42`, 77],
  [`P 4 2 2`, 89],
  [`P 6 2 2`, 177],
  [`P 4_2 2 2`, 93],
  // setting suffixes: hexagonal/rhombohedral axes, origin choice
  [`R-3m:H`, 166],
  [`R3c:R`, 161],
  [`Fd-3m:2`, 227],
  [`P 4/n :1`, 85],
])(`normalize_spacegroup parses %j as %i`, (input, expected) => {
  expect(spg.normalize_spacegroup(input)).toBe(expected)
})

// Canonical symbols are pinned by SPACEGROUP_NUM_TO_SYMBOL plus the all-230 round trip, so
// only full-setting aliases need listing
describe(`SPACEGROUP_SYMBOL_TO_NUM`, () => {
  // Full symbols are pymatgen's SpaceGroup.full_symbol with spaces dropped. The last six were
  // stored malformed (`I2/b2/c2/a`, `P4/m2_1/bm`, ...), so their real full symbols were null.
  test.each([
    [`P121`, 3],
    [`P12_11`, 4],
    [`I2_1/b2_1/c2_1/a`, 73],
    [`I2_1/m2_1/m2_1/a`, 74],
    [`P4/m2_1/b2/m`, 127],
    [`P4/m2_1/n2/c`, 128],
    [`P4/n2_1/m2/m`, 129],
    [`P4/n2_1/c2/c`, 130],
  ])(`should map alias '%s' to %i`, (symbol, number) => {
    expect(spg.SPACEGROUP_SYMBOL_TO_NUM[symbol]).toBe(number)
    expect(spg.normalize_spacegroup(symbol)).toBe(number)
  })
  // normalize_spacegroup compacts symbols (drops `_` and spaces), which must merge no two groups
  test(`every listed symbol normalizes to its own number`, () => {
    for (const [symbol, num] of Object.entries(spg.SPACEGROUP_SYMBOL_TO_NUM))
      expect(spg.normalize_spacegroup(symbol), symbol).toBe(num)
  })
})

describe(`SPACEGROUP_NUM_TO_SYMBOL`, () => {
  test.each([
    [1, `P1`],
    [2, `P-1`],
    [3, `P2`], // first-listed alias wins over P121
    [62, `Pnma`],
    [225, `Fm-3m`],
    [230, `Ia-3d`],
  ])(`should map %i to %s`, (number, expected) => {
    expect(spg.SPACEGROUP_NUM_TO_SYMBOL[number]).toBe(expected)
  })
})

const bar = (digit: number) => `<span style="text-decoration: overline">${digit}</span>`
test.each<[number | string, string | null]>([
  [1, `P1`],
  [2, `P${bar(1)}`],
  [14, `P2<sub>1</sub>/c`],
  [19, `P2<sub>1</sub>2<sub>1</sub>2<sub>1</sub>`],
  [113, `P${bar(4)}2<sub>1</sub>m`],
  [186, `P6<sub>3</sub>mc`],
  [225, `Fm${bar(3)}m`],
  [230, `Ia${bar(3)}d`],
  [`P 1 21/c 1`, `P2<sub>1</sub>/c`], // any spelling maps to the canonical symbol
  [`225`, `Fm${bar(3)}m`],
  [0, null],
  [231, null],
  [`Xyz`, null],
])(`spacegroup_symbol_html(%j) = %s`, (spacegroup, expected) => {
  expect(spg.spacegroup_symbol_html(spacegroup)).toBe(expected)
})

describe(`Integration tests`, () => {
  test(`should process all 230 space groups through full pipeline`, () => {
    for (let num = 1; num <= 230; num++) {
      const crystal_system = spg.spacegroup_to_crystal_sys(num)
      const symbol = spg.SPACEGROUP_NUM_TO_SYMBOL[num]

      expect(spg.CRYSTAL_SYSTEMS).toContain(crystal_system as CrystalSystem)
      expect(spg.SPACEGROUP_SYMBOL_TO_NUM[symbol]).toBe(num)
      expect(spg.spacegroup_to_crystal_sys(symbol)).toBe(crystal_system)
      expect(spg.normalize_spacegroup(num)).toBe(num)
      expect(spg.normalize_spacegroup(symbol)).toBe(num)
    }
  })
})

describe(`spacegroup_sunburst_data`, () => {
  test(`tallies counts and groups by crystal system in canonical order`, () => {
    const data = spg.spacegroup_sunburst_data([225, 225, 225, 1, 194, `Fm-3m`])
    // canonical order: triclinic < hexagonal < cubic; absent systems omitted
    expect(data.map((node) => node.id)).toStrictEqual([`triclinic`, `hexagonal`, `cubic`])
    const cubic = data[2]
    expect(cubic.color).toBe(spg.CRYSTAL_SYSTEM_COLORS.cubic)
    // crystal systems never fold into Other: bucketing picks space groups
    expect(data.every((node) => node.keep)).toBe(true)
    // 3x 225 (number) + 1x 'Fm-3m' (symbol) accumulate into the same leaf
    expect(cubic.children).toStrictEqual([
      {
        id: `cubic/225`,
        label: `Fm-3m`,
        value: 4,
        metadata: { spacegroup: 225, crystal_system: `cubic` },
      },
    ])
  })

  test(`accepts numeric strings and sorts leaves by spacegroup number`, () => {
    const data = spg.spacegroup_sunburst_data([`229`, `225`, 227])
    expect(data).toHaveLength(1)
    expect(data[0].children?.map((node) => node.id)).toStrictEqual([
      `cubic/225`,
      `cubic/227`,
      `cubic/229`,
    ])
  })

  test(`skips invalid entries with a single warning`, () => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    const data = spg.spacegroup_sunburst_data([225, 0, 231, `not-a-spacegroup`])
    expect(data).toHaveLength(1)
    expect(data[0].children?.[0].value).toBe(1)
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/skipped 3 invalid spacegroup/),
    )
  })

  // count_spacegroups names each unparsable spelling once, however often it occurs
  test(`count_spacegroups merges spellings and lists invalid ones once`, () => {
    expect(spg.count_spacegroups([225, `Fm-3m`, `x`, `x`, 0, `62.0`])).toStrictEqual({
      counts: new Map([
        [225, 2],
        [62, 1],
      ]),
      invalid: new Set([`x`, 0]),
    })
    // zero counts add nothing, but an unparsable key is still named
    expect(spg.count_spacegroups({ 225: 0, nope: 0 })).toStrictEqual({
      counts: new Map(),
      invalid: new Set([`nope`]),
    })
  })

  test(`takes pre-counted { space_group: count } data or counts per number`, () => {
    expect(spg.spacegroup_sunburst_data(new Map([[225, 3]]))).toStrictEqual(
      spg.spacegroup_sunburst_data({ 'Fm-3m': 3 }),
    )
    const data = spg.spacegroup_sunburst_data({ 225: 3, 'Fm-3m': 2, '1.0': 4, 62: 0 })
    expect(
      data.map(({ id, children }) => [id, children?.map(({ value }) => value)]),
    ).toStrictEqual([
      [`triclinic`, [4]],
      [`cubic`, [5]],
    ])
  })

  test(`returns empty array for empty input`, () => {
    expect(spg.spacegroup_sunburst_data([])).toStrictEqual([])
  })

  test(`covers all 7 crystal systems when every spacegroup occurs`, () => {
    const all = Array.from({ length: 230 }, (_, idx) => idx + 1)
    const data = spg.spacegroup_sunburst_data(all)
    expect(data.map((node) => node.id)).toStrictEqual([...spg.CRYSTAL_SYSTEMS])
    const n_leaves = data.reduce((sum, node) => sum + (node.children?.length ?? 0), 0)
    expect(n_leaves).toBe(230)
  })
})
