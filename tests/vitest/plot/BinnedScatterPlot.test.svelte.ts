import * as density_utils from '#lib/plot/scatter/adaptive-density.ts'
import type { Vec2 } from '#lib/math.ts'
import type { FacetLayoutContext } from '#lib/plot/core/facets.ts'
import { rects_overlap, type Rect } from '#lib/plot/core/layout.ts'
import { COLOR_BAR_DEFAULTS } from '#lib/plot/core/types.ts'
import type { BinnedDensityConfig } from '#lib/plot/scatter/binned-scatter-types.ts'
import BinnedScatterPlot from '#lib/plot/scatter/BinnedScatterPlot.svelte'
import { export_figure } from 'svelte-widgets/figure-export'
import { plot_color } from '#lib/colors/index.ts'
import { rgb } from 'd3-color'
import { interpolateBlues, interpolateReds, interpolateViridis } from 'd3-scale-chromatic'
import { createRawSnippet, mount, tick, unmount, type ComponentProps } from 'svelte'
import { set_download_handler } from 'svelte-widgets/browser'
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import {
  bind_props,
  CANVAS_NOOP_METHODS,
  click_export,
  clip_rect,
  doc_query,
  drag,
  expect_tooltip_paint,
  index_read_counter,
  mock_canvas_context,
  mock_fullscreen,
  query,
  resize_element,
  svg_query,
  svg_rect,
  translate_of,
  trigger_intersection,
  trigger_resize_observer,
} from '../setup.ts'

// Shared deterministic point cloud; spreads y values without RNG overhead.
const PSEUDO_RANDOM_MULTIPLIER = 48_271
const density_thresholds = { max_points: 0, max_points_per_px: 0 }
type BinnedProps = Partial<ComponentProps<typeof BinnedScatterPlot>>
// Most tests hide the colorbar so it can't perturb decoration placement.
const hidden_colorbar = { color_bar: null } satisfies BinnedProps
const density_mode = (config: BinnedDensityConfig = {}): BinnedProps => ({
  color_bar: null,
  density: { auto_point_mode: density_thresholds, ...config },
})
// `color_bar` defaults to {} (shown), matching ScatterPlot, so this just omits the override
const density_mode_with_colorbar = (config: BinnedDensityConfig = {}): BinnedProps => ({
  density: { auto_point_mode: density_thresholds, ...config },
})
const point_mode = (config: BinnedDensityConfig = {}): BinnedProps => ({
  color_bar: null,
  density: { auto_point_mode: { max_points: Number.MAX_SAFE_INTEGER }, ...config },
})

afterEach(() => {
  vi.useRealTimers()
})

const settle = async () => {
  await tick()
  await tick()
}
// Replaces any earlier plot, then settles. Object.assign (not spread) keeps bind_props accessors
const mount_plot = async (props: ComponentProps<typeof BinnedScatterPlot>) => {
  document.body.replaceChildren()
  const component = mount(BinnedScatterPlot, {
    target: document.body,
    props: Object.assign(props, { style: props.style ?? `width: 800px; height: 600px` }),
  })
  await settle()
  return component
}
// Pinning both axes to [0,1] makes client coordinates map to known data values, so
// plot_center() lands on (0.5, 0.5).
const unit_axes = { x_axis: { range: [0, 1] as Vec2 }, y_axis: { range: [0, 1] as Vec2 } }
// Plot-area centre in client coords, read off the rendered chart rect rather than hardcoded
// so tuning the default padding can't silently move these hit tests off their target.
const plot_center = (): { x: number; y: number } => {
  const { x: coord_x, y: coord_y, width, height } = clip_rect()
  return { x: coord_x + width / 2, y: coord_y + height / 2 }
}
const binned_plot = (): HTMLElement => doc_query(`.binned-scatter`)
const render_mode = (): string | undefined => binned_plot().dataset.renderMode
// Pointer events land on the frame's SVG (the canvases underneath take none)
const plot_svg = (): SVGElement => svg_query(`.binned-scatter svg[role="application"]`)
const click_plot = (clientX: number, clientY: number): boolean =>
  plot_svg().dispatchEvent(new MouseEvent(`click`, { bubbles: true, clientX, clientY }))
const hover_plot = (clientX: number, clientY: number): boolean =>
  plot_svg().dispatchEvent(new MouseEvent(`mousemove`, { bubbles: true, clientX, clientY }))
// the frame's size binding reads its observer, which reports the mocked size: both must update
const resize_plot = async (next_width: number, next_height: number) => {
  await resize_element(binned_plot(), next_width, next_height)
  trigger_resize_observer(binned_plot())
  await settle()
}
const plot_rect = (): Rect =>
  svg_rect(svg_query(`clipPath[id^="binned-scatter-plot-area-"] rect`))
// Drawn reference lines, without the transparent hit line each ReferenceLine adds
const visible_ref_lines = () =>
  [...document.querySelectorAll(`.reference-lines line`)].filter(
    (line) => line.getAttribute(`stroke`) !== `transparent`,
  )
const tick_labels = (axis: `x` | `y`): string[] =>
  [...document.querySelectorAll(`.binned-scatter .${axis}-axis text`)].map(
    (label) => label.textContent?.trim() ?? ``,
  )
// Point radii reach the canvas only as arc() calls, so capture them off a mocked context.
const capture_radii = (overrides: Partial<CanvasRenderingContext2D> = {}): number[] => {
  const radii: number[] = []
  mock_canvas_context({
    arc: vi.fn((_unused_coord_x: number, _unused_coord_y: number, radius: number) =>
      radii.push(radius),
    ),
    ...overrides,
  })
  return radii
}
const overlay_snippet = (class_name: string) =>
  createRawSnippet<[{ height: number; width: number; fullscreen: boolean }]>((context) => ({
    render: () => {
      const { height, width, fullscreen } = context()
      return `<span class="${class_name}">${width}x${height}:${fullscreen}</span>`
    },
  }))
type TestLabelData = { label?: string; measure_text?: string }
const point_label_snippet = () =>
  createRawSnippet<[{ point_data?: TestLabelData }]>((context) => ({
    render: () =>
      `<span class="custom-point-label">${
        context().point_data?.label ?? context().point_data?.measure_text ?? ``
      }</span>`,
  }))
const point_tooltip_snippet = () =>
  createRawSnippet<[{ point_data?: TestLabelData }]>((context) => ({
    render: () =>
      `<span class="custom-point-tooltip">${context().point_data?.label ?? ``}</span>`,
  }))
const svg_num = (element: Element, attr_name: string): number =>
  Number(element.getAttribute(attr_name))
const css_px = (value: string): number => Number(value.replace(`px`, ``))
const decoration_rect = (selector: string): Rect => {
  const { dataset } = doc_query(selector)
  const [x, y, width, height] = [`X`, `Y`, `Width`, `Height`].map((dim) =>
    Number(dataset[`decoration${dim}`]),
  )
  return { x, y, width, height }
}
const uniform_density_series = (columns = 32, rows = 24) => {
  const idxs = Array.from({ length: columns * rows }, (_value, point_idx) => point_idx)
  const x = idxs.map((point_idx) => ((point_idx % columns) + 0.5) / columns)
  return [{ x, y: idxs.map((point_idx) => (Math.floor(point_idx / columns) + 0.5) / rows) }]
}
// two points on the unit diagonal, the minimal series most layout tests need
const diagonal = () => ({ series: [{ x: [0, 1], y: [0, 1] }] })
function mock_label_measurement(width: number, height: number) {
  const orig_get_bounding_client_rect = HTMLElement.prototype.getBoundingClientRect
  return vi.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this instanceof HTMLElement && this.classList.contains(`point-label-measure`)) {
      return DOMRect.fromRect({ width, height })
    }
    return orig_get_bounding_client_rect.call(this)
  })
}

describe(`BinnedScatterPlot`, () => {
  test.each<[string, Vec2, Vec2, number, number]>([
    [`ascending axes`, [0, 1], [0, 1], 0, 1],
    [`reversed axes`, [1, 0], [1, 0], 1, 0],
  ])(
    `paints shared density bins translucent by count on %s`,
    async (_name, x_range, y_range, x_side, y_side) => {
      const ctx = mock_canvas_context()
      await mount_plot({
        ...density_mode({ bin_px: 20, color_scale: `interpolateReds` }),
        series: [{ x: [0, 1, 1, 1], y: [0, 1, 1, 1] }], // one point low, three high
        x_axis: { range: x_range },
        y_axis: { range: y_range },
      })
      const [image] = vi.mocked(ctx.putImageData).mock.lastCall ?? []
      if (!image) throw new Error(`no density painted`)
      const { data, width, height } = image
      const corner = (right: number, bottom: number) => {
        const start = 4 * ((bottom * height - bottom) * width + right * (width - 1))
        return Array.from(data.subarray(start, start + 4))
      }
      const { r: red, g: green, b: blue } = rgb(interpolateReds(1))
      expect(corner(1 - x_side, 1 - y_side)).toStrictEqual([red, green, blue, 242]) // 0.95
      expect(corner(x_side, y_side)[3]).toBe(178) // 0.2 + log(2) / log(4)
      expect(corner(x_side, 1 - y_side)).toStrictEqual([0, 0, 0, 0])
    },
  )

  test.each([false, true])(
    `separate density scales retain overlapping series and picking (reversed=%s)`,
    async (reversed) => {
      const rectangles: (Rect & { color: CanvasRenderingContext2D[`fillStyle`] })[] = []
      const ctx = mock_canvas_context({
        fillRect: vi.fn((x: number, y: number, width: number, height: number) =>
          rectangles.push({ x, y, width, height, color: ctx.fillStyle }),
        ),
      })
      const on_point_click = vi.fn()
      const state = $state({
        series: [
          {
            label: `Blue`,
            x: [0.5],
            y: [0.5],
            metadata: [{ model: `Blue` }],
            density_color_scale: `interpolateBlues`,
          },
          {
            label: `R<sub>ed</sub>`, // HTML renders as markup in the tooltip header
            x: [0.5, 0.5],
            y: [0.5, 0.5],
            metadata: [{ model: `Red` }, { model: `Red` }],
            density_color_scale: `interpolateReds`,
          },
        ],
      })
      const range: Vec2 = reversed ? [1, 0] : [0, 1]
      const density = density_mode_with_colorbar({ bin_click: `point`, bin_px: 20 })
      const props = { ...density, x_axis: { range }, y_axis: { range }, on_point_click }
      await mount_plot(bind_props(props, state))
      const strips = rectangles.slice(-2)
      const strip_colors = strips.map(({ color }) => color)
      expect(strip_colors).toStrictEqual([interpolateBlues(0), interpolateReds(1)])
      expect(strips[0].x + strips[0].width).toBeCloseTo(strips[1].x, 10)
      expect(strips[0].width).toBe(strips[1].width)
      expect(document.body.textContent).not.toContain(`Density (3 points)`)
      for (const [series_idx, strip] of strips.entries()) {
        const center_x = strip.x + strip.width / 2
        const center_y = strip.y + strip.height / 2
        hover_plot(center_x, center_y)
        await settle()
        expect(doc_query(`.plot-tooltip`).textContent).toContain(series_idx ? `Red` : `Blue`)
        expect(doc_query(`.plot-tooltip`).textContent).toContain(`${series_idx + 1} samples`)
        if (series_idx) expect(doc_query(`.plot-tooltip sub`).textContent).toBe(`ed`)
        click_plot(center_x, center_y)
        expect(on_point_click).toHaveBeenLastCalledWith(
          expect.objectContaining({
            series_idx,
            metadata: { model: series_idx ? `Red` : `Blue` },
            color: strip.color,
          }),
        )
      }
      state.series.pop()
      await settle()
      expect(document.querySelector(`.plot-tooltip`)).toBeNull()
    },
  )

  test(`supports ScatterPlot-style fullscreen controls and overlay snippets`, async () => {
    mock_fullscreen()
    await mount_plot({
      ...diagonal(),
      ...hidden_colorbar,
      header_controls: overlay_snippet(`custom-header-controls`),
      children: overlay_snippet(`custom-overlay`),
    })
    const plot = binned_plot()
    const toggle = doc_query<HTMLButtonElement>(`.fullscreen-btn`)
    expect(toggle.getAttribute(`aria-label`)).toBe(`Enter fullscreen`)
    expect(doc_query(`.custom-header-controls`).textContent).toBe(`800x600:false`)
    expect(document.querySelector(`.custom-overlay`)).toBeInstanceOf(HTMLElement)
    toggle.click()
    await tick()
    expect(plot.classList.contains(`fullscreen`)).toBe(true)
    expect(toggle.getAttribute(`aria-label`)).toBe(`Exit fullscreen`)
    await document.exitFullscreen()
    await tick()
    expect(plot.classList.contains(`fullscreen`)).toBe(false)
    expect(toggle.getAttribute(`aria-label`)).toBe(`Enter fullscreen`)
    await mount_plot({
      ...diagonal(),
      ...hidden_colorbar,
      show_controls: { hidden: [`fullscreen`] },
    })
    expect(document.querySelector(`.fullscreen-btn`)).toBeNull()
  })

  // a NaN bound in a partially-set axis range would otherwise loop the auto-range
  // effect forever (NaN !== NaN never settles) until effect_update_depth_exceeded
  test(`NaN axis-range bound mounts without a reactive loop`, async () => {
    const error_spy = vi.spyOn(console, `error`).mockImplementation(() => {})
    const x_axis = { range: [null, NaN] as [null, number] }
    await mount_plot({ ...diagonal(), ...hidden_colorbar, x_axis })
    expect(error_spy).not.toHaveBeenCalled()
  })

  test(`keeps default y-axis ticks sparse`, async () => {
    await mount_plot({
      series: [{ x: [0, 1], y: [0, 1600] }],
      y_axis: { range: [-200, 1600] },
      ...hidden_colorbar,
    })
    expect(document.querySelectorAll(`.y-axis .tick text`)).toHaveLength(4)
  })

  test(`auto-ranges finite pairs on logarithmic axes`, async () => {
    const plotted_x: number[] = []
    const arc = vi.fn((coord_x: number, coord_y: number) => {
      expect([coord_x, coord_y].every(Number.isFinite)).toBe(true)
      plotted_x.push(coord_x)
    })
    mock_canvas_context({ arc })
    await mount_plot({
      series: [{ x: [1, 100, 1e9], y: [1, 10, Number.NaN] }],
      x_axis: { scale_type: `log` },
      ...point_mode(),
    })
    expect(arc).toHaveBeenCalledTimes(2)
    expect(Math.max(...plotted_x) - Math.min(...plotted_x)).toBeGreaterThan(500)
  })

  test.each([
    [`partial`, [5, null]],
    [`reversed`, [100, 1]],
  ] as [string, [number, number | null]][])(
    `keeps an explicit %s range authoritative`,
    async (_kind, range) => {
      await mount_plot({
        series: [{ x: [1, 10], y: [1, 10] }],
        x_axis: { range, ticks: [range[0]] },
        ...point_mode(),
      })
      const labels = [...document.querySelectorAll(`.x-axis .tick text`)].map((node) =>
        Number(node.textContent?.replaceAll(`,`, ``)),
      )
      expect(labels).toContain(range[0])
    },
  )

  // Auto-padding must measure the same `.2~g` fallback that the axis renders.
  test(`default x tick format reserves the same room as an explicit .2~g`, async () => {
    const layout = async (format?: string) => {
      mock_canvas_context({
        measureText: vi.fn((label: string) => ({ width: label.length * 20 })),
      })
      await mount_plot({
        series: [{ x: [0, 8e4], y: [0, 1] }],
        x_axis: format ? { format } : {},
        ...point_mode(),
      })
      const baseline = Number(document.querySelector(`.x-axis > line`)?.getAttribute(`y1`))
      const rotated = Boolean(
        document.querySelector(`.x-axis .tick text[transform^="rotate"]`),
      )
      return { baseline, rotated }
    }
    const [fallback, explicit] = [await layout(), await layout(`.2~g`)]
    expect(Number.isFinite(explicit.baseline)).toBe(true)
    expect(fallback).toStrictEqual(explicit)
  })

  test(`renders density colorbar defaults and honors the null opt-out`, async () => {
    const density = { auto_point_mode: density_thresholds }
    await mount_plot({ ...diagonal(), density })
    expect(document.querySelector(`.mode-pill`)).toBeNull()
    expect(document.querySelector(`.colorbar .label`)?.textContent).toBe(`Density (2 points)`)
    const { width, height } = doc_query(`.colorbar .bar`).style
    expect([width, height]).toStrictEqual([`${COLOR_BAR_DEFAULTS.width}px`, `10px`])
    await mount_plot({ ...diagonal(), density, color_bar: null })
    expect(document.querySelector(`.colorbar`)).toBeNull()
    // the bar spans the cells' value_range, not the raw count range
    await mount_plot({
      ...diagonal(),
      density: { ...density, color_scale: { value_range: [null, 40] } },
      color_bar: { snap_ticks: false, tick_labels: 2, tick_format: `d` },
    })
    const ticks = [...document.querySelectorAll(`.colorbar .tick-label`)].map((label) =>
      Number(label.textContent),
    )
    expect(ticks).toStrictEqual([1, 40])
  })

  // An outside colorbar stacks on the axis band (default 20 top / 12 right), not on the caller's
  // larger padding, whose surplus is absorbed, a gap off each side: 20 + 8 + 56 + 8 above,
  // 12 + 8 + 56 + 8 to the right
  test.each([
    [`horizontal`, `dense`, `outside`, `top`, { x: 80, y: 92, width: 700, height: 448 }],
    [`vertical`, `dense`, `outside`, `right`, { x: 80, y: 30, width: 636, height: 510 }],
    [`horizontal`, `sparse`, `interior`, null, { x: 80, y: 30, width: 700, height: 510 }],
    [`vertical`, `sparse`, `interior`, null, { x: 80, y: 30, width: 700, height: 510 }],
  ] as const)(
    `solves %s colorbar placement for %s bins`,
    async (orientation, kind, expected_location, expected_side, expected_plot_rect) => {
      await mount_plot({
        series: kind === `dense` ? uniform_density_series() : [{ x: [0.5], y: [0.5] }],
        ...density_mode_with_colorbar({ bin_px: 20 }),
        color_bar: { orientation },
        ...unit_axes,
        padding: { l: 80, r: 20, t: 30, b: 60 },
      })
      const colorbar = doc_query(`.binned-scatter .colorbar-wrapper`)
      expect(colorbar.dataset.decorationLocation).toBe(expected_location)
      expect(colorbar.dataset.decorationSide ?? null).toBe(expected_side)
      expect(plot_rect()).toStrictEqual(expected_plot_rect)
    },
  )

  test(`auto-places annotation snippet without overlapping the colorbar`, async () => {
    await mount_plot({
      ...diagonal(),
      ...density_mode_with_colorbar(),
      annotation: overlay_snippet(`custom-annotation`),
    })
    const anno_wrapper = doc_query(`.binned-scatter .plot-annotation`)
    expect(anno_wrapper.querySelector(`.custom-annotation`)?.textContent).toBe(`800x600:false`)
    const anno_rect = decoration_rect(`.binned-scatter .plot-annotation`)
    const bar_rect = decoration_rect(`.binned-scatter .colorbar-wrapper`)
    for (const rect of [anno_rect, bar_rect]) {
      expect(Object.values(rect).every(Number.isFinite), JSON.stringify(rect)).toBe(true)
    }
    expect(rects_overlap(anno_rect, bar_rect), JSON.stringify({ anno_rect, bar_rect })).toBe(
      false,
    )
  })

  test(`keeps solver padding stable across repeated resizes`, async () => {
    await mount_plot({
      series: uniform_density_series(),
      ...density_mode_with_colorbar({ bin_px: 20 }),
      ...unit_axes,
      padding: { l: 80, r: 20, t: 30, b: 60 },
    })
    const initial_rect = plot_rect()
    await resize_plot(620, 420)
    const resized_rect = plot_rect()
    expect(resized_rect).not.toStrictEqual(initial_rect)
    expect(resized_rect.x + resized_rect.width).toBeLessThanOrEqual(620)
    expect(resized_rect.y + resized_rect.height).toBeLessThanOrEqual(420)
    for (let repeat_idx = 0; repeat_idx < 3; repeat_idx++) {
      await resize_plot(620, 420)
      expect(plot_rect()).toStrictEqual(resized_rect)
    }
    await resize_plot(800, 600)
    expect(plot_rect()).toStrictEqual(initial_rect)
  })

  test(`keeps colorbar placement frozen across data changes`, async () => {
    vi.spyOn(HTMLElement.prototype, `offsetWidth`, `get`).mockReturnValue(100)
    vi.spyOn(HTMLElement.prototype, `offsetHeight`, `get`).mockReturnValue(60)
    const layout_spy = vi
      .spyOn(Element.prototype, `getBoundingClientRect`)
      .mockReturnValue(DOMRect.fromRect({ width: 100, height: 60 }))
    const series = $state([{ x: [0, 1], y: [0, 1] }])
    await mount_plot({ series, ...density_mode_with_colorbar() })
    const colorbar = doc_query(`.binned-scatter .colorbar-wrapper`)
    const initial_position = { left: colorbar.style.left, top: colorbar.style.top }
    layout_spy.mockClear()
    series[0].x = [0.2, 0.8]
    await tick()
    expect(layout_spy).not.toHaveBeenCalled()
    expect({ left: colorbar.style.left, top: colorbar.style.top }).toStrictEqual(
      initial_position,
    )
  })

  test(`renders snippet or text annotation in point mode and skips wrapper when absent`, async () => {
    await mount_plot({ ...diagonal(), ...point_mode(), annotation: overlay_snippet(`custom`) })
    expect(document.querySelector(`.colorbar-wrapper`)).toBeNull()
    const anno_wrapper = doc_query(`.plot-annotation`)
    expect(anno_wrapper.style.left).toMatch(/px$/)
    expect(anno_wrapper.style.top).toMatch(/px$/)
    // text renders as is (not HTML) with newlines kept as line breaks
    await mount_plot({ ...diagonal(), ...point_mode(), annotation: `MAE = 0.1\n<b>R²</b>` })
    expect(doc_query(`.plot-annotation`).textContent?.trim()).toBe(`MAE = 0.1\n<b>R²</b>`)
    expect(document.querySelector(`.plot-annotation b`)).toBeNull()
    expect(doc_query(`.plot-annotation`).classList.contains(`text`)).toBe(true)
    await mount_plot({ ...diagonal(), ...point_mode() })
    expect(document.querySelector(`.plot-annotation`)).toBeNull()
  })

  // Both cases also re-check the clip path, which the reference-line group must point at
  // for the lines to be cropped to the plot area (l 80 / t 30 of an 800x600 figure).
  // oxfmt-ignore
  test.each([
    [`an unstyled diagonal`, { type: `diagonal`, slope: 1, intercept: 0 }, [80, 540, 780, 30], { stroke: `currentColor`, dash: null }],
    [`a styled horizontal`, { type: `horizontal`, y: 0.5, style: { color: `red`, dash: `4 4` } }, [80, 285, 780, 285], { stroke: `red`, dash: `4 4` }],
  ] as const)(`resolves and clips %s RefLine`, async (_kind, ref_line, coords, style) => {
    await mount_plot({
      ...diagonal(),
      ...unit_axes,
      overlays: { ref_lines: [ref_line] },
      ...hidden_colorbar,
      padding: { l: 80, r: 20, t: 30, b: 60 },
    })
    const clip = doc_query(`clipPath[id^="binned-scatter-plot-area-"]`, SVGClipPathElement)
    expect(svg_rect(query(clip, `rect`))).toStrictEqual({ x: 80, y: 30, width: 700, height: 510 })
    const ref_group = document.querySelector(`.reference-lines`)
    expect(ref_group?.querySelector(`g[clip-path]`)?.getAttribute(`clip-path`)).toBe(
      `url(#${clip.id})`,
    )
    const line = ref_group?.querySelector(`line:not([stroke="transparent"])`)
    expect(line).toBeInstanceOf(SVGLineElement)
    expect([`x1`, `y1`, `x2`, `y2`].map((attr) => Number(line?.getAttribute(attr)))).toStrictEqual(
      coords,
    )
    expect(line?.getAttribute(`stroke`)).toBe(style.stroke)
    expect(line?.getAttribute(`stroke-dasharray`)).toBe(style.dash)
  })

  // The frame keeps [0, 1] sentinel ranges/scales for x2/y2 when no series uses them, so a
  // secondary-axis ref line must fall back to the primary axis instead of the sentinel
  test.each([
    [`x2`, { type: `vertical`, x: 5, x_axis: `x2` }, { type: `vertical`, x: 5 }],
    [`y2`, { type: `horizontal`, y: 50, y_axis: `y2` }, { type: `horizontal`, y: 50 }],
  ] as const)(
    `a %s RefLine resolves on the primary axis when the chart has no secondary data`,
    async (_axis, secondary, primary) => {
      const visible_line_coords = async (ref_line: typeof secondary | typeof primary) => {
        await mount_plot({
          series: [{ x: [0, 10], y: [0, 100] }],
          x_axis: { range: [0, 10] },
          y_axis: { range: [0, 100] },
          overlays: { ref_lines: [ref_line] },
          ...hidden_colorbar,
        })
        return visible_ref_lines().map((line) =>
          [`x1`, `y1`, `x2`, `y2`].map((attr) => Number(line.getAttribute(attr))),
        )
      }
      const primary_coords = await visible_line_coords(primary)
      expect(primary_coords).toHaveLength(1)
      expect(await visible_line_coords(secondary)).toStrictEqual(primary_coords)
    },
  )

  test(`drops declarative RefLines that resolve outside the axis ranges`, async () => {
    await mount_plot({
      ...diagonal(),
      // inverted x range: visibility must use sorted bounds, not [min, max] as given
      x_axis: { range: [1, 0] },
      y_axis: { range: [0, 1] },
      overlays: {
        ref_lines: [
          { type: `vertical`, x: 5 }, // outside x range -> dropped
          { type: `horizontal`, y: 0.5, visible: false }, // explicitly hidden
          { type: `vertical`, x: 0.5 }, // inside the inverted range -> kept
        ],
      },
      ...hidden_colorbar,
    })
    expect(visible_ref_lines()).toHaveLength(1) // one kept line
  })

  test(`uses density color scale type for colorbar ticks`, async () => {
    const ctx = mock_canvas_context()
    await mount_plot({
      series: [{ x: Array(100).fill(0), y: Array(100).fill(0) }],
      ...density_mode_with_colorbar({
        color_scale: { type: `log`, scheme: `interpolateMagma` },
      }),
    })
    const tick_by_label = Object.fromEntries(
      [...document.querySelectorAll<HTMLElement>(`.colorbar .tick-label`)].map(
        (tick_label) => [tick_label.textContent, tick_label.style.left],
      ),
    )
    expect(tick_by_label).toMatchObject({ '1': `0%`, '10': `50%`, '100': `100%` })
    expect(ctx.clip).toHaveBeenCalled()
  })

  test(`skips non-finite coordinates in point rendering`, async () => {
    const arc = vi.fn((coord_x: number, coord_y: number, radius: number) => {
      expect([coord_x, coord_y].every(Number.isFinite)).toBe(true)
      expect(radius).toBe(4)
    })
    const ctx = mock_canvas_context({ arc })
    await mount_plot({
      series: [{ x: [0, NaN, 0.5, Infinity], y: [0, 0.5, NaN, 0.8] }],
      ...point_mode(),
      ...unit_axes,
    })
    expect(render_mode()).toBe(`points`)
    expect(arc).toHaveBeenCalledOnce()
    expect(ctx.clip).not.toHaveBeenCalled()
  })

  // default linear scale over the data extent [1, 16] maps onto radii [4, 12]
  test.each([
    [[1, 4, 16], undefined, [4, 5.6, 12]],
    [[0, 32], { radius_range: [2, 18] as Vec2 }, [2, 18]],
    [[0, 32], { radius_range: [2, 18] as Vec2, value_range: [0, 64] as Vec2 }, [2, 10]],
  ])(
    `scales point radii from size_values %j with size_scale %j`,
    async (size_values, size_scale, expected_radii) => {
      const radii = capture_radii()
      const x_coords = size_values.map((_, idx) => 0.2 + idx * 0.2)
      await mount_plot({
        series: [{ x: x_coords, y: x_coords.map(() => 0.5), size_values }],
        ...point_mode(),
        ...(size_scale && { size_scale }),
        ...unit_axes,
      })
      expect(radii).toStrictEqual(expected_radii.map((radius) => expect.closeTo(radius, 6)))
    },
  )

  test(`radius changes reuse size bounds and projected visible points`, async () => {
    const extents = vi.spyOn(density_utils, `series_extents`)
    let x_axis = $state({ range: [0, 1] as Vec2 })
    const radii = capture_radii()
    let size_scale = $state({ radius_range: [2, 8] as Vec2 })
    const read_x = vi.fn(() => 0.5)
    const read_size = vi.fn(() => 10)
    // one-element array-likes that count their reads
    const counted = (read: () => number) => ({
      length: 1,
      get 0() {
        return read()
      },
    })
    await mount_plot({
      series: [{ x: counted(read_x), y: [0.5], size_values: counted(read_size) }],
      ...point_mode(),
      get x_axis() {
        return x_axis
      },
      get size_scale() {
        return size_scale
      },
    })
    const reads = [read_x.mock.calls.length, read_size.mock.calls.length]
    const first_radius = radii.at(-1)
    size_scale = { radius_range: [4, 16] }
    await settle()
    expect(radii.at(-1)).toBe(2 * (first_radius ?? 0))
    expect([read_x.mock.calls.length, read_size.mock.calls.length]).toStrictEqual(reads)
    const extent_calls = extents.mock.calls.length
    expect(extent_calls).toBeGreaterThan(0)
    x_axis = { range: [0.25, 0.75] }
    await settle()
    expect(extents.mock.calls).toHaveLength(extent_calls)
  })

  // A point drawn at radius 18 must stay pickable 17px off its center
  test(`uses auto pick radius from configured size scale range`, async () => {
    const on_point_click = vi.fn()
    await mount_plot({
      series: [{ x: [0.5], y: [0.5], size_values: [1] }],
      ...point_mode(),
      size_scale: { radius_range: [2, 18], pick_radius: `auto` },
      ...unit_axes,
      on_point_click,
    })
    const center = plot_center()
    click_plot(center.x + 17, center.y)
    expect(on_point_click).toHaveBeenCalledOnce()
  })

  // rAF is faked so the pulse can be stepped deterministically instead of sleeping
  const advance_frames = (count: number) => vi.advanceTimersByTime(count * 16)

  test(`pulses the selected point and pauses while scrolled out of view`, async () => {
    vi.useFakeTimers({ toFake: [`requestAnimationFrame`, `cancelAnimationFrame`] })
    const stroke = vi.fn()
    const radii = capture_radii({ stroke })
    await mount_plot({
      series: [{ x: [0.4, 0.6], y: [0.5, 0.5], point_ids: [`selected`, `other`] }],
      ...point_mode(),
      selected_point_id: `selected`,
      ...unit_axes,
    })
    expect(stroke).toHaveBeenCalled()
    expect(Math.max(...radii)).toBeGreaterThan(4)
    // a frozen pulse still draws its first frame, so assert redraws (further arc() calls)
    const after_mount = radii.length
    advance_frames(3)
    await settle()
    expect(radii.length).toBeGreaterThan(after_mount)
    trigger_intersection(binned_plot(), false)
    await settle()
    const after_pause = radii.length
    advance_frames(3)
    await settle()
    expect(radii).toHaveLength(after_pause)
  })

  // The pulsing marker sits on its own canvas, so a tick repaints one circle rather than
  // every point in the plot. Counted per canvas because both share the mocked getContext.
  test(`hover and pulse repaint only the overlay, then stop on unmount`, async () => {
    vi.useFakeTimers({ toFake: [`requestAnimationFrame`, `cancelAnimationFrame`] })
    const clears = { base: 0, overlay: 0 }
    const width_setter = vi.spyOn(HTMLCanvasElement.prototype, `width`, `set`)
    // happy-dom 20.13 dropped the per-property accessors on CSSStyleDeclaration.prototype, so a
    // `width` setter spy throws; `style.width = x` routes through setProperty either way.
    const set_property = vi.spyOn(CSSStyleDeclaration.prototype, `setProperty`)
    const resize_count = () =>
      width_setter.mock.calls.length +
      set_property.mock.calls.filter(([prop]) => prop === `width`).length
    vi.spyOn(HTMLCanvasElement.prototype, `getContext`).mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      const layer = this.classList.contains(`marked-points`) ? `overlay` : `base`
      return {
        font: ``,
        measureText: () => ({ width: 0 }),
        ...Object.fromEntries(CANVAS_NOOP_METHODS.map((name) => [name, vi.fn()])),
        clearRect: () => clears[layer]++,
      } as unknown as CanvasRenderingContext2D
    })
    const component = await mount_plot({
      series: [{ x: [0.4, 0.6], y: [0.5, 0.5], point_ids: [`selected`, `other`] }],
      ...point_mode(),
      selected_point_id: `selected`,
      ...unit_axes,
    })
    advance_frames(3)
    await settle()
    const settled = { ...clears, resizes: resize_count() }
    expect(settled.overlay).toBeGreaterThan(0)
    advance_frames(3)
    await settle()
    expect(clears.overlay).toBeGreaterThan(settled.overlay)
    expect(clears.base).toBe(settled.base) // points layer untouched between view changes
    expect(resize_count()).toBe(settled.resizes)
    const before_hover = clears.overlay
    const rect = plot_rect()
    hover_plot(rect.x + rect.width * 0.6, rect.y + rect.height * 0.5)
    await settle()
    expect(clears.overlay).toBeGreaterThan(before_hover)
    expect(clears.base).toBe(settled.base)
    // export repaints both layers on fresh canvases at 2x instead of upscaling the screen bitmap
    const canvases = [...binned_plot().querySelectorAll(`canvas`)]
    vi.spyOn(HTMLCanvasElement.prototype, `toDataURL`).mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      return `data:image/png;base64,${btoa(`${this.width}x${this.height}`)}`
    })
    const exported = new DOMParser().parseFromString(
      await (await export_figure(plot_svg(), { format: `svg` })).text(),
      `image/svg+xml`,
    )
    expect(
      [...exported.querySelectorAll(`image`)].map((image) => image.getAttribute(`href`)),
    ).toStrictEqual(
      canvases.map(
        ({ width, height }) => `data:image/png;base64,${btoa(`${width * 2}x${height * 2}`)}`,
      ),
    )
    expect(
      query(exported, `image`).compareDocumentPosition(query(exported, `.x-axis`)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    await unmount(component)
    const after_unmount = { ...clears }
    advance_frames(3)
    await settle()
    expect(clears).toStrictEqual(after_unmount)
    expect(canvases.every((canvas) => canvas.parentNode === null)).toBe(true)
  })

  test.each([
    [`pooled`, {}, [`all`]],
    [`per series`, { density_color_scale: `interpolateReds` }, [`A`, `B`]],
  ] as const)(
    `CSV export lists the non-empty %s density bins`,
    async (_desc, extra, labels) => {
      mock_canvas_context()
      const save = vi.fn()
      onTestFinished(set_download_handler(save))
      const series = [`A`, `B`].map((label, idx) => ({
        label,
        x: [0.1 + idx * 0.5, 0.15 + idx * 0.5, 0.9],
        y: [0.2, 0.25, 0.9],
        ...extra,
      }))
      await mount_plot({ series, ...density_mode(), ...unit_axes })
      expect(await click_export(`CSV`)).toStrictEqual([
        `PNG`,
        `WebP`,
        `JPEG`,
        `SVG`,
        `CSV`,
        `JSON`,
      ])
      await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
      const [csv, filename, mime] = save.mock.calls[0]
      expect([filename, mime]).toStrictEqual([`chart.csv`, `text/csv;charset=utf-8`])
      const [header, ...rows] = String(csv).split(`\n`)
      expect(header).toBe(`series,x_start,x_end,y_start,y_end,count`)
      const cells = rows.map((row) => row.split(`,`))
      expect([...new Set(cells.map(([label]) => label))]).toStrictEqual(labels)
      // every point lands in exactly one bin, and each bin's range contains its points
      expect(cells.reduce((sum, row) => sum + Number(row[5]), 0)).toBe(6)
      for (const [, x_start, x_end] of cells)
        expect(Number(x_start)).toBeLessThan(Number(x_end))
      // JSON holds the same bins as records keyed by the CSV's columns
      save.mockClear()
      await click_export(`JSON`)
      await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
      const records: Record<string, string | number>[] = JSON.parse(save.mock.calls[0][0])
      expect(records.map((record) => Object.keys(record).join(','))).toStrictEqual(
        cells.map(() => header),
      )
      expect(records.map((record) => Object.values(record).map(String))).toStrictEqual(cells)
    },
  )

  test(`missing selected point ID does not schedule pulse frames`, async () => {
    const request_frame = vi.spyOn(globalThis, `requestAnimationFrame`)
    mock_canvas_context()
    await mount_plot({
      series: [{ x: [0.4], y: [0.5], point_ids: [`selected`] }],
      ...point_mode(),
      selected_point_id: `missing`,
      ...unit_axes,
    })
    expect(request_frame).not.toHaveBeenCalled()
  })

  test(`rect zoom moves the view, swallows its trailing click, and double-click resets`, async () => {
    const on_density_zoom = vi.fn()
    // $state so the parent's later range writes propagate in
    const state = $state(structuredClone(unit_axes))
    const series = [{ x: Array(20).fill(0.5), y: Array(20).fill(0.5) }]
    const props = { series, ...density_mode({ bin_px: 100 }), on_density_zoom }
    await mount_plot(bind_props(props, state))
    const svg = plot_svg()
    const area = plot_rect()
    // [min, max] of the numeric tick labels: the view the axis currently shows
    const tick_span = (axis: `x` | `y`): Vec2 => {
      const values = tick_labels(axis).map(Number)
      expect(values.length, axis).toBeGreaterThan(1)
      return [Math.min(...values), Math.max(...values)]
    }
    const within = (span: Vec2, [lower, upper]: Vec2) => span[0] >= lower && span[1] <= upper
    const full_view = () => {
      expect(tick_span(`x`)).toStrictEqual([0, 1])
      expect(tick_span(`y`)).toStrictEqual([0, 1])
    }
    // the axis props are the caller's; no gesture below may write them
    const props_untouched = () => {
      expect(state.x_axis).toStrictEqual({ range: [0, 1] })
      expect(state.y_axis).toStrictEqual({ range: [0, 1] })
    }
    full_view()
    // A drag starting in the x-label margin below the plot area must not zoom
    await drag(svg, {}, [400, area.y + area.height + 20], [200, 200])
    full_view()
    // A drag inside the plot area zooms both axes to the dragged fraction of the unit range
    const [coord_x_0, coord_x_1] = [area.x + 0.25 * area.width, area.x + 0.75 * area.width]
    const [coord_y_0, coord_y_1] = [area.y + 0.25 * area.height, area.y + 0.75 * area.height]
    await drag(svg, {}, [coord_x_0, coord_y_0], [coord_x_1, coord_y_1])
    expect(within(tick_span(`x`), [0.25, 0.75])).toBe(true)
    expect(within(tick_span(`y`), [0.25, 0.75])).toBe(true)
    expect(tick_span(`x`)[1] - tick_span(`x`)[0]).toBeLessThan(0.5)
    props_untouched()
    // The drag's trailing click is swallowed rather than zooming the bin under it. Nudge off
    // the exact centre: data at 0.5 falls in the upper-right of the two bins meeting there.
    const center = plot_center()
    const [bin_x, bin_y] = [center.x + 1, center.y - 1]
    click_plot(bin_x, bin_y)
    expect(on_density_zoom).not.toHaveBeenCalled()
    // Double-click restores the pinned unit range
    svg.dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }))
    await settle()
    full_view()
    props_untouched()
    expect(plot_rect()).toStrictEqual(area)
    // With the view restored, clicking the populated bin zooms into it
    await new Promise((resolve) => setTimeout(resolve, 0)) // suppress_click clears next tick
    click_plot(bin_x, bin_y)
    await tick()
    expect(on_density_zoom).toHaveBeenCalledOnce()
    const { bin } = on_density_zoom.mock.calls[0][0]
    // the bin is the one just right of and above the (0.5, 0.5) data point
    expect(bin.x_range[0]).toBe(0.5)
    expect(bin.x_range[1]).toBeGreaterThan(0.5)
    expect(bin.y_range[0]).toBe(0.5)
    expect(within(tick_span(`x`), bin.x_range)).toBe(true)
    expect(within(tick_span(`y`), bin.y_range)).toBe(true)
    props_untouched()
    // A range the parent writes after a user zoom replaces the zoomed view
    state.x_axis = { range: [2, 4] }
    await settle()
    expect(tick_labels(`x`)).toStrictEqual(expect.arrayContaining([`2`, `3`, `4`]))
    // Shift-drag pans the current view (half the plot width = half the range) without
    // touching the axis props, as in ScatterPlot
    const panned = plot_rect()
    const [pan_x, pan_y] = [panned.x + panned.width / 2, panned.y + panned.height / 2]
    await drag(svg, { shiftKey: true }, [pan_x, pan_y], [pan_x - panned.width / 2, pan_y])
    await settle()
    expect(tick_labels(`x`)).toStrictEqual(expect.arrayContaining([`3`, `4`, `5`]))
    expect(tick_labels(`x`)).not.toContain(`2`)
    expect(state.x_axis.range).toStrictEqual([2, 4])
  })

  test(`reports pinned axis ranges (not the no-scan sentinel) to a facet grid`, async () => {
    const report_layout = vi.fn()
    const facet_layout: FacetLayoutContext = {
      padding: {},
      ranges: {},
      axis_visibility: { x: true, x2: true, y: true, y2: true },
      report_layout,
      update_range: vi.fn(),
    }
    const series = [{ x: [100, 200], y: [5, 10] }]
    const last_report = () => report_layout.mock.calls.at(-1)?.[0]
    // both axes pinned: no data scan, yet the report must carry the pinned ranges
    await mount_plot({
      series,
      x_axis: { range: [90, 210] },
      y_axis: { range: [0, 20] },
      facet_layout,
      ...hidden_colorbar,
    })
    expect(last_report().ranges).toMatchObject({ x: [90, 210], y: [0, 20] })
    // one pinned bound: the other falls back to the data extent
    await mount_plot({
      series,
      x_axis: { range: [90, null] },
      range_padding: 0,
      facet_layout,
      ...hidden_colorbar,
    })
    expect(last_report().ranges).toMatchObject({ x: [90, 200], y: [5, 10] })
    // a 0, which a log axis cannot show, counts as unset
    await mount_plot({
      series,
      x_axis: { range: [0, 210], scale_type: `log` },
      y_axis: { range: [0, 20] },
      range_padding: 0,
      facet_layout,
      ...hidden_colorbar,
    })
    expect(last_report().ranges).toMatchObject({ x: [100, 210], y: [0, 20] })
  })

  test(`keeps density bins bin_px wide when marginal strips shrink the plot area`, async () => {
    const on_density_zoom = vi.fn()
    const bin_px = 20
    await mount_plot({
      series: [{ x: Array(20).fill(0.5), y: Array(20).fill(0.5) }],
      ...unit_axes,
      ...density_mode({ bin_px }),
      marginals: { top: { type: `histogram`, size: 64 }, right: { type: `kde`, size: 64 } },
      on_density_zoom,
    })
    // Without decorations the plot rect is the base pad plus the marginal strips, so the bin
    // grid must tile exactly that rect at bin_px
    const area = plot_rect()
    const center = plot_center()
    click_plot(center.x + 1, center.y - 1)
    await tick()
    const { bin } = on_density_zoom.mock.calls[0][0]
    const n_bins = ([lower, upper]: Vec2) => Math.round(1 / (upper - lower))
    expect([n_bins(bin.x_range), n_bins(bin.y_range)]).toStrictEqual(
      [area.width, area.height].map((len) => Math.ceil(len / bin_px)),
    )
  })

  test.each([
    [`point`, 1, 0],
    [`none`, 0, 0],
  ] as const)(
    `supports density bin click mode %s`,
    async (bin_click, point_clicks, zoom_clicks) => {
      const [on_density_zoom, on_point_click] = [vi.fn(), vi.fn()]
      await mount_plot({
        series: [{ x: Array(20).fill(0.5), y: Array(20).fill(0.5) }],
        ...density_mode({ bin_px: 100, bin_click }),
        ...unit_axes,
        on_density_zoom,
        on_point_click,
      })
      click_plot(420, 247)
      expect(on_point_click).toHaveBeenCalledTimes(point_clicks)
      expect(on_density_zoom).toHaveBeenCalledTimes(zoom_clicks)
    },
  )

  test(`bin-click zoom keeps a descending x axis descending`, async () => {
    const on_density_zoom = vi.fn()
    await mount_plot({
      series: [{ x: Array(20).fill(0.5), y: Array(20).fill(0.5) }],
      ...density_mode({ bin_px: 100 }),
      ...unit_axes,
      x_axis: { range: [1, 0] as Vec2 },
      on_density_zoom,
    })
    const center = plot_center()
    click_plot(center.x - 1, center.y - 1)
    await tick()
    expect(on_density_zoom).toHaveBeenCalledOnce()
    // x tick values still fall from left to right on screen
    const values = [...document.querySelectorAll(`.binned-scatter .x-axis .tick`)]
      .toSorted((tick_a, tick_b) => translate_of(tick_a).x - translate_of(tick_b).x)
      .map((tick_el) => Number(tick_el.textContent))
    expect(values[0]).toBeGreaterThan(values[values.length - 1])
  })

  test(`can disable automatic point mode switching`, async () => {
    await mount_plot({
      series: [{ x: [0.5], y: [0.5] }],
      ...hidden_colorbar,
      density: { auto_point_mode: false },
      render_mode: `density`,
      ...unit_axes,
    })
    expect(render_mode()).toBe(`density`)
  })

  // tooltip=false hides the density-bin and the point tooltip alike
  test.each([
    [`density`, undefined, 247],
    [`density`, false, 247],
    [`points`, undefined, 280],
    [`points`, false, 280],
  ] as const)(`%s mode tooltip=%s`, async (mode, tooltip, client_y) => {
    await mount_plot({
      series: [{ x: [0.5], y: [0.5] }],
      ...(mode === `density` ? density_mode({ bin_px: 100 }) : point_mode()),
      ...unit_axes,
      tooltip,
    })
    hover_plot(420, client_y)
    await tick()
    expect(document.querySelector(`.plot-tooltip`) !== null).toBe(tooltip === undefined)
  })

  // A view change moves other data under the resting cursor: the tooltip must not keep
  // describing the bin or point it was resolved against
  test.each([`density`, `points`] as const)(
    `%s tooltip clears when the view changes without a pointer move`,
    async (mode) => {
      const state = $state(structuredClone(unit_axes))
      await mount_plot(
        bind_props(
          {
            series: [{ x: [0.5], y: [0.5], metadata: [{ formula: `Fe2O3` }] }],
            ...(mode === `density` ? density_mode({ bin_px: 100 }) : point_mode()),
          },
          state,
        ),
      )
      hover_plot(420, mode === `density` ? 247 : 280)
      await tick()
      // a point's default tooltip lists its metadata; a bin of points has none to list
      expect(
        document.querySelector(`.plot-tooltip`)?.textContent?.includes(`formula: Fe2O3`),
      ).toBe(mode === `points`)
      state.x_axis = { range: [0, 2] }
      await settle()
      expect(document.querySelector(`.plot-tooltip`)).toBeNull()
    },
  )

  test(`matches density tooltip background to hovered bin color`, async () => {
    const on_point_click = vi.fn()
    await mount_plot({
      series: [{ x: [0.5], y: [0.5] }],
      ...density_mode({
        color_scale: { scheme: `interpolateViridis`, value_range: [1, 2] },
        bin_px: 100,
      }),
      ...unit_axes,
      on_point_click,
    })
    hover_plot(420, 247)
    await tick()
    const tooltip = doc_query(`.plot-tooltip`)
    expect_tooltip_paint(tooltip, interpolateViridis(0))
    expect(tooltip.style.color).toBe(`white`)
    click_plot(420, 247)
    expect(on_point_click).toHaveBeenCalledWith(
      expect.objectContaining({ color: interpolateViridis(0) }),
    )
  })

  // colorless multi-series must use the series index color in both points and per-series marginals
  test(`colorless series use distinct per-index colors`, async () => {
    const fill_styles: string[] = []
    const ctx = mock_canvas_context()
    Object.defineProperty(ctx, `fillStyle`, {
      get: () => fill_styles.at(-1) ?? ``,
      set: (value: string) => {
        fill_styles.push(value)
      },
    })
    await mount_plot({
      series: [
        { x: [0.2], y: [0.2] }, // series 0
        { x: [0.5], y: [0.5] }, // series 1
      ],
      marginals: { top: { type: `histogram`, per_series: true } },
      ...point_mode(),
      ...unit_axes,
    })
    expect(render_mode()).toBe(`points`)
    // draw_points paints each colorless series with its index color (canvas fillStyle)
    expect(fill_styles).toStrictEqual(expect.arrayContaining([plot_color(0), plot_color(1)]))
    // per-series marginals get the same index colors so they're visually distinguishable
    const marginal_fills = [...document.querySelectorAll(`.marginal-top rect`)].map((rect) =>
      rect.getAttribute(`fill`),
    )
    expect(marginal_fills).toStrictEqual(
      expect.arrayContaining([plot_color(0), plot_color(1)]),
    )
  })

  test(`does not paint canvas markers whose color is none`, async () => {
    let fill_style = ``
    const painted_colors: string[] = []
    const ctx = mock_canvas_context({ fill: vi.fn(() => painted_colors.push(fill_style)) })
    Object.defineProperty(ctx, `fillStyle`, {
      get: () => fill_style,
      // Canvas retains the previous style when assigned the SVG-only `none` keyword.
      set: (value: string) => {
        if (value !== `none`) fill_style = value
      },
    })
    await mount_plot({
      series: [
        { x: [0.2], y: [0.2], color: `red` },
        { x: [0.5], y: [0.5], color: `none` },
      ],
      ...point_mode(),
      ...unit_axes,
    })
    expect(painted_colors).toStrictEqual([`red`])
  })

  test(`places the title below an outer top marginal`, async () => {
    await mount_plot({
      series: [{ x: [0.2, 0.8], y: [0.3, 0.7] }],
      title: `Density map`,
      marginals: { top: { placement: `outer`, size: 30, gap: 7, value_axis: false } },
      ...point_mode(),
      ...unit_axes,
    })
    const marginal_rect = svg_query(`clipPath[id$="-top"] rect`)
    const marginal_bottom = svg_num(marginal_rect, `y`) + svg_num(marginal_rect, `height`)
    expect(svg_num(svg_query(`.plot-title tspan`), `y`)).toBeGreaterThan(marginal_bottom)
  })

  test(`renders point label snippets with auto-placed leader lines`, async () => {
    mock_label_measurement(80, 20)
    await mount_plot({
      series: [{ x: [0.5, 0.502], y: [0.5, 0.502], point_ids: [`wbm-1`, `wbm-2`] }],
      ...point_mode(),
      ...unit_axes,
      point_labels: {
        render: point_label_snippet(),
        gap_px: 20,
        placement: { leader_line_threshold: 0 },
      },
      point_data: ({ point }: { point: { point_id?: string | number } }) => ({
        label: `${point.point_id} (Li2O-label)`,
        measure_text: `${point.point_id}\nLi2O-label`,
      }),
    })
    await settle()
    const labels = [...document.querySelectorAll<HTMLElement>(`.point-labels .point-label`)]
    const label_texts = labels.map((label) => label.textContent)
    expect(label_texts).toStrictEqual([`wbm-1 (Li2O-label)`, `wbm-2 (Li2O-label)`])
    const label_positions = labels.map((label) => `${label.style.left},${label.style.top}`)
    expect(label_positions[0]).not.toBe(label_positions[1])
    const leaders = [...document.querySelectorAll(`.point-label-leaders line`)]
    expect(leaders).toHaveLength(2)
    // the first point sits at (0.5, 0.5), i.e. dead centre of the plot area
    const point_center = plot_center()
    const label_center = { x: css_px(labels[0].style.left), y: css_px(labels[0].style.top) }
    const delta_x = label_center.x - point_center.x
    const delta_y = label_center.y - point_center.y
    const center_distance = Math.hypot(delta_x, delta_y)
    const unit_x = delta_x / center_distance
    const unit_y = delta_y / center_distance
    const label_edge_distance = Math.min(
      Math.abs(unit_x) > 0.001 ? 41 / Math.abs(unit_x) : Infinity,
      Math.abs(unit_y) > 0.001 ? 11 / Math.abs(unit_y) : Infinity,
    )
    const [start_x, start_y, end_x, end_y] = [`x1`, `y1`, `x2`, `y2`].map((attr) =>
      svg_num(leaders[0], attr),
    )
    expect(Math.hypot(start_x - point_center.x, start_y - point_center.y)).toBeCloseTo(4)
    const end_distance = Math.hypot(end_x - label_center.x, end_y - label_center.y)
    expect(end_distance).toBeCloseTo(label_edge_distance)
    expect(Math.hypot(end_x - start_x, end_y - start_y)).toBeGreaterThan(6) // visible length
  })

  test(`skips point label rendering above the configured label count`, async () => {
    const n_points = 51
    const x = Array.from({ length: n_points }, (_value, point_idx) => point_idx / n_points)
    await mount_plot({
      series: [{ x, y: Array<number>(n_points).fill(0.5) }],
      ...point_mode(),
      ...unit_axes,
      point_labels: { render: point_label_snippet() },
    })
    expect(document.querySelectorAll(`.point-label`)).toHaveLength(0)
    expect(document.querySelectorAll(`.point-label-leaders line`)).toHaveLength(0)
  })

  // No marginals here, so the plot area isn't shrunk by a marginal reservation and the
  // click at (420, 280) maps to series 1 at (0.5, 0.5).
  test(`passes point data, index and color to tooltips and click handlers`, async () => {
    const on_point_click = vi.fn()
    await mount_plot({
      series: [
        { x: [0.2], y: [0.2] }, // series 0, away from the pointer
        { x: [0.5], y: [0.5], point_ids: [`wbm-1`] }, // series 1, under the pointer
      ],
      ...point_mode(),
      ...unit_axes,
      tooltip: point_tooltip_snippet(),
      point_data: ({ point }: { point: { point_id?: string | number } }) => ({
        label: `label-${point.point_id}`,
      }),
      on_point_click,
    })
    hover_plot(420, 280)
    await tick()
    expect(document.querySelector(`.custom-point-tooltip`)?.textContent).toBe(`label-wbm-1`)
    // the tooltip takes the hovered point's series color, as the density bins' tooltips do
    expect_tooltip_paint(doc_query(`.plot-tooltip`), plot_color(1))
    click_plot(420, 280)
    const hit = { series_idx: 1, color: plot_color(1), point_data: { label: `label-wbm-1` } }
    expect(on_point_click).toHaveBeenCalledWith(expect.objectContaining(hit))
  })

  // A single labelled point at the plot center (420, 280); placement tests vary only the
  // point_labels config. Placement runs after measurement, hence the second settle.
  const mount_labelled_point = async (
    point_labels: BinnedProps[`point_labels`],
  ): Promise<void> => {
    await mount_plot({
      series: [{ x: [0.5], y: [0.5], point_ids: [`wbm-1`] }],
      ...point_mode(),
      point_data: () => ({ label: `wbm-1`, measure_text: `wbm-1` }),
      ...unit_axes,
      point_labels: { render: point_label_snippet(), ...point_labels },
    })
    await settle()
  }

  test(`includes configured point label gap in placement`, async () => {
    mock_label_measurement(40, 10)
    const label_distance = (): number => {
      const { left, top } = doc_query(`.point-labels .point-label`).style
      return Math.hypot(css_px(left) - 420, css_px(top) - 284)
    }
    await mount_labelled_point({ gap_px: 0 })
    const no_gap_distance = label_distance()
    await mount_labelled_point({ gap_px: 20 })
    expect(label_distance()).toBeGreaterThan(no_gap_distance + 15)
  })

  // The threshold, not the visible line length, decides: at a 20px gap threshold 0 draws
  // the line however little of it shows. A tiny label 2px off the point sits under the
  // default 15px threshold; an explicit undefined threshold spreads over the default, and
  // must not draw a leader for every label. Greedy placement only (no anneal), so the label
  // stays on its nearest candidate instead of wherever the random walk ends.
  const wide = [30, 10] as const
  const tiny = [2, 2] as const
  const near = { gap_px: 2, leaders: { min_length_px: 0 }, placement: { sa_iterations: 0 } }
  const near_with = (leader_line_threshold?: number) => ({
    ...near,
    placement: { ...near.placement, leader_line_threshold },
  })
  // oxfmt-ignore
  test.each([
    [`1000 at a 20px gap`, 0, wide, { gap_px: 20, placement: { leader_line_threshold: 1000 } }],
    [`zero at a 20px gap`, 1, wide, { gap_px: 20, placement: { leader_line_threshold: 0 } }],
    [`default`, 0, tiny, near],
    [`explicit undefined`, 0, tiny, near_with(undefined)],
    [`zero`, 1, tiny, near_with(0)],
  ] as const)(`%s leader threshold draws %i leaders`, async (_, want, [width, height], point_labels) => {
    mock_label_measurement(width, height)
    await mount_labelled_point(point_labels)
    expect(document.querySelectorAll(`.point-label-leaders line`)).toHaveLength(want)
  })

  test(`applies point label font size to rendered and measured labels`, async () => {
    await mount_labelled_point({ font_size: `20px` })
    expect(getComputedStyle(doc_query(`.point-labels .point-label`)).fontSize).toBe(`20px`)
    expect(getComputedStyle(doc_query(`.point-label-measure`)).fontSize).toBe(`20px`)
  })

  test(`waits for plot dimensions before scanning explicit-range data`, async () => {
    const counter = index_read_counter()
    let x_axis = $state({ range: [0, 1] as Vec2 })
    const n_points = 1000
    const ramp = () =>
      counter.wrap(Array.from({ length: n_points }, (_, idx) => idx / n_points))
    await mount_plot({
      series: [{ x: ramp(), y: ramp() }],
      ...density_mode(),
      ...unit_axes,
      get x_axis() {
        return x_axis
      },
    })
    expect(render_mode()).toBe(`density`)
    // One x-order scan, one x/y binning scan, two binary boundary searches, and the
    // integer-tick scans of x and y, which stop at the first fraction (2 reads each here)
    expect(counter.reads).toBeGreaterThanOrEqual(n_points * 3)
    expect(counter.reads).toBeLessThanOrEqual(
      n_points * 3 + 2 * Math.ceil(Math.log2(n_points)) + 4,
    )
    counter.reads = 0
    hover_plot(420, 280)
    expect(counter.reads).toBe(0)
    x_axis = { range: [0.4, 0.41] }
    await settle()
    expect(counter.reads).toBeLessThan(100)
  })

  test(`mounts and bins one million auto-ranged points`, async () => {
    const n_points = 1_000_000
    const coord_x = new Float32Array(n_points)
    const coord_y = new Float32Array(n_points)
    for (let idx = 0; idx < n_points; idx++) {
      coord_x[idx] = (idx % 10_000) / 10_000
      coord_y[idx] = ((idx * PSEUDO_RANDOM_MULTIPLIER) % 1_000_000) / 1_000_000
    }
    await mount_plot({ series: [{ x: coord_x, y: coord_y }], ...density_mode_with_colorbar() })
    expect(render_mode()).toBe(`density`)
    expect(doc_query(`.colorbar .label`).textContent).toBe(`Density (1,000,000 points)`)
  })
})

// A forced `.2~g` format would bypass format_tick_values' duplicate-avoidance, so a tight window
// over large values (as reached by the default `zoom` bin_click) labels every tick identically.
test(`does not force a tick format that collapses distinct labels`, async () => {
  const values = Array.from({ length: 400 }, (_unused, idx) => 1000 + (idx % 20) / 2)
  await mount_plot({ series: [{ x: values, y: values }] })
  const labels = (side: string) =>
    [...document.querySelectorAll(`.${side}-axis .tick text`)].map(
      (node) => node.textContent?.trim() ?? ``,
    )
  for (const side of [`x`, `y`]) {
    const ticks = labels(side)
    expect(ticks.length).toBeGreaterThan(1)
    expect(new Set(ticks).size).toBe(ticks.length)
  }
})

// integer x (sample indices) ticks by whole units while a fractional y keeps its steps
test(`integer data ticks by whole units per axis`, async () => {
  await mount_plot({ series: [{ x: [0, 1, 2, 1, 0], y: [0.1, 0.25, 0.4, 0.3, 0.2] }] })
  const values = (axis: `x` | `y`) => tick_labels(axis).filter(Boolean).map(Number)
  expect(values(`x`)).toStrictEqual([0, 1, 2])
  expect(values(`y`).some((val) => !Number.isInteger(val))).toBe(true)
})
