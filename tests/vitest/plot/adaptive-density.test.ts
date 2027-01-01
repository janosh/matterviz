import { axis_transform } from '#lib/plot/core/interactions.ts'
import { LOG_EPS, type Point2D, type Vec2 } from '#lib/math.ts'
import {
  bin_points,
  density_bin_at_point,
  density_screen_cell,
  first_point_in_bin,
  series_extents,
  series_x_order,
  visible_points,
  should_render_points,
} from '#lib/plot/scatter/adaptive-density.ts'
import { build_spatial_index, query_nearest } from '#lib/plot/core/spatial-index.ts'
import type { DensePointSeries } from '#lib/plot/scatter/adaptive-density.ts'
import { describe, expect, it } from 'vite-plus/test'
import { index_read_counter } from '../setup.ts'

describe(`adaptive density utilities`, () => {
  const series = [
    {
      x: [0, 0.1, 0.9, 1.8, 2.1],
      y: [0, 0.1, 0.8, 1.9, 2.2],
      point_ids: [`a`, `b`, `c`, `d`, `outside`],
      metadata: [{ id: `a` }, { id: `b` }, { id: `c` }, { id: `d` }, { id: `outside` }],
    },
  ] satisfies DensePointSeries<{ id: string }>[]
  const misaligned_series = [{ label: `dense`, x: [0, 1], y: [2] }]
  const pixel_scale = (value: number) => value * 100
  const rect = { x: 0, y: 0, width: 100, height: 100 }
  const projected_points = () =>
    visible_points(series, [0, 2], [0, 2], pixel_scale, pixel_scale)

  it.each([
    [`extent calculation`, () => series_extents(misaligned_series)],
    [`density binning`, () => bin_points(misaligned_series, [0, 1], [0, 2], 2, 2)],
  ] as const)(`rejects misaligned coordinates during %s`, (_name, run) => {
    expect(run).toThrow(`aligned arrays`)
  })

  // Both factors are plot_px / density.bin_px: bin_px 0.1 on a 1200x800 plot is 9.6e7 cells
  it.each([
    [12_000, 8000, false, true],
    [Infinity, 8, false, true],
    [2743, 1543, false, false], // an 8K plot at the default 2.8 px bin still fits
    [2500, 2500, true, true], // 75 MB pooled + four 50 MB colored grids
  ] as const)(`caps a %i x %i grid (colored=%s)`, (x_bins, y_bins, colored, should_throw) => {
    const data = Array<DensePointSeries>(4).fill(series[0])
    const run = () => bin_points(data, [0, 2], [0, 2], x_bins, y_bins, undefined, [], colored)
    if (should_throw) expect(run).toThrow(`past the 240 MB cap`)
    else expect(run().counts).toHaveLength(x_bins * y_bins)
  })

  it.each([false, true])(
    `bins visible points and tracks max counts (colored=%s)`,
    (colored) => {
      const result = bin_points(series, [0, 2], [0, 2], 2, 2, undefined, [], colored)

      expect(result.visible_count).toBe(4)
      expect(result.max_count).toBe(3)
      expect([...result.counts]).toStrictEqual([3, 0, 0, 1])
      expect([...result.first_point_idxs]).toStrictEqual([0, 0, 0, 3])
      expect([...result.first_series_idxs]).toStrictEqual([0, 0, 0, 0])
      if (colored) {
        expect(result.series_bins).toHaveLength(1)
        expect(result.series_bins?.[0].counts).toBe(result.counts)
        expect(result.series_bins?.[0].first_point_idxs).toBe(result.first_point_idxs)
        expect(result.series_bins?.[0].max_count).toBe(3)
      } else expect(result.series_bins).toBeUndefined()
    },
  )

  // bin 0 is always the data minimum, but both the pointer hit-test and the canvas heatmap are
  // positional, so a descending range mirrors the grid: with x_range [2, 0] the low-x bins sit
  // on the RIGHT of the plot, and with y_range [2, 0] the low-y bins sit at the TOP.
  // `cell` is where bin (0, 0) lands in a 4x4 screen grid; density_screen_cell only reads the
  // sign of each range, so the same four direction combos cover it.
  it.each<[string, Vec2, Vec2, Point2D, Vec2]>([
    [`ascending ranges`, [0, 2], [0, 2], { x: 25, y: 75 }, [0, 3]],
    [`descending x only`, [2, 0], [0, 2], { x: 75, y: 75 }, [3, 3]],
    [`descending y only`, [0, 2], [2, 0], { x: 25, y: 25 }, [0, 0]],
    [`descending ranges`, [2, 0], [2, 0], { x: 75, y: 25 }, [3, 0]],
  ])(
    `maps screen coordinates back to density bins for %s`,
    (_name, x_range, y_range, pointer, cell) => {
      const density = bin_points(series, x_range, y_range, 2, 2)
      const bin = density_bin_at_point(density, pointer, rect, x_range, y_range)
      expect(bin).toStrictEqual({
        x_bin: 0,
        y_bin: 0,
        count: 3,
        x_range: [0, 1],
        y_range: [0, 1],
      })

      // the heatmap paints this mapping directly (canvas, so not assertable from the DOM)
      // and it is self-inverse, so applying it twice is the identity
      expect(density_screen_cell(0, 0, 4, 4, x_range, y_range)).toStrictEqual(cell)
      expect(density_screen_cell(cell[0], cell[1], 4, 4, x_range, y_range)).toStrictEqual([
        0, 0,
      ])
    },
  )

  // -4.9 + 7 * 0.7 is -8.9e-16 in floats, which the bin tooltip printed as its edge
  it.each([
    [{ x: 65, y: 50 }, 6, [-0.7, 0]],
    [{ x: 75, y: 50 }, 7, [0, 0.7]],
  ] as const)(`snaps a bin edge meant to sit on 0 (pointer %o)`, (pointer, x_bin, edges) => {
    const x_range: Vec2 = [-4.9, 2.1]
    const density = bin_points([{ x: [-0.35, 0.35], y: [0, 0] }], x_range, [-1, 1], 10, 1)
    const bin = density_bin_at_point(density, pointer, rect, x_range, [-1, 1])
    expect(bin?.x_bin).toBe(x_bin)
    expect(bin?.x_range[0]).toBeCloseTo(edges[0], 12)
    expect(bin?.x_range[1]).toBeCloseTo(edges[1], 12)
    // exactly 0, not a few ulps off
    expect(bin?.x_range[edges.indexOf(0)]).toBe(0)
  })

  it(`switches to point rendering for sparse or small views`, () => {
    expect(should_render_points(10_000, 300 * 300, 25_000, 0.12)).toBe(true)
    expect(should_render_points(30_000, 300 * 300, 25_000, 0.5)).toBe(true)
    expect(should_render_points(30_000, 300 * 300, 25_000, 0.12)).toBe(false)
  })

  it(`indexes visible points for fast nearest-neighbor picking`, () => {
    const index = build_spatial_index(projected_points(), 20)
    const picked = query_nearest(index, { x: 12, y: 9 })

    expect(index.cell_keys).toHaveLength(3)
    expect(picked?.point_id).toBe(`b`)
    expect(picked?.metadata).toStrictEqual({ id: `b` })
  })

  it(`uses exact density-bin assignment for boundary points`, () => {
    const boundary: DensePointSeries<{ id: string }>[] = [
      { x: [0.5], y: [0.25], point_ids: [`boundary`], metadata: [{ id: `boundary` }] },
    ]
    const density = bin_points(boundary, [0, 1], [0, 1], 2, 2)

    expect([...density.counts]).toStrictEqual([0, 1, 0, 0])
    const point_in = (x_bin: number) =>
      first_point_in_bin(boundary, density, { x_bin, y_bin: 0 }, pixel_scale, pixel_scale)
    expect(point_in(0)).toBeNull()
    expect(point_in(1)?.point_id).toBe(`boundary`)
  })

  it.each([
    { range_padding: undefined, x: [-0.105, 2.205], y: [-0.11, 2.31] }, // default 5%
    { range_padding: 0, x: [0, 2.1], y: [0, 2.2] },
    { range_padding: 0.1, x: [-0.21, 2.31], y: [-0.22, 2.42] },
  ])(`honours range_padding=$range_padding`, (expected) => {
    const extents = series_extents(series, undefined, undefined, expected.range_padding)
    for (const axis of [`x`, `y`] as const) {
      expected[axis].forEach((value, idx) => expect(extents[axis][idx]).toBeCloseTo(value, 12))
    }
  })

  it(`expands constant extents when range_padding is zero`, () => {
    const constant_series = [{ x: [7, 7], y: [3, 3] }]
    const linear = series_extents(constant_series, `linear`, `linear`, 0)
    expect(linear).toStrictEqual({ x: [6.5, 7.5], y: [2.5, 3.5] })
    // past |10| linear pads grow to 5% of the value: 1e20 ± 0.5 === 1e20 collapsed the domain,
    // and 5% of MAX_VALUE overflowed to Infinity
    const huge = (val: number) => series_extents([{ x: [val, val], y: [0, 1] }], `linear`).x
    expect(huge(20)).toStrictEqual([19, 21])
    expect(huge(1e20)).toStrictEqual([0.95e20, 1.05e20])
    expect(huge(Number.MAX_VALUE)[1]).toBe(Number.MAX_VALUE)
    const density = bin_points(constant_series, linear.x, linear.y, 4, 4)
    expect(density.visible_count).toBe(2)
    expect(density.max_count).toBe(2)

    const half_decade = Math.sqrt(10)
    expect(series_extents(constant_series, `log`, `linear`, 0).x).toStrictEqual([
      7 / half_decade,
      7 * half_decade,
    ])
  })

  it(`computes both extents from the same finite point pairs`, () => {
    expect(series_extents([{ x: [1, 1e9], y: [1, Number.NaN] }])).toStrictEqual({
      x: [0.5, 1.5],
      y: [0.5, 1.5],
    })
  })

  it(`pads log extents in transformed space`, () => {
    const extents = series_extents([{ x: [1, 100], y: [2, 20] }], `log`, `linear`)
    expect(extents.x[0]).toBeCloseTo(10 ** -0.1)
    expect(extents.x[1]).toBeCloseTo(10 ** 2.1)
    expect(extents.y).toStrictEqual([1.1, 20.9])
  })

  // exp(log(x)) and sinh(asinh(x)) round trips landed an ulp inside the data, cutting its ends
  it.each([`log`, `arcsinh`] as const)(`unpadded %s extents hold every point`, (scale) => {
    const ends = [100, 13.7, 4210.9, 0.3, 77.7, 8.1]
    for (const min of ends) {
      const xs = [min, min * 3]
      const { x, y } = series_extents([{ x: xs, y: xs }], scale, scale, 0)
      expect(bin_points([{ x: xs, y: xs }], x, y, 4, 4).visible_count).toBe(2)
      expect(x[1] - x[0]).toBeCloseTo(min * 2, 9)
    }
  })

  it(`handles log empty domains, tiny positive values, and zero-span decades`, () => {
    expect(series_extents([{ x: [-10, -1], y: [1, 2] }], `log`, `linear`).x).toStrictEqual([
      1, 10,
    ])
    const tiny = series_extents([{ x: [1e-300, 2e-300], y: [1, 2] }], `log`, `linear`).x
    expect(tiny[0]).toBeGreaterThan(0)
    expect(tiny[0]).toBeLessThan(1e-300)
    expect(tiny[1]).toBeGreaterThan(2e-300)
    expect(tiny[1]).toBeLessThan(3e-300)
    const half_decade = Math.sqrt(10)
    expect(series_extents([{ x: [-10, 10], y: [1, 2] }], `log`, `linear`)).toStrictEqual({
      x: [10 / half_decade, 10 * half_decade],
      y: [1.5, 2.5],
    })
    expect(
      series_extents([{ x: [LOG_EPS, LOG_EPS], y: [1, 2] }], `log`, `linear`).x,
    ).toStrictEqual([LOG_EPS / half_decade, LOG_EPS * half_decade])
  })

  it(`pads arcsinh extents in transform space and keeps extremes finite`, () => {
    const { forward, inverse } = axis_transform(`arcsinh`)
    const fraction = forward(1e6)
    const equal = series_extents([{ x: [1e6, 1e6], y: [0, 1] }], `arcsinh`, `linear`).x
    expect(equal[0]).toBeCloseTo(inverse(fraction - 0.5))
    expect(equal[1]).toBeCloseTo(inverse(fraction + 0.5))
    const param_0 = forward(1)
    const param_1 = forward(1000)
    const pad = (param_1 - param_0) * 0.05
    const distinct = series_extents([{ x: [1, 1000], y: [0, 1] }], `arcsinh`, `linear`).x
    expect(distinct[0]).toBeCloseTo(inverse(param_0 - pad))
    expect(distinct[1]).toBeCloseTo(inverse(param_1 + pad))
    const [lower, upper] = series_extents([{ x: [1, 1.7e308], y: [0, 1] }], `arcsinh`).x
    expect(Number.isFinite(lower) && Number.isFinite(upper) && upper > lower).toBe(true)
  })

  it.each([{ values: [1e-300, 1e300] }, { values: [Number.MAX_VALUE, Number.MAX_VALUE] }])(
    `rejects unrepresentable logarithmic extent padding for $values`,
    ({ values }) => {
      expect(() => series_extents([{ x: values, y: [1, 2] }], `log`)).toThrow(/log.*range/i)
    },
  )

  it(`does not pick outside visible ranges or radius`, () => {
    const nearest = (radius: number, x_px: number, y_px: number) =>
      query_nearest(build_spatial_index(projected_points(), radius), { x: x_px, y: y_px })
    expect(nearest(30, 210, 220)).toBeNull() // outside the visible ranges
    expect(nearest(10, 140, 0)).toBeNull() // beyond the pick radius
  })

  it(`retrieves singleton-bin points without rescanning the series`, () => {
    const counter = index_read_counter()
    const { wrap } = counter
    const counted_series = [{ ...series[0], x: wrap(series[0].x), y: wrap(series[0].y) }]
    const density = bin_points(counted_series, [0, 2], [0, 2], 2, 2)
    counter.reads = 0

    const bin = { x_bin: 1, y_bin: 1 }
    const picked = first_point_in_bin(counted_series, density, bin, pixel_scale, pixel_scale)

    expect(picked?.point_id).toBe(`d`)
    expect(picked?.metadata).toStrictEqual({ id: `d` })
    expect(counter.reads).toBe(2)
  })

  describe(`log-scale binning`, () => {
    const log_xy = { x: axis_transform(`log`), y: axis_transform(`log`) }
    const range: Vec2 = [1, 100]

    it.each([1, 1e-20])(`bins log-scale data in transformed space (factor=%s)`, (factor) => {
      const log_series: DensePointSeries[] = [{ x: [10 * factor], y: [10 * factor] }]
      const domain: Vec2 = [factor, 100 * factor]
      const linear = bin_points(log_series, domain, domain, 3, 3)
      const log_binned = bin_points(log_series, domain, domain, 3, 3, log_xy)
      // x=10 sits at 9% of the linear span (bin 0) but is the geometric midpoint of [1, 100]
      expect([...linear.counts].indexOf(1)).toBe(0)
      expect([...log_binned.counts].indexOf(1)).toBe(1 * 3 + 1) // center bin
      // linear/undefined scale types fall back to the identity transform
      expect(axis_transform(`linear`).forward(42)).toBe(42)
      expect(axis_transform(undefined).inverse(42)).toBe(42)
    })

    it(`maps density bins back through the inverse transform`, () => {
      // x=y=20 is strictly inside the upper log-space half of [1, 100] (geometric mid: 10)
      const density = bin_points([{ x: [20], y: [20] }], range, range, 2, 2, log_xy)
      // pointer in upper-right screen quadrant = data bin ([10, 100], [10, 100])
      const bin = density_bin_at_point(density, { x: 75, y: 25 }, rect, range, range, log_xy)
      expect(bin?.count).toBe(1)
      expect(bin?.x_range.map(Math.round)).toStrictEqual([10, 100])
      expect(bin?.y_range.map(Math.round)).toStrictEqual([10, 100])
    })
  })
})

describe(`ordered x windows`, () => {
  it.each([
    [new Float64Array([0, 1, 1, 2, 3]), 1],
    [new Float64Array([3, 2, 1, 1, 0]), -1],
    [[1, 1, 1], 1],
    [[0, 2, 1], 0],
    [[0, NaN, 2], 0],
    [[Infinity], 0],
    [[], 0],
  ] as const)(`preserves bins and point identities for %j`, (x_values, expected_order) => {
    const series = [
      {
        x: x_values,
        y: Array.from({ length: x_values.length }, (_, idx) => idx % 3),
        point_ids: Array.from({ length: x_values.length }, (_, idx) => `point ${idx}`),
      },
    ]
    const order = series_x_order(series)
    expect(order).toStrictEqual([expected_order])
    // oxfmt-ignore
    const ranges: Vec2[] = [[1, 2], [2, 1], [1, 1], [-5, -1], [4, 5], [-Infinity, Infinity], [NaN, 2], [0, NaN]]
    for (const range of ranges) {
      for (const axis of [`x`, `y`] as const) {
        const x_range: Vec2 = axis === `x` ? range : [0, 2]
        const y_range: Vec2 = axis === `y` ? range : [0, 2]
        const binned = bin_points(series, x_range, y_range, 4, 4, undefined, order)
        expect(binned).toStrictEqual(bin_points(series, x_range, y_range, 4, 4))
        const scale = (value: number) => value * 10
        const points = [...visible_points(series, x_range, y_range, scale, scale, order)]
        expect(points).toStrictEqual([
          ...visible_points(series, x_range, y_range, scale, scale),
        ])
        expect(binned.visible_count).toBe(points.length)
        if (range.some(Number.isNaN)) expect(points).toStrictEqual([])
      }
    }
  })
})
