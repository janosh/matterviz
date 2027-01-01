import { SETTLE_MS } from '#lib/plot/core/settling-tween.svelte.ts'
import BarPlot from '#lib/plot/bar/BarPlot.svelte'
import BoxPlot from '#lib/plot/box/BoxPlot.svelte'
import Histogram from '#lib/plot/histogram/Histogram.svelte'
import ScatterPlot from '#lib/plot/scatter/ScatterPlot.svelte'
import ZoomRect from '#lib/plot/core/components/ZoomRect.svelte'
import * as svg_paths from '#lib/plot/core/svg.ts'
import type { InternalPoint } from '#lib/plot/core/types.ts'
import { flushSync, tick, type ComponentProps } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import {
  clip_rect,
  keydown,
  mount_in_test,
  mount_sized,
  plot_svg,
  pointer,
  resize_element,
  svg_rect,
  trigger_resize_observer,
  translate_of,
} from '../setup.ts'

type LocalPoint = { x: number; y: number; button?: number }

const xy_series = () => [{ x: [0, 1, 2], y: [1, 2, 3] }]
// Mounts `plot` with `base` props (overridable per call) and returns its SVG
const plot_mounter =
  <Plot extends Parameters<typeof mount_sized>[0]>(
    plot: Plot,
    selector: string,
    base: Partial<ComponentProps<Plot>>,
  ) =>
  async (props: Partial<ComponentProps<Plot>> = {}) =>
    plot_svg(await mount_sized(plot, { ...base, ...props }, { selector }))
const mount_bar = plot_mounter(BarPlot, `.bar-plot`, { series: xy_series() })
const mount_box = plot_mounter(BoxPlot, `.box-plot`, { series: [{ y: [1, 2, 3] }] })
const mount_hist = plot_mounter(Histogram, `.histogram`, {
  series: [{ values: [1, 2, 3] }],
  bins: 5, // two of them empty, and few enough that a re-bin reuses selected indices
})
const mount_scatter = plot_mounter(ScatterPlot, `.scatter`, { series: xy_series() })
const plot_cases = [
  [`BarPlot`, mount_bar],
  [`BoxPlot`, mount_box],
  [`Histogram`, mount_hist],
  [`ScatterPlot`, mount_scatter],
] satisfies [string, () => Promise<SVGSVGElement>][]

// `steps` pointer moves from start to end, `mid_drag` run after the last before the release
type DragOptions = PointerEventInit & { steps?: number; mid_drag?: () => void }

async function drag(
  svg: SVGSVGElement,
  start: LocalPoint,
  end: LocalPoint,
  { steps = 1, mid_drag, ...init }: DragOptions = {},
): Promise<`zoom` | `select` | null> {
  const bounds = svg.getBoundingClientRect()
  const event_init = ({ x: coord_x, y: coord_y, button = 0 }: LocalPoint): MouseEventInit => ({
    button,
    buttons: 1, // a real drag holds the primary button down; the pan gives up when it isn't
    clientX: bounds.left + coord_x,
    clientY: bounds.top + coord_y,
    ...init,
  })
  svg.dispatchEvent(pointer(`pointerdown`, event_init(start)))
  for (let step = 1; step <= steps; step++) {
    const [delta_x, delta_y] = [(end.x - start.x) / steps, (end.y - start.y) / steps]
    const at = { x: start.x + delta_x * step, y: start.y + delta_y * step }
    svg.dispatchEvent(pointer(`pointermove`, event_init(at)))
    await tick()
  }
  const rect = svg.querySelector(`.zoom-rect`)
  mid_drag?.()
  svg.dispatchEvent(pointer(`pointerup`, { ...event_init(end), buttons: 0 }))
  await tick()
  return rect && (rect.classList.contains(`select`) ? `select` : `zoom`) // the rect it drew
}

const marker_xs = (svg: SVGSVGElement): number[] =>
  [...svg.querySelectorAll(`path.marker`)].map(
    (marker) => translate_of(marker.parentElement).x,
  )

// Keep every point on screen so culling cannot masquerade as marker motion.
const slow_tween_props = {
  point_tween: { duration: 60_000 },
  x_axis: { range: [-2, 4] as [number, number] },
}

describe(`alt+drag rect selection`, () => {
  test(`selects the points inside the rect and leaves the axis range alone`, async () => {
    const on_select = vi.fn()
    const x_range: [number, number] = [-2, 4]
    const series = [{ ...xy_series()[0], point_ids: [`a`, `b`, `c`] }]
    const svg = await mount_scatter({ on_select, series, x_axis: { range: x_range } })
    const before = marker_xs(svg)

    await drag(svg, { x: 60, y: 40 }, { x: 380, y: 240 }, { altKey: true })

    expect(on_select).toHaveBeenCalledOnce()
    const [{ items, rect }] = on_select.mock.calls[0]
    expect(items.length).toBeGreaterThan(0)
    for (const { point_id, point_idx } of items as InternalPoint[])
      expect(point_id).toBe(series[0].point_ids[point_idx])
    expect(rect).toStrictEqual({ x: [60, 380], y: [40, 240] })
    // Alt+drag must not also zoom - markers stay exactly where they were
    expect(marker_xs(svg)).toStrictEqual(before)
  })

  // A host filtering a linked view needs to hear "nothing" as clearly as it hears a list
  test(`an empty rect still reports the selection`, async () => {
    const on_select = vi.fn()
    // Top-left corner of the plot area, above every point in the series
    const svg = await mount_scatter({ on_select, y_axis: { range: [0, 100] } })
    await drag(svg, { x: 60, y: 40 }, { x: 120, y: 70 }, { altKey: true })
    expect(on_select).toHaveBeenCalledWith(expect.objectContaining({ items: [] }))
  })

  test(`bar selection skips zero-height bars and overflowed projections`, async () => {
    const on_select = vi.fn()
    const svg = await mount_bar({
      series: [{ x: [0, 1, 2], y: [1, 0, -Number.MAX_VALUE] }],
      y_axis: { range: [-1, 10] },
      on_select,
    })
    const { x, y, width, height } = clip_rect(svg)
    await drag(svg, { x: x + 1, y: y + 1 }, { x: x + width, y: y + height }, { altKey: true })
    expect(on_select.mock.lastCall?.[0].items).toHaveLength(1)
  })

  // Every mark chart offers selection, so the rect's mode follows the modifier alone
  test.each(plot_cases)(`%s alt+drag draws a select rect`, async (_name, mount_plot) => {
    const svg = await mount_plot()
    const { x, y, width, height } = clip_rect(svg)
    await drag(svg, { x: x + 1, y: y + 1 }, { x: x + width, y: y + height }, { altKey: true })
    expect(svg.querySelector(`.selected-mark, .effect-ring.selected`)).not.toBeNull()
    const to = { x: 300, y: 200 }
    expect(await drag(svg, { x: 60, y: 40 }, to, { altKey: true })).toBe(`select`)
    expect(await drag(svg, { x: 60, y: 40 }, to)).toBe(`zoom`)
  })

  // As ScatterPlot's points: a rect over empty plot area reports an empty selection too. All
  // charts share one `selection` shape and `on_select({ items, rect })` payload
  test.each([
    [`bars`, 3, mount_bar],
    [`bins`, 3, mount_hist],
    [
      `boxes`,
      2,
      (props: object) => mount_box({ series: [{ y: [1, 2, 3] }, { y: [2, 3, 4] }], ...props }),
    ],
  ] as const)(`alt+drag selects the %s the rect touches`, async (key, n_marks, mount_plot) => {
    const on_select = vi.fn()
    // y pinned for headroom above every mark
    const selection = [{ series_idx: 0, point_idx: 0 }]
    const svg = await mount_plot({ y_axis: { range: [0, 10] }, on_select, selection })
    const clip = clip_rect(svg)
    const ticks = () => [...svg.querySelectorAll(`.tick`)].map((label) => label.textContent)
    const n_selected = () => svg.querySelectorAll(`.selected-mark`).length
    // the preset selection's first mark survives layout (bins: the first binning isn't a re-bin)
    expect(n_selected()).toBe(1)
    const ticks_before = ticks()
    const [left, top] = [clip.x + 1, clip.y + 1]
    const [right, bottom] = [clip.x + clip.width - 1, clip.y + clip.height] // on the baseline
    // selects from the top left to `to_x`, `to_y`: [n marks reported, n marks outlined]
    const select = async (to_y: number, to_x = right) => {
      await drag(svg, { x: left, y: top }, { x: to_x, y: to_y }, { altKey: true })
      return [on_select.mock.lastCall?.[0].items.length, n_selected()]
    }
    expect(await select(bottom)).toStrictEqual([n_marks, n_marks])
    const rect = { x: [left, right], y: [top, bottom] }
    expect(on_select.mock.calls).toStrictEqual([[expect.objectContaining({ rect })]])
    expect(ticks()).toStrictEqual(ticks_before)
    // a sliver along the top edge, above every mark
    expect(await select(top + 6)).toStrictEqual([0, 0])
    // the full-height left 30% holds the first mark only: the rect's x extent counts too
    expect(await select(bottom, left + 0.3 * clip.width)).toStrictEqual([1, 1])
    // bin indices name bins of one binning: a zoom re-bins, which drops the selection
    if (key !== `bins`) return
    expect(await select(bottom)).toStrictEqual([n_marks, n_marks])
    // a container collapsing to zero size draws no bins but doesn't re-bin (svg stays mounted)
    const root = svg.closest<HTMLElement>(`.plot-frame`)
    if (!root) throw new Error(`no .plot-frame around the svg`)
    for (const [width, height] of [
      [0, 0],
      [400, 300],
    ]) {
      await resize_element(root, width, height)
      trigger_resize_observer(root)
      await tick()
    }
    expect(n_selected()).toBe(n_marks)
    await drag(svg, { x: left + 100, y: top }, { x: right - 100, y: bottom })
    expect(n_selected()).toBe(0)
  })
})

// A trackpad pinch arrives as ctrl+wheel, whose default zooms the whole page; touch drives the
// plot through pointer events, so the browser must not also scroll or zoom the page under it
test.each(plot_cases)(`%s wheel, key and touch input`, async (_name, mount_plot) => {
  const svg = await mount_plot()
  // the [x, y] axes' markup: their tick labels and where they sit
  const ticks = () => [`.x-axis`, `.y-axis`].map((axis) => svg.querySelector(axis)?.innerHTML)
  const before = ticks()
  const taken = (event: Event, target: Element = svg) => {
    target.dispatchEvent(event)
    flushSync()
    return event.defaultPrevented
  }
  // happy-dom's WheelEvent carries no mouse fields, so they are assigned
  const wheel = (clientY: number, ctrlKey = true) => {
    const event = new WheelEvent(`wheel`, { bubbles: true, cancelable: true, deltaY: -40 })
    return taken(Object.assign(event, { ctrlKey, clientX: 200, clientY }))
  }
  const press = (key: string, init: KeyboardEventInit = {}, target?: Element) =>
    taken(keydown(key, { cancelable: true, ...init }), target)
  // The x-label margin and a plain wheel are the page's. Ctrl/Cmd +/- is page zoom,
  // Alt+arrow history; a key from a focused mark is the mark's
  const child = svg.querySelector(`[role="button"], .x-axis`) ?? svg
  expect([
    wheel(290),
    wheel(120, false),
    press(`+`, { ctrlKey: true }),
    press(`-`, { metaKey: true }),
    press(`ArrowLeft`, { altKey: true }),
    child === svg ? false : press(`+`, {}, child),
    press(`a`),
  ]).toStrictEqual(Array(7).fill(false))
  expect(ticks()).toStrictEqual(before)
  // every other input is taken and moves its axis (x for the horizontal arrows)
  for (const key of [`wheel`, `ArrowRight`, `ArrowLeft`, `ArrowUp`, `ArrowDown`, `+`, `-`]) {
    const axis_idx = /Left|Right/.test(key) ? 0 : 1
    const prior = ticks()[axis_idx]
    expect(key === `wheel` ? wheel(120) : press(key), key).toBe(true)
    expect(ticks()[axis_idx], key).not.toBe(prior)
  }
  expect(press(`Enter`)).toBe(true)
  expect(ticks()).toStrictEqual(before)

  // Touch: one finger draws the zoom rect (`touch` returns whether it shows), a second pinches
  expect(svg.style.touchAction).toBe(`none`)
  const touch = (type: string, pointerId: number, clientX: number, clientY = 120) => {
    taken(pointer(type, { pointerType: `touch`, pointerId, buttons: 1, clientX, clientY }))
    return svg.querySelector(`.zoom-rect`) !== null
  }
  touch(`pointerdown`, 1, 150)
  expect(touch(`pointermove`, 1, 180, 150)).toBe(true)
  expect(touch(`pointerdown`, 2, 250)).toBe(false)
  touch(`pointermove`, 1, 120)
  touch(`pointermove`, 2, 300)
  // a pinch zooms about the view center, where a lone category tick stays put: read y
  const pinched = ticks()[1]
  expect(pinched).not.toBe(before[1])
  // lifting one finger ends the gesture: the other no longer moves the view or arms a rect
  touch(`pointerup`, 2, 300)
  expect(touch(`pointermove`, 1, 60, 200)).toBe(false)
  touch(`pointerup`, 1, 60, 200)
  expect(ticks()[1]).toBe(pinched)
})

test(`touch gestures off leave touches and the page's own scrolling alone`, async () => {
  const svg = await mount_scatter({ pan: { touch_enabled: false } })
  expect(svg.style.touchAction).toBe(`auto`)
  const touch = { pointerType: `touch` }
  expect(await drag(svg, { x: 150, y: 120 }, { x: 250, y: 200 }, touch)).toBeNull()
})

// Two-finger gestures that must not move the view: a pinch too tight to scale from (the ratio
// to its ~0 start distance would blow the zoom up), one the browser took over mid-gesture, and
// one whose first finger landed in the axis margin (the second alone only draws a rect)
// oxfmt-ignore
test.each<[string, [type: string, pointer_id: number, client_x: number][]]>([
  [`a one-pixel pinch`, [[`pointerdown`, 1, 100], [`pointerdown`, 2, 101], [`pointermove`, 1, 80], [`pointermove`, 2, 250]]],
  [`a cancelled then resumed pinch`, [[`pointerdown`, 1, 100], [`pointerdown`, 2, 200], [`pointercancel`, 1, 100], [`pointermove`, 1, 150], [`pointermove`, 2, 250]]],
  [`a pinch whose first finger is in the margin`, [[`pointerdown`, 1, 10], [`pointerdown`, 2, 100], [`pointermove`, 1, 100], [`pointermove`, 2, 300]]],
])(`%s leaves the view alone`, async (_name, events) => {
  const svg = await mount_scatter()
  const axes = () => [`.x-axis`, `.y-axis`].map((axis) => svg.querySelector(axis)?.innerHTML)
  const before = axes()
  expect(before.every((axis) => axis?.includes(`tick`))).toBe(true)
  for (const [type, pointerId, clientX] of events) {
    const init = { pointerType: `touch`, pointerId, buttons: 1, clientX, clientY: 120 }
    svg.dispatchEvent(pointer(type, init))
    await tick()
  }
  expect(axes()).toStrictEqual(before)
})

describe(`shared plot drag zoom bounds`, () => {
  test.each(plot_cases)(
    `%s rejects margin starts but allows the endpoint outside`,
    async (_name, mount_plot) => {
      const svg = await mount_plot()

      // Default 400×300 plots end at y=240; y=290 is in the x-label margin.
      expect(await drag(svg, { x: 100, y: 290 }, { x: 300, y: 100 })).toBeNull()
      expect(await drag(svg, { x: 100, y: 100, button: 2 }, { x: 300, y: 200 })).toBeNull()

      // Only the start is gated: leaving the plot after an interior start still zooms.
      expect(await drag(svg, { x: 100, y: 100 }, { x: 300, y: 290 })).toBe(`zoom`)
    },
  )

  // Shift+wheel and two-finger drags pan too, and each notch retargets every marker. Only the
  // shift-drag used to report itself as a pan, so those two still animated behind the axes.
  test(`shift+wheel pan snaps markers instead of animating them`, async () => {
    vi.useFakeTimers({ toFake: [`performance`] })
    try {
      const svg = await mount_scatter(slow_tween_props)
      vi.advanceTimersByTime(SETTLE_MS + 1) // past the window where every change snaps anyway

      svg.dispatchEvent(new FocusEvent(`focusin`, { bubbles: true }))
      window.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Shift` }))
      const before = marker_xs(svg)
      expect(before.length).toBeGreaterThan(0)
      // deltaX so the pan runs along the axis being measured; the wheel picks the dominant one
      svg.dispatchEvent(
        new WheelEvent(`wheel`, { deltaX: 40, bubbles: true, cancelable: true }),
      )
      await tick()

      // A wheel pan has no gesture end to snap until, so the notch itself has to land every
      // marker at its new position; animated, they would all still be sitting at `before`.
      const after = marker_xs(svg)
      expect(after).toHaveLength(before.length)
      const deltas = after.map((pos, idx) => pos - before[idx])
      expect(Math.abs(deltas[0])).toBeGreaterThan(1) // it panned, rather than sitting still
      for (const delta of deltas) expect(delta).toBeCloseTo(deltas[0], 6) // by one shared offset
      window.dispatchEvent(new KeyboardEvent(`keyup`, { key: `Shift` }))
    } finally {
      vi.useRealTimers()
    }
  })

  // Tabbing away eats the keyup, so a latched shift would leave the wheel silently panning
  // (and swallowing page scroll) while the cursor promises a pan mousedown won't deliver.
  test(`window blur clears a latched shift`, async () => {
    const svg = await mount_scatter()

    window.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Shift` }))
    await tick()
    expect(svg.style.cursor).toBe(`grab`)

    window.dispatchEvent(new FocusEvent(`blur`))
    await tick()
    expect(svg.style.cursor).toBe(`crosshair`)
  })

  // A release outside the SVG before the drag was captured never reaches the drag's own
  // handler. A wedged pan kept panning on bare moves (and froze animation/hover gated on
  // `is_panning`); a wedged rect zoomed on the next stray release. Escape ends a rect drag
  // too, though mousedown keeps focus off the SVG (an SVG-only listener never heard it).
  test.each([
    [`a buttonless move ends a pan`, true, `pointermove`],
    [`a buttonless move ends a rect drag`, false, `pointermove`],
    [`a pointercancel ends a rect drag`, false, `pointercancel`],
    [`Escape ends a rect drag`, false, `Escape`],
  ])(`%s that lost its mouseup`, async (_name, shift, end) => {
    const svg = await mount_scatter()
    const bounds = svg.getBoundingClientRect()
    const position = (coord: number, buttons: number): MouseEventInit => ({
      button: 0,
      buttons,
      clientX: bounds.left + coord,
      clientY: bounds.top + coord,
      shiftKey: shift,
    })
    const before = marker_xs(svg)
    svg.dispatchEvent(pointer(`pointerdown`, position(200, 1)))
    svg.dispatchEvent(pointer(`pointermove`, position(150, 1)))
    await tick()
    expect(svg.querySelector(`.zoom-rect`) !== null).toBe(!shift)

    if (end === `Escape`) window.dispatchEvent(new KeyboardEvent(`keydown`, { key: end }))
    else svg.dispatchEvent(pointer(end, position(100, 0))) // released off the SVG, or taken
    await tick()
    expect(svg.querySelector(`.zoom-rect`)).toBeNull()
    const after_release = marker_xs(svg)
    svg.dispatchEvent(pointer(`pointermove`, position(20, 0)))
    svg.dispatchEvent(pointer(`pointerup`, position(20, 0)))
    await tick()
    // no later bare move pans, and the abandoned rect never zooms
    expect(marker_xs(svg)).toStrictEqual(shift ? after_release : before)
  })

  // A pan retargets every marker on each pointer frame. Animating that leaves the markers
  // trailing the axes while hover hit-testing already uses the live scales, so the point you
  // click isn't the one under the cursor. Only `performance` is faked, to step past the
  // mount settle window during which every tween snaps anyway.
  test(`shift-drag pan moves markers with the cursor rather than animating behind it`, async () => {
    vi.useFakeTimers({ toFake: [`performance`] })
    try {
      const svg = await mount_scatter(slow_tween_props)
      vi.advanceTimersByTime(SETTLE_MS + 1)
      // past the frame after mount, when marks stop snapping for their first size
      await new Promise((resolve) => requestAnimationFrame(resolve))
      await tick()

      const before = marker_xs(svg)
      expect(before).toHaveLength(3)
      let during: number[] = []
      await drag(
        svg,
        { x: 200, y: 120 },
        { x: 100, y: 120 },
        { shiftKey: true, mid_drag: () => (during = marker_xs(svg)) },
      )

      // Every marker is a full 100 px left within the drag frame. Animated, they would all
      // still be sitting within a pixel of where they started, so the 1e-9 tolerance (the
      // scales differ by an ulp either side of the pan) is far tighter than it needs to be.
      expect(during).toHaveLength(before.length)
      for (const [idx, coord_x] of during.entries())
        expect(coord_x).toBeCloseTo(before[idx] - 100, 9)
      // and stay there on release
      for (const [idx, coord_x] of marker_xs(svg).entries())
        expect(coord_x).toBeCloseTo(before[idx] - 100, 9)
    } finally {
      vi.useRealTimers()
    }
  })
})

// A pan only translates lines, so snapping lines keep the path the view at rest drew (none
// is traced anew as the gesture starts, an uncropped line needing no wider crop) and ride a
// translate rather than rebuilding every path string per frame. Shifted, that path draws what
// the live projection does: in-view vertices agree within d3's 3-digit rounding of both paths
// (5e-4 px each). A log axis holds lines at its live floor, so those re-project.
test.each([
  [`linear`, true],
  [`log`, false],
] as const)(`%s y axis pan shifts snapping line paths: %s`, async (scale_type, anchors) => {
  const xs = Array.from({ length: 60 }, (_, idx) => idx + 1)
  const svg = await mount_scatter({
    series: [0, 1].map((offset) => ({
      x: xs,
      y: xs.map((coord_x) => 2 + Math.sin(coord_x / 5) + offset),
      markers: `line` as const,
      line_style: { curve: `linear` as const },
    })),
    line_tween: { duration: 0 },
    y_axis: { scale_type },
    // no legend, whose re-solve on release could move the plot area under the comparison
    legend: null,
  })
  const paths = () => [...svg.querySelectorAll(`g[data-series-id] path`)]
  const before = paths().map((path) => path.getAttribute(`d`))
  const traces = vi.spyOn(svg_paths, `line_path`)
  let during: { d: string; shift: { x: number; y: number } }[] = []
  const mid_drag = () => {
    expect(traces.mock.calls.length > 0).toBe(!anchors)
    during = paths().map((path) => ({
      d: path.getAttribute(`d`) ?? ``,
      shift: path.hasAttribute(`transform`) ? translate_of(path) : { x: 0, y: 0 },
    }))
  }
  await drag(
    svg,
    { x: 200, y: 150 },
    { x: 140, y: 166 },
    { shiftKey: true, steps: 4, mid_drag },
  )
  traces.mockRestore()
  const live = paths().map((path) => path.getAttribute(`d`) ?? ``)
  expect(during).toHaveLength(2)
  expect(during.map(({ d }, idx) => d === before[idx])).toStrictEqual([anchors, anchors])
  expect(during.every(({ shift }) => shift.x !== 0)).toBe(anchors)
  const vertices = (d: string, shift = { x: 0, y: 0 }) =>
    [...d.matchAll(/(?<x>-?[\d.]+),(?<y>-?[\d.]+)/g)].map(({ groups }) => ({
      x: Number(groups?.x) + shift.x,
      y: Number(groups?.y) + shift.y,
    }))
  const clip = clip_rect(svg)
  for (const [idx, { d, shift }] of during.entries()) {
    const shown = vertices(d, shift)
    const in_view = vertices(live[idx]).filter(
      ({ x }) => x >= clip.x && x <= clip.x + clip.width,
    )
    expect(in_view.length).toBeGreaterThan(20)
    // the shifted path draws every in-view vertex of the live one
    const drawn = ({ x, y }: { x: number; y: number }) =>
      shown.some((pt) => Math.abs(pt.x - x) <= 1e-3 && Math.abs(pt.y - y) <= 1e-3)
    expect(in_view.filter((vertex) => !drawn(vertex))).toStrictEqual([])
  }
})

// Bars ride their series group's translate while a pan runs, keeping the paths of the view at
// rest, and bars a plot width past it are mounted to scroll in. A log value axis floors bars at
// the live view's minimum, so those re-render instead.
test.each([
  [`linear`, true],
  [`log`, false],
] as const)(`%s value axis pan translates bars: %s`, async (scale_type, anchors) => {
  const xs = Array.from({ length: 1200 }, (_, idx) => idx)
  const svg = await mount_bar({
    series: [{ x: xs, y: xs.map((idx) => 1 + (idx % 7)) }],
    x_axis: { range: [100, 200] },
    y_axis: { scale_type },
    legend: null,
  })
  const paths = () =>
    new Map(
      [...svg.querySelectorAll(`.bar-series path[role="button"]`)].map((bar) => [
        bar.getAttribute(`aria-label`),
        bar.getAttribute(`d`),
      ]),
    )
  const shifted = () => svg.querySelector(`.bar-series g[transform]`) !== null
  const rest = paths()
  const mid_drag = () => {
    const during = paths()
    expect(shifted()).toBe(anchors)
    expect([...rest].every(([label, d]) => during.get(label) === d)).toBe(anchors)
    if (!anchors) return
    // anchored, the bars a plot width either side of the view are mounted too, clipped by the
    // untransformed parent (a clip on the translated group would move with it)
    expect(during.size).toBeGreaterThan(2 * rest.size)
    const group = svg.querySelector(`.bar-series g[transform]`)
    expect([
      group?.getAttribute(`clip-path`),
      group?.parentElement?.getAttribute(`clip-path`),
    ]).toStrictEqual([null, expect.stringMatching(/^url\(#/)])
  }
  await drag(
    svg,
    { x: 200, y: 150 },
    { x: 155, y: 150 },
    { shiftKey: true, steps: 3, mid_drag },
  )
  expect(shifted()).toBe(false)
})

// The rubber band spans its two corners whichever way the drag went, tinted for Alt+drag
// selection; a missing or non-finite corner draws nothing
test.each([
  [{ x: 50, y: 10 }, { x: 20, y: 40 }, `zoom`, { x: 20, y: 10, width: 30, height: 30 }],
  [{ x: 5, y: 60 }, { x: 45, y: 20 }, `select`, { x: 5, y: 20, width: 40, height: 40 }],
  [{ x: 5, y: 5 }, null, `zoom`, null],
  [{ x: Number.NaN, y: 5 }, { x: 10, y: 10 }, `zoom`, null],
] as const)(`ZoomRect from %o to %o in %s mode`, (start, current, mode, expected) => {
  const rect = mount_in_test(ZoomRect, { start, current, mode }).querySelector(`.zoom-rect`)
  expect(rect && svg_rect(rect)).toStrictEqual(expected)
  if (rect) expect(rect.classList.contains(`select`)).toBe(mode === `select`)
})
