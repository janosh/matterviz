import ScatterPlot from '#lib/plot/scatter/ScatterPlot.svelte'
import { export_figure } from 'svelte-widgets/figure-export'
import type { Vec2 } from '#lib/math.ts'
import { plot_color } from '#lib/colors/index.ts'
import type {
  AxisConfig,
  AxisRanges,
  DataSeries,
  DisplayConfig,
  FillRegion,
  ScatterHandlerProps,
  ScatterSharedPoint,
  SelectedMark,
  StyleOverrides,
  UserContentProps,
} from '#lib/plot/core/types.ts'
import type { FacetLayoutContext } from '#lib/plot/core/facets.ts'
import * as tooltip_layout from '#lib/plot/core/decorations/tooltip.ts'
import * as contours from '#lib/plot/core/density-contours.ts'
import * as canvas_markers from '#lib/plot/core/canvas-markers.svelte.ts'
import * as scatter_data from '#lib/plot/scatter/scatter-data.ts'
import * as parity from '#lib/plot/scatter/parity.ts'
import { estimate_label_size } from '#lib/plot/core/utils/label-placement.ts'
import { rects_overlap, type Rect, type Sides } from '#lib/plot/core/layout.ts'
import { SETTLE_MS } from '#lib/plot/core/settling-tween.svelte.ts'
import * as scales from '#lib/plot/core/scales.ts'
import { type ComponentProps, createRawSnippet, flushSync, mount, tick, unmount } from 'svelte'
import { SvelteSet } from 'svelte/reactivity'
import { rgb } from 'd3-color'
import { interpolateViridis } from 'd3-scale-chromatic'
import { set_download_handler } from 'svelte-widgets/browser'
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import {
  type_into,
  bind_props,
  click_export,
  clip_rect,
  doc_query,
  drag,
  fire,
  flush_render,
  form_controls,
  keydown,
  marker_fill,
  marker_position,
  mock_canvas_context,
  mock_fullscreen,
  mount_sized,
  mouse,
  pin_cycle,
  plot_svg,
  pointer,
  query,
  resize_element,
  shown_text,
  mock_legend_box,
  svg_query,
  svg_rect,
  translate_of,
  trigger_resize_observer,
  type PinStep,
} from '../setup.ts'
import { stub } from '../stub.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

type ScatterProps = ComponentProps<typeof ScatterPlot>

const basic = {
  x: [1, 2, 3, 4, 5],
  y: [5, 3, 8, 2, 7],
  point_style: { fill: `steelblue`, radius: 5 },
}

const labeled_series = (...labels: string[]) => labels.map((label) => ({ ...basic, label }))

const dense = {
  x: Array.from({ length: 40 }, (_, idx) => idx),
  y: Array.from({ length: 40 }, (_, idx) => idx % 7),
}

// an instantly settled plot without legend or controls
const bare = { point_tween: { duration: 0 }, legend: null, show_controls: false }

// Sizing the plot is a resize, whose marks snap until the next frame: wait it out
const mount_sized_scatter_plot = async (
  props: Partial<ScatterProps>,
): Promise<HTMLElement> => {
  const plot = await mount_sized(ScatterPlot, props, { selector: `.scatter` })
  await next_animation_frame()
  return plot
}

const mount_canvas = (props: Partial<ScatterProps> = {}) =>
  mount_sized_scatter_plot({ series: [dense], marker_renderer: `canvas`, ...props })

// The points of a path of straight lines
const path_xy = (path: Element): Vec2[] =>
  [...(path.getAttribute(`d`) ?? ``).matchAll(/(?<x>[-\d.e]+),(?<y>[-\d.e]+)/g)].map(
    ([, x, y]) => [Number(x), Number(y)],
  )

describe(`heatmap`, () => {
  const heatmap = { x: [0, 1, 2], y: [0, 10, 20], values: [[1, 2], [null, 4]] } // oxfmt-ignore

  test(`draws alone under the data, its cells filling the plot, colored by the shared scale`, async () => {
    const ctx = mock_canvas_context()
    const color_scale = { scheme: [`#000`, `#f00`] }
    const plot = await mount_sized_scatter_plot({ ...bare, series: [], heatmap, color_scale })
    // the last paint: cells of 1, 2 and 4 on a range of 1 to 4, none for the missing one
    const [image, left, top] = vi.mocked(ctx.putImageData).mock.lastCall ?? []
    if (!image) throw new Error(`no heatmap painted`)
    const pixel = (idx: number) => Array.from(image.data.subarray(4 * idx, 4 * idx + 4))
    const n_pixels = image.width * image.height
    expect(pixel(n_pixels - image.width)).toStrictEqual([0, 0, 0, 255])
    expect(pixel(n_pixels - 1)).toStrictEqual([85, 0, 0, 255])
    expect(pixel(image.width - 1)).toStrictEqual([255, 0, 0, 255])
    expect(pixel(0)).toStrictEqual([0, 0, 0, 0])
    const area = Object.values(clip_rect(plot)).map((px): unknown => expect.closeTo(px, 0))
    expect([left, top, image.width, image.height]).toStrictEqual(area)
    expect(plot.querySelector(`.colorbar`)).not.toBeNull()
  })

  test(`names the cell under the pointer, not one missing or out of view`, async () => {
    const x_axis = { range: [0.5, 2] as Vec2 }
    const plot = await mount_sized_scatter_plot({ ...bare, series: [], heatmap, x_axis })
    const { x, y, width, height } = clip_rect(plot)
    const text_at = async (frac_x: number, frac_y: number) => {
      const [clientX, clientY] = [x + frac_x * width, y + (1 - frac_y) * height]
      await fire(plot_svg(plot), mouse(`mousemove`, { clientX, clientY }))
      await next_animation_frame()
      return shown_text(plot.querySelector(`.plot-tooltip`))
    }
    expect(await text_at(0.75, 0.75)).toContain(`4`)
    expect(await text_at(0.25, 0.75)).toBe(``)
    expect(await text_at(0.02, 0.25)).toContain(`1`)
    expect(await text_at(-0.02, 0.25)).toBe(``) // the cell goes on past the plot area
  })

  test(`contours and unstyled arrows contrast with the cells under them`, async () => {
    const plot = await mount_sized_scatter_plot({
      ...bare,
      series: [],
      heatmap: {
        x: [0, 1, 2],
        y: [0, 1],
        values: [[1, 2, 4], [1, 2, 4]], // oxfmt-ignore
        contours: [{ level: 1.5 }, { level: 3.9, color: `teal`, width: 2, dash: `4 2` }],
      },
      color_scale: { scheme: [`#000`, `#fff`] },
      ref_lines: [
        { type: `segment`, p1: [-0.4, 0], p2: [-0.4, 1], arrow: `end` },
        { type: `segment`, p1: [2.2, 0], p2: [2.2, 1], arrow: `end`, z_index: `above-all` },
      ],
    })
    const attrs = (selector: string, names: string[]) =>
      [...plot.querySelectorAll(selector)].map((node) =>
        names.map((name) => node.getAttribute(name)),
      )
    const style = [`stroke`, `stroke-width`, `stroke-dasharray`]
    expect(attrs(`.heatmap-contours path`, style)).toStrictEqual([[`white`, `1`, null], [`teal`, `2`, `4 2`]]) // oxfmt-ignore
    expect(attrs(`.arrowheads`, [`fill`])).toStrictEqual([[`white`], [`black`]])
    // straight up the middle between the columns of 1 and 2
    const area = clip_rect(plot)
    const points = path_xy(query(plot, `.heatmap-contours path`))
    for (const [x] of points) expect(x).toBeCloseTo(area.x + area.width / 3, 0)
    const ys = points.map(([, y]) => y)
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(area.height, 0)
  })
})

test.each([
  [undefined, 0],
  [true, 2],
])(`display.axis_lines=%s draws %i axis lines`, async (axis_lines, n_lines) => {
  const plot = await mount_sized_scatter_plot({ series: [basic], display: { axis_lines } })
  expect(plot.querySelectorAll(`.x-axis > line, .y-axis > line`)).toHaveLength(n_lines)
})

test(`a polygon region draws its own outline, folds included`, async () => {
  const polygon: Vec2[] = [[1, 2], [5, 2], [3, 4], [5, 8], [1, 8]] // oxfmt-ignore
  const fill_regions = [{ polygon, fill: `teal`, edge_style: { color: `red` } }]
  const plot = await mount_sized_scatter_plot({ ...bare, series: [basic], fill_regions })
  const path = query(plot, `.fill-region path`)
  const edges = [...plot.querySelectorAll(`.fill-edge`)].map((edge) => edge.getAttribute(`d`))
  expect(edges).toStrictEqual([path.getAttribute(`d`)])
  const points = path_xy(path)
  expect(points).toHaveLength(5)
  // the fold's x lies midway between the outer ones
  expect(points[2][0]).toBeCloseTo((points[0][0] + points[1][0]) / 2, 6)
})

test(`CDF geometry refreshes after domain, scale, style, and data changes`, async () => {
  const state = $state<{
    series: DataSeries[]
    x_axis: AxisConfig
    marginals: ScatterProps[`marginals`]
  }>({
    series: [{ x: [1, 2, 4, 8], y: [1, 2, 3, 4] }],
    x_axis: { range: [1, 8], scale_type: `linear` },
    marginals: { top: { type: `cdf`, stroke: `red` } },
  })
  const root = await mount_sized_scatter_plot(bind_props({}, state))
  const path = () => query(root, `.marginal-top path[fill="none"]`)
  let previous = path().getAttribute(`d`)
  for (const update of [
    () => (state.x_axis.range = [1, 4]),
    () => (state.x_axis.scale_type = `log`),
    () => (state.series[0].x = [1, 1.5, 3, 4]),
  ]) {
    update()
    await flush_render()
    expect(path().getAttribute(`d`)).not.toBe(previous)
    previous = path().getAttribute(`d`)
  }
  state.marginals = {
    top: { type: `cdf`, stroke: `blue`, curve: `step` },
    right: { type: `cdf`, curve: `step` },
  }
  await flush_render()
  expect(path().getAttribute(`stroke`)).toBe(`blue`)
  const vertical = query(root, `.marginal-right path[fill="none"]`)
  expect(vertical.getAttribute(`transform`)).toContain(`matrix(0 1 1 0 0 0)`)
  expect(path().getAttribute(`transform`)).not.toContain(`matrix(`)
  expect(path().getAttribute(`d`)).not.toBe(previous)
})

const axis_tick_labels = (
  plot: HTMLElement,
  side: `x` | `x2` | `y` | `y2`,
): (string | null)[] =>
  [...plot.querySelectorAll(`.${side}-axis .tick text`)].map((label) => label.textContent)
const attrs_of = (root: ParentNode, selector: string, attr: string): (string | null)[] =>
  [...root.querySelectorAll(selector)].map((element) => element.getAttribute(attr))
const marker_radius = (marker: Element): number => {
  const path = marker.getAttribute(`d`) ?? ``
  const match = /^M(?<radius>-?\d*\.?\d+(?:e-?\d+)?),0/i.exec(path)
  if (!match?.groups?.radius) {
    throw new Error(`Could not read marker radius from path "${path}"`)
  }
  return Math.abs(Number(match.groups.radius))
}
const hover = (element: Element): Promise<void> => fire(element, mouse(`mouseenter`))
const next_animation_frame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()))
// happy-dom reports a zero rect, so client coords are plot-local
const stub_svg_rect = (svg: SVGSVGElement) => {
  svg.getBoundingClientRect = () => DOMRect.fromRect({ width: 500, height: 300 })
}
// Shift-drag pan from the plot centre through `offsets` (px from it), released at the last
const shift_pan = async (plot: HTMLElement, offsets: Vec2[]) => {
  const clip = clip_rect(plot)
  const [mid_x, mid_y] = [clip.x + clip.width / 2, clip.y + clip.height / 2]
  const points = [[0, 0], ...offsets].map(([dx, dy]): Vec2 => [mid_x + dx, mid_y + dy])
  await drag(plot_svg(plot), { shiftKey: true }, ...points)
}
const click_at = (element: Element, position: { x: number; y: number }) =>
  element.dispatchEvent(
    mouse(`click`, { detail: 1, clientX: position.x, clientY: position.y }),
  )
// Moves the pointer `dx`/`dy` px off the nth marker and returns where it landed
const move_to_marker = async (
  plot: HTMLElement,
  marker_idx: number,
  { dx: delta_x = 0, dy: delta_y = 0 } = {},
): Promise<{ x: number; y: number }> => {
  const svg = plot_svg(plot)
  stub_svg_rect(svg)
  const { x: coord_x, y: coord_y } = marker_position(plot, marker_idx)
  const position = { x: coord_x + delta_x, y: coord_y + delta_y }
  svg.dispatchEvent(mouse(`mousemove`, { clientX: position.x, clientY: position.y }))
  await next_animation_frame()
  return position
}
const solved_decoration_rect = (element: Element): Rect => {
  const values = [`x`, `y`, `width`, `height`].map((key) =>
    element.getAttribute(`data-decoration-${key}`),
  )
  if (values.some((value) => value == null)) {
    throw new Error(`Decoration has no solved rectangle: ${element.outerHTML}`)
  }
  const [coord_x, coord_y, width, height] = values.map(Number)
  return { x: coord_x, y: coord_y, width, height }
}
const mock_decoration_measurements = (width = 100, height = 60) => {
  vi.spyOn(HTMLElement.prototype, `offsetWidth`, `get`).mockReturnValue(width)
  vi.spyOn(HTMLElement.prototype, `offsetHeight`, `get`).mockReturnValue(height)
  return vi
    .spyOn(Element.prototype, `getBoundingClientRect`)
    .mockReturnValue(DOMRect.fromRect({ width, height }))
}

describe(`ScatterPlot`, () => {
  // Past the marker threshold the SVG points that carry role/tabindex/aria-label are
  // gone, so arrow keys drive a cursor through the data instead
  describe(`canvas keyboard cursor`, () => {
    const arrow = (svg: Element, key: string) => fire(svg, keydown(key))
    const announced = (plot: HTMLElement) => query(plot, `[aria-live="polite"]`).textContent

    test(`End and arrows step and wrap, Enter pins, Escape unpins then clears`, async () => {
      const plot = await mount_canvas()
      // the live region is mounted before its first message, or that message goes unheard
      expect(announced(plot)).toBe(``)
      const svg = plot_svg(plot)
      for (const [key, expected, pinned = false] of [
        [`End`, `point 40`],
        [`Enter`, `point 40`, true], // free click: pins the cursor point's tooltip
        [`ArrowLeft`, `point 39`, true],
        [`Escape`, `point 39`], // the pin goes first
        [`Escape`, ``],
        [`ArrowRight`, `point 1`],
        [`ArrowRight`, `point 2`],
        [`ArrowLeft`, `point 1`],
        // Backwards off the start wraps to the end rather than dead-ending
        [`ArrowLeft`, `point 40`],
        [`Escape`, ``],
      ] as const) {
        await arrow(svg, key)
        if (expected) expect(announced(plot), key).toContain(expected)
        else expect(announced(plot), key).toBe(``)
        expect(plot.querySelector(`.plot-tooltip.pinned`) !== null, key).toBe(pinned)
      }
      // Shift+arrow is the frame's keyboard pan, not a cursor step
      const x_axis_before = svg.querySelector(`.x-axis`)?.innerHTML
      await fire(svg, keydown(`ArrowRight`, { shiftKey: true }))
      expect(announced(plot)).toBe(``)
      expect(svg.querySelector(`.x-axis`)?.innerHTML).not.toBe(x_axis_before)
    })

    test(`the cursor crosses series and keeps its point through hiding and zoom`, async () => {
      const state = $state<{ hidden_series: (string | number)[]; x_axis: AxisConfig }>({
        hidden_series: [],
        x_axis: {},
      })
      const series = [
        { x: [0, 1], y: [1, 2], label: `first`, id: `first` },
        { x: [2, 3], y: [3, 4], label: `second`, id: `second` },
      ]
      const props = { series, marker_renderer: `canvas` as const }
      const plot = await mount_sized_scatter_plot(bind_props(props, state))
      const svg = plot_svg(plot)
      for (const expected of [`first point 1`, `first point 2`, `second point 1`]) {
        await arrow(svg, `ArrowRight`)
        expect(announced(plot)).toContain(expected)
      }
      // End lands on the last point of the last series, not past it
      await arrow(svg, `End`)
      expect(announced(plot)).toContain(`second point 2`)
      // hiding the first series shifts every flat index, but not the cursor's point
      state.hidden_series = [`first`]
      flushSync()
      expect(announced(plot)).toContain(`second point 2`)
      // zooming onto the cursor's point keeps it, and steps continue from it
      state.x_axis = { range: [1.5, 3.5] }
      flushSync()
      expect(announced(plot)).toContain(`second point 2`)
      await arrow(svg, `ArrowLeft`)
      expect(announced(plot)).toContain(`second point 1`)
      // zooming it out of view clears the cursor rather than naming second point 2 instead
      state.x_axis = { range: [2.5, 3.5] }
      flushSync()
      expect(announced(plot)).toBe(``)
    })
  })

  test(`tooltip follows its point through data changes and closes when it is gone`, async () => {
    // Show finite scalar metadata, keep integer ids unrounded and typeset keys and strings
    const listed_metadata = {
      formula: `Fe<sub>2</sub>O<sub>3</sub><script>x</script>`,
      threshold: 0.123456,
      'N<sub>sites</sub>': 123456,
      stable: true,
      note: ``,
      gap: NaN,
    }
    const on_point_hover = vi.fn()
    const state = $state<{
      series: DataSeries[]
      hidden_series: (string | number)[]
      tooltip_point: ScatterProps[`tooltip_point`]
    }>({
      series: [
        {
          x: [0, 1, 2],
          y: [0, 1, 2],
          color_values: [1, NaN, 3],
          id: `a`,
          metadata: [
            {},
            {},
            { ...listed_metadata, aria_label: `third`, nested: { depth: 1 } },
          ],
        },
      ],
      hidden_series: [],
      tooltip_point: null,
    })
    const plot = await mount_sized_scatter_plot(
      bind_props(
        { point_tween: { duration: 0 }, color_bar: null, hovered: true, on_point_hover },
        state,
      ),
    )
    const tooltip_text = () =>
      plot.querySelector(`.plot-tooltip`)?.textContent?.replaceAll(/\s+/g, ` `).trim()
    const hover_point = (point_idx: number) => {
      // as a host sets it: named by series and point index, without the point's metadata
      const { x, y, color_values } = state.series[0]
      const [x_val, y_val] = [x[point_idx], y[point_idx]]
      const color_value = color_values?.[point_idx]
      state.tooltip_point = { x: x_val, y: y_val, series_idx: 0, point_idx, color_value }
      flushSync()
    }
    hover_point(2)
    // a tag that is no formatting markup shows as text, inert
    expect(tooltip_text()).toContain(
      `x: 2 y: 2 Color: 3 formula: Fe2O3<script>x</script>threshold: 0.1235Nsites: 123456stable: true`,
    )
    expect(plot.querySelector(`.plot-tooltip script`)).toBeNull()
    const subscripts = [...plot.querySelectorAll(`.plot-tooltip sub`)]
    expect(subscripts.map((node) => node.textContent)).toStrictEqual([`2`, `3`, `sites`])
    // a NaN color value falls back to the series color, so there is no color to report
    hover_point(1)
    expect(tooltip_text()).toContain(`x: 1 y: 1`)
    expect(tooltip_text()).not.toContain(`Color`)
    hover_point(2)
    state.series = [{ x: [0, 1, 7], y: [0, 1, 8], id: `a` }]
    flushSync()
    expect(tooltip_text()).toContain(`x: 7 y: 8`)
    expect(state.tooltip_point).toMatchObject({ x: 7, y: 8, point_idx: 2 })
    state.series = [{ x: [5, 6], y: [50, 60], id: `a` }]
    flushSync()
    expect(tooltip_text()).toBeUndefined()
    expect(state.tooltip_point).toBeNull()
    expect(on_point_hover).toHaveBeenCalledExactlyOnceWith(null)
    hover_point(1)
    expect(tooltip_text()).toContain(`x: 6 y: 60`)
    state.hidden_series = [`a`]
    flushSync()
    expect(tooltip_text()).toBeUndefined()
    expect(on_point_hover).toHaveBeenCalledTimes(2)
    state.hidden_series = []
    hover_point(0)
    state.series = []
    flushSync()
    expect(state.tooltip_point).toBeNull()
    expect(on_point_hover).toHaveBeenCalledTimes(3)
    expect(on_point_hover).toHaveBeenLastCalledWith(null)
  })

  // No on_point_click or on_plot_click claims the click here, so it pins the tooltip
  test(`a click pins the hovered point's tooltip, which follows its point through data changes`, async () => {
    const state = $state<{
      series: DataSeries[]
      tooltip_point: ScatterProps[`tooltip_point`]
      hovered: boolean
    }>({
      series: [{ x: [0, 1, 2], y: [0, 1, 2], id: `a` }],
      tooltip_point: null,
      hovered: false,
    })
    const plot = await mount_sized_scatter_plot(
      bind_props({ ...bare, color_bar: null }, state),
    )
    const svg = plot_svg(plot)
    const hover_on = (point_idx: number) => {
      const { x, y } = state.series[0]
      state.tooltip_point = { x: x[point_idx], y: y[point_idx], series_idx: 0, point_idx }
      state.hovered = true
    }
    const act = (step: PinStep, mark_idx: 0 | 1 | null) => {
      if (step === `escape`) svg.dispatchEvent(keydown(`Escape`))
      else if (step === `leave`) svg.dispatchEvent(mouse(`mouseleave`))
      else if (mark_idx !== null) hover_on(mark_idx + 1)
      if (step === `click`) svg.dispatchEvent(mouse(`click`))
    }
    const lit = (idx: 0 | 1) =>
      plot.querySelectorAll(`.marker`)[idx + 1].classList.contains(`is-hovered`)
    expect(await pin_cycle(act, { lit })).toMatch(/x: 1\s*y: 1/)
    act(`click`, 1)
    act(`leave`, 1)
    state.series = [{ x: [0, 1, 7], y: [0, 1, 8], id: `a` }]
    flushSync()
    expect(doc_query(`.plot-tooltip.pinned`).textContent).toMatch(/x: 7\s*y: 8/)
    state.series = [{ x: [5, 6], y: [50, 60], id: `a` }]
    flushSync()
    expect(plot.querySelector(`.plot-tooltip`)).toBeNull()
  })

  test(`image export redraws the legend and color bar without touching the chart`, async () => {
    const plot = await mount_sized_scatter_plot({
      series: [
        { ...basic, label: `AlphaSeries`, color_values: [1, 2, 3, 4, 5] },
        { ...basic, label: `BetaSeries` },
      ],
      legend: {},
      color_bar: { title: `CbarTitle` },
    })
    const rect = DOMRect.fromRect({ x: 10, y: 20, width: 80, height: 16 })
    vi.spyOn(Element.prototype, `getBoundingClientRect`).mockReturnValue(rect)
    vi.spyOn(Range.prototype, `getClientRects`).mockReturnValue(stub<DOMRectList>([rect]))
    const svg = plot_svg(plot)
    const live_markup = svg.outerHTML
    const doc = new DOMParser().parseFromString(
      await (await export_figure(svg, { format: `svg` })).text(),
      `image/svg+xml`,
    )
    const texts = [...doc.querySelectorAll(`text`)].map((el) => el.textContent)
    expect(texts).toStrictEqual(
      expect.arrayContaining([`AlphaSeries`, `BetaSeries`, `CbarTitle`]),
    )
    // legend marker glyphs come along, and the color bar's gradient becomes an SVG gradient
    expect(doc.querySelectorAll(`svg svg`).length).toBeGreaterThanOrEqual(2)
    expect(doc.querySelector(`linearGradient stop`)).not.toBeNull()
    expect(svg.outerHTML).toBe(live_markup) // overlays are drawn into the copy only
  })

  // CSV series names match the legend: label, else series metadata.label, else `Series N`
  test(`CSV export names series as the legend does, numbered past hidden ones`, async () => {
    const save = vi.fn()
    onTestFinished(set_download_handler(save))
    const series = [
      { x: [1], y: [10], visible: false },
      { x: [2], y: [20] },
      { x: [3], y: [30], metadata: { label: `from meta` } },
    ]
    await mount_sized_scatter_plot({ series })
    expect(await click_export(`CSV`)).toStrictEqual([
      `PNG`,
      `WebP`,
      `JPEG`,
      `SVG`,
      `CSV`,
      `JSON`,
    ])
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
    const [csv] = save.mock.calls[0]
    expect(csv).toContain(`Series 2,2,20`)
    expect(csv).toContain(`from meta,3,30`)
    expect(csv).not.toContain(`Series 1`)
    // JSON holds the same rows as records, without the unused color and size columns
    save.mockClear()
    await click_export(`JSON`)
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
    expect(JSON.parse(save.mock.calls[0][0])).toStrictEqual([
      { series: `Series 2`, x: 2, y: 20 },
      { series: `from meta`, x: 3, y: 30 },
    ])
  })

  test(`error bands draw on their series' y axis and hide with it`, async () => {
    const state = $state<{ hidden_series: (string | number)[] }>({ hidden_series: [] })
    const ref = (series_id: string) => ({ type: `series` as const, series_id })
    const plot = await mount_sized_scatter_plot(
      bind_props(
        {
          series: [
            { x: [0, 1, 2, 3], y: [0, 1, 0, 1], id: `a`, markers: `points` as const },
            { x: [0, 1, 2, 3], y: [1e3, 1e3, 1e3, 1e3], y_axis: `y2` as const, id: `b` },
          ],
          error_bands: [
            { series: ref(`b`), error: 10 },
            { series: ref(`a`), error: 0.5, label: `A band` },
          ],
          fill_regions: [{ upper: ref(`a`), lower: 0 }],
          point_tween: { duration: 0 },
          line_tween: { duration: 0 },
        },
        state,
      ),
    )
    const fill_paths = () => plot.querySelectorAll(`.fill-region path`)
    expect(fill_paths()).toHaveLength(3)
    state.hidden_series = [`a`]
    flushSync()
    // only b's band is left, hugging b's markers
    const [band] = fill_paths()
    expect(fill_paths()).toHaveLength(1)
    const band_ys = [
      ...(band.getAttribute(`d`) ?? ``).matchAll(/[MLC,]\s*-?[\d.e]+[, ](?<y>-?[\d.e]+)/g),
    ].map((match) => Number(match.groups?.y))
    const marker_y = marker_position(plot, 0).y
    // on y2, whose range the band widens: it brackets the marker inside the plot area (on y
    // it would lie thousands of px off it)
    expect(Math.min(...band_ys)).toBeLessThan(marker_y)
    expect(Math.max(...band_ys)).toBeGreaterThan(marker_y)
    expect(Math.min(...band_ys)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...band_ys)).toBeLessThanOrEqual(plot.clientHeight)
    // the hidden band's legend entry stays, greyed out
    const band_item = [...plot.querySelectorAll(`.legend-item`)].find((item) =>
      item.textContent?.includes(`A band`),
    )
    expect(band_item?.classList.contains(`is-hidden`)).toBe(true)
  })

  describe(`density contours`, () => {
    // Symmetric cloud: rings of points around (cx, cy) plus the center, so the KDE peak sits
    // exactly on the marker centroid
    const cloud = (cx: number, cy: number, extra: Partial<DataSeries> = {}): DataSeries => {
      const offsets = [
        [0, 0],
        ...[0.5, 1, 1.5].flatMap((radius) =>
          Array.from({ length: 12 }, (_, idx) => [
            radius * Math.cos((idx * Math.PI) / 6),
            radius * Math.sin((idx * Math.PI) / 6),
          ]),
        ),
      ]
      return {
        x: offsets.map(([dx]) => cx + dx),
        y: offsets.map(([, dy]) => cy + dy),
        ...extra,
      }
    }
    const contour_groups = (plot: HTMLElement) => [
      ...plot.querySelectorAll(`g.density-contours`),
    ]
    // Contour vertices in svg px (paths are drawn in plot-area coordinates under a translate)
    const contour_vertices = (path: Element) => {
      const offset = translate_of(path.parentElement)
      const nums =
        path
          .getAttribute(`d`)
          ?.match(/-?\d+(?:\.\d+)?/g)
          ?.map(Number) ?? []
      return Array.from({ length: nums.length / 2 }, (_, idx) => ({
        x: nums[2 * idx] + offset.x,
        y: nums[2 * idx + 1] + offset.y,
      }))
    }

    test(`off by default, one line group per visible series when enabled`, async () => {
      const series = [
        cloud(2, 2, { point_style: { fill: `crimson` } }),
        cloud(8, 8),
        cloud(5, 5, { visible: false }),
      ]
      expect(contour_groups(await mount_sized_scatter_plot({ series }))).toHaveLength(0)
      document.body.innerHTML = ``
      const plot = await mount_sized_scatter_plot({ series, density_contours: true })
      const groups = contour_groups(plot)
      expect(groups.map((group) => group.getAttribute(`data-series-idx`))).toStrictEqual([
        `0`,
        `1`,
      ])
      const paths = [...groups[0].querySelectorAll(`path`)]
      // Default levels, outermost first so the core paints last
      expect(paths.map((path) => Number(path.getAttribute(`data-fraction`)))).toStrictEqual([
        0.8, 0.6, 0.4, 0.2,
      ])
      for (const path of paths) {
        expect(path.getAttribute(`d`)).not.toMatch(/NaN|Infinity/)
        expect(path.getAttribute(`stroke`)).toBe(`crimson`)
        expect(path.getAttribute(`fill`)).toBe(`none`)
      }
      // Contours ignore the pointer so they never steal hover from the markers above them
      expect(groups[0].getAttribute(`pointer-events`)).toBe(`none`)
      // Hovering a legend entry fades the other series' contours with their markers
      await hover(query(plot, `.legend-item`))
      expect(groups.map((group) => group.getAttribute(`opacity`))).toStrictEqual([`1`, `0.25`])
    })

    const contour_paths = (props: Partial<ScatterProps>) => async (item: DataSeries) => {
      document.body.innerHTML = ``
      const plot = await mount_sized_scatter_plot({ ...props, series: [item] })
      const paths = attrs_of(plot, `g.density-contours path`, `d`)
      expect(paths.length).toBeGreaterThan(0)
      for (const path of paths) expect(path).toMatch(/^M/)
      return paths
    }

    test.each([
      [`10x`, (val: number) => 10 * val, (val: number) => val / 10],
      [`x - 10`, (val: number) => val - 10, (val: number) => val + 10],
    ])(
      `contours on a derived %s x2 over log x match the same points on x`,
      async (_name, forward, inverse) => {
        const on_x = cloud(5, 5)
        const on_x2 = { ...on_x, x: Array.from(on_x.x, forward), x_axis: `x2` as const }
        const paths = contour_paths({
          x_axis: { scale_type: `log`, range: [1, 10] },
          y_axis: { range: [0, 10] },
          x2_axis: { derive: { forward, inverse } },
          density_contours: { bandwidth: 10, levels: [0.5] },
        })
        const expected = await paths(on_x)
        expect(await paths(on_x2)).toStrictEqual(expected)
      },
    )

    test(`contours ring the cluster centroid, inner levels tighter`, async () => {
      const plot = await mount_sized_scatter_plot({
        series: [cloud(5, 5)],
        x_axis: { range: [0, 10] },
        y_axis: { range: [0, 10] },
        density_contours: { bandwidth: 10, levels: [0.3, 0.9] },
      })
      const n_markers = plot.querySelectorAll(`.marker`).length
      const markers = Array.from({ length: n_markers }, (_, idx) => marker_position(plot, idx))
      const center = {
        x: markers.reduce((sum, pt) => sum + pt.x, 0) / n_markers,
        y: markers.reduce((sum, pt) => sum + pt.y, 0) / n_markers,
      }
      const mean_radius = (path: Element) => {
        const verts = contour_vertices(path)
        // Centroid within 1 px of the markers' (the cloud is point-symmetric)
        const centroid_x = verts.reduce((sum, pt) => sum + pt.x, 0) / verts.length
        const centroid_y = verts.reduce((sum, pt) => sum + pt.y, 0) / verts.length
        expect(Math.hypot(centroid_x - center.x, centroid_y - center.y)).toBeLessThan(1)
        return (
          verts.reduce((sum, pt) => sum + Math.hypot(pt.x - center.x, pt.y - center.y), 0) /
          verts.length
        )
      }
      const [outer, inner] = [...plot.querySelectorAll(`g.density-contours path`)]
      expect(mean_radius(inner)).toBeLessThan(mean_radius(outer))
    })

    test.each([
      [`filled with default opacity`, { filled: true }, `0.15`, `none`, `0`],
      [
        `filled with outline`,
        { filled: true, fill_opacity: 0.3, stroke_width: 2 },
        `0.3`,
        `teal`,
        `2`,
      ],
    ])(`%s`, async (_name, config, fill_opacity, stroke, stroke_width) => {
      const plot = await mount_sized_scatter_plot({
        series: [cloud(5, 5, { point_style: { fill: `teal` } })],
        density_contours: config,
      })
      const paths = plot.querySelectorAll(`g.density-contours path`)
      expect(paths).toHaveLength(4) // default levels
      for (const path of paths) {
        expect(path.getAttribute(`fill`)).toBe(`teal`)
        expect(path.getAttribute(`fill-opacity`)).toBe(fill_opacity)
        expect(path.getAttribute(`stroke`)).toBe(stroke)
        expect(path.getAttribute(`stroke-width`)).toBe(stroke_width)
      }
    })

    // A pan only translates px, so its frames reuse each series' levels while the contours
    // move with the view; a zoom rescales px and recomputes them
    test(`pan frames reuse the contour levels, a zoom recomputes them`, async () => {
      const state = $state<{ view: Partial<AxisRanges> | undefined }>({ view: undefined })
      const series = [cloud(3, 3), cloud(6, 6)]
      const plot = await mount_sized_scatter_plot(
        bind_props({ series, density_contours: true, ...bare }, state),
      )
      const paths = () => attrs_of(plot, `g.density-contours path`, `d`)
      const before = paths()
      const level_densities = vi.spyOn(contours, `level_densities`)
      await shift_pan(
        plot,
        [1, 2, 3].map((step): Vec2 => [-7 * step, 5 * step]),
      )
      expect(paths()).toHaveLength(before.length)
      expect(paths()).not.toStrictEqual(before)
      expect(level_densities).not.toHaveBeenCalled()
      const [x_lo, x_hi] = state.view?.x ?? [NaN, NaN]
      state.view = { ...state.view, x: [x_lo, (x_lo + x_hi) / 2] }
      await flush_render()
      expect(level_densities).toHaveBeenCalledTimes(series.length)
    })

    // The arcsinh scale reads a JSON null as 0, a real pixel; on a log axis non-positive
    // values have no pixel. Either way the contours must equal the series' without them.
    test.each([
      [`null on an arcsinh axis`, `arcsinh`, [null as unknown as number]],
      [`non-positive on a log axis`, `log`, [0, -3]],
    ] as const)(`%s is skipped, not drawn`, async (_name, scale_type, bad_ys) => {
      const clean = cloud(5, 5)
      const dirty: DataSeries = {
        x: [...Array.from(clean.x), ...bad_ys.map(() => 5)],
        y: [...Array.from(clean.y), ...bad_ys],
      }
      const paths = contour_paths({
        y_axis: { scale_type, range: scale_type === `log` ? [1, 10] : [0, 10] },
        x_axis: { range: [0, 10] },
        density_contours: true,
      })
      const expected = await paths(clean)
      expect(await paths(dirty)).toStrictEqual(expected)
    })
  })

  describe(`size legend`, () => {
    const bubbles = (
      size_values: (number | null)[],
      extra: Partial<DataSeries> = {},
    ): DataSeries => ({
      x: size_values.map((_, idx) => idx),
      y: size_values.map((_, idx) => (idx * 7) % 5),
      size_values,
      ...extra,
    })

    test(`draws reference circles at the radii the markers get`, async () => {
      // 20 and 60 are both data and legend values, so their markers must match the circles,
      // even with a static symbol_size the size scale has to override
      const size_values = [3, 20, 45, 60, 97]
      const plot = await mount_sized_scatter_plot({
        series: [
          bubbles(size_values, { markers: `points`, point_style: { symbol_size: 400 } }),
        ],
        size_legend: { title: `Atoms` },
        color_bar: null,
        marker_renderer: `svg`,
      })
      const wrapper = query(plot, `.size-legend-wrapper`)
      expect(wrapper.getAttribute(`data-decoration-location`)).toBe(`interior`)
      expect(wrapper.hasAttribute(`data-export-overlay`)).toBe(true)
      expect(wrapper.querySelector(`.title`)?.textContent).toBe(`Atoms`)
      const labels = [...wrapper.querySelectorAll(`text:not(.title)`)].map((el) =>
        el.textContent?.trim(),
      )
      expect(labels).toStrictEqual([`20`, `60`, `80`])
      const legend_radii = [...wrapper.querySelectorAll(`circle`)].map((circle) =>
        Number(circle.getAttribute(`r`)),
      )
      const markers = [...plot.querySelectorAll(`.marker`)]
      expect(markers).toHaveLength(5)
      // Marker paths carry 3 decimals (d3-path rounding), so agree to half the last digit
      for (const [legend_idx, data_idx] of [
        [0, 1],
        [1, 3],
      ]) {
        expect(legend_radii[legend_idx]).toBeCloseTo(marker_radius(markers[data_idx]), 3)
      }
    })

    test.each([
      [`no size values`, [{ x: [0, 1, 2], y: [0, 1, 2] }], {}, {}],
      [`one distinct size`, [bubbles([4, 4, 4])], {}, {}],
      [`only non-finite sizes`, [bubbles([null, null])], {}, {}],
      [
        `sizes only in a hidden series`,
        [bubbles([1, 9], { visible: false }), { x: [0], y: [0] }],
        {},
        {},
      ],
      [`size_legend null`, [bubbles([1, 5, 9])], null, {}],
      // The legend explains marker sizes, so it goes with the markers
      [`line-only markers`, [bubbles([1, 5, 9], { markers: `line` })], {}, {}],
      [`points hidden`, [bubbles([1, 5, 9])], {}, { show_points: false }],
    ] as const)(`hidden with %s`, async (_name, series, size_legend, styles) => {
      const plot = await mount_sized_scatter_plot({ series: [...series], size_legend, styles })
      expect(plot.querySelector(`.size-legend-wrapper`)).toBeNull()
    })

    test(`property dropdown replaces the title and stays when there are no circles to show`, async () => {
      const on_property_change = vi.fn()
      const property_options = [
        { key: `mass`, label: `Mass`, unit: `u` },
        { key: `sites`, label: `N<sub>sites</sub>` },
      ]
      const size_legend = {
        title: `Atoms`,
        property_options,
        selected_property_key: `mass`,
        on_property_change,
      }
      const state = $state({ series: [bubbles([4, 4, 4])], size_legend })
      const plot = await mount_sized_scatter_plot(bind_props({ color_bar: null }, state))
      const wrapper = query(plot, `.size-legend-wrapper`)
      const trigger = query<HTMLButtonElement>(wrapper, `button`)
      expect(trigger.textContent).toContain(`Mass (u)`)
      expect(wrapper.querySelector(`svg`)).toBeNull()

      trigger.click()
      await tick()
      const options = [...document.querySelectorAll<HTMLElement>(`[role="option"]`)]
      expect(options.map((option) => option.textContent?.trim())).toStrictEqual([
        `Mass (u)`,
        `Nsites`,
      ])
      options[1].click()
      expect(on_property_change).toHaveBeenCalledExactlyOnceWith(`sites`)
      // the caller commits the pick
      state.series = [bubbles([1, 5, 9])]
      state.size_legend.selected_property_key = `sites`
      await tick()
      expect(trigger.textContent).toContain(`Nsites`)
      expect(wrapper.querySelectorAll(`circle`).length).toBeGreaterThan(1)
      expect(wrapper.querySelector(`.title`)).toBeNull()
    })

    test(`size legend and text annotation are placed clear of the colorbar and each other`, async () => {
      const plot = await mount_sized_scatter_plot({
        series: [bubbles([1, 4, 9, 16, 25], { color_values: [1, 2, 3, 4, 5] })],
        annotation: `MAE = 0.12 eV\nR² = 0.98`,
      })
      const anno = query(plot, `.plot-annotation`)
      expect(anno.textContent?.trim()).toBe(`MAE = 0.12 eV\nR² = 0.98`)
      const [size_rect, colorbar_rect, anno_rect] = [
        `.size-legend-wrapper`,
        `.colorbar-wrapper`,
        `.plot-annotation`,
      ].map((selector) => solved_decoration_rect(query(plot, selector)))
      expect(size_rect.width).toBeGreaterThan(0)
      expect(anno_rect.width).toBeGreaterThan(0)
      for (const [rect_a, rect_b] of [
        [size_rect, colorbar_rect],
        [anno_rect, colorbar_rect],
        [anno_rect, size_rect],
      ])
        expect(rects_overlap(rect_a, rect_b)).toBe(false)
    })

    test(`size legend gives way to auto-placed point labels`, async () => {
      const rects = async (auto_placement: boolean) => {
        // the label reaches from the second point into the free top-right corner
        const series = bubbles([1, 4, 9, 16], {
          x: [0, 1, 2, 4],
          y: [1, 4, 2, 0],
          point_label: [``, `model name `.repeat(5), ``, ``].map((text) => ({
            text,
            auto_placement,
          })),
        })
        const plot = await mount_sized_scatter_plot({ series: [series], color_bar: null })
        return solved_decoration_rect(query(plot, `.size-legend-wrapper`))
      }
      const [unlabeled, labeled] = [await rects(false), await rects(true)]
      expect(rects_overlap(labeled, unlabeled)).toBe(false)
    })

    // an axis edit that keeps both scales (a label) doesn't recompute the overlays
    test(`parity metrics follow legend toggles and join a text annotation`, async () => {
      const series = [
        { x: [1, 2, 3], y: [1, 2, 3], label: `exact` },
        { x: [1, 2, 3], y: [2, 3, 4], label: `off by one` },
      ]
      const with_parity = vi.spyOn(parity, `with_parity`)
      const state = $state({ x_axis: { label: `a` } })
      const plot = await mount_sized_scatter_plot(
        bind_props(
          {
            series,
            annotation: `Model A`,
            parity: { metrics: [`MAE` as const] },
            show_legend: true,
          },
          state,
        ),
      )
      const badge = () => query(plot, `.plot-annotation`).textContent?.trim()
      expect(badge()).toBe(`Model A\nMAE = 0.5`)
      expect(with_parity).toHaveBeenCalledWith(
        series.map((srs) => expect.objectContaining(srs)),
        { metrics: [`MAE`] },
        { x: `linear`, y: `linear` },
        expect.objectContaining({ annotation: `Model A` }),
      )
      with_parity.mockClear()
      state.x_axis = { label: `b` }
      flushSync()
      expect(with_parity).not.toHaveBeenCalled()
      plot.querySelectorAll<HTMLElement>(`.legend-item`)[1].click()
      await tick()
      expect(badge()).toBe(`Model A\nMAE = 0`)
      // the badge gets the shared chip box (happy-dom drops nested CSS: read the injected sheet)
      const css = document.head.innerHTML.replaceAll(/\s+/g, ` `)
      expect(css).toContain(`background: var(--plot-annotation-bg, var(--chip-bg))`)
    })

    test(`parity skips auto-assigned y2 series and keeps the caller's ref-line events`, async () => {
      const [on_ref_line_click, on_ref_line_hover] = [vi.fn(), vi.fn()]
      const plot = await mount_sized_scatter_plot({
        // a second unit moves to y2, so only the eV series counts
        series: [
          { x: [1, 2, 3], y: [1, 2, 3], unit: `eV` },
          { x: [1, 2, 3], y: [100, 200, 300], unit: `GPa` },
        ],
        ref_lines: [{ type: `horizontal`, y: 2, id: `mine` }],
        on_ref_line_click,
        on_ref_line_hover,
        parity: { metrics: [`MAE`] },
      })
      expect(query(plot, `.plot-annotation`).textContent?.trim()).toBe(`MAE = 0`)
      const lines = [...plot.querySelectorAll(`.reference-line`)]
      expect(lines.length).toBeGreaterThan(1) // the caller's line plus parity's
      for (const line of lines) {
        line.dispatchEvent(mouse(`click`))
        line.dispatchEvent(mouse(`mouseenter`))
      }
      // parity's lines are not the caller's: no clicks, and hovering one reports none of theirs
      const ids = (calls: unknown[][]) =>
        calls.map(([event]) => (event as { line_id?: string } | null)?.line_id ?? null)
      expect(ids(on_ref_line_click.mock.calls)).toStrictEqual([`mine`])
      expect(ids(on_ref_line_hover.mock.calls).filter(Boolean)).toStrictEqual([`mine`])
      expect(ids(on_ref_line_hover.mock.calls).at(-1)).toBeNull()
    })

    test(`a reference line's tooltip replaces the nearest point's while hovered`, async () => {
      const on_point_hover = vi.fn()
      const plot = await mount_sized_scatter_plot({
        series: [{ x: [1, 2, 3], y: [1, 2, 3] }],
        ref_lines: [{ type: `vertical`, x: 2, tooltip: `cutoff` }],
        hover_config: { threshold_px: 1000 },
        on_point_hover,
      })
      const line = query(plot, `.reference-line`)
      const tooltips = () =>
        [...plot.querySelectorAll(`.plot-tooltip`)].map((node) => node.textContent?.trim())
      const move = async (target: Element) => {
        await fire(target, mouse(`mousemove`, { clientX: 200, clientY: 150 }))
        await next_animation_frame()
        await tick()
      }
      await move(query(plot, `svg[role=application]`))
      expect(tooltips()).toStrictEqual([expect.stringMatching(/^x: 2\s*y: 2$/)])
      await fire(line, mouse(`mouseenter`))
      await move(line)
      await move(line)
      expect(tooltips()).toStrictEqual([`cutoff`])
      // the point was left once, not on every move along the line
      expect(on_point_hover.mock.calls.filter(([event]) => event === null)).toHaveLength(1)
      // panning along the line hides it
      const press = { pointerId: 1, button: 0, clientX: 200, clientY: 150 }
      await fire(line, pointer(`pointerdown`, { ...press, buttons: 1, shiftKey: true }))
      await move(line)
      expect(tooltips()).toStrictEqual([])
      await fire(line, pointer(`pointerup`, press))
      await fire(line, mouse(`mouseleave`))
      await move(query(plot, `svg[role=application]`))
      expect(tooltips()).toStrictEqual([expect.stringMatching(/^x: 2\s*y: 2$/)])
      // focus opens it until the pointer moves elsewhere
      line.focus()
      await tick()
      expect(tooltips()).toStrictEqual([`cutoff`])
      await move(query(plot, `svg[role=application]`))
      expect(tooltips()).toStrictEqual([expect.stringMatching(/^x: 2\s*y: 2$/)])
      line.blur()
      // in the middle of the line, where it stays through a zoom
      const offset_from_line = () => {
        const { left, top } = query(plot, `.plot-tooltip`).style
        const [x1, y1, x2, y2] = [`x1`, `y1`, `x2`, `y2`].map((key) =>
          Number(query(line, `line`).getAttribute(key)),
        )
        const [x, y] = [left, top].map((value) => Number(value.replace(`px`, ``)))
        return { x1, x: x - (x1 + x2) / 2, y: y - (y1 + y2) / 2 }
      }
      line.focus()
      await tick()
      const before = offset_from_line()
      expect(Math.hypot(before.x, before.y)).toBeLessThan(30)
      // happy-dom drops mouse fields from a WheelEvent's init
      const zoom = { ctrlKey: true, clientX: 100, clientY: 150 }
      const wheel = Object.assign(new WheelEvent(`wheel`, { deltaY: -20 }), zoom)
      await fire(query(plot, `svg[role=application]`), wheel)
      const after = offset_from_line()
      expect(Math.abs(after.x1 - before.x1)).toBeGreaterThan(5)
      expect(after.x).toBeCloseTo(before.x, 6)
      expect(after.y).toBeCloseTo(before.y, 6)
      line.blur()
    })

    test(`point_density keeps a hovered point through a recompute`, async () => {
      const state = $state<{
        x_axis: { label: string; scale_type?: `arcsinh` }
        tooltip_point: ScatterProps[`tooltip_point`]
      }>({ x_axis: { label: `a` }, tooltip_point: null })
      // data order differs from density order, which point lookups must not assume
      const series = [{ x: [5, 0, 0.1, 0.05, 9], y: [5, 0, 0.1, 0.08, 9] }]
      await mount_sized_scatter_plot(
        bind_props({ series, point_density: true, color_bar: null, hovered: true }, state),
      )
      state.tooltip_point = { x: 0.05, y: 0.08, series_idx: 0, point_idx: 3 }
      flushSync()
      state.x_axis = { label: `b`, scale_type: `arcsinh` } // the KDE runs in display space
      flushSync()
      expect(state.tooltip_point).toMatchObject({ x: 0.05, y: 0.08, point_idx: 3 })
    })

    // The KDE is the costly part (~0.1 s per 1M points): label edits and legend toggles reuse
    // it, a scale change reruns it in the new display space, and an inferred log axis counts;
    // an axis edit that keeps every scale must not rebuild the points either. Two series share
    // one x column, as a DataFrame's do, without evicting each other's densities.
    test(`point_density reruns the KDE only for new data or display scales`, async () => {
      const x_col = [1, 10, 100]
      const series = [
        { x: x_col, y: [1, 1e3, 1e6], axis_group: `energy` },
        { x: x_col, y: [1e6, 1e3, 1], axis_group: `energy` },
      ]
      const state = $state<{ x_axis: { label: string; scale_type?: `log` } }>({
        x_axis: { label: `a` },
      })
      // raw: a deep $state proxy would wrap the shared x column once per series
      let shown = $state.raw<DataSeries[]>(series)
      const props = {
        point_density: true,
        get series() {
          return shown
        },
      }
      const point_densities = vi.spyOn(contours, `point_densities`)
      const materialize = vi.spyOn(scatter_data, `materialize_series_points`)
      await mount_sized_scatter_plot(bind_props(props, state))
      const kde_inputs = () =>
        point_densities.mock.calls.map(([xs, ys]) => [Array.from(xs), Array.from(ys)])
      // y spans 6 decades of one axis_group, so it is inferred log (forward = ln)
      const log_ys = series.map(({ y }) => y.map(Math.log))
      const linear_runs = log_ys.map((log_y) => [x_col, log_y])
      expect(kde_inputs()).toStrictEqual(linear_runs)
      expect(materialize).toHaveBeenCalledWith(
        series.map((srs) => expect.objectContaining(srs)),
      )
      materialize.mockClear()
      state.x_axis = { label: `b` }
      flushSync()
      expect(kde_inputs()).toHaveLength(2)
      expect(materialize).not.toHaveBeenCalled()
      for (const visible of [false, true]) {
        shown = [series[0], { ...series[1], visible }] // a legend toggle
        flushSync()
      }
      expect(kde_inputs()).toHaveLength(2)
      state.x_axis = { label: `b`, scale_type: `log` }
      flushSync()
      const log_x = x_col.map(Math.log)
      expect(kde_inputs()).toStrictEqual([
        ...linear_runs,
        ...log_ys.map((log_y) => [log_x, log_y]),
      ])
    })

    // in-place edits keep the arrays' identity (the cache key) but must not reuse old densities
    test(`point_density reruns the KDE after in-place coordinate edits`, async () => {
      const series = $state([{ x: [0, 1, 2], y: [0, 1, 2] }])
      const point_densities = vi.spyOn(contours, `point_densities`)
      await mount_sized_scatter_plot({ series, point_density: true })
      expect(point_densities).toHaveBeenCalledTimes(1)
      series[0].x[2] = 5
      flushSync()
      series[0].x.push(7)
      series[0].y.push(7)
      flushSync()
      const kde_xs = point_densities.mock.calls.map(([xs]) => Array.from(xs))
      expect(kde_xs).toStrictEqual([
        [0, 1, 2],
        [0, 1, 5],
        [0, 1, 5, 7],
      ])
    })

    test(`point_density colors points by density and draws the outlier first`, async () => {
      const plot = await mount_sized_scatter_plot({
        series: [{ x: [0, 0.1, 0.05, 0.12, 9], y: [0, 0.1, 0.08, 0.02, 9] }],
        point_density: { bandwidth: 0.05 },
      })
      const markers = [...plot.querySelectorAll(`.marker`)]
      const x_px = markers.map((_, idx) => marker_position(plot, idx).x)
      expect(x_px[0]).toBe(Math.max(...x_px))
      expect(new Set(markers.map(marker_fill)).size).toBeGreaterThan(1)
      expect(query(plot, `.colorbar .title-row`).textContent?.trim()).toBe(
        `Relative point density`,
      )
    })

    test(`a CSS-hidden legend leaves its corner to the size legend`, async () => {
      const series = [bubbles([1, 5, 9], { label: `a` }), bubbles([2, 6], { label: `b` })]
      const shown = await mount_sized_scatter_plot({ series, color_bar: null })
      const hidden = await mount_sized_scatter_plot({
        series,
        color_bar: null,
        legend: { style: `display: none` },
      })
      expect(query(shown, `.legend`).getAttribute(`data-decoration-x`)).not.toBeNull()
      expect(query(hidden, `.legend`).getAttribute(`data-decoration-x`)).toBeNull()
      expect(query(hidden, `.size-legend-wrapper`).dataset.decorationLocation).toBe(`interior`)
    })

    test(`wrapper_style pins it outside the solver`, async () => {
      const plot = await mount_sized_scatter_plot({
        series: [bubbles([1, 5, 9])],
        size_legend: { wrapper_style: `right: 4px; bottom: 4px;` },
      })
      const wrapper = query(plot, `.size-legend-wrapper`)
      expect(wrapper.getAttribute(`style`)).toBe(`right: 4px; bottom: 4px;`)
      expect(wrapper.hasAttribute(`data-decoration-location`)).toBe(false)
      expect(wrapper.querySelectorAll(`circle`)).toHaveLength(3)
    })
  })

  describe(`error bars`, () => {
    // One path per series holds every bar, so bars are counted by their subpaths:
    // each bar emits exactly three M commands (two caps and the shaft).
    const n_bars = (plot: HTMLElement) =>
      [...plot.querySelectorAll(`path.error-bars`)]
        .map((path) => (path.getAttribute(`d`) ?? ``).match(/M/g)?.length ?? 0)
        .reduce((sum, n_moves) => sum + n_moves, 0) / 3

    test.each([
      [`symmetric scalar`, [{ y_error: 1 }], 5, 1],
      [`per-point array`, [{ y_error: [1, 2, 3, 4, 5] }], 5, 1],
      [`asymmetric`, [{ y_error: { lower: 1, upper: 2 } }], 5, 1],
      [`both axes`, [{ x_error: 1, y_error: 1 }], 10, 1],
      [`two series`, [{ y_error: 1 }, { y_error: 2 }], 10, 2],
      [`no error declared`, [{}], 0, 0],
      // A zero-width bar is not drawn at all, rather than a degenerate zero-length path
      [`all-zero error`, [{ y_error: 0 }], 0, 0],
    ])(`%s renders %i bars in %i path(s)`, async (_name, error_props, expected, n_paths) => {
      const series = error_props.map((props) => ({ ...basic, ...props }))
      const plot = await mount_sized_scatter_plot({ series })
      expect(n_bars(plot)).toBe(expected)
      expect(plot.querySelectorAll(`path.error-bars`)).toHaveLength(n_paths)
    })

    test.each([
      [{ fill: `none`, stroke: `teal` }, undefined, `teal`],
      [{ fill: `red`, fill_opacity: 0, stroke: `teal` }, undefined, `teal`],
      [{ fill: `red`, stroke: `teal` }, undefined, `red`],
      [{ fill: `red` }, `black`, `black`],
    ])(
      `point style %j with error_color %s: %s bars`,
      async (point_style, error_color, color) => {
        const series = [{ ...basic, point_style, y_error: 1, error_color }]
        const plot = await mount_sized_scatter_plot({ series })
        expect(plot.querySelector(`path.error-bars`)?.getAttribute(`stroke`)).toBe(color)
      },
    )

    test(`bar spans the point's value +/- its error and the axis reaches it`, async () => {
      // Single point at y=5 with +/-100 forces the y range to include 105
      const plot = await mount_sized_scatter_plot({
        series: [{ x: [1], y: [5], y_error: 100 }],
      })
      const bar = plot.querySelector(`path.error-bars`)
      const nums = (bar?.getAttribute(`d`) ?? ``).match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []
      // The bar must have non-zero pixel height, i.e. both ends are on the canvas
      const y_values = nums.filter((_, idx) => idx % 2 === 1)
      expect(Math.max(...y_values) - Math.min(...y_values)).toBeGreaterThan(1)
    })

    // Only the ±100 band can put 100 on this axis.
    test.each([true, false])(`axis reaches an error band when visible=%s`, async (visible) => {
      const plot = await mount_sized_scatter_plot({
        series: [
          { x: [1, 2], y: [5, 5], markers: `line`, visible },
          { x: [1, 2], y: [4, 6], markers: `line` },
        ],
        error_bands: [{ series: { series_idx: 0 }, error: 100 }],
      })
      expect(plot.querySelector(`.y-axis`)?.textContent?.includes(`100`)).toBe(visible)
    })

    // An exact auto range would put the outer markers and their caps on the frame, where the
    // plot-area clip cuts them in half, even at nice tick values
    test.each([
      [`default markers`, {}, 2.75],
      [`large markers`, { point_style: { radius: 12, stroke_width: 2 } }, 13],
      [`sized markers`, { size_values: [1, 2] }, 10.25],
      // the unsized point keeps its style's radius, past the size scale's largest
      [
        `mixed sized and unsized markers`,
        { size_values: [1, Number.NaN], point_style: { radius: 12, stroke_width: 2 } },
        13,
      ],
      // a d3 triangle reaches 1.555 r from its centre, past the circle radius
      [
        `triangles`,
        { point_style: { radius: 8, symbol_type: `Triangle` as const } },
        1.555 * 8 + 0.5,
      ],
      // snapping a zero end to 0 would halve the marker sitting on it
      [
        `markers on zero`,
        { x: [0, 200], y: [0, 240], y_error: { lower: [0, 10], upper: [10, 0] } },
        2.75,
      ],
    ])(
      `%s and caps at the data extremes draw inside the frame`,
      async (_name, extra, extent) => {
        const plot = await mount_sized_scatter_plot({
          ...bare,
          series: [
            {
              x: [175, 200],
              y: [200, 240],
              y_error: { lower: [5, 10], upper: [10, 0] },
              ...extra,
            },
          ],
        })
        const { x, y, width, height } = clip_rect(plot)
        // Markers reach `extent` past their centre; every vertex of the bars' M/H/V path, caps
        // included, half the 1px bar stroke
        const bar_vertices: { x: number; y: number }[] = []
        const bar_path = plot.querySelector(`path.error-bars`)?.getAttribute(`d`) ?? ``
        for (const { groups } of bar_path.matchAll(/(?<cmd>[MHV])(?<args>[^MHV]+)/g)) {
          const { cmd, args } = groups ?? {}
          const nums = args.split(`,`).map(Number)
          const prev = bar_vertices.at(-1) ?? { x: Number.NaN, y: Number.NaN }
          if (cmd === `M`) bar_vertices.push({ x: nums[0], y: nums[1] })
          else if (cmd === `H`) bar_vertices.push({ x: nums[0], y: prev.y })
          else bar_vertices.push({ x: prev.x, y: nums[0] })
        }
        const boxes = [
          ...[0, 1].map((idx) => [marker_position(plot, idx), extent] as const),
          ...bar_vertices.map((vertex) => [vertex, 0.5] as const),
        ]
        expect(boxes.length).toBeGreaterThan(2)
        // ranges leave the outermost marks exactly their reach, so allow float round-off
        const eps = 1e-9
        for (const [center, half] of boxes) {
          expect(center.x - half).toBeGreaterThanOrEqual(x - eps)
          expect(center.x + half).toBeLessThanOrEqual(x + width + eps)
          expect(center.y - half).toBeGreaterThanOrEqual(y - eps)
          expect(center.y + half).toBeLessThanOrEqual(y + height + eps)
        }
      },
    )
  })

  test(`a line-only series keeps its zero ends on the frame`, async () => {
    const plot = await mount_sized_scatter_plot({
      ...bare,
      series: [{ x: [0, 1, 2, 3], y: [0, 8, 1, 9], markers: `line` }],
      line_tween: { duration: 0 },
    })
    const { x, y, height } = clip_rect(plot)
    const line_d = query(plot_svg(plot), `path[fill="none"][d^="M"]`).getAttribute(`d`) ?? ``
    const [start_x, start_y] = (line_d.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number)
    expect(start_x).toBeCloseTo(x, 9)
    expect(start_y).toBeCloseTo(y + height, 9)
  })

  test.each([
    { desc: `plain`, extra: {}, max_scans: 0 },
    { desc: `interactive`, extra: { on_point_click: () => {} }, max_scans: 3 },
  ])(
    `hovering $desc points rescans roving marks at most $max_scans times`,
    async ({ extra, max_scans }) => {
      const state = $state<{ tooltip_point: ScatterProps[`tooltip_point`] }>({
        tooltip_point: null,
      })
      const props = { series: [basic], marker_renderer: `svg` as const, hovered: true }
      await mount_sized_scatter_plot(bind_props({ ...props, ...extra }, state))
      await tick()
      const scan_spy = vi.spyOn(Element.prototype, `querySelectorAll`)
      for (const point_idx of [0, 1, 2]) {
        const [x_val, y_val] = [basic.x[point_idx], basic.y[point_idx]]
        state.tooltip_point = { x: x_val, y: y_val, series_idx: 0, point_idx }
        await flush_render()
      }
      const roving_scans = scan_spy.mock.calls.filter(([selector]) =>
        selector.includes(`data-roving-key`),
      )
      expect(roving_scans.length).toBeLessThanOrEqual(max_scans)
    },
  )

  test(`reports intrinsic layout before applying facet ranges, padding, and visibility`, async () => {
    const report_layout = vi.fn()
    const update_range = vi.fn()
    const facet_layout: FacetLayoutContext = {
      padding: { t: 17, b: 47, l: 83, r: 29 },
      ranges: { x: [-100, 100], y: [-200, 200] },
      axis_visibility: { x: false, x2: false, y: true, y2: false },
      report_layout,
      update_range,
    }
    const plot = await mount_sized_scatter_plot({
      series: [basic],
      padding: { t: 7, b: 11, l: 13, r: 17 },
      facet_layout,
      show_controls: false,
      legend: null,
    })
    // Radius 5 plus half a 0.5px stroke, with padding deducted from the 400 × 300 plot.
    const reach = 5.25
    const [pad_x, pad_y] = [
      [370, 4],
      [282, 6],
    ].map(([axis_px, span]) => (span * reach) / (axis_px - 2 * reach))
    const report = {
      padding: { t: 7, b: 11, l: 13, r: 17 },
      shared_xy_range: false,
      ranges: {
        x: [expect.closeTo(1 - pad_x, 12), expect.closeTo(5 + pad_x, 12)],
        x2: [0, 1],
        y: [expect.closeTo(2 - pad_y, 12), expect.closeTo(8 + pad_y, 12)],
        y2: [0, 1],
      },
    }
    await vi.waitFor(() => expect(report_layout.mock.lastCall).toStrictEqual([report]))
    expect(clip_rect(plot)).toStrictEqual({ x: 83, y: 17, width: 288, height: 236 })
    expect(plot.querySelector(`.x-axis`)).toBeNull()
    expect(plot.querySelector(`.y-axis`)).not.toBeNull()
    expect(update_range).not.toHaveBeenCalled()
  })

  const padding_state = () => {
    const state = $state<{ resolved_padding?: Required<Sides> }>({
      resolved_padding: undefined,
    })
    return state
  }
  test(`resolved_padding raises explicit top/bottom to what the axis titles need`, async () => {
    const state = padding_state()
    const padding = { t: 7, b: 11, l: 13, r: 17 }
    const x_axis = { label: `Electron density of states per unit energy (states/eV)` }
    await mount_sized_scatter_plot(bind_props({ series: [basic], padding, x_axis }, state))
    await vi.waitFor(() => expect(state.resolved_padding?.b).toBeGreaterThan(padding.b))
    expect(state.resolved_padding).toMatchObject({ t: 7, l: 13, r: 17 })
  })

  // An unmeasured (0x0, e.g. in an inactive tab) legend's placeholder size would inflate the
  // pad, which synced-axes hosts only ever raise: report only once the legend has a box
  test(`resolved_padding waits for the legend to be laid out`, async () => {
    const state = padding_state()
    const legend_box = $state({ width: 0, height: 0 })
    mock_legend_box(legend_box)
    const props = {
      series: labeled_series(`A`, `B`),
      padding: { t: 7, b: 11, l: 13, r: 17 },
      // a new legend style re-runs the measurement, as its ResizeObserver would in a browser
      get legend() {
        return { style: `--box: ${legend_box.width}px` }
      },
    }
    await mount_sized_scatter_plot(bind_props(props, state))
    await flush_render()
    expect(document.querySelector(`.legend`)).not.toBeNull()
    expect(state.resolved_padding).toBeUndefined()
    Object.assign(legend_box, { width: 120, height: 60 })
    await vi.waitFor(() => expect(state.resolved_padding).toMatchObject({ l: 13, r: 17 }))
  })

  test(`resolved_padding fed back into the plot settles instead of looping`, async () => {
    const state = padding_state()
    const error_spy = vi.spyOn(console, `error`).mockImplementation(() => {})
    const props = {
      series: [{ ...basic, color_values: [1, 2, 3, 4, 5] }],
      padding: { r: 70 },
      // the scatter-plot demo sizes its external color bar from the bound padding
      get color_bar() {
        const { t = 0, b = 0 } = state.resolved_padding ?? {}
        return { wrapper_style: `position: absolute; height: calc(100% - ${t + b}px)` }
      },
    }
    await mount_sized_scatter_plot(bind_props(props, state))
    await flush_render()
    expect(state.resolved_padding?.r).toBe(70)
    expect(error_spy.mock.calls.flat().join(` `)).not.toContain(`effect_update_depth_exceeded`)
  })

  test(`a title's room is part of the padding a host shares back, not added to it again`, async () => {
    const state = padding_state()
    const error_spy = vi.spyOn(console, `error`).mockImplementation(() => {})
    const alone = await mount_sized_scatter_plot({ series: [basic], title: `Bonding` })
    const { y: own_top } = clip_rect(alone)
    const untitled = await mount_sized_scatter_plot({ series: [basic] })
    expect(own_top).toBeGreaterThan(clip_rect(untitled).y + 10) // the title takes room
    const props = {
      series: [basic],
      title: `Bonding`,
      get padding() {
        const { t, b } = state.resolved_padding ?? {}
        return { t, b }
      },
    }
    const shared = await mount_sized_scatter_plot(bind_props(props, state))
    await flush_render()
    expect(error_spy.mock.calls.flat().join(` `)).not.toContain(`effect_update_depth_exceeded`)
    expect(state.resolved_padding?.t).toBe(own_top)
    expect(clip_rect(shared).y).toBe(own_top)
  })

  test(`draws a current-frame guide through the plot area`, async () => {
    const plot = await mount_sized_scatter_plot({ series: [basic], current_x_value: 3 })
    const clip = clip_rect(plot)
    const guide = query(plot, `.current-frame-guide`)
    expect(guide.getAttribute(`x1`)).toBe(guide.getAttribute(`x2`))
    expect(Number(guide.getAttribute(`x1`))).toBeGreaterThan(clip.x)
    expect(Number(guide.getAttribute(`x1`))).toBeLessThan(clip.x + clip.width)
    expect([guide.getAttribute(`y1`), guide.getAttribute(`y2`)]).toStrictEqual([
      String(clip.y),
      String(clip.y + clip.height),
    ])
    expect(plot.querySelector(`.current-frame-indicator`)).not.toBeNull()
  })

  describe(`marker_renderer`, () => {
    const labelled_series = (point_idx = 3) => ({
      ...dense,
      point_label: dense.x.map((_, idx) =>
        idx === point_idx ? { text: `tagged` } : { text: undefined },
      ),
    })
    test.each([
      [`auto`, 40, false],
      [`svg`, 40, false],
      [`canvas`, 40, true],
      [`auto`, 1000, false],
      [`auto`, 1001, true],
    ] as const)(`%s, %i points: canvas %s`, async (renderer, n_points, canvas) => {
      const coords = Array.from({ length: n_points }, (_, idx) => idx)
      const build = vi.spyOn(canvas_markers, `create_marker_batch`)
      const plot = await mount_sized_scatter_plot({
        series: [{ x: coords, y: coords }],
        marker_renderer: renderer,
      })
      expect(Boolean(plot.querySelector(`canvas.marker-canvas`))).toBe(canvas)
      expect(plot.querySelectorAll(`path.marker`)).toHaveLength(canvas ? 0 : n_points)
      // one batch per mount: none for the unmeasured plot of the first render
      expect(build.mock.calls.filter(([capacity]) => capacity > 0)).toHaveLength(
        Number(canvas),
      )
    })

    // Canvas lifts only valid selections into SVG.
    test.each([
      [`svg`, { series_idx: 0, point_idx: 39 }, 1],
      [`svg`, { series_idx: 0, point_idx: 40 }, 0],
      [`svg`, { series_idx: 0, point_idx: -1 }, 0],
      [`svg`, { series_idx: 1, point_idx: 0 }, 0],
      [`canvas`, { series_idx: 0, point_idx: 39 }, 1],
      [`canvas`, { series_idx: 7, point_idx: 1e6 }, 0],
    ] as const)(
      `%s selected_point %o rings %i point`,
      async (renderer, selected_point, rings) => {
        const plot = await mount_sized_scatter_plot({
          series: [dense],
          marker_renderer: renderer,
          selected_point,
        })
        expect(plot.querySelectorAll(`circle.effect-ring.selected`)).toHaveLength(rings)
        expect(plot.querySelectorAll(`path.marker`)).toHaveLength(
          renderer === `canvas` ? rings : dense.x.length,
        )
      },
    )

    test(`renders SVG overlays without redrawing the base canvas on hover`, async () => {
      let arcs_since_clear = 0
      const canvas_clip = vi.fn()
      const canvas_rect = vi.fn()
      const clear_rect = vi.fn(() => (arcs_since_clear = 0))
      mock_canvas_context({
        clearRect: clear_rect,
        arc: vi.fn(() => arcs_since_clear++),
        clip: canvas_clip,
        rect: canvas_rect,
      })
      const point_idx = 3
      const selected_point = { series_idx: 0, point_idx }
      const overlaid = await mount_canvas({
        series: [labelled_series(point_idx)],
        selected_point,
        tooltip_point: { x: dense.x[point_idx], y: dense.y[point_idx], ...selected_point },
      })
      expect(overlaid.querySelectorAll(`path.marker`)).toHaveLength(1)
      const group = query(overlaid, `path.marker`).closest(`g[data-series-id]`)
      expect(group?.getAttribute(`clip-path`)).toBeNull()
      expect(arcs_since_clear).toBe(dense.x.length - 1)
      expect(canvas_rect).not.toHaveBeenCalled()
      expect(canvas_clip).not.toHaveBeenCalled()
      const label_text = overlaid.querySelector(`text.label-text`)
      expect(label_text?.textContent).toBe(`tagged`)
      // labels in dense plots opt into a halo through CSS, drawn under the glyphs
      expect(label_text?.getAttribute(`stroke`)).toBe(`var(--scatter-point-label-halo, none)`)
      expect(label_text?.getAttribute(`paint-order`)).toBe(`stroke`)
      expect(overlaid.querySelector(`circle.effect-ring.selected`)).not.toBeNull()
      const canvas = query<HTMLCanvasElement>(overlaid, `canvas.marker-canvas`)
      expect(canvas.parentElement?.tagName.toLowerCase()).toBe(`foreignobject`)
      const ratio = globalThis.devicePixelRatio ?? 1
      expect([canvas.width, canvas.height]).toStrictEqual([
        Math.round(400 * ratio),
        Math.round(300 * ratio),
      ])
      expect(canvas.style.width).toBe(`400px`)
      // export repaints the markers on a fresh canvas at 2x via the registered painter
      vi.spyOn(HTMLCanvasElement.prototype, `toDataURL`).mockImplementation(function (
        this: HTMLCanvasElement,
      ) {
        return `data:image/png;base64,${btoa(`${this.width}x${this.height}`)}`
      })
      const exported = new DOMParser().parseFromString(
        await (await export_figure(plot_svg(overlaid), { format: `svg` })).text(),
        `image/svg+xml`,
      )
      const image = query(exported, `image[href="data:image/png;base64,${btoa(`800x600`)}"]`)
      expect(
        query(exported, `g[clip-path] path`).compareDocumentPosition(image) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
      const overlay_marker = [...exported.querySelectorAll(`path`)].at(-1)
      if (!overlay_marker) throw new Error(`exported overlay marker missing`)
      expect(
        image.compareDocumentPosition(overlay_marker) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
      const state = $state<{
        tooltip_point: ScatterProps[`tooltip_point`]
        selection: SelectedMark[]
        marker_renderer: `canvas` | `svg`
      }>({ tooltip_point: null, selection: [], marker_renderer: `canvas` })
      const hover_plot = await mount_sized_scatter_plot(bind_props({ series: [dense] }, state))
      const draws_before_hover = clear_rect.mock.calls.length
      state.tooltip_point = { x: dense.x[4], y: dense.y[4], series_idx: 0, point_idx: 4 }
      await flush_render()
      expect(clear_rect).toHaveBeenCalledTimes(draws_before_hover)
      expect(hover_plot.querySelectorAll(`path.marker`)).toHaveLength(1)
      // The hovered overlay is filled so canvas hovers and the keyboard cursor stay visible
      const hovered_fill = query(hover_plot, `path.marker`).getAttribute(`fill`)
      expect(hovered_fill).toMatch(/^var\(--point-fill-color/)
      // Empty selection must stay reactive when points enter/leave the SVG overlay.
      for (const selected of [[4, 5], []]) {
        state.selection = selected.map((idx) => ({ series_idx: 0, point_idx: idx }))
        await flush_render()
        expect(arcs_since_clear).toBe(dense.x.length - selected.length)
        expect(hover_plot.querySelectorAll(`path.marker`)).toHaveLength(selected.length || 1)
      }
      const removed_canvas = query(hover_plot, `canvas`)
      state.marker_renderer = `svg`
      await flush_render()
      expect(removed_canvas.parentNode).toBeNull()
      expect(hover_plot.querySelector(`canvas`)).toBeNull()
      state.marker_renderer = `canvas`
      await flush_render()
      expect(query(hover_plot, `canvas`)).not.toBe(removed_canvas)
    })

    test(`disables point tweening for canvas overlays`, async () => {
      mock_canvas_context()
      const tweened = await mount_canvas({
        selected_point: { series_idx: 0, point_idx: 5 },
        point_tween: { duration: 60_000 },
      })
      const clip = clip_rect(tweened)
      const { x: coord_x, y: coord_y } = marker_position(tweened, 0)
      expect(
        Math.hypot(coord_x - (clip.x + clip.width / 2), coord_y - (clip.y + clip.height / 2)),
      ).toBeGreaterThan(10)
      expect(tweened.querySelector(`circle.effect-ring.selected`)).not.toBeNull()
    })

    // Marker styles are built per data change, so a pan frame only re-projects: the colour
    // scale runs once per point at mount, never while panning, and the canvas paints its fills
    test(`pans canvas markers without re-running the colour scale`, async () => {
      const fill_style = vi.fn()
      const ctx = mock_canvas_context()
      Object.defineProperty(ctx, `fillStyle`, { set: fill_style })
      const scheme = vi.fn((fraction: number) => `rgb(${Math.round(fraction * 255)}, 0, 0)`)
      const plot = await mount_canvas({
        series: [{ ...dense, color_values: dense.x }],
        color_scale: { scheme },
      })
      expect(scheme.mock.calls.length).toBeGreaterThanOrEqual(dense.x.length)
      scheme.mockClear()
      fill_style.mockClear()
      await shift_pan(
        plot,
        [5, 10, 15].map((dx): Vec2 => [dx, 0]),
      )
      expect(scheme).not.toHaveBeenCalled()
      // the moved markers were painted, in the scale's colours
      expect(fill_style.mock.calls.length).toBeGreaterThan(0)
      expect(fill_style.mock.calls.every(([color]) => /^rgb\(\d+, 0, 0\)$/.test(color))).toBe(
        true,
      )
    })

    // A canvas slower than a frame (16 ms) keeps its bitmap mid-pan, shifted by the pan and
    // clipped to the plot, and repaints on release; a fast one repaints every frame. A slow
    // one paints the points within its reach past the plot too (clipped at rest), so the pan
    // uncovers markers rather than blanks. It re-anchors (one repaint, at the live view:
    // nothing left to shift) once the pan uncovers more than 4 px per ms a repaint (batch
    // build plus paint) costs, the plot's width at most. Marker series on two y axes have no
    // one shift. Builds and paints advance a fake clock instead of taking real time.
    const paint_clock = (paint_ms: number, build_ms = 0) => {
      const clock = { now: 0, paints: 0 }
      vi.spyOn(performance, `now`).mockImplementation(() => clock.now)
      const { create_marker_batch } = canvas_markers
      vi.spyOn(canvas_markers, `create_marker_batch`).mockImplementation((...args) => {
        clock.now += build_ms
        return create_marker_batch(...args)
      })
      vi.stubGlobal(
        `Path2D`,
        class {
          addPath() {}
        },
      ) // y2's auto symbol; happy-dom has none
      const ctx = mock_canvas_context({
        clearRect: () => {
          clock.paints++
          clock.now += paint_ms
        },
      })
      return Object.assign(clock, { ctx })
    }
    // oxfmt-ignore
    test.each([
      { desc: `slow canvas holds`, paint_ms: 20, moves: [10, 20, 30], paints: 0, shift: 30 },
      { desc: `fast canvas repaints`, paint_ms: 10, moves: [10, 20, 30], paints: 3, shift: 0 },
      { desc: `slow batch builds hold a fast canvas`, paint_ms: 10, build_ms: 10, moves: [10, 20, 30], paints: 0, shift: 30 },
      { desc: `slow canvas re-anchors past 80 px`, paint_ms: 20, moves: [10, 90], paints: 1, shift: 0 },
      { desc: `slower canvas reaches farther`, paint_ms: 50, moves: [10, 90], paints: 0, shift: 90 },
      { desc: `y and y2 markers repaint`, paint_ms: 20, moves: [10, 20, 30], paints: 3, shift: 0, y2: true },
    ])(
      `mid-pan canvas markers: $desc`,
      async ({ paint_ms, build_ms, moves, paints, shift, y2 }) => {
        const clock = paint_clock(paint_ms, build_ms)
        const plot = await mount_canvas(
          y2 ? { series: [dense, { ...dense, y_axis: `y2` as const }] } : {},
        )
        const clip = clip_rect(plot)
        const send = (type: string, [delta_x, delta_y]: Vec2, buttons = 1) =>
          fire(
            plot_svg(plot),
            pointer(`pointer${type}`, {
              shiftKey: true,
              buttons,
              clientX: clip.x + clip.width / 2 + delta_x,
              clientY: clip.y + clip.height / 2 + delta_y,
            }),
          )
        const canvas_object = () => query(plot, `foreignObject`)
        const clip_path = () => canvas_object().parentElement?.getAttribute(`clip-path`)
        const slow = paint_ms + (build_ms ?? 0) > 16 && !y2
        // unshifted, a slow canvas shows only the plot of its overscanned bitmap
        const expect_rest_clip = () => {
          if (slow) expect(clip_path()).toMatch(/^url\(#plot-area-clip-.+-overscan\)$/)
          else expect(clip_path()).toBeNull()
        }
        await send(`down`, [0, 0])
        const before = clock.paints
        for (const delta_x of moves) await send(`move`, [delta_x, 5])
        await flush_render()
        expect(clock.paints - before).toBe(paints)
        if (shift) {
          const offset = translate_of(canvas_object())
          expect([offset.x, offset.y].map((px) => Math.round(px * 1e9) / 1e9)).toStrictEqual([
            shift,
            5,
          ])
          expect(clip_path()).toMatch(/^url\(#plot-area-clip-/)
        } else {
          expect(canvas_object().getAttribute(`transform`)).toBeNull()
          expect_rest_clip()
        }
        await send(`up`, [moves.at(-1) ?? 0, 5], 0)
        await flush_render()
        expect(canvas_object().getAttribute(`transform`)).toBeNull()
        expect_rest_clip()
        // overscan of 4 px per ms a repaint costs on each side, so off-view points are painted
        const reach = slow ? 4 * (paint_ms + (build_ms ?? 0)) : 0
        expect(Number(canvas_object().getAttribute(`x`))).toBeCloseTo(-reach, 6)
        if (shift) expect(clock.paints - before).toBe(1) // repainted on release
      },
    )

    // A paint found slow repaints once with the points within reach past the view: x 10-20 of
    // 0-39 in view, 80 px of reach adds those up to ~2 units past either end
    test(`slow canvas markers repaint once with overscan`, async () => {
      const clock = paint_clock(20)
      const arc = vi.mocked(clock.ctx.arc)
      // microtasks only, no animation frame: a macrotask could run the deferred rebuild first
      const plot = await mount_sized(
        ScatterPlot,
        { series: [dense], marker_renderer: `canvas`, x_axis: { range: [10, 20] } },
        { selector: `.scatter` },
      )
      await flush_render()
      // in a task of its own: inside the mount's, it doubled what mounting the chart cost
      expect([clock.paints, query(plot, `foreignObject`).getAttribute(`x`)]).toStrictEqual([
        1,
        `0`,
      ])
      await new Promise((resolve) => setTimeout(resolve, 0))
      await flush_render()
      expect(clock.paints).toBe(2)
      const in_view = 11
      // the second paint draws each point once: overscan skips the view's own
      const coords = arc.mock.calls.slice(in_view).map(([x_px, y_px]) => `${x_px},${y_px}`)
      expect(new Set(coords).size).toBe(coords.length)
      const overscanned = arc.mock.calls.length - in_view
      expect(overscanned).toBeGreaterThan(in_view)
      expect(overscanned).toBeLessThan(dense.x.length)
      expect(query(plot, `foreignObject`).getAttribute(`x`)).toBe(`-80`)
    })

    // A ctrl+wheel zoom scales the held bitmap about the pointer until the wheel idles (150
    // ms), then repaints once; a zoom past 2x re-anchors at once
    test.each([
      { desc: `scales the bitmap`, notches: [-20, -20], paints: 0 },
      { desc: `re-anchors past 2x`, notches: [-20, -60, -60], paints: 1 },
    ])(`ctrl+wheel zoom on slow canvas markers $desc`, async ({ notches, paints }) => {
      vi.useFakeTimers({ toFake: [`setTimeout`, `clearTimeout`] })
      onTestFinished(() => {
        vi.useRealTimers()
      })
      const clock = paint_clock(20)
      const plot = await mount_canvas()
      const clip = clip_rect(plot)
      const before = clock.paints
      for (const deltaY of notches) {
        // happy-dom drops client coords from a WheelEvent's init
        const wheel = new WheelEvent(`wheel`, { deltaY, bubbles: true, cancelable: true })
        Object.assign(wheel, {
          ctrlKey: true,
          clientX: clip.x + clip.width / 3,
          clientY: clip.y + clip.height / 2,
        })
        await fire(plot_svg(plot), wheel)
      }
      await flush_render()
      expect(clock.paints - before).toBe(paints)
      const transform = query(plot, `foreignObject`).getAttribute(`transform`) ?? ``
      if (!paints) {
        const [scale_x, , , scale_y] =
          /^matrix\((?<args>.+)\)$/.exec(transform)?.groups?.args.split(` `).map(Number) ?? []
        expect(scale_x).toBeCloseTo(Math.exp(0.4), 9) // zoomed in 2 notches of 0.2
        expect(scale_y).toBeCloseTo(Math.exp(0.4), 9)
      }
      vi.advanceTimersByTime(200)
      await flush_render()
      expect(query(plot, `foreignObject`).getAttribute(`transform`)).toBeNull()
      expect(clock.paints - before).toBe(paints + 1)
    })

    test(`skips canvas markers when points are hidden`, async () => {
      const arc = vi.fn()
      mock_canvas_context({ arc })
      const hidden = await mount_canvas({ styles: { show_points: false } })
      expect(hidden.querySelectorAll(`path.marker`)).toHaveLength(0)
      expect(arc).not.toHaveBeenCalled()
    })

    // a line-only copy painted first ties every marker: its unmarked points must not win clicks.
    // With the tooltip off and no hover/plot-click handler, the pointer still arms the cursor.
    test.each([
      { desc: `markers only`, series: [dense], series_idx: 0, tooltip_off: false },
      {
        desc: `under a line-only copy`,
        series: [{ ...dense, markers: `line` as const }, dense],
        series_idx: 1,
        tooltip_off: false,
      },
      { desc: `tooltip off`, series: [dense], series_idx: 0, tooltip_off: true },
    ])(
      `keeps canvas markers with click handlers and routes clicks to the nearest marker ($desc)`,
      async ({ series, series_idx, tooltip_off }) => {
        const on_point_click = vi.fn()
        const on_plot_click = vi.fn()
        const plot = await mount_canvas({
          series,
          on_point_click,
          ...(tooltip_off ? { tooltip: false } : { on_plot_click }),
          point_tween: { duration: 0 },
          // its overlay tells us where marker 4 sits on screen
          selected_point: { series_idx, point_idx: 4 },
        })
        expect(plot.querySelector(`canvas.marker-canvas`)).not.toBeNull()
        const svg = plot_svg(plot)
        stub_svg_rect(svg)
        const position = marker_position(plot, 0)
        // the click goes to the plot surface itself, not to that overlay marker
        svg.dispatchEvent(mouse(`mousemove`, { clientX: position.x + 2, clientY: position.y }))
        await next_animation_frame()
        expect(svg.style.cursor).toBe(`pointer`)
        click_at(svg, { x: position.x + 2, y: position.y })
        expect(on_point_click).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ x: dense.x[4], y: dense.y[4], series_idx }),
        )
        expect(on_plot_click).not.toHaveBeenCalled()
        // a click far from every point activates nothing
        click_at(svg, { x: 1, y: 1 })
        expect(on_point_click).toHaveBeenCalledOnce()
      },
    )

    test(`keeps SVG markers when point handlers require DOM events`, async () => {
      const on_keydown = vi.fn()
      const on_context_menu = vi.fn()
      const plot = await mount_canvas({
        point_events: { oncontextmenu: on_context_menu, onkeydown: on_keydown },
      })
      expect(plot.querySelector(`canvas.marker-canvas`)).toBeNull()
      plot.querySelector(`path.marker`)?.parentElement?.dispatchEvent(keydown(`a`))
      expect(on_keydown).toHaveBeenCalledOnce()
      plot.querySelector(`path.marker`)?.dispatchEvent(mouse(`contextmenu`))
      expect(on_context_menu).toHaveBeenCalledOnce()
    })

    test.each([
      `var(--series-color)`,
      `light-dark(black, white)`,
      `currentColor`,
      `url(#series-gradient)`,
      `color-mix(in srgb, red, blue)`,
    ])(`keeps SVG markers for canvas-unsafe color %s`, async (fill) => {
      const plot = await mount_canvas({ series: [{ ...dense, point_style: { fill } }] })
      expect(plot.querySelector(`canvas.marker-canvas`)).toBeNull()
      expect(plot.querySelectorAll(`path.marker`)).toHaveLength(dense.x.length)
    })

    test(`reports point offsets in handler screen coordinates`, async () => {
      const on_point_click = vi.fn()
      const plot = await mount_sized_scatter_plot({
        series: [{ x: [1], y: [2], point_offset: { x: 24, y: -12 } }],
        on_point_click,
        point_tween: { duration: 0 },
      })
      await tick()
      const marker = plot.querySelector(`path.marker`)
      const { x: coord_x, y: coord_y } = marker_position(plot, 0)
      marker?.dispatchEvent(mouse(`click`))
      const handler_props = on_point_click.mock.calls[0]?.[0]
      expect(handler_props?.cx).toBeCloseTo(coord_x)
      expect(handler_props?.cy).toBeCloseTo(coord_y)
    })

    test(`paints link-dimmed markers first at 0.25 alpha, highlighted ones on top`, async () => {
      const fill_alphas: number[] = []
      const ctx = mock_canvas_context({ fill: vi.fn(() => fill_alphas.push(ctx.globalAlpha)) })
      // p0 and p1 lead the data, so data order alone would paint them first
      const point_ids = dense.x.map((idx) => `p${idx}`)
      await mount_canvas({ series: [{ ...dense, point_ids }], highlighted_ids: [`p0`, `p1`] })
      expect(fill_alphas).toStrictEqual([...Array.from({ length: 38 }, () => 0.25), 1, 1])
    })
  })

  test(`highlighted_ids dims keyed points outside the set and follows updates`, async () => {
    const keyed = { x: [1, 2, 3, 4], y: [4, 1, 3, 2], point_ids: [`a`, `b`, 3, `d`] }
    const state = $state<Pick<ScatterProps, `highlighted_ids`>>({ highlighted_ids: null })
    const series = [keyed, { x: [1.5, 2.5], y: [2, 3] }]
    const plot = await mount_sized_scatter_plot(
      bind_props({ series, marker_renderer: `svg` as const }, state),
    )
    // x = dimmed marker; unkeyed points (the last two) never dim, an empty set dims all keyed ones
    for (const [highlighted_ids, expected] of [
      [null, `......`],
      [[`b`, 3], `x..x..`],
      [new Set([`a`]), `.xxx..`],
      [[], `xxxx..`],
    ] as const) {
      state.highlighted_ids = highlighted_ids
      await flush_render()
      const markers = [...plot.querySelectorAll(`g[data-series-id] path.marker`)]
      const dimmed = markers.map((marker) =>
        marker.classList.contains(`is-dimmed`) ? `x` : `.`,
      )
      expect(dimmed.join(``)).toBe(expected)
    }
  })

  test.each([
    {
      series: [{ ...basic, y: [5, 3, 20, 2, 7] }],
      x_axis: { range: [null, null] as [null, null] },
      y_axis: { range: [0, 10] as Vec2 },
      expected_markers: 4,
    },
    {
      series: [{ ...basic, x: [0, 1, 2, 3, 10] }],
      x_axis: { range: [0, 5] as Vec2 },
      y_axis: { range: [null, null] as [null, null] },
      expected_markers: 4,
    },
    { series: [], expected_markers: 0 },
    // an initial view prop sets the first rendered range
    {
      series: [{ x: [10, 25, 90], y: [1, 5, 9] }],
      view: { x: [20, 30] as Vec2 },
      expected_markers: 1,
    },
    {
      series: [
        basic,
        { x: [1, 2, 3], y: [2, 5, 3], point_style: { fill: `orangered`, radius: 4 } },
      ],
      expected_markers: 8,
    },
  ])(`renders series and explicit ranges`, async ({ expected_markers, ...props }) => {
    const plot = await mount_sized_scatter_plot(props)
    const markers = [...plot.querySelectorAll(`.marker`)]
    expect(markers).toHaveLength(expected_markers)
    expect(markers.every((marker) => marker.closest(`[clip-path]`) === null)).toBe(true)
    // series without unit or axis_group share one unlabeled y-axis
    expect(plot.querySelector(`g.y2-axis`)).toBeNull()
    expect(plot.querySelector(`.y-axis .axis-label`)).toBeNull()
  })

  // Auto visibility uses rendered entries after shared-identity and fill-region folding.
  const fill_region: FillRegion = { lower: 0, upper: 4, fill: `steelblue` }
  type LegendAutoCase = [string, Partial<ScatterProps>, number]
  // oxfmt-ignore
  const legend_auto_cases: LegendAutoCase[] = [
    [`distinct labels auto-show`, { series: labeled_series(`A`, `B`) }, 2],
    [`duplicate labels remain distinct`, { series: labeled_series(`Dup`, `Dup`) }, 2],
    [`IDs cannot collide with label/group keys`, { series: [{ ...basic, id: `foo`, label: `First` }, { ...basic, legend_group: `string`, label: `foo` }] }, 2],
    [`distinct IDs keep identical labels separate`, { series: labeled_series(`Dup`, `Dup`).map((srs, idx) => ({ ...srs, id: idx })) }, 2],
    [`shared legend IDs combine distinct drawing IDs and labels`, { series: labeled_series(`A`, `B`).map((srs, idx) => ({ ...srs, id: idx, legend_id: `shared` })), show_legend: true }, 1],
    [`explicit true shows a single series`, { series: labeled_series(`Only`), show_legend: true }, 1],
    [`labelled fill region counts`, { series: labeled_series(`A`), fill_regions: [{ ...fill_region, label: `Band` }] }, 2],
    [`unlabelled fill region does not count`, { series: labeled_series(`A`), fill_regions: [fill_region] }, 0],
  ]
  test.each(legend_auto_cases)(
    `legend auto rule: %s`,
    async (_desc, props, expected_entries) => {
      const plot = await mount_sized_scatter_plot(props)
      expect(Boolean(plot.querySelector(`.legend`))).toBe(expected_entries > 0)
      expect(plot.querySelectorAll(`.legend .legend-item`)).toHaveLength(expected_entries)
    },
  )

  test(`legend-hidden series stays hidden across one-way series replacement until the parent changes hidden_series`, async () => {
    const make_series = (first_extra: Partial<DataSeries> = {}): DataSeries[] => [
      { ...basic, id: `a`, label: `A`, ...first_extra },
      { ...basic, id: `b`, label: `B` },
    ]
    const state = $state<{
      series: DataSeries[]
      hidden_series?: readonly (string | number)[]
    }>({ series: make_series() })
    // getter-only prop: one-way, the component cannot write back into the parent
    const plot = await mount_sized_scatter_plot({
      get series() {
        return state.series
      },
      get hidden_series() {
        return state.hidden_series
      },
      set hidden_series(value) {
        state.hidden_series = value
      },
    })
    const first_hidden = () =>
      plot.querySelector<HTMLElement>(`.legend-item`)?.classList.contains(`is-hidden`)
    expect(plot.querySelectorAll(`.marker`)).toHaveLength(10)
    plot.querySelector<HTMLElement>(`.legend-item`)?.click()
    flushSync()
    expect(first_hidden()).toBe(true)
    expect(plot.querySelectorAll(`.marker`)).toHaveLength(5)
    expect(state.series[0].visible).toBeUndefined()
    // parent rebuilds the array (anywidget trait sync, notebook re-render, ...)
    state.series = make_series()
    flushSync()
    expect(first_hidden()).toBe(true)
    expect(plot.querySelectorAll(`.marker`)).toHaveLength(5)
    // Explicit visibility state shows it again without replacing the series.
    state.hidden_series = []
    flushSync()
    expect(first_hidden()).toBe(false)
    expect(plot.querySelectorAll(`.marker`)).toHaveLength(10)
  })

  test(`axis choices request host updates without replacing input data or axis metadata`, async () => {
    const x_axis = Object.freeze({
      label: `Energy`,
      selected_key: `energy`,
      options: [
        { key: `energy`, label: `Energy` },
        { key: `volume`, label: `Volume` },
      ],
    })
    const on_axis_change = vi.fn()
    const plot = await mount_sized_scatter_plot({ series: [basic], x_axis, on_axis_change })
    plot.querySelector<HTMLButtonElement>(`button.axis-trigger`)?.click()
    flushSync()
    const option = [...document.querySelectorAll<HTMLButtonElement>(`[role="option"]`)].find(
      (candidate) => candidate.textContent?.includes(`Volume`),
    )
    option?.click()
    await tick()
    expect(on_axis_change).toHaveBeenCalledWith(`x`, `volume`)
    expect(x_axis.selected_key).toBe(`energy`)
    expect(plot.querySelector(`button.axis-trigger`)?.textContent).toContain(`Energy`)
    expect(plot.querySelectorAll(`.marker`)).toHaveLength(5)
  })

  test.each([false, true])(
    `legend hover follows shared identity (grouped=%s)`,
    async (grouped) => {
      const plot = await mount_sized_scatter_plot({
        series: [0, 1, 2].map((idx) => ({
          id: idx,
          legend_id: grouped && idx < 2 ? `shared` : undefined,
          label: `Series ${idx}`,
          x: [idx * 2, idx * 2 + 1],
          y: [idx * 2, idx * 2 + 1],
          markers: `line+points`,
        })),
        point_tween: { duration: 0 },
      })
      const items = [...plot.querySelectorAll<HTMLElement>(`.legend-item`)]
      expect(items).toHaveLength(grouped ? 2 : 3)
      await hover(items[0])
      expect(
        [0, 1, 2].map((idx) =>
          plot.querySelector(`g[data-series-id="${idx}"][opacity]`)?.getAttribute(`opacity`),
        ),
      ).toStrictEqual([`1`, grouped ? `1` : `0.25`, `0.25`])
      items[0].dispatchEvent(mouse(`mouseleave`))
      await move_to_marker(plot, 2)
      expect(items.map((item) => item.classList.contains(`active`))).toStrictEqual(
        grouped ? [true, false] : [false, true, false],
      )
    },
  )

  // A band structure draws every band, most far off the shown energies: those lines get no
  // component at all until a pan or zoom brings them into view
  test(`draws only the lines that reach the view`, async () => {
    const x = [0, 1, 2]
    const plot = await mount_sized_scatter_plot({
      series: [
        { id: `in`, x, y: [0.2, 0.5, 0.8], markers: `line` },
        { id: `above`, x, y: [5, 6, 7], markers: `line` },
        { id: `below`, x, y: [-7, -6, -5], markers: `line` },
      ],
      y_axis: { range: [0, 1] },
    })
    const drawn = attrs_of(
      plot,
      `g[data-series-id]:has(> path[fill="none"])`,
      `data-series-id`,
    )
    expect(drawn).toStrictEqual([`in`])
  })

  test.each([0, 300])(
    `keeps line cropping consistent through pan for duration %s`,
    async (duration) => {
      const x_values = Array.from({ length: 101 }, (_, idx) => idx)
      const y_values = x_values.map((value) => Math.sin(value))
      const color_values = x_values.map((value) => (value === 100 ? 1 : null))
      const color_scan = vi.spyOn(color_values, `find`)
      const plot = await mount_sized_scatter_plot({
        series: [
          {
            x: x_values,
            y: y_values,
            color_values,
            markers: `line`,
            x_axis: `x2`,
            line_style: { dash: `4 2` },
            line_underlays: [{ x: x_values, y: y_values }],
          },
        ],
        x2_axis: { range: [30.2, 40.8] },
        line_tween: { duration },
        fill_regions: [{ upper: 0.5, lower: 0 }], // fills rebuild on pan, legend rows mustn't
      })
      const paths = [...plot.querySelectorAll(`g[data-series-id] > path[fill="none"]`)]
      expect(paths).toHaveLength(2)
      // Snapping lines anchor while a pan runs: the cropped underlay then keeps a plot width
      // (~10.6 x units here) past each side, so the shifted path still covers the view
      const check_vertices = (anchored = false) => {
        const vertices = paths.map((path) => path.getAttribute(`d`)?.match(/C/g)?.length ?? 0)
        if (duration > 0) expect(vertices[0]).toBe(100)
        else {
          expect(vertices[0]).toBeGreaterThan(anchored ? 30 : 10)
          expect(vertices[0]).toBeLessThan(anchored ? 40 : 20)
        }
        expect(vertices[1]).toBe(100)
      }
      check_vertices()
      expect(color_scan).toHaveBeenCalledWith(expect.any(Function))
      color_scan.mockClear()
      vi.spyOn(performance, `now`).mockReturnValue(performance.now() + SETTLE_MS + 1)
      const clip = clip_rect(plot)
      const at = (dx: number) => ({ clientX: clip.x + dx, clientY: clip.y + 10 })
      plot_svg(plot).dispatchEvent(
        pointer(`pointerdown`, { button: 0, shiftKey: true, ...at(10) }),
      )
      await tick()
      check_vertices(duration === 0)
      const grabbed_paths = paths.map((path) => path.getAttribute(`d`))
      await fire(plot_svg(plot), pointer(`pointermove`, { buttons: 1, ...at(15) }))
      check_vertices(duration === 0)
      const dragged_paths = paths.map((path) => path.getAttribute(`d`))
      // anchored lines move by their transform alone, never rebuilding a path mid-pan
      if (duration === 0) expect(dragged_paths).toStrictEqual(grabbed_paths)
      await fire(plot_svg(plot), pointer(`pointerup`))
      check_vertices()
      // morphing lines keep their vertices through the release, so nothing glides
      if (duration > 0) {
        expect(paths.map((path) => path.getAttribute(`d`))).toStrictEqual(dragged_paths)
      }
      expect(color_scan).not.toHaveBeenCalled()
    },
  )

  // A dense line past the morph budget snaps, so it decimates to at most 6 vertices per column:
  // a device pixel, or half its stroke if thinner. A dashed one keeps them all (its dashes run
  // along every vertex)
  test.each([
    [1, undefined, 0.5], // stroke widths default to 1 for decimation
    [2, undefined, 0.5],
    [1, 4, 1],
    [3, 4, 1 / 3],
  ])(
    `decimates dense lines at devicePixelRatio %s, width %s to %s px columns`,
    async (pixel_ratio, width, column_px) => {
      vi.stubGlobal(`devicePixelRatio`, pixel_ratio)
      const x = Array.from({ length: 20_000 }, (_, idx) => idx)
      const y = x.map((idx) => Math.sin(idx * 0.7)) // zig-zags within every column
      const plot = await mount_sized_scatter_plot({
        series: [
          { x, y, markers: `line`, line_style: { width } },
          { x, y, markers: `line`, line_style: { width, dash: `4 2` } },
        ],
      })
      const paths = plot.querySelectorAll(`g[data-series-id] > path[fill="none"]`)
      const [solid, dashed] = [...paths].map(
        (path) => path.getAttribute(`d`)?.match(/C/g)?.length,
      )
      const columns = clip_rect(plot).width / column_px
      expect(solid).toBeGreaterThan(5 * columns)
      expect(solid).toBeLessThan(6 * (columns + 20 / column_px)) // + the crop margin
      expect(dashed).toBe(x.length - 1)
    },
  )

  test.each([`points`, `line`, `line+points`] as const)(
    `%s controls can target another series independently of labels`,
    async (markers) => {
      let styles = $state.raw<StyleOverrides>({
        point: { opacity: 0.2 },
        line: { opacity: 0.2 },
      })
      const state = $state<{
        selected_series_idx: number
        series: DataSeries[]
        styles: StyleOverrides
      }>({
        selected_series_idx: 0,
        get styles() {
          return styles
        },
        set styles(value) {
          styles = value
        },
        series: [0, 1].map(() => ({
          x: [0, 1],
          y: [0, 1],
          label: `Repeated`,
          markers,
          point_style: { fill: `red` },
          line_style: { color: `red` },
          color_values: [NaN, Infinity],
          size_values: [NaN, Infinity],
        })),
      })
      const plot = await mount_sized_scatter_plot(
        bind_props({ controls_open: true, point_tween: { duration: 0 } }, state),
      )
      const { control, set_value } = form_controls(plot)
      const series_select = control(`Series`)
      await set_value(`Series`, `1`)
      expect(state.selected_series_idx).toBe(1)
      for (const [kind, selector, attribute] of [
        ...(markers.includes(`points`) ? [[`point`, `.marker`, `fill`]] : []),
        ...(markers.includes(`line`) ? [[`line`, `path[fill="none"]`, `stroke`]] : []),
      ]) {
        const reset_style = `button[title="Clear ${kind} style overrides"]`
        expect(plot.querySelector(reset_style)).not.toBeNull()
        const toggle = control(`Show ${kind}s`)
        if (!(toggle instanceof HTMLInputElement))
          throw new TypeError(`Show ${kind}s not a checkbox`)
        toggle.click()
        await tick()
        expect(toggle.checked).toBe(false)
        expect(plot.querySelector(`[data-key="${kind}.opacity"]`)).toBeNull()
        expect(series_select.isConnected).toBe(markers === `line+points`)
        toggle.click()
        await tick()
        expect(toggle.checked).toBe(true)
        toggle.click()
        await tick()
        expect(state.styles).toMatchObject({ [`show_${kind}s`]: false })
        doc_query<HTMLButtonElement>(
          `button[aria-label="Restore display to initial values"]`,
        ).click()
        await tick()
        expect(state.styles).not.toHaveProperty(`show_${kind}s`)
        expect(toggle.checked).toBe(true)
        const input = doc_query(`[aria-label="${kind} color hex"]`, HTMLInputElement)
        expect(input.value).toBe(`#ff0000`) // authored CSS colors stay editable as hex
        await type_into(input, `#0000ff`)
        for (const [series_idx, color] of [`red`, `#0000ff`].entries()) {
          const legend_item = plot.querySelectorAll(`.legend-item`)[series_idx]
          const swatch = legend_item.querySelector(kind === `point` ? `path` : `line`)
          expect(swatch?.getAttribute(kind === `point` ? `fill` : `stroke`)).toBe(color)
          const marks = plot.querySelectorAll(`[data-series-id="${series_idx}"] ${selector}`)
          expect(marks).toHaveLength(kind === `point` ? 2 : 1)
          for (const mark of marks) {
            if (kind === `point`) expect(marker_fill(mark)).toBe(color)
            else expect(mark.getAttribute(attribute)).toBe(color)
          }
        }
        const numeric_edits =
          kind === `point`
            ? [
                [`opacity`, `0.35`, `fill-opacity`],
                [`stroke_width`, `2.5`, `stroke-width`],
                [`stroke_opacity`, `0.6`, `stroke-opacity`],
              ]
            : [
                [`width`, `7`, `stroke-width`],
                [`opacity`, `0.4`, `stroke-opacity`],
              ]
        for (const [key, value, numeric_attribute] of numeric_edits) {
          const range_input = doc_query(
            `[data-key="${kind}.${key}"] input[type="range"]`,
            HTMLInputElement,
          )
          await type_into(range_input, value)
          const marks = plot.querySelectorAll(`[data-series-id="1"] ${selector}`)
          expect([...marks].map((mark) => mark.getAttribute(numeric_attribute))).toStrictEqual(
            Array(marks.length).fill(value),
          )
          if (key === `opacity`) {
            const legend_item = plot.querySelectorAll(`.legend-item`)[1]
            const swatch = legend_item.querySelector(kind === `point` ? `path` : `line`)
            expect(swatch?.getAttribute(kind === `point` ? `opacity` : `stroke-opacity`)).toBe(
              value,
            )
          }
        }
        doc_query<HTMLButtonElement>(reset_style).click()
        await tick()
        expect(state.styles).not.toHaveProperty(kind)
        expect(plot.querySelector(reset_style)).toBeNull()
      }
      // Data-driven styling on another series must not hide the selected series' controls.
      state.series[0].color_values = [0, 1]
      state.series[0].size_values = [0, 1]
      for (const selected_idx of [0, 1]) {
        state.selected_series_idx = selected_idx
        await tick()
        for (const [key, applies] of [
          [`point.size`, markers.includes(`points`)],
          [`point.color`, markers.includes(`points`)],
          [`line.color`, markers.includes(`line`)],
        ] as const) {
          expect(plot.querySelector(`[data-key="${key}"]`) !== null).toBe(
            selected_idx === 1 && applies,
          )
        }
      }
      // Removing the selected series restores one shared target in the chart and pane.
      state.series = [
        {
          x: [0, 1],
          y: [0, 1],
          markers,
          line_style: { width: 7 },
          point_style: { radius: 9 },
        },
      ]
      state.styles = {}
      await tick()
      const field = markers === `line` ? `line.width` : `point.size`
      expect(
        plot.querySelector<HTMLInputElement>(`[data-key="${field}"] input[type="range"]`)
          ?.value,
      ).toBe(markers === `line` ? `7` : `9`)
    },
  )

  test(`line underlays stay out of legends, controls, and hover`, async () => {
    const on_point_hover = vi.fn()
    const state = $state<{ styles: StyleOverrides; show_controls: boolean }>({
      styles: {},
      show_controls: true,
    })
    const plot = await mount_sized_scatter_plot(
      bind_props(
        {
          series: [
            {
              id: `trend`,
              x: [0, 1, 2],
              y: [0, 1, 0],
              label: `Energy`,
              markers: `line+points`,
              line_style: { color: `red`, width: 3 },
              line_underlays: [
                {
                  x: [0, 1, 2],
                  y: [100, 100, 100],
                  line_style: { color: `blue`, width: 2.5 },
                },
              ],
            },
          ],
          x_axis: { range: [0, 2] },
          padding: { t: 17, r: 29, b: 47, l: 83 },
          hover_config: { mode: `x`, threshold_px: 5 },
          tooltip: false,
          point_tween: { duration: 0 },
          on_point_hover,
          show_legend: true,
          controls_open: true,
        } satisfies ScatterProps,
        state,
      ),
    )
    const group = query(plot, `g[data-series-id="trend"]`)
    expect(group.getAttribute(`stroke-linejoin`)).toBe(`round`)
    const lines = group.querySelectorAll(`path[fill="none"]`)
    expect(lines).toHaveLength(2)
    expect(plot.querySelector(`.y-axis`)?.textContent).toContain(`100`)
    expect(plot.querySelectorAll(`.legend .legend-item`)).toHaveLength(1)
    expect(
      [...plot.querySelectorAll(`label > span`)].some(
        (element) => element.textContent === `Series`,
      ),
    ).toBe(false)
    const line_width_input = doc_query(
      `[data-key="line.width"] input[type="range"]`,
      HTMLInputElement,
    )
    expect(line_width_input.value).toBe(`3`)
    expect(state.styles).toStrictEqual({})
    // An explicit override equal to the shipped default must still offer Reset.
    // Both strokes must fit at the exact plot limits, even when the underlay is wider.
    for (const [width, clip] of [
      [`5`, { x: 80, y: 14, width: 294, height: 242 }],
      [`2`, { x: 81, y: 15, width: 292, height: 240 }],
    ] as const) {
      await type_into(line_width_input, width)
      expect([...lines].map((line) => line.getAttribute(`stroke-width`))).toStrictEqual([
        `2.5`,
        width,
      ])
      const ref = group.getAttribute(`clip-path`)?.slice(4, -1)
      expect(svg_rect(query(plot, `${ref} rect`))).toStrictEqual(clip)
      expect(state.styles).toStrictEqual({ line: { width: Number(width) } })
      expect(plot.querySelector(`[aria-label="Clear line style overrides"]`)).not.toBeNull()
    }
    // Clearing the override restores the authored width in the plot and controls.
    doc_query(`[aria-label="Clear line style overrides"]`, HTMLButtonElement).click()
    await tick()
    expect([...lines].map((line) => line.getAttribute(`stroke-width`))).toStrictEqual([
      `2.5`,
      `3`,
    ])
    expect(line_width_input.value).toBe(`3`)
    expect(state.styles).toStrictEqual({})
    expect(plot.querySelector(`[aria-label="Clear line style overrides"]`)).toBeNull()
    state.show_controls = false
    state.styles = { line: { width: 4, color: `green`, dash: `4 2`, opacity: 0.5 } }
    await tick()
    expect([...lines].map((line) => line.getAttribute(`stroke-width`))).toStrictEqual([
      `2.5`,
      `4`,
    ])
    for (const line of [lines[1], doc_query(`.legend-item line`, SVGElement)]) {
      expect(line.getAttribute(`stroke`)).toBe(`green`)
      expect(line.getAttribute(`stroke-dasharray`)).toBe(`4 2`)
      expect(line.getAttribute(`stroke-opacity`)).toBe(`0.5`)
    }
    await move_to_marker(plot, 1)
    expect(on_point_hover).toHaveBeenCalledOnce()
    expect(on_point_hover.mock.calls[0][0]).toMatchObject({ x: 1, y: 1 })
  })

  // a written bindable prop is proxied anew: rewriting the same point would re-run every
  // marker's hover look on each pointer frame
  test(`moving within one point leaves the bound tooltip point unwritten`, async () => {
    let tooltip_point: ScatterProps[`tooltip_point`] = null
    const set_point = vi.fn((point: typeof tooltip_point) => (tooltip_point = point))
    const plot = await mount_sized_scatter_plot({
      series: [basic],
      point_tween: { duration: 0 },
      get tooltip_point() {
        return tooltip_point
      },
      set tooltip_point(point) {
        set_point(point)
      },
    })
    await move_to_marker(plot, 1)
    await move_to_marker(plot, 1, { dy: 2 })
    expect(set_point).toHaveBeenCalledOnce()
    expect(tooltip_point).toMatchObject({ x: 2, y: 3 })
  })

  test(`on_empty_click fires for empty plot-area clicks, not padding or points`, async () => {
    const on_empty_click = vi.fn()
    const plot = await mount_sized_scatter_plot({
      series: [basic],
      on_empty_click,
      point_tween: { duration: 0 },
    })
    const svg = plot_svg(plot)
    const { left, top } = svg.getBoundingClientRect()
    // the top-left corner is padding (tick labels, axis title), a marker is a point
    click_at(svg, { x: left + 1, y: top + 1 })
    click_at(svg, await move_to_marker(plot, 1))
    expect(on_empty_click).not.toHaveBeenCalled()
    click_at(svg, await move_to_marker(plot, 1, { dx: 40 }))
    expect(on_empty_click).toHaveBeenCalledOnce()
  })

  test(`shows a pointer cursor only where a plot click would reach a point`, async () => {
    const on_plot_click = vi.fn()
    const plot = await mount_sized_scatter_plot({
      series: [basic],
      on_plot_click,
      point_tween: { duration: 0 },
    })
    const svg = plot_svg(plot)
    expect(svg.style.cursor).toBe(`crosshair`)
    // a near miss: 8px below the marker, outside its own hit area but inside the hover radius
    click_at(svg, await move_to_marker(plot, 1, { dy: 8 }))
    expect(svg.style.cursor).toBe(`pointer`)
    expect(on_plot_click).toHaveBeenCalledOnce()
    expect(on_plot_click.mock.calls[0][0]).toMatchObject({ x: 2, y: 3 })
    // Plot-only handlers must also receive a direct marker hit, not just near misses.
    click_at(plot.querySelectorAll(`path.marker`)[1], await move_to_marker(plot, 1))
    expect(on_plot_click).toHaveBeenCalledTimes(2)
    expect(on_plot_click).toHaveBeenLastCalledWith(expect.objectContaining({ x: 2, y: 3 }))
    // far from every point the click would land on nothing, so the crosshair returns
    svg.dispatchEvent(mouse(`mousemove`, { clientX: 0, clientY: 0 }))
    await next_animation_frame()
    expect(svg.style.cursor).toBe(`crosshair`)
    // without a plot click handler the hand never shows on the background
    const passive = await mount_sized_scatter_plot({ series: [basic] })
    await move_to_marker(passive, 1, { dy: 8 })
    expect(plot_svg(passive).style.cursor).toBe(`crosshair`)
    // 8px off-target still hovers but misses the click radius, even in x-only mode.
    for (const [mode, offset] of [
      [undefined, `dy`],
      [`x`, `dx`],
    ] as const) {
      const on_tight_click = vi.fn()
      const tight = await mount_sized_scatter_plot({
        series: [basic],
        on_plot_click: on_tight_click,
        hover_config: { mode, threshold_px: 20, click_threshold_px: 5 },
        point_tween: { duration: 0 },
      })
      const tight_svg = plot_svg(tight)
      click_at(tight_svg, await move_to_marker(tight, 1, { [offset]: 8 }))
      expect(tight.querySelector(`.plot-tooltip`), mode).not.toBeNull()
      expect(tight_svg.style.cursor, mode).toBe(`crosshair`)
      expect(on_tight_click, mode).not.toHaveBeenCalled()
      click_at(tight_svg, await move_to_marker(tight, 1, { [offset]: 3 }))
      expect(tight_svg.style.cursor, mode).toBe(`pointer`)
      expect(on_tight_click.mock.calls, mode).toStrictEqual([
        [expect.objectContaining({ x: 2, y: 3 })],
      ])
    }
  })

  test(`child marks and rectangle zoom do not trigger plot clicks`, async () => {
    const on_plot_click = vi.fn()
    const on_fill_click = vi.fn()
    const on_ref_line_click = vi.fn()
    const plot = await mount_sized_scatter_plot({
      series: [basic],
      fill_regions: [{ lower: 0, upper: 4, on_click: on_fill_click }],
      // duplicate public ids still render both lines (keyed by index, not id)
      ref_lines: [
        { type: `vertical`, x: 2, id: `dup`, on_click: on_ref_line_click },
        { type: `horizontal`, y: 3, id: `dup` },
      ],
      on_plot_click,
      point_tween: { duration: 0 },
    })
    expect(plot.querySelectorAll(`.reference-line`)).toHaveLength(2)
    plot.querySelector(`.fill-region`)?.dispatchEvent(mouse(`click`))
    plot.querySelector(`.reference-line`)?.dispatchEvent(mouse(`click`))
    expect(on_fill_click).toHaveBeenCalledOnce()
    expect(on_ref_line_click).toHaveBeenCalledOnce()
    expect(on_plot_click).not.toHaveBeenCalled()
    const svg = plot_svg(plot)
    const clip = clip_rect(plot)
    await drag(svg, {}, [clip.x + 10, clip.y + 10], [clip.x + 80, clip.y + 80])
    click_at(svg, { x: clip.x + 80, y: clip.y + 80 })
    expect(on_plot_click).not.toHaveBeenCalled()
  })

  test.each([
    { width: 0, color_values: [0, 1], has_scale: false },
    { width: 400, color_values: [0, 1], has_scale: true },
    { width: 400, color_values: [NaN, Infinity], has_scale: false },
  ])(
    `empty categories preserve colorbar visibility at width $width with $color_values`,
    async ({ width, color_values, has_scale }) => {
      vi.spyOn(HTMLElement.prototype, `clientWidth`, `get`).mockReturnValue(width)
      vi.spyOn(HTMLElement.prototype, `clientHeight`, `get`).mockReturnValue(width ? 300 : 0)
      const color_bar = $state({
        categories: {},
        property_options: [{ key: `energy`, label: `Energy` }],
      })
      mount(ScatterPlot, {
        target: document.body,
        props: { series: [{ x: [0, 1], y: [0, 1], color_values }], color_bar },
      })
      await tick()
      expect(Boolean(document.querySelector(`.colorbar .bar`))).toBe(has_scale)
      expect(document.querySelector(`.category-legend`)).toBeNull()
      expect(Boolean(document.querySelector(`.property-select`))).toBe(width > 0)
      color_bar.property_options = []
      await tick()
      expect(Boolean(document.querySelector(`.colorbar-wrapper`))).toBe(has_scale)
    },
  )

  test.each([
    [`points only`, `points`, 5, 3, undefined],
    [`line+points`, `line+points`, 5, 2.5, undefined],
    [`dense points only`, `points`, 101, 2.5, undefined],
    [`dense line+points`, `line+points`, 101, 2, undefined],
    [`explicit dense line+points`, `line+points`, 101, 6, 6],
  ] as const)(
    `uses the expected marker radius for %s`,
    async (_desc, markers, count, expected_radius, explicit_radius) => {
      const series = [
        {
          x: Array.from({ length: count }, (_, idx) => idx),
          y: Array.from({ length: count }, (_, idx) => idx % 10),
          markers,
          point_style: explicit_radius === undefined ? undefined : { radius: explicit_radius },
        },
      ]
      const plot = await mount_sized_scatter_plot({ series, legend: null })
      expect(marker_radius(query(plot, `.marker`))).toBeCloseTo(expected_radius, 6)
    },
  )

  test(`marker border follows the plot color`, async () => {
    const plot = await mount_sized_scatter_plot({
      series: [{ x: [1], y: [2], markers: `points` }],
      legend: null,
      style: `color: rgb(120, 130, 140)`,
    })
    const marker = plot.querySelector(`.marker`)
    expect(marker?.getAttribute(`stroke`)).toBe(`rgb(120, 130, 140)`)
    plot.style.color = `rgb(40, 50, 60)`
    await vi.waitFor(() => expect(marker?.getAttribute(`stroke`)).toBe(`rgb(40, 50, 60)`))
  })

  // guards the line_style.curve -> <Line> wiring (the Line unit test alone wouldn't catch
  // ScatterPlot dropping `curve={ls?.curve}`). cubic `C` commands appear only for splines.
  test.each([
    [`linear`, false],
    [`monotone`, true],
  ] as const)(
    `line_style.curve=%s flows through to the rendered line`,
    async (curve, cubic) => {
      const plot = await mount_sized_scatter_plot({
        series: [{ x: [0, 1, 2, 3], y: [0, 8, 1, 9], markers: `line`, line_style: { curve } }],
        line_tween: { duration: 0 }, // no path morph, so the final `d` is set synchronously
        legend: null,
      })
      const has_cubic = [...plot_svg(plot).querySelectorAll(`path`)].some((path) =>
        (path.getAttribute(`d`) ?? ``).includes(`C`),
      )
      expect(has_cubic).toBe(cubic)
    },
  )

  // the line path cache tracks every value, so $state arrays edited in place (same identity)
  // redraw their line, for a value change and a live append alike
  type Editable = { x: number[]; y: number[]; markers: `line` }
  test.each([
    [`a value edited`, (series: Editable) => void (series.y[2] = 15)],
    [`a point appended`, (series: Editable) => void (series.x.push(5), series.y.push(-15))],
  ])(`a $state series' line follows %s in place`, async (_desc, edit) => {
    const state = $state<{ series: Editable[] }>({
      series: [{ x: [0, 1, 2, 3], y: [0, 8, 1, 9], markers: `line` }],
    })
    const x_axis: AxisConfig = { range: [0, 6] }
    const y_axis: AxisConfig = { range: [-20, 20] }
    const plot = await mount_sized_scatter_plot(
      bind_props({ line_tween: { duration: 0 }, legend: null, x_axis, y_axis }, state),
    )
    const paths = () => attrs_of(plot_svg(plot), `path`, `d`)
    const before = paths()
    edit(state.series[0])
    await flush_render()
    expect(paths()).not.toStrictEqual(before)
  })

  // A legend toggle hands the decoration solver back the cached obstacle marks (and so cells)
  // of the series whose data and view held, projecting none of them anew
  test(`a legend toggle rebuilds no other series' obstacle mark`, async () => {
    const state = $state<{ hidden_series: (string | number)[] }>({ hidden_series: [] })
    const series = [0, 1, 2].map((offset) => ({
      x: [0, 1, 2, 3],
      y: [0, 8, 1, 9].map((val) => val + offset),
      markers: `line+points` as const,
      label: `s${offset}`,
      id: `s${offset}`,
    }))
    const x_axis: AxisConfig = { range: [-1, 4] }
    const y_axis: AxisConfig = { range: [-1, 12] }
    await mount_sized_scatter_plot(
      bind_props({ series, line_tween: { duration: 0 }, x_axis, y_axis }, state),
    )
    const scale_spy = vi.spyOn(scales, `create_scale`)
    const unit_scales = () =>
      scale_spy.mock.calls.filter(([, , range]) => range?.[0] === 0 && range[1] === 1)
    state.hidden_series = [`s0`]
    await flush_render()
    state.hidden_series = []
    await flush_render()
    // the shown-again series' mark is still cached too: nothing is projected anew
    expect(unit_scales()).toHaveLength(0)
  })

  test.each([`x2`, `y2`] as const)(
    `does not render the %s axis without a finite x/y pair`,
    async (axis) => {
      const invalid: DataSeries = { x: [1, NaN], y: [NaN, 2], [`${axis[0]}_axis`]: axis }
      const plot = await mount_sized_scatter_plot({
        series: [{ x: [1, 2], y: [3, 4] }, invalid],
      })
      expect(plot.querySelector(`g.${axis}-axis`)).toBeNull()
    },
  )

  test(`input warnings fire once, not on every data update that keeps them`, async () => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    const line_style = { color: `red` }
    const bands = (): DataSeries[] =>
      [0, 1].map(() => ({ x: [0, 1], y: [0, 1], label: `Band`, markers: `line`, line_style }))
    const state = $state({ series: bands() })
    const typo_ref = { type: `series`, series_id: `typo` } as const
    await mount_sized_scatter_plot(
      bind_props(
        {
          fill_regions: [{ upper: typo_ref, lower: 0 }],
          error_bands: [{ series: { series_idx: 5 }, error: 1 }],
        },
        state,
      ),
    )
    state.series = bands()
    flushSync()
    expect(warn.mock.calls).toStrictEqual([
      [
        `ScatterPlot: fill references no series: ${JSON.stringify(typo_ref)}, {"series_idx":5}`,
      ],
      [`ScatterPlot: identical legend rows "Band", give them a shared legend_id`],
    ])
  })

  test(`assigns unit groups to axes, keeps explicit y_axis, reassigns on visibility changes`, async () => {
    const state = $state({
      series: [
        { x: [1, 2], y: [-2, -1], label: `Energy`, unit: `eV` },
        { x: [1, 2], y: [10, 20], label: `Pressure`, unit: `GPa` },
      ] as DataSeries[],
      y2_axis: {},
    })
    // empty y2_axis (the default) here: auto-assignment must hold with scale inference
    const plot = await mount_sized_scatter_plot(bind_props({}, state))
    const label = (axis: `y` | `y2`) => plot.querySelector(`.${axis}-label`)?.textContent
    expect(label(`y`)).toContain(`Energy (eV)`)
    expect(label(`y2`)).toContain(`Pressure (GPa)`)
    state.series[0].visible = false
    await flush_render()
    expect(label(`y`)).toContain(`Pressure (GPa)`)
    expect(plot.querySelector(`g.y2-axis`)).toBeNull()
    // an explicit y_axis assignment is kept and the remaining group fills the other axis
    state.y2_axis = { scale_type: `linear` }
    state.series = [
      {
        x: [1, 2],
        y: [1e-8, 1],
        label: `Residual`,
        unit: `eV`,
        axis_group: `scf`,
        y_axis: `y2`,
      },
      { x: [1, 2], y: [-2, -1], label: `Energy`, unit: `eV` },
    ]
    await flush_render()
    expect(label(`y`)).toContain(`Energy (eV)`)
    expect(label(`y2`)).toContain(`Residual (eV)`)
  })

  test(`infers a logarithmic scale for a wide positive axis_group`, async () => {
    const plot = await mount_sized_scatter_plot({
      series: [
        { x: [1, 2, 3], y: [1e-6, 1e-3, 1], label: `Residual`, unit: `eV`, axis_group: `scf` },
      ],
      point_tween: { duration: 0 },
    })
    const marker_y = [...plot.querySelectorAll(`.marker`)].map(
      (_, idx) => marker_position(plot, idx).y,
    )
    const spacing = marker_y.slice(1).map((value, idx) => Math.abs(value - marker_y[idx]))
    expect(spacing[0] / spacing[1]).toBeCloseTo(1, 1)
  })

  // A plot appearing on screen must not animate itself into place (markers flying in from the
  // plot centre, lines morphing out of an empty path), so zero and long tween durations must
  // mount to identical geometry.
  test.each([
    [
      `point_tween`,
      `.marker`,
      (marker: Element) => marker.parentElement?.getAttribute(`transform`),
    ],
    [`line_tween`, `path[stroke-width]`, (path: Element) => path.getAttribute(`d`)],
  ] as const)(
    `mounts at final geometry regardless of %s duration`,
    async (tween_prop, selector, read) => {
      const series: DataSeries[] = [{ x: [1, 2, 3], y: [4, 6, 5], markers: `line+points` }]
      const geometry = async (duration: number) => {
        const plot = await mount_sized_scatter_plot({
          series,
          [tween_prop]: { duration },
          legend: null,
        })
        return [...plot.querySelectorAll(selector)].map(read)
      }
      const [instant, tweened] = [await geometry(0), await geometry(60_000)]
      expect(tweened.filter(Boolean).length).toBeGreaterThan(0)
      expect(tweened).toStrictEqual(instant)
    },
  )

  test.each([`x`, `y`] as const)(
    `animates %s quantity changes across new ranges and reordered series`,
    async (axis) => {
      const state = $state<{ series: DataSeries[] }>({
        series: [
          { id: `other`, x: [1, 10], y: [1, 10] },
          { id: `tracked`, x: [3, 7], y: [3, 7] },
        ],
      })
      const plot = await mount_sized_scatter_plot(
        bind_props({ point_tween: { duration: 60_000 }, legend: null }, state),
      )
      const marker = () => query(plot, `[data-series-id="tracked"] .marker`)
      const original = marker()
      const position = original.parentElement?.getAttribute(`transform`)
      vi.spyOn(performance, `now`).mockReturnValue(performance.now() + SETTLE_MS + 1)
      state.series = state.series
        .toReversed()
        .map((series) => ({
          ...series,
          [axis]: series.id === `tracked` ? [240, 180] : [100, 300],
        }))
      await flush_render()
      expect(marker()).toBe(original)
      // The same marker starts its tween at the old position instead of snapping.
      expect(marker().parentElement?.getAttribute(`transform`)).toBe(position)
    },
  )

  // Markers are unclipped (edge points draw whole) and tween in px, so gliding on resize would
  // draw them over whatever sits beside the plot
  test(`every marker stays inside the plot-area clip as the plot resizes`, async () => {
    const plot = await mount_sized_scatter_plot({
      ...bare,
      series: [basic],
      point_tween: { duration: 60_000 },
    })
    for (const [width, height] of [
      [200, 150],
      [600, 450],
    ]) {
      vi.spyOn(performance, `now`).mockReturnValue(performance.now() + SETTLE_MS + 1)
      await resize_element(plot, width, height)
      trigger_resize_observer(plot)
      const clip = await vi.waitFor(() => {
        const rect = clip_rect(plot)
        expect(rect.width).toBeLessThan(width)
        expect(rect.width).toBeGreaterThan(width - 100)
        return rect
      })
      const markers = plot.querySelectorAll(`.marker`)
      expect(markers).toHaveLength(basic.x.length)
      for (const marker of markers) {
        // markers reach their radius plus half their stroke past their centre
        const stroke_width = Number(marker.getAttribute(`stroke-width`))
        const reach = basic.point_style.radius + stroke_width / 2
        const { x, y } = translate_of(marker.parentElement)
        const eps = 1e-9 // the outermost markers fit exactly, up to float round-off
        expect(x - reach).toBeGreaterThanOrEqual(clip.x - eps)
        expect(x + reach).toBeLessThanOrEqual(clip.x + clip.width + eps)
        expect(y - reach).toBeGreaterThanOrEqual(clip.y - eps)
        expect(y + reach).toBeLessThanOrEqual(clip.y + clip.height + eps)
      }
    }
  })

  test(`reports all visible group keys when more than two axes are required`, async () => {
    const target = document.createElement(`div`)
    document.body.append(target)
    expect(() =>
      flushSync(() =>
        mount(ScatterPlot, {
          target,
          props: {
            style: `width: 400px; height: 300px;`,
            series: [
              { x: [1], y: [1], label: `Energy`, unit: `eV` },
              { x: [1], y: [1], label: `Pressure`, unit: `GPa` },
              { x: [1], y: [1], label: `Temperature`, unit: `K` },
            ],
          },
        }),
      ),
    ).toThrow(
      `ScatterPlot cannot automatically assign visible value series: Cannot assign 3 visible axis groups to 2 axes: eV, GPa, K. Set y_axis explicitly or hide an axis group.`,
    )
  })

  // oxfmt-ignore
  test.each([
    [`a step and a number format`, [0, 10, 20, 30, 40, 50], { ticks: -10, format: `.0r` }, [`0`, `10`, `20`, `30`, `40`, `50`]],
    // d3 alone would tick these 10 days by week
    [`a month interval and a date format`, [new Date(2023, 10, 24).getTime(), new Date(2023, 11, 4).getTime()], { ticks: `month`, scale_type: `time`, format: `%b %Y` }, [`Dec 2023`]],
  ] as const)(`x ticks with %s`, async (_desc, x, x_axis, expected) => {
    const plot = await mount_sized_scatter_plot({ series: [{ x, y: [...x] }], x_axis })
    expect(axis_tick_labels(plot, `x`)).toStrictEqual(expected)
  })

  // an integer-format axis zoomed below one unit has no integer to label: decimal ticks, not
  // an empty axis or repeated `0`s; compact labels that would collide gain precision. Integer
  // data on a small span tick by whole units instead of fractional steps between them.
  // oxfmt-ignore
  test.each<[string, number[], AxisConfig, string[]]>([
    [`integer format without an integer in range`, [0.2, 0.8], { format: `d`, range: [0.2, 0.8], ticks: 4 }, [`0.2`, `0.4`, `0.6`, `0.8`]],
    [`compact labels that would collide`, [-1539, -1537], { ticks: [-1539, -1538, -1537] }, [`−1539`, `−1538`, `−1537`]],
    [`integer data`, [0, 2], {}, [`0`, `1`, `2`]],
    [`fractional data`, [0, 1.5], {}, [`0`, `0.5`, `1`, `1.5`]],
    [`integer data with a caller step`, [0, 2], { ticks: -0.5 }, [`0`, `0.5`, `1`, `1.5`, `2`]],
    [`integer data opted out`, [0, 2], { integer: false }, [`0`, `0.5`, `1`, `1.5`, `2`]],
    [`fractional data forced to integers`, [0, 1.5], { integer: true }, [`0`, `1`]],
  ])(`y tick labels for %s`, async (_desc, y, y_axis, expected) => {
    const plot = await mount_sized_scatter_plot({ series: [{ x: [0, 1], y }], y_axis })
    expect(axis_tick_labels(plot, `y`)).toStrictEqual(expected)
  })

  // integer x (sample indices, epochs) over a short span, alone or with a fractional series
  // oxfmt-ignore
  test.each<[string, ScatterProps[`series`], string[]]>([
    [`sample indices`, [{ x: [0, 1, 2, 3], y: [0.1, 0.4, 0.2, 0.3] }], [`0`, `1`, `2`, `3`]],
    [`epochs across two series`, [{ x: [1, 2], y: [1, 2] }, { x: [3, 4], y: [2, 1] }], [`1`, `2`, `3`, `4`]],
    [`a fractional series beside integers`, [{ x: [0, 1], y: [1, 2] }, { x: [1.5], y: [1] }], [`0`, `0.5`, `1`, `1.5`]],
  ])(`x tick labels for %s`, async (_desc, series, expected) => {
    const plot = await mount_sized_scatter_plot({ series })
    expect(axis_tick_labels(plot, `x`)).toStrictEqual(expected)
  })

  const color_series = [{ x: [1, 2, 3], y: [10, 20, 30], color_values: [100, 200, 300] }]
  const mid_point = { x: 2, y: 20, series_idx: 0, point_idx: 1 }
  const june_15 = new Date(2023, 5, 15).getTime()
  // the tooltip shows the plotted point with the hovered key, so each case plots it
  // oxfmt-ignore
  test.each<[string, Partial<ScatterProps>, string[], string[]]>([
    [`axis labels instead of bare x/y`, { series: [{ x: [1, 2, 3], y: [10, 20, 30] }], x_axis: { label: `Time (s)` }, y_axis: { label: `Speed` }, tooltip_point: mid_point }, [`Time: 2 s`, `Speed`, `20`], []],
    [`series label with several series, HTML rendered`, { series: [{ x: [1, 2, 3], y: [10, 20, 30], label: `A<sub>1</sub>lpha` }, { x: [1, 2, 3], y: [5, 15, 25], label: `Beta` }], tooltip_point: mid_point }, [`A1lpha`], [`<sub>`]],
    [`no series label for a single series`, { series: [{ x: [1, 2, 3], y: [10, 20, 30], label: `Only` }], tooltip_point: mid_point }, [], [`Only`]],
    [`color value with color bar title`, { series: color_series, color_bar: { title: `Temperature` }, tooltip_point: { ...mid_point, color_value: 200 } }, [`Temperature`, `200`], []],
    [`color value without title`, { series: color_series, color_bar: {}, tooltip_point: { ...mid_point, color_value: 200 } }, [`Color`, `200`], []],
    [`time and number formats`, { series: [{ x: [june_15, june_15 + 864e5], y: [123.45, 130] }], tooltip_point: { x: june_15, y: 123.45, series_idx: 0, point_idx: 0 }, x_axis: { scale_type: `time`, format: `%b %d, %Y` }, y_axis: { format: `.2r` } }, [`Jun 15, 2023`, `120`], []],
  ])(`default tooltip shows %s`, async (_desc, props, includes, excludes) => {
    const plot = await mount_sized_scatter_plot({ hovered: true, ...props })
    const text = plot.querySelector(`.plot-tooltip`)?.textContent ?? ``
    for (const expected of includes) expect(text).toContain(expected)
    for (const unexpected of excludes) expect(text).not.toContain(unexpected)
    // an axis label's unit is split off into a <small>
    if (props.x_axis?.label) expect(plot.querySelector(`.plot-tooltip small`)?.textContent).toBe(`s`)
  })

  test(`invalid data`, async () => {
    // null entries hold their index, draw nothing and don't break the underlay lookup
    const invalid = [
      {
        x: [1, 2, null, 4, 5] as (number | null)[],
        y: [5, 4, undefined, 2, 1] as (number | null)[],
      },
      null,
      undefined,
      // a JSON null x_axis (e.g. Python None) means the primary one
      { x: [10, 20, 30, 40, 50], y: [10, 20, 30, NaN, NaN], x_axis: null },
      {
        x: [100, 200, 300],
        y: [10, 20, 30],
        line_underlays: [{ x: [100, 300], y: [10, 30] }],
      },
    ] as DataSeries[]
    const invalid_plot = await mount_sized_scatter_plot({ series: invalid })
    expect(invalid_plot.querySelectorAll(`.marker`)).toHaveLength(10)
    document.body.replaceChildren()
    // Null entries must survive the auto-label scan. A throw there only kills the placement
    // effect, so assert placement actually ran: unplaced labels keep the default 10/0 offset.
    const labelled = await mount_sized_scatter_plot({
      series: [
        null,
        {
          x: [1, 5],
          y: [1, 5],
          point_label: [
            { text: `A`, auto_placement: true },
            { text: `B`, auto_placement: true },
          ],
        },
      ] as DataSeries[],
    })
    const label_xs = attrs_of(labelled, `text.label-text`, `x`)
    expect(label_xs).toHaveLength(2)
    expect(label_xs).not.toContain(`10`) // 10 is the un-placed fallback offset
    document.body.replaceChildren()
    const out_of_range_plot = await mount_sized_scatter_plot({
      series: [{ x: [1, 2, 3], y: [4, 5, 6] }],
      x_axis: { range: [100, 200] },
      y_axis: { range: [100, 200] },
    })
    expect(out_of_range_plot.querySelectorAll(`.marker`)).toHaveLength(0)
  })

  test.each([
    [`duplicate ids`, [{ id: `a` }, { id: `a` }], /duplicate "a"/],
    [`duplicate numeric ids`, [{ id: 1 }, { id: 1 }], /duplicate "1"/],
    [`unset ids`, [{}, {}, null], null],
    [`distinct ids`, [{ id: `a` }, { id: 1 }, {}], null],
  ] as const)(`series with %s`, (_desc, series_ids, error) => {
    const series = series_ids.map((ids) => ids && { ...basic, ...ids }) as DataSeries[]
    const mount_plot = () => mount(ScatterPlot, { target: document.body, props: { series } })
    if (error) expect(mount_plot).toThrow(error)
    else expect(mount_plot).not.toThrow()
  })

  test(`hidden series widen no axis and hiding every series keeps the current view`, async () => {
    const state = $state({
      series: [
        { x: [0, 10], y: [0, 1], label: `A` },
        { x: [0, 100], y: [0, 50], label: `B`, visible: false },
      ] as DataSeries[],
    })
    const plot = await mount_sized_scatter_plot(bind_props({ ...bare }, state))
    expect(axis_tick_labels(plot, `x`)).toContain(`10`)
    expect(axis_tick_labels(plot, `x`)).not.toContain(`100`)
    expect(axis_tick_labels(plot, `y`)).not.toContain(`50`)
    state.series[1].visible = true
    await flush_render()
    expect(axis_tick_labels(plot, `x`)).toContain(`100`)
    expect(axis_tick_labels(plot, `y`)).toContain(`50`)
    // Every series hidden: no data backs the auto ranges, so the view stays put
    state.series[0].visible = false
    state.series[1].visible = false
    await flush_render()
    expect(axis_tick_labels(plot, `x`)).toContain(`100`)
    expect(axis_tick_labels(plot, `y`)).toContain(`50`)
    expect(plot.querySelectorAll(`.marker`)).toHaveLength(0)
  })

  // A point missing one coordinate is not drawn, so neither its other coordinate nor its error
  // bar may stretch that axis to where nothing is plotted. Nor may x2 data (e.g. photon energy
  // over wavelength) stretch the primary x axis.
  test(`points missing a coordinate or on x2 widen no primary axis`, async () => {
    const plot = await mount_sized_scatter_plot({
      ...bare,
      series: [
        { x: [0, 10, 1000], y: [0, 1, NaN], x_error: [0, 0, 5000] },
        { x: [5, NaN], y: [0.5, 500], y_error: [0.1, 5000] },
        { x: [-400, 800], y: [0, 1], x_axis: `x2` },
      ],
    })
    const max_tick = (side: `x` | `y`) => Math.max(...axis_tick_labels(plot, side).map(Number))
    expect([max_tick(`x`), max_tick(`y`)]).toStrictEqual([10, 1])
  })

  // One line per enabled axis whose range spans zero (ending at zero counts), at the zero
  // pixel: x=0 halfway across [-10, 10], y=0 halfway up [-15, 15] or at the bottom of [0, 30].
  // A log axis has no zero.
  test.each<[string, AxisConfig, DisplayConfig, string[], Vec2 | null]>([
    [`both ranges span zero`, {}, {}, [`x`, `y`], [0.5, 0.5]],
    [`y range ends at zero`, { range: [0, 30] }, {}, [`x`, `y`], [0.5, 1]],
    [`y range above zero`, { range: [5, 30] }, {}, [`x`], null],
    [`log y axis`, { range: [1, 100], scale_type: `log` }, {}, [`x`], null],
    [`x zero line off`, {}, { x_zero_line: false }, [`y`], null],
  ])(`zero lines: %s`, async (_name, y_axis, display, axes, fractions) => {
    const plot = await mount_sized_scatter_plot({
      series: [{ x: [-5, 0, 5], y: [2, 5, 20] }],
      x_axis: { range: [-10, 10] },
      y_axis: { range: [-15, 15], ...y_axis },
      display,
    })
    const lines = [...plot.querySelectorAll(`.zero-line`)].map((line) => {
      const [x1, x2, y1, y2] = [`x1`, `x2`, `y1`, `y2`].map((key) =>
        Number(line.getAttribute(key)),
      )
      return { x1, x2, y1, y2 }
    })
    // a vertical line marks x=0, a horizontal one y=0
    expect(lines.map(({ x1, x2 }) => (x1 === x2 ? `x` : `y`))).toStrictEqual(axes)
    if (!fractions) return
    const [x_line, y_line] = lines
    const x_frac = (x_line.x1 - y_line.x1) / (y_line.x2 - y_line.x1)
    const y_frac = (y_line.y1 - x_line.y1) / (x_line.y2 - x_line.y1)
    expect(x_frac).toBeCloseTo(fractions[0], 9)
    expect(y_frac).toBeCloseTo(fractions[1], 9)
  })

  // styles.point.symbol_type (the VS Code scatter.symbol_type setting) replaces the per-series
  // Circle/Square/Triangle cycle for markers and legend swatches alike; a point's own
  // point_style.symbol_type still wins
  test.each([undefined, `Triangle`] as const)(
    `styles.point.symbol_type=%s shapes markers and legend swatches`,
    async (symbol_type) => {
      const series = [
        { x: [1, 2], y: [1, 2], label: `A` },
        { x: [1, 2], y: [2, 3], label: `B` },
        { x: [1, 2], y: [3, 4], label: `C`, point_style: { symbol_type: `Diamond` } },
      ] as DataSeries[]
      const plot = await mount_sized_scatter_plot({
        series,
        styles: { point: { symbol_type } },
        legend: {},
      })
      const marker_path = (series_idx: number) =>
        plot.querySelector(`[data-series-id="${series_idx}"] .marker`)?.getAttribute(`d`) ?? ``
      // d3 circles are arc commands; squares/triangles are straight segments. Without the
      // override the cycle gives Circle then Square; with it both series share the shape
      expect(marker_path(0).includes(`A`)).toBe(symbol_type === undefined)
      expect(marker_path(1)).not.toContain(`A`)
      expect(marker_path(0) === marker_path(1)).toBe(symbol_type !== undefined)
      // the authored Diamond survives the override
      expect(marker_path(2)).not.toBe(marker_path(1))
      expect(marker_path(2)).not.toContain(`A`)
      // the legend swatch is the marker's own d3 outline, drawn at a fixed swatch size
      const outline = (path: string) => path.replaceAll(/[-\d.]+/g, ``)
      const swatches = [...plot.querySelectorAll(`.legend-marker path`)].map((path) =>
        outline(path.getAttribute(`d`) ?? ``),
      )
      expect(swatches).toStrictEqual([0, 1, 2].map((idx) => outline(marker_path(idx))))
    },
  )

  const unit_plot = {
    x_axis: { range: [0, 1] as Vec2 },
    y_axis: { range: [0, 1] as Vec2 },
    ...bare,
  }
  const auto_label = (label: { text: string; font_size?: string }) => ({
    x: [0.5],
    y: [0.5],
    point_label: { ...label, auto_placement: true },
  })
  const label_xy = (plot: HTMLElement) => {
    const text = query(plot, `text.label-text`)
    return [`x`, `y`].map((attr) => Number(text.getAttribute(attr)))
  }

  test(`cold-solves labels after placement config changes`, async () => {
    const props = $state({
      series: [auto_label({ text: `A`, font_size: `10px` })],
      label_placement_config: { sa_iterations: 0, candidate_gap: 0 },
      ...unit_plot,
    })
    const plot = await mount_sized_scatter_plot(props)
    const initial_offset = label_xy(plot)
    props.label_placement_config = { sa_iterations: 0, candidate_gap: 100 }
    await tick()
    expect(label_xy(plot)).not.toStrictEqual(initial_offset)
  })

  // warm-starting from the old size's layout would make labels path-dependent, so a host
  // re-deriving its series (e.g. restyling a clicked point) would move them all
  test(`labels after a resize match a fresh solve`, async () => {
    const coords = [0.3, 0.32, 0.34, 0.36, 0.5, 0.52]
    const props = $state({
      series: [
        {
          x: coords,
          y: coords,
          point_label: coords.map((_coord, idx) => ({
            text: `Label ${idx}`,
            auto_placement: true,
          })),
        },
      ],
      ...unit_plot,
    })
    const plot = await mount_sized_scatter_plot(props)
    const layout = () =>
      [...plot.querySelectorAll(`text.label-text`)].map(
        (text) => `${text.getAttribute(`x`)},${text.getAttribute(`y`)}`,
      )
    const initial = layout()
    await resize_element(plot, 250, 200)
    trigger_resize_observer(plot)
    await vi.waitFor(() => expect(layout()).not.toStrictEqual(initial))
    const resized = layout()
    props.series = [...props.series]
    await tick()
    expect(layout()).toStrictEqual(resized)
  })

  // with no gap, an auto label box's nearest point to its marker's centre lies on its edge
  const label_gap = (plot: HTMLElement, text: string, font_size: string) => {
    const [offset_x, offset_y] = label_xy(plot)
    const { width, height } = estimate_label_size(text, font_size, undefined, 20)
    const near_x = Math.max(offset_x - width / 2, Math.min(0, offset_x + width / 2))
    const near_y = Math.max(offset_y - height / 2, Math.min(0, offset_y + height / 2))
    return Math.hypot(near_x, near_y)
  }

  // the placer sizes markers as drawn: a size_values radius, not point_style's default 3 px
  test(`auto labels start at the edge of size-scaled markers`, async () => {
    const plot = await mount_sized_scatter_plot({
      series: [{ ...auto_label({ text: `A`, font_size: `10px` }), size_values: [1] }],
      size_scale: { radius_range: [20, 20] },
      label_placement_config: { sa_iterations: 0, candidate_gap: 0 },
      ...unit_plot,
    })
    expect(label_gap(plot, `A`, `10px`)).toBeCloseTo(20, 6)
  })

  // a second series' points push the label aside only where they're drawn: a line-only series
  // draws none, so its point at the label's spot is no obstacle
  test.each([
    [`line`, false],
    [`points`, true],
  ] as const)(`a %s series' points move auto labels: %s`, async (markers, moved) => {
    const labeled = auto_label({ text: `Label` })
    const other = { x: [0.58, 0.6], y: [0.5, 0.5], markers, point_style: { radius: 12 } }
    const label_at = async (series: DataSeries[]) => {
      document.body.replaceChildren()
      const props = { series, label_placement_config: { sa_iterations: 0 }, ...unit_plot }
      return label_xy(await mount_sized_scatter_plot(props))
    }
    const alone = await label_at([labeled])
    const beside = await label_at([labeled, other])
    if (moved) expect(beside).not.toStrictEqual(alone)
    else expect(beside).toStrictEqual(alone)
  })

  // em labels scale the svg's inherited 20 px (sized against the 12 px text-metrics default, a
  // 2em label sat 9.6 px into its marker's clearance), re-placed when fullscreen applies
  // --scatter-fullscreen-font-size
  test(`em labels are placed at the svg's font size, re-placed on fullscreen`, async () => {
    const props = $state({
      series: [
        { ...auto_label({ text: `AB`, font_size: `2em` }), point_style: { radius: 5 } },
      ],
      label_placement_config: { sa_iterations: 0, candidate_gap: 0 },
      style: `font-size: 20px; --scatter-fullscreen-font-size: 40px`,
      fullscreen: false,
      ...unit_plot,
    })
    onTestFinished(mock_fullscreen())
    const plot = await mount_sized_scatter_plot(props)
    expect(label_gap(plot, `AB`, `2em`)).toBeCloseTo(5, 6)
    const windowed_distance = Math.hypot(...label_xy(plot))
    props.fullscreen = true
    await tick()
    await new Promise(requestAnimationFrame)
    expect(Math.hypot(...label_xy(plot))).toBeGreaterThan(windowed_distance)
  })

  test(`hides auto labels culled by max_neighbors`, async () => {
    const coords = [...Array.from({ length: 6 }, (_val, idx) => 1 + idx * 0.001), 100]
    const plot = await mount_sized_scatter_plot({
      series: [
        {
          x: coords,
          y: coords,
          point_label: coords.map((_coord, idx) => ({
            text: idx < 6 ? `C${idx}` : `Lonely`,
            auto_placement: true,
            font_size: `10px`,
          })),
        },
      ],
      label_placement_config: { max_neighbors: { count: 1, radius: 30 }, sa_iterations: 0 },
    })
    expect(
      [...plot.querySelectorAll(`text.label-text`)].map((label) => label.textContent),
    ).toStrictEqual([`Lonely`])
  })

  // A data change under a resting pointer (e.g. sweep playback) re-reports the hovered point
  // with its new values, then null once it is gone
  test(`coalesces pointer hover to the latest point, clears it on leave, re-reports on data change`, async () => {
    const on_point_hover = vi.fn()
    const state = $state<{ series: DataSeries[] }>({
      series: [{ x: [0, 1], y: [0, 1], markers: `points` }],
    })
    const plot = await mount_sized_scatter_plot(
      bind_props(
        {
          x_axis: { range: [0, 1] as Vec2 },
          y_axis: { range: [0, 1] as Vec2 },
          point_tween: { duration: 0 },
          on_point_hover,
          legend: null,
        },
        state,
      ),
    )
    const svg = plot_svg(plot)
    stub_svg_rect(svg)
    expect(plot.querySelectorAll(`.marker`)).toHaveLength(2)
    const sweep_markers = () => {
      for (const { x: coord_x, y: coord_y } of [0, 1].map((idx) =>
        marker_position(plot, idx),
      )) {
        svg.dispatchEvent(mouse(`mousemove`, { clientX: coord_x, clientY: coord_y }))
      }
    }
    sweep_markers()
    expect(on_point_hover).not.toHaveBeenCalled()
    await next_animation_frame()
    expect(on_point_hover).toHaveBeenCalledTimes(1)
    expect(on_point_hover.mock.calls[0][0]).toMatchObject({ x: 1, y: 1 })
    svg.dispatchEvent(mouse(`mouseleave`))
    expect(on_point_hover).toHaveBeenLastCalledWith(null)
    on_point_hover.mockClear()
    sweep_markers()
    svg.dispatchEvent(mouse(`mouseleave`))
    expect(on_point_hover).toHaveBeenCalledOnce()
    expect(on_point_hover).toHaveBeenLastCalledWith(null)
    await next_animation_frame()
    expect(on_point_hover).toHaveBeenCalledOnce()
    on_point_hover.mockClear()
    await move_to_marker(plot, 1)
    expect(on_point_hover).toHaveBeenLastCalledWith(expect.objectContaining({ x: 1, y: 1 }))
    state.series = [{ x: [0, 1], y: [0, 0.5], markers: `points` }]
    flushSync()
    expect(on_point_hover).toHaveBeenCalledTimes(2)
    expect(on_point_hover).toHaveBeenLastCalledWith(expect.objectContaining({ x: 1, y: 0.5 }))
    state.series = [{ x: [0], y: [0], markers: `points` }]
    flushSync()
    expect(on_point_hover).toHaveBeenLastCalledWith(null)
  })

  // x mode ignores vertical distance, except to break ties between duplicate x-values. y mode is
  // the transposed rule (a spectrum with a vertical frequency axis) and scans every series.
  const peak = [0, 1, 0]
  test.each([
    { mode: `x`, label: `ascending`, x_values: [0, 1, 2], y_values: peak, target_idx: 1 },
    { mode: `x`, label: `descending`, x_values: [2, 1, 0], y_values: peak, target_idx: 1 },
    { mode: `x`, label: `unordered`, x_values: [0, 2, 1], y_values: peak, target_idx: 2 },
    { mode: `x`, label: `tied-x`, x_values: [1, 1, 1], y_values: [0, 0.5, 1], target_idx: 2 },
    { mode: `y`, label: `ascending`, x_values: peak, y_values: [0, 0.5, 1], target_idx: 1 },
    { mode: `y`, label: `unordered`, x_values: peak, y_values: [0, 1, 0.5], target_idx: 2 },
  ] as const)(
    `$mode hover finds the nearest $label point`,
    async ({ mode, label, x_values, y_values, target_idx }) => {
      const on_point_hover = vi.fn()
      const plot = await mount_sized_scatter_plot({
        series: [{ x: [...x_values], y: [...y_values], markers: `points` }],
        x_axis: { range: [0, 2] },
        y_axis: { range: [0, 1] },
        hover_config: { mode, threshold_px: 5 },
        tooltip: false,
        point_tween: { duration: 0 },
        on_point_hover,
        legend: null,
      })
      // hover far off-axis from distinct targets
      const { x: coord_x, y: coord_y } = marker_position(plot, target_idx)
      const offset =
        label === `tied-x`
          ? {}
          : mode === `x`
            ? { dy: (coord_y < 150 ? 290 : 10) - coord_y }
            : { dx: (coord_x < 200 ? 390 : 10) - coord_x }
      await move_to_marker(plot, target_idx, offset)
      expect(on_point_hover).toHaveBeenCalledOnce()
      expect(on_point_hover.mock.calls[0][0]).toMatchObject({
        x: x_values[target_idx],
        y: y_values[target_idx],
      })
      expect(plot.querySelector(`.plot-tooltip`)).toBeNull()
    },
  )

  // The pointer sits on the guide's point at (1, 0.5), near the data point at (1, 0.6)
  const guided_series: DataSeries[] = [
    { x: [0, 1, 2], y: [0.5, 0.5, 0.5], markers: `points`, hoverable: false, label: `guide` },
    { x: [1], y: [0.6], markers: `points`, label: `data` },
  ]
  test.each([`nearest`, `x`, `y`] as const)(
    `%s hover and its shared tooltip skip a hoverable: false series`,
    async (mode) => {
      const on_point_hover = vi.fn()
      const plot = await mount_sized_scatter_plot({
        ...bare,
        series: guided_series,
        x_axis: { range: [0, 2] },
        y_axis: { range: [0, 1] },
        hover_config: { mode, shared: true, threshold_px: 60 },
        on_point_hover,
      })
      await move_to_marker(plot, 1)
      const [{ point, shared }] = on_point_hover.mock.lastCall ?? []
      expect(point).toMatchObject({ x: 1, y: 0.6, series_idx: 1 })
      expect(shared.points).toHaveLength(1)
    },
  )

  test(`clicks, focus and arrow keys skip a hoverable: false series`, async () => {
    const props = { ...bare, series: guided_series, on_point_click: vi.fn() }
    const plot = await mount_sized_scatter_plot({ ...props, marker_renderer: `svg` })
    expect(plot.querySelectorAll(`[role="button"][tabindex]`)).toHaveLength(1)
    const [guide_group, data_group] = plot.querySelectorAll(`g[role="group"][data-series-id]`)
    expect(guide_group.getAttribute(`pointer-events`)).toBe(`none`)
    expect(data_group.hasAttribute(`pointer-events`)).toBe(false)

    const canvas_plot = await mount_sized_scatter_plot({ ...props, marker_renderer: `canvas` })
    await fire(plot_svg(canvas_plot), keydown(`End`))
    await fire(plot_svg(canvas_plot), keydown(`ArrowRight`)) // the only stop wraps to itself
    expect(query(canvas_plot, `[aria-live="polite"]`).textContent).toContain(`data point 1`)
  })

  const shared_rings = (plot: HTMLElement) =>
    [...plot.querySelectorAll(`.shared-hover circle`)].map((ring) => ({
      x: Number(ring.getAttribute(`cx`)),
      y: Number(ring.getAttribute(`cy`)),
    }))
  const tooltip_text = (plot: HTMLElement) =>
    plot.querySelector(`.plot-tooltip`)?.textContent?.replaceAll(/\s+/g, ` `).trim()

  // a rising/falling pair along the shared axis: the mode's (x unless the mode is `y`) for
  // `true`, else the named one whatever the mode picks along
  test.each([
    [`x`, true, `x`],
    [`nearest`, true, `x`],
    [`y`, true, `y`],
    [`nearest`, `y`, `y`],
    [`y`, `x`, `x`],
  ] as const)(
    `mode %s with shared %s rings each series at the hovered %s and lists them in one tooltip`,
    async (mode, shared, axis) => {
      const transposed = axis === `y`
      const series_of = (label: string, along: number[], across: number[]) => ({
        label,
        markers: `points` as const,
        x: transposed ? across : along,
        y: transposed ? along : across,
      })
      const axes = [
        { range: [0, 2] as Vec2, label: `Temperature (K)` },
        { range: [0, 1] as Vec2, label: `Fraction` },
      ]
      const [x_axis, y_axis] = transposed ? axes.toReversed() : axes
      const plot = await mount_sized_scatter_plot({
        ...bare,
        series: [
          series_of(`rising`, [0, 1, 2], [0, 0.5, 1]),
          series_of(`falling`, [0, 1, 2], [1, 0.25, 0]),
          series_of(`elsewhere`, [2], [0.75]),
        ],
        x_axis,
        y_axis,
        hover_config: { mode, shared, threshold_px: 5 },
      })
      await move_to_marker(plot, 4) // the second series' middle point
      // in series order; a series without a point near the hovered value gets no ring or row
      expect(shared_rings(plot)).toStrictEqual([
        marker_position(plot, 1),
        marker_position(plot, 4),
      ])
      const guide = query(plot, `.shared-hover line`)
      const [x1, x2, y1, y2] = [`x1`, `x2`, `y1`, `y2`].map((attr) => guide.getAttribute(attr))
      expect([x1 === x2, y1 === y2]).toStrictEqual([!transposed, transposed])
      expect(tooltip_text(plot)).toBe(`Temperature: 1 K rising: 0.5 falling: 0.25`)
    },
  )

  test(`shared hover keeps the hovered point for its series, breaks other series' ties toward it, reads each on its own axis and hands every point to handlers and custom tooltips`, async () => {
    const on_point_hover = vi.fn()
    const red = `rgb(255, 0, 0)`
    const props: Partial<ScatterProps> = {
      ...bare,
      series: [
        { x: [1, 1, 2], y: [0.8, 0.2, 0.5], label: `ties`, markers: `points` },
        {
          x: [1.1, 1.1, 2],
          y: [250, 50, 250],
          label: `offset`,
          y_axis: `y2`,
          markers: `line`,
          line_style: { color: red },
        },
      ],
      x_axis: { range: [0, 3], label: `Time (fs)` },
      y_axis: { range: [0, 1], label: `Energy (eV)` },
      y2_axis: { range: [0, 300], label: `Force (eV/Å)` },
      hover_config: { mode: `x`, shared: true, threshold_px: 40 },
      on_point_hover,
    }
    const plot = await mount_sized_scatter_plot(props)
    await move_to_marker(plot, 1) // the lower, second of the two points tied at x = 1
    const rings = [...plot.querySelectorAll(`.shared-hover circle`)]
    expect(shared_rings(plot)[0]).toStrictEqual(marker_position(plot, 1))
    expect(rings.map((ring) => ring.getAttribute(`stroke`))).toStrictEqual([
      plot_color(0),
      red,
    ])
    // each row in its own axis' unit, a series sampled at another x saying where
    expect(tooltip_text(plot)).toBe(`Time: 1 fs ties: 0.2 eV offset: 50 eV/Å at 1.1 fs`)
    const { shared } = on_point_hover.mock.lastCall?.[0] ?? {}
    expect(shared.axis).toBe(`x`)
    expect(
      shared.points.map(({ point, y_formatted, cy, color }: ScatterSharedPoint) => ({
        series_idx: point.series_idx,
        point_idx: point.point_idx,
        y_formatted,
        cy,
        color,
      })),
    ).toStrictEqual([
      {
        series_idx: 0,
        point_idx: 1,
        y_formatted: `0.2`,
        cy: shared_rings(plot)[0].y,
        color: plot_color(0),
      },
      {
        series_idx: 1,
        point_idx: 1,
        y_formatted: `50`,
        cy: shared_rings(plot)[1].y,
        color: red,
      },
    ])

    const tooltip = createRawSnippet<[ScatterHandlerProps]>((get_props) => ({
      render: () =>
        `<span>${get_props()
          .shared?.points.map(({ label, y }) => `${label}=${y}`)
          .join(` `)}</span>`,
    }))
    const custom = await mount_sized_scatter_plot({ ...props, tooltip })
    await move_to_marker(custom, 1)
    expect(tooltip_text(custom)).toBe(`ties=0.2 offset=50`)
    expect(shared_rings(custom)).toHaveLength(2)
  })

  // A line is read where the guide meets it between two samples, as drawn: straight, in
  // steps, along d3's monotone curve (the default, 5.5 where the chord has 4) or straight in
  // the pixels of a log axis. Not across a pen lift, out of view, with lines hidden nor on a
  // curve that takes the whole line to place, where its samples (out of the hover radius
  // here) stand for it as they do for markers. Last column: the nearer sample's index.
  test.each<[string, Partial<DataSeries>, Partial<ScatterProps>, string | null, number?]>([
    [`a straight line`, { x: [0, 4], y: [0, 8], line_style: { curve: `linear` } }, {}, `2`],
    [`a step line`, { x: [0, 4], y: [0, 8], line_style: { curve: `step` } }, {}, `0`],
    [`a monotone curve`, { x: [0, 2, 4], y: [0, 8, 8] }, {}, `5.5`],
    [
      `a line on a log axis`,
      { x: [0, 4], y: [1, 10_000], y_axis: `y2`, line_style: { curve: `linear` } },
      { y2_axis: { scale_type: `log`, range: [1, 10_000], format: `.3~g` } },
      `10`,
    ],
    // d3 drops a vertex repeating the one before it: read as [0, 2, 4] / [0, 2, 8]
    [`a curve through a repeated vertex`, { x: [0, 2, 2, 4], y: [0, 2, 2, 8] }, {}, `0.625`],
    [`a curve in falling x`, { x: [4, 2, 0], y: [8, 2, 0] }, {}, `0.625`, 1],
    // flat at its minimum (0, 0) for the vertex before it, out of view
    [`a curve by its vertex out of view`, { x: [-2, 0, 4], y: [8, 0, 8] }, {}, `0.688`, 1],
    // the pen lifts before (0, 0): a new stroke of two vertices, straight
    [
      `a line starting anew at a pen lift`,
      { x: [-2, 0, 4], y: [8, 0, 8], line_breaks: [1] },
      {},
      `2`,
      1,
    ],
    // a line under a log axis' floor is drawn at it: midway from 10,000 to the floor of 1
    [
      `a line held at a log axis' floor`,
      { x: [0, 2], y: [10_000, 0], y_axis: `y2`, line_style: { curve: `linear` } },
      { y2_axis: { scale_type: `log`, range: [1, 10_000], format: `.3~g` } },
      `100`,
    ],
    [`no line across a pen lift`, { x: [0, 4], y: [0, 8], line_breaks: [1] }, {}, null],
    [`no hidden line`, { x: [0, 4], y: [0, 8] }, { styles: { show_lines: false } }, null],
    [
      `no line out of view`,
      { x: [0, 4], y: [0, 100], line_style: { curve: `linear` } },
      {},
      null,
    ],
    [`no natural curve`, { x: [0, 4], y: [0, 8], line_style: { curve: `natural` } }, {}, null],
    [`no line of markers alone`, { x: [0, 4], y: [0, 8], markers: `points` }, {}, null],
  ])(
    `shared hover reads %s where the guide meets it`,
    async (_name, line, props, row, nearer = 0) => {
      const on_point_hover = vi.fn()
      const plot = await mount_sized_scatter_plot({
        ...bare,
        series: [
          { label: `hovered`, markers: `points`, x: [0, 1, 2], y: [1, 1, 1] },
          { label: `line`, markers: `line`, x: [], y: [], ...line },
        ],
        x_axis: { range: [0, 4] },
        y_axis: { range: [0, 8] },
        hover_config: { shared: true, threshold_px: 5 },
        on_point_hover,
        ...props,
      })
      await move_to_marker(plot, 1)
      expect(tooltip_text(plot)).toBe(`x: 1 hovered: 1${row ? ` line: ≈ ${row}` : ``}`)
      const hits: ScatterSharedPoint[] = on_point_hover.mock.lastCall?.[0].shared.points
      expect(hits.map((hit) => hit.interpolated)).toStrictEqual(row ? [false, true] : [false])
      if (!row) return
      // at the hovered x itself, on the guide, carrying its nearer sample's index
      const [hovered, read] = hits
      expect([read.x, read.cx, read.point.point_idx]).toStrictEqual([1, hovered.cx, nearer])
      expect(shared_rings(plot)[1]).toStrictEqual({ x: read.cx, y: read.cy })
    },
  )

  // oxfmt-ignore
  test.each<[string, Pick<DataSeries, `x` | `y`>, Pick<DataSeries, `x` | `y`>, Partial<ScatterProps>, string]>([
    // along y a line is read where it has the hovered y (here at x = 0.5, 1.5 and 2.5)
    [`along y where it crosses the guide nearest the point`, { x: [3], y: [1] }, { x: [0, 1, 2, 3], y: [0, 2, 0, 2] }, { x_axis: { range: [0, 4] }, y_axis: { range: [0, 2] }, hover_config: { shared: `y`, threshold_px: 5 } }, `y: 1 hovered: 3 line: ≈ 2.5`],
    // x = 0 has no pixel on a log axis: the line runs straight from (1, 0) to (4, 8) past it,
    // x = 2 being midway
    [`past a vertex it is not drawn through`, { x: [2], y: [1] }, { x: [1, 0, 4], y: [0, 5, 8] }, { x_axis: { scale_type: `log`, range: [1, 4] }, y_axis: { range: [0, 8] }, hover_config: { shared: true, threshold_px: 5 } }, `x: 2 hovered: 1 line: ≈ 4`],
  ])(`shared hover reads a line %s`, async (_desc, point, line, props, expected) => {
    const plot = await mount_sized_scatter_plot({
      ...bare,
      series: [
        { label: `hovered`, markers: `points`, ...point },
        { label: `line`, markers: `line`, ...line, line_style: { curve: `linear` } },
      ],
      ...props,
    })
    await move_to_marker(plot, 0)
    expect(tooltip_text(plot)).toBe(expected)
  })

  // The guide passes through the hovered marker where it is drawn, 30 px right of x = 1. A
  // line is read there, through its samples and not their markers' offsets, without the raw
  // value of either sample.
  test(`shared hover reads a line at the guide of a point drawn off its x`, async () => {
    const on_point_hover = vi.fn()
    const plot = await mount_sized_scatter_plot({
      ...bare,
      series: [
        { label: `hovered`, markers: `points`, x: [1], y: [1], point_offset: { x: 30, y: 0 } },
        {
          label: `line`,
          markers: `line`,
          x: [0, 4],
          y: [0, 8],
          raw_y: [0.5, 8.5],
          line_style: { curve: `linear` },
          point_offset: { x: 20, y: 20 },
        },
      ],
      x_axis: { range: [0, 4] },
      y_axis: { range: [0, 8] },
      hover_config: { shared: true, threshold_px: 5 },
      on_point_hover,
    })
    await move_to_marker(plot, 0)
    const hits: ScatterSharedPoint[] = on_point_hover.mock.lastCall?.[0].shared.points
    const [hovered, read] = hits
    expect(read.cx).toBe(hovered.cx)
    expect(shared_rings(plot)[1]).toStrictEqual({ x: read.cx, y: read.cy })
    expect(read.x).toBeGreaterThan(1.1)
    expect(read.y).toBeCloseTo(2 * read.x, 9)
    expect([read.interpolated, read.raw_y]).toStrictEqual([true, undefined])
  })

  // A sample a fraction of a pixel off the guide stands for itself, raw value and all
  test(`shared hover takes a sample within half a pixel of the guide over the line`, async () => {
    const on_point_hover = vi.fn()
    const plot = await mount_sized_scatter_plot({
      ...bare,
      series: [
        { label: `hovered`, markers: `points`, x: [1], y: [1] },
        { label: `line`, markers: `line`, x: [0, 1.001, 4], y: [7, 3, 7], raw_y: [7, 3.5, 7] },
      ],
      x_axis: { range: [0, 4] },
      y_axis: { range: [0, 8] },
      hover_config: { shared: true, threshold_px: 5 },
      on_point_hover,
    })
    await move_to_marker(plot, 0)
    const hits: ScatterSharedPoint[] = on_point_hover.mock.lastCall?.[0].shared.points
    const [hovered, sample] = hits
    expect([sample.interpolated, sample.x, sample.y, sample.raw_y]).toStrictEqual([
      false,
      1.001,
      3,
      3.5,
    ])
    const off_guide = Math.abs(sample.cx - hovered.cx)
    expect(off_guide).toBeGreaterThan(0)
    expect(off_guide).toBeLessThan(0.5)
  })

  // 14 series at x = 1 and 12 rows: the hovered series and its nearest in y, in series order
  test.each([
    [
      `nearest the hovered point`,
      (idx: number) => idx,
      10,
      [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
    ],
    [`with the hovered one among ties`, () => 0, 13, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13]],
  ])(
    `shared hover with more series than rows lists those %s`,
    async (_name, y_of, hovered, listed) => {
      const plot = await mount_sized_scatter_plot({
        ...bare,
        series: Array.from({ length: 14 }, (_, idx) => ({
          x: [1],
          y: [y_of(idx)],
          markers: `points` as const,
        })),
        x_axis: { range: [0, 2] },
        y_axis: { range: [0, 13] },
        hover_config: { shared: true },
        tooltip_point: { x: 1, y: y_of(hovered), series_idx: hovered, point_idx: 0 },
        hovered: true,
      })
      // every series keeps its ring
      expect(shared_rings(plot)).toHaveLength(14)
      const rows = listed.map((idx) => `Series ${idx + 1}: ${y_of(idx)}`)
      expect(tooltip_text(plot)).toBe(`x: 1 ${rows.join(` `)} +2 more`)
    },
  )

  test(`cancels queued pointer hover when destroyed`, async () => {
    vi.spyOn(HTMLElement.prototype, `clientWidth`, `get`).mockReturnValue(400)
    vi.spyOn(HTMLElement.prototype, `clientHeight`, `get`).mockReturnValue(300)
    const on_point_hover = vi.fn()
    const component = mount(ScatterPlot, {
      target: document.body,
      props: { series: [{ x: [0], y: [0] }], on_point_hover },
    })
    flushSync()
    document
      .querySelector(`svg`)
      ?.dispatchEvent(mouse(`mousemove`, { clientX: 1, clientY: 1 }))
    await unmount(component)
    await next_animation_frame()
    expect(on_point_hover).not.toHaveBeenCalled()
  })

  const fill_plot_props = (): Partial<ScatterProps> => ({
    series: [{ x: [0, 1], y: [0, 1] }],
    x_axis: { range: [0, 1] as Vec2 },
    y_axis: { range: [0, 1] as Vec2 },
    legend: null,
  })

  // A marker inside a fill is hovered together with it: on_point_hover and on_fill_hover are
  // separate channels, so one hover never clears the other
  test(`a point inside a fill reports both hovers at once`, async () => {
    const [on_point_hover, on_fill_hover] = [vi.fn(), vi.fn()]
    const plot = await mount_sized_scatter_plot({
      ...fill_plot_props(),
      fill_regions: [{ id: `band`, lower: 0, upper: 1 }],
      on_point_hover,
      on_fill_hover,
      point_tween: { duration: 0 },
    })
    await hover(svg_query(`.fill-region`))
    await move_to_marker(plot, 1)
    expect(on_fill_hover).toHaveBeenLastCalledWith(
      expect.objectContaining({ region_id: `band` }),
    )
    expect(on_point_hover).toHaveBeenLastCalledWith(
      expect.objectContaining({ point: expect.objectContaining({ x: 1, y: 1 }) }),
    )
  })

  test(`fill hover keys by explicit id or fallback index, stable across data updates`, async () => {
    const make_fills = (): FillRegion[] => [
      { id: `lead`, lower: 0, upper: 0.1, fill: `transparent` },
      { lower: 0.2, upper: 0.4, fill: `steelblue` },
      { id: `1`, lower: 0.5, upper: 0.7, fill: `slategray` },
    ]
    const state = $state({ fill_regions: make_fills() })
    await mount_sized_scatter_plot(bind_props(fill_plot_props(), state))
    const hovered = (idx: number) =>
      svg_query(`[aria-label="Fill region ${idx + 1}"]`).classList.contains(`hovered`)
    await hover(svg_query(`[aria-label="Fill region 2"]`)) // fallback index 1 vs explicit id `1`
    expect([hovered(1), hovered(2)]).toStrictEqual([true, false])
    const rerender = async (fills: FillRegion[]) => {
      state.fill_regions = fills
      await flush_render()
    }
    await rerender(make_fills())
    expect(hovered(1)).toBe(true)
    // a unique explicit id keeps its hover when an insertion shifts its source index
    await hover(svg_query(`[aria-label="Fill region 1"]`))
    await rerender([
      { id: `inserted`, lower: 0.3, upper: 0.4, fill: `transparent` },
      ...make_fills(),
    ])
    expect(document.querySelectorAll(`.fill-region`)).toHaveLength(4)
    expect([hovered(0), hovered(1)]).toStrictEqual([false, true])
  })

  // ids 1 and `1` would both key as `1`
  test.each([
    [`duplicate`, `duplicate`],
    [1, `1`],
  ])(`keeps fill IDs %j and %j keyed and hovered apart`, async (first_id, second_id) => {
    const fill_regions: FillRegion[] = [
      { id: first_id, lower: 0, upper: 0.2, fill: `steelblue` },
      { id: second_id, lower: 0.4, upper: 0.6, fill: `slategray` },
    ]
    await mount_sized_scatter_plot({ ...fill_plot_props(), fill_regions })
    const fills = document.querySelectorAll<SVGGElement>(`.fill-region`)
    expect(fills).toHaveLength(fill_regions.length)
    await hover(fills[0])
    expect(fills[0].classList.contains(`hovered`)).toBe(true)
    expect(fills[1].classList.contains(`hovered`)).toBe(false)
  })

  test(`legend clicks toggle and isolate fills, and a hidden fill keeps its legend item`, async () => {
    const state = $state({
      fill_regions: [
        { id: `band`, label: `Band`, lower: 0, upper: 0.5, fill: `steelblue` },
        { id: `cap`, label: `Cap`, lower: 0.6, upper: 0.8, fill: `tomato` },
      ] as FillRegion[],
    })
    await mount_sized_scatter_plot(bind_props({ ...fill_plot_props(), legend: {} }, state))
    await tick()
    const fill_item = (label: string) =>
      [...document.querySelectorAll<HTMLElement>(`.legend-item.fill-item`)].find((element) =>
        element.textContent?.includes(label),
      )
    const fire_fill = async (label: string, type: `click` | `dblclick`) => {
      fill_item(label)?.dispatchEvent(mouse(type))
      await flush_render()
    }
    const visibility = () => state.fill_regions.map((region) => region.visible)
    expect(document.querySelectorAll(`.fill-region`)).toHaveLength(2)
    // click hides only that fill (writes `visible` into the bound fill_regions); the fill is
    // no longer drawn, but its legend item persists (greyed) so it can be toggled back
    await fire_fill(`Band`, `click`)
    expect(visibility()).toStrictEqual([false, undefined])
    expect(document.querySelectorAll(`.fill-region`)).toHaveLength(1)
    expect(fill_item(`Band`)?.classList.contains(`is-hidden`)).toBe(true)
    // hovering the hidden fill's legend item must not mark it active (nothing renders to highlight)
    fill_item(`Band`)?.dispatchEvent(mouse(`mouseenter`))
    await flush_render()
    expect(fill_item(`Band`)?.classList.contains(`active`)).toBe(false)
    await fire_fill(`Band`, `click`)
    expect(visibility()).toStrictEqual([true, undefined])
    // double-click isolates the fill; a second double-click on the sole visible fill shows all
    await fire_fill(`Cap`, `dblclick`)
    expect(visibility()).toStrictEqual([false, true])
    await fire_fill(`Cap`, `dblclick`)
    expect(visibility()).toStrictEqual([true, true])
    // double-clicking a hidden fill while another is visible isolates the clicked one
    await fire_fill(`Band`, `dblclick`)
    expect(visibility()).toStrictEqual([true, false])
  })

  test(`log axis clamps non-positive fill coords to the domain floor, not a tiny epsilon`, async () => {
    // y=0 has no log image: clamp it to y_min (the bottom edge), not 1e-10 far outside the plot
    const plot = await mount_sized_scatter_plot({
      series: [{ x: [1, 10, 100], y: [2, 20, 80] }],
      x_axis: { range: [1, 100] },
      y_axis: { scale_type: `log`, range: [1, 100] },
      fill_regions: [{ lower: 0, upper: { type: `series`, series_idx: 0 } }],
      line_tween: { duration: 0 },
    })
    const path_d = query(plot, `.fill-region path`).getAttribute(`d`) ?? ``
    const coords = (path_d.match(/-?\d+\.?\d*/g) ?? []).map(Number)
    expect(coords.length).toBeGreaterThan(0) // guard: Math.max(...[]) is -Infinity, a false pass
    expect(Math.max(...coords.map(Math.abs))).toBeLessThan(1000)
  })

  // a fresh derive object per use: one test reassigns its callbacks in place
  const times_10 = () => ({
    forward: (val: number) => 10 * val,
    inverse: (val: number) => val / 10,
  })

  test.each([
    [`log axis default`, { scale_type: `log`, range: [1, 100] }, 16],
    [`minor_ticks: false`, { scale_type: `log`, range: [1, 100], minor_ticks: false }, 0],
    [`linear axis`, { range: [1, 100] }, 0],
  ] satisfies [string, AxisConfig, number][])(
    `y minor ticks: %s`,
    async (_, y_axis, n_minor) => {
      const plot = await mount_sized_scatter_plot({
        series: [{ x: [1, 10, 100], y: [2, 20, 80] }],
        x_axis: { range: [1, 100] },
        y_axis,
      })
      const minors = plot.querySelectorAll(`.y-axis line.minor-tick`)
      expect(minors).toHaveLength(n_minor)
      // shorter and fainter than the major tick marks, and unlabeled (outside the .tick groups)
      for (const line of minors) {
        expect(line.getAttribute(`x1`)).toBe(`-3`)
        expect(line.getAttribute(`stroke-opacity`)).toBe(`0.5`)
        expect(line.closest(`.tick`)).toBeNull()
      }
    },
  )

  // Poles shrink the domain to finite samples. Invalid inverses suppress all ticks.
  // oxfmt-ignore
  test.each([
    [`log10 over log x`, { scale_type: `log`, range: [0.1, 100] }, Math.log10, (val: number) => 10 ** val, [`−1`, `−0.5`, `0`, `0.5`, `1`, `1.5`, `2`]],
    [`1240/E from E = 0`, { range: [0, 10] }, (val: number) => 1240 / val, (val: number) => 1240 / val, [`6k`, `4k`, `2k`]],
    [`constant`, { range: [1, 10] }, () => 3, () => 1, []],
    [`inverse not undoing forward`, { range: [1, 10] }, (val: number) => 2 * val, (val: number) => val, []],
  ] as const)(`derived x2 labels: %s`, async (_name, x_axis, forward, inverse, expected) => {
    const plot = await mount_sized_scatter_plot({
      series: [{ x: [...x_axis.range], y: [1, 2] }],
      x_axis: { ...x_axis, range: [...x_axis.range] },
      x2_axis: { derive: { forward, inverse } },
    })
    expect(axis_tick_labels(plot, `x2`)).toStrictEqual(expected)
  })

  test(`top marginal on a derived x2 bins over the derived domain`, async () => {
    const axes: { x_axis: AxisConfig; x2_axis: AxisConfig } = {
      x_axis: { range: [0, 10] },
      x2_axis: { range: [40, 60], derive: times_10() },
    }
    const plot = await mount_sized_scatter_plot({
      series: [
        { x: [0, 10], y: [1, 2] },
        { x: [20, 50, 80], y: [1, 2, 3], x_axis: `x2` },
      ],
      ...axes,
      marginals: { top: { type: `histogram`, axis: `x2` } },
    })
    expect(plot.querySelectorAll(`.marginal-top rect`)).toHaveLength(3)
    // and its markers and lines are culled against that domain too: all 5 points draw
    expect(plot.querySelectorAll(`.marker`)).toHaveLength(5)
    // a line wholly outside x2's own range but inside the derived domain is drawn
    const line_plot = await mount_sized_scatter_plot({
      series: [{ x: [70, 80], y: [1, 2], x_axis: `x2`, markers: `line` }],
      ...axes,
      line_tween: { duration: 0 },
    })
    expect(plot_svg(line_plot).querySelectorAll(`path[fill="none"][d^="M"]`)).toHaveLength(1)
  })

  // domain sampling (64 steps) misses a narrow gap where the conversion is undefined: interval
  // majors and log minors at it are dropped, valid ticks on either side kept
  // oxfmt-ignore
  test.each([
    [`interval majors`, { range: [0, 1] }, { ticks: -0.49 }, [0.49, 0.495], `.tick`, [0, 0.98]],
    [`log minors`, { range: [0.1, 1.1] }, { scale_type: `log` }, [0.499, 0.501], `line.minor-tick`, 7],
  ] as const)(
    `derived x2 drops %s where the conversion is undefined`,
    async (_name, x_axis, x2_config, [gap_lo, gap_hi], selector, expected) => {
      const plot = await mount_sized_scatter_plot({
        series: [{ x: [...x_axis.range], y: [1, 2] }],
        x_axis: { range: [...x_axis.range] },
        x2_axis: {
          ...x2_config,
          derive: {
            forward: (val: number) => (val >= gap_lo && val <= gap_hi ? NaN : val),
            inverse: (val: number) => val,
          },
        },
      })
      const marks = [...plot.querySelectorAll(`.x2-axis ${selector}`)]
      if (typeof expected === `number`) expect(marks).toHaveLength(expected)
      else expect(marks.map((el) => Number(el.textContent))).toStrictEqual(expected)
    },
  )

  // Overlay domains and the tick cache must follow a mutated derive object.
  test(`derived x2 over log x: log ticks, overlay range, scale_type and derive changes`, async () => {
    let overlay_ctx = (): UserContentProps | undefined => undefined
    const state = $state<{ series: DataSeries[]; x_axis: AxisConfig; x2_axis: AxisConfig }>({
      series: [{ x: [1, 10, 100], y: [1, 2, 3] }],
      x_axis: { scale_type: `log`, range: [1, 100] },
      x2_axis: { derive: times_10() },
    })
    const children = createRawSnippet<[UserContentProps]>((get_ctx) => {
      overlay_ctx = get_ctx
      return { render: () => `<span></span>` }
    })
    const plot = await mount_sized_scatter_plot(bind_props({ children }, state))
    const { x2_range, x2_scale_fn, x_range, x_scale_fn } = overlay_ctx() ?? {}
    if (!x2_range || !x2_scale_fn || !x_range || !x_scale_fn)
      throw new Error(`children snippet got no x/x2 range or scale`)
    expect(x2_range).toStrictEqual([10, 1000])
    // range and scale agree: the x2 range ends land on the x range ends
    expect(x2_range.map(x2_scale_fn)).toStrictEqual(x_range.map(x_scale_fn))
    expect(plot.querySelectorAll(`.x2-axis line.minor-tick`)).toHaveLength(16)
    const x2_labels = () =>
      [...plot.querySelectorAll(`.x2-axis .tick text`)].map((el) => el.textContent)
    expect(x2_labels()).toStrictEqual([`10`, `100`, `1k`])
    state.x2_axis = { ...state.x2_axis, scale_type: `linear` }
    await flush_render()
    const linear = x2_labels()
    expect(linear).toStrictEqual([`200`, `400`, `600`, `800`, `1k`])
    expect(plot.querySelectorAll(`.x2-axis line.minor-tick`)).toHaveLength(0)
    const derive = state.x2_axis.derive
    if (!derive) throw new Error(`x2_axis.derive missing`)
    state.x2_axis = {
      ...state.x2_axis,
      derive: Object.assign(derive, {
        forward: (val: number) => 2 * val,
        inverse: (val: number) => val / 2,
      }),
    }
    await flush_render()
    expect(x2_labels()).toStrictEqual([`50`, `100`, `150`, `200`])
  })

  // a derived x2's zero line follows its displayed domain (forward image of x), not x2's range:
  // x in [0, 10] with x2 = x - 5 puts x2 = 0 halfway across
  test(`derived x2 zero line uses the displayed x2 domain`, async () => {
    const plot = await mount_sized_scatter_plot({
      series: [{ x: [0, 10], y: [1, 2] }],
      x_axis: { range: [0, 10] },
      x2_axis: {
        range: [1, 10],
        derive: { forward: (val: number) => val - 5, inverse: (val: number) => val + 5 },
      },
      y_axis: { range: [1, 2] },
      display: { x_zero_line: false, y_zero_line: false, x2_zero_line: true },
    })
    const lines = [...plot.querySelectorAll(`.zero-line`)]
    expect(lines).toHaveLength(1)
    const x_ticks = [...plot.querySelectorAll(`.x-axis .tick`)]
    const tick_x = (label: string) =>
      translate_of(x_ticks.find((el) => el.textContent?.trim() === label) ?? x_ticks[0]).x
    const [x_lo, x_hi] = [tick_x(`0`), tick_x(`10`)]
    expect(x_hi).toBeGreaterThan(x_lo)
    expect(Number(lines[0].getAttribute(`x1`))).toBeCloseTo((x_lo + x_hi) / 2, 6)
  })

  test(`derived x2 axis shows wavelength ticks above a photon-energy x axis`, async () => {
    const hc = 1239.84198
    const plot = await mount_sized_scatter_plot({
      series: [{ x: [1.5, 3, 6], y: [1, 2, 3] }],
      x_axis: { range: [1.5, 6], label: `Energy (eV)` },
      x2_axis: {
        label: `Wavelength (nm)`,
        derive: { forward: (energy: number) => hc / energy, inverse: (nm: number) => hc / nm },
      },
    })
    const x2_axis_ticks = [...plot.querySelectorAll(`.x2-axis .tick`)]
    expect(x2_axis_ticks.length).toBeGreaterThanOrEqual(3)
    // nice wavelengths (multiples of 100 nm) between 1240/6 and 1240/1.5
    const values = x2_axis_ticks.map((axis_tick) =>
      Number(axis_tick.querySelector(`text`)?.textContent?.replaceAll(`,`, ``)),
    )
    expect(values.every((nm) => nm % 100 === 0 && nm >= 206 && nm <= 827)).toBe(true)
    // each wavelength sits where the x axis puts its photon energy: 400 nm at 3.0996 eV
    const x_axis_ticks = [...plot.querySelectorAll(`.x-axis .tick`)]
    const [x_lo, x_hi] = [x_axis_ticks[0], x_axis_ticks.at(-1)].map((axis_tick) => [
      Number(axis_tick?.querySelector(`text`)?.textContent),
      translate_of(axis_tick).x,
    ])
    const energy_px = (energy: number) =>
      x_lo[1] + ((energy - x_lo[0]) / (x_hi[0] - x_lo[0])) * (x_hi[1] - x_lo[1])
    for (const [idx, axis_tick] of x2_axis_ticks.entries()) {
      expect(translate_of(axis_tick).x).toBeCloseTo(energy_px(hc / values[idx]), 6)
    }
    // the title renders with the axis although no series uses x2
    expect(plot.querySelector(`.x2-axis`)?.textContent).toContain(`Wavelength (nm)`)
  })

  const decorated_series = (): DataSeries[] => [
    { ...basic, label: `A`, color_values: basic.x },
    { ...basic, label: `B` },
  ]

  // The solver counts grouped series, fill entries and group headers in the grid the legend
  // renders after a chevron toggle, whether the collapsed set comes from the caller or the plot
  test.each([
    [`caller set`, new SvelteSet([`Signals`]), 1, 4],
    [`plot-owned set`, undefined, 4, 1],
  ])(
    `auto tracks follow chevron toggles with %s`,
    async (_, collapsed_groups, before, after) => {
      mock_decoration_measurements()
      const plot = await mount_sized_scatter_plot({
        series: [
          { ...basic, label: `A`, legend_group: `Signals` },
          { ...basic, label: `B`, legend_group: `Signals` },
        ],
        fill_regions: [
          { label: `Band`, legend_group: `Signals`, lower: 2, upper: 4, fill: `steelblue` },
        ],
        legend: { layout: `vertical`, layout_tracks: `auto`, collapsed_groups },
      })
      const rows = () => plot.querySelector<HTMLElement>(`.legend`)?.style.gridTemplateRows
      await vi.waitFor(() => expect(rows()).toBe(`repeat(${before}, auto)`))
      plot.querySelector<HTMLElement>(`.group-chevron`)?.click()
      await vi.waitFor(() => expect(rows()).toBe(`repeat(${after}, auto)`))
    },
  )

  test(`keeps the unified decoration solution disjoint initially and across resize`, async () => {
    mock_decoration_measurements()
    const plot = await mount_sized_scatter_plot({
      series: decorated_series(),
      legend: { responsive: true },
      color_bar: { responsive: true },
    })
    // returns the colorbar rect once it is solved clear of the legend
    const disjoint_colorbar = () => {
      const legend_rect = solved_decoration_rect(doc_query(`.legend`))
      const colorbar_rect = solved_decoration_rect(doc_query(`.colorbar-wrapper`))
      expect(rects_overlap(legend_rect, colorbar_rect)).toBe(false)
      return colorbar_rect
    }
    const { width, height } = await vi.waitFor(disjoint_colorbar)
    await resize_element(plot, 650, 360)
    await flush_render()
    await vi.waitFor(() => expect(disjoint_colorbar()).toMatchObject({ width, height }))
  })

  const cloud = (x: number[], y: number[], label = ``) => ({ x, y, color_values: y, label })
  const full_axis = { range: [0, 10] as Vec2 }
  const free_bottom_right = [cloud([0.5, 0.5, 9.5, 5], [0.5, 9.5, 9.5, 9.5])]
  const free_bottom_left = [cloud([9.5, 9.5, 0.5], [0.5, 9.5, 9.5])]
  const free_bottom = [cloud([5, 9.5], [9, 9.5])] // more room at the left
  const corner_of = (plot: HTMLElement, selector = `.colorbar-wrapper`) => {
    if (!plot.querySelector(selector)) return `gone`
    const { x, y } = solved_decoration_rect(query(plot, selector))
    return `${y > 75 ? `bottom` : `top`} ${x > 150 ? `right` : `left`}`
  }
  const paint = async () => {
    await flush_render()
    await next_animation_frame()
  }

  // a dropdown keeps the colorbar on an empty plot
  test.each([
    [`a dropdown`, { property_options: [{ key: `energy`, label: `Energy` }] }],
    [`no dropdown`, {}],
  ])(`a colorbar with %s keeps its corner until data reaches it`, async (_, color_bar) => {
    const axes = { x_axis: full_axis, y_axis: full_axis }
    const props = $state({ ...bare, ...axes, color_bar, series: [] as DataSeries[] })
    const plot = await mount_sized_scatter_plot(props)
    const has_dropdown = `property_options` in color_bar
    for (const [series, expected] of [
      [free_bottom_right, `bottom right`],
      [[], `bottom right`],
      [free_bottom, `bottom right`],
      [free_bottom_left, `bottom left`],
      [[], `bottom left`],
      [free_bottom, `bottom left`],
      [free_bottom_right, `bottom right`],
      [[], `bottom right`],
    ] as const) {
      props.series = [...series]
      await paint()
      const shown = has_dropdown || series.length > 0
      expect(corner_of(plot)).toBe(shown ? expected : `gone`)
    }
    // hidden and shown again, as in a tab
    const { clientWidth: width, clientHeight: height } = plot
    for (const size of [[0, 0] as const, [width, height] as const]) {
      await resize_element(plot, ...size)
      trigger_resize_observer(plot)
      await paint()
    }
    props.series = free_bottom
    await paint()
    expect(corner_of(plot)).toBe(`bottom right`)
  })

  test(`a colorbar stays where it was pushed while the data changes every frame`, async () => {
    const axes = { x_axis: full_axis, y_axis: full_axis }
    const props = $state({ ...bare, ...axes, color_bar: {}, series: free_bottom_right })
    const plot = await mount_sized_scatter_plot(props)
    await paint()
    const frames = [free_bottom_left, free_bottom_left, free_bottom, free_bottom]
    await new Promise<void>((resolve) => {
      const update = () => {
        const series = frames.shift()
        if (!series) return resolve()
        requestAnimationFrame(update)
        props.series = [...series]
        flushSync()
        return undefined
      }
      requestAnimationFrame(update)
    })
    expect(corner_of(plot)).toBe(`bottom left`)
  })

  // the pointer holds a legend in place, so a move solved under it was never on screen
  test(`a hovered legend is back in its corner once the data covering it is hidden`, async () => {
    mock_decoration_measurements()
    const shown = [`A`, `B`].map((label) => ({ ...free_bottom[0], label }))
    const covering = cloud([1, 2], [1, 2], `C`)
    const axes = { x_axis: full_axis, y_axis: full_axis }
    const props = $state({ ...bare, ...axes, legend: {}, color_bar: null, series: [...shown] })
    const plot = await mount_sized_scatter_plot(props)
    await paint()
    expect(corner_of(plot, `.legend`)).toBe(`bottom left`)
    void fire(query(plot, `.legend`), new MouseEvent(`mouseenter`))
    for (const [series, expected] of [
      [[...shown, covering], `bottom right`],
      [shown, `bottom left`],
    ] as const) {
      props.series = [...series]
      await paint()
      expect(corner_of(plot, `.legend`)).toBe(expected)
    }
  })

  // The tooltip dodges a pinned legend and colorbar through the frame's exclusion list.
  // place_tooltip sums overlap areas, so a rect listed twice would be dodged twice.
  test(`lists a pinned legend and colorbar once each for the tooltip to dodge`, async () => {
    mock_decoration_measurements()
    const plot = await mount_sized_scatter_plot({
      series: decorated_series(),
      legend: { style: `position: absolute; left: 23px; top: 31px;` },
      color_bar: { wrapper_style: `position: absolute; right: 9px; top: 17px;` },
    })
    const place_tooltip = vi.spyOn(tooltip_layout, `place_tooltip`)
    await move_to_marker(plot, 0)
    const { exclusion_rects } = place_tooltip.mock.lastCall?.[0] ?? {}
    if (!exclusion_rects) throw new Error(`Expected place_tooltip to run on hover`)
    const rect_keys = exclusion_rects.map((rect) => JSON.stringify(rect))
    expect(rect_keys.length).toBeGreaterThanOrEqual(2) // pinned legend + pinned colorbar
    expect(new Set(rect_keys).size).toBe(rect_keys.length)
  })

  test(`non-responsive legend avoids layout reads when data changes`, async () => {
    const layout_spy = mock_decoration_measurements()
    const series = $state<DataSeries[]>([
      { ...basic, label: `A` },
      { ...basic, label: `B` },
    ])
    const plot = await mount_sized_scatter_plot({ series, legend: { responsive: false } })
    await resize_element(plot, 401, 300)
    await tick()
    const legend = doc_query(`.legend`)
    const initial_position = { left: legend.style.left, top: legend.style.top }
    layout_spy.mockClear()
    series[0].y = [6, 4, 9, 3, 8]
    await flush_render()
    expect(layout_spy).not.toHaveBeenCalled()
    expect({ left: legend.style.left, top: legend.style.top }).toStrictEqual(initial_position)
  })

  // NaN/null colour and size values must neither widen the scales nor paint a NaN colour:
  // those points fall back to the series colour and default radius.
  test(`color_values and size_values with NaN fall back per point without widening the scales`, async () => {
    const plot = await mount_sized_scatter_plot({
      series: [
        {
          x: [1, 2, 3, 4],
          y: [1, 2, 3, 4],
          // distinct ranges catch a size scale reading the colour range
          color_values: [0, NaN, 100, null] as number[],
          size_values: [1, NaN, 9, null] as number[],
        },
      ],
      size_scale: { radius_range: [2, 10] },
      color_scale: `interpolateViridis`,
      color_bar: {},
      ...bare,
    })
    const tick_labels = [...plot.querySelectorAll(`.colorbar .tick-label`)].map(
      (label) => label.textContent,
    )
    expect(tick_labels[0]).toBe(`0`)
    expect(tick_labels.at(-1)).toBe(`100`)
    const markers = [...plot.querySelectorAll<SVGPathElement>(`path.marker`)]
    expect(markers.map(marker_radius)).toStrictEqual([2, 2.5, 10, 2.5])
    const fills = markers.map(marker_fill)
    expect(fills[0]).toBe(`#440154`) // viridis(0)
    expect(fills[2]).toBe(`#fde725`) // viridis(1)
    expect(fills[1]).toBe(fills[3])
    expect(fills[1]).not.toMatch(/NaN/)
  })

  // A 0 has no log image: the smallest positive value is the auto floor, so 0 clamps to it
  // instead of flooring at LOG_EPS and squashing 1..100 into the top of the ramp
  test(`log color and size scales floor at the smallest positive value`, async () => {
    const values = [0, 1, 10, 100]
    const plot = await mount_sized_scatter_plot({
      series: [
        { x: [1, 2, 3, 4], y: [1, 2, 3, 4], color_values: values, size_values: values },
      ],
      size_scale: { type: `log`, radius_range: [2, 10] },
      color_scale: { type: `log`, scheme: `interpolateViridis` },
      color_bar: {},
      ...bare,
    })
    const markers = [...plot.querySelectorAll<SVGPathElement>(`path.marker`)]
    // palette positions over the log range [1, 100]: 10 sits exactly halfway
    expect(markers.map(marker_fill)).toStrictEqual(
      [0, 0, 0.5, 1].map((frac) => rgb(interpolateViridis(frac)).formatHex()),
    )
    expect(markers.map(marker_radius)).toStrictEqual([2, 2, 6, 10])
    const tick_labels = plot.querySelectorAll(`.colorbar .tick-label`)
    expect(tick_labels[0]?.textContent).toBe(`1`)
  })

  // Re-encoding colour or size (e.g. picking another column) glides markers like a data move.
  // Colours d3 can't parse (CSS variables) can't blend, so they switch at the start.
  test(`markers tween colour and size with the position`, async () => {
    // Svelte's frame loop keeps the real requestAnimationFrame, but reads this faked clock
    vi.useFakeTimers({ toFake: [`performance`] })
    try {
      const series = $state<DataSeries[]>([
        {
          x: [1, 2, 3],
          y: [1, 2, 3],
          color_values: [0, 100, null] as number[],
          size_values: [1, 9, 1],
          point_style: [{}, {}, { fill: `var(--accent)` }],
          point_label: [{ text: `A`, offset: { x: 10, y: 0 } }, {}, {}],
        },
      ])
      const plot = await mount_sized_scatter_plot({
        series,
        size_scale: { radius_range: [2, 10] },
        color_scale: `interpolateViridis`,
        color_bar: null,
        legend: null,
        show_controls: false,
      })
      const [first, , authored] = plot.querySelectorAll(`path.marker`)
      const start_position = marker_position(plot, 0)
      expect([marker_fill(first), marker_radius(first)]).toStrictEqual([`#440154`, 2])
      vi.advanceTimersByTime(SETTLE_MS + 1) // past the window where every change snaps
      series[0] = {
        ...series[0],
        color_values: [100, 0, null] as number[],
        size_values: [9, 1, 1],
        point_style: [{}, {}, { fill: `red` }],
        point_label: [{ text: `A`, offset: { x: -30, y: 20 } }, {}, {}],
      }
      flushSync()
      vi.advanceTimersByTime(150)
      await vi.waitFor(() => expect(marker_fill(first)).toMatch(/^rgb\(/))
      const mid_fill = marker_fill(first) ?? ``
      const [red, green, blue] = mid_fill.match(/\d+/g)?.map(Number) ?? []
      // one eased frame: each channel from viridis(0) = rgb(68, 1, 84) to viridis(1) =
      // rgb(253, 231, 37) and the radius from 2 to 10 sit at the same fraction of the way
      const [frac, ...fracs] = [
        (red - 68) / 185,
        (green - 1) / 230,
        (blue - 84) / -47,
        (marker_radius(first) - 2) / 8,
      ]
      expect(frac).toBeGreaterThan(0)
      expect(frac).toBeLessThan(1)
      for (const other of fracs) expect(other).toBeCloseTo(frac, 1)
      expect(marker_fill(authored)).toBe(`red`)
      // the label's offset (re-placed with the marker) glides on the same eased frame
      const label = query(plot, `text.label-text`)
      expect((Number(label.getAttribute(`x`)) - 10) / -40).toBeCloseTo(frac, 1)
      expect(Number(label.getAttribute(`y`)) / 20).toBeCloseTo(frac, 1)
      expect(marker_position(plot, 0)).toStrictEqual(start_position)
      vi.advanceTimersByTime(1000)
      await vi.waitFor(() =>
        expect([marker_fill(first), marker_radius(first)]).toStrictEqual([`#fde725`, 10]),
      )
      expect(
        [`x`, `y`].map((attr) => query(plot, `text.label-text`).getAttribute(attr)),
      ).toStrictEqual([`-30`, `20`])
      // a label switched on after settling lands on its auto-placed spot, no slide from {10, 0}
      series[0] = { ...series[0], point_label: [{}, { text: `B`, auto_placement: true }, {}] }
      await flush_render()
      const placed_label = () =>
        [`x`, `y`].map((attr) => query(plot, `text.label-text`).getAttribute(attr))
      const first_frame = placed_label()
      expect(first_frame).not.toStrictEqual([`10`, `0`])
      vi.advanceTimersByTime(1000)
      await new Promise((resolve) => requestAnimationFrame(resolve))
      expect(placed_label()).toStrictEqual(first_frame)
    } finally {
      vi.useRealTimers()
    }
  })

  test.each([1, 1e-30])(
    `log y axis holds non-positive line points at the domain floor (factor=%s)`,
    async (factor) => {
      const plot = await mount_sized_scatter_plot({
        series: [
          {
            x: [1, 2, 3, 4],
            y: [0, 10, -5, 1000].map((value) => value * factor),
            markers: `line+points`,
            line_style: { curve: `linear` },
          },
        ],
        y_axis: { scale_type: `log` },
        line_tween: { duration: 0 },
        ...bare,
      })
      const clip = clip_rect(plot)
      expect(plot.querySelectorAll(`path.marker`)).toHaveLength(2)
      const line_d = plot
        .querySelector(`g[data-series-id] path[fill="none"]`)
        ?.getAttribute(`d`)
      const y_values = [...(line_d ?? ``).matchAll(/[ML][-\d.]+,(?<y>[-\d.]+)/g)].map(
        (match) => Number(match.groups?.y),
      )
      expect(y_values).toHaveLength(4)
      const bottom = clip.y + clip.height
      // Non-positive values sit on the bottom edge, not at -Infinity/NaN
      expect(y_values[0]).toBeCloseTo(bottom, 6)
      expect(y_values[2]).toBeCloseTo(bottom, 6)
      expect(y_values[3]).toBeLessThan(y_values[1])
      expect(y_values.every(Number.isFinite)).toBe(true)
    },
  )

  // a bound `view` mirrors the live ranges unless its mount value sets a differing range
  // the axis can show (a log one no bound <= 0)
  test.each<[Partial<AxisRanges> | undefined, Vec2, `log`?]>([
    [undefined, [1, 100]],
    [{}, [1, 100]],
    [{ x: [1, 100] }, [1, 100]],
    [{ x: [20, 30] }, [20, 30]],
    [{ x: [-5, 50] }, [-5, 50]],
    [{ x: [-5, 50] }, [1, 100], `log`],
    [{ x: [0, 50] }, [1, 100], `log`],
  ])(`bound view %j at mount ends with x %j`, async (view, expected_x, scale_type) => {
    const state = $state<{ view: Partial<AxisRanges> | undefined }>({ view })
    const x_axis = { range: [1, 100] as Vec2, scale_type }
    const y_axis = { range: [0, 10] as Vec2 }
    const series = [{ x: [10, 50, 90], y: [1, 5, 9] }]
    await mount_sized_scatter_plot(bind_props({ series, x_axis, y_axis }, state))
    await tick()
    expect([state.view?.x, state.view?.y]).toStrictEqual([expected_x, [0, 10]])
  })

  // Linked plots share one `view`, which carries only the axes a plot shows and can set: a y2
  // derived from y differs per plot (rejecting each other's would loop forever), and a plot
  // without y2 must not reset the linked plot's real one to its [0, 1] placeholder.
  test.each([
    [`a y2 aligned to y in both`, { sync: `align` } as const, [-300, 700]],
    [`no y2 in the second`, {}, undefined],
  ])(`two plots linked by one view, %s`, async (_name, y2_axis, y2_data) => {
    const state = $state<{ view: Partial<AxisRanges> | undefined }>({ view: undefined })
    const [x, y] = [
      [0, 10],
      [0, 10],
    ]
    const y2_series = (data: number[]) => ({ x, y: data, y_axis: `y2` as const })
    const axes = { x_axis: { range: [0, 10] as Vec2 }, y2_axis }
    const mount_linked = (series: DataSeries[]) =>
      mount_sized_scatter_plot(bind_props({ series, ...axes, ...bare }, state))
    const first = await mount_linked([{ x, y }, y2_series([5, 50])])
    await tick()
    // a derived y2 is no part of the view, a settable one is the first plot's throughout
    const view_y2 = y2_data ? undefined : state.view?.y2
    const second = await mount_linked([{ x, y }, ...(y2_data ? [y2_series(y2_data)] : [])])
    const y2_ticks = axis_tick_labels(first, `y2`)
    await shift_pan(first, [[-clip_rect(first).width / 4, 0]])
    expect(state.view?.x).toStrictEqual([2.5, 12.5])
    expect(axis_tick_labels(second, `x`)).toStrictEqual(axis_tick_labels(first, `x`))
    await fire(plot_svg(second), keydown(`Enter`)) // resets the second plot's view
    await tick()
    expect([state.view?.x, state.view?.y2]).toStrictEqual([[0, 10], view_y2])
    expect(axis_tick_labels(first, `y2`)).toStrictEqual(y2_ticks)
  })

  // Shift-drag pans by a constant data offset: moving the cursor by a quarter of the plot
  // width shifts the view by a quarter of the x span. Gestures only move the live view, which
  // the bindable `view` mirrors; the bound axis props keep the pre-pan range (so a later reset
  // has a target), and a host writing `view` moves the plot without touching them either.
  test(`shift-drag pan shifts the view by the dragged data span`, async () => {
    const state = $state<{
      x_axis: AxisConfig
      y_axis: AxisConfig
      view: Partial<AxisRanges> | undefined
    }>({ x_axis: { range: [0, 100] }, y_axis: { range: [0, 10] }, view: undefined })
    const plot = await mount_sized_scatter_plot(
      bind_props({ series: [{ x: [10, 50, 90], y: [1, 5, 9] }], ...bare }, state),
    )
    const clip = clip_rect(plot)
    // Drag left by a quarter of the plot: the view follows the data, so the range moves right
    await shift_pan(plot, [[-clip.width / 4, 0]])
    expect(state.x_axis.range).toStrictEqual([0, 100])
    expect(state.y_axis.range).toStrictEqual([0, 10])
    // The view is now [25, 125]: x=10 scrolled out, x=50 sits a quarter of the way along the
    // plot, x=90 at 65%, and the x ticks moved with them
    const marker_xs = [...plot.querySelectorAll(`.marker`)].map(
      (_, idx) => marker_position(plot, idx).x,
    )
    expect(marker_xs).toHaveLength(2)
    expect(marker_xs[0]).toBeCloseTo(clip.x + clip.width * 0.25, 6)
    expect(marker_xs[1]).toBeCloseTo(clip.x + clip.width * 0.65, 6)
    expect(axis_tick_labels(plot, `x`)).toContain(`120`)
    expect(axis_tick_labels(plot, `x`)).not.toContain(`0`)
    expect(state.view?.x?.[0]).toBeCloseTo(25, 6)
    expect(state.view?.x?.[1]).toBeCloseTo(125, 6)
    expect(state.view?.y).toStrictEqual([0, 10])
    // the host scrolls the view back through the same prop
    state.view = { ...state.view, x: [0, 100] }
    await tick()
    expect(axis_tick_labels(plot, `x`)).toContain(`0`)
    expect(axis_tick_labels(plot, `x`)).not.toContain(`120`)
    expect(state.x_axis.range).toStrictEqual([0, 100])
    // a two-finger spread that also travels zooms about where the fingers started and pans
    // with them: x=30 under their center moves with it from 30% to 40% of the plot
    const touch = (type: string, pointerId: number, frac_x: number) => {
      const [clientX, clientY] = [clip.x + clip.width * frac_x, clip.y + clip.height / 2]
      const init = { pointerType: `touch`, pointerId, buttons: 1, clientX, clientY }
      plot_svg().dispatchEvent(pointer(type, init))
    }
    touch(`pointerdown`, 1, 0.2)
    touch(`pointerdown`, 2, 0.4)
    touch(`pointermove`, 2, 0.6)
    await tick()
    const pinched = [state.view?.x, state.view?.y].flat() // compared to 1e-6
    expect(pinched.map((bound) => Number(bound?.toFixed(6)))).toStrictEqual([10, 60, 2.5, 7.5])
  })

  // A grown auto range (more data, or a narrower plot: the padding is in px) moves an unzoomed
  // view along but leaves a zoomed one where the user put it
  test(`a grown auto range keeps a zoomed view and moves an unzoomed one`, async () => {
    const state = $state<{
      series: DataSeries[]
      view: Partial<AxisRanges> | undefined
      x_axis: AxisConfig
    }>({ series: [{ x: [1, 9], y: [1, 9] }], view: undefined, x_axis: {} })
    await mount_sized_scatter_plot(bind_props({ ...bare }, state))
    await tick()
    const grow = async (x_max: number) => {
      state.series = [{ x: [1, x_max], y: [1, 9] }]
      await flush_render()
    }
    await grow(19)
    expect(state.view?.x?.[1]).toBeGreaterThanOrEqual(19)
    state.view = { ...state.view, x: [2, 4] }
    await tick()
    await grow(29)
    expect(state.view?.x).toStrictEqual([2, 4])
    // an explicit bound the caller sets is its new view, zoomed or not
    state.x_axis = { range: [0, 50] }
    await flush_render()
    expect(state.view?.x).toStrictEqual([0, 50])
    // ...also one equal to the auto range it already resets to
    state.x_axis = {}
    await flush_render()
    const auto_x = state.view?.x
    state.view = { ...state.view, x: [2, 4] }
    await tick()
    state.x_axis = { range: auto_x }
    await flush_render()
    expect(state.view?.x).toStrictEqual(auto_x)
  })

  // With an explicit y range the range-sync effect writes a fresh y array every run, and the
  // y2 sync reads it back, so a tracked read loops forever (Svelte logs via console.error). A
  // synced y2 derives from y, so every writer of y, including the `view` prop, must re-derive
  // it in the same flush.
  test(`explicit y range + synced y2: no loop, view.y writes re-derive y2`, async () => {
    const error_spy = vi.spyOn(console, `error`).mockImplementation(() => undefined)
    const state = $state<{ view: Partial<AxisRanges> | undefined; y2_axis: AxisConfig }>({
      view: undefined,
      y2_axis: { sync: `synced` },
    })
    const plot = await mount_sized_scatter_plot(
      bind_props(
        {
          series: [
            { x: [1, 2, 3], y: [1, 2, 3] },
            { x: [1, 2, 3], y: [10, 20, 30], y_axis: `y2` as const },
          ],
          y_axis: { range: [0, 10] as Vec2 },
          ...bare,
        },
        state,
      ),
    )
    expect(error_spy).not.toHaveBeenCalled()
    expect(axis_tick_labels(plot, `y2`)).toStrictEqual(axis_tick_labels(plot, `y`))
    // the host scrolls only y; y2 has to come along in the same flush
    state.view = { y: [0, 5] }
    await tick()
    expect(axis_tick_labels(plot, `y`)).toContain(`5`)
    expect(axis_tick_labels(plot, `y`)).not.toContain(`10`)
    expect(axis_tick_labels(plot, `y2`)).toStrictEqual(axis_tick_labels(plot, `y`))
    expect(error_spy).not.toHaveBeenCalled()
    // a write the plot cannot show (a non-finite bound) is corrected in `view`; a derived y2
    // is no part of it, so one written there stays and moves nothing
    state.view = { y: [NaN, 10], y2: [3, 4] }
    await tick()
    expect(state.view).toMatchObject({ y: [0, 5], y2: [3, 4] })
    expect(axis_tick_labels(plot, `y`)).toContain(`5`)
    expect(axis_tick_labels(plot, `y2`)).toStrictEqual(axis_tick_labels(plot, `y`))
    // y2 follows the linear y gesture; independently panning its log scale would overflow.
    state.y2_axis = { sync: `synced`, scale_type: `log` }
    await tick()
    state.view = { y: [1, 1e300] }
    await tick()
    const svg = plot_svg()
    const y2_ticks = axis_tick_labels(plot, `y2`)
    svg.dispatchEvent(new FocusEvent(`focusin`, { bubbles: true }))
    window.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Shift` }))
    svg.dispatchEvent(
      new WheelEvent(`wheel`, { deltaY: clip_rect(plot).height / 10, bubbles: true }),
    )
    await tick()
    expect(state.view?.y).toStrictEqual([1e299, 1.1e300])
    expect(axis_tick_labels(plot, `y2`)).not.toStrictEqual(y2_ticks)
    expect(error_spy).not.toHaveBeenCalled()
  })

  // With no visible y data, a synced y2's data alone drives the shared range
  test.each([
    [`y2 data only`, [{ x: [0, 1, 2], y: [50, 75, 100], y_axis: `y2` as const }]],
    [
      `y series hidden`,
      [
        { x: [0, 1, 2], y: [0, 1, 2], visible: false },
        { x: [0, 1, 2], y: [50, 75, 100], y_axis: `y2` as const },
      ],
    ],
  ])(`synced y2 shows every y2 point: %s`, async (_name, series) => {
    const plot = await mount_sized_scatter_plot({
      series,
      y2_axis: { sync: `synced` },
      ...bare,
    })
    expect(plot.querySelectorAll(`path.marker`)).toHaveLength(3)
  })
})
