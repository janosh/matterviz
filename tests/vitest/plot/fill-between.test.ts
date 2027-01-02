import type { Vec2 } from '#lib/math.ts'
import { line_curve_factory } from '#lib/plot/core/curves.ts'
import {
  compute_fill_segments,
  fill_paths,
  convert_error_band_to_fill_region,
  is_fill_gradient,
  boundary_value,
  resolve_boundary_points,
  resolve_fill_binding,
  resolve_series_ref,
} from '#lib/plot/core/fill-utils.ts'
import type {
  DataSeries,
  ErrorBand,
  FillBoundary,
  FillGradient,
  FillRegion,
  LineCurve,
} from '#lib/plot/core/types.ts'
import { curveMonotoneX, line } from 'd3-shape'
import { describe, expect, it } from 'vite-plus/test'

const make_point = (x_value: number, y_value: number): Vec2 => [x_value, y_value]
const identity = (value: number) => value
const curves: LineCurve[] = [
  `linear`,
  `monotone`,
  `monotone-y`,
  `step`,
  `step-before`,
  `step-after`,
  `basis`,
  `cardinal`,
  `catmull-rom`,
  `natural`,
]
const zip_points = (x_values: number[], y_values: number[]): Vec2[] =>
  x_values.map((coord_x, idx) => make_point(coord_x, y_values[idx]))
const series_ref = (series_idx: number) => ({ type: `series` as const, series_idx })

// Reproduce the exact generator Line.svelte uses for series lines
const series_line = (pts: Vec2[]): string => line().curve(curveMonotoneX)(pts) ?? ``

const domains = { x_domain: [0, 20] as Vec2, y_domain: [0, 100] as Vec2 }

// trace a fill region to its SVG path and report whether it contains a cubic Bézier (spline `C`)
const fill_path_is_cubic = (region: FillRegion, fill_series: DataSeries[]): boolean => {
  const [segment] = compute_fill_segments(region, fill_series, domains)
  expect(segment).toBeDefined()
  return fill_paths(segment, identity, identity)?.area.includes(`C`) ?? false
}

it(`samples a function boundary evenly along a log axis`, () => {
  const context = { ...domains, x_domain: [0.01, 100] as Vec2, x_scale_type: `log` as const }
  const boundary: FillBoundary = { type: `function`, fn: (val) => val + 1 }
  const { points } = resolve_boundary_points(boundary, [], context) ?? { points: [] }
  const decades = points.map(([coord_x]) => Math.log10(coord_x))
  expect([points[0][0], points.at(-1)?.[0]]).toStrictEqual([0.01, 100])
  for (let idx = 1; idx < points.length; idx++)
    expect(decades[idx] - decades[idx - 1]).toBeCloseTo(4 / (points.length - 1), 10)
})

describe(`boundary_value`, () => {
  const monotone_interpolate = (x_values: number[], y_values: number[], query_x: number) =>
    boundary_value({ points: zip_points(x_values, y_values), curve: `monotone` }, query_x)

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
    // d3 places monotone x-control points at the 1/3 marks, which makes x linear in the bezier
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

  it(`resolves a series boundary to its native points with monotone`, () => {
    const result = resolve_boundary_points(series_ref(0), series, domains)
    expect(result?.curve).toBe(`monotone`)
    expect(result?.points).toStrictEqual([
      make_point(0, 10),
      make_point(10, 20),
      make_point(20, 30),
    ])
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
    // untyped (Python/JSON) callers can send a typo, which used to render monotone silently
    [
      series_ref(0),
      [{ x: [0, 1], y: [0, 1], line_style: { curve: `cubic` } }] as unknown as DataSeries[],
      `Unknown line curve "cubic"`,
    ],
  ] as const)(`rejects invalid boundary %#`, (boundary, input_series, message) => {
    expect(() => resolve_boundary_points(boundary, input_series, domains)).toThrow(message)
  })

  it.each([undefined, null, ...curves])(
    `series fill edge inherits line curve %s`,
    (line_curve) => {
      const curved_series: DataSeries[] = [
        { x: [0, 10, 20], y: [10, 20, 30], line_style: { curve: line_curve as LineCurve } },
      ]
      const result = resolve_boundary_points(series_ref(0), curved_series, domains)
      expect(result?.curve).toBe(line_curve ?? `monotone`)
    },
  )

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
    expect(result?.points).toStrictEqual([make_point(0, coord_y), make_point(20, coord_y)])
    // without one it spans the x domain in ascending order, even a reversed one (XPS, NMR)
    const reversed = { ...domains, x_domain: [20, 0] as Vec2 }
    const unpaired = resolve_boundary_points(boundary as FillBoundary, series, reversed)
    expect(unpaired?.points).toStrictEqual(result?.points)
  })

  it(`samples a function boundary across the span`, () => {
    const result = resolve_boundary_points(
      { type: `function`, fn: (coord) => coord * 5 },
      series,
      domains,
      companion,
    )
    expect(result?.curve).toBe(`monotone`)
    expect(result?.points[0]).toStrictEqual(make_point(0, 0))
    expect(result?.points.at(-1)).toStrictEqual(make_point(20, 100))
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
    expect(result?.points).toStrictEqual(
      expected_x.map((coord, idx) => make_point(coord, idx + 1)),
    )
  })

  // index alignment follows the series' raw x: its sorted finite points drop the NaN-y gap,
  // which spread 4 values over 3 x positions and shifted every value after the gap
  it(`aligns data without x to a gapped series by index`, () => {
    const gapped: DataSeries[] = [{ x: [0, 10, 20, 30], y: [10, NaN, 30, 40] }]
    const values = [1, 2, 3, 4]
    const region = { upper: series_ref(0), lower: { type: `data`, values } } as const
    const [segment] = compute_fill_segments(region, gapped, domains)
    expect(segment.lower).toStrictEqual(zip_points([0, 10, 20, 30], values))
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
        upper_curve: `monotone`,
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
    expect(segments[0].upper[0][0]).toBe(5)
    expect(segments[0].upper.at(-1)?.[0]).toBe(15)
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
      expect(segment.upper).toStrictEqual([make_point(1, 2), make_point(2, 3)])
      expect(segment.lower).toStrictEqual([make_point(1, 0), make_point(2, 0)])
      expect(sampled_x).toStrictEqual([1, 2])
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
        x_range,
        curve: `linear`,
        where: (_unused_coord_x, y_up, y_lo) => y_up > y_lo,
      },
      cross_series,
      { x_domain: [0, 4], y_domain: [-2, 2] },
    )
    expect(segments).toHaveLength(expected.length)
    for (const [idx, segment] of segments.entries()) {
      // The 24-step crossing search resolves these unit intervals within 2^-24.
      expect(segment.upper[0][0]).toBeCloseTo(expected[idx][0], 6)
      expect(segment.upper.at(-1)?.[0]).toBeCloseTo(expected[idx][1], 6)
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
    expect(segments).toStrictEqual([])
  })

  it.each([
    [`step-before`, 0, 10],
    [`step`, 5, 15],
    [`step-after`, 10, 20],
  ] as const)(
    `keeps the original %s discontinuities when clipping by value`,
    (curve, start, end) => {
      const [segment] = compute_fill_segments(
        { upper: series_ref(1), lower: 34, curve, where: (_coord, up, lo) => up > lo },
        series,
        domains,
      )
      expect([segment.upper[0][0], segment.upper.at(-1)?.[0]]).toStrictEqual([start, end])
    },
  )

  it.each([NaN, Infinity, -Infinity])(`omits a nonfinite flat boundary %s`, (value) => {
    expect(
      compute_fill_segments({ upper: series_ref(1), lower: value }, series, domains),
    ).toStrictEqual([])
  })

  it.each([`step-after`, `step-before`] as const)(
    `keeps descending %s fills and bands on the drawn line`,
    (curve) => {
      const descending = [{ x: [10, 0], y: [4, 1], line_style: { curve } }]
      const band = convert_error_band_to_fill_region(
        { series: series_ref(0), error: 1 },
        descending,
      )
      if (!band) throw new Error(`missing band`)
      const [fill] = compute_fill_segments(
        { upper: series_ref(0), lower: 0, x_range: [2, 8] },
        descending,
        domains,
      )
      const [error] = compute_fill_segments({ ...band, x_range: [2, 8] }, descending, domains)
      const held = curve === `step-after` ? 4 : 1
      expect(fill.upper).toStrictEqual([
        [2, held],
        [8, held],
      ])
      expect(error.upper).toStrictEqual([
        [2, held + 1],
        [8, held + 1],
      ])
      expect(error.lower).toStrictEqual([
        [2, held - 1],
        [8, held - 1],
      ])
    },
  )

  it.each([true, false])(`checks the open interval between opposite steps (%s)`, (above) => {
    const edges: DataSeries[] = [
      { x: [0, 1], y: [2, 0], line_style: { curve: `step-after` } },
      { x: [0, 1], y: [3, 1], line_style: { curve: `step-before` } },
    ]
    const segments = compute_fill_segments(
      {
        upper: series_ref(0),
        lower: series_ref(1),
        where: (_coord, up, lo) => up > lo === above,
      },
      edges,
      domains,
    )
    expect(segments).toHaveLength(above ? 1 : 0)
    if (above)
      expect(segments[0].upper).toStrictEqual([
        [0, 2],
        [1, 0],
      ])
  })

  it(`splits where the monotone cubic crosses the threshold`, () => {
    const [segment] = compute_fill_segments(
      {
        upper: { type: `data`, x: [0, 1, 2], values: [0, 1, 0] },
        lower: 0.6875,
        where: (_coord, up, lo) => up > lo,
      },
      [],
      domains,
    )
    // 1.5x - 0.5x³ = 0.6875 at x=0.5. Bisection brackets the root to 2^-24.
    expect(segment.upper[0][0]).toBeCloseTo(0.5, 6)
    expect(segment.upper.at(-1)?.[0]).toBeCloseTo(1.5, 6)
  })

  it.each([
    [`log`, `linear`, 10, 50.5],
    [`linear`, `log`, 50.5, 10],
    [`log`, `log`, 10, 10],
  ] as const)(
    `clips in rendered coordinates on %s x and %s y`,
    (x_scale_type, y_scale_type, mid, expected) => {
      const [segment] = compute_fill_segments(
        {
          upper: { type: `data`, x: [1, 100], values: [1, 100] },
          lower: 1,
          curve: `linear`,
          x_range: [mid, 100],
        },
        [],
        { x_scale_type, y_scale_type, x_domain: [1, 100], y_domain: [1, 100] },
      )
      expect(segment.upper[0][1]).toBeCloseTo(expected, 12)
    },
  )

  it(`samples x-only predicates at the original knots of midpoint steps`, () => {
    const [segment] = compute_fill_segments(
      {
        upper: series_ref(1),
        lower: 0,
        curve: `step`,
        where: (coord) => coord > 8 && coord < 12,
      },
      series,
      domains,
    )
    expect(segment.upper[0][0]).toBeCloseTo(8, 6)
    expect(segment.upper.at(-1)?.[0]).toBeCloseTo(12, 6)
  })

  it(`clips log y at the same floor as the line`, () => {
    const [segment] = compute_fill_segments(
      {
        upper: { type: `data`, x: [0, 2], values: [0, 100] },
        lower: 1,
        curve: `linear`,
        x_range: [1, 2],
      },
      [],
      { ...domains, y_domain: [1, 100], y_scale_type: `log` },
    )
    expect(segment.upper[0][1]).toBeCloseTo(10, 12)
  })

  it(`clips step-before at an exact knot without advancing to the next value`, () => {
    const [segment] = compute_fill_segments(
      { upper: series_ref(1), lower: 0, curve: `step-before`, x_range: [5, 10] },
      series,
      domains,
    )
    expect(segment.upper).toStrictEqual([
      [5, 35],
      [10, 35],
    ])
  })

  it.each([
    [undefined, [0, 10], [3, 9], 5],
    [`log`, [1, 100], [3, 90], 10],
  ] as const)(
    `clipping does not shift a step on a %s scale`,
    (x_scale_type, positions, range, at) => {
      const [segment] = compute_fill_segments(
        {
          upper: { type: `data`, x: positions, values: [0, 1] },
          lower: 0,
          curve: `step`,
          x_range: [...range],
        },
        [],
        { ...domains, x_scale_type },
      )
      expect(segment.upper[1][0]).toBeCloseTo(at, 12)
      expect(segment.upper[1][1]).toBe(1)
      expect(segment.upper_curve).toBe(`step-after`)
    },
  )

  it(`clips a step-after curve to its held value, not a linear interpolation`, () => {
    // upper series y=[30,35,33] at x=[0,10,20]; clip at x=5 and x=15. step-after holds the previous
    // knot's y (30 in [0,10), 35 in [10,20)) — linear interpolation would give 32.5 and 34.
    const segments = compute_fill_segments(
      { upper: series_ref(1), lower: series_ref(0), curve: `step-after`, x_range: [5, 15] },
      series,
      domains,
    )
    expect(segments[0].upper_curve).toBe(`step-after`)
    expect(segments[0].upper[0]).toStrictEqual(make_point(5, 30))
    expect(segments[0].upper.at(-1)).toStrictEqual(make_point(15, 35))
  })
})

describe(`fill_paths`, () => {
  const upper: Vec2[] = [make_point(0, 10), make_point(50, 5), make_point(100, 8)]
  const lower: Vec2[] = [make_point(0, 40), make_point(50, 45), make_point(100, 42)]

  const path_for = (curve: LineCurve, above = upper, below = lower) =>
    fill_paths(
      { upper: above, lower: below, upper_curve: curve, lower_curve: curve },
      identity,
      identity,
    )

  it.each([
    [`step-before`, `L100,42L50,42L50,45L0,45L0,40Z`],
    [`step-after`, `L100,42L100,45L50,45L50,40L0,40Z`],
  ] as const)(`preserves %s on the return edge`, (curve, tail) => {
    expect(path_for(curve)?.area.endsWith(tail)).toBe(true)
  })

  it(`returns null when a boundary has fewer than 2 points`, () => {
    expect(path_for(`linear`, [[0, 0]])).toBeNull()
    expect(path_for(`linear`, [], [])).toBeNull()
  })

  it(`traces the upper series forward and the lower series backward`, () => {
    const [upper_edge, lower_edge] = [series_line(upper), series_line(lower.toReversed())]
    expect(path_for(`monotone`)).toStrictEqual({
      area: `${upper_edge}L${lower_edge.slice(1)}Z`,
      upper: upper_edge,
      lower: lower_edge,
    })
  })

  it.each(curves)(`draws the upper edge with curve %s and closes the fill`, (curve_type) => {
    const area = path_for(curve_type)?.area ?? ``
    const upper_edge = line().curve(line_curve_factory(curve_type))(upper)
    expect([area.startsWith(`${upper_edge}L`), area.endsWith(`Z`)]).toStrictEqual([true, true])
  })

  // a typo from untyped (Python/JSON) callers used to render monotone silently
  it(`throws on an unknown fill curve`, () => {
    const typo = `monotonex` as LineCurve
    expect(() => path_for(typo)).toThrow(`Unknown fill curve "monotonex"`)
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
    expect(resolve_fill_binding(region, bound_series)).toStrictEqual(expected)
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
    expect(result?.upper).toStrictEqual({ type: `data`, x: [1, 2, 3], values: upper })
    expect(result?.lower).toStrictEqual({ type: `data`, x: [1, 2, 3], values: lower })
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
    // monotone line through (x, y+err) -- i.e. it would hug a drawn line of the same values
    const region = convert_error_band_to_fill_region(
      { series: base_ref, error: 2 },
      mock_series,
    )
    if (!region) throw new Error(`expected a fill region`)
    const segments = compute_fill_segments(region, mock_series, {
      x_domain: [1, 3],
      y_domain: [0, 40],
    })
    expect(segments[0].upper).toStrictEqual(zip_points([1, 2, 3], [12, 22, 32]))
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
