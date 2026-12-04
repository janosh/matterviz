import type { Vec2 } from '#lib/math.ts'
import type { Pt } from '#lib/plot/core/fill-utils.ts'
import {
  compute_fill_segments,
  convert_error_band_to_fill_region,
  generate_fill_path,
  is_fill_gradient,
  monotone_interpolate,
  resolve_boundary_points,
  resolve_fill_binding,
  resolve_series_ref,
} from '#lib/plot/core/fill-utils.ts'
import type {
  DataSeries,
  ErrorBand,
  FillBoundary,
  FillCurveType,
  FillGradient,
  FillRegion,
  LineCurve,
} from '#lib/plot/core/types.ts'
import { curveMonotoneX, line } from 'd3-shape'
import { describe, expect, it } from 'vite-plus/test'

const make_point = (x_value: number, y_value: number): Pt => ({ x: x_value, y: y_value })
const zip_points = (x_values: number[], y_values: number[]): Pt[] =>
  x_values.map((coord_x, idx) => make_point(coord_x, y_values[idx]))
const series_ref = (series_idx: number) => ({ type: `series` as const, series_idx })

// Reproduce the exact generator Line.svelte uses for series lines
const series_line = (pts: readonly Pt[]): string =>
  line<Pt>()
    .x((point) => point.x)
    .y((point) => point.y)
    .curve(curveMonotoneX)(pts as Pt[]) ?? ``

const domains = { x_domain: [0, 20] as Vec2, y_domain: [0, 100] as Vec2 }

// trace a fill region to its SVG path and report whether it contains a cubic Bézier (spline `C`)
const fill_path_is_cubic = (region: FillRegion, fill_series: DataSeries[]): boolean => {
  const [segment] = compute_fill_segments(region, fill_series, domains)
  expect(segment).toBeDefined()
  return generate_fill_path(
    segment.upper,
    segment.lower,
    segment.upper_curve,
    segment.lower_curve,
  ).includes(`C`)
}

describe(`monotone_interpolate`, () => {
  // oxfmt-ignore
  it.each([
    [`returns exact y at knots`, [0, 10, 20, 30], [0, 30, 15, 40], [[0, 0], [10, 30], [20, 15], [30, 40]]],
    [`clamps to endpoints outside the domain`, [0, 10], [5, 25], [[-5, 5], [15, 25]]],
    [`is linear for collinear points`, [0, 10, 20], [0, 10, 20], [[5, 5], [17, 17]]],
  ])(`%s`, (_desc, x_values, y_values, queries) => {
    for (const [query_x, expected] of queries) {
      expect(monotone_interpolate(x_values, y_values, query_x)).toBeCloseTo(expected, 9)
    }
  })

  it(`stays within neighboring knot bounds (monotonicity)`, () => {
    const x_values = [0, 10, 20, 30]
    const y_values = [0, 5, 100, 105] // monotone increasing
    const mid = monotone_interpolate(x_values, y_values, 15)
    expect(mid).toBeGreaterThanOrEqual(5)
    expect(mid).toBeLessThanOrEqual(100)
  })

  // Pin the hand-rolled cubic to d3's actual curveMonotoneX output at a non-knot x. monotone_interpolate
  // re-implements d3 internals, so this guards against drift if d3 changes or the reimpl regresses.
  it(`matches d3 curveMonotoneX between knots`, () => {
    const x_values = [0, 10, 20, 30]
    const y_values = [0, 30, 15, 40]
    const pts = x_values.map((coord_x, idx) => make_point(coord_x, y_values[idx]))
    // d3 path: "M x0,y0 C c1x,c1y c2x,c2y x1,y1 C ..." — parse the first cubic segment
    const matches = series_line(pts).match(/-?\d+\.?\d*(?:e-?\d+)?/g) ?? []
    expect(matches.length).toBeGreaterThanOrEqual(8) // guards the 8-part destructure below
    const [coord_x_0, coord_y_0, c1x, c1y, c2x, c2y, coord_x_1, coord_y_1] =
      matches.map(Number)
    // d3 places monotoneX x-control points at the 1/3 marks, which makes x linear in the bezier
    // param. d3 rounds path coords to 3 decimals, so compare to 2 (still catches algorithmic drift).
    expect(c1x).toBeCloseTo(coord_x_0 + (coord_x_1 - coord_x_0) / 3, 2)
    expect(c2x).toBeCloseTo(coord_x_1 - (coord_x_1 - coord_x_0) / 3, 2)
    for (const coord_x of [2.5, 5, 7.5]) {
      const frac = (coord_x - coord_x_0) / (coord_x_1 - coord_x_0)
      const mean = 1 - frac
      const d3_y =
        mean ** 3 * coord_y_0 +
        3 * mean ** 2 * frac * c1y +
        3 * mean * frac ** 2 * c2y +
        frac ** 3 * coord_y_1
      expect(monotone_interpolate(x_values, y_values, coord_x)).toBeCloseTo(d3_y, 2)
    }
  })
})

describe(`resolve_series_ref`, () => {
  const mock_series: DataSeries[] = [
    { x: [1, 2, 3], y: [10, 20, 30], id: `series-a` },
    { x: [1, 2, 3], y: [5, 15, 25], id: `series-b` },
    { x: [1, 2, 3], y: [100, 200, 300] },
    null as unknown as DataSeries, // null entries hold their index and match no id
  ]

  it.each([
    [`by index`, series_ref(1), `series-b`],
    [`by string id`, { type: `series` as const, series_id: `series-a` }, `series-a`],
  ])(`resolves series %s`, (_, ref, expected_id) => {
    expect(resolve_series_ref(ref, mock_series)?.id).toBe(expected_id)
  })

  it.each([
    [`invalid index`, series_ref(99)],
    [`non-existent id`, { type: `series` as const, series_id: `non-existent` }],
    [`negative index`, series_ref(-1)],
  ])(`returns null for %s`, (_, ref) => {
    expect(resolve_series_ref(ref, mock_series)).toBeNull()
  })
})

describe(`resolve_boundary_points`, () => {
  const series: DataSeries[] = [{ x: [0, 10, 20], y: [10, 20, 30], id: `test` }]
  const companion = [0, 20]

  it(`resolves a series boundary to its native points with monotoneX`, () => {
    const result = resolve_boundary_points(series_ref(0), series, domains)
    expect(result?.curve).toBe(`monotoneX`)
    expect(result?.points).toEqual([make_point(0, 10), make_point(10, 20), make_point(20, 30)])
  })

  it.each([
    [
      series_ref(0),
      [{ id: `fill`, x: [0, 1], y: [2] }],
      `Series "fill": aligned arrays must have equal lengths, got x=2, y=1`,
    ],
    [
      { type: `data`, x: [0, 10], values: [1] },
      series,
      `Fill boundary: aligned arrays must have equal lengths, got x=2, values=1`,
    ],
    // untyped (Python/JSON) callers can send a typo, which used to render monotoneX silently
    [
      series_ref(0),
      [{ x: [0, 1], y: [0, 1], line_style: { curve: `cubic` } }] as unknown as DataSeries[],
      `Unknown line curve "cubic"`,
    ],
  ] as const)(`rejects invalid boundary %#`, (boundary, input_series, message) => {
    expect(() => resolve_boundary_points(boundary, input_series, domains)).toThrow(message)
  })

  // a series fill edge inherits the series' line_style.curve so it matches the rendered line
  it.each([
    [undefined, `monotoneX`], // no curve -> default
    [null, `monotoneX`], // Python None via JSON -> default
    [`monotone`, `monotoneX`], // renamed key (not caught by the undefined default)
    [`linear`, `linear`],
    [`natural`, `natural`],
    [`step`, `step`],
    [`basis`, `basis`],
    [`catmull-rom`, `catmullRom`],
  ] as const)(`series fill edge maps line curve %s -> %s`, (line_curve, expected) => {
    const curved_series: DataSeries[] = [
      { x: [0, 10, 20], y: [10, 20, 30], line_style: { curve: line_curve as LineCurve } },
    ]
    const result = resolve_boundary_points(series_ref(0), curved_series, domains)
    expect(result?.curve).toBe(expected)
  })

  // The series curve survives segment/path generation for both fills and error bands.
  it.each([
    [undefined, true], // default monotone -> cubic fill edge
    [`linear`, false], // straight segments -> no cubic
  ] as const)(`fill and error-band paths inherit line curve %s`, (line_curve, has_cubic) => {
    const curved_series: DataSeries[] = [
      { x: [0, 10, 20], y: [10, 20, 15], line_style: line_curve ? { curve: line_curve } : {} },
    ]
    const band = convert_error_band_to_fill_region(
      { series: series_ref(0), error: 2 },
      curved_series,
    )
    if (!band) throw new Error(`expected an error-band fill region`)
    for (const region of [band, { upper: series_ref(0), lower: 0 }])
      expect(fill_path_is_cubic(region, curved_series)).toBe(has_cubic)
  })

  it.each([
    [`number shorthand`, 42, 42],
    [`constant`, { type: `constant`, value: 50 }, 50],
    [`axis`, { type: `axis`, axis: `y`, value: 7 }, 7],
  ])(`resolves %s to a flat linear edge spanning the companion x`, (_, boundary, coord_y) => {
    const result = resolve_boundary_points(
      boundary as FillBoundary,
      series,
      domains,
      companion,
    )
    expect(result?.curve).toBe(`linear`)
    expect(result?.points).toEqual([make_point(0, coord_y), make_point(20, coord_y)])
    // without one it spans the x domain in ascending order, even a reversed one (XPS, NMR)
    const reversed = { ...domains, x_domain: [20, 0] as Vec2 }
    const unpaired = resolve_boundary_points(boundary as FillBoundary, series, reversed)
    expect(unpaired?.points).toEqual(result?.points)
  })

  it(`samples a function boundary across the span`, () => {
    const result = resolve_boundary_points(
      { type: `function`, fn: (coord) => coord * 5 },
      series,
      domains,
      companion,
    )
    expect(result?.curve).toBe(`monotoneX`)
    expect(result?.points[0]).toEqual(make_point(0, 0))
    expect(result?.points.at(-1)).toEqual(make_point(20, 100))
  })

  // data with explicit x resolves natively; without x it spreads along the companion x
  // positions (index-aligned at equal length, exactly) or the x domain, never stacking values
  // on one x. 23 knots at 1.1 spacing: dividing before multiplying put value 15 at 16.4999…
  const knots_23 = Array.from({ length: 23 }, (_, idx) => idx * 1.1)
  it.each<[FillBoundary, number[] | undefined, number[]]>([
    [{ type: `data`, x: [0, 10, 20], values: [1, 2, 3] }, undefined, [0, 10, 20]],
    [{ type: `data`, values: [1, 2, 3] }, [0, 5, 10], [0, 5, 10]],
    [{ type: `data`, values: knots_23.map((_, idx) => idx + 1) }, knots_23, knots_23],
    [{ type: `data`, values: [1, 2, 3, 4, 5] }, undefined, [0, 5, 10, 15, 20]],
    [{ type: `data`, values: [1, 2, 3] }, [0, 3, 6, 9], [0, 4.5, 9]],
    [{ type: `data`, values: [1, 2, 3, 4] }, [0, 6, 12], [0, 4, 8, 12]],
  ])(`resolves data boundary %j`, (boundary, companion_x, expected_x) => {
    const result = resolve_boundary_points(boundary, series, domains, companion_x)
    expect(result?.points).toEqual(expected_x.map((coord, idx) => make_point(coord, idx + 1)))
  })

  // index alignment follows the series' raw x: its sorted finite points drop the NaN-y gap,
  // which spread 4 values over 3 x positions and shifted every value after the gap
  it(`aligns data without x to a gapped series by index`, () => {
    const gapped: DataSeries[] = [{ x: [0, 10, 20, 30], y: [10, NaN, 30, 40] }]
    const values = [1, 2, 3, 4]
    const region = { upper: series_ref(0), lower: { type: `data`, values } } as const
    const [segment] = compute_fill_segments(region, gapped, domains)
    expect(segment.lower).toEqual(zip_points([0, 10, 20, 30], values))
  })

  it(`returns null for an unresolvable series reference`, () => {
    expect(resolve_boundary_points(series_ref(99), series, domains)).toBeNull()
  })
})

describe(`compute_fill_segments`, () => {
  const series: DataSeries[] = [
    { x: [0, 10, 20], y: [10, 12, 11], id: `lower` },
    { x: [0, 10, 20], y: [30, 35, 33], id: `upper` },
  ]

  it(`traces both edges through the series' own points (single segment)`, () => {
    const segments = compute_fill_segments(
      { upper: series_ref(1), lower: series_ref(0) },
      series,
      domains,
    )
    expect(segments).toMatchObject([
      {
        upper: zip_points([0, 10, 20], [30, 35, 33]),
        lower: zip_points([0, 10, 20], [10, 12, 11]),
        upper_curve: `monotoneX`,
      },
    ])
  })

  it(`clips to the x-overlap and region.x_range with on-curve endpoints`, () => {
    const segments = compute_fill_segments(
      { upper: series_ref(1), lower: series_ref(0), x_range: [5, 15] },
      series,
      domains,
    )
    expect(segments).toHaveLength(1)
    expect(segments[0].upper[0].x).toBe(5)
    expect(segments[0].upper.at(-1)?.x).toBe(15)
  })

  it.each([false, true])(
    `clips duplicate knots without including interval endpoints twice (%s)`,
    (reverse) => {
      const knot_x = [0, 1, 1, 2, 3]
      if (reverse) knot_x.reverse()
      const sampled_x: number[] = []
      const [segment] = compute_fill_segments(
        {
          upper: { type: `data`, x: knot_x, values: knot_x.map((coord_x) => coord_x + 1) },
          lower: 0,
          x_range: [1, 2],
          where: (coord_x) => {
            sampled_x.push(coord_x)
            return true
          },
        },
        [],
        domains,
      )
      expect(segment.upper).toEqual([make_point(1, 2), make_point(2, 3)])
      expect(segment.lower).toEqual([make_point(1, 0), make_point(2, 0)])
      expect(sampled_x).toEqual([1, 2])
    },
  )

  // oxfmt-ignore
  it.each<[Vec2 | undefined, Vec2[]]>([
    [undefined, [[0, 0.5], [1.5, 2.5], [3.5, 4]]],
    [[1, 3], [[1.5, 2.5]]],
  ])(`splits where-condition intervals within range %j`, (x_range, expected) => {
    // lower rises above upper only in the middle, so the fill is split
    const cross_series: DataSeries[] = [
      { x: [0, 1, 2, 3, 4], y: [0, 0, 0, 0, 0], id: `lo` },
      { x: [0, 1, 2, 3, 4], y: [1, -1, 1, -1, 1], id: `up` },
    ]
    const segments = compute_fill_segments(
      {
        upper: series_ref(1),
        lower: series_ref(0),
        curve: `linear`,
        x_range,
        where: (_unused_coord_x, y_up, y_lo) => y_up > y_lo,
      },
      cross_series,
      { x_domain: [0, 4], y_domain: [-2, 2] },
    )
    expect(segments).toHaveLength(expected.length)
    for (const [idx, segment] of segments.entries()) {
      // The 24-step crossing search resolves these unit intervals within 2^-24.
      expect(segment.upper[0].x).toBeCloseTo(expected[idx][0], 6)
      expect(segment.upper.at(-1)?.x).toBeCloseTo(expected[idx][1], 6)
    }
  })

  it.each([
    [`stepBefore`, 0],
    [`step`, 5],
    [`stepAfter`, 10],
  ] as const)(`starts a conditional %s fill at its jump`, (curve, start) => {
    const [segment] = compute_fill_segments(
      {
        lower: 1,
        upper: { type: `data`, x: [0, 10, 20], values: [0, 2, 2] },
        curve,
        where: (_x, upper_y, lower_y) => upper_y > lower_y,
      },
      [],
      domains,
    )
    expect([segment.upper[0].x, segment.upper.at(-1)?.x]).toEqual([start, 20])
  })

  it(`finds a conditional crossing on the monotone curve`, () => {
    const xs = [0, 1, 2]
    const ys = [0, 2, 0]
    const [segment] = compute_fill_segments(
      {
        upper: { type: `data`, x: xs, values: ys },
        lower: 1,
        where: (_x, upper_y, lower_y) => upper_y > lower_y,
      },
      [],
      domains,
    )
    for (const point of [segment.upper[0], segment.upper.at(-1)]) {
      // The endpoint's slope is at most 3 across a unit-wide, 24-times bisected bracket.
      expect(Math.abs((point?.y ?? Infinity) - 1)).toBeLessThan(3 * 2 ** -24)
    }
  })

  it(`returns no segments when boundaries do not overlap in x`, () => {
    const disjoint: DataSeries[] = [
      { x: [0, 10], y: [0, 0], id: `a` },
      { x: [20, 30], y: [5, 5], id: `b` },
    ]
    const segments = compute_fill_segments(
      { upper: series_ref(1), lower: series_ref(0) },
      disjoint,
      { x_domain: [0, 30], y_domain: [0, 10] },
    )
    expect(segments).toEqual([])
  })

  it.each([
    [`stepAfter`, [5, 15], [30, 35]],
    [`stepBefore`, [5, 10], [35, 35]],
    [`stepBefore`, [10, 15], [35, 33]],
  ] as const)(`clips %s to the held values at %j`, (curve, [start, end], [first, last]) => {
    const segments = compute_fill_segments(
      { upper: series_ref(1), lower: series_ref(0), curve, x_range: [start, end] },
      series,
      domains,
    )
    expect(segments[0].upper_curve).toBe(curve)
    expect(segments[0].upper[0]).toEqual(make_point(start, first))
    expect(segments[0].upper.at(-1)).toEqual(make_point(end, last))
  })
})

describe(`generate_fill_path`, () => {
  const upper: Pt[] = [make_point(0, 10), make_point(50, 5), make_point(100, 8)]
  const lower: Pt[] = [make_point(0, 40), make_point(50, 45), make_point(100, 42)]

  it(`returns empty string when a boundary has fewer than 2 points`, () => {
    expect(generate_fill_path([make_point(0, 0)], lower, `linear`, `linear`)).toBe(``)
    expect(generate_fill_path([], [], `linear`, `linear`)).toBe(``)
  })

  it(`traces the upper series forward and the lower series backward`, () => {
    const path = generate_fill_path(upper, lower, `monotoneX`, `monotoneX`)
    expect(path.startsWith(series_line(upper))).toBe(true)
    const lower_reversed = series_line(lower.toReversed())
    expect(path.endsWith(`${lower_reversed.slice(1)}Z`)).toBe(true)
  })

  it.each([
    [`stepBefore`, `L0,5`],
    [`stepAfter`, `L2,2`],
  ] as const)(
    `keeps the lower %s edge's jump at the same x on the return trace`,
    (curve, corner) => {
      const path = generate_fill_path(
        zip_points([0, 2], [8, 8]),
        zip_points([0, 2], [2, 5]),
        `linear`,
        curve,
      )
      expect(path).toBe(`M0,8L2,8L2,5${corner}L0,2Z`)
    },
  )

  const curve_types = `linear monotoneX monotoneY step stepBefore stepAfter basis cardinal catmullRom natural`
  it.each(curve_types.split(` `) as FillCurveType[])(
    `supports %s curve type`,
    (curve_type) => {
      const path = generate_fill_path(upper, lower, curve_type, curve_type)
      expect(path.length).toBeGreaterThan(0)
      expect(path).toMatch(/^M/)
      expect(path).toMatch(/Z$/)
    },
  )

  // a typo from untyped (Python/JSON) callers used to render monotoneX silently
  it(`throws on an unknown fill curve`, () => {
    const typo = `monotonex` as FillCurveType
    expect(() => generate_fill_path(upper, lower, typo, `linear`)).toThrow(
      `Unknown fill curve "monotonex"`,
    )
  })
})

describe(`resolve_fill_binding`, () => {
  const bound_series: DataSeries[] = [
    { x: [0, 1], y: [0, 1], id: `left` },
    { x: [0, 1], y: [5, 6], id: `right`, y_axis: `y2`, x_axis: `x2` },
    { x: [0, 1], y: [2, 3], id: `hidden`, visible: false },
  ]
  const ref = (series_id: string) => ({ type: `series` as const, series_id })
  // oxfmt-ignore
  it.each([
    [`defaults to x/y`, { upper: 1, lower: 0 }, { x_axis: `x`, y_axis: `y`, series_hidden: false }],
    [`explicit axes without series`, { upper: 1, lower: 0, y_axis: `y2` }, { x_axis: `x`, y_axis: `y2`, series_hidden: false }],
    [`series boundary implies its axes`, { upper: ref(`right`), lower: 0 }, { x_axis: `x2`, y_axis: `y2`, series_hidden: false }],
    [`agreeing explicit axis`, { upper: ref(`right`), lower: 0, y_axis: `y2` }, { x_axis: `x2`, y_axis: `y2`, series_hidden: false }],
    [`hidden series hides the region`, { upper: ref(`hidden`), lower: ref(`left`) }, { x_axis: `x`, y_axis: `y`, series_hidden: true }],
  ] as const)(`%s`, (_desc, region, expected) => {
    expect(resolve_fill_binding(region, bound_series)).toEqual(expected)
  })

  it.each([
    [{ upper: ref(`right`), lower: ref(`left`) }, `spans x_axis values x2 and x`],
    [{ upper: ref(`left`), lower: 0, y_axis: `y2` as const }, `spans y_axis values y2 and y`],
  ])(`rejects regions whose series and axes disagree %#`, (region, message) => {
    expect(() => resolve_fill_binding(region, bound_series)).toThrow(message)
  })

  it(`error bands carry their series' axes and visibility`, () => {
    const band = (series_id: string) =>
      convert_error_band_to_fill_region({ series: ref(series_id), error: 1 }, bound_series)
    expect(band(`right`)).toMatchObject({ x_axis: `x2`, y_axis: `y2`, visible: true })
    expect(band(`hidden`)).toMatchObject({ x_axis: `x`, y_axis: `y`, visible: false })
  })
})

describe(`convert_error_band_to_fill_region`, () => {
  const mock_series: DataSeries[] = [
    { x: [1, 2, 3], y: [10, 20, 30], id: `test-series` },
    { x: [1, 2, 3], y: [10, null, 30] as number[] }, // a null y gap stays a gap in both edges
  ]
  const base_ref = series_ref(0)

  it.each([
    [`symmetric constant`, { error: 5 }, [15, 25, 35], [5, 15, 25]],
    [`symmetric per-point`, { error: [1, 2, 3] }, [11, 22, 33], [9, 18, 27]],
    [`asymmetric`, { error: { upper: 10, lower: 5 } }, [20, 30, 40], [5, 15, 25]],
    [`gapped`, { series: series_ref(1), error: 1 }, [11, NaN, 31], [9, NaN, 29]],
    // magnitudes like error bars: signed deviations don't turn the band inside out, and a
    // non-finite error draws no width rather than dropping the point from one edge
    [`signed`, { error: [-1, 2, -3] }, [11, 22, 33], [9, 18, 27]],
    [`non-finite`, { error: { upper: [1, NaN, 1], lower: 2 } }, [11, 20, 31], [8, 18, 28]],
  ])(`converts %s error carrying the series x`, (_, extra, upper, lower) => {
    const result = convert_error_band_to_fill_region(
      { series: base_ref, ...extra },
      mock_series,
    )
    expect(result?.upper).toEqual({ type: `data`, x: [1, 2, 3], values: upper })
    expect(result?.lower).toEqual({ type: `data`, x: [1, 2, 3], values: lower })
  })

  it(`returns null for invalid series reference`, () => {
    expect(
      convert_error_band_to_fill_region({ series: series_ref(99), error: 5 }, mock_series),
    ).toBeNull()
  })

  // a short array used to read as NaN and silently drop the trailing points from the band
  it.each([
    [[1, 2], `error=2`],
    [{ upper: [1, 2, 3], lower: [1] }, `error.upper=3, error.lower=1`],
    [{ upper: 1, lower: [1, 2] }, `error.lower=2`],
  ])(`rejects per-point errors misaligned with the series: %j`, (error, detail) => {
    expect(() =>
      convert_error_band_to_fill_region({ series: base_ref, error, id: `eb` }, mock_series),
    ).toThrow(`Error band eb: aligned arrays must have equal lengths, got y=3, ${detail}`)
  })

  // untyped hosts can send one side of an asymmetric error, which crashed per point
  it.each([{ upper: 1 }, { lower: [1, 2, 3] }])(`rejects a one-sided error %j`, (error) => {
    const band = { series: base_ref, error: error as unknown as ErrorBand[`error`] }
    expect(() => convert_error_band_to_fill_region(band, mock_series)).toThrow(
      `Asymmetric error needs both upper and lower, got ${JSON.stringify(error)}`,
    )
  })

  it(`resolves series by id and includes label/id`, () => {
    const style = { id: `eb-1`, label: `Error`, fill: `#ff0000`, fill_opacity: 0.5 }
    const result = convert_error_band_to_fill_region(
      { series: { type: `series`, series_id: `test-series` }, error: 5, ...style },
      mock_series,
    )
    expect(result).toMatchObject(style)
  })

  it(`error band edges coincide with the central series line`, () => {
    // build the band, resolve its boundaries to points, and verify the upper edge path equals the
    // monotoneX line through (x, y+err) -- i.e. it would hug a drawn line of the same values
    const region = convert_error_band_to_fill_region(
      { series: base_ref, error: 2 },
      mock_series,
    )
    if (!region) throw new Error(`expected a fill region`)
    const segments = compute_fill_segments(region, mock_series, {
      x_domain: [1, 3],
      y_domain: [0, 40],
    })
    expect(segments[0].upper).toEqual(zip_points([1, 2, 3], [12, 22, 32]))
  })
})

describe(`is_fill_gradient`, () => {
  // oxfmt-ignore
  it.each<[string, unknown, boolean]>([
    [`linear gradient`, { type: `linear`, stops: [[0, `red`], [1, `blue`]] }, true],
    [`radial gradient`, { type: `radial`, stops: [[0, `white`], [1, `black`]] }, true],
    [`string color`, `steelblue`, false],
    [`undefined`, undefined, false],
    [`null`, null, false],
    [`object without type`, { stops: [[0, `red`]] }, false],
    [`object without stops`, { type: `linear` }, false],
  ])(`%s -> %s`, (_, value, expected) => {
    expect(is_fill_gradient(value as string | FillGradient | undefined)).toBe(expected)
  })
})
