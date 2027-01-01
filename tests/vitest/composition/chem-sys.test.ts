import { arity_name, chem_sys_sunburst_data } from '#lib/composition/chem-sys.ts'
import { describe, expect, test, vi } from 'vite-plus/test'

describe(`chem_sys_sunburst_data`, () => {
  test(`groups by arity and normalizes formulas + chemsys strings to one system`, () => {
    const data = chem_sys_sunburst_data([
      `Li-Fe-O`, // chemsys string
      `O-Li-Fe`, // out-of-order chemsys -> same system
      `LiFePO4`, // formula -> quaternary Fe-Li-O-P
      `Fe2O3`,
      `Fe-O`,
      `Fe-O-Fe`, // a repeated element counts once toward arity
      `LiCoO2`,
      `Fe[+3]2O[-2]3`,
      `Fe2^3+O3^2-`,
      `Li0Fe2O3`,
    ])
    expect(data.map((node) => node.id)).toStrictEqual([`binary`, `ternary`, `quaternary`])
    const ternary = data[1]
    // sorted by count descending within an arity
    expect(ternary.children?.map((node) => [node.label, node.value])).toStrictEqual([
      [`Fe-Li-O`, 2],
      [`Co-Li-O`, 1],
    ])
    expect(ternary.children?.[0].id).toBe(`ternary/Fe-Li-O`)
    expect(ternary.children?.[0].metadata).toStrictEqual({ chem_sys: `Fe-Li-O`, arity: 3 })
    expect(data[0].children?.map((node) => [node.label, node.value])).toStrictEqual([
      [`Fe-O`, 6],
    ])
  })

  test(`counted systems add up with string entries and grow formula leaves`, () => {
    const data = chem_sys_sunburst_data([
      { chem_sys: `O-Fe`, formula: `Fe2O3`, count: 3 },
      { chem_sys: `Fe-O`, formula: `FeO`, count: 2 },
      { chem_sys: `Fe-O`, formula: `Fe2O3`, count: 1 },
      `FeO`, // no formula: a leaf under the system's own name
      { chem_sys: `Li-O`, count: 9 },
      `Li2O`,
      { chem_sys: `Cu`, formula: `Cu`, count: 1 },
      // with and without a formula spelled like the system: one leaf, not two with one id
      { chem_sys: `Cu`, count: 3 },
      { chem_sys: `O-Fe`, formula: `Fe-O`, count: 2 },
    ])
    expect(data).toStrictEqual([
      {
        id: `unary`,
        label: `unary`,
        children: [
          {
            id: `unary/Cu`,
            label: `Cu`,
            metadata: { chem_sys: `Cu`, arity: 1 },
            children: [{ id: `unary/Cu/Cu`, label: `Cu`, value: 4 }],
          },
        ],
      },
      {
        id: `binary`,
        label: `binary`,
        children: [
          // sorted by total count; a system without formulas keeps its count as value
          {
            id: `binary/Li-O`,
            label: `Li-O`,
            metadata: { chem_sys: `Li-O`, arity: 2 },
            value: 10,
          },
          {
            id: `binary/Fe-O`,
            label: `Fe-O`,
            metadata: { chem_sys: `Fe-O`, arity: 2 },
            children: [
              { id: `binary/Fe-O/Fe2O3`, label: `Fe2O3`, value: 4 },
              { id: `binary/Fe-O/FeO`, label: `FeO`, value: 2 },
              { id: `binary/Fe-O/Fe-O`, label: `Fe-O`, value: 3 },
            ],
          },
        ],
      },
    ])
  })

  test(`skips invalid entries with a single warning, returns [] for no entries`, () => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    const data = chem_sys_sunburst_data([`Fe-O`, `Xx-Yy`, `not a formula!`, ``, `Fe0`])
    expect(data).toHaveLength(1)
    expect(data[0].children?.[0].value).toBe(1)
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/skipped 4 invalid entries, the first being "Xx-Yy"/),
    )
    warn.mockRestore()
    expect(chem_sys_sunburst_data([])).toStrictEqual([])
  })

  // each would otherwise reach the chart: as a zero or negative value, or a leaf labelled null
  test.each([
    [`a missing count`, { chem_sys: `Fe-O` }, `{"chem_sys":"Fe-O"}`],
    [`a NaN count`, { chem_sys: `Fe-O`, count: NaN }, `{"chem_sys":"Fe-O","count":null}`],
    [
      `an infinite count`,
      { chem_sys: `Fe-O`, count: Infinity },
      `{"chem_sys":"Fe-O","count":null}`,
    ],
    [`a negative count`, { chem_sys: `Fe-O`, count: -2 }, `{"chem_sys":"Fe-O","count":-2}`],
    [`a string count`, { chem_sys: `Fe-O`, count: `2` }, `{"chem_sys":"Fe-O","count":"2"}`],
    [
      `a null formula`,
      { chem_sys: `Fe-O`, formula: null, count: 2 },
      `{"chem_sys":"Fe-O","formula":null,"count":2}`,
    ],
  ])(`skips a counted entry with %s, naming it in the warning`, (_desc, entry, named) => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    // @ts-expect-error invalid on purpose: a JSON or JS host is not type checked
    const data = chem_sys_sunburst_data([entry, { chem_sys: `Li`, count: 0 }])
    // the valid entry beside it stays, a zero count included
    expect(data).toStrictEqual([
      {
        id: `unary`,
        label: `unary`,
        children: [
          { id: `unary/Li`, label: `Li`, metadata: { chem_sys: `Li`, arity: 1 }, value: 0 },
        ],
      },
    ])
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(`skipped 1 invalid entry, the first being ${named} (`),
    )
  })
})

describe(`arity_name`, () => {
  test.each([
    [0, `0-ary`], // index-0 placeholder falls through to the n-ary fallback
    [1, `unary`],
    [2, `binary`],
    [3, `ternary`],
    [4, `quaternary`],
    [5, `quinary`],
    [9, `nonary`],
    [10, `denary`],
    [11, `11-ary`],
  ])(`maps %i to %s`, (arity, expected) => {
    expect(arity_name(arity)).toBe(expected)
  })
})
