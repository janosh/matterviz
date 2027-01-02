import type { Vec2 } from '#lib/math.ts'
import { place_reference_annotation } from '#lib/plot/core/decorations/reference-annotations.ts'
import { solve_decorations } from '#lib/plot/core/decorations/solve.ts'
import { rect_within_rect } from '#lib/plot/core/layout.ts'
import type { ReferenceLineAxes } from '#lib/plot/core/reference-line.ts'
import {
  diagonal_curve,
  compute_annotation_position,
  create_reference_annotation_candidates,
  estimate_reference_annotation_metrics,
  index_ref_lines,
  normalize_point,
  normalize_value,
  resolve_ref_line_axes,
  reference_annotation_text_rect,
  resolve_line_endpoints,
  segment_arrow,
  solve_reference_annotations,
} from '#lib/plot/core/reference-line.ts'
import { create_scale } from '#lib/plot/core/scales.ts'
import type { RefLine } from '#lib/plot/core/types.ts'
import { clear_text_metrics_cache } from '#lib/plot/core/text-metrics.ts'
import { beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import { mock_canvas_context } from '../setup.ts'

describe(`normalize_value`, () => {
  test.each([
    [42, 42],
    [-3.14, -3.14],
    [0, 0],
    [`42.5`, 42.5],
    [`-100`, -100],
    [new Date(`2024-01-01T00:00:00Z`), Date.parse(`2024-01-01T00:00:00Z`)],
    [`2024-06-15`, Date.parse(`2024-06-15`)],
  ])(`returns %s as %s`, (input, expected) => {
    expect(normalize_value(input)).toBe(expected)
  })

  test.each([
    `invalid`,
    `Infinity`,
    Infinity,
    -Infinity,
    Number.NaN,
    new Date(`invalid`),
    ``,
    ` `,
  ])(`throws for invalid value %j`, (input) => {
    expect(() => normalize_value(input)).toThrow(`Invalid reference line value`)
  })
})

// Four distinct axes so a test can tell which one a line resolved against
const axes: ReferenceLineAxes = {
  ranges: { x: [0, 10], x2: [0, 100], y: [10, 0], y2: [0, 1000] },
  scales: {
    x: (value) => 25 + value * 33.5,
    x2: (value) => value,
    y: (value) => 280 - value * 25,
    y2: (value) => -value,
  },
}

test(`adding reference annotations preserves resolved base geometry`, () => {
  const base_solution = solve_decorations({
    base_pad: { t: 10, r: 10, b: 10, l: 10 },
    width: 400,
    height: 300,
    obstacles_norm: [],
    items: [{ id: `legend`, kind: `legend`, footprint: { width: 30, height: 40 } }],
  })
  base_solution.pad = { t: 30, r: 40, b: 20, l: 25 }
  base_solution.plot_bounds = { x: 25, y: 30, width: 335, height: 250 }
  const base_placement = base_solution.placements[0]
  const solution = solve_reference_annotations({
    base_solution,
    base_pad: base_solution.base_pad,
    width: 400,
    height: 300,
    obstacles: () => [],
    lines: [{ idx: 0, type: `horizontal`, y: 5, annotation: { text: `Threshold` } }],
    ...axes,
  })

  expect(solution.pad).toBe(base_solution.pad)
  expect(solution.plot_bounds).toBe(base_solution.plot_bounds)
  expect(solution.placements[0]).toBe(base_placement)
  // y is inverted ([10, 0]) and the line still lands inside the sorted bounds
  expect(solution.placements).toHaveLength(2)
})

// Obstacles are rebuilt from every mark on each pan frame, so they're read only when needed
test.each([
  [`no label`, 0, undefined],
  [`a pinned label`, 0, { text: `Threshold`, side: `below` }],
  [`an automatic label`, 1, { text: `Threshold` }],
] as const)(
  `a reference line with %s reads the obstacles %i times`,
  (_, reads, annotation) => {
    const scene = { width: 400, height: 300, base_pad: { t: 10, r: 10, b: 10, l: 10 } }
    const base_solution = solve_decorations({ ...scene, obstacles_norm: [], items: [] })
    const obstacles = vi.fn(() => [])
    const lines = [{ idx: 0, type: `horizontal`, y: 5, annotation } as const]
    const solution = solve_reference_annotations({
      ...scene,
      base_solution,
      obstacles,
      lines,
      ...axes,
    })
    expect(obstacles).toHaveBeenCalledTimes(reads)
    expect(solution.placements).toHaveLength(annotation ? 1 : 0)
  },
)

// The frame hands the solver the chart area including marginal-plot reservations; the base
// solution's own pad (without them) would project normalized obstacles onto the wrong pixels
test(`reference annotations dodge obstacles projected onto the marginal-padded chart area`, () => {
  const scene = { width: 400, height: 300 }
  const base_pad = { t: 10, r: 10, b: 10, l: 10 }
  const base_solution = solve_decorations({
    ...scene,
    base_pad,
    obstacles_norm: [],
    items: [],
  })
  expect(base_solution.pad).toStrictEqual(base_pad)
  const solve = (obstacles_norm: Vec2[], pad: typeof base_pad) => {
    const placement = solve_reference_annotations({
      ...scene,
      base_solution,
      base_pad: pad,
      obstacles: () => obstacles_norm.map(([x, y]) => ({ x, y })),
      // unpinned, so a collision moves the label off its preferred candidate
      lines: [{ idx: 0, type: `horizontal`, y: 5, annotation: { text: `Threshold` } }],
      ...axes,
    }).placements.at(-1)
    if (!placement?.reference_annotation) throw new Error(`annotation not placed`)
    return placement.reference_annotation.rect
  }
  const preferred = solve([], base_pad)
  // an obstacle at the label's centre, normalized against the unpadded chart area
  const center = {
    x: preferred.x + preferred.width / 2,
    y: preferred.y + preferred.height / 2,
  }
  const plot_w = scene.width - base_pad.l - base_pad.r
  const plot_h = scene.height - base_pad.t - base_pad.b
  const obstacle: Vec2 = [(center.x - base_pad.l) / plot_w, (center.y - base_pad.t) / plot_h]
  expect(solve([obstacle], base_pad)).not.toStrictEqual(preferred)
  // with marginals reserving the top and right, that same normalized point lands elsewhere
  const marginal_pad = { ...base_pad, t: base_pad.t + 100, r: base_pad.r + 100 }
  expect(solve([obstacle], marginal_pad)).toStrictEqual(preferred)
})

// Every reader of a line's x_axis/y_axis (the layer and the annotation solver) goes through
// resolve_ref_line_axes, so secondary axes and inverted ranges behave the same for lines and labels
test.each([
  [undefined, undefined, [0, 10, 0, 10]],
  [`x2`, `y2`, [0, 100, 0, 1000]],
] as const)(
  `resolve_ref_line_axes resolves %s/%s with sorted bounds`,
  (x_axis, y_axis, [x_min, x_max, y_min, y_max]) => {
    const line: RefLine = { type: `horizontal`, y: 1, x_axis, y_axis }
    const [x_scale, y_scale] = [axes.scales[x_axis ?? `x`], axes.scales[y_axis ?? `y`]]
    const expected = { x_min, x_max, y_min, y_max, x_scale, y_scale }
    expect(resolve_ref_line_axes(line, axes)).toStrictEqual(expected)
  },
)

test(`normalize_point normalizes numeric and Date tuples`, () => {
  expect(normalize_point([10, 20])).toStrictEqual([10, 20])
  const date = new Date(`2024-01-01`)
  expect(normalize_point([date, 100])).toStrictEqual([date.getTime(), 100])
})

describe(`resolve_line_endpoints`, () => {
  const line_axes = {
    x_min: 0,
    x_max: 100,
    y_min: 0,
    y_max: 100,
    x_scale: (val: number) => 10 + val * 1.8,
    y_scale: (val: number) => 190 - val * 1.8,
  }
  const scaled_endpoints = (expected: readonly number[]) =>
    [
      line_axes.x_scale(expected[0]),
      line_axes.y_scale(expected[1]),
      line_axes.x_scale(expected[2]),
      line_axes.y_scale(expected[3]),
    ].map((value) => expect.closeTo(value, 8))

  // Expected [x1, y1, x2, y2] in data coords. Diagonal endpoints must stay paired: each
  // must satisfy y = slope·x + intercept, spans recompute the other coordinate instead of
  // clamping one independently
  test.each([
    [{ type: `horizontal`, y: 50 }, [0, 50, 100, 50]],
    [{ type: `horizontal`, y: 50, x_span: [20, 80] }, [20, 50, 80, 50]],
    [{ type: `vertical`, x: 50 }, [50, 0, 50, 100]],
    [{ type: `vertical`, x: 50, y_span: [10, 90] }, [50, 10, 50, 90]],
    [{ type: `diagonal`, slope: 0, intercept: 50 }, [0, 50, 100, 50]],
    [{ type: `diagonal`, slope: -1, intercept: 100, x_span: [20, 80] }, [20, 80, 80, 20]],
    [{ type: `diagonal`, slope: -1, intercept: 100 }, [0, 100, 100, 0]],
    [{ type: `diagonal`, slope: 1, intercept: 0, x_span: [20, 80] }, [20, 20, 80, 80]],
    [{ type: `diagonal`, slope: 1, intercept: 0, y_span: [30, 70] }, [30, 30, 70, 70]],
    [
      { type: `segment`, coord_mode: `relative`, p1: [0.1, 0], p2: [0.5, 1] },
      [10, 0, 50, 100],
    ],
    [
      { type: `line`, coord_mode: `relative`, p1: [0.5, 0.2], p2: [0.5, 0.4] },
      [50, 0, 50, 100],
    ],
  ] as const)(`%o resolves expected endpoints`, (line, expected) => {
    expect(resolve_line_endpoints(line as RefLine, line_axes)).toStrictEqual(
      scaled_endpoints(expected),
    )
  })

  // a horizontal shaft from x = 20 to 80 (46 to 154 px at y = 100), heads 8 px long at 1 px width
  test.each([
    [`end`, [20, 80], [46, 100, 147.6, 100], `M154,100L146,103.2L146,96.8Z`],
    [`start`, [20, 80], [52.4, 100, 154, 100], `M46,100L54,103.2L54,96.8Z`],
    [
      `both`,
      [20, 80],
      [52.4, 100, 147.6, 100],
      `M46,100L54,103.2L54,96.8ZM154,100L146,103.2L146,96.8Z`,
    ],
    [`end`, [20, 180], [46, 100, 190, 100], ``], // its tip is off the plot
  ] as const)(`arrow %s of segment x = %j`, (arrow, [from, to], shaft, heads) => {
    const line = { type: `segment`, p1: [from, 50], p2: [to, 50], arrow } as RefLine
    const endpoints = resolve_line_endpoints(line, line_axes)
    if (!endpoints) throw new Error(`segment is off the plot`)
    const drawn = segment_arrow(line, line_axes, endpoints, 1)
    const numbers = (path = ``) => (path.match(/-?[\d.]+/g) ?? []).map(Number)
    expect(drawn?.shaft.map((px) => Number(px.toFixed(6)))).toStrictEqual(shaft)
    expect(numbers(drawn?.heads).map((px) => Number(px.toFixed(6)))).toStrictEqual(
      numbers(heads),
    )
    expect(
      segment_arrow({ ...line, arrow: undefined } as RefLine, line_axes, endpoints, 1),
    ).toBeNull()
  })

  // Every drawn point must satisfy y = slope * x + intercept, and the straight piece between two
  // must not stray from it visibly. Power laws on log-log and linear axes stay plain lines
  test.each([
    [`linear`, `linear`, 1, 5, false],
    [`log`, `log`, 2, 0, false],
    [`log`, `log`, 1, 5, true],
    [`log`, `linear`, 1, 0, true],
    [`linear`, `log`, 1, 5, true],
  ] as const)(
    `diagonal on %s x and %s y with slope %d, intercept %d`,
    (x_type, y_type, slope, intercept, bent) => {
      const bounds = { x_min: 0.01, x_max: 100, y_min: 0.01, y_max: 100 }
      const [x_scale, y_scale] = [
        create_scale(x_type, [0.01, 100], [0, 400]),
        create_scale(y_type, [0.01, 100], [300, 0]),
      ]
      const line: RefLine = { type: `diagonal`, slope, intercept }
      const path = diagonal_curve(line, { ...bounds, x_scale, y_scale })
      expect(path !== null).toBe(bent)
      if (!path) return
      const points = path
        .slice(1)
        .split(`L`)
        .map((point) => point.split(`,`).map(Number))
      for (const [idx, [px_x, px_y]] of points.entries()) {
        const [prev_x, prev_y] = points[Math.max(0, idx - 1)]
        expect(Math.hypot(px_x - prev_x, px_y - prev_y)).toBeLessThanOrEqual(4)
        const on_line = (pos: number) => y_scale(slope * x_scale.invert(pos) + intercept)
        expect(px_y).toBeCloseTo(on_line(px_x), 6)
      }
    },
  )

  // Liang-Barsky segment clipping: preserves angle by computing true intersections
  test.each<[string, Vec2, Vec2, number[]]>([
    [`inside bounds`, [10, 10], [90, 90], [10, 10, 90, 90]],
    [`horizontal crossing x bounds`, [-50, 50], [150, 50], [0, 50, 100, 50]],
    [`diagonal crossing x bound, angle kept`, [-10, 0], [50, 100], [0, 50 / 3, 50, 100]],
    [`diagonal crossing all 4 bounds`, [-50, -50], [150, 150], [0, 0, 100, 100]],
    [`crossing only y bounds`, [25, -25], [75, 125], [25 + 25 / 3, 0, 25 + 125 / 3, 100]],
  ])(`segment clipping: %s`, (_desc, point_1, point_2, expected) => {
    expect(
      resolve_line_endpoints({ type: `segment`, p1: point_1, p2: point_2 }, line_axes),
    ).toStrictEqual(scaled_endpoints(expected))
  })

  test.each([
    // 45° line clipped to [20,80] x [30,70]; y_span is tighter so dominates
    { x_span: [20, 80], y_span: [30, 70], expected: [30, 30, 70, 70] },
    // spans wider than the plot never extend the clip rect past the visible bounds
    { x_span: [-500, 500], y_span: [null, 1000], expected: [0, 0, 100, 100] },
  ] as const)(
    `segment with x_span $x_span and y_span $y_span`,
    ({ x_span, y_span, expected }) => {
      const line: RefLine = {
        type: `segment`,
        p1: [-10, -10],
        p2: [110, 110],
        x_span: [...x_span],
        y_span: [...y_span],
      }
      expect(resolve_line_endpoints(line, line_axes)).toStrictEqual(
        scaled_endpoints([...expected]),
      )
    },
  )

  test.each([
    { type: `horizontal`, y: 150 },
    { type: `diagonal`, slope: 0, intercept: 150 },
    { type: `diagonal`, slope: 1, intercept: 200 },
    { type: `diagonal`, slope: 1, intercept: -200 },
    { type: `diagonal`, slope: -1, intercept: 300 },
    { type: `diagonal`, slope: -1, intercept: -200 },
    { type: `line`, p1: [0, 200], p2: [100, 300] },
    { type: `line`, p1: [0, -200], p2: [100, -100] },
    { type: `line`, p1: [150, 0], p2: [150, 100] },
    { type: `line`, p1: [-50, 0], p2: [-50, 100] },
    { type: `segment`, p1: [150, 150], p2: [200, 200] },
    { type: `segment`, p1: [-50, -50], p2: [-10, -10] },
    { type: `segment`, p1: [150, 50], p2: [200, 50] },
    { type: `segment`, p1: [50, 150], p2: [50, 200] },
    // spans entirely outside the visible range
    { type: `horizontal`, y: 50, x_span: [200, 300] },
    { type: `vertical`, x: 50, y_span: [-300, -200] },
  ] as RefLine[])(`%o returns null`, (line) => {
    expect(resolve_line_endpoints(line, line_axes)).toBeNull()
  })

  // Lines are straight in pixel space, so on nonlinear axes they must be extended, clipped
  // and interpolated there: data-space math bends them away from their defining points
  describe(`nonlinear axes`, () => {
    const log_axes = (x_domain: Vec2, y_domain: Vec2, x_log = true, y_log = false) => {
      const x_scale = create_scale(x_log ? `log` : `linear`, x_domain, [0, 400])
      const y_scale = create_scale(y_log ? `log` : `linear`, y_domain, [300, 0])
      return {
        x_min: x_domain[0],
        x_max: x_domain[1],
        y_min: y_domain[0],
        y_max: y_domain[1],
        x_scale,
        y_scale,
      }
    }
    // Pixel distance from (px_x, px_y) to the line through the drawn endpoints
    const dist_to_line = ([x1, y1, x2, y2]: number[], px_x: number, px_y: number) =>
      Math.abs((x2 - x1) * (y1 - px_y) - (x1 - px_x) * (y2 - y1)) /
      Math.hypot(x2 - x1, y2 - y1)

    test(`line on log x passes through both defining points`, () => {
      const axes_log = log_axes([1, 100], [0, 20])
      const endpoints = resolve_line_endpoints(
        { type: `line`, p1: [1, 1], p2: [10, 2] },
        axes_log,
      )
      if (!endpoints) throw new Error(`line not visible`)
      for (const [px_x, px_y] of [
        [1, 1],
        [10, 2],
      ]) {
        const dist = dist_to_line(endpoints, axes_log.x_scale(px_x), axes_log.y_scale(px_y))
        expect(dist).toBeLessThan(1e-9)
      }
    })

    test(`segment on log x keeps its shape when zoomed`, () => {
      const segment: RefLine = { type: `segment`, p1: [1, 0], p2: [100, 10] }
      // full view: the segment crosses x=10 at y=5 (halfway in log space)
      const zoomed = log_axes([1, 10], [0, 20])
      const endpoints = resolve_line_endpoints(segment, zoomed)
      if (!endpoints) throw new Error(`segment not visible`)
      expect(endpoints[2]).toBeCloseTo(zoomed.x_scale(10), 9)
      expect(endpoints[3]).toBeCloseTo(zoomed.y_scale(5), 9)
    })

    test.each([
      [`horizontal`, { type: `horizontal`, y: 0.5, coord_mode: `relative` }, 1, 150],
      [`vertical`, { type: `vertical`, x: 0.25, coord_mode: `relative` }, 0, 100],
    ] as const)(
      `relative %s line interpolates in pixel space`,
      (_desc, line, coord_idx, expected_px) => {
        const endpoints = resolve_line_endpoints(
          line,
          log_axes([1, 1000], [1, 100], true, true),
        )
        expect(endpoints?.[coord_idx]).toBeCloseTo(expected_px, 9)
      },
    )
  })
})

describe(`compute_annotation_position`, () => {
  // Horizontal line: (0, 100) -> (200, 100)
  test.each([
    [`start`, 4, `start`],
    [`center`, 100, `middle`],
    [`end`, 196, `end`],
  ] as const)(`position %s on horizontal line`, (position, expected_x, expected_anchor) => {
    const pos = compute_annotation_position(0, 100, 200, 100, { position, side: `above` })
    expect([pos.x, pos.text_anchor]).toStrictEqual([expected_x, expected_anchor])
  })

  test.each([
    [`above`, 50, 46, `middle`],
    [`below`, 50, 54, `middle`],
    [`left`, 46, 50, `end`],
    [`right`, 54, 50, `start`],
  ] as const)(`text %s of a single point`, (side, x, y, text_anchor) => {
    const at = compute_annotation_position(50, 50, 50, 50, { side, gap: 4, rotate: true })
    expect(at).toMatchObject({ x, y, text_anchor, rotation: undefined })
  })

  test(`offset is applied`, () => {
    const pos = compute_annotation_position(0, 100, 200, 100, {
      position: `center`,
      offset: { x: 10, y: -5 },
    })
    expect(pos.x).toBe(110)
    expect(pos.y).toBe(87) // 100 + (-8 perp) + (-5 offset)
  })

  test(`rotation calculated for diagonal line`, () => {
    const pos = compute_annotation_position(0, 0, 100, 100, {
      position: `center`,
      rotate: true,
    })
    expect(pos.rotation).toBeCloseTo(45, 0)
  })

  // Both vertical directions are regression coverage: bottom-to-top used to invert left/right.
  // oxfmt-ignore
  test.each([
    [`top-to-bottom vertical`, `left`, [100, 0, 100, 200], 90, 100, `end`],
    [`top-to-bottom vertical`, `right`, [100, 0, 100, 200], 110, 100, `start`],
    [`bottom-to-top vertical`, `left`, [100, 200, 100, 0], 90, 100, `end`],
    [`bottom-to-top vertical`, `right`, [100, 200, 100, 0], 110, 100, `start`],
    [`diagonal`, `left`, [0, 0, 100, 100], 50 - 10 / Math.SQRT2, 50 + 10 / Math.SQRT2, `end`],
    [`diagonal`, `right`, [0, 0, 100, 100], 50 + 10 / Math.SQRT2, 50 - 10 / Math.SQRT2, `start`],
    [`horizontal`, `left`, [0, 100, 200, 100], 100, 110, `end`],
    [`horizontal`, `right`, [0, 100, 200, 100], 100, 90, `start`],
  ] as const)(
    `%s: %s side offset`,
    (_name, side, line_endpoints, expected_x, expected_y, expected_anchor) => {
      const [start_x, start_y, end_x, end_y] = line_endpoints
      const options = { position: `center`, side, gap: 10 } as const
      const pos = compute_annotation_position(start_x, start_y, end_x, end_y, options)
      expect(pos.x).toBeCloseTo(expected_x, 5)
      expect(pos.y).toBeCloseTo(expected_y, 5)
      expect(pos.text_anchor).toBe(expected_anchor)
    },
  )
})

describe(`reference annotation candidates`, () => {
  const endpoints: [number, number, number, number] = [0, 100, 200, 100]
  const [line] = estimate_reference_annotation_metrics({ text: `Label` }).lines
  const metrics = {
    text_width: 40,
    font_size: 12,
    text_ascent: 9,
    text_descent: 3,
    padding: 2,
    line_height: 14,
    lines: [line],
  }
  beforeEach(clear_text_metrics_cache)
  test(`uses measured glyph width and ascent for annotation footprints`, () => {
    mock_canvas_context({
      measureText: () => ({
        width: 37,
        actualBoundingBoxAscent: 9,
        actualBoundingBoxDescent: 3,
      }),
    })
    const measured = estimate_reference_annotation_metrics({ text: `Wiii`, padding: 3 })
    const candidate = create_reference_annotation_candidates(
      endpoints,
      { text: `Wiii`, padding: 3 },
      measured,
    )[0]
    expect(measured).toMatchObject({ text_width: 37, text_ascent: 9, text_descent: 3 })
    expect([candidate.rect.width, candidate.rect.height]).toStrictEqual([43, 18])
    const { lines } = estimate_reference_annotation_metrics({ text: `Wiii\nr<sub>core</sub>` })
    expect(lines.map(({ segments }) => segments)).toStrictEqual([
      [{ text: `Wiii`, shift: undefined }],
      [
        { text: `r`, shift: undefined },
        { text: `core`, shift: `sub` },
      ],
    ])
  })

  test(`measures sub- and superscripts at the smaller size they are drawn in`, () => {
    const context = mock_canvas_context()
    const measureText = (text: string) => ({
      width: text.length * Number(/[\d.]+(?=px)/.exec(context.font)?.[0]),
    })
    Object.assign(context, { measureText })
    const width_of = (text: string) =>
      estimate_reference_annotation_metrics({ text, font_size: `20px` }).text_width
    for (const tag of [`sub`, `sup`])
      expect(width_of(`rcore`) / width_of(`r<${tag}>core</${tag}>`)).toBeCloseTo(5 / 4, 12)
  })

  test(`resolves relative em font-size before measuring annotation text`, () => {
    const context = mock_canvas_context({
      measureText: () => ({
        width: 20,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
      }),
    })
    vi.spyOn(window, `getComputedStyle`).mockReturnValue({
      fontFamily: `serif`,
      fontSize: `20px`,
      fontStyle: `normal`,
      fontVariant: `normal`,
      fontWeight: `400`,
      fontStretch: `normal`,
      lineHeight: `24px`,
    } as CSSStyleDeclaration)
    const measured = estimate_reference_annotation_metrics({ text: `Em`, font_size: `1.5em` })
    expect(measured.font_size).toBe(30)
    expect(context.font).toContain(`30px`)
  })

  test.each([
    [`above`, `auto`, `middle`, 100 - 9 - 2, 2],
    [`below`, `hanging`, `middle`, 100 - 2, 0],
    [`left`, `middle`, `end`, 100 - (9 + 3) / 2 - 2, 1],
    [`right`, `middle`, `start`, 100 - (9 + 3) / 2 - 2, 1],
  ] as const)(
    `baseline rectangle for %s starts from dominant baseline geometry`,
    (side, dominant_baseline, text_anchor, expected_y, lines_above) => {
      const anchor = { x: 100, y: 100, text_anchor, dominant_baseline }
      const rect = reference_annotation_text_rect(anchor, metrics)
      expect(rect.y).toBeCloseTo(expected_y, 10)
      expect([rect.width, rect.height]).toStrictEqual([40 + 2 * 2, 9 + 3 + 2 * 2])
      // two more lines stand on, hang from or straddle the anchor
      const lines = [line, line, line]
      const block = reference_annotation_text_rect(anchor, { ...metrics, lines })
      expect(block.y).toBeCloseTo(expected_y - 14 * lines_above, 10)
      expect(block.height).toBe(rect.height + 2 * 14)
      const candidate = create_reference_annotation_candidates(
        endpoints,
        { text: `Label`, side, position: `center`, gap: 0 },
        metrics,
      )[0]
      expect(candidate.dominant_baseline).toBe(dominant_baseline)
      expect(candidate.rect.y).toBeCloseTo(
        reference_annotation_text_rect(candidate, metrics).y,
        10,
      )
    },
  )

  test(`moves an automatic annotation away from a colliding obstacle`, () => {
    const candidates = create_reference_annotation_candidates(endpoints, { text: `Threshold` })
    const [preferred] = candidates
    const candidate = place_reference_annotation({
      item: {
        id: `auto`,
        kind: `reference-annotation`,
        footprint: { width: preferred.rect.width, height: preferred.rect.height },
        candidates,
      },
      obstacles: [{ x: preferred.x, y: preferred.y }],
      exclusion_rects: [],
    })
    expect(candidate.side).toBe(`below`)
    expect(candidate.rect).not.toStrictEqual(preferred.rect)
  })

  test.each([
    [`keeps exclusions costlier than dense obstacles`, [0, 100], true],
    [`prefers fewer obstacle collisions`, [100, 50], false],
  ] as const)(`%s`, (_name, obstacle_counts, exclude_first) => {
    const [first_candidate, second_candidate] = create_reference_annotation_candidates(
      endpoints,
      { text: `Dense obstacles` },
    )
    const points_in = (rect: typeof first_candidate.rect, count: number) =>
      Array.from({ length: count }, () => ({
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
      }))
    const candidate = place_reference_annotation({
      item: {
        id: `dense-obstacle-order`,
        kind: `reference-annotation`,
        footprint: { width: 10, height: 10 },
        candidates: [first_candidate, second_candidate],
      },
      obstacles: [
        ...points_in(first_candidate.rect, obstacle_counts[0]),
        ...points_in(second_candidate.rect, obstacle_counts[1]),
      ],
      exclusion_rects: exclude_first ? [first_candidate.rect] : [],
    })
    expect(candidate).toBe(second_candidate)
  })

  test(`a label leaves a clipped spot for one inside the canvas, even onto data`, () => {
    const candidates = create_reference_annotation_candidates([195, 190, 195, 10], {
      text: `mean + std = 0.30`,
    })
    const bounds = { x: 0, y: 0, width: 200, height: 200 }
    const fitting = candidates.filter(({ rect }) => rect_within_rect(rect, bounds))
    expect(fitting).not.toContain(candidates[0])
    const candidate = place_reference_annotation({
      item: {
        id: `edge`,
        kind: `reference-annotation`,
        footprint: { width: 10, height: 10 },
        candidates,
      },
      obstacles: fitting.map(({ rect }) => ({
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
      })),
      bounds,
    })
    expect(fitting).toContain(candidate)
  })

  test.each([
    [`position`, { position: `start` }],
    [`side`, { side: `left` }],
  ] as const)(
    `an explicit %s pins the annotation to a single candidate`,
    (_key, placement) => {
      const candidates = create_reference_annotation_candidates(endpoints, {
        text: `Pinned`,
        ...placement,
      })
      expect(candidates).toHaveLength(1)
      expect(candidates[0]).toMatchObject({ position: `end`, side: `above`, ...placement })
    },
  )

  test(`builds deterministic rotated candidates across positions and sides`, () => {
    const diagonal_endpoints: [number, number, number, number] = [0, 0, 100, 100]
    const candidates = create_reference_annotation_candidates(diagonal_endpoints, {
      text: `Diagonal`,
      rotate: true,
    })
    expect(candidates).toHaveLength(12)
    const candidate_names = [`end`, `center`, `start`].flatMap((position) =>
      [`above`, `below`, `right`, `left`].map((side) => `${position}-${side}`),
    )
    expect(candidates.map(({ position, side }) => `${position}-${side}`)).toStrictEqual(
      candidate_names,
    )
    expect(candidates.every(({ rotation }) => rotation === 45)).toBe(true)
    expect(candidates[0].rect.height).toBeGreaterThan(20)
  })
})

describe(`index_ref_lines`, () => {
  test.each([[undefined], [[]]])(`returns empty array for %j input`, (input) => {
    expect(index_ref_lines(input as RefLine[] | undefined)).toStrictEqual([])
  })

  test.each([
    {
      // idx (handlers' line_idx) indexes the caller's array: hiding earlier lines can't shift it
      desc: `filters invisible lines keeping their original index`,
      lines: [
        { type: `horizontal`, y: 10, visible: false },
        { type: `vertical`, x: 20 },
        { type: `horizontal`, y: 30, visible: false },
      ] satisfies RefLine[],
      expected: [{ type: `vertical`, idx: 1 }],
    },
    {
      // `idx` is the keyed-each key, so lines sharing a public `id` must still get distinct keys
      desc: `keeps distinct idx for duplicate public ids`,
      lines: [
        { type: `horizontal`, y: 1, id: `dup` },
        { type: `horizontal`, y: 2, id: `dup` },
      ] satisfies RefLine[],
      expected: [
        { id: `dup`, y: 1, idx: 0 },
        { id: `dup`, y: 2, idx: 1 },
      ],
    },
  ])(`$desc`, ({ lines, expected }) => {
    const result = index_ref_lines(lines)
    // array toMatchObject checks length too
    expect(result).toMatchObject(expected)
    expect(new Set(result.map((line) => line.idx)).size).toBe(result.length)
  })
})
