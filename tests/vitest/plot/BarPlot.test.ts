import { format_num } from 'svelte-widgets/format'
import BarPlot from '#lib/plot/bar/BarPlot.svelte'
import SpacegroupBarPlot from '#lib/plot/bar/SpacegroupBarPlot.svelte'
import StructureBarPlot from '#lib/plot/bar/StructureBarPlot.svelte'
import { plot_color } from '#lib/colors/index.ts'
import type { BarHandlerProps, BarSeries } from '#lib/plot/index.ts'
import { type ComponentProps, createRawSnippet, flushSync, tick } from 'svelte'
import { SvelteMap } from 'svelte/reactivity'
import { point_in_rect, rects_overlap } from '#lib/plot/core/layout.ts'
import { DEFAULT_FONT_SPEC } from '#lib/plot/core/text-metrics.ts'
import { measure_text_width } from '#lib/plot/core/tick-layout.ts'
import { set_download_handler } from 'svelte-widgets/browser'
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import {
  clip_rect,
  expect_tooltip_paint,
  fire,
  pin_cycle,
  inside_clip_path,
  keydown,
  mock_text_measurement,
  mount_sized,
  mouse,
  click_export,
  drag,
  one_tab_stop,
  pattern_id_of,
  plot_svg,
  query,
  roving_tabindexes,
  svg_mark_driver,
  with_measured_text,
  mock_legend_box,
} from '../setup.ts'
import { init_moyo_for_tests, make_rocksalt } from '../test-fixtures.ts'

const basic: BarSeries = {
  x: [1, 2, 3, 4, 5],
  y: [10, 20, 15, 25, 18],
  label: `Test Series`,
  color: `steelblue`,
}

// Screen rects of square-cornered (`M x,y h w v h`) bars
const bar_rects = (root: ParentNode) =>
  [...root.querySelectorAll(`.bar-series path[role="button"]`)].map((path) => {
    const path_data = path.getAttribute(`d`) ?? ``
    const match = /^M(?<x>[\d.-]+),(?<y>[\d.-]+)h(?<w>[\d.-]+)v(?<h>[\d.-]+)/.exec(path_data)
    if (!match) throw new Error(`unexpected square bar path: ${path_data}`)
    const [coord_x, coord_y, width, height] = match.slice(1).map(Number)
    return {
      x: Math.min(coord_x, coord_x + width),
      y: Math.min(coord_y, coord_y + height),
      width: Math.abs(width),
      height: Math.abs(height),
    }
  })

// SpacegroupBarPlot count annotations as row + x extent, at its 6.4 px estimated glyph width
const count_label_boxes = (plot: HTMLElement, centered: boolean) =>
  [...plot.querySelectorAll(`.crystal-system-overlays text[font-size="12"]`)].map((text) => {
    const [x_pos, label_width] = [
      Number(text.getAttribute(`x`)),
      (text.textContent?.trim().length ?? 0) * 6.4,
    ]
    const left = x_pos - (centered ? label_width / 2 : 0)
    return { row: text.getAttribute(`y`), left, right: left + label_width }
  })

const mount_sized_bar_plot = (
  props: Partial<ComponentProps<typeof BarPlot>>,
  size: { width?: number; height?: number } = {},
): Promise<HTMLElement> => mount_sized(BarPlot, props, { selector: `.bar-plot`, ...size })

describe(`BarPlot`, () => {
  test.each([`vertical`, `horizontal`] as const)(
    `space-group bars aggregate symbols and numbers in %s orientation`,
    async (orientation) => {
      const plot = await mount_sized(
        SpacegroupBarPlot,
        { data: [225, `Fm-3m`, 2, 0, 231], orientation },
        { selector: `.bar-plot` },
      )
      expect(
        [...plot.querySelectorAll(`.bar-series path[role="button"]`)].map((bar) =>
          bar.getAttribute(`aria-label`),
        ),
      ).toStrictEqual([`bar 1 of triclinic: 1`, `bar 1 of cubic: 2`])
      expect(plot.querySelectorAll(`.crystal-system-overlays rect`)).toHaveLength(7)
      // a band narrower than a line hides its name, else it would overlap a neighbour's:
      // triclinic's 2 spacegroups always, monoclinic's 13 on the shorter horizontal axis
      const system_names = [
        ...plot.querySelectorAll(`.crystal-system-overlays text[font-size="14"]`),
      ].map((text) => text.textContent?.trim())
      expect(system_names).toStrictEqual([
        ...(orientation === `vertical` ? [`monoclinic`] : []),
        `orthorhombic`,
        `tetragonal`,
        `trigonal`,
        `hexagonal`,
        `cubic`,
      ])
      // the spacegroup numbers go on the category axis, the counts on the value axis
      const [sg_side, count_side] = orientation === `vertical` ? [`x`, `y`] : [`y`, `x`]
      expect(plot.querySelector(`.${sg_side}-axis .axis-label`)?.textContent).toContain(
        `International Spacegroup Number`,
      )
      expect(plot.querySelector(`.${count_side}-axis .axis-label`)?.textContent).toContain(
        `Counts`,
      )
      // horizontal count labels sit in the right padding, which must fit the widest
      const labels = count_label_boxes(plot, orientation === `vertical`)
      expect(labels).toHaveLength(7)
      for (const { left, right } of labels)
        expect([left >= 0, right <= 400]).toStrictEqual([true, true])
    },
  )

  const spacegroup_bar_labels = (plot: HTMLElement) =>
    [...plot.querySelectorAll(`.bar-series path[role="button"]`)].map((bar) =>
      bar.getAttribute(`aria-label`),
    )
  // symbols and numeric keys merge, unparsable keys and zero counts add no bars, and the
  // unparsable ones are named (the first five) rather than dropped silently
  test.each([
    [
      { 225: 3, 'Fm-3m': 2, 2: 4, 999: 7, '62.5': 1, 62: 0 },
      [`bar 1 of triclinic: 4`, `bar 1 of cubic: 5`],
      `Unrecognized space groups: "999", "62.5"`,
    ],
    [
      [`a`, `b`, `c`, `d`, `e`, `f`, `g`, `a`, 225],
      [`bar 1 of cubic: 1`],
      `Unrecognized space groups: "a", "b", "c", "d", "e" and 2 more`,
    ],
  ])(`space-group bars and notice for data %j`, async (data, bar_labels, notice) => {
    const plot = await mount_sized(SpacegroupBarPlot, { data }, { selector: `.bar-plot` })
    expect(spacegroup_bar_labels(plot)).toStrictEqual(bar_labels)
    expect(query(document.body, `.status-message.error`).textContent?.trim()).toBe(notice)
  })

  // Space groups of `structures` come from moyo in the browser, counted with `data` once all
  // land (aria-busy until then, so static exports wait); structures moyo can't take are named
  test(`space-group bars count structures analyzed in the browser`, async () => {
    await init_moyo_for_tests()
    const slab = make_rocksalt()
    slab.lattice = { ...slab.lattice, pbc: [true, true, false] }
    const plot = await mount_sized(
      SpacegroupBarPlot,
      {
        data: [225, 2],
        structures: { NaCl: make_rocksalt(), CsCl: make_rocksalt(4.1, `Cs`, `Cl`), slab },
      },
      { selector: `.bar-plot` },
    )
    const root = plot.parentElement
    expect(root?.getAttribute(`aria-busy`)).toBe(`true`)
    await vi.waitFor(() => expect(root?.getAttribute(`aria-busy`)).toBe(`false`))
    await tick()
    expect(spacegroup_bar_labels(plot)).toStrictEqual([
      `bar 1 of triclinic: 1`,
      `bar 1 of cubic: 3`,
    ])
    expect(query(document.body, `.status-message.error`).textContent).toContain(
      `slab: space groups need a structure periodic along a, b and c`,
    )
  })

  test.each([-1, 1.5, Number.NaN])(`space-group count %s throws`, async (count) => {
    await expect(
      mount_sized(SpacegroupBarPlot, { data: { 225: count } }, { selector: `.bar-plot` }),
    ).rejects.toThrow(`count must be a non-negative integer, got ${count}`)
  })

  // Count annotations stack into rows by their rendered x: the auto-padded frame scale
  // and the edge clamp, not the default-padding estimate (labels then overlapped)
  test.each([
    [200, [1, 1, 1, 1, 1, 1, 1]],
    [200, [123456, 1, 1, 1, 1, 22, 123456]],
    [250, [1, 1, 1, 1, 1, 1, 1]],
    [350, [123456, 1, 1, 1, 1, 22, 123456]],
    [600, [1, 123456, 1, 1, 1, 123456, 1]],
  ])(
    `count labels never overlap within a row at width %i, counts %j`,
    async (width, counts) => {
      const data = [1, 3, 16, 75, 143, 168, 195].flatMap((sg, idx) =>
        Array(counts[idx]).fill(sg),
      )
      const plot = await mount_sized(
        SpacegroupBarPlot,
        { data },
        { selector: `.bar-plot`, width },
      )
      const labels = count_label_boxes(plot, true)
      expect(labels.length).toBeGreaterThan(4)
      for (const [idx, { row, left, right }] of labels.entries()) {
        for (const other of labels.slice(idx + 1))
          if (row === other.row) expect(right <= other.left || other.right <= left).toBe(true)
      }
    },
  )

  // aria-labels are read aloud: a summed 0.1 + 0.2 reads as 0.3, in the value axis' format,
  // an unlabeled series is named as in the legend and CSV export, an HTML label by its text
  test.each([
    [`vertical`, {}, undefined, `Series 1: 0.3`],
    [`vertical`, { y_axis: { format: `.0%` } }, `E<sub>F</sub>`, `EF: 30%`],
    [`horizontal`, { x_axis: { format: `.0%` } }, undefined, `Series 1: 30%`],
  ] as const)(
    `%s aria-label formats bar values with %j`,
    async (orientation, axes, label, named_value) => {
      const plot = await mount_sized_bar_plot({
        series: [{ x: [1], y: [0.1 + 0.2], label }],
        orientation,
        ...axes,
      })
      expect(query(plot, `.bar-series path`).getAttribute(`aria-label`)).toBe(
        `bar 1 of ${named_value}`,
      )
    },
  )

  // uncolored series cycle the plot palette like Histogram's, a lone one keeps the bar color
  test.each([
    [`one series`, [{ x: [1], y: [1] }], [`bar`]],
    [
      `two series`,
      [
        { x: [1], y: [1] },
        { x: [2], y: [2] },
      ],
      [plot_color(0), plot_color(1)],
    ],
    [
      `explicit color wins`,
      [
        { x: [1], y: [1], color: `red` },
        { x: [2], y: [2] },
      ],
      [`red`, plot_color(1)],
    ],
  ])(`series fill colors: %s`, async (_name, series, expected) => {
    const plot = await mount_sized_bar_plot({ series, bar: { color: `bar` } })
    const fills = [...plot.querySelectorAll(`.bar-series path[role="button"]`)].map((bar) =>
      bar.getAttribute(`fill`),
    )
    expect(fills).toStrictEqual(expected)
    // legend swatches show the same colors as the bars
    const swatches = [...plot.querySelectorAll(`.legend-item path[fill]`)].map((path) =>
      path.getAttribute(`fill`),
    )
    if (series.length > 1) expect(swatches).toStrictEqual(expected)
  })

  test.each([`vertical`, `horizontal`] as const)(
    `only mounts bars crossing the %s viewport and keeps source indices`,
    async (orientation) => {
      const on_bar_click = vi.fn()
      const category_axis = { range: [40, 50] as [number, number] }
      const plot = await mount_sized_bar_plot({
        series: [{ x: Array.from({ length: 2000 }, (_, idx) => idx), y: Array(2000).fill(5) }],
        orientation,
        on_bar_click,
        ...(orientation === `vertical`
          ? { x_axis: category_axis }
          : { y_axis: category_axis }),
      })
      const paths = [...plot.querySelectorAll(`.bar-series path`)]
      expect(paths).toHaveLength(11)
      expect(paths[0].getAttribute(`aria-label`)).toContain(`bar 41 `)
      paths[0].dispatchEvent(mouse(`click`))
      expect(on_bar_click).toHaveBeenCalledWith(
        expect.objectContaining({ bar_idx: 40, x: 40, y: 5, event: expect.any(MouseEvent) }),
      )
      expect(on_bar_click.mock.calls[0][0].color).toBe(paths[0].getAttribute(`fill`))
      expect(paths.map((path) => path.getAttribute(`tabindex`))).toStrictEqual(
        one_tab_stop(11),
      )
    },
  )

  // the bars' own tab stop is covered for every chart in cartesian-frame.test.svelte.ts
  test(`line points are reachable by Tab exactly once`, async () => {
    const series: BarSeries[] = [{ ...basic, render_mode: `line` }]
    const plot = await mount_sized_bar_plot({ series, on_point_click: () => {} })
    expect(roving_tabindexes(plot)).toStrictEqual(one_tab_stop(basic.x.length))
  })

  // Focus is the keyboard's hover, so leaving the chart is the keyboard's mouseleave.
  // Arrowing between marks must not clear it, though - that is sliding along, not leaving.
  test(`focus opens the tooltip, only leaving the chart closes it, arrows move the tab stop`, async () => {
    const on_bar_hover = vi.fn()
    const plot = await mount_sized_bar_plot({ series: [basic], on_bar_hover })
    const bars = [...plot.querySelectorAll<SVGPathElement>(`[data-roving-key]`)]

    await fire(bars[0], new FocusEvent(`focusin`, { bubbles: true }))
    expect(on_bar_hover).toHaveBeenCalledOnce()

    // Focus moving to a sibling mark keeps the hover
    bars[0].dispatchEvent(
      new FocusEvent(`focusout`, { bubbles: true, relatedTarget: bars[1] }),
    )
    await tick()
    expect(on_bar_hover).not.toHaveBeenLastCalledWith(null)

    // Focus leaving the chart clears it
    bars[1].dispatchEvent(
      new FocusEvent(`focusout`, { bubbles: true, relatedTarget: document.body }),
    )
    await tick()
    expect(on_bar_hover).toHaveBeenLastCalledWith(null)

    bars[0].focus()
    await fire(bars[0], keydown(`ArrowRight`))
    expect(bars.slice(0, 2).map((bar) => bar.getAttribute(`tabindex`))).toStrictEqual([
      `-1`,
      `0`,
    ])
  })

  const shown = {
    series: [basic],
    primary_axis: { label: `Angle` },
    value_axis: { label: `Count` },
    subject: `angles`,
  }
  // StructureBarPlot wires bar hover for on_sites_hover only when bar_sites maps bars to
  // sites; without it on_sites_hover can never fire and a caller's on_bar_hover passes through
  test.each([true, false])(
    `StructureBarPlot reports hovered bar sites only with bar_sites=%s`,
    async (with_sites) => {
      const on_sites_hover = vi.fn()
      const on_bar_hover = vi.fn<(info: { bar_idx: number } | null) => void>()
      const plot = await mount_sized(
        StructureBarPlot,
        {
          plot: () => ({ ...shown, ...(with_sites && { bar_sites: () => [] }) }),
          on_sites_hover,
          on_bar_hover,
        },
        { selector: `.bar-plot` },
      )
      const bar = query(plot, `.bar-series path[role="button"]`)
      bar.dispatchEvent(mouse(`mousemove`))
      await fire(bar, mouse(`mouseleave`))
      // the caller sees the hover and the leave (BarPlot reports leaving the bar and the plot)
      const hovered = on_bar_hover.mock.calls.map(([info]) => info?.bar_idx ?? null)
      expect([hovered[0], hovered.at(-1)]).toStrictEqual([0, null])
      expect(on_sites_hover.mock.calls).toStrictEqual(with_sites ? [[[]], [null]] : [])
    },
  )

  // its value-axis zero line is a default the caller's display settings override (the
  // anywidget display trait reaches it this way)
  test.each([
    [`default`, undefined, 1],
    [`caller hides it`, { y_zero_line: false }, 0],
  ] as const)(`StructureBarPlot zero line: %s`, async (_name, display, n_lines) => {
    const plot = await mount_sized(
      StructureBarPlot,
      { plot: () => shown, display },
      { selector: `.bar-plot` },
    )
    expect(plot.querySelectorAll(`.zero-line`)).toHaveLength(n_lines)
  })

  // Bars and line-series markers alike; on_bar_click/on_point_click would claim the click.
  // Bars have no hover look, markers keep theirs while pinned.
  test.each([
    [`bars`, basic, `.bar-series path[role="button"]`, {}, null],
    [
      `line markers`,
      { ...basic, render_mode: `line`, markers: `line+points` },
      `[data-bar-idx]`,
      { hover: `mouseover`, leave: `mouseout` },
      `.marker.is-hovered`,
    ],
  ] as const)(
    `%s: a click or Enter pins the tooltip; it again, empty space or Escape unpin`,
    async (_label, series, selector, events, lit_selector) => {
      const plot = await mount_sized_bar_plot({ series: [series] })
      const marks = [...plot.querySelectorAll(selector)]
      const driver = svg_mark_driver(marks, plot_svg(plot), events)
      const lit = lit_selector
        ? (idx: 0 | 1) => marks[idx].querySelector(lit_selector) !== null
        : undefined
      expect(await pin_cycle(driver, { keyboard: true, lit })).toMatch(/x: 1\s*y: 10/)
    },
  )

  test.each([
    { name: `empty data`, series: [], expected_series: 0, expected_bars: 0 },
    {
      name: `all-negative values`,
      series: [{ x: [1, 2, 3, 4], y: [-10, -20, -15, -25] }],
      expected_series: 1,
      expected_bars: 4,
    },
    {
      name: `hidden series`,
      series: [
        basic,
        { ...basic, color: `orangered`, visible: false },
        { ...basic, color: `green` },
      ],
      expected_series: 2,
      expected_bars: 10,
    },
    {
      name: `horizontal grouped mode`,
      series: [basic, { ...basic, color: `orangered` }],
      props: { orientation: `horizontal`, mode: `grouped` },
      expected_series: 2,
      expected_bars: 10,
    },
    {
      name: `bar and line series side by side`,
      series: [basic, { x: [1, 2, 3, 4, 5], y: [12, 18, 20, 22, 16], render_mode: `line` }],
      props: { mode: `stacked` },
      expected_series: 1,
      expected_bars: 5,
      expected_lines: 1,
    },
  ] satisfies {
    name: string
    series: BarSeries[]
    props?: Partial<ComponentProps<typeof BarPlot>>
    expected_series: number
    expected_bars: number
    expected_lines?: number
  }[])(
    `renders $name`,
    async ({ series, props, expected_series, expected_bars, expected_lines = 0 }) => {
      const plot = await mount_sized_bar_plot({ series, ...props })
      expect(plot.querySelectorAll(`.bar-series`)).toHaveLength(expected_series)
      expect(plot.querySelectorAll(`path[role="button"]`)).toHaveLength(expected_bars)
      expect(plot.querySelectorAll(`.line-series`)).toHaveLength(expected_lines)
    },
  )

  test.each([`vertical`, `horizontal`] as const)(
    `omits zero-valued bars in %s orientation`,
    async (orientation) => {
      const plot = await mount_sized_bar_plot({
        series: [{ x: [1, 2, 3], y: [-5, 0, 5] }],
        orientation,
      })
      expect(plot.querySelectorAll(`path[role="button"]`)).toHaveLength(2)
    },
  )

  // A centred label on the first bar spilled onto the y-axis tick labels (XRD peak labels)
  test(`shifts an edge bar's wide label inside the plot area`, async () => {
    const label_x = async (text: string) => {
      const plot = await mount_sized_bar_plot({
        series: [{ x: [1, 2, 3, 4, 5, 6, 7, 8], y: [9, 1, 1, 1, 1, 1, 1, 1], labels: [text] }],
      })
      const clip_x = Number(plot.querySelector(`clipPath rect`)?.getAttribute(`x`))
      return [Number(plot.querySelector(`.bar-label`)?.getAttribute(`x`)), clip_x]
    }
    const long_label = `a long peak label at 20.07°`
    const [long_x, clip_x] = await label_x(long_label)
    // the centred label's left edge stays right of the plot's left edge (the y tick labels)
    const half_width =
      measure_text_width(long_label, { ...DEFAULT_FONT_SPEC, font_size: 11 }) / 2
    expect(long_x - half_width).toBeGreaterThanOrEqual(clip_x - 1e-9)
    // a one-character label still sits centred on its bar
    expect(long_x).toBeGreaterThan((await label_x(`a`))[0])
  })

  // Start-anchored past the bar's end, the longest horizontal bar's label ran off the plot
  test(`keeps the longest horizontal bar's label inside the plot area`, async () => {
    const label = `a long label for the longest bar`
    const plot = await mount_sized_bar_plot({
      series: [{ x: [1, 2, 3], y: [1, 2, 9], labels: [``, ``, label] }],
      orientation: `horizontal`,
    })
    const clip = plot.querySelector(`clipPath rect`)
    const clip_right = Number(clip?.getAttribute(`x`)) + Number(clip?.getAttribute(`width`))
    const label_x = Number(plot.querySelector(`.bar-label`)?.getAttribute(`x`))
    const width = measure_text_width(label, { ...DEFAULT_FONT_SPEC, font_size: 11 })
    expect(label_x + width).toBeLessThanOrEqual(clip_right + 1e-9)
  })

  // plain-http pages have no crypto.randomUUID, which made every plot throw on mount
  test(`mounts with unique clip and pattern ids without crypto.randomUUID`, async () => {
    vi.stubGlobal(`crypto`, {})
    onTestFinished(() => void vi.unstubAllGlobals())
    const ids: (string | undefined)[] = []
    for (const _ of [1, 2]) {
      const plot = await mount_sized_bar_plot({ series: [{ x: [1], y: [5] }] })
      ids.push(plot.querySelector(`clipPath`)?.id)
    }
    expect(ids[0]).toMatch(/^chart-clip-c\d+$/)
    expect(ids[0]).not.toBe(ids[1])
  })

  test(`rotates vertical bar labels outward`, async () => {
    const plot = await mount_sized_bar_plot({
      series: [{ x: [1], y: [5], labels: [`Material 1`] }],
      bar: { label_rotation: 90, border_radius: 0 },
    })
    const label = plot.querySelector(`.bar-label`)
    expect(label).not.toBeNull()
    expect(label?.getAttribute(`text-anchor`)).toBe(`end`)
    expect(label?.getAttribute(`transform`)).toBe(
      `rotate(90, ${label?.getAttribute(`x`)}, ${label?.getAttribute(`y`)})`,
    )
    // centred over its bar (a square-cornered bar's path: M<x>,<y>h<width>...)
    const bar_d = plot.querySelector(`path[role="button"]`)?.getAttribute(`d`) ?? ``
    const { left, width } =
      /^M(?<left>[-\d.]+),[-\d.]+h(?<width>[-\d.]+)v/.exec(bar_d)?.groups ?? {}
    expect(Number(label?.getAttribute(`x`))).toBeCloseTo(Number(left) + Number(width) / 2, 9)
    expect(inside_clip_path(label)).toBe(false)
    expect(plot.querySelector(`path[role="button"]`)?.getAttribute(`clip-path`)).toMatch(
      /^url\(#chart-clip-/,
    )
  })

  // explicit and partial display overrides are covered by display.test.svelte.ts
  test.each([
    [`value-axis zero line by default`, [1.1, 1.4, 3.4], `y`, `vertical`],
    [`value-axis zero when horizontal`, [-1.1, 1.4, 3.4], `x`, `horizontal`],
  ] as const)(`categorical bars render the %s`, async (_name, coord_y, axis, orientation) => {
    const plot = await mount_sized_bar_plot({
      series: [{ x: [`Si`, `GaAs`, `GaN`], y: [...coord_y] }],
      orientation,
    })
    const lines = plot.querySelectorAll(`.zero-line`)
    expect(lines).toHaveLength(1)
    expect(lines[0].getAttribute(`${axis}1`)).toBe(lines[0].getAttribute(`${axis}2`))
  })

  // integer positions (sample indices) and heights (counts) tick by whole units on whichever
  // axis holds them, not by fractional steps between bars; a zero line across positions only
  // shows where they run both sides of zero (signed x), not at the first bar. A tick count
  // still rounds onto integers; caller positions and steps win.
  const heights = [4.2, 5.1, 4.8]
  // oxfmt-ignore
  test.each<[string, Partial<ComponentProps<typeof BarPlot>>, `x` | `x2` | `y`, string[], number]>([
    [`sample indices`, { series: [{ x: [0, 1, 2], y: heights }] }, `x`, [`0`, `1`, `2`], 1],
    // past a few slots, the generated integer ticks (d3's step 1 here) label the gaps too
    [`sparse integers`, { series: [{ x: [0, 5, 10], y: heights }] }, `x`, [`0`, `1`, `2`, `3`, `4`, `5`, `6`, `7`, `8`, `9`, `10`], 1],
    [`signed integers`, { series: [{ x: [-1, 0, 1], y: heights }] }, `x`, [`−1`, `0`, `1`], 2],
    [`fractional positions keep fractional ticks`, { series: [{ x: [0, 0.5, 1], y: heights }] }, `x`, [`−0.2`, `0`, `0.2`, `0.4`, `0.6`, `0.8`, `1`, `1.2`], 1],
    [`caller tick array wins`, { series: [{ x: [0, 1, 2], y: heights }], x_axis: { ticks: [0, 2] } }, `x`, [`0`, `2`], 1],
    [`caller tick count rounds onto integers`, { series: [{ x: [0, 1, 2], y: heights }], x_axis: { ticks: 20 } }, `x`, [`0`, `1`, `2`], 1],
    [`caller tick step wins`, { series: [{ x: [0, 1, 2], y: heights }], x_axis: { ticks: -0.5 } }, `x`, [`0`, `0.5`, `1`, `1.5`, `2`], 1],
    [`horizontal bars`, { series: [{ x: [0, 1, 2], y: heights }], orientation: `horizontal` }, `y`, [`0`, `1`, `2`], 1],
    [`grouped bars on x2`, { series: [{ x: [0, 1, 2], y: heights }, { x: [0, 1, 2], y: [1, 2, 3], x_axis: `x2` }], mode: `grouped` }, `x2`, [`0`, `1`, `2`], 1],
    [`stacked bars on x2`, { series: [{ x: [0, 1, 2], y: heights, x_axis: `x2` }, { x: [0, 1, 2], y: [1, 2, 3], x_axis: `x2` }], mode: `stacked` }, `x2`, [`0`, `1`, `2`], 1],
    [`integer heights`, { series: [{ x: [0, 1, 2], y: [1, 2, 1] }] }, `y`, [`0`, `1`, `2`], 1],
    [`integer heights, horizontal`, { series: [{ x: [0, 1, 2], y: [1, 2, 1] }], orientation: `horizontal` }, `x`, [`0`, `1`, `2`], 1],
    [`fractional heights`, { series: [{ x: [0, 1, 2], y: [0.5, 1, 1.5] }] }, `y`, [`0`, `0.2`, `0.4`, `0.6`, `0.8`, `1`, `1.2`, `1.4`], 1],
  ])(`integer bar axes: %s`, async (_name, props, axis, labels, n_zero_lines) => {
    const plot = await mount_sized_bar_plot(props)
    const tick_labels = [...plot.querySelectorAll(`g.${axis}-axis g.tick text`)].map((node) =>
      node.textContent?.trim(),
    )
    expect(tick_labels).toStrictEqual(labels)
    expect(plot.querySelectorAll(`.zero-line`)).toHaveLength(n_zero_lines)
  })

  test.each([`vertical`, `horizontal`] as const)(
    `rounds corners on the free end of %s bars`,
    async (orientation) => {
      const plot = await mount_sized_bar_plot({
        series: [{ x: [1, 2], y: [-10, 10] }],
        orientation,
        bar: { border_radius: 4 },
      })
      // The rounded end is where the first arc lands: compare it against the path's
      // start point along the value axis to tell which end got the corners.
      const start_re = /^M(?<x>-?[\d.]+),(?<y>-?[\d.]+)/
      const arc_re = /A[\d.]+,[\d.]+ 0 0 [01] (?<x>-?[\d.]+),(?<y>-?[\d.]+)/
      const rounded_beyond_start = (path: Element) => {
        const path_str = path.getAttribute(`d`) ?? ``
        const start = start_re.exec(path_str)?.groups
        const arc = arc_re.exec(path_str)?.groups
        if (!start || !arc) throw new Error(`unexpected bar path ${path_str}`)
        const key = orientation === `vertical` ? `y` : `x`
        return Number(arc[key]) > Number(start[key])
      }
      const [neg_bar, pos_bar] = plot.querySelectorAll(`path[role="button"]`)
      // vertical: negative bar rounds at the bottom (larger y), positive at the top
      // horizontal: negative bar rounds on the left (smaller x), positive on the right
      expect(rounded_beyond_start(neg_bar)).toBe(orientation === `vertical`)
      expect(rounded_beyond_start(pos_bar)).toBe(orientation === `horizontal`)
    },
  )

  test.each([`vertical`, `horizontal`] as const)(
    `%s stacks round only their outermost bar`,
    async (orientation) => {
      const plot = await mount_sized_bar_plot({
        // the middle series tops the stack at x=2, where the last one has no extent
        series: [
          { x: [1, 2], y: [5, 5] },
          { x: [1, 2], y: [5, 5] },
          { x: [1, 2], y: [5, 0] },
        ],
        mode: `stacked`,
        orientation,
        bar: { border_radius: 4 },
      })
      const rounded = [...plot.querySelectorAll(`.bar-series`)].map((group) =>
        [...group.querySelectorAll(`path[role="button"]`)].map((path) =>
          (path.getAttribute(`d`) ?? ``).includes(`A`),
        ),
      )
      expect(rounded).toStrictEqual([[false, false], [false, true], [true]])
    },
  )

  // all-non-finite x2 categories are covered for every chart in cartesian-frame.test.svelte.ts
  test.each([
    [`vertical`, `unpaired coordinates`, { x: [1, NaN], y: [NaN, 2] }],
    [`horizontal`, `invalid values`, { x: [1, 2], y: [NaN, Infinity] }],
  ] as const)(
    `does not render a %s x2 axis without a finite point (%s)`,
    async (orientation, _desc, invalid_coords) => {
      const plot = await mount_sized_bar_plot({
        orientation,
        series: [
          { ...basic, x_axis: `x` },
          { x: [...invalid_coords.x], y: [...invalid_coords.y], x_axis: `x2` },
        ],
      })
      expect(plot.querySelector(`g.x2-axis`)).toBeNull()
      for (const path of plot.querySelectorAll(`path[role="button"]`)) {
        expect(path.getAttribute(`d`)).not.toContain(`NaN`)
      }
    },
  )

  test(`line markers preserve zero-valued inputs and fractional range edges`, async () => {
    // zero is a valid color/size value (e.g. the minimum of a gradient), not a missing one
    const on_point_hover = vi.fn()
    const on_point_click = vi.fn()
    const plot = await mount_sized_bar_plot({
      series: [
        {
          ...basic,
          render_mode: `line`,
          markers: `line+points`,
          color_values: [0, 0.25, 0.5, 0.75, 1],
          size_values: [0, 5, 10, 15, 20],
        },
      ],
      x_axis: { range: [1, 5] },
      y_axis: { range: [10, 25] },
      padding: { l: 0.2, r: 64.4, t: 15.1, b: 40.9 },
      on_point_hover,
      on_point_click,
    })
    const line_series = plot.querySelector(`.line-series`)
    expect(line_series?.getAttribute(`clip-path`)).toBeNull()
    expect(line_series?.querySelector(`polyline`)?.getAttribute(`clip-path`)).toMatch(
      /^url\(#.+\)$/,
    )
    const markers = [...plot.querySelectorAll(`.line-points .marker`)]
    expect(markers).toHaveLength(5)
    expect(markers.every((marker) => !marker.getAttribute(`d`)?.includes(`NaN`))).toBe(true)
    expect(markers.every((marker) => marker.closest(`[clip-path]`) === null)).toBe(true)
    // the focusable marker groups name themselves to screen readers, like the bars do
    const focusable = [...plot.querySelectorAll(`.line-points [tabindex]`)]
    expect(focusable.map((point) => point.getAttribute(`aria-label`))).toStrictEqual(
      Array.from(basic.y, (value, idx) => `point ${idx + 1} of Test Series: ${value}`),
    )
    expect(focusable.every((point) => point.getAttribute(`role`) === `button`)).toBe(true)
    markers[0].dispatchEvent(mouse(`mouseover`))
    markers[0].dispatchEvent(mouse(`click`))
    expect(on_point_hover).toHaveBeenCalledOnce()
    expect(on_point_click).toHaveBeenCalledOnce()
    // Moving between markers keeps the hover; leaving the marker group clears it
    markers[0].dispatchEvent(mouse(`mouseout`, { relatedTarget: markers[1] }))
    expect(on_point_hover).toHaveBeenCalledOnce()
    markers[0].dispatchEvent(mouse(`mouseout`, { relatedTarget: document.body }))
    expect(on_point_hover).toHaveBeenLastCalledWith(null)
  })

  // NaN colour/size values are missing like null: d3 scales map NaN to undefined, which
  // painted the marker and legend swatch black at the default radius
  // the global `line` style (here its dash) is the fallback for series without their own
  test(`line markers and legend keep the series style for NaN color/size values`, async () => {
    const values = [NaN, 1, 2, 3, 4]
    const line = { render_mode: `line`, markers: `line+points` } as const
    const plot = await mount_sized_bar_plot({
      series: [{ ...basic, ...line, color_values: values, size_values: values }],
      show_legend: true,
      line: { dash: `4,2` },
    })
    const marker = query(plot, `.line-points .marker`)
    expect(marker.getAttribute(`fill`)).toContain(`steelblue`)
    expect(marker.getAttribute(`d`)).toMatch(/^M4,0A4,4/) // the default radius
    expect(query(plot, `.line-series polyline`).getAttribute(`stroke-dasharray`)).toBe(`4,2`)
    const swatch = query(plot, `.legend-marker`).innerHTML
    expect(swatch).toContain(`steelblue`)
    expect(swatch).toMatch(/stroke-dasharray="4,2"/)
  })

  test(`markerless line series emit point callbacks, with no hit target when no vertex is in range`, async () => {
    const [on_point_hover, on_point_click] = [vi.fn(), vi.fn()]
    const mount_line = (x: number[], y: number[]) =>
      mount_sized_bar_plot({
        series: [{ x, y, render_mode: `line`, markers: `line` }],
        x_axis: { range: [0, 1] },
        y_axis: { range: [0, 1] },
        on_point_hover,
        on_point_click,
      })
    const plot = await mount_line([-0.01, 1], [1, 0])
    const hit_target = plot.querySelector(`.line-series polyline[stroke="transparent"]`)
    const { x: clientX, y: clientY } = clip_rect(plot)
    const edge_event = { bubbles: true, clientX, clientY }
    expect(hit_target).toBeInstanceOf(SVGPolylineElement)
    hit_target?.dispatchEvent(new MouseEvent(`mousemove`, edge_event))
    hit_target?.dispatchEvent(new MouseEvent(`click`, edge_event))
    for (const callback of [on_point_hover, on_point_click]) {
      expect(callback).toHaveBeenCalledOnce()
      expect(callback.mock.calls[0][0]).toMatchObject({ series_idx: 0, point: { data_x: 1 } })
    }
    hit_target?.dispatchEvent(mouse(`mouseleave`))
    expect(on_point_hover).toHaveBeenLastCalledWith(null)
    // a segment crossing the view with both vertices outside it draws, but has no hit target
    const out_of_range = await mount_line([-1, 2], [0.5, 0.5])
    const visible_line = `.line-series polyline:not([stroke="transparent"])`
    expect(out_of_range.querySelector(visible_line)).not.toBeNull()
    expect(
      out_of_range.querySelector(`.line-series polyline[stroke="transparent"]`),
    ).toBeNull()
  })

  test(`stacked mode keys offsets by x value for misaligned series grids`, async () => {
    // offsets accumulated per array index would stack B's x=4 bar on A's x=3 total
    const plot = await mount_sized_bar_plot({
      series: [
        { x: [1, 2, 3], y: [10, 20, 30] },
        { x: [2, 3, 4], y: [5, 5, 5] },
      ],
      mode: `stacked`,
      bar: { border_radius: 0 }, // square corners -> parseable `M x,y h w v h` paths
    })
    const [a_rects, b_rects] = [...plot.querySelectorAll(`.bar-series`)].map((group) =>
      bar_rects(group).map(({ y: top, height }) => ({ top, bottom: top + height })),
    )
    expect([a_rects.length, b_rects.length]).toStrictEqual([3, 3])
    // B bars at x=2,3 sit on top of A bars at x=2,3 (B bottom == A top)
    expect(b_rects[0].bottom).toBeCloseTo(a_rects[1].top, 4)
    expect(b_rects[1].bottom).toBeCloseTo(a_rects[2].top, 4)
    // B bar at x=4 has no A bar below it -> starts at baseline 0 (same bottom as A bars)
    expect(b_rects[2].bottom).toBeCloseTo(a_rects[0].bottom, 4)
  })

  test.each([`vertical`, `horizontal`] as const)(
    `%s bars on a log value axis grow from the plot edge and skip zero bars`,
    async (orientation) => {
      // base 0 maps to an infinite pixel on a log scale, and a zero bar must not drag the
      // auto range down to 1e-9
      const vertical = orientation === `vertical`
      const plot = await mount_sized_bar_plot({
        series: [{ x: [1, 2, 3, 4], y: [0, 10, 100, 1000], label: `A` }],
        orientation,
        [vertical ? `y_axis` : `x_axis`]: { scale_type: `log` },
        bar: { border_radius: 0 },
        padding: { l: 50, r: 20, t: 20, b: 40 },
      })
      const rects = bar_rects(plot)
      expect(rects).toHaveLength(3)
      expect(rects.every((rect) => Object.values(rect).every(Number.isFinite))).toBe(true)
      // bars start at the value-axis edge (bottom or left plot border) and are strictly ordered
      const edge = vertical ? 300 - 40 : 50
      for (const rect of rects) {
        expect(vertical ? rect.y + rect.height : rect.x).toBeCloseTo(edge, 6)
      }
      const extents = rects.map((rect) => (vertical ? rect.height : rect.width))
      // the auto range is [10, 1000]: the 10 bar sits on the edge (1px floor), 100 is exactly
      // halfway up the two decades and 1000 spans the whole chart
      expect(extents[0]).toBe(1)
      expect(extents[2]).toBeCloseTo(vertical ? 300 - 40 - 20 : 400 - 50 - 20, 6)
      expect(extents[2]).toBeCloseTo(2 * extents[1], 6)
      const value_ticks = [
        ...plot.querySelectorAll(`g.${vertical ? `y` : `x`}-axis .tick text`),
      ]
        .map((node) => Number(node.textContent?.replace(`k`, `000`)))
        .filter(Number.isFinite)
      expect(Math.min(...value_ticks)).toBeGreaterThanOrEqual(10)
    },
  )

  // anchors must follow the group slot and stack base, and floor the value axis on log ones
  const grouped = [0, 1, 2].map((idx) => ({ x: [1, 2], y: [5 + idx, 20], label: `S${idx}` }))
  // oxfmt-ignore
  test.each<[string, Partial<ComponentProps<typeof BarPlot>>]>([
    [`grouped vertical bars`, { series: grouped, mode: `grouped` }],
    [`grouped horizontal bars`, { series: grouped, mode: `grouped`, orientation: `horizontal` }],
    [`stacked bars`, { series: grouped, mode: `stacked` }],
    [`a negative bar on a log value axis`, { series: [{ x: [1, 2], y: [-5, 100] }], y_axis: { scale_type: `log` } }],
    [`a log category axis`, { series: [{ x: [1.9, 4], y: [10, 20] }], x_axis: { scale_type: `log`, range: [2, 5] } }],
  ])(`tooltip anchors at the hovered bar's tip for %s`, async (_name, props) => {
    const plot = await mount_sized_bar_plot(
      { bar: { border_radius: 0 }, padding: { l: 50, r: 20, t: 20, b: 80 }, ...props },
      { width: 800, height: 400 },
    )
    const series_groups = plot.querySelectorAll(`.bar-series`)
    expect(series_groups.length).toBeGreaterThan(0)
    // each series' first bar leaves the 140x50 fallback tooltip room to sit at anchor + offset
    for (const group of series_groups) {
      const [{ x: rect_x, y: rect_y, width, height }] = bar_rects(group)
      await fire(query(group, `path[role="button"]`), mouse(`mousemove`))
      const { left, top } = query(plot, `.plot-tooltip`).style
      const [anchor_x, anchor_y] =
        props.orientation === `horizontal`
          ? [rect_x + width, rect_y + height / 2]
          : [rect_x + width / 2, rect_y]
      // anchor + the tooltip's { x: 10, y: 5 } offset
      expect(Number(left.replace(`px`, ``))).toBeCloseTo(anchor_x + 10, 6)
      expect(Number(top.replace(`px`, ``))).toBeCloseTo(anchor_y + 5, 6)
    }
  })

  // the tooltip must not be a snapshot: it tracks new data under a resting pointer, and
  // closes (telling the host) once its bar is gone or hidden, which fires no pointer event
  test.each([
    [`series removed`, [grouped[0]]],
    [`bar removed`, [grouped[0], { ...grouped[1], x: [1], y: [6] }]],
    [`series hidden`, [grouped[0], { ...grouped[1], visible: false }]],
    // NaN anchored the tooltip at NaN, which threw on invalid geometry; 0 draws no bar
    [`NaN`, [grouped[0], { ...grouped[1], y: [6, NaN] }]],
    [`0`, [grouped[0], { ...grouped[1], y: [6, 0] }]],
  ])(
    `a resting hover follows replaced data and closes once its bar is %s`,
    async (_, gone) => {
      const [s0, s1] = grouped
      const on_bar_hover = vi.fn()
      // a reactive getter lets this plain .ts test replace the series under the resting pointer
      const current = new SvelteMap<string, BarSeries[]>([[`series`, [s0, s1]]])
      const plot = await mount_sized_bar_plot({
        get series() {
          return current.get(`series`)
        },
        on_bar_hover,
      })
      const tooltip_after = (series: BarSeries[]) => {
        current.set(`series`, series)
        flushSync()
        return plot.querySelector(`.plot-tooltip`)?.textContent ?? null
      }
      // S1's second bar
      const bars = plot.querySelectorAll(`[data-series-idx="1"] path[role="button"]`)
      await fire(bars[1], mouse(`mousemove`))
      // the default tooltip ends with the bar's own metadata, read once per update
      let reads = 0
      const metadata = [{ site: `Fe1` }, {}]
      Object.defineProperty(metadata, 1, { get: () => (reads++, { site: `O2`, n_atoms: 4 }) })
      expect(tooltip_after([s0, { ...s1, y: [6, 37], color: `#67acdf`, metadata }])).toMatch(
        /y: 37\s*site: O2\s*n_atoms: 4/,
      )
      expect_tooltip_paint(query(plot, `.plot-tooltip`), `#67acdf`)
      expect(reads).toBe(1)
      expect(on_bar_hover).toHaveBeenCalledOnce()
      expect(tooltip_after(gone)).toBeNull()
      expect(on_bar_hover).toHaveBeenCalledTimes(2)
      expect(on_bar_hover).toHaveBeenLastCalledWith(null)
    },
  )

  test(`a pinned line point closes when its series switches to bars`, async () => {
    const data = { ...basic, y: [0, 10, 20, 30, 40] }
    const current = new SvelteMap<string, BarSeries[]>([
      [`series`, [{ ...data, render_mode: `line`, markers: `line+points` }]],
    ])
    const plot = await mount_sized_bar_plot({
      get series() {
        return current.get(`series`)
      },
    })
    const marker = query(plot, `.line-points .marker`)
    await fire(marker, mouse(`mouseover`))
    await fire(marker, mouse(`click`))
    await fire(marker, mouse(`mouseout`, { relatedTarget: document.body }))
    expect(query(plot, `.plot-tooltip`).textContent).toContain(`y: 0`)
    current.set(`series`, [data])
    flushSync()
    expect(plot.querySelector(`.plot-tooltip`)).toBeNull()
  })

  // the export holds the data as the caller gave it: category names (not their indices), no
  // hidden series, no zero rows for categories a series lacks. export_formats narrows the
  // pane and on_export takes over saving.
  test.each([
    [`default`, {}, [`PNG`, `WebP`, `JPEG`, `SVG`, `CSV`, `JSON`]],
    [`csv only + on_export`, { export_formats: [`csv`] as const }, [`CSV`]],
  ])(`CSV export lists the caller's visible series (%s)`, async (desc, props, offered) => {
    const save = vi.fn()
    onTestFinished(set_download_handler(save))
    const on_export = desc === `default` ? undefined : vi.fn()
    const plot = await mount_sized_bar_plot({
      series: [
        // asymmetric errors export as resolved lower/upper magnitude columns
        { x: [`A`, `B`], y: [1, 2], label: `kept`, y_error: { lower: [0.5, 1], upper: 0.2 } },
        { x: [`C`], y: [3], label: `hidden`, visible: false },
        { x: [`B`], y: [4] },
      ],
      x_axis: { label: `Category` },
      ...props,
      on_export,
    })
    expect(await click_export(`CSV`, plot)).toStrictEqual(offered)
    const handler = on_export ?? save
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce())
    const csv = on_export ? on_export.mock.calls[0][1].data : save.mock.calls[0][0]
    expect(String(csv).split(/\r?\n/)).toStrictEqual([
      `series,x,y,y_error_lower,y_error_upper`,
      `kept,A,1,0.5,0.2`,
      `kept,B,2,1,0.2`,
      `Series 3,B,4,,`,
    ])
    if (on_export) {
      expect(save).not.toHaveBeenCalled()
      expect(on_export.mock.calls[0][0]).toBe(`csv`)
      expect(on_export.mock.calls[0][1].filename).toBe(`category.csv`)
      return
    }
    expect(save.mock.calls[0][1]).toBe(`category.csv`)
    // JSON holds the same rows as records, empty cells left out
    save.mockClear()
    await click_export(`JSON`, plot)
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
    expect(save.mock.calls[0][1]).toBe(`category.json`)
    expect(JSON.parse(save.mock.calls[0][0])).toStrictEqual([
      { series: `kept`, x: `A`, y: 1, y_error_lower: 0.5, y_error_upper: 0.2 },
      { series: `kept`, x: `B`, y: 2, y_error_lower: 1, y_error_upper: 0.2 },
      { series: `Series 3`, x: `B`, y: 4 },
    ])
  })

  // Each error bar sits centred on its bar's (group-offset) slot, symmetric about the bar's
  // tip: the cumulative value for stacked segments, the far end from the base for negatives
  test.each([
    [`grouped`, `vertical`],
    [`stacked`, `vertical`],
    [`overlay`, `vertical`],
    [`grouped`, `horizontal`],
    [`stacked`, `horizontal`],
  ] as const)(`y_error bars sit on the bar tips (%s, %s)`, async (mode, orientation) => {
    const vertical = orientation === `vertical`
    const series: BarSeries[] = [
      { x: [`a`, `b`, `c`], y: [3, -2, 5], y_error: 0.5, label: `one` },
      { x: [`a`, `b`, `c`], y: [2, -4, 1], y_error: [1, 0.25, 0.75], label: `two` },
    ]
    const bar = { opacity: 1, border_radius: 0 }
    const plot = await mount_sized_bar_plot({ series, mode, orientation, bar })
    const rects = bar_rects(plot)
    const error_paths = [...plot.querySelectorAll(`.bar-series path.error-bars`)]
    expect(error_paths).toHaveLength(2)
    // error_bar_path's stem: M across,lo V hi (vertical) or M lo,across H hi; caps run across
    const stem_letter = vertical ? `V` : `H`
    const stems = error_paths.flatMap((path) =>
      [
        ...(path.getAttribute(`d`) ?? ``).matchAll(
          /M(?<first>[\d.-]+),(?<second>[\d.-]+)(?<dir>[VH])(?<end>[\d.-]+)/g,
        ),
      ]
        .map((match) => match.slice(1))
        .filter(([, , letter]) => letter === stem_letter),
    )
    expect(stems).toHaveLength(6)
    const ys = series.flatMap((srs) => [...srs.y])
    const clip = clip_rect(plot)
    const [lo, hi] = vertical ? [clip.y, clip.y + clip.height] : [clip.x, clip.x + clip.width]
    for (const [rect_idx, rect] of rects.entries()) {
      const [first, second, , end] = stems[rect_idx].map(Number)
      const [across, start] = vertical ? [first, second] : [second, first]
      const center = vertical ? rect.x + rect.width / 2 : rect.y + rect.height / 2
      // the tip is the edge away from the base: up/right for positive values
      const [neg_tip, pos_tip] = vertical
        ? [rect.y + rect.height, rect.y]
        : [rect.x, rect.x + rect.width]
      expect(across).toBeCloseTo(center, 9)
      expect((start + end) / 2).toBeCloseTo(ys[rect_idx] > 0 ? pos_tip : neg_tip, 9)
      // the auto range takes in the topmost error end: no stem pokes out of the plot
      for (const px of [start, end]) {
        expect(px).toBeGreaterThanOrEqual(lo - 1e-9)
        expect(px).toBeLessThanOrEqual(hi + 1e-9)
      }
    }
  })

  // hover_config.shared: one tooltip lists every series' mark at the hovered category in
  // series order, bars and line points alike, each keyed by its own color and anchored where
  // drawn. Not a series without a mark there (none, a zero bar, hidden) or with numeric
  // positions on the other axis. Handlers get them as `shared`; a selection's items don't.
  test.each([
    [
      `vertical`,
      `x`,
      `x: 1 Bars A: 10 ± 0.5 Line: 5 Off by an ulp: 6 Line at 0: 0`,
      [0, 1, 6, 7],
    ],
    // horizontal bars share y whatever their value axis
    [
      `horizontal`,
      `y`,
      `y: 1 Bars A: 10 ± 0.5 Line: 5 Other axis: 4 Off by an ulp: 6 Line at 0: 0`,
      [0, 1, 5, 6, 7],
    ],
  ] as const)(
    `shared hover of %s bars lists every series at the hovered category`,
    async (orientation, axis, text, listed) => {
      const [on_bar_hover, on_select] = [vi.fn(), vi.fn()]
      const plot = await mount_sized_bar_plot({
        series: [
          { x: [1, 2], y: [10, 20], label: `Bars <i>A</i>`, y_error: 0.5, color: `red` },
          {
            x: [1, 2],
            y: [5, 15],
            label: `Line`,
            render_mode: `line`,
            color: `green`,
            point_style: { fill: `purple` },
          },
          { x: [2], y: [7], label: `Elsewhere` },
          { x: [1], y: [0], label: `Empty` },
          { x: [1], y: [3], label: `Hidden`, visible: false },
          { x: [1], y: [4], label: `Other axis`, x_axis: `x2`, color: `blue` },
          { x: [2, 0.9 + 0.1 - 1e-16], y: [9, 6], label: `Off by an ulp`, color: `gray` },
          { x: [1], y: [0], label: `Line at 0`, render_mode: `line` },
        ],
        orientation,
        mode: `grouped`,
        hover_config: { shared: true },
        on_bar_hover,
        on_select,
      })
      const bar = query(plot, `path[role="button"]`, SVGPathElement)
      await fire(bar, mouse(`mousemove`))
      expect(
        plot.querySelector(`.plot-tooltip`)?.textContent?.replaceAll(/\s+/g, ` `).trim(),
      ).toBe(text)
      expect(plot.querySelector(`.plot-tooltip i`)?.textContent).toBe(`A`)
      const hovered: BarHandlerProps = on_bar_hover.mock.lastCall?.[0]
      const points = hovered.shared?.points ?? []
      expect(hovered.shared?.axis).toBe(axis)
      expect(points.map((hit) => hit.series_idx)).toStrictEqual(listed)
      expect(points.map((hit) => hit.color).slice(0, 2)).toStrictEqual([`red`, `purple`])
      expect(points.some((hit) => `shared` in hit)).toBe(false)
      // grouped bars sit side by side in their category's slot, the line point at its middle,
      // each with its value's end along the value axis
      const [cat, val] = axis === `x` ? ([`cx`, `cy`] as const) : ([`cy`, `cx`] as const)
      const [bars, line_point, last] = [points[0], points[1], points.at(-2)]
      const last_cat = last?.[cat] ?? NaN
      expect((bars[cat] - line_point[cat]) * (last_cat - line_point[cat])).toBeLessThan(0)
      // 10 is twice as far from 0 as 5 along the value axis
      const zero = 2 * line_point[val] - bars[val]
      expect(Math.abs(bars[val] - zero)).toBeGreaterThan(10)
      expect(Math.abs((last?.[val] ?? NaN) - zero) / Math.abs(bars[val] - zero)).toBeCloseTo(
        0.6,
        9,
      )
      expect(hovered[cat]).toBe(bars[cat])
      // Alt+drag over the whole plot selects bars, each on its own
      await drag(plot_svg(plot), { button: 0, altKey: true }, [60, 40], [380, 260])
      const { items } = on_select.mock.lastCall?.[0] ?? {}
      expect(items.length).toBeGreaterThan(3)
      expect(items.some((item: BarHandlerProps) => `shared` in item)).toBe(false)
    },
  )

  // named categories share their slots across x and x2, so a shared hover reads both
  test(`shared hover of named categories lists series on either x axis`, async () => {
    const plot = await mount_sized_bar_plot({
      series: [
        { x: [`a`, `b`], y: [1, 2], label: `Lower` },
        { x: [`a`, `b`], y: [3, 4], label: `Upper`, x_axis: `x2` },
      ],
      hover_config: { shared: true },
    })
    await fire(query(plot, `path[role="button"]`, SVGPathElement), mouse(`mousemove`))
    const tooltip = query(plot, `.plot-tooltip`)
    expect(tooltip.textContent?.replaceAll(/\s+/g, ` `).trim()).toBe(`x: a Lower: 1 Upper: 3`)
    // neutral, not in the hovered bar's color
    expect(tooltip.style.backgroundColor).toBe(``)
  })

  test(`default tooltip names the hovered series; a tooltip snippet replaces it`, async () => {
    const hovered_text = async (selector: string, props = {}) => {
      const plot = await mount_sized_bar_plot({
        series: [
          { x: [1, 2], y: [10, 20], label: `Group A`, color: `red` },
          { x: [1, 2], y: [5, 15], label: `Group B`, color: `blue` },
        ],
        y_axis: { label: `Count` },
        ...props,
      })
      await fire(query(plot, `path[role="button"]`, SVGPathElement), mouse(`mousemove`))
      return plot.querySelector(selector)?.textContent ?? ``
    }
    const text = await hovered_text(`.plot-tooltip`)
    expect(text).toContain(`Group A`)
    expect(text).toContain(`Count`)
    expect(text).not.toContain(`±`)
    // the value axis shows its y_error: ± σ, or +upper / −lower
    for (const [y_error, orientation, expected] of [
      [0.5, `vertical`, `Count: 10 ± 0.5`],
      [{ upper: [2], lower: [1] }, `vertical`, `Count: 10 +2 / −1`],
      [0.5, `horizontal`, `x: 10 ± 0.5`],
    ] as const) {
      const series = [{ x: [1], y: [10], y_error }]
      expect(await hovered_text(`.plot-tooltip`, { series, orientation })).toContain(expected)
    }
    // a time axis formats its value as a date but the error as a span (not a 1970 date)
    const day = 86_400_000
    const time_text = await hovered_text(`.plot-tooltip`, {
      series: [{ x: [1], y: [Date.UTC(2024, 5, 15)], y_error: day }],
      y_axis: { label: `Count`, format: `%Y` },
    })
    expect(time_text).toContain(`2024 ± ${format_num(day)}`)
    expect(time_text).not.toContain(`1970`)
    const tooltip = createRawSnippet<[BarHandlerProps]>((data) => ({
      render: () => `<div class="custom-tooltip">x: ${data().x}, y: ${data().y}</div>`,
    }))
    expect(await hovered_text(`.custom-tooltip`, { tooltip })).toBe(`x: 1, y: 10`)
  })

  describe(`categorical bar charts`, () => {
    const cat_series: BarSeries[] = [
      { x: [`A`, `B`, `C`], y: [10, 20, 30], label: `S1`, color: `blue` },
      { x: [`B`, `C`, `D`], y: [5, 15, 25], label: `S2`, color: `red` },
    ]

    // alignment itself is covered by normalize_categorical in bar-data.test.ts
    test(`renders misaligned categories stacked`, async () => {
      const plot = await mount_sized_bar_plot({ series: cat_series, mode: `stacked` })
      expect(plot.querySelectorAll(`.bar-series`)).toHaveLength(2)
      expect(plot.querySelectorAll(`path[role="button"]`)).toHaveLength(6)
    })

    // Every category renders a bar; the measured thinning strategy only removes crowded ticks.
    test.each([
      { desc: `few categories keep every tick`, n_cats: 3, min_ticks: 3, max_ticks: 3 },
      { desc: `many categories thin the ticks`, n_cats: 30, min_ticks: 2, max_ticks: 14 },
    ])(
      `single categorical series renders every bar ($desc)`,
      async ({ n_cats, min_ticks, max_ticks }) => {
        const cats = Array.from({ length: n_cats }, (_cat, idx) => `cat${idx}`)
        const plot = await with_measured_text(() =>
          mount_sized_bar_plot({
            series: [{ x: cats, y: cats.map((_cat, idx) => idx + 1), color: `blue` }],
            x_axis: { tick_label: { auto_layout: { strategies: [`thin`] } } },
          }),
        )
        expect(plot.querySelectorAll(`path[role="button"]`)).toHaveLength(n_cats)
        const tick_count = plot.querySelectorAll(`g.x-axis g.tick`).length
        expect(tick_count).toBeGreaterThanOrEqual(min_ticks)
        expect(tick_count).toBeLessThanOrEqual(max_ticks)
      },
    )

    // x2 gets category ticks and honours a pinned x range; panned-out ticks are culled
    test.each([
      { x_axis: {}, labels: [`A`, `B`, `C`, `D`] },
      { x_axis: { range: [0.5, 2.5] as [number, number] }, labels: [`B`, `C`] },
    ])(
      `categorical x2 series share the slots and labels of x (x_axis=$x_axis)`,
      async ({ x_axis, labels }) => {
        const series = { x: [`A`, `B`, `C`, `D`], y: [1, 2, 3, 4] }
        const plot = await mount_sized_bar_plot({
          series: [series, { ...series, x_axis: `x2` }],
          x_axis,
          bar: { border_radius: 0 },
        })
        const [x_centers, x2_centers] = [...plot.querySelectorAll(`.bar-series`)].map(
          (group) => bar_rects(group).map(({ x: rect_x, width }) => rect_x + width / 2),
        )
        expect(x_centers).toHaveLength(4)
        expect(x2_centers).toStrictEqual(x_centers)
        for (const axis of [`x`, `x2`]) {
          const ticks = plot.querySelectorAll(`g.${axis}-axis g.tick text`)
          expect([...ticks].map((node) => node.textContent?.trim())).toStrictEqual(labels)
        }
      },
    )

    // a hidden x2 takes no padding: categorical x must not measure category ticks for it
    test(`categorical x without x2 series reserves no top padding`, async () => {
      const clip_top = async (x: (string | number)[]) =>
        clip_rect(await mount_sized_bar_plot({ series: [{ x, y: [1, 2, 3] }] })).y
      expect(await clip_top([`alpha`, `beta`, `gamma`])).toBe(await clip_top([0, 1, 2]))
    })

    test(`hover reports category_label + metadata and tooltip shows the category name`, async () => {
      const hover_fn = vi.fn()
      const plot = await mount_sized_bar_plot({
        series: [
          {
            x: [`Alpha`, `Beta`, `Gamma`],
            y: [10, 20, 30],
            color: `blue`,
            metadata: [{ id: 1 }, { id: 2 }, { id: 3 }],
          },
        ],
        x_axis: { label: `Greek` },
        on_bar_hover: hover_fn,
      })
      const bar = query(plot, `path[role="button"]`)
      await fire(bar, mouse(`mousemove`))
      expect(hover_fn).toHaveBeenCalled()
      const data = hover_fn.mock.calls[0][0]
      expect(data.category_label).toBe(`Alpha`)
      expect(data.metadata).toStrictEqual({ id: 1 })
      // tooltip shows the category name, not its numeric index
      const tooltip_text = plot.querySelector(`.plot-tooltip`)?.textContent ?? ``
      expect(tooltip_text).toContain(`Alpha`)
      expect(tooltip_text).not.toMatch(/\b0\b/)
    })
  })

  test(`renders grouped and ungrouped legend entries`, async () => {
    const series = (
      label: string,
      coord_y: number[],
      color: string,
      legend_group?: string,
    ): BarSeries => ({ x: [1, 2, 3], y: coord_y, label, color, legend_group })
    const grouped_series: BarSeries[] = [
      series(`PBE`, [10, 20, 15], `blue`, `DFT`),
      series(`LDA`, [12, 18, 17], `lightblue`, `DFT`),
      series(`MACE`, [11, 19, 16], `red`, `ML`),
      series(`Experiment`, [10.5, 20.5, 15.5], `green`),
    ]
    const plot = await mount_sized_bar_plot({ series: grouped_series })
    expect(plot.querySelectorAll(`.bar-series`)).toHaveLength(4)
    // the two DFT series collapse under one group entry, the ungrouped one stands alone
    for (const label of [`DFT`, `ML`, `Experiment`]) {
      expect(plot.textContent).toContain(label)
    }
  })

  test.each([
    [[false, false, true], 0], // one entry names nothing
    [[false, true, true], 2],
  ])(`series with show_in_legend %o draw %i legend entries`, async (in_legend, n_entries) => {
    const series = in_legend.map((show_in_legend, idx): BarSeries => ({
      x: [1, 2],
      y: [idx + 1, 2],
      label: `s${idx}`,
      show_in_legend,
    }))
    const plot = await mount_sized_bar_plot({ series })
    expect(plot.querySelectorAll(`.bar-series`)).toHaveLength(3)
    expect(plot.querySelectorAll(`.legend-item`)).toHaveLength(n_entries)
    expect(plot.querySelectorAll(`.legend`)).toHaveLength(n_entries ? 1 : 0)
  })

  test(`series pattern fills bars and the legend swatch from scoped <pattern> defs`, async () => {
    const plot = await mount_sized_bar_plot({
      series: [
        { ...basic, label: `hatched`, pattern: `/` },
        { ...basic, label: `hatched-too`, pattern: `/` }, // same tile -> shares the def
        { ...basic, label: `plain`, color: `tomato` },
        // line series never texture: there is no area to fill
        { ...basic, label: `line`, pattern: `.`, render_mode: `line` },
      ],
    })
    const bar = (idx: number) =>
      plot.querySelector(`.bar-series[data-series-idx="${idx}"] path[role="button"]`)
    const pattern_id = pattern_id_of(bar(0), `bar`)
    expect(pattern_id_of(bar(1), `bar`)).toBe(pattern_id)
    expect(bar(2)?.getAttribute(`fill`)).toBe(`tomato`)
    // legend swatches carry their own `legend-` defs, so count only the chart's `bar-` ones
    const chart_defs = plot.querySelectorAll(`.bar-plot svg defs pattern[id^="bar-"]`)
    expect(chart_defs).toHaveLength(1)
    expect(chart_defs[0].id).toBe(pattern_id)
    expect(chart_defs[0].querySelector(`rect`)?.getAttribute(`fill`)).toBe(`steelblue`)
    // the legend renders its own half-scale copy of the tile inside the swatch svg
    const items = [...plot.querySelectorAll<HTMLElement>(`.legend-item`)]
    expect(items.map((item) => item.querySelectorAll(`pattern`).length)).toStrictEqual([
      1, 1, 0, 0,
    ])
    const swatch_def = items[0].querySelector(`pattern`)
    expect(swatch_def?.getAttribute(`width`)).toBe(`4`)
    expect(items[0].querySelector(`.legend-marker > svg > path`)?.getAttribute(`fill`)).toBe(
      `url(#${swatch_def?.id})`,
    )
    expect(swatch_def?.id).not.toBe(pattern_id)
  })

  const legend_position = (plot: HTMLElement): { x: number; y: number } => {
    const legend = query(plot, `.legend`)
    return {
      x: Number(legend.style.left.replace(`px`, ``)),
      y: Number(legend.style.top.replace(`px`, ``)),
    }
  }

  test(`automatic legend placement avoids sparse bar and line obstacles`, async () => {
    vi.spyOn(HTMLElement.prototype, `offsetWidth`, `get`).mockReturnValue(120)
    vi.spyOn(HTMLElement.prototype, `offsetHeight`, `get`).mockReturnValue(60)
    const plot = await mount_sized_bar_plot({
      series: [
        { x: [1, 2, 3], y: [8, 12, 10], label: `Bars` },
        { x: [1, 2, 3], y: [9, 11, 8], label: `Line`, render_mode: `line`, markers: `line` },
      ],
      show_legend: true,
      bar: { border_radius: 0 },
    })
    const legend_rect = { ...legend_position(plot), width: 120, height: 60 }
    expect(bar_rects(plot).some((bar_rect) => rects_overlap(legend_rect, bar_rect))).toBe(
      false,
    )
    const line_points = (
      plot.querySelector(`.line-series polyline`)?.getAttribute(`points`) ?? ``
    )
      .trim()
      .split(/\s+/)
      .map((pair) => pair.split(`,`).map(Number))
    const sampled_line_points = line_points.flatMap((point, point_idx) => {
      const next_point = line_points[point_idx + 1]
      if (!next_point) return [point]
      return Array.from({ length: 11 }, (_, sample_idx) => {
        const fraction = sample_idx / 10
        return [
          point[0] + (next_point[0] - point[0]) * fraction,
          point[1] + (next_point[1] - point[1]) * fraction,
        ]
      })
    })
    expect(
      sampled_line_points.some(([point_x, point_y]) =>
        point_in_rect({ x: point_x, y: point_y }, legend_rect),
      ),
    ).toBe(false)
  })

  // the longest bar's label is pulled back inside the plot, so the legend must avoid that spot
  test.each([
    [`horizontal`, 0],
    [`vertical`, -90],
  ] as const)(
    `automatic legend placement avoids %s bar labels turned %i°`,
    async (orientation, label_rotation) => {
      mock_text_measurement(8)
      mock_legend_box({ width: 120, height: 60 })
      const labels = [``, ``, ``, ``, `a long label`]
      const plot = await mount_sized_bar_plot({
        series: [{ x: [1, 2, 3, 4, 5], y: [9, 9, 9, 5, 5], labels, label: `Bars` }],
        orientation,
        bar: { label_rotation },
        show_legend: true,
      })
      const text = query(plot, `.bar-label`)
      const [x, y] = [`x`, `y`].map((attr) => Number(text.getAttribute(attr)))
      const label_rect = label_rotation
        ? { x: x - 5, y: y - 96, width: 10, height: 96 }
        : { x, y: y - 5, width: 96, height: 10 }
      const legend_rect = { ...legend_position(plot), width: 120, height: 60 }
      expect(rects_overlap(legend_rect, label_rect)).toBe(false)
    },
  )

  // the obstacle above is computed from the same anchor
  test.each([
    [0, `middle`],
    [-90, `start`],
    [270, `start`],
  ])(`a bar label turned %i° is anchored at its %s`, async (label_rotation, anchor) => {
    const plot = await mount_sized_bar_plot({
      series: [{ x: [1, 2], y: [1, 2], labels: [`a`, `b`] }],
      bar: { label_rotation },
    })
    expect(query(plot, `.bar-label`).getAttribute(`text-anchor`)).toBe(anchor)
  })

  // zoomed in past the ends of horizontal bars, whose labels are then left of the plot too
  test(`labels of bars out of view leave the legend's place alone`, async () => {
    mock_legend_box({ width: 120, height: 60 })
    mock_text_measurement(8)
    const place_legend = async (label: string) => {
      const [x, y, labels] = [[1, 2, 3, 4, 5], Array(5).fill(1), Array(5).fill(label)]
      const plot = await mount_sized_bar_plot({
        series: [{ x, y, labels, label: `Bars` }],
        orientation: `horizontal`,
        x_axis: { range: [50, 100] },
        show_legend: true,
      })
      return legend_position(plot)
    }
    expect(await place_legend(`a long label`)).toStrictEqual(await place_legend(``))
  })

  test.each([
    { orientation: `vertical`, secondary_axis: `y2`, explicit_axis: { y_axis: `y` } },
    { orientation: `horizontal`, secondary_axis: `x2`, explicit_axis: { x_axis: `x` } },
  ] as const)(
    `visible automatic axis groups reassign, explicit ones reserve their slot ($orientation)`,
    async ({ orientation, secondary_axis, explicit_axis }) => {
      const input: BarSeries[] = [
        { x: [1, 2], y: [1, 2], label: `Energy`, unit: `eV` },
        { x: [1, 2], y: [100, 200], label: `Pressure`, unit: `GPa` },
      ]
      const plot = await mount_sized_bar_plot({
        series: input,
        show_legend: true,
        bar: { border_radius: 0 },
        orientation,
      })
      expect(plot.querySelector(`g.${secondary_axis}-axis`)).toBeInstanceOf(SVGGElement)
      const first_legend_item = plot.querySelector(`.legend-item`)
      await fire(first_legend_item, mouse(`mouseenter`))
      expect(plot.querySelectorAll(`.bar-series`)[1]?.getAttribute(`opacity`)).toBe(`0.25`)
      await fire(first_legend_item, mouse(`click`))
      expect(plot.querySelector(`.legend-item`)?.classList.contains(`is-hidden`)).toBe(true)
      expect(orientation === `vertical` ? input[1].y_axis : input[1].x_axis).toBeUndefined()
      expect(plot.querySelector(`g.${secondary_axis}-axis`)).toBeNull()
      expect(plot.querySelectorAll(`.bar-series`)).toHaveLength(1)
      expect(plot.querySelector(`.bar-series`)?.getAttribute(`opacity`)).toBe(`1`)
      await fire(plot.querySelector(`.legend-item`), mouse(`click`))
      expect(
        [...plot.querySelectorAll(`.legend-item`)].every(
          (item) => !item.classList.contains(`is-hidden`),
        ),
      ).toBe(true)
      expect(plot.querySelector(`g.${secondary_axis}-axis`)).toBeInstanceOf(SVGGElement)
      const explicit = await mount_sized_bar_plot({
        orientation,
        series: [{ ...input[0], ...explicit_axis }, input[1]],
      })
      expect(explicit.querySelector(`g.${secondary_axis}-axis`)).toBeInstanceOf(SVGGElement)
    },
  )

  test(`implicit and explicit y1 assignment render identically`, async () => {
    const collect_geometry = async (series: BarSeries[]) => {
      const plot = await mount_sized_bar_plot({
        series,
        mode: `grouped`,
        bar: { border_radius: 0 },
      })
      return {
        bars: [...plot.querySelectorAll(`.bar-series path[role="button"]`)].map((path) =>
          path.getAttribute(`d`),
        ),
        clip: [...(plot.querySelector(`clipPath rect`)?.attributes ?? [])].map(
          ({ name, value }) => [name, value],
        ),
        y_ticks: [...plot.querySelectorAll(`g.y-axis .tick text`)].map(
          (tick_label) => tick_label.textContent,
        ),
      }
    }
    const input = [basic, { ...basic, label: `Second`, color: `tomato` }]
    expect(await collect_geometry(input)).toStrictEqual(
      await collect_geometry(input.map((srs) => ({ ...srs, y_axis: `y` }))),
    )
  })

  test(`automatic axis overflow names the conflicting groups`, async () => {
    await expect(
      mount_sized_bar_plot({
        series: [
          { x: [1], y: [1], unit: `eV` },
          { x: [1], y: [2], unit: `GPa` },
          { x: [1], y: [3], unit: `K` },
        ],
      }),
    ).rejects.toThrow(
      `BarPlot cannot automatically assign visible value series in vertical orientation: Cannot assign 3 visible axis groups to 2 axes: eV, GPa, K`,
    )
  })
})
