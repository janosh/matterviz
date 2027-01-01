import type {
  FacetAxisMode,
  FacetAxisRanges,
  FacetKey,
  FacetPanel,
  FacetPanelLayoutReport,
} from '#lib/plot/core/facets.ts'
import {
  assign_facet_panels,
  compute_facet_geometry,
  propagate_facet_range,
  reconcile_facet_padding,
  reconcile_facet_ranges,
  resolve_facet_axis_visibility,
} from '#lib/plot/core/facets.ts'
import { describe, expect, it } from 'vite-plus/test'

const panels = (count: number): FacetPanel<string>[] =>
  Array.from({ length: count }, (_entry, panel_idx) => ({
    key: `panel-${panel_idx}`,
    data: `datum-${panel_idx}`,
  }))

describe(`facet panel assignment`, () => {
  it(`assigns a 1x1 grid`, () => {
    expect(assign_facet_panels(panels(1), 1)).toStrictEqual({
      rows: 1,
      columns: 1,
      panels: [
        {
          key: `panel-0`,
          data: `datum-0`,
          index: 0,
          row: 0,
          column: 0,
          row_span: 1,
          column_span: 1,
        },
      ],
    })
  })

  it(`fills an uneven grid in deterministic row-major order`, () => {
    const layout = assign_facet_panels(panels(5), 3)
    expect(layout.rows).toBe(2)
    // oxfmt-ignore
    expect(layout.panels.map(({ row, column }) => [row, column])).toStrictEqual([[0, 0], [0, 1], [0, 2], [1, 0], [1, 1]])
  })

  it(`honors explicit placement and skips occupied spans`, () => {
    const layout = assign_facet_panels(
      [
        { key: `wide`, data: 1, row: 0, column: 0, column_span: 2 },
        { key: `fixed-column`, data: 2, column: 2 },
        { key: `auto`, data: 3 },
      ],
      3,
    )
    expect(layout.panels.map(({ key, row, column }) => [key, row, column])).toStrictEqual([
      [`wide`, 0, 0],
      [`fixed-column`, 0, 2],
      [`auto`, 1, 0],
    ])
  })

  it(`fills holes left by wide and partially positioned panels`, () => {
    const layout = assign_facet_panels(
      [
        { key: 0, data: 0, column: 1, row_span: 2 },
        { key: 1, data: 1, column_span: 2 },
        { key: 2, data: 2, row: 1 },
        { key: 3, data: 3 },
        { key: 4, data: 4, column: 2 },
      ],
      3,
    )
    expect(layout.panels.map(({ row, column }) => [row, column])).toStrictEqual([
      [0, 1],
      [2, 0],
      [1, 0],
      [0, 0],
      [0, 2],
    ])
    expect(layout.rows).toBe(3)
    expect(() => assign_facet_panels(panels(5), 2, 2)).toThrow(`Cannot place facet`)
  })

  // oxfmt-ignore
  it.each([
    [`duplicate keys`, [{ key: `duplicate`, data: 1 }, { key: `duplicate`, data: 2 }], `Duplicate facet key`],
    [`zero row span`, [{ key: `bad-row`, data: 1, row_span: 0 }], `row_span`],
    [`oversized column span`, [{ key: `bad-column`, data: 1, column_span: 3 }], `exceeds 2 columns`],
    [`overlapping explicit cells`, [{ key: `first`, data: 1, row: 0, column: 0 }, { key: `second`, data: 2, row: 0, column: 0 }], `Cannot place facet`],
  ] as const)(`rejects %s`, (_name, input, message) => {
    expect(() => assign_facet_panels(input, 2)).toThrow(message)
  })
})

const layout = assign_facet_panels(panels(4), 2)
const reports = new Map<FacetKey, FacetPanelLayoutReport>(
  layout.panels.map(({ key, index }) => [
    key,
    {
      padding: { t: 10 + index, b: 20 + 2 * index, l: 30 + 3 * index, r: 40 + 4 * index },
      ranges: { x: [10 * index, 10 * index + 1] },
    },
  ]),
)

describe(`facet layout reconciliation`, () => {
  it(`takes the maximum reported value on every padding side`, () => {
    expect(reconcile_facet_padding(layout, reports)).toStrictEqual({
      t: 13,
      b: 26,
      l: 39,
      r: 52,
    })
  })

  // oxfmt-ignore
  it.each([
    { mode: `shared`, expected: [[0, 31], [0, 31], [0, 31], [0, 31]] },
    { mode: undefined, expected: [[0, 31], [0, 31], [0, 31], [0, 31]] },
    { mode: `free`, expected: [[0, 1], [10, 11], [20, 21], [30, 31]] },
    { mode: `row`, expected: [[0, 11], [0, 11], [20, 31], [20, 31]] },
    { mode: `col`, expected: [[0, 21], [10, 31], [0, 21], [10, 31]] },
  ] as { mode: FacetAxisMode | undefined; expected: number[][] }[])(
    `reconciles $mode axis ranges`,
    ({ mode, expected }) => {
      const resolved = reconcile_facet_ranges(layout, reports, { x: mode })
      expect(resolved.map(({ x }) => x)).toStrictEqual(expected)
    },
  )

  it.each([`shared`, `free`] as const)(`preserves reversed parity with %s x`, (mode) => {
    const grid = assign_facet_panels(panels(1), 1)
    const ranges: FacetAxisRanges = { x: [10, 0], y: [10, 0] }
    const report = new Map([[`panel-0`, { ranges, shared_xy_range: true }]])
    expect(reconcile_facet_ranges(grid, report, { x: mode })).toStrictEqual([ranges])
  })

  it(`ignores invalid ranges when choosing a linked group's direction`, () => {
    const grid = assign_facet_panels(panels(2), 2)
    const report = new Map<FacetKey, FacetPanelLayoutReport>([
      [`panel-0`, { ranges: { x: [10, 0], y: [10, 0] }, shared_xy_range: true }],
      [`panel-1`, { ranges: { x: [NaN, 0], y: [8, 2] } }],
    ])
    // panel-0 links the shared x range to its own y, so [NaN, 0] joins that group
    expect(reconcile_facet_ranges(grid, report, { x: `shared`, y: `free` })).toStrictEqual([
      { x: [10, 0], y: [10, 0] },
      { x: [10, 0], y: [8, 2] },
    ])
  })

  it.each([
    [`all reversed`, [10, 0], [8, 2], [10, 0]],
    [`mixed`, [10, 0], [2, 8], [0, 10]],
  ] as const)(
    `keeps a shared group reversed only when %s panels are`,
    (_, left, right, union) => {
      const grid = assign_facet_panels(panels(2), 2)
      const report = new Map<FacetKey, FacetPanelLayoutReport>([
        [`panel-0`, { ranges: { x: [...left], y: [0, 1] } }],
        [`panel-1`, { ranges: { x: [...right], y: [0, 1] } }],
      ])
      const x_ranges = reconcile_facet_ranges(grid, report, { x: `shared`, y: `free` })
      expect(x_ranges.map(({ x }) => x)).toStrictEqual([union, union])
    },
  )

  it(`connects parity groups across row and column boundaries without linking zooms`, () => {
    const linked = new Map(reports)
    for (const key of [`panel-0`, `panel-2`])
      linked.set(key, { ...reports.get(key), shared_xy_range: true })
    linked.set(`panel-1`, { ranges: { x: [1, 4], y: [50, 60] } })
    const modes = { x: `row`, y: `col` } as const
    const zoom = new Map<FacetKey, FacetAxisRanges>()
    propagate_facet_range(layout, zoom, layout.panels[0], `x`, [2, 4], modes)
    // The zoom reaches panel-0's x row only, not the y group its parity panel links.
    expect(reconcile_facet_ranges(layout, linked, modes, zoom)).toStrictEqual([
      { x: [2, 4], y: [0, 31] },
      { x: [2, 4], y: [50, 60] },
      { x: [0, 31], y: [0, 31] },
      { x: [0, 31], y: [50, 60] },
    ])
  })

  it(`keeps shared ranges independent and free axes reversed despite partial overrides`, () => {
    const mixed = new Map<FacetKey, FacetPanelLayoutReport>([
      [`panel-2`, { ranges: { x: [8, 3], y: [5, -1] } }],
      [`panel-0`, { ranges: { x: [1, 4], y: [NaN, 0] } }],
      [`removed`, { ranges: { x: [-100, 100] } }],
    ])
    const result = reconcile_facet_ranges(
      layout,
      mixed,
      { y: `free` },
      new Map([[`panel-2`, { x: [7, 2] }]]),
    )
    expect(result).toStrictEqual([
      { x: [1, 8] },
      { x: [1, 8] },
      { x: [7, 2], y: [5, -1] },
      { x: [1, 8] },
    ])
    expect(result[0].x).not.toBe(result[1].x)
  })

  it(`reserves explicit shared chrome bands around an uneven panel grid`, () => {
    const uneven_layout = assign_facet_panels(panels(5), 3)
    const geometry = compute_facet_geometry(uneven_layout, {
      width: 520,
      height: 310,
      column_gap: 10,
      row_gap: 10,
      shared_bands: { title_height: 30, legend_width: 80, color_bar_width: 40, gap: 10 },
    })

    expect(geometry.panel_grid).toStrictEqual({ x: 0, y: 40, width: 380, height: 270 })
    expect([geometry.title, geometry.legend, geometry.color_bar]).toStrictEqual([
      { band: `title`, rect: { x: 0, y: 0, width: 520, height: 30 } },
      { band: `legend`, rect: { x: 390, y: 40, width: 80, height: 270 } },
      { band: `color_bar`, rect: { x: 480, y: 40, width: 40, height: 270 } },
    ])
    expect(geometry.panels.map(({ rect }) => rect)).toStrictEqual([
      { x: 0, y: 40, width: 120, height: 130 },
      { x: 130, y: 40, width: 120, height: 130 },
      { x: 260, y: 40, width: 120, height: 130 },
      { x: 0, y: 180, width: 120, height: 130 },
      { x: 130, y: 180, width: 120, height: 130 },
    ])
  })

  // oxfmt-ignore
  it.each([
    [`shared bands that exceed the grid`, assign_facet_panels(panels(1), 1), { width: 100, height: 100, shared_bands: { title_height: 90, legend_width: 50, gap: 20 } }, `Shared facet bands exceed grid size: 100x100 with title 90, legend 50, color_bar 0, gap 20`],
    [`panel gaps that exceed the grid`, assign_facet_panels(panels(4), 2), { width: 100, height: 100, column_gap: 101, row_gap: 0 }, `Facet gaps exceed panel grid size: 100x100 with gaps 101x0`],
  ] as const)(`rejects %s`, (_name, invalid_layout, options, expected_error) => {
    expect(() => compute_facet_geometry(invalid_layout, options)).toThrow(expected_error)
  })
})

describe(`facet range propagation`, () => {
  // oxfmt-ignore
  it.each([
    { mode: `shared`, expected: [[4, 6], [4, 6], [4, 6], [4, 6]] },
    { mode: undefined, expected: [[4, 6], [4, 6], [4, 6], [4, 6]] },
    { mode: `free`, expected: [[4, 6], undefined, undefined, undefined] },
    { mode: `row`, expected: [[4, 6], [4, 6], undefined, undefined] },
    { mode: `col`, expected: [[4, 6], undefined, [4, 6], undefined] },
  ] as { mode: FacetAxisMode | undefined; expected: ([number, number] | undefined)[] }[])(
    `propagates zooms to the $mode group`,
    ({ mode, expected }) => {
      const overrides = new Map<FacetKey, FacetAxisRanges>()
      propagate_facet_range(layout, overrides, layout.panels[0], `x`, [4, 6], { x: mode })
      expect(layout.panels.map(({ key }) => overrides.get(key)?.x)).toStrictEqual(expected)
    },
  )

  it(`resets a linked zoom back to each group's intrinsic union`, () => {
    const overrides = new Map<FacetKey, FacetAxisRanges>()
    const [left, right] = layout.panels
    propagate_facet_range(layout, overrides, left, `y`, [6, 3], { y: `free` })
    propagate_facet_range(layout, overrides, left, `x`, [4, 6], { x: `row` })
    const before = overrides.get(left.key)
    propagate_facet_range(layout, overrides, left, `x`, [4, 6], { x: `row` })
    expect(overrides.get(left.key)).toBe(before)
    propagate_facet_range(layout, overrides, right, `x`, null, { x: `row` })
    expect([...overrides]).toStrictEqual([[left.key, { y: [6, 3] }]])
    expect(reconcile_facet_ranges(layout, reports, { x: `row` }, overrides)).toStrictEqual([
      { x: [0, 11], y: [6, 3] },
      { x: [0, 11] },
      { x: [20, 31] },
      { x: [20, 31] },
    ])
  })
})

describe(`facet axis visibility`, () => {
  it(`shows every outer side of a 1x1 panel`, () => {
    const single_layout = assign_facet_panels(panels(1), 1)
    const all_visible = { x: true, x2: true, y: true, y2: true }
    expect(resolve_facet_axis_visibility(single_layout)).toStrictEqual([all_visible])
  })

  it(`suppresses inner shared axes and keeps free axes visible`, () => {
    const all_shared = { x: `shared`, x2: `shared`, y: `shared`, y2: `shared` } as const
    expect(resolve_facet_axis_visibility(layout, { x: undefined })).toStrictEqual(
      resolve_facet_axis_visibility(layout, all_shared),
    )
    expect(resolve_facet_axis_visibility(layout, all_shared)[0]).toStrictEqual({
      x: false,
      x2: true,
      y: true,
      y2: false,
    })
    expect(resolve_facet_axis_visibility(layout, { x: `free`, y: `free` })[0]).toMatchObject({
      x: true,
      y: true,
    })
    expect(resolve_facet_axis_visibility(layout, { x: `row` })[0]).toMatchObject({ x: true })
    expect(resolve_facet_axis_visibility(layout, { y: `col` })[3]).toMatchObject({ y: true })
    // default axis modes are shared
    expect(resolve_facet_axis_visibility(layout)[3]).toStrictEqual({
      x: true,
      x2: false,
      y: false,
      y2: true,
    })
  })

  it(`can select only inner axes explicitly`, () => {
    const visibility = resolve_facet_axis_visibility(layout, {}, { x: `inner`, y: `inner` })
    expect(visibility[0]).toMatchObject({ x: true, y: false })
    expect(visibility[3]).toMatchObject({ x: false, y: true })
  })

  it(`treats exposed panels in an uneven grid as outer`, () => {
    const uneven_layout = assign_facet_panels(panels(5), 3)
    const [top_left, , top_right, , bottom_right] =
      resolve_facet_axis_visibility(uneven_layout)
    expect(top_left.x).toBe(false)
    expect(top_right).toMatchObject({ x: true, y2: true })
    expect(bottom_right.y2).toBe(true)
  })

  it(`requires every track of a spanning panel to be exposed`, () => {
    const staggered = assign_facet_panels(
      [
        { key: 1, data: 0, column: 1, row: 2 },
        { key: 2, data: 0, column_span: 2 },
        { key: 3, data: 0, column: 2, row_span: 3 },
      ],
      3,
    )
    expect(resolve_facet_axis_visibility(staggered)).toStrictEqual([
      { x: true, x2: false, y: true, y2: false },
      { x: false, x2: true, y: true, y2: false },
      { x: true, x2: true, y: false, y2: true },
    ])
  })
})
