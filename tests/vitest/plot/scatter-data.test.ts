import { line } from 'd3-shape'
import { line_crossing, line_curve_factory } from '#lib/plot/core/curves.ts'
import type { Vec2 } from '#lib/math.ts'
import type { AxisKey, AxisRanges, DataSeries, LineCurve } from '#lib/plot/index.ts'
import { plot_color } from '#lib/colors/index.ts'
import { get_series_symbol } from '#lib/plot/core/data-transform.ts'
import type { LegendFill } from '#lib/plot/scatter/scatter-data.ts'
import {
  build_fill_legend_items,
  build_series_legend_items,
  densest_last,
  drawn_xy,
  filter_series_to_ranges,
  line_reaches_view,
  lookalike_legend_label,
  materialize_series_points,
  pick_tooltip_bg,
  project_line_points,
  strict_x_direction,
} from '#lib/plot/scatter/scatter-data.ts'
import { describe, expect, test } from 'vite-plus/test'
import { make_rng } from '../numeric-helpers.ts'
import { index_read_counter } from '../setup.ts'

const color_scale = (val: number) => `scale(${val})`
const ranges: AxisRanges = { x: [0, 10], x2: [100, 200], y: [0, 10], y2: [-50, 50] }
// materialize + range-filter in one step, the way ScatterPlot chains them per frame
const filter_to_ranges = (
  series: readonly (DataSeries | null | undefined)[],
  axis_ranges: AxisRanges,
) => filter_series_to_ranges(materialize_series_points(series), axis_ranges)

describe(`filter_series_to_ranges`, () => {
  test.each([
    [`unordered`, [0, 5, 10, 10.001, -0.001]],
    [`ascending with ties`, [-0.001, 0, 5, 5, 10, 10.001]],
    [`descending with ties`, [10.001, 10, 5, 5, 0, -0.001]],
    [`constant`, [5, 5, 5]],
    [`empty`, []],
  ] as const)(
    `filters %s points inclusively without changing their order or identity`,
    (_name, x_values) => {
      const series: DataSeries[] = [
        { x: [...x_values], y: x_values.map(() => 5), markers: `line` },
      ]
      const materialized = materialize_series_points(series)
      // oxfmt-ignore
      for (const x_range of [[0, 10], [10, 0], [5, 5], [-20, -10], [20, 30], [NaN, 10], [-Infinity, Infinity]]) {
        const [result] = filter_series_to_ranges(materialized, {
          ...ranges,
          x: [x_range[0], x_range[1]],
        })
        const expected = materialized[0].points.filter(
          (point) => point.x >= Math.min(...x_range) && point.x <= Math.max(...x_range),
        )
        expect(result.filtered_data).toStrictEqual(expected)
        for (const [idx, point] of result.filtered_data.entries())
          expect(point).toBe(expected[idx])
        // Connecting lines still receive the complete source arrays outside the marker window.
        expect(result.x).toBe(series[0].x)
      }
      // A fully visible dataset keeps the same point array across pans; clipping either
      // axis still picks just the visible markers, and returning to full view recovers it.
      // oxfmt-ignore
      for (const y_range of [[0, 10], [6, 10], [NaN, 10], [10, 0]]) {
        const [result] = filter_series_to_ranges(materialized, {
          ...ranges,
          x: [-Infinity, Infinity],
          y: [y_range[0], y_range[1]],
        })
        const expected = materialized[0].points.filter(
          (point) => point.y >= Math.min(...y_range) && point.y <= Math.max(...y_range),
        )
        expect(result.filtered_data).toStrictEqual(expected)
        if (expected.length > 0) expect(result.filtered_data).toBe(materialized[0].points)
      }
    },
  )

  test(`drops off-range point and hidden series, keeps off-range lines whole`, () => {
    const series: DataSeries[] = [
      { x: [20, 30], y: [5, 5], label: `off-range`, markers: `points` },
      { x: [1, 2], y: [1, 2], label: `in-range` },
      { x: [3], y: [3], label: `hidden`, visible: false },
      { x: [20, 30], y: [4, 6], label: `line`, markers: `line` },
    ]
    // orig_series_idx survives dropped series so color cycling stays stable
    expect(filter_to_ranges(series, ranges)).toMatchObject([
      { label: `in-range`, orig_series_idx: 1 },
      { x: [20, 30], y: [4, 6], label: `line`, filtered_data: [], orig_series_idx: 3 },
    ])
  })

  test(`y2-axis series filters against y2 range, x2 series against x2 range`, () => {
    // y=40 outside y range [0,10] but inside y2 [-50,50]; x=150 outside x but inside x2
    const series: DataSeries[] = [
      { x: [1, 2, 3], y: [40, -40, 60], y_axis: `y2` },
      { x: [150, 250], y: [5, 5], x_axis: `x2` },
    ]
    const [y2_series, x2_series] = filter_to_ranges(series, ranges)
    expect(y2_series.filtered_data.map((point) => point.y)).toStrictEqual([40, -40]) // 60 > 50 excluded
    expect(x2_series.filtered_data.map((point) => point.x)).toStrictEqual([150]) // 250 > 200 excluded
  })

  // Non-finite coords must drop even with an infinite range — `!isNaN` misses ±Infinity.
  // Null must not coerce to 0. NaN range bounds reject everything.
  test.each([
    [`NaN`, NaN],
    [`+Infinity`, Infinity],
    [`-Infinity`, -Infinity],
    [`null`, null],
  ] as const)(`excludes %s coords`, (_desc, bad_val) => {
    const axis_ranges: AxisRanges =
      bad_val === null
        ? ranges
        : { x: [-Infinity, Infinity], x2: [0, 1], y: [-Infinity, Infinity], y2: [0, 1] }
    const series = [{ x: [1, bad_val, 3], y: [2, 2, bad_val] }] as unknown as DataSeries[]
    const [result] = filter_to_ranges(series, axis_ranges)
    expect(result.filtered_data.map((point) => point.x)).toStrictEqual([1])
  })

  test(`rejects NaN range bounds; skips missing series, throws on missing arrays`, () => {
    expect(
      filter_to_ranges([{ x: [-1, 1], y: [2, 2], markers: `points` }], {
        ...ranges,
        x: [0, NaN],
      }),
    ).toStrictEqual([])
    const result = filter_to_ranges([undefined, { x: [1], y: [4] }], ranges)
    expect(result).toHaveLength(1)
    expect(result[0].filtered_data.map((point) => [point.x, point.y])).toStrictEqual([[1, 4]])
    expect(result[0].orig_series_idx).toBe(1)
    // a series missing x or y is a caller bug: skipping it silently hid the mistake
    for (const broken of [{ y: [1] }, { x: [1] }]) {
      expect(() => filter_to_ranges([broken] as unknown as DataSeries[], ranges)).toThrow(
        `Series 0: x and y must be arrays or typed arrays, got`,
      )
    }
  })

  test.each<[string, DataSeries, string, string?]>([
    [`short y`, { id: `energy`, x: [0, 1], y: [2] }, `x=2, y=1`],
    [`long y`, { id: `energy`, x: [0], y: [1, 2] }, `x=1, y=2`],
    [
      `short raw_y and point_ids`,
      { id: `energy`, x: [0, 1], y: [2, 3], raw_y: [2], point_ids: [`a`] },
      `x=2, y=2, raw_y=1, point_ids=1`,
    ],
    [`long raw_y`, { id: `energy`, x: [0], y: [1], raw_y: [1, 2] }, `x=1, y=1, raw_y=2`],
    [`hidden series`, { id: `energy`, x: [0, 1], y: [2], visible: false }, `x=2, y=1`],
    [
      `short and long per-point arrays`,
      { id: `energy`, x: [0, 1], y: [2, 3], color_values: [1], point_style: [{}, {}, {}] },
      `x=2, y=2, color_values=1, point_style=3`,
    ],
    [
      `misaligned underlay`,
      { id: `energy`, x: [0, 1], y: [2, 3], line_underlays: [{ x: [0, 1], y: [2] }] },
      `x=2, y=1`,
      ` line_underlays[0]`,
    ],
    // each side of an asymmetric error is indexed on its own, so each is checked
    [
      `short y_error`,
      { id: `energy`, x: [0, 1], y: [2, 3], y_error: [1] },
      `x=2, y=2, y_error=1`,
    ],
    [
      `long upper error`,
      { id: `energy`, x: [0, 1], y: [2, 3], y_error: { upper: [1, 2, 3], lower: 1 } },
      `x=2, y=2, y_error.upper=3`,
    ],
    [
      `long lower error`,
      { id: `energy`, x: [0, 1], y: [2, 3], y_error: { upper: 1, lower: [1, 2, 3] } },
      `x=2, y=2, y_error.lower=3`,
    ],
    [
      `unequal error sides`,
      { id: `energy`, x: [0, 1], y: [2, 3], y_error: { upper: [1, 2], lower: [1, 2, 3] } },
      `x=2, y=2, y_error.upper=2, y_error.lower=3`,
    ],
  ])(`rejects %s`, (_name, series, lengths, group = ``) => {
    expect(() => filter_to_ranges([series], ranges)).toThrow(
      `Series "energy"${group}: aligned arrays must have equal lengths, got ${lengths}`,
    )
  })

  test(`augments points with array or scalar per-point props`, () => {
    const arrayed = filter_to_ranges(
      [
        {
          x: [1, 2],
          y: [3, 4],
          color_values: [0.1, 0.9],
          size_values: [7, 9],
          point_style: [{ fill: `red` }, { fill: `blue` }],
          metadata: [{ tag: `a` }, { tag: `b` }],
          point_ids: [`Fe`, 26],
          point_label: [], // empty means none, like an absent prop: passes the length check
          x_error: [0.1, 0.2],
          y_error: { lower: [0.3, 0.4], upper: [0.5, 0.6] },
        },
      ],
      ranges,
    )[0].filtered_data[1]
    expect(arrayed).toMatchObject({
      x: 2,
      y: 4,
      color_value: 0.9,
      size_value: 9,
      point_idx: 1,
      point_id: 26,
      point_style: { fill: `blue` },
      metadata: { tag: `b` },
      x_error: [0.2, 0.2],
      y_error: [0.4, 0.6],
    })
    expect(
      filter_to_ranges(
        [{ x: [1, 2], y: [3, 4], point_style: { fill: `red` }, metadata: { tag: `shared` } }],
        ranges,
      )[0].filtered_data,
    ).toMatchObject([
      { point_style: { fill: `red` }, metadata: { tag: `shared` } },
      { point_style: { fill: `red` }, metadata: { tag: `shared` } },
    ])
  })
})

// Extents read only drawable points; a complete layer is passed through without copying
test(`drawn_xy masks points missing a coordinate and passes complete layers through`, () => {
  const xs = [0, 1, 2]
  expect(drawn_xy(xs, [3, NaN, 5])).toStrictEqual({
    x: [0, NaN, 2],
    y: [3, NaN, 5],
    n_drawn: 2,
  })
  const complete = drawn_xy(xs, [3, 4, 5])
  expect([complete.x, complete.n_drawn]).toStrictEqual([xs, 3])
  expect(complete.x).toBe(xs)
})

describe(`build_series_legend_items and build_fill_legend_items`, () => {
  // series rows then fill rows, as ScatterPlot concatenates them
  const legend_rows = (series: DataSeries[], fills: LegendFill[] = []) => [
    ...build_series_legend_items(series, color_scale),
    ...build_fill_legend_items(fills),
  ]

  // a hollow first point (e.g. a flagged one) says nothing about the series' colour: its
  // line and legend symbol take the next shown point's (unset: the palette's); a series hollow
  // throughout has a hollow symbol and a palette line
  test.each([
    [
      `hollow first, unset rest`,
      plot_color(0),
      plot_color(0),
      [{ fill: `transparent`, stroke: `gray` }, {}],
    ],
    [
      `hollow first, filled rest`,
      `teal`,
      `teal`,
      [{ fill: `none`, stroke: `gray` }, { fill: `teal` }],
    ],
    [`hollow throughout`, `none`, plot_color(0), [{ fill: `transparent`, stroke: `gray` }]],
  ])(`%s: legend symbol %s, line %s`, (_desc, symbol_color, line_color, point_style) => {
    const series: DataSeries = { x: [1, 2], y: [1, 2], markers: `line+points`, point_style }
    const [row] = build_series_legend_items([series], color_scale)
    expect(row.display_style.symbol_color).toBe(symbol_color)
    expect(row.display_style.line_color).toBe(line_color)
  })

  test(`a series hidden from the legend leaves the others' numbering`, () => {
    const at = { x: [1], y: [1] }
    const rows = legend_rows([at, { ...at, show_in_legend: false }, at])
    expect(rows.map(({ label, series_idx }) => [label, series_idx])).toStrictEqual([
      [`Series 1`, 0],
      [`Series 3`, 2],
    ])
  })

  test(`a shared entry shows its legend_label and a solid line`, () => {
    const shared = { x: [1, 2], y: [1, 2], markers: `line`, legend_id: `file` } as const
    const series: DataSeries[] = [`6 4`, `2 3`].map((dash, idx) => ({
      ...shared,
      label: `curve ${idx}`,
      legend_label: `file`,
      line_style: { color: `teal`, dash },
    }))
    const [row, ...others] = legend_rows(series)
    expect(others).toStrictEqual([])
    expect(row.label).toBe(`file`)
    expect(row.display_style).toMatchObject({ line_color: `teal`, line_dash: undefined })
    // without one, the entry is that of its first series
    const [plain] = legend_rows(series.map((srs) => ({ ...srs, legend_label: undefined })))
    expect([plain.label, plain.display_style.line_dash]).toStrictEqual([`curve 0`, `6 4`])
    // nor does a renamed series share its entry
    const [renamed] = legend_rows([{ ...series[0], legend_id: undefined }])
    expect([renamed.label, renamed.display_style.line_dash]).toStrictEqual([`file`, `6 4`])
  })

  test(`multi-series with fills: labels, default styles, fill entries`, () => {
    const series: DataSeries[] = [
      { x: [1], y: [1], label: `alpha`, point_style: { symbol_type: `Square` } },
      { x: [2], y: [2], point_style: [{ symbol_type: `Triangle` }] }, // unlabeled
    ]
    const fills = [
      { idx: 0, source_type: `fill_region`, source_idx: 0, label: `band`, fill: `orange` },
    ] as unknown as LegendFill[]
    expect(legend_rows(series, fills)).toMatchObject([
      {
        series_idx: 0,
        label: `alpha`,
        visible: true,
        display_style: {
          symbol_type: `Square`,
          symbol_color: plot_color(0),
          line_color: plot_color(0),
        },
      },
      {
        series_idx: 1,
        label: `Series 2`,
        display_style: { symbol_type: get_series_symbol(1) },
      },
      {
        series_idx: -1,
        item_type: `fill`,
        fill_idx: 0,
        fill_source_type: `fill_region`,
        fill_source_idx: 0,
        label: `band`,
        visible: true,
        display_style: { fill_color: `orange`, fill_opacity: 0.3 },
      },
    ])
  })

  test(`labels cannot merge independent series or hide a fill entry`, () => {
    const series: DataSeries[] = [
      { x: [1], y: [1], label: `dup`, point_style: { fill: `red` } },
      { x: [2], y: [2], label: `dup`, point_style: { fill: `blue` } },
      { x: [3], y: [3], label: `dup`, legend_group: `g1` },
    ]
    const fills = [
      { idx: 0, source_type: `fill_region`, source_idx: 0, label: `dup` },
      { idx: 1, label: `hidden`, show_in_legend: false },
      { idx: 2, source_type: `error_band`, source_idx: 0 }, // no label -> dropped
      { idx: 3, source_type: `error_band`, source_idx: 1, label: `kept`, visible: false },
    ] as unknown as LegendFill[]
    const items = legend_rows(series, fills)
    expect(items.map((item) => item.label)).toStrictEqual([`dup`, `dup`, `dup`, `dup`, `kept`])
    expect(items[0]).toMatchObject({ series_idx: 0, display_style: { symbol_color: `red` } })
    expect(items[1]).toMatchObject({ series_idx: 1, display_style: { symbol_color: `blue` } })
    expect(items[2]).toMatchObject({ series_idx: 2, legend_group: `g1` })
    expect(items[3]).toMatchObject({ item_type: `fill`, fill_idx: 0, visible: true })
    expect(items[4]).toMatchObject({ item_type: `fill`, visible: false })
    // a shared label alone makes no lookalike rows
    expect(lookalike_legend_label(items)).toBeUndefined()
  })

  test.each([
    [{}, undefined],
    [{ edge_style: {} }, `teal`],
    [{ edge_lower: { color: `red` } }, `red`],
    [{ edge_upper: { color: `blue` }, edge_style: { color: `red` } }, `blue`],
  ])(`a fill with %o has the swatch outline %s`, (edges, expected) => {
    const fill = {
      idx: 0,
      source_type: `fill_region`,
      source_idx: 0,
      label: `f`,
      fill: `teal`,
    }
    const [item] = legend_rows([], [{ ...fill, ...edges }] as unknown as LegendFill[])
    expect(item.display_style.edge_color).toBe(expected)
  })

  test(`markers control which styles appear; line color cascades`, () => {
    const series: DataSeries[] = [
      { x: [1], y: [1], markers: `points`, point_style: { fill: `red` } },
      { x: [2], y: [2], markers: `line`, line_style: { color: `green`, dash: `4 2` } },
      // no line stroke -> first non-null color_value through the scale
      { x: [3], y: [3], markers: `line`, color_values: [null, 0.5] },
      // a stroke of no width outlines neither marker nor swatch
      { x: [4], y: [4], point_style: { fill: `red`, stroke: `black`, stroke_width: 0 } },
    ]
    const styles = legend_rows(series).map((item) => item.display_style)
    expect(styles[0]).toStrictEqual({
      symbol_type: get_series_symbol(0),
      symbol_color: `red`,
      symbol_opacity: undefined,
    })
    expect(styles[1]).toStrictEqual({
      line_color: `green`,
      line_dash: `4 2`,
      line_opacity: undefined,
    })
    expect(styles[2].line_color).toBe(`scale(0.5)`)
    expect(styles[3].symbol_stroke).toBeUndefined()
  })

  test.each([`Plus`, `Times`, `Asterisk`] as const)(
    `%s takes the point stroke in the legend, transparent fills outline it`,
    (symbol_type) => {
      const series: DataSeries[] = [
        { x: [1], y: [1], point_style: { fill: `none`, stroke: `purple` } },
        { x: [2], y: [2], point_style: [{ fill: `rgba(0, 0, 0, 0)`, stroke: `teal` }] },
        // alpha, not the `rgba(` prefix, decides: a visible fill is kept over the stroke
        { x: [3], y: [3], point_style: { fill: `rgba(255, 0, 0, 0.5)`, stroke: `teal` } },
        {
          x: [1],
          y: [1],
          point_style: {
            symbol_type,
            fill: `red`,
            fill_opacity: 0,
            stroke: `blue`,
            stroke_opacity: 0.75,
          },
        },
      ]
      const items = legend_rows(series)
      expect(items.map((item) => item.display_style.symbol_color)).toStrictEqual([
        `none`,
        `none`,
        `rgba(255, 0, 0, 0.5)`,
        `blue`,
      ])
      expect(items.map((item) => item.display_style.symbol_stroke)).toStrictEqual([
        `purple`,
        `teal`,
        `teal`,
        undefined,
      ])
      expect(items[3].display_style.symbol_opacity).toBe(0.75)
      const styles = { point: { stroke_color: `orange`, stroke_opacity: 0.25 } }
      const overridden = build_series_legend_items(series, color_scale, styles, 3)
      expect(overridden[3].display_style).toMatchObject({
        symbol_color: `orange`,
        symbol_opacity: 0.25,
      })
    },
  )

  test(`a null series holds its index but contributes no legend row`, () => {
    const series = [
      { x: [1], y: [1], label: `A` },
      null,
      { x: [3], y: [3], label: `B` },
    ] as unknown as DataSeries[]
    const items = legend_rows(series)
    // no phantom `Series 2` row, and B keeps index 2 so toggling it hits the right series
    expect(items.map((item) => [item.label, item.series_idx])).toStrictEqual([
      [`A`, 0],
      [`B`, 2],
    ])
  })
})

describe(`pick_tooltip_bg`, () => {
  const base: DataSeries = { x: [1], y: [1] }
  // fill is transparent so the cascade must move past it to the point stroke
  const see_thru = { point_style: { fill: `rgba(0, 0, 0, 0)`, stroke: `blue` } }
  const neutral = undefined // PlotTooltip's theme chip

  // cascade: color_value -> point fill -> point stroke (points marker only) -> series
  // line cascade (stroke -> first point fill -> first color value -> first point stroke)
  // oxfmt-ignore
  test.each<[string, Parameters<typeof pick_tooltip_bg>[0], DataSeries | undefined, string | undefined]>([
    [`color_value through scale wins over point fill`, { color_value: 0.7, point_style: { fill: `red` } }, base, `scale(0.7)`],
    [`point_style fill wins when no color_value`, { point_style: { fill: `red` } }, base, `red`],
    [`transparent fill falls through to point stroke`, see_thru, base, `blue`],
    [`line-only markers skip point stroke`, see_thru, { ...base, markers: `line` }, neutral],
    [`line cascade: series line color`, {}, { ...base, line_style: { color: `green` } }, `green`],
    [`line cascade: first point fill`, {}, { ...base, point_style: [{ fill: `gold` }] }, `gold`],
    [`line cascade: first color value`, {}, { ...base, color_values: [0.2] }, `scale(0.2)`],
    [`line cascade: first point stroke`, {}, { ...base, point_style: { stroke: `navy` } }, `navy`],
    [`neutral when nothing usable`, {}, base, neutral],
    [`neutral for undefined series`, {}, undefined, neutral],
    [`neutral for transparent point fill`, { point_style: { fill: `transparent` } }, base, neutral],
  ])(`%s`, (_desc, point, series, expected) => {
    expect(pick_tooltip_bg(point, series, color_scale)).toBe(expected)
  })
})

// The view is x [0, 10], y [0, 10] (y2 [-50, 50]): a line whose vertices all sit on one side
// of it draws nothing, unless its curve can overshoot them, underlays bring their own, or a
// log axis holds it at its floor
// oxfmt-ignore
test.each<[string, Partial<DataSeries>, boolean, AxisKey[]?]>([
  [`inside`, { x: [1, 2], y: [1, 2] }, true],
  [`crossing the view between two outside vertices`, { x: [5, 5], y: [-5, 15] }, true],
  [`touching the top edge`, { x: [1, 2], y: [10, 12] }, true],
  [`above`, { x: [1, 2], y: [11, 12] }, false],
  [`below`, { x: [1, 2], y: [-3, -2] }, false],
  [`left`, { x: [-3, -2], y: [1, 2] }, false],
  [`right`, { x: [11, 12], y: [1, 2] }, false],
  [`above on y but inside y2`, { x: [1, 2], y: [11, 12], y_axis: `y2` }, true],
  [`a natural curve above (may overshoot)`, { x: [1, 2], y: [11, 12], line_style: { curve: `natural` } }, true],
  [`a step curve above`, { x: [1, 2], y: [11, 12], line_style: { curve: `step` } }, false],
  [`with underlays above`, { x: [1, 2], y: [11, 12], line_underlays: [{ x: [1], y: [1] }] }, true],
  [`below a log y axis (held at its floor)`, { x: [1, 2], y: [-3, -2] }, true, [`y`]],
  [`left of a log x axis (x is not floored)`, { x: [-3, -2], y: [1, 2] }, false, [`x`]],
  [`above a log y axis`, { x: [1, 2], y: [11, 12] }, false, [`y`]],
  [`below y while only y2 is log`, { x: [1, 2], y: [-3, -2] }, false, [`y2`]],
])(`line_reaches_view: %s`, (_desc, partial, expected, log_axes = []) => {
  const [series] = materialize_series_points([{ x: [], y: [], markers: `line`, ...partial }])
  expect(line_reaches_view(series, ranges, new Set(log_axes))).toBe(expected)
})

// A break lifts the pen before its point: a NaN vertex (Line's d3 generator skips it, ending
// the subpath) unless the line has no point yet or already ended on one
test.each<[string, number[], number[], (number | null)[]]>([
  [`none`, [0, 1, 2, 3], [], [0, 1, 2, 3]],
  [`one`, [0, 1, 2, 3], [2], [0, 1, null, 2, 3]],
  [`at the first point`, [0, 1, 2, 3], [0, 2], [0, 1, null, 2, 3]],
  [`after an invalid point`, [0, NaN, 2, 3], [1, 2], [0, null, 2, 3]],
  [
    `repeated (an empty branch), then another`,
    [0, 1, 2, 3],
    [2, 2, 3],
    [0, 1, null, 2, null, 3],
  ],
])(`project_line_points line_breaks: %s`, (_desc, y, line_breaks, expected) => {
  const data = { x: y.map((_, idx) => idx), y, line_breaks }
  const { points } = project_line_points(
    data,
    (val) => val,
    (val) => val,
    [0, 3],
    0,
    `linear`,
  )
  expect(points.map(([, py]) => (Number.isNaN(py) ? null : py))).toStrictEqual(expected)
})

describe(`viewport line projection`, () => {
  test.each([`linear`, `step`, `step-before`, `step-after`, `monotone`] as const)(
    `preserves visible %s segments exactly`,
    (curve) => {
      for (const descending of [false, true]) {
        for (const invalid_y of [false, true]) {
          const x_values = Array.from({ length: 101 }, (_, idx) => idx)
          if (descending) x_values.reverse()
          const data = {
            x: x_values,
            y: x_values.map((value) => (invalid_y && value % 7 === 0 ? NaN : Math.sin(value))),
          }
          const x_scale = (value: number) => value * 10
          const y_scale = (value: number) => value * 20
          // oxfmt-ignore
          for (const range of [[30.2, 40.8], [40.8, 30.2], [30.2, 30.8], [-5, 2], [98, 110]] as Vec2[]) {
            const { points: cropped, cropped: was_cropped } = project_line_points(
              data,
              x_scale,
              y_scale,
              range,
              strict_x_direction(data.x),
              curve,
              1, // decimation leaves a line of one vertex per pixel column alone
            )
            const full = project_line_points(data, x_scale, y_scale, range, 0, curve)
            expect([was_cropped, full.cropped]).toStrictEqual([true, false])
            const lower = Math.min(...range) * 10
            const upper = Math.max(...range) * 10
            const segments = (points: Vec2[]) => {
              let previous: Vec2 = [NaN, NaN]
              const output: number[][] = []
              const add = (...coords: number[]) => {
                const end: Vec2 = [coords.at(-2) ?? NaN, coords.at(-1) ?? NaN]
                if (
                  Math.max(previous[0], end[0]) >= lower &&
                  Math.min(previous[0], end[0]) <= upper
                )
                  output.push([...previous, ...coords])
                previous = end
              }
              line()
                .curve(line_curve_factory(curve))
                .context({
                  moveTo: (pixel_x: number, pixel_y: number) => {
                    previous = [pixel_x, pixel_y]
                  },
                  lineTo: add,
                  bezierCurveTo: add,
                  closePath: () => {},
                } as unknown as CanvasRenderingContext2D)(points)
              return output
            }
            expect(segments(cropped)).toStrictEqual(segments(full.points))
            expect(cropped.length).toBeLessThan(full.points.length)
          }
        }
      }
    },
  )

  // Each drawn segment: its start point, then the command's coordinates
  const drawn_segments = (points: Vec2[], curve: LineCurve) => {
    const segments: number[][] = []
    let start: number[] = []
    const draw = (...coords: number[]) => {
      segments.push([...start, ...coords])
      start = coords.slice(-2)
    }
    line()
      .curve(line_curve_factory(curve))
      .context({
        moveTo: (...coords: number[]) => (start = coords),
        lineTo: draw,
        bezierCurveTo: draw,
        closePath: () => {},
      } as unknown as CanvasRenderingContext2D)(points)
    return segments
  }

  test.each([`linear`, `step`, `step-before`, `step-after`, `monotone`] as const)(
    `decimates a dense %s line keeping each pixel column's drawn y-extent`,
    (curve) => {
      const rng = make_rng(7)
      const same = (val: number) => val
      const all_x: Vec2 = [-Infinity, Infinity]
      // ~50 vertices per column, then a tail of 5-6 (kept whole), with dropped NaN ys and breaks
      const steps = Array.from({ length: 3000 }, (_, idx) =>
        idx < 2900 ? 0.01 * rng() : 0.18,
      )
      const ascending = steps.map((_, idx) => steps.slice(0, idx + 1).reduce((a, b) => a + b))
      const repeating = ascending.map((val) => Math.round(val * 20) / 20) // not strict
      for (const x of [ascending, ascending.toReversed(), repeating]) {
        for (const column_px of [1, 0.5]) {
          const data = {
            x,
            y: x.map(() => (rng() < 0.01 ? NaN : 100 * rng())),
            line_breaks: [700, 1500],
          }
          const direction = strict_x_direction(x)
          const project = (px: number, line_curve: LineCurve = curve) =>
            project_line_points(data, same, same, all_x, direction, line_curve, px).points
          const [full, kept] = [project(0), project(column_px)]
          if (curve === `linear` && direction) {
            const rotated = { ...data, x: data.y, y: data.x }
            const result = project_line_points(rotated, same, same, all_x, 0, curve, column_px)
            expect(result.points).toStrictEqual(kept.map(([px, py]) => [py, px]))
          }
          // non-local curves never decimate, monotone ones only in strict x order
          expect(project(column_px, `natural`)).toStrictEqual(full)
          if (curve === `monotone` && direction === 0) {
            expect(kept).toStrictEqual(full)
            continue
          }
          // kept vertices are full's, in order, at most 6 per run (2 breaks split 2 columns and
          // add 2 NaN markers)
          let at = 0
          for (const [px, py] of kept) {
            at =
              full.findIndex(
                ([fx, fy], idx) => idx >= at && Object.is(fx, px) && Object.is(fy, py),
              ) + 1
            expect(at).toBeGreaterThan(0)
          }
          const column = (px: number) => Math.floor(px / column_px)
          const y_spans = (points: Vec2[]) => {
            const spans = new Map<number, Vec2>()
            for (const [px, py] of points.filter(([x_px]) => Number.isFinite(x_px))) {
              const [low, high] = spans.get(column(px)) ?? [py, py]
              spans.set(column(px), [Math.min(low, py), Math.max(high, py)])
            }
            return spans
          }
          const spans = y_spans(full)
          expect(y_spans(kept)).toStrictEqual(spans)
          expect(kept.length).toBeLessThan(full.length / 4)
          expect(kept.length).toBeLessThanOrEqual(6 * (spans.size + 2) + 2)
          // the tail's vertices all survive
          const in_tail = ([px]: Vec2) => px > ascending[2900]
          expect(kept.filter(in_tail)).toStrictEqual(full.filter(in_tail))
          // segments crossing a column edge draw as before, new ones stay in one column's span
          const [full_segments, kept_segments] = [full, kept].map((pts) =>
            drawn_segments(pts, curve),
          )
          const keys = (segments: number[][]) => new Set(segments.map(String))
          const [full_keys, kept_keys] = [keys(full_segments), keys(kept_segments)]
          for (const segment of full_segments) {
            if (column(segment[0]) !== column(segment[segment.length - 2]))
              expect(kept_keys.has(String(segment))).toBe(true)
          }
          for (const segment of kept_segments.filter((seg) => !full_keys.has(String(seg)))) {
            const [low, high] = spans.get(column(segment[0])) ?? [NaN, NaN]
            for (let idx = 0; idx < segment.length; idx += 2) {
              expect(column(segment[idx])).toBe(column(segment[0]))
              // control points may round past a span end by an ulp of these O(100) values
              expect(segment[idx + 1]).toBeGreaterThanOrEqual(low - 1e-12)
              expect(segment[idx + 1]).toBeLessThanOrEqual(high + 1e-12)
            }
          }
        }
      }
    },
  )

  test.each([[1, 2, 2, 3], [3, 1, 2], [1, NaN, 3], [1, Infinity], [], [1]])(
    `keeps full paths for non-strict x order %j`,
    (...values) => {
      const counter = index_read_counter()
      expect(strict_x_direction(counter.wrap(values))).toBe(0)
      expect(counter.reads).toBeLessThanOrEqual(values.length + 1)
      const data = { x: values, y: values.map(() => 1) }
      const identity = (value: number) => value
      expect(project_line_points(data, identity, identity, [1, 2], 0)).toStrictEqual({
        points: values.filter(Number.isFinite).map((value) => [value, 1]),
        cropped: false,
      })
    },
  )
})

test(`densest_last orders by quantized color_value, keeping data order within a level`, () => {
  const points = [0.5, 1, 0, null, 0.5001, Number.NaN, 0.2].map((color_value, point_idx) => ({
    color_value,
    point_idx,
  }))
  // null and NaN count as least dense; 0.5 and 0.5001 share a 1/256 level
  expect(densest_last(points).map(({ point_idx }) => point_idx)).toStrictEqual([
    2, 3, 5, 6, 0, 4, 1,
  ])
})

// d3 draws the line, so its path is the reference: M, L and C commands, each cubic's control
// points a third of the way along x (x linear in the curve parameter)
const path_y_at = (path: string, x: number): number => {
  let [from_x, from_y] = [NaN, NaN]
  for (const { groups } of path.matchAll(/(?<command>[MLC])(?<args>[^MLC]+)/g)) {
    const { command, args = `` } = groups ?? {}
    const nums = args.split(`,`).map(Number)
    const [to_x, to_y] = nums.slice(-2)
    if (command !== `M` && from_x !== to_x && (x - from_x) * (x - to_x) <= 0) {
      const frac = (x - from_x) / (to_x - from_x)
      if (command === `L`) return from_y + frac * (to_y - from_y)
      const [control_x, control_0, , control_1] = nums
      expect(Math.abs(control_x - (from_x + (to_x - from_x) / 3))).toBeLessThan(1e-9)
      const rest = 1 - frac
      return (
        rest ** 3 * from_y +
        3 * rest ** 2 * frac * control_0 +
        3 * rest * frac ** 2 * control_1 +
        frac ** 3 * to_y
      )
    }
    ;[from_x, from_y] = [to_x, to_y]
  }
  throw new Error(`path has no segment at x = ${x}`)
}
test(`monotone-y reads the transposed curve along both axes`, () => {
  const points: Vec2[] = [
    [0, 0],
    [1, 1],
    [0, 2],
  ]
  // For y in [0,1] the reflected first segment is x = 1.5y - 0.5y³.
  expect(line_crossing(points, 1, `y`, 0.5, `monotone-y`)).toBe(0.6875)
  expect(line_crossing(points, 1, `x`, 0.6875, `monotone-y`)).toBeCloseTo(0.5, 14)
})

// strokes of 2 to 7 vertices in rising and falling x, read at 3 places per segment from the
// window of vertices ScatterPlot hands over (the two around x and one more on each side)
test.each([`linear`, `step`, `step-before`, `step-after`, `monotone`] as const)(
  `line_crossing reads a %s line where d3 draws it`,
  (curve) => {
    const rng = make_rng(7)
    let max_error = 0
    for (const n_vertices of [2, 3, 4, 7]) {
      for (const direction of [1, -1]) {
        let x = 0
        const stroke = Array.from({ length: n_vertices }, (): Vec2 => {
          x += direction * (5 + 100 * rng())
          return [x, 400 * rng()]
        })
        // d3 rounds path coordinates to 3 digits unless told otherwise
        const path = line().digits(15).curve(line_curve_factory(curve))(stroke) ?? ``
        for (let idx = 1; idx < n_vertices; idx++) {
          // off the middle, where a step line jumps
          for (const frac of [0.1, 0.45, 0.9]) {
            const at = stroke[idx - 1][0] + frac * (stroke[idx][0] - stroke[idx - 1][0])
            const start = Math.max(0, idx - 2)
            const window = [stroke.slice(start, idx + 2), idx - start] as const
            const read = line_crossing(...window, `x`, at, curve)
            max_error = Math.max(max_error, Math.abs(read - path_y_at(path, at)))
            // along y the line is where it has that y (a step line: on its riser)
            const crossing = line_crossing(...window, `y`, read, curve)
            if (curve === `step`)
              expect(crossing).toBe((stroke[idx - 1][0] + stroke[idx][0]) / 2)
            else if (curve === `step-before`) expect(crossing).toBe(stroke[idx - 1][0])
            else if (curve === `step-after`) expect(crossing).toBe(stroke[idx][0])
            else max_error = Math.max(max_error, Math.abs(path_y_at(path, crossing) - read))
          }
        }
      }
    }
    // pixels of order 100 in f64: round-off of a few 1e-13 at most
    expect(max_error).toBeLessThan(1e-9)
  },
)
