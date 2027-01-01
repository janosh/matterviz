import { type Vec2, LOG_EPS } from '#lib/math.ts'
import {
  axis_ranges_equal,
  expand_range_if_needed,
  invert_rect_range,
  normalize_y2_sync,
  overlaps_rect,
  pan_range_by_pixels,
  log_safe_range,
  resolve_axis_ranges,
  series_hover_props,
  shared_xy_range,
  step_point_cursor,
  sync_y2_range,
  vec2_equal,
  zoom_range_by_factor,
} from '#lib/plot/core/interactions.ts'
import { create_scale } from '#lib/plot/core/scales.ts'
import { create_pan_zoom } from '#lib/plot/core/pan-zoom.svelte.ts'
import type { AxisRanges, ScaleType, Y2SyncConfig, Y2SyncMode } from '#lib/plot/core/types.ts'
import { describe, expect, it, onTestFinished, vi } from 'vite-plus/test'

const axes = [`x`, `x2`, `y`, `y2`] as const
type Axis = (typeof axes)[number]
// A pan/zoom controller writing into `ranges`, on a 200 x 200 px plot at the SVG's origin
const pan_zoom_on = (ranges: AxisRanges, scale_type: (axis: Axis) => ScaleType) => {
  const set_range = vi.fn((axis: Axis, range: Vec2) => {
    ranges[axis] = range
  })
  const svg = document.createElementNS(`http://www.w3.org/2000/svg`, `svg`)
  const controller = create_pan_zoom({
    axes: () => axes,
    ranges: () => ranges,
    scale_type,
    plot_bounds: () => ({ x: 0, y: 0, width: 200, height: 200 }),
    pan: () => ({}),
    set_range,
    svg: () => svg,
    on_rect_zoom: vi.fn(),
    on_reset: vi.fn(),
  })
  onTestFinished(() => controller.destroy())
  return { controller, set_range }
}
const pointer = (type: string, init: PointerEventInit): PointerEvent =>
  new PointerEvent(type, { button: 0, buttons: 1, ...init })
const touch = (type: string, pointerId: number, clientX: number, clientY = 100) =>
  pointer(type, { pointerType: `touch`, pointerId, clientX, clientY })
// happy-dom's WheelEvent carries no mouse fields, so they are assigned
const wheel_at = (init: WheelEventInit, clientX: number, clientY: number): WheelEvent =>
  Object.assign(new WheelEvent(`wheel`, init), { ctrlKey: true, clientX, clientY })

it.each([`wheel_x`, `wheel_y`, `wheel_zoom`, `drag`, `touch_pan`, `pinch`] as const)(
  `%s validates every axis before writing ranges and can recover after rejection`,
  (gesture) => {
    const log_axis = gesture === `wheel_x` ? `x2` : `y2`
    // zooms keep the view center, pans shift it: y up by 0.05, x by the drag's 1 px the other way
    const zooms = gesture === `pinch` || gesture === `wheel_zoom`
    const ranges: AxisRanges = {
      x: [0, 10],
      x2: [0, 10],
      y: [0, 10],
      y2: [0, 10],
      [log_axis]: [1e-300, 1e300],
    }
    const original = structuredClone(ranges)
    const { controller, set_range } = pan_zoom_on(ranges, (axis) =>
      axis === log_axis ? `log` : `linear`,
    )
    let move: (reject: boolean) => void
    const wheel = gesture === `wheel_x` || gesture === `wheel_y`
    if (wheel) {
      controller.set_focused(true)
      controller.on_window_key_down(new KeyboardEvent(`keydown`, { key: `Shift` }))
      move = (reject) =>
        controller.on_wheel(
          new WheelEvent(`wheel`, {
            [gesture === `wheel_x` ? `deltaX` : `deltaY`]: reject ? 200 : 1,
          }),
        )
    } else if (gesture === `wheel_zoom`) {
      // ctrl+wheel (a trackpad pinch) at the plot center, no focus or shift needed: 10x out
      // overflows the log axis, ln(2) px in doubles the scale
      move = (reject) =>
        controller.on_wheel(wheel_at({ deltaY: reject ? 1e6 : -100 * Math.LN2 }, 100, 100))
    } else if (gesture === `drag`) {
      const at = (clientY: number, clientX = 101) => ({ shiftKey: true, clientX, clientY })
      controller.on_pointer_down(pointer(`pointerdown`, at(100, 100)))
      move = (reject) =>
        controller.on_pointer_move(pointer(`pointermove`, at(reject ? 300 : 101)))
    } else {
      controller.on_pointer_down(touch(`pointerdown`, 0, 50))
      controller.on_pointer_down(touch(`pointerdown`, 1, 150))
      // Fingers report one at a time. Pinch: the second closes to 2 px of the first (50x out)
      // or spreads to twice the start distance. Pan: the first moves the pair's center by
      // (1, 1) px, or 4 px down, which already overflows the log axis.
      move = (reject) =>
        controller.on_pointer_move(
          gesture === `pinch`
            ? touch(`pointermove`, 1, reject ? 52 : 250)
            : touch(`pointermove`, 0, reject ? 50 : 52, reject ? 108 : 102),
        )
    }
    move(true) // handlers have no caller to catch a RangeError: the gesture is dropped
    expect(set_range).not.toHaveBeenCalled()
    expect(ranges).toStrictEqual(original)

    move(false)
    const updated_axes = wheel ? axes.filter((axis) => axis.startsWith(log_axis[0])) : axes
    expect(set_range.mock.calls.map(([axis]) => axis)).toStrictEqual(updated_axes)
    for (const axis of updated_axes.filter((candidate) => candidate !== log_axis)) {
      const delta = !wheel && axis.startsWith(`x`) ? -0.05 : 0.05
      // the pinch's one moving finger also carries the pair's center 50 px (1.25) right
      const pinch_pan = gesture === `pinch` && axis.startsWith(`x`) ? -1.25 : 0
      const expected = zooms ? [2.5 + pinch_pan, 7.5 + pinch_pan] : [delta, 10 + delta]
      // exact but for the wheel zoom, whose factor exp(ln 2) is 2 to within an ulp
      for (const [idx, bound] of ranges[axis].entries())
        expect(bound).toBeCloseTo(expected[idx], gesture === `wheel_zoom` ? 12 : 15)
    }
    expect(Object.values(ranges).flat().every(Number.isFinite)).toBe(true)
    if (wheel) {
      const untouched_axes = axes.filter((axis) => !updated_axes.includes(axis))
      for (const axis of untouched_axes) expect(ranges[axis]).toStrictEqual(original[axis])
    } else controller.on_pointer_up(pointer(`pointerup`, {})) // pointer 0: the mouse, a finger
    // the click a pan drag ends with is no click on the plot
    expect(controller.suppress_click).toBe(gesture === `drag`)
    // a wheel gesture has no end: it reports itself active until it idles
    expect(controller.is_panning).toBe(wheel || gesture === `wheel_zoom`)
  },
)

// An Alt+drag rect selects the marks it touches, whichever way their spans run
it.each([
  [[20, 30], [40, 50], true], // inside
  [[0, 10], [0, 40], true], // touching a corner
  [[30, 5], [70, 30], true], // reversed spans straddling two edges
  [[0, 9], [40, 50], false], // left of it
  [[20, 30], [61, 80], false], // below it
  [[Number.NaN, 30], [40, 50], false], // undrawn
] as const)(`overlaps_rect x %j y %j: %s`, (x_span, y_span, expected) => {
  const rect = { x: [10, 40] as Vec2, y: [40, 60] as Vec2 }
  expect(overlaps_rect(rect, [...x_span], [...y_span])).toBe(expected)
})

// Firefox wheels report lines (deltaMode 1), page scrolls whole pages (2): both pan by pixels
it.each([
  [0, 48, [2.4, 12.4]],
  [1, 3, [2.4, 12.4]],
  [2, 1, [10, 20]],
] as const)(
  `shift+wheel with deltaMode %i and deltaX %i pans x to %j`,
  (mode, delta, expected) => {
    const ranges: AxisRanges = { x: [0, 10], x2: [0, 10], y: [0, 10], y2: [0, 10] }
    const { controller } = pan_zoom_on(ranges, () => `linear`)
    controller.set_focused(true)
    controller.on_window_key_down(new KeyboardEvent(`keydown`, { key: `Shift` }))
    controller.on_wheel(new WheelEvent(`wheel`, { deltaX: delta, deltaMode: mode }))
    expect(ranges.x[0]).toBeCloseTo(expected[0], 12)
    expect(ranges.x[1]).toBeCloseTo(expected[1], 12)
    expect(ranges.y).toStrictEqual([0, 10])
  },
)

// Every gesture is a zoom by `factor` that moves the value at plot fraction `from` (from the
// left, from the bottom) to fraction `to`, in each axis' screen metric: linear (x, y) and log
// (x2, y2), ascending (x, y2) and inverted (x2, y)
type PanZoom = ReturnType<typeof create_pan_zoom>
const press = (key: string) => (controller: PanZoom) =>
  controller.on_key_down(new KeyboardEvent(`keydown`, { key }))
const shift_wheel = (init: WheelEventInit) => (controller: PanZoom) => {
  controller.set_focused(true)
  controller.on_window_key_down(new KeyboardEvent(`keydown`, { key: `Shift` }))
  controller.on_wheel(new WheelEvent(`wheel`, init))
}
const ctrl_wheel = (deltaY: number) => (controller: PanZoom) =>
  controller.on_wheel(wheel_at({ deltaY }, 130, 80))
const shift_drag = (controller: PanZoom) => {
  controller.on_pointer_down(
    pointer(`pointerdown`, { shiftKey: true, clientX: 120, clientY: 80 }),
  )
  controller.on_pointer_move(pointer(`pointermove`, { clientX: 57, clientY: 141 }))
}
// oxfmt-ignore
it.each<[string, (controller: PanZoom) => void, number, Vec2, Vec2]>([
  [`shift+drag`, shift_drag, 1, [0.6, 0.6], [0.285, 0.295]],
  [`ctrl+wheel in`, ctrl_wheel(-30), Math.exp(0.3), [0.65, 0.6], [0.65, 0.6]],
  [`ctrl+wheel out`, ctrl_wheel(45), Math.exp(-0.45), [0.65, 0.6], [0.65, 0.6]],
  [`+`, press(`+`), 1.25, [0.5, 0.5], [0.5, 0.5]],
  [`-`, press(`-`), 0.8, [0.5, 0.5], [0.5, 0.5]],
  [`ArrowRight`, press(`ArrowRight`), 1, [0.6, 0.5], [0.5, 0.5]],
  [`ArrowDown`, press(`ArrowDown`), 1, [0.5, 0.4], [0.5, 0.5]],
  [`shift+wheel x`, shift_wheel({ deltaX: 40, deltaY: 3 }), 1, [0.2, 0], [0, 0]],
  [`shift+wheel y`, shift_wheel({ deltaX: 3, deltaY: 40 }), 1, [0, 0.2], [0, 0]],
])(`%s moves every axis by the exact amount`, (_name, act, factor, from, to) => {
  const ranges: AxisRanges = { x: [0, 100], x2: [1000, 1], y: [10, -30], y2: [1, 1e4] }
  const before = structuredClone(ranges)
  act(pan_zoom_on(ranges, (axis) => (axis.endsWith(`2`) ? `log` : `linear`)).controller)
  for (const axis of axes) {
    const dim = axis.startsWith(`x`) ? 0 : 1
    // [metric value at plot fraction `at`, metric span] of a range
    const metric = (range: Vec2, at: number) => {
      const [start, end] = axis.endsWith(`2`) ? range.map(Math.log) : range
      return [start + at * (end - start), end - start]
    }
    const [fixed, span] = metric(before[axis], from[dim])
    const expected = [fixed, span / factor]
    for (const [idx, value] of metric(ranges[axis], to[dim]).entries()) {
      const tolerance = 1e-12 * Math.max(1, Math.abs(expected[idx]))
      expect(Math.abs(value - expected[idx]), `${axis} ${idx}`).toBeLessThanOrEqual(tolerance)
    }
  }
})

// A third finger never joined the pinch: lifting it leaves the gesture to the first two,
// lifting one of those ends it
it.each([
  [3, true],
  [1, false],
])(`lifting finger %i of three keeps the pinch: %s`, (lifted, pinching) => {
  const ranges: AxisRanges = { x: [0, 10], x2: [0, 10], y: [0, 10], y2: [0, 10] }
  const { controller } = pan_zoom_on(ranges, () => `linear`)
  for (const [finger, client_x] of [50, 150, 180].entries())
    controller.on_pointer_down(touch(`pointerdown`, finger + 1, client_x))
  controller.on_pointer_up(touch(`pointerup`, lifted, 100))
  expect(controller.is_panning).toBe(pinching)
})

describe(`pan_range_by_pixels`, () => {
  // pan must be uniform in *screen* space: constant shift on linear axes,
  // constant factor on log axes (never crossing zero), asinh-shift on arcsinh
  // [desc, range, px, span, scale_type, expected]
  it.each<[string, Vec2, number, number, ScaleType | undefined, Vec2]>([
    [`linear matches pan_range`, [0, 100], 50, 200, undefined, [25, 125]],
    [`linear default scale_type`, [0, 10], -100, 200, `linear`, [-5, 5]],
    [`time is linear in ms`, [0, 1000], 100, 200, `time`, [500, 1500]],
    [`log shifts by one decade`, [1, 100], 100, 200, `log`, [10, 1000]],
    [`log shifts back a decade`, [10, 1000], -100, 200, `log`, [1, 100]],
    [`log preserves tiny positive bounds`, [1e-20, 1e-18], 100, 200, `log`, [1e-19, 1e-17]],
    [`inverted linear stays inverted`, [100, 0], 50, 200, undefined, [75, -25]],
    [`degenerate range is a no-op`, [50, 50], 100, 200, undefined, [50, 50]],
  ])(`%s`, (_desc, range, pixel_x, span, type, expected) => {
    const result = pan_range_by_pixels(range, pixel_x, span, type)
    for (const [idx, value] of expected.entries()) {
      // Relative error matters for tiny domains; allow 128 eps for log/exp transforms.
      expect(Math.abs(result[idx] - value)).toBeLessThanOrEqual(
        128 * Number.EPSILON * Math.abs(value),
      )
    }
  })

  it(`log pan cannot cross zero, no matter how far`, () => {
    // -10000 px over a 200 px span of 2 decades shifts by -100 decades: still positive
    const result = pan_range_by_pixels([1, 100], -10_000, 200, `log`)
    expect(result.every((val) => Number.isFinite(val) && val > 0)).toBe(true)
    expect(Math.log10(result[0])).toBeCloseTo(-100, 9)
    expect(Math.log10(result[1])).toBeCloseTo(-98, 9)
  })

  it(`log pan preserves the ratio between bounds (screen-uniform)`, () => {
    const [lower, upper] = pan_range_by_pixels([2, 50], 37, 200, `log`)
    expect(upper / lower).toBeCloseTo(25, 9)
  })

  it.each([-20_000, 20_000])(`rejects unrepresentable log pan (%s px)`, (pixels) => {
    expect(() => pan_range_by_pixels([1e-300, 1e-290], pixels, 200, `log`)).toThrow(
      /log.*range/i,
    )
  })

  it(`log recovers a stale non-positive bound instead of NaN`, () => {
    // the -5 bound is clamped to LOG_EPS before panning, so the panned range keeps the
    // clamped ratio 100 / LOG_EPS and its lower bound moved up from LOG_EPS
    const [lower, upper] = pan_range_by_pixels([-5, 100], 10, 200, `log`)
    expect(lower).toBeGreaterThan(LOG_EPS)
    expect(Math.log(upper / lower)).toBeCloseTo(Math.log(100 / LOG_EPS), 9)
  })

  it(`arcsinh pan stays finite across zero`, () => {
    const result = pan_range_by_pixels([-100, 100], 80, 200, `arcsinh`)
    expect(result.every(Number.isFinite)).toBe(true)
    expect(result[0]).toBeLessThan(result[1])
  })

  it.each<ScaleType>([`linear`, `log`])(`%s: zero pixel span is a no-op`, (type) => {
    expect(pan_range_by_pixels([1, 100], 50, 0, type)).toStrictEqual([1, 100])
  })
})

describe(`zoom_range_by_factor`, () => {
  // [desc, range, factor, scale_type, expected, anchor]: the fixed point is `anchor` of the
  // way along the range in the axis' own metric
  it.each<[string, Vec2, number, ScaleType | undefined, Vec2, number?]>([
    [`linear zoom in about center`, [0, 10], 2, undefined, [2.5, 7.5]],
    [`linear zoom out about center`, [2.5, 7.5], 0.5, undefined, [0, 10]],
    [`log zoom in keeps geometric center`, [1, 10_000], 2, `log`, [10, 1000]],
    [`log zoom out`, [10, 1000], 0.5, `log`, [1, 10_000]],
    [`log zoom preserves tiny bounds`, [1e-20, 1e-16], 2, `log`, [1e-19, 1e-17]],
    [`inverted linear stays inverted`, [10, 0], 2, undefined, [7.5, 2.5]],
    [`anchored at the start`, [0, 10], 2, undefined, [0, 5], 0],
    [`anchored at the end`, [0, 10], 2, undefined, [5, 10], 1],
    [`zoom out about a quarter`, [0, 10], 0.5, undefined, [-2.5, 17.5], 0.25],
    [`inverted about a quarter stays inverted`, [10, 0], 2, undefined, [8.75, 3.75], 0.25],
    [`log about a quarter of its decades`, [1, 1e4], 2, `log`, [10 ** 0.5, 10 ** 2.5], 0.25],
    // a span overflowing to Infinity keeps the range rather than write it non-finite
    [`overflowing zoom out`, [1e308, 1.3e308], 0.1, undefined, [1e308, 1.3e308]],
  ])(`%s`, (_desc, range, factor, type, expected, anchor) => {
    const result = zoom_range_by_factor(range, factor, type, anchor)
    for (const [idx, value] of expected.entries()) {
      expect(Math.abs(result[idx] - value)).toBeLessThanOrEqual(
        128 * Number.EPSILON * Math.abs(value),
      )
    }
  })

  it(`log zoom never produces non-positive bounds`, () => {
    const result = zoom_range_by_factor([0.001, 10], 0.01, `log`)
    expect(result.every((val) => Number.isFinite(val) && val > 0)).toBe(true)
  })

  it.each([0.0001, 0.001])(`rejects unrepresentable log zoom (factor=%s)`, (factor) => {
    expect(() => zoom_range_by_factor([1e-20, 1e20], factor, `log`)).toThrow(/log.*range/i)
  })

  it(`arcsinh zoom out across zero stays finite and symmetric-ish`, () => {
    const [lower, upper] = zoom_range_by_factor([-100, 100], 0.5, `arcsinh`)
    expect(Number.isFinite(lower) && Number.isFinite(upper)).toBe(true)
    expect(lower).toBeCloseTo(-upper, 9) // asinh is odd, so symmetry is preserved
  })

  // invalid factors would emit Infinity/NaN into axis state - return the range unchanged
  it.each([0, -2, NaN, Infinity])(`factor %s returns the range unchanged`, (factor) => {
    expect(zoom_range_by_factor([10, 20], factor)).toStrictEqual([10, 20])
  })
})

describe(`normalize_y2_sync`, () => {
  // [input, expected]
  it.each<[Y2SyncConfig | Y2SyncMode | undefined, Y2SyncConfig]>([
    [undefined, { mode: `none` }],
    [`none`, { mode: `none` }],
    [`synced`, { mode: `synced` }],
    [`align`, { mode: `align` }],
    [{ mode: `synced` }, { mode: `synced` }],
    [
      { mode: `align`, align_value: 100 },
      { mode: `align`, align_value: 100 },
    ],
  ])(`normalize_y2_sync(%j) = %j`, (input, expected) => {
    expect(normalize_y2_sync(input)).toStrictEqual(expected)
  })

  // untyped hosts (anywidget JSON) can send these; they used to fall through to align
  it.each([`aligned`, { align_value: 2 }])(`rejects unknown mode %j`, (input) => {
    expect(() => normalize_y2_sync(input as Y2SyncConfig)).toThrow(/Unknown y2 sync mode/)
  })
})

describe(`sync_y2_range`, () => {
  it(`mode: none returns y2_base_range unchanged`, () => {
    expect(sync_y2_range([0, 100], [0, 50], { mode: `none` })).toStrictEqual([0, 50])
  })

  // [y1, y2_base, expected]
  // oxfmt-ignore
  it.each<[Vec2, Vec2, Vec2]>([
    [[0, 100], [0, 50], [0, 100]],
    [[25, 75], [0, 50], [25, 75]],
    [[-50, 50], [100, 200], [-50, 50]],
    [[0, 1000], [0, 1], [0, 1000]],
  ])(`synced: sync_y2_range(%j, %j) = %j`, (coord_y_1, y2_base, expected) => {
    expect(sync_y2_range(coord_y_1, y2_base, { mode: `synced` })).toStrictEqual(expected)
  })

  // A descending y1 must not mirror y2 against it: each descending case is its ascending
  // twin reversed, so the answer is that twin's answer reversed too
  // [desc, y1, y2_base, expected, align_value]
  // oxfmt-ignore
  const align_cases: [string, Vec2, Vec2, Vec2, number?][] = [
    [`0 at bottom`, [0, 100], [0, 50], [0, 50]],
    [`0 at middle`, [-50, 50], [0, 100], [-100, 100]],
    [`0 at top`, [-100, 0], [0, 50], [-50, 50]],
    [`y2 above 0`, [0, 40], [60, 140], [0, 140]],
    [`custom align 50%`, [0, 200], [80, 120], [80, 120], 100],
  ]
  const reversed = (range: Vec2): Vec2 => [range[1], range[0]]
  const descending_cases = align_cases.map(
    ([desc, y1, y2_base, expected, align_value]): (typeof align_cases)[number] => [
      `descending y1, ${desc}`,
      reversed(y1),
      y2_base,
      reversed(expected),
      align_value,
    ],
  )
  // oxfmt-ignore
  it.each<(typeof align_cases)[number]>([
    ...align_cases,
    [`symmetric expand`, [-20, 20], [60, 140], [-140, 140]],
    [`zero span fallback`, [0, 0], [0, 50], [0, 50]],
    // a descending y2 base keeps its full extent and follows y1's direction
    [`descending y2 base, 0 at bottom`, [0, 100], [50, 0], [0, 50]],
    [`descending y2 base, 0 at 25%`, [-25, 75], [40, 0], [-40 / 3, 40]],
    [`descending y1 and y2 base`, [100, 0], [50, 0], [50, 0]],
    ...descending_cases,
  ])(`align: %s`, (_desc, coord_y_1, y2_base, expected, align_value) => {
    expect(sync_y2_range(coord_y_1, y2_base, { mode: `align`, align_value })).toStrictEqual(expected)
  })

  it.each<[ScaleType, ScaleType, Vec2, Vec2, number]>([
    [`log`, `log`, [0.1, 100], [1, 1000], 1],
    [`linear`, `log`, [-10, 30], [1, 1000], 10],
    [`log`, `linear`, [0.1, 1000], [0, 50], 10],
    [`arcsinh`, `linear`, [-100, 10], [0, 5], 0],
  ])(`aligns on screen for y %s, y2 %s`, (y_type, y2_type, y1, y2_base, align_value) => {
    const sync = { mode: `align`, align_value } as const
    const range = sync_y2_range(y1, y2_base, sync, { y: y_type, y2: y2_type })
    const height = create_scale(y_type, y1, [0, 1])(align_value)
    expect(create_scale(y2_type, range, [0, 1])(align_value)).toBeCloseTo(height, 10)
    expect(range[0]).toBeLessThanOrEqual(y2_base[0] * (1 + 1e-12))
    expect(range[1]).toBeGreaterThanOrEqual(y2_base[1] * (1 - 1e-12))
  })

  it(`leaves y2 alone where the aligned value has no height on a log axis`, () => {
    const sync = { mode: `align` } as const // at 0
    expect(sync_y2_range([0, 10], [1, 1000], sync, { y2: `log` })).toStrictEqual([1, 1000])
  })

  // Edge case: align_value outside y1_range — result must contain both data and align_value
  it.each<{ y1: Vec2; y2_base: Vec2; align_value: number }>([
    { y1: [10, 20], y2_base: [60, 140], align_value: 0 },
    { y1: [10, 20], y2_base: [60, 140], align_value: 30 },
    { y1: [0, 100], y2_base: [200, 300], align_value: -50 },
    { y1: [0, 100], y2_base: [-50, 50], align_value: 150 },
  ])(
    `align edge: align_value=$align_value with y1=$y1`,
    ({ y1: coord_y_1, y2_base, align_value }) => {
      const result = sync_y2_range(coord_y_1, y2_base, { mode: `align`, align_value })
      expect(result[0]).toBeLessThanOrEqual(Math.min(y2_base[0], align_value))
      expect(result[1]).toBeGreaterThanOrEqual(Math.max(y2_base[1], align_value))
    },
  )

  // Non-finite inputs fall back to y2_base_range
  // oxfmt-ignore
  it.each<[Vec2, Vec2]>([
    [[0, Infinity], [0, 50]],
    [[-Infinity, 100], [0, 50]],
    [[0, 100], [0, Infinity]],
    [[NaN, 100], [0, 50]],
    [[0, 100], [NaN, 50]],
  ])(`non-finite sync_y2_range(%j, %j) returns y2_base`, (coord_y_1, y2_base) => {
    expect(sync_y2_range(coord_y_1, y2_base, { mode: `synced` })).toStrictEqual(y2_base)
  })
})

describe(`shared_xy_range`, () => {
  type Pins = [number | null, number | null]
  type Case = {
    desc: string
    x_pin?: Pins
    y_pin?: Pins
    has_data?: { x?: boolean; y?: boolean }
    log?: boolean
    data?: { x: Vec2; y: Vec2 }
    range: Pins
    auto: Vec2
  }
  // auto ranges default to x: [0, 10], y: [-5, 3]
  // oxfmt-ignore
  it.each<Case>([
    { desc: `union of auto ranges`, range: [null, null], auto: [-5, 10] },
    { desc: `x pin wins on both axes`, x_pin: [0, null], range: [0, null], auto: [-5, 10] },
    { desc: `y pin wins on both axes`, y_pin: [null, 4], range: [null, 4], auto: [-5, 10] },
    { desc: `agreeing pins`, x_pin: [-1, null], y_pin: [-1, 20], range: [-1, 20], auto: [-5, 10] },
    { desc: `x without data`, has_data: { x: false }, range: [null, null], auto: [-5, 3] },
    { desc: `y without data`, has_data: { y: false }, range: [null, null], auto: [0, 10] },
    { desc: `neither has data`, has_data: { x: false, y: false }, range: [null, null], auto: [-5, 10] },
    { desc: `log ranges union positive`, log: true, data: { x: [1, 100], y: [0.05, 20] }, range: [null, null], auto: [0.05, 100] },
    { desc: `a log pin of 0 counts as unset`, log: true, x_pin: [0, null], y_pin: [1, null], data: { x: [1, 100], y: [0.05, 20] }, range: [1, null], auto: [0.05, 100] },
    // a non-finite union skips the sync instead of returning a bogus range
    { desc: `non-finite union`, data: { x: [NaN, 1], y: [0, Infinity] }, range: [null, null], auto: [NaN, NaN] },
  ])(`$desc`, ({ x_pin, y_pin, has_data = {}, log, data = { x: [0, 10], y: [-5, 3] }, range, auto }) => {
    const scale_type = log ? (`log` as const) : undefined
    const xy_axes = { x: { range: x_pin, scale_type }, y: { range: y_pin, scale_type } }
    expect(shared_xy_range(xy_axes, data, has_data)).toStrictEqual({ range, auto })
  })

  // oxfmt-ignore
  it.each<[string, Parameters<typeof shared_xy_range>[0], RegExp]>([
    [`mixed scale types`, { x: { scale_type: `log` }, y: {} }, /got log and linear/],
    [`arcsinh vs linear`, { x: {}, y: { scale_type: { type: `arcsinh`, threshold: 2 } } }, /linear and arcsinh/],
    [`conflicting lower pins`, { x: { range: [0, null] }, y: { range: [1, null] } }, /lower bounds x=0, y=1/],
    [`conflicting upper pins`, { x: { range: [null, 5] }, y: { range: [null, 6] } }, /upper bounds x=5, y=6/],
  ])(`throws on %s`, (_desc, xy_axes, message) => {
    expect(() => shared_xy_range(xy_axes, { x: [0, 1], y: [0, 1] }, {})).toThrow(message)
  })
})

describe(`expand_range_if_needed`, () => {
  // [current, new_range, expected_range, expected_changed, desc]
  it.each([
    // Adopt new range (expand and shrink), including ranges that happen to be [0, 1], which
    // must not be mistaken for a "no data" sentinel
    [[0, 1], [5, 15], [5, 15], true, `adopts new from default`],
    [[0, 1], [0, 50], [0, 50], true, `adopts [0,50] from default`],
    [[0, 1], [0, 0.5], [0, 0.5], true, `adopts [0,0.5] from default`],
    [[5, 15], [0, 1], [0, 1], true, `adopts [0,1] backed by data`],
    [[0, 1], [0, 1], [0, 1], false, `identical [0,1]`],
    [[5, 15], [3, 15], [3, 15], true, `expands min`],
    [[5, 15], [5, 20], [5, 20], true, `expands max`],
    [[5, 15], [3, 20], [3, 20], true, `expands both`],
    [[5, 15], [7, 12], [7, 12], true, `shrinks`],
    [[5, 15], [8, 20], [8, 20], true, `shrinks min + expands max`],
    [[5, 15], [5, 15], [5, 15], false, `identical`],
    [[0, 6000], [0, 3], [0, 3], true, `large→small (property switch)`],
    [[0.5, 1.5], [0.3, 1.8], [0.3, 1.8], true, `decimal bounds`],
    // Negative / edge cases
    [[-10, -5], [-15, -3], [-15, -3], true, `negative ranges`],
    [[-5, 5], [-10, 10], [-10, 10], true, `crossing zero`],
    [[-10, 10], [-5, 5], [-5, 5], true, `shrinks negative`],
    [[0, 1e6], [-1e6, 2e6], [-1e6, 2e6], true, `large ranges`],
    // Non-finite
    [[0, 100], [NaN, 50], [0, 100], false, `NaN in new → keeps current`],
    [[0, 100], [0, Infinity], [0, 100], false, `Infinity in new → keeps current`],
    [[NaN, 100], [0, 50], [0, 50], true, `NaN in current → adopts valid`],
    [[NaN, Infinity], [NaN, 50], [0, 1], true, `both invalid → [0, 1] fallback`],
    // Inverted ranges (e.g. x2 axis with range [3.5, 1.4])
    [[0, 1], [3.5, 1.4], [3.5, 1.4], true, `inverted range adopted from default`],
    [[3.5, 1.4], [3.5, 1.4], [3.5, 1.4], false, `identical inverted`],
    [[3.5, 1.4], [4, 1], [4, 1], true, `inverted range updated`],
  ] as const)(`%s`, (current, new_r, expected, changed, _desc) => {
    expect(expand_range_if_needed([...current], [...new_r], true)).toStrictEqual({
      range: [...expected],
      changed,
    })
  })

  // has_data=false (every series hidden): keep the current view, whatever the fallback is
  it.each([
    [[5, 15], [0, 1], [5, 15], false],
    [[5, 15], [0, 50], [5, 15], false],
    [[NaN, 100], [0, 50], [0, 50], true],
  ] as const)(`no data: %j -> %j keeps current`, (current, new_r, expected, changed) => {
    expect(expand_range_if_needed([...current], [...new_r], false)).toStrictEqual({
      range: [...expected],
      changed,
    })
  })
})

describe(`invert_rect_range`, () => {
  // A drag rect arrives in either pixel order, so its sorted inverted bounds must be
  // re-oriented to match the range they replace or a descending axis would mirror
  it.each<[string, Vec2, Vec2, Vec2, Vec2 | null]>([
    [`descending axis keeps its direction`, [10, 0], [20, 60], [10, 0], [8, 4]],
    [`descending axis, drag dragged the other way`, [10, 0], [60, 20], [10, 0], [8, 4]],
    [`ascending axis is unaffected`, [0, 10], [20, 60], [0, 10], [2, 6]],
    [`zero-width drag is rejected`, [10, 0], [40, 40], [10, 0], null],
  ])(`%s`, (_desc, domain, [a_px, b_px], current, expected) => {
    const scale = create_scale(`linear`, domain, [0, 100])
    expect(invert_rect_range(scale, a_px, b_px, current)).toStrictEqual(expected)
  })
})

describe(`step_point_cursor`, () => {
  it.each([
    [`ArrowRight`, null, 0],
    [`ArrowDown`, null, 0],
    [`ArrowLeft`, null, 2],
    [`ArrowUp`, null, 2],
    [`ArrowRight`, 1, 2],
    [`ArrowRight`, 2, 0], // wraps forward
    [`ArrowLeft`, 0, 2], // and backward
    [`Home`, 1, 0],
    [`End`, null, 2],
    [`Enter`, 1, null], // left to activation handling
    [`a`, null, null],
  ] as const)(`%s from %s over 3 points lands on %s`, (key, current, expected) => {
    expect(step_point_cursor(key, current, 3)).toBe(expected)
  })

  it(`has nowhere to go without points`, () => {
    expect(step_point_cursor(`Home`, null, 0)).toBeNull()
  })
})

describe(`vec2_equal`, () => {
  it(`compares bounds; NaN never equal (so the sync effect can't loop)`, () => {
    expect(vec2_equal([1, 2], [1, 2])).toBe(true)
    expect(vec2_equal([1, 2], [1, 3])).toBe(false)
    expect(vec2_equal([NaN, 5], [NaN, 5])).toBe(false)
  })
})

describe(`axis_ranges_equal`, () => {
  // a diff in any single axis must register (guards the && chain from dropping an axis)
  const base: AxisRanges = { x: [0, 1], x2: [2, 3], y: [4, 5], y2: [6, 7] }
  it.each<[string, AxisRanges, boolean]>([
    [`all match`, { x: [0, 1], x2: [2, 3], y: [4, 5], y2: [6, 7] }, true],
    [`x differs`, { x: [9, 9], x2: [2, 3], y: [4, 5], y2: [6, 7] }, false],
    [`x2 differs`, { x: [0, 1], x2: [9, 9], y: [4, 5], y2: [6, 7] }, false],
    [`y differs`, { x: [0, 1], x2: [2, 3], y: [9, 9], y2: [6, 7] }, false],
    [`y2 differs`, { x: [0, 1], x2: [2, 3], y: [4, 5], y2: [9, 9] }, false],
  ])(`%s`, (_desc, other, expected) => {
    expect(axis_ranges_equal(base, other)).toBe(expected)
  })
})

it.each<[Parameters<typeof log_safe_range>[0], [number | null, number | null]]>([
  [{ range: [0, 10], scale_type: `linear` }, [0, 10]],
  [{ range: [1, 100], scale_type: `log` }, [1, 100]],
  [{ range: [0, 100], scale_type: `log` }, [null, 100]],
  [{ range: [-5, 100], scale_type: `log` }, [null, 100]],
  [{ range: [-5, 0], scale_type: `log` }, [null, null]],
  [{ range: [null, null], scale_type: `log` }, [null, null]],
  [{ range: [-5, 10], scale_type: `linear` }, [-5, 10]],
  [{ scale_type: `log` }, [null, null]],
])(`log_safe_range(%j) drops non-positive log bounds -> %j`, (axis, expected) => {
  expect(log_safe_range(axis)).toStrictEqual(expected)
})

describe(`resolve_axis_ranges`, () => {
  const auto = { x: [0, 10], x2: [0, 20], y: [0, 30], y2: [0, 40] }
  const no_overrides = { x: {}, x2: {}, y: {}, y2: {} }
  const epoch = Date.UTC(2026, 0, 1)
  const day = 86_400_000

  it(`merges explicit over auto per-bound; null/missing bounds fall back to auto`, () => {
    const resolved = resolve_axis_ranges(
      { x: { range: [1, 9] }, x2: { range: [null, 5] }, y: { range: [3, null] }, y2: {} },
      auto,
    )
    // x: full override, x2/y: one-sided pins, y2: full fallback
    expect(resolved).toStrictEqual({ x: [1, 9], x2: [0, 5], y: [3, 30], y2: [0, 40] })
  })

  it.each<[ScaleType, Vec2, [number | null, number | null], Vec2]>([
    [`linear`, [0, 5], [100, null], [100, 110]],
    [`linear`, [0, 5], [null, -100], [-110, -100]],
    [`linear`, [0, 5], [5, null], [5, 10]],
    [`linear`, [0, 5], [null, 0], [-5, 0]],
    [`linear`, [0, 0], [0, null], [0, 1]],
    [`linear`, [0, 0], [null, 0], [-1, 0]],
    [`linear`, [0, 1], [1e20, null], [1e20, 1.1e20]],
    [`linear`, [0, 5], [4.987, 0.123], [4.987, 0.123]],
    [`log`, [1, 10], [100, null], [100, 1000]],
    [`log`, [1, 10], [null, 0.01], [0.001, 0.01]],
    [`log`, [1, 10], [10, 1], [10, 1]],
    // auto reaching 0 spans 1.1x, not max / LOG_EPS (5 to 1.5e10)
    [`log`, [0, 3], [5, null], [5, 5.5]],
    // a log axis has no place for bounds <= 0, which count as unset
    [`log`, [10, 1000], [0, null], [10, 1000]],
    [`log`, [10, 1000], [null, -5], [10, 1000]],
    [`log`, [10, 1000], [0, 5], [0.05, 5]],
    [`time`, [epoch, epoch + 1000], [epoch + day, null], [epoch + day, epoch + day + 1000]],
    [`time`, [epoch, epoch + 1000], [null, epoch - day], [epoch - day - 1000, epoch - day]],
    [`time`, [epoch, epoch], [epoch, null], [epoch, epoch + day]],
    [`time`, [epoch, epoch], [null, epoch], [epoch - day, epoch]],
  ])(
    `orders one-sided %s bounds over %j with limits %j`,
    (scale_type, data, range, expected) => {
      const axis = { range, scale_type }
      expect(
        resolve_axis_ranges(
          { x: axis, x2: axis, y: axis, y2: axis },
          { x: data, x2: data, y: data, y2: data },
        ),
      ).toStrictEqual({ x: expected, x2: expected, y: expected, y2: expected })
    },
  )

  it(`returns null when any resolved bound is non-finite`, () => {
    expect(resolve_axis_ranges(no_overrides, { ...auto, y: [0, NaN] })).toBeNull()
    const inf = { ...no_overrides, x: { range: [0, Infinity] as Vec2 } }
    expect(resolve_axis_ranges(inf, auto)).toBeNull()
  })
})

it(`series_hover_props reports point and legend hovers, chained after the caller's handlers`, () => {
  expect(series_hover_props(undefined, { on_point_hover: vi.fn(), legend: {} })).toStrictEqual(
    {},
  )
  const item = { label: `series`, visible: true, series_idx: 1, display_style: {} }
  const on_series_hover = vi.fn()
  const on_point_hover = vi.fn()
  const on_item_hover = vi.fn()
  const props = series_hover_props(on_series_hover, {
    on_point_hover,
    legend: { on_item_hover, layout: `vertical` },
  })
  props.on_point_hover?.({ series_idx: 2 })
  props.on_point_hover?.(null)
  props.legend?.on_item_hover?.(item)
  // fill entries carry a negative series_idx and stand for no series
  props.legend?.on_item_hover?.({ ...item, series_idx: -1 })
  props.legend?.on_item_hover?.(null)
  expect(on_series_hover.mock.calls).toStrictEqual([[2], [null], [1], [null], [null]])
  expect(on_point_hover.mock.calls).toStrictEqual([[{ series_idx: 2 }], [null]])
  expect(on_item_hover).toHaveBeenCalledTimes(3)
  expect(props.legend?.layout).toBe(`vertical`)
  // a hidden legend stays hidden, an unset one gets a default config
  expect(series_hover_props(vi.fn(), { legend: null }).legend).toBeNull()
  expect(series_hover_props(vi.fn(), {}).legend).toStrictEqual({
    on_item_hover: expect.any(Function),
  })
})
