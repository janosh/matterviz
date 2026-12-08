import {
  dumbbell_lines,
  TILE_PLOT_GRID,
  tile_plot_marks,
} from '#lib/periodic-table/tile-plots.ts'
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vite-plus/test'

type Args = Parameters<typeof tile_plot_marks>
type Ramp = NonNullable<ReturnType<typeof tile_plot_marks>[`ramp`]>
// marks live in a 1000x1000 integer grid (y down)
const bar = (x0: number, top: number, x1: number) => `M${x0} 1000V${top}H${x1}V1000Z`
// the palette step (of 64) a value's place on the scale rounds to
const step_color = (ramp: Ramp | null | undefined, position: number) =>
  ramp?.color_at(Math.round(position * 63) / 63)

describe(`tile_plot_marks`, () => {
  // Histograms share bin edges across tiles and scale to each tile's tallest bin; x/y plots
  // share both axes. Non-finite and out-of-range values are dropped, empty tiles get no marks.
  test.each<[string, Args, ReturnType<typeof tile_plot_marks>[`marks`]]>([
    [
      `histograms on shared bins, ±Inf ignored for the range`,
      [{ H: { values: [0, 1, 1, NaN] }, He: { values: [3, Infinity] } }, { bins: 3 }],
      {
        H: [{ kind: `bars`, d: bar(0, 500, 333) + bar(333, 0, 667) }],
        He: [{ kind: `bars`, d: bar(667, 0, 1000) }],
      },
    ],
    [
      `x_range drops outside values and empty tiles; null and undefined entries skip`,
      [
        { H: { values: [-5, 0.5] }, He: { values: [9] }, Li: null, Be: undefined },
        { bins: 1, x_range: [0, 1] },
      ],
      { H: [{ kind: `bars`, d: bar(0, 0, 1000) }] },
    ],
    [
      // numpy bins 0.3 in [0, 1] / 10 into bin 3 although 0.3 / 0.1 = 2.9999999999999996
      `values on inner edges go to the bin above, like numpy`,
      [{ H: { values: [0.3, 0.6, 0.7, 1] } }, { bins: 10, x_range: [0, 1] }],
      {
        H: [
          { kind: `bars`, d: [300, 600, 700, 900].map((x0) => bar(x0, 0, x0 + 100)).join(``) },
        ],
      },
    ],
    [
      `log_y heights`,
      [{ H: { values: [0, 1, 1, 1] } }, { bins: 2, log_y: true }],
      { H: [{ kind: `bars`, d: bar(0, 500, 500) + bar(500, 0, 1000) }] },
    ],
    [
      // Python None arrives as null, which compares like 0: dropped, not binned or drawn at 0
      `null values on ranges spanning 0`,
      [{ H: { values: [null, null, -1, 1] as never }, He: { values: [-1] } }, { bins: 2 }],
      {
        H: [{ kind: `bars`, d: bar(0, 0, 500) + bar(500, 0, 1000) }],
        He: [{ kind: `bars`, d: bar(0, 0, 500) }],
      },
    ],
    [
      `null x/y points dropped`,
      [{ Li: { x: [null, -1, 1] as never, y: [0.5, -1, 1] } }, {}],
      { Li: [{ kind: `markers`, d: `M0 1000h0M1000 0h0` }] },
    ],
    [
      `markers on shared axes`,
      [{ Li: { x: [0, 1], y: [0, NaN] }, Na: { x: [2], y: [4] } }, {}],
      { Li: [{ kind: `markers`, d: `M0 1000h0` }], Na: [{ kind: `markers`, d: `M1000 0h0` }] },
    ],
    [
      // null mode (Python None) is unset: markers, not line+markers
      `markers in one cell drawn once (null mode)`,
      [{ Li: { x: [0, 0.001, 1], y: [0, 0.001, 1] } }, { mode: null as never }],
      { Li: [{ kind: `markers`, d: `M0 1000h0M1000 0h0` }] },
    ],
    [
      `line broken at a non-finite gap and at a point outside y_range`,
      [
        { Li: { x: [0, 1, 2, 3, 4, 5], y: [0, 0.5, NaN, 1.5, 2, 9] } },
        { mode: `line`, y_range: [null, 2] },
      ],
      { Li: [{ kind: `line`, d: `M0 1000L200 750M600 250L800 0` }] },
    ],
    [
      // the 2nd point is within 2 grid units of the 1st and skipped; the 4th, as close to the
      // 3rd, ends the run so it is kept
      `line skips sub-pixel steps but keeps each run's end`,
      [{ Li: { x: [0, 0.001, 0.998, 1], y: [0, 0, 1, 1] } }, { mode: `line` }],
      { Li: [{ kind: `line`, d: `M0 1000L998 0l2 0` }] },
    ],
    [
      `line+markers with a series color; single-value ranges padded`,
      [{ Li: [{ x: [1, 1], y: [2, 2], color: `red` }] }, { mode: `line+markers` }],
      {
        Li: [
          { kind: `line`, d: `M500 500l0 0`, color: `red` },
          { kind: `markers`, d: `M500 500h0`, color: `red` },
        ],
      },
    ],
  ])(`%s`, (_name, args, expected) => {
    expect(tile_plot_marks(...args).marks).toEqual(expected)
  })

  test(`pre-binned counts draw the same bars and axes as binning the values`, () => {
    const config = { bins: 4, x_range: [0, 4] as [number, number], log_y: true }
    const from_values = tile_plot_marks({ Fe: { values: [0.5, 1.5, 1.5, 3.9] } }, config)
    const from_counts = tile_plot_marks({ Fe: { counts: [1, 2, 0, 1] } }, config)
    expect(from_counts).toEqual(from_values)
  })

  test(`axes: shared x, per-tile histogram max shared by its overlaid series`, () => {
    const { marks, axes } = tile_plot_marks(
      {
        H: [{ values: [0, 0, 1] }, { values: [1], color: `red` }],
        He: { values: [1] },
        Li: { values: [NaN] }, // nothing to draw: no marks, no axes
      },
      { bins: 2, log_y: true },
    )
    expect(axes).toEqual({
      H: { x: [0, 1], y: [0, 2], log_y: true },
      He: { x: [0, 1], y: [0, 1], log_y: true },
    })
    // the red series' single count sits at log1p(1) / log1p(2) of H's tallest bin
    const top = Math.round(1000 * (1 - Math.log1p(1) / Math.log1p(2)))
    expect(marks.H?.[1]).toEqual({ kind: `bars`, d: bar(500, top, 1000), color: `red` })
    const xy = tile_plot_marks({ Na: { x: [0, 2], y: [1, 3] } }, { y_range: [0, null] })
    expect(xy.axes).toEqual({ Na: { x: [0, 2], y: [0, 3], log_y: false } })
  })

  test(`histogram bars take the scale color of their bin center, none without a scale`, () => {
    const plain = tile_plot_marks({ H: { values: [1, 5] } })
    expect(plain.ramp).toBeNull()
    expect(plain.marks.H).toEqual([{ kind: `bars`, d: expect.any(String) }])
    const { marks, ramp } = tile_plot_marks(
      { H: { values: [1, 5] } },
      { color_scale: `interpolateViridis` },
    )
    expect(ramp?.color_scale.value_range).toEqual([1, 5])
    // 20 bins over [1, 5]: the two filled bins are centered at 1.1 and 4.9
    expect(marks.H?.map(({ color }) => color)).toEqual(
      [1.1, 4.9].map((val) => step_color(ramp, (val - 1) / 4)),
    )
  })

  test(`markers group by palette step; a series color wins; all-NaN color data has no ramp`, () => {
    const config = { color_scale: `interpolateViridis` as const }
    const { marks, ramp } = tile_plot_marks(
      {
        Li: { x: [0, 1, 2], y: [0, 1, 2], color_values: [0, 0.01, 10] },
        Na: { x: [0], y: [0], color_values: [5], color: `red` },
      },
      config,
    )
    expect(ramp?.color_scale.value_range).toEqual([0, 10])
    // 0 and 0.01 round to the same of 64 palette steps, so share one path
    expect(marks.Li).toEqual([
      { kind: `markers`, d: `M0 1000h0M500 500h0`, color: step_color(ramp, 0) },
      { kind: `markers`, d: `M1000 0h0`, color: step_color(ramp, 1) },
    ])
    expect(marks.Na).toEqual([{ kind: `markers`, d: `M0 1000h0`, color: `red` }])
    // interleaved colors: each color's pen continues from that color's previous dot, and a
    // nearby dot moves relative to it when that is shorter (m10 -5 vs M10 995)
    const mixed = tile_plot_marks(
      { Li: { x: [0, 0.5, 0.005], y: [0, 1, 0.005], color_values: [0, 10, 0] } },
      config,
    )
    expect(mixed.marks.Li?.map(({ d }) => d)).toEqual([`M0 1000h0m10 -5h0`, `M1000 0h0`])
    // ±Inf color data counts as missing (a clamped scale would pin it to an end color):
    // its marker and both adjacent segments keep the series color
    const inf = tile_plot_marks(
      { Li: { x: [0, 1, 2], y: [0, 1, 2], color_values: [0, Infinity, 10] } },
      { ...config, mode: `line+markers` },
    )
    expect(inf.marks.Li?.map(({ kind, color }) => [kind, color])).toEqual([
      [`line`, undefined],
      [`markers`, step_color(inf.ramp, 0)],
      [`markers`, undefined],
      [`markers`, step_color(inf.ramp, 1)],
    ])
    // histograms with nothing to draw get no scale, so no color bar explaining nothing
    const empty_hists = tile_plot_marks({ H: { values: [] }, He: { values: [NaN] } }, config)
    expect([empty_hists.ramp, empty_hists.marks]).toEqual([null, {}])
    const no_data = tile_plot_marks({ Li: { x: [0], y: [0], color_values: [NaN] } }, config)
    expect(no_data.ramp).toBeNull()
    expect(no_data.marks.Li).toEqual([{ kind: `markers`, d: `M500 500h0` }])
  })

  test(`line segments take the palette step of their ends' mean scale position`, () => {
    // the 3rd point is followed by a gap; the lone 5th point has no segment, so it shows as a
    // dot in its own color rather than disappearing
    const lines = tile_plot_marks(
      {
        Li: { x: [0, 1, 2, 3, 4], y: [0, 1, 2, NaN, 4], color_values: [0, 4, 8, 9, 10] },
        Na: { x: [0, 2, 4], y: [0, 4, 0], color_values: [0, 5, 10], color: `red` },
      },
      { color_scale: `interpolateViridis`, mode: `line` },
    )
    expect(lines.marks.Li).toEqual([
      { kind: `line`, d: `M0 1000L250 750`, color: step_color(lines.ramp, 0.2) },
      { kind: `line`, d: `M250 750L500 500`, color: step_color(lines.ramp, 0.6) },
      { kind: `markers`, d: `M1000 0h0`, color: step_color(lines.ramp, 1) },
    ])
    // one color: consecutive segments continue one polyline
    expect(lines.marks.Na).toEqual([
      { kind: `line`, d: `M0 1000L500 0l500 1000`, color: `red` },
    ])
    // on a log scale 1 -> 100 meets midway at 10 (position 0.5), not at their mean 50.5
    const log = tile_plot_marks(
      { Li: { x: [0, 1], y: [0, 1], color_values: [1, 100] } },
      { color_scale: { type: `log`, scheme: `interpolateViridis` }, mode: `line` },
    )
    expect(log.marks.Li?.[0].color).toBe(step_color(log.ramp, 0.5))
    // a log scale can't map values <= 0: their markers and bars keep the series color
    const log_scale = { type: `log`, scheme: `interpolateViridis` } as const
    const log_markers = tile_plot_marks(
      { Li: { x: [0, 1], y: [0, 1], color_values: [-1, 100] } },
      { color_scale: log_scale },
    )
    expect(log_markers.marks.Li?.map(({ color }) => color)).toEqual([
      undefined,
      step_color(log_markers.ramp, 1),
    ])
    const log_bars = tile_plot_marks(
      { H: { values: [-1.5, 1.5] } },
      { bins: 2, color_scale: log_scale },
    )
    expect(log_bars.marks.H?.[0].color).toBeUndefined()
  })

  // dumbbells: the anchor tick spans the lanes (inset a tenth of a lane), lane idx of n at
  // y = (idx + 0.5) / n draws a line from the anchor to its value's dot; all on the shared x
  test(`dumbbells: anchor tick, one lane per value, shared x range, lane colors`, () => {
    const plots = {
      Fe: { anchor: 50, values: [20, 80] },
      Cu: { anchor: 30, values: [null, 100] },
      Zn: { anchor: 150, values: [-40, 60] }, // anchor and a value past x_range: clamped
      Ga: { anchor: null, values: [1, 2] }, // no anchor: nothing to draw
    }
    const lane_colors = [`red`, `blue`]
    const { marks, axes, ramp, lanes, labels } = tile_plot_marks(plots, {
      x_range: [0, 100],
      lane_colors,
    })
    // lane idx takes lane_colors[idx] in every tile; the anchor keeps the series color
    expect(marks).toEqual({
      Fe: [
        { kind: `anchor`, d: `M500 50l0 900` },
        { kind: `line`, d: `M500 250l-300 0`, color: `red` },
        { kind: `line`, d: `M500 750l300 0`, color: `blue` },
        { kind: `markers`, d: `M200 250h0`, color: `red` },
        { kind: `markers`, d: `M800 750h0`, color: `blue` },
      ],
      // the null lane stays empty but keeps its place
      Cu: [
        { kind: `anchor`, d: `M300 50l0 900` },
        { kind: `line`, d: `M300 750l700 0`, color: `blue` },
        { kind: `markers`, d: `M1000 750h0`, color: `blue` },
      ],
      // off-range ends sit on the box edge with outward chevrons (arms of 40) for dots: the
      // anchor's at both tick ends, -40 -> the left edge
      Zn: [
        { kind: `anchor`, d: `M1000 50l0 900` },
        { kind: `line`, d: `M1000 250L0 250`, color: `red` },
        { kind: `line`, d: `M1000 750l-400 0`, color: `blue` },
        { kind: `markers`, d: `M600 750h0`, color: `blue` },
        { kind: `clipped`, d: `M960 10L1000 50L960 90M960 910L1000 950L960 990` },
        { kind: `clipped`, d: `M40 210L0 250L40 290`, color: `red` },
      ],
    })
    const lane_axes = { x: [0, 100], y: [0, 2], log_y: false }
    expect(axes).toEqual({ Fe: lane_axes, Cu: lane_axes, Zn: lane_axes })
    expect(ramp).toBeNull()
    expect(lanes).toEqual({ count: 2, colors: lane_colors })
    // the off-range value is labelled at its chevron tip in its lane's color (not the anchor)
    expect(labels).toEqual({ Zn: [{ x: 0, y: 250, arm: 40, text: `−40`, color: `red` }] })
    // unset range ends span every tile's anchors and values: [-40, 150] here
    const auto = tile_plot_marks(plots)
    expect(auto.axes.Zn?.x).toEqual([-40, 150])
    // one lane: the tick spans 100-900, the lane sits at mid height. 150 -> (150-20)/130
    expect(tile_plot_marks({ Zn: { anchor: 150, values: [20] } }).marks.Zn).toEqual([
      { kind: `anchor`, d: `M1000 100l0 800` },
      { kind: `line`, d: `M1000 500L0 500` },
      { kind: `markers`, d: `M0 500h0` },
    ])
  })

  // relative: x is value - anchor, so a ±20 error on a 1000-scale anchor spans a fifth of the
  // tile, not 1/50 as on an absolute [0, 1000] axis; the auto range is symmetric (anchor
  // mid-tile) and an explicit one is in difference units
  test(`relative dumbbells: anchor ticks mid-tile, lines span value - anchor`, () => {
    const plots = {
      Fe: { anchor: 1000, values: [1020, 900] },
      Cu: { anchor: 10, values: [5, null] },
    }
    const { marks, axes } = tile_plot_marks(plots, { relative: true })
    expect(axes.Fe?.x).toEqual([-100, 100])
    expect(marks.Fe).toEqual([
      { kind: `anchor`, d: `M500 50l0 900` },
      { kind: `line`, d: `M500 250l100 0M500 750L0 750` },
      { kind: `markers`, d: `M600 250h0M0 750h0` },
    ])
    expect(marks.Cu?.[0]).toEqual({ kind: `anchor`, d: `M500 50l0 900` })
    // explicit difference range: -100 clamps to the left edge with a chevron
    const clipped = tile_plot_marks(plots, { relative: true, x_range: [-50, 50] }).marks.Fe
    expect(clipped?.at(-1)).toEqual({ kind: `clipped`, d: `M40 710L0 750L40 790` })
    expect(clipped?.find(({ kind }) => kind === `markers`)?.d).toBe(`M700 250h0`)
    // off-range on both sides: each label shows the signed difference, not the value
    const both = tile_plot_marks(plots, { relative: true, x_range: [-10, 10] })
    expect(both.marks.Fe?.at(-1)?.d).toBe(`M960 210L1000 250L960 290M40 710L0 750L40 790`)
    expect(both.labels).toEqual({
      Fe: [
        { x: 1000, y: 250, arm: 40, text: `+20` },
        { x: 0, y: 750, arm: 40, text: `−100` },
      ],
    })
  })

  // the anchor (uncolored), then each lane's value and signed difference, named by labels or
  // lane number and colored by its lane color
  test.each<[string, Parameters<typeof dumbbell_lines>, string[]]>([
    [
      `labelled, colored lanes`,
      [
        { anchor: 1811, values: [1825.2, 2036, null] },
        { labels: [`A`, `B`, `C`], colors: [`red`, `blue`, `green`] },
      ],
      [`Reference: 1.81k`, `red A: 1.83k (+14.2)`, `blue B: 2.04k (+225)`, `green C: n/a`],
    ],
    [
      `unlabelled lanes, float_fmt`,
      [{ anchor: 10, values: [7.5] }, { float_fmt: `.2f` }],
      [`Reference: 10.00`, `Lane 1: 7.50 (−2.50)`],
    ],
    [`no anchor`, [{ anchor: null, values: [3] }], [`Reference: n/a`, `Lane 1: 3`]],
    [`a histogram`, [{ values: [1, 2] }], []],
    [`no plot`, [undefined], []],
  ])(`dumbbell_lines: %s`, (_name, args, expected) => {
    const lines = dumbbell_lines(...args).map(
      ({ name, text, color }) => `${color ? `${color} ` : ``}${name}: ${text}`,
    )
    expect(lines).toEqual(expected)
  })

  const bell = { anchor: 1, values: [1] }
  test.each<[string, Args, string]>([
    [`neither shape`, [{ Fe: { y: [1] } as never }], `tile_plots.Fe: each series needs`],
    [
      `both shapes`,
      [{ Fe: { values: [1], x: [1], y: [1] } }],
      `got {"values":[1],"x":[1],"y":[1]}`,
    ],
    [`a non-symbol key`, [{ fe: { values: [1] } }], `keys must be element symbols, got fe`],
    [
      `fractional bins`,
      [{ Fe: { values: [1] } }, { bins: 0.4 }],
      `integer in [1, 1000], got 0.4`,
    ],
    [
      `histograms and x/y plots in one table`,
      [{ H: { values: [1] }, Li: [{ x: [0], y: [0] }] }],
      `use one kind per table`,
    ],
    [`more bins than grid columns`, [{ Fe: { values: [1] } }, { bins: 1001 }], `got 1001`],
    [
      `counts without an explicit x_range`,
      [{ Fe: { counts: [1, 2] } }, { bins: 2, x_range: [0, null] }],
      `need tile_plot_config.x_range [lo, hi]`,
    ],
    [
      `counts not matching bins`,
      [{ Fe: { counts: [1, 2] } }, { bins: 3, x_range: [0, 1] }],
      `counts must have tile_plot_config.bins=3 entries, got 2`,
    ],
    ...(
      [
        [`negative`, -2],
        [`infinite`, Infinity],
        [`NaN`, NaN],
        [`null`, null],
      ] as const
    ).map(([name, bad]): [string, Args, string] => [
      `${name} counts`,
      [{ Fe: { counts: [1, bad] as never } }, { bins: 2, x_range: [0, 1] }],
      `counts must be finite and non-negative, got counts[1] = ${String(bad)}`,
    ]),
    [
      `x/y next to counts`,
      [{ Fe: { x: [1], y: [1], counts: [1] } }],
      `each series needs { values }, { counts }, { x, y } or { anchor, values }`,
    ],
    [
      `both values and counts`,
      [{ Fe: { values: [1], counts: [1] } }],
      `each series needs { values }, { counts }, { x, y } or { anchor, values }`,
    ],
    [`null series in a list`, [{ Fe: [null] as never }], `got null`],
    [`x/y length mismatch`, [{ Fe: { x: [1, 2], y: [1] } }], `lengths differ (2,1,0)`],
    [`collapsed range`, [{ Fe: { values: [1] } }, { x_range: [2, 2] }], `lo < hi, got [2, 2]`],
    [
      `dumbbell lane counts differing across tiles`,
      [{ Fe: { anchor: 1, values: [1, 2] }, Cu: { anchor: 1, values: [1] } }],
      `tile_plots.Cu: dumbbell values must be arrays of one length (>= 1) in every tile, got [1] where others have 2`,
    ],
    [`empty dumbbell values`, [{ Fe: { anchor: 1, values: [] } }], `got []`],
    [`non-array dumbbell values`, [{ Fe: { anchor: 1, values: 5 as never } }], `got 5`],
    [`string dumbbell values`, [{ Fe: { anchor: 1, values: `ab` as never } }], `got "ab"`],
    [
      `a string anchor`,
      [{ Fe: { anchor: `1` as never, values: [1] } }],
      `tile_plots.Fe: anchor must be a number or null, got "1"`,
    ],
    [
      `two dumbbell series in a tile`,
      [{ Fe: [bell, bell] }],
      `Fe: one dumbbell series per tile`,
    ],
    [
      `lane_colors not one per lane`,
      [{ Fe: { anchor: 1, values: [1, 2] } }, { lane_colors: [`red`] }],
      `lane_colors needs one color per lane (2), got 1`,
    ],
    // an empty array is set, not unset like [null, null]: wrong length for any lane count
    [
      `empty lane_colors on dumbbells`,
      [{ Fe: { anchor: 1, values: [1, 2] } }, { lane_colors: [] }],
      `lane_colors needs one color per lane (2), got 0`,
    ],
    [
      `empty lane_colors on histograms`,
      [{ Fe: { values: [1] } }, { lane_colors: [] }],
      `lane_colors applies only to dumbbell tile plots, not histogram`,
    ],
    [
      `per-series dumbbell colors`,
      [{ Fe: { anchor: 1, values: [1], colors: [`red`] } as never }],
      `each series needs`,
    ],
    [
      `dumbbells next to histograms`,
      [{ Fe: { anchor: 1, values: [1] }, Cu: { values: [1] } }],
      `mixes histogram { values } and dumbbell { anchor, values } series`,
    ],
    [
      `a color scale for x/y plots without color_values`,
      [{ Fe: { x: [1], y: [1] } }, { color_scale: `interpolateViridis` }],
      `color_scale colors x/y tile plots by color_values, but no series has any`,
    ],
    [
      `an anchor beside x/y keys`,
      [{ Fe: { anchor: 1, values: [1], x: [1], y: [1] } }],
      `each series needs { values }, { counts }, { x, y } or { anchor, values }`,
    ],
    [
      `a non-numeric range end`,
      [{ Fe: { values: [1] } }, { x_range: [`0` as never, 3] }],
      `finite numbers`,
    ],
    [
      `partial range past the data`,
      [{ Fe: { values: [1] } }, { x_range: [5, null] }],
      `[5, 1.5]`,
    ],
  ])(`throws on %s`, (_name, args, message) => {
    expect(() => tile_plot_marks(...args)).toThrow(message)
  })

  // Every option against every plot kind: one meant for other kinds throws instead of being
  // silently ignored. Without data (a heatmap-only table) there is nothing for options to
  // change, and false booleans are their defaults.
  const kind_plots = {
    histogram: { Fe: { values: [1, 2] } },
    'x/y': { Fe: { x: [1, 2], y: [1, 2], color_values: [1, 2] } },
    dumbbell: { Fe: { anchor: 1, values: [1, 2] } },
    heat: {},
  }
  const all_kinds = Object.keys(kind_plots)
  test.each(
    (
      [
        [{ bins: 5 }, [`histogram`]],
        [{ log_y: true }, [`histogram`]],
        [{ mode: `line` }, [`x/y`]],
        [{ y_range: [0, 3] }, [`x/y`]],
        [{ color_scale: `interpolateViridis` }, [`histogram`, `x/y`]],
        [{ lane_colors: [`red`, `blue`] }, [`dumbbell`]],
        [{ relative: true }, [`dumbbell`]],
        [{ color: `red` }, all_kinds],
        [{ x_range: [0, 3] }, all_kinds],
        // false and an all-null range ([null, null]: fit the data) count as unset
        [{ log_y: false, relative: false, y_range: [null, null] }, all_kinds],
        // so does null (Python None), e.g. null bins mean the default 20
        ...(
          [
            `bins`,
            `mode`,
            `log_y`,
            `y_range`,
            `color_scale`,
            `lane_colors`,
            `relative`,
          ] as const
        ).map((name): [Args[1], string[]] => [{ [name]: null }, all_kinds]),
      ] satisfies [Args[1], string[]][]
    ).flatMap(([config, valid_kinds]) =>
      Object.entries(kind_plots).map(([kind, plots]) => {
        const option = Object.keys(config ?? {})[0]
        const message = valid_kinds.includes(kind) || kind === `heat` ? null : option
        return [kind, JSON.stringify(config), plots, config, message, valid_kinds] as const
      }),
    ),
  )(`%s tile plots with %s`, (kind, _config, plots, config, option, valid_kinds) => {
    const run = () => tile_plot_marks(plots, config)
    if (option === null) expect(run).not.toThrow()
    else
      expect(run).toThrow(
        `tile_plot_config.${option} applies only to ${valid_kinds.join(` and `)} tile plots, not ${kind}`,
      )
  })
})

// the Python package validates tile_props and tile plot bins against hand-kept copies
test(`Python periodic_table.py constants match the component`, () => {
  const py_source = readFileSync(
    `extensions/python/matterviz/widgets/periodic_table.py`,
    `utf8`,
  )
  const svelte_source = readFileSync(`src/lib/periodic-table/PeriodicTable.svelte`, `utf8`)
  const quoted = (quote: string, block = ``) =>
    [...block.matchAll(new RegExp(`${quote}(\\w+)${quote}`, `g`))]
      .map(([, key]) => key)
      .toSorted()
  const py_table_props = /_TABLE_TILE_PROPS = frozenset\((?<body>[\s\S]*?)\)\)/.exec(py_source)
    ?.groups?.body
  const omitted = /tile_props\?: Omit<[\s\S]*?>,(?<body>[\s\S]*?)>/.exec(svelte_source)?.groups
    ?.body
  expect(quoted(`"`, py_table_props)).toEqual(quoted(`\``, omitted))
  expect(quoted(`\``, omitted)).toContain(`badge`) // guards the regexes against empty matches
  expect(Number(/_TILE_PLOT_GRID = (?<grid>\d+)/.exec(py_source)?.groups?.grid)).toBe(
    TILE_PLOT_GRID,
  )
})
