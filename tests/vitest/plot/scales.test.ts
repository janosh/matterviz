import type { Vec2 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import { accumulate_error_extent, error_bar_path } from '#lib/plot/core/error-bars.ts'
import { axis_transform } from '#lib/plot/core/interactions.ts'
import type { ErrorValues } from '#lib/plot/core/error-bars.ts'
import {
  accumulate_extent,
  collect_scale_ranges,
  collect_series_extent,
  collect_size_range,
  color_interpolator,
  resolve_color_scale,
  resolve_value_range,
  range_input_end,
  scheme_name,
  set_range_end,
  to_color_scale_config,
  with_scheme,
  create_axis_scales,
  create_scale,
  derived_scale,
  empty_extent,
  generate_arcsinh_ticks,
  generate_log_minor_ticks,
  generate_log_ticks,
  generate_ticks,
  create_size_scale,
  integer_valued,
  edge_range_padding,
  log_floor_scale,
  nice_range_from_extent,
  scale_arcsinh,
  tick_label_format,
} from '#lib/plot/core/scales.ts'
import type { TicksOption } from '#lib/plot/core/scales.ts'
import type { ColorScale, ColorScaleConfig, ScaleType } from '#lib/plot/core/types.ts'
import {
  get_arcsinh_threshold,
  get_scale_type_name,
  is_scale_type_name,
  is_time_scale,
} from '#lib/plot/core/types.ts'
import { scaleLinear, scaleLog, scaleTime } from 'd3-scale'
import { describe, expect, test, vi } from 'vite-plus/test'

type Limits = [number | null, number | null]
const sample_values = [1, 2, 3, 4, 5]
const nice_range = (
  values: number[],
  limits: Limits,
  scale_type: ScaleType,
  padding: number,
  edge_padding = 0,
  nice = true,
): Vec2 =>
  nice_range_from_extent(
    accumulate_extent(empty_extent(), values),
    limits,
    scale_type,
    padding,
    { edge_padding, nice },
  )

describe(`scales`, () => {
  describe(`create_scale`, () => {
    test.each<[ScaleType, Vec2, Vec2]>([
      [`linear`, [0, 100], [0, 500]],
      [`log`, [1, 1000], [0, 300]],
      [`log`, [0.1, 100], [50, 350]],
      [`log`, [1e-20, 1e-10], [0, 100]],
      [`log`, [1e-10, 1e-20], [0, 100]],
      [`arcsinh`, [-100, 100], [0, 500]],
      [`arcsinh`, [0, 1000], [0, 300]],
      [{ type: `arcsinh`, threshold: 10 }, [0, 100], [0, 500]],
    ])(`%j scale`, (scale_type, domain, range) => {
      const scale = create_scale(scale_type, domain, range)
      expect(scale.domain()).toStrictEqual(domain)
      expect(scale.range()).toStrictEqual(range)
      expect(scale(domain[0])).toBe(range[0])
      expect(scale(domain[1])).toBe(range[1])
    })

    test.each([
      { name: `negative min`, domain: [-5, 100] as Vec2, expected: [math.LOG_EPS, 100] },
      // panning a log axis past zero arrives with max <= 0: an unclamped max would make
      // every output/invert NaN (blank chart); clamping keeps the scale finite/recoverable
      {
        name: `non-positive min and max`,
        domain: [-1000, -5] as Vec2,
        expected: [math.LOG_EPS, math.LOG_EPS],
      },
    ])(
      `log scale clamps non-positive domain ($name) and stays finite`,
      ({ domain, expected }) => {
        const scale = create_scale(`log`, domain, [0, 500])
        expect(scale.domain()).toStrictEqual(expected)
        expect(Number.isFinite(scale(10))).toBe(true)
        expect(Number.isFinite(scale.invert(250))).toBe(true)
      },
    )
  })

  // Padding f of the span puts the data ends f / (1 + 2f) of the axis inside the frame
  test.each([
    [4, 400, 4 / 392],
    [0, 400, 0],
    [10, 20, 0.05],
    [10, 0, 0.05],
    [0, 0, 0],
  ])(`edge_range_padding(%d px, %d px axis) = %f`, (edge_px, axis_px, expected) => {
    const padding = edge_range_padding(edge_px, axis_px)
    expect(padding).toBe(expected)
    if (axis_px > 2 * edge_px) {
      expect((axis_px * padding) / (1 + 2 * padding)).toBeCloseTo(edge_px, 12)
    }
  })

  describe(`nice_range_from_extent`, () => {
    test.each<[number[], ScaleType, number]>([
      [sample_values, `linear`, 0.05],
      [[1, 10, 100], `log`, 0.1],
      [[1e-20, 1e-10], `log`, 0.1],
      [[1e-20], `log`, 0.1],
      [[0, 1e-30, 1e-20], `log`, 0.05],
      [[-1, 1e-30, 1e-20], `log`, 0.05],
      [[new Date(2023, 0, 1).getTime(), new Date(2023, 11, 1).getTime()], `time`, 0.1],
      [[42], `linear`, 0.1],
      // one point in log10 (nice() collapsed it to [1e15, 1e15]), and on arcsinh
      [[1e15, 1e15 + 1], `log`, 0.05],
      [[1e15, 1e15 + 1], `arcsinh`, 0.05],
    ])(`pads %j on a %s scale`, (values, scale_type, padding) => {
      const range = nice_range(values, [null, null], scale_type, padding)
      const domain = scale_type === `log` ? values.filter((value) => value > 0) : values
      expect(range).toHaveLength(2)
      expect(range[0]).toBeLessThan(Math.min(...domain))
      expect(range[1]).toBeGreaterThan(Math.max(...domain))
      if (scale_type === `log`) expect(range[0]).toBeGreaterThan(0)
    })

    // Unpadded (ScatterPlot's default) asinh/sinh round trips used to land an ulp inside these
    test.each([
      [-17.1393039778679, 13049.493724387714],
      [14.555529952936858, -6042.3967554855035],
    ])(`unpadded arcsinh range keeps the data ends %d, %d`, (...values) => {
      const [lower, upper] = nice_range(values, [null, null], `arcsinh`, 0)
      expect(lower).toBeLessThanOrEqual(Math.min(...values))
      expect(upper).toBeGreaterThanOrEqual(Math.max(...values))
    })

    test.each<[number[], Limits, ScaleType, number, string | RegExp]>([
      [[0, 1], [null, null], `linear`, -0.1, `range_padding`],
      [[0, 1], [null, null], `linear`, NaN, `range_padding`],
      [[1e-300, 1e300], [null, null], `log`, 0.05, /log.*range/i],
      [[1e-300, 1e300], [null, 1e-301], `log`, 0.05, /log.*range/i],
      [[1e308], [null, null], `log`, 0.05, /log.*range/i],
    ])(
      `rejects %j with limits %j on %s, padding %s`,
      (values, limits, scale_type, padding, error) => {
        expect(() => nice_range(values, limits, scale_type, padding)).toThrow(error)
      },
    )

    // nice: false keeps the padded data ends (each differs from the niced range), still
    // snapping an observed 0 and leaving explicit bounds alone
    test.each<[string, number[], Limits, ScaleType, number, Vec2]>([
      [`linear`, [1, 5], [null, null], `linear`, 0.1, [0.6, 5.4]],
      [`linear zero snap`, [0, 4.7], [null, null], `linear`, 0.05, [0, 4.7 + 4.7 * 0.05]],
      [`log`, [1, 100], [null, null], `log`, 0.05, [10 ** -0.1, 10 ** (2 + 0.1)]],
      [`linear singleton`, [42], [null, null], `linear`, 0.1, [42 - 4.2, 42 + 4.2]],
      [`log singleton`, [90], [null, null], `log`, 0.05, [90 / 1.1, 90 * 1.1]],
      [`pinned lower bound`, [1, 4.3], [0, null], `linear`, 0.05, [0, 4.3]],
    ])(
      `nice: false keeps padded ends: %s`,
      (_name, values, limits, scale_type, padding, expected) => {
        const unniced = nice_range(values, limits, scale_type, padding, 0, false)
        expect(unniced).toStrictEqual(expected)
        expect(nice_range(values, limits, scale_type, padding)).not.toStrictEqual(expected)
      },
    )

    test.each([0.09, 0.9, 9, 90])(`pads log singleton %s only once before nicing`, (value) => {
      const upper = 10 ** Math.round(Math.log10(value))
      expect(nice_range([value], [null, null], `log`, 0.05)).toStrictEqual([upper / 10, upper])
    })

    test.each<Limits>([
      [0, 10],
      [0.123, 4.987],
      [4.987, 0.123],
      [null, 1000],
      [0, null],
    ])(`respects explicit bounds [%s, %s]`, (lower, upper) => {
      const range = nice_range(sample_values, [lower, upper], `linear`, 0.05)
      expect(range).toHaveLength(2)
      if (lower === null) expect(range[0]).toBeLessThan(1)
      else expect(range[0]).toBe(lower)
      if (upper === null) expect(range[1]).toBeGreaterThanOrEqual(5)
      else expect(range[1]).toBe(upper)
    })

    test(`empty input uses the unit range`, () => {
      expect(nice_range([], [null, null], `linear`, 0.1)).toStrictEqual([0, 1])
    })

    test.each([3_600_000, 0])(
      `crossed time limits preserve the data duration (%s ms), or use one day`,
      (duration) => {
        const epoch = Date.UTC(2026, 0, 1)
        const day = 86_400_000
        const values = [epoch, epoch + duration]
        expect(nice_range(values, [epoch + day, null], `time`, 0.05)).toStrictEqual([
          epoch + day,
          epoch + day + (duration || day),
        ])
        expect(nice_range(values, [null, epoch - day], `time`, 0.05)).toStrictEqual([
          epoch - day - (duration || day),
          epoch - day,
        ])
      },
    )

    test.each<{ values: number[]; limits: Limits }>([
      { values: [0, 5], limits: [100, null] },
      { values: [0, 5], limits: [null, -100] },
      { values: [0, 5], limits: [5, null] },
      { values: [0, 5], limits: [null, 0] },
      { values: [0], limits: [0, null] },
      { values: [0], limits: [null, 0] },
      { values: [], limits: [100, null] },
      { values: [], limits: [null, -100] },
      { values: [1, 10], limits: [100.123, null] },
      { values: [1, 10], limits: [null, 0.0123] },
      { values: [1, 10], limits: [null, 1e-9] },
      { values: [1, 10], limits: [null, 1e-20] },
      { values: [1e-20, 1e-10], limits: [1e-9, null] },
    ])(`keeps one-sided bounds ordered for $values and $limits`, ({ values, limits }) => {
      for (const scale_type of [`linear`, `time`, `arcsinh`, `log`] as const) {
        // Log limits must be positive; non-positive log bounds have separate coverage.
        if (scale_type === `log` && limits.some((bound) => bound !== null && bound <= 0))
          continue
        const [lower, upper] = nice_range(values, limits, scale_type, 0.05)
        expect(Number.isFinite(lower) && Number.isFinite(upper)).toBe(true)
        expect(lower).toBeLessThan(upper)
        if (limits[0] !== null) expect(lower).toBe(limits[0])
        if (limits[1] !== null) expect(upper).toBe(limits[1])
        if (scale_type === `log`) expect(lower).toBeGreaterThan(0)
      }
    })

    // a log axis given a non-positive bound (explicit negative min, all data <= 0) must still
    // come out ascending and strictly positive instead of the inverted [LOG_EPS, 0]
    test.each<{ values: number[]; limits: Limits }>([
      { values: [0, 0], limits: [-5, null] },
      { values: [-3, -1], limits: [-2, 0] },
      { values: [-3, 1], limits: [-2, null] },
    ])(
      `log range stays positive and ascending for $values with limits $limits`,
      ({ values, limits }) => {
        const [lower, upper] = nice_range(values, limits, `log`, 0.05)
        expect(lower).toBeGreaterThan(0)
        expect(upper).toBeGreaterThan(lower)
      },
    )

    // bounds a log axis can't show count as unset, instead of pinning it at LOG_EPS
    test.each<[Limits, Limits]>([
      [
        [0, null],
        [null, null],
      ],
      [
        [null, 0],
        [null, null],
      ],
      [
        [-5, 0],
        [null, null],
      ],
      [
        [0, 500],
        [null, 500],
      ],
      [
        [20, 0],
        [20, null],
      ],
    ])(`log limits %j act as %j`, (limits, expected) => {
      for (const nice of [true, false])
        expect(nice_range([10, 1000], limits, `log`, 0.05, 0.02, nice)).toStrictEqual(
          nice_range([10, 1000], expected, `log`, 0.05, 0.02, nice),
        )
    })

    // an observed zero edge snaps to exactly 0 despite padding; an all-zero range still widens
    test.each([
      { xs: [0, 4.7], padding: 0.05, check: ([min, max]: Vec2) => min === 0 && max >= 4.7 },
      { xs: [-4.7, 0], padding: 0.05, check: ([min, max]: Vec2) => min <= -4.7 && max === 0 },
      { xs: [0], padding: 0, check: ([min, max]: Vec2) => min < 0 && max > 0 },
    ])(`snaps observed zero edges for x=$xs`, ({ xs: x_values, padding, check }) => {
      expect(check(nice_range(x_values, [null, null], `linear`, padding))).toBe(true)
    })

    // With edge marks (scatter markers) a zero end extends just past 0, leaving 0 the marks'
    // share f / (1 + 2f) of the axis (in the scale's metric) from the frame. Explicit bounds
    // stay put, log axes stay positive, and without marks (bars, lines) the end stays at 0.
    test.each<[number[], Limits, ScaleType, number, Vec2 | null]>([
      [[0, 4.7], [null, null], `linear`, 0.05, null],
      [[-4.7, 0], [null, null], `linear`, 0.05, null],
      [[0, 240], [null, null], `linear`, 0.02, null],
      [[0, 4.7], [null, 10], `linear`, 0.05, null],
      [[0, 1000], [null, null], `arcsinh`, 0.05, null],
      [[0, 4.7], [null, null], `linear`, 0, [0, 5]],
      [[0, 4.7], [0, null], `linear`, 0.05, [0, 5]],
      [[-4.7, 0], [null, 0], `linear`, 0.05, [-5, 0]],
      [[0, 1, 10], [null, null], `log`, 0.05, null],
    ])(
      `zero end of %j (limits %j, %s) with edge padding %f`,
      (values, limits, scale_type, edge, expected) => {
        const range = nice_range(values, limits, scale_type, edge, edge)
        if (expected) expect(range).toStrictEqual(expected)
        else if (scale_type === `log`) expect(range[0]).toBeGreaterThan(0)
        else {
          const { forward } = axis_transform(scale_type)
          const [lower, upper] = range.map(forward)
          const zero_share =
            values[0] === 0 ? -lower / (upper - lower) : upper / (upper - lower)
          expect(zero_share).toBeCloseTo(edge / (1 + 2 * edge), 12)
        }
      },
    )

    // Edge padding f widens the niced range just enough that each data end sits the share
    // s = f / (1 + 2f) of the axis inside the frame: a nice end with that room stays, a free
    // end beside a pinned one widens too, and data on nice ticks gets f·span, not a whole step.
    const edge = 0.02
    const share = edge / (1 + 2 * edge)
    const epoch = Date.UTC(2026, 0, 1)
    // `expected` is relative to `offset` (time stamps are too large for 9 digits); null on
    // arcsinh, which skips nice(), so both ends solve together in asinh space
    test.each<[string, number[], Limits, ScaleType, Vec2 | null, number?]>([
      [`ends on nice ticks`, [1, 5], [null, null], `linear`, [0.92, 5.08]],
      [`nice ends with room`, [1.3, 4.6], [null, null], `linear`, [1, 5]],
      [`one end short`, [1, 4.6], [null, null], `linear`, [(1 - 5 * share) / (1 - share), 5]],
      [`pinned min`, [1, 5], [0, null], `linear`, [0, 5 / (1 - share)]],
      [`pinned max`, [1, 5], [null, 10], `linear`, [(1 - 10 * share) / (1 - share), 10]],
      [`log decades`, [1, 100], [null, null], `log`, [10 ** -0.04, 10 ** 2.04]],
      [`arcsinh`, [-2, 7], [null, null], `arcsinh`, null],
      [`time`, [epoch, epoch + 1000], [null, null], `time`, [-20, 1020], epoch],
      [`lone time stamp`, [epoch], [null, null], `time`, [-86_400_000, 86_400_000], epoch],
    ])(
      `edge padding fits marks: %s`,
      (_name, values, limits, scale_type, expected, offset = 0) => {
        const range = nice_range(values, limits, scale_type, 0, edge)
        if (expected) {
          for (const idx of [0, 1]) expect(range[idx] - offset).toBeCloseTo(expected[idx], 9)
        } else {
          const { forward } = axis_transform(scale_type)
          const [lower, upper] = range.map(forward)
          expect((forward(values[0]) - lower) / (upper - lower)).toBeCloseTo(share, 12)
          expect((upper - forward(values[1])) / (upper - lower)).toBeCloseTo(share, 12)
        }
      },
    )
  })

  describe(`accumulate_extent / nice_range_from_extent`, () => {
    test.each<{
      values: number[]
      error: ErrorValues | undefined
      expected: ReturnType<typeof empty_extent>
    }>([
      {
        values: [0, 2, 5],
        error: [-1, 0, 2],
        expected: { min: -1, max: 7, min_positive: 1, n_finite: 6 },
      },
      {
        values: [2, 8],
        error: { lower: [3, NaN], upper: 4 },
        expected: { min: -1, max: 12, min_positive: 6, n_finite: 4 },
      },
      {
        values: [NaN, Infinity, -Infinity, 1, -0, 0],
        error: Infinity,
        expected: { min: -0, max: 1, min_positive: 1, n_finite: 6 },
      },
      {
        values: [Number.MAX_VALUE, -Number.MAX_VALUE, Number.MIN_VALUE],
        error: Number.MAX_VALUE,
        expected: {
          min: -Number.MAX_VALUE,
          max: Number.MAX_VALUE,
          min_positive: Number.MAX_VALUE,
          n_finite: 4,
        },
      },
      {
        values: [1, 2, 3],
        error: 1,
        expected: { min: 0, max: 4, min_positive: 1, n_finite: 6 },
      },
      { values: [-0], error: 0, expected: { min: -0, max: -0, n_finite: 2 } },
      { values: [1, 2], error: undefined, expected: { n_finite: 0 } },
      // a null gap is no point, though null - 1 is a finite -1
      {
        values: [100, null, 102] as number[],
        error: 1,
        expected: { min: 99, max: 103, min_positive: 99, n_finite: 4 },
      },
    ])(`accumulates error-bar bounds for %j`, ({ values, error, expected }) => {
      const extent = empty_extent()
      accumulate_error_extent(extent, values, error)
      expect(extent).toStrictEqual(expected)
      accumulate_extent(extent, [-10, 100])
      expect(extent).toStrictEqual({
        min: expected.min === undefined || expected.min > -10 ? -10 : expected.min,
        max: expected.max === undefined || expected.max < 100 ? 100 : expected.max,
        min_positive: Math.min(expected.min_positive ?? Infinity, 100),
        n_finite: expected.n_finite + 2,
      })
    })

    // untyped hosts can send one side of an asymmetric error, which crashed per point
    test(`rejects a one-sided asymmetric error`, () => {
      const error = { upper: 1 } as unknown as ErrorValues
      expect(() => accumulate_error_extent(empty_extent(), [1], error)).toThrow(
        `Asymmetric error needs both upper and lower, got {"upper":1}`,
      )
    })

    // Three strokes (cap, bar, cap) with the two coordinates' roles swapped between axes
    test.each([
      [false, 3, `M10,47V53M10,50H30M30,47V53`],
      [true, 3, `M47,10H53M50,10V30M47,30H53`],
      [true, 0, `M50,10H50M50,10V30M50,30H50`],
    ])(`error_bar_path(vertical=%s, cap=%d)`, (vertical, cap, expected) => {
      expect(error_bar_path([10, 30], 50, vertical, cap)).toBe(expected)
    })

    test(`tracks finite extent; multi-pass; every niced range is finite`, () => {
      for (const values of [
        [3, 1, 4, 1, 5],
        [-2, 7, -9, 0, 3],
        [1, NaN, 5],
        [1, null, 5, undefined],
        [1, Infinity, 5],
        [1, -Infinity, 5],
        [NaN, Infinity, -Infinity],
        [42],
        [0, 0, 0],
      ]) {
        const acc = accumulate_extent(empty_extent(), values)
        const finite_values = values.filter(
          (value): value is number => typeof value === `number` && Number.isFinite(value),
        )
        const positive_values = finite_values.filter((value) => value > 0)
        expect(acc).toStrictEqual({
          ...(finite_values.length > 0 && {
            min: Math.min(...finite_values),
            max: Math.max(...finite_values),
          }),
          n_finite: finite_values.length,
          ...(positive_values.length && { min_positive: Math.min(...positive_values) }),
        })
      }
      const acc = accumulate_extent(empty_extent(), [4, 8])
      accumulate_extent(acc, [-1, 2])
      expect(acc).toStrictEqual({ min: -1, max: 8, min_positive: 2, n_finite: 4 })

      for (const scale_type of [`linear`, `log`, `arcsinh`] as const) {
        for (const padding of scale_type === `log` ? [0, 0.1] : [0, 0.05]) {
          for (const values of [
            [],
            [7],
            [0, 4.7],
            [-4.7, 0],
            [1, 2, 3, 4, 5],
            [0.001, 1000],
            [3, NaN, 9],
            [1, Infinity, 5],
            [NaN, Infinity],
          ]) {
            for (const limits of [
              [null, null],
              [0, 10],
              [-5, null],
            ] as Limits[]) {
              // Non-positive log bounds are clamped, so only finiteness is fixed here.
              const [low, high] = nice_range(values, limits, scale_type, padding)
              expect(Number.isFinite(low) && Number.isFinite(high)).toBe(true)
            }
          }
        }
      }
    })
  })

  // A descending range is a supported axis mode; a collapsed [1000, 1000] log domain would put
  // every value on one pixel and break invert (hover, tooltips, rect-zoom).
  test(`mirrors a log axis on a descending domain instead of collapsing it`, () => {
    const values = [1, 10, 100, 1000]
    const ascending = create_scale(`log`, [1, 1000], [0, 300])
    const descending = create_scale(`log`, [1000, 1], [0, 300])
    const px_of = (scale: (val: number) => number) => values.map((val) => scale(val))
    // decade-per-100px, to float dust: d3's log scale does not land exactly on 100
    for (const [idx, pixel_x] of px_of(ascending).entries())
      expect(pixel_x).toBeCloseTo(idx * 100, 9)
    const mirrored = px_of(ascending).toReversed()
    for (const [idx, pixel_x] of px_of(descending).entries())
      expect(pixel_x).toBeCloseTo(mirrored[idx], 9)
    // invert has to stay live too: the geometric midpoint of the decade span sits mid-range
    expect(descending.invert(150)).toBeCloseTo(Math.sqrt(1000), 10)
  })

  // A descending value_range asks for the largest value to draw the smallest marker. The
  // arcsinh branch clamps by hand, not through d3's .clamp(true), so descending radius bounds
  // collapsed it to a constant. 1000 is out of domain: it clamps to the end, not past it.
  const ends = [1, 100, 1000]
  test.each<[ScaleType, [number | null, number | null], Vec2, number[], number[]]>([
    [`log`, [1, 100], [2, 10], [1, 10, 100], [2, 6, 10]],
    // one-sided ranges fill the unset end from the data range [1, 100]
    [`linear`, [null, 51], [2, 10], [0, 26, 51, 100], [2, 6, 10, 10]],
    [`linear`, [51, null], [2, 10], [0, 51, 75.5, 100], [2, 2, 6, 10]],
    // an unset end landing past the set one extends away from it: data past it clamp there
    [`linear`, [null, 0.5], [2, 10], [1, 50, 100], [10, 10, 10]],
    [`log`, [200, null], [2, 10], [1, 100], [2, 2]],
    [`log`, [0, 100], [2, 10], [1, 10, 100], [2, 6, 10]], // non-positive log end: unset
    [`log`, [100, 1], [2, 10], [1, 10, 100], [10, 6, 2]],
    [`linear`, [1, 100], [10, 2], ends, [10, 2, 2]],
    [`arcsinh`, [1, 100], [10, 2], ends, [10, 2, 2]],
    [`log`, [1, 100], [10, 2], ends, [10, 2, 2]],
  ])(
    `%s size scale over value_range %j, radius_range %j`,
    (type, value_range, radius_range, values, expected) => {
      const radius = create_size_scale({ type, value_range, radius_range }, [1, 100])
      expect(values.map(radius)).toStrictEqual(expected)
    },
  )

  describe(`log_floor_scale`, () => {
    test(`returns non-log scales untouched`, () => {
      const scale = scaleLinear().domain([-5, 5]).range([0, 100])
      for (const scale_type of [`linear`, `arcsinh`] as const) {
        expect(log_floor_scale(scale, scale_type, scale.domain())).toBe(scale)
      }
    })

    // the floor comes from the domain's smaller end, whatever its order
    test.each<[string, Vec2, number, number]>([
      [`in range`, [1, 1000], 10, 10],
      [`at floor`, [1, 1000], 1, 1],
      [`below floor`, [1, 1000], 0.5, 1],
      [`zero`, [1, 1000], 0, 1],
      [`negative`, [1, 1000], -3, 1],
      [`zero on an unordered domain`, [1000, 1], 0, 1],
    ])(`log: %s, domain %j, value %d maps like %d`, (_desc, domain, value, clamped) => {
      const scale = scaleLog().domain(domain).range([300, 0])
      expect(log_floor_scale(scale, `log`, domain)(value)).toBe(scale(clamped))
    })
  })

  describe(`collect_scale_ranges / collect_size_range`, () => {
    test.each([
      [`plain arrays`, [{ size_values: [1, 2, 3] }, { size_values: [4] }], [1, 4]],
      [`skips null/NaN/Infinity`, [{ size_values: [1, null, NaN, Infinity, 5] }], [1, 5]],
      [`typed arrays`, [{ size_values: new Float32Array([2, 8]) }], [2, 8]],
      [`null series and missing sizes`, [null, undefined, {}, { size_values: null }], [0, 1]],
    ])(`%s`, (_desc, series, expected) => {
      expect(collect_size_range(series)).toStrictEqual(expected)
      // the size-only pass matches the combined colour+size pass
      expect(collect_scale_ranges(series).size_range).toStrictEqual(expected)
    })

    test(`colour extent ignores nulls and non-finite values`, () => {
      const read_sizes = vi.fn(() => [2, 4])
      const series = [
        {
          color_values: [3, null, NaN, 9],
          get size_values() {
            return read_sizes()
          },
        },
        null,
        { color_values: new Float64Array([-1, Infinity]) },
      ]
      const color_only = collect_series_extent(series, `color_values`)
      expect(read_sizes).not.toHaveBeenCalled()
      const { color_extent, color_range } = collect_scale_ranges(series)
      expect(color_only).toStrictEqual(color_extent)
      expect(color_extent).toStrictEqual({ min: -1, max: 9, min_positive: 3, n_finite: 3 })
      expect(color_range).toStrictEqual([-1, 9])
      expect(collect_scale_ranges([{}]).color_range).toStrictEqual([0, 1])
      // log scales floor at the smallest positive value, not the non-positive min
      expect(collect_scale_ranges(series, { color: `log` }).color_range).toStrictEqual([3, 9])
      expect(collect_scale_ranges([{}], { color: `log` }).color_range).toStrictEqual([0, 1])
    })

    test.each([
      [`log`, [0, 1, 100], [1, 100]],
      [`log`, [-5, 0], [-5, 0]],
      [`linear`, [0, 1, 100], [0, 100]],
      [{ type: `arcsinh`, threshold: 1 }, [0, 1, 100], [0, 100]],
    ] as const)(`%o size range of %j is %j`, (scale_type, size_values, expected) => {
      const series = [{ size_values: [...size_values] }]
      expect(collect_size_range(series, scale_type)).toStrictEqual(expected)
      expect(collect_scale_ranges(series, { size: scale_type }).size_range).toStrictEqual(
        expected,
      )
    })
  })

  describe(`generate_log_ticks`, () => {
    // oxfmt-ignore
    test.each([
      { min: 0.1, max: 1000, ticks: 5, expected: [0.1, 1, 10, 100, 1000] },
      // under three decades with a generous count: 1-2-5 mantissas
      { min: 1, max: 10, ticks: 8, expected: [1, 2, 5, 10] },
      { min: 1, max: 50, ticks: 8, expected: [1, 2, 5, 10, 20, 50] },
      // decades are counted from the bounds' ratio, not their rounded-out powers of ten
      { min: 0.5, max: 50, ticks: 10, expected: [0.5, 1, 2, 5, 10, 20, 50] },
      { min: 2, max: 400, ticks: 8, expected: [2, 5, 10, 20, 50, 100, 200] },
      // same span, small count: powers of ten only
      { min: 1, max: 50, ticks: 5, expected: [1, 10] },
      // sub-decade domains fall back to d3 mantissa ticks inside the domain, every other one
      // when all of them overshoot the count by more than one
      { min: 2, max: 8, ticks: 5, expected: [2, 4, 6, 8] },
      { min: 0.2, max: 0.8, ticks: 5, expected: [0.2, 0.4, 0.6, 0.8] },
      { min: 1.5, max: 1.6, ticks: 5, expected: [1.5, 1.52, 1.54, 1.56, 1.58, 1.6] },
      // under two powers of ten in range, d3's fine ticks or their 1-2-5 mantissas, whichever
      // is closer to the count (d3 alone gave 17 ticks on [0.0184, 0.993] for 6 or even 2)
      { min: 0.5, max: 5, ticks: 10, expected: [0.5, 0.6, 0.7, 0.8, 0.9, 1, 2, 3, 4, 5] },
      { min: 50, max: 500, ticks: 6, expected: [50, 100, 200, 500] },
      { min: 0.0184, max: 0.993, ticks: 6, expected: [0.02, 0.05, 0.1, 0.2, 0.5] },
      { min: 0.0184, max: 0.993, ticks: 2, expected: [0.02, 0.1, 0.5] },
      // narrow domains straddling a power of ten must not emit ticks past max
      { min: 0.92, max: 0.99, ticks: 5, expected: [0.92, 0.94, 0.96, 0.98] },
      // a generous count on a domain holding fewer than two 1-2-5 mantissas must still
      // produce ticks (the mantissa list alone was [] for [0.92, 0.99] and [7, 8], [2] for [2, 3])
      { min: 0.92, max: 0.99, ticks: 8, expected: [0.92, 0.93, 0.94, 0.95, 0.96, 0.97, 0.98, 0.99] },
      { min: 7, max: 8, ticks: 8, expected: [7, 7.2, 7.4, 7.6, 7.8, 8] },
      { min: 2, max: 3, ticks: 8, expected: [2, 2.2, 2.4, 2.6, 2.8, 3] },
      // non-positive bounds clamp to LOG_EPS before the power scan
      { min: -10, max: 100, ticks: 5, expected: [1e-8, 1e-6, 1e-4, 0.01, 1, 100] },
      // past count + 1 decades, every n-th power whose exponent is a multiple of n
      { min: 1e-12, max: 1, ticks: 5, expected: [1e-12, 1e-9, 1e-6, 1e-3, 1] },
      { min: 1e-8, max: 1e8, ticks: 4, expected: [1e-8, 1e-4, 1, 1e4, 1e8] },
      // without a count (plot axes) every decade, their tick layout thins labels; never < 2 powers
      { min: 1e-3, max: 1e3, ticks: undefined, expected: [1e-3, 0.01, 0.1, 1, 10, 100, 1000] },
      { min: 10, max: 1000, ticks: 1, expected: [10, 100, 1000] },
      { min: 1e-20, max: 1e-18, ticks: 5, expected: [1e-20, 1e-19, 1e-18] },
    ])(`log ticks: $min to $max (ticks=$ticks)`, ({ min, max, ticks, expected }) => {
      const result = generate_log_ticks(min, max, ticks)
      expect(result).toHaveLength(expected.length)
      result.forEach((tick, idx) =>
        expect(Math.abs(tick - expected[idx])).toBeLessThanOrEqual(
          32 * Number.EPSILON * expected[idx],
        ),
      )
    })

    // 1-2-5 mantissas only replace sparser ticks: [2, 8] with 10 ticks gave [2, 5] while 5
    // gave [2..8], and [0.3, 3] with 10 gave [0.5, 1, 2]
    test.each([
      [2, 8],
      [0.3, 3],
      [0.5, 5],
      [50, 500],
      [1, 50],
      [1, 10],
      [0.92, 0.99],
    ])(`asking for more ticks on [%s, %s] never returns fewer`, (min, max) => {
      const counts = [2, 4, 5, 6, 8, 10, 12].map(
        (count) => generate_log_ticks(min, max, count).length,
      )
      expect(counts).toStrictEqual(counts.toSorted((count_a, count_b) => count_a - count_b))
    })

    test.each([100, 7, 1, 0.001])(
      `collapsed domain at %s ticks only that value, like its collapsed axis scale`,
      (value) => {
        for (const count of [undefined, 5, 10])
          expect(generate_log_ticks(value, value, count)).toStrictEqual([value])
      },
    )
  })

  describe(`generate_log_minor_ticks`, () => {
    // oxfmt-ignore
    test.each([
      // one decade: 2..9 between the majors 1 and 10
      { min: 1, max: 10, majors: [1, 10], expected: [2, 3, 4, 5, 6, 7, 8, 9] },
      // partial decades are clipped to the domain
      { min: 0.25, max: 3, majors: [1], expected: [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 2, 3] },
      // tiny values: exact decimal mantissas, not 3 * 1e-13 dust
      { min: 1e-13, max: 1e-12, majors: [1e-13, 1e-12], expected: [2e-13, 3e-13, 4e-13, 5e-13, 6e-13, 7e-13, 8e-13, 9e-13] },
      // huge values
      { min: 1e20, max: 1e21, majors: [1e20, 1e21], expected: [2e20, 3e20, 4e20, 5e20, 6e20, 7e20, 8e20, 9e20] },
      // 5 to 8 decades thin to 2 and 5
      { min: 1, max: 1e6, majors: generate_log_ticks(1, 1e6), expected: [2, 5, 20, 50, 200, 500, 2e3, 5e3, 2e4, 5e4, 2e5, 5e5] },
      // past 8 decades only the powers of ten the (here unstrided) majors skip: none
      { min: 1e-6, max: 1e6, majors: generate_log_ticks(1e-6, 1e6), expected: [] },
    ])(`[$min, $max]`, ({ min, max, majors, expected }) => {
      const result = generate_log_minor_ticks([min, max], majors)
      expect(result).toHaveLength(expected.length)
      result.forEach((tick, idx) =>
        expect(Math.abs(tick - expected[idx])).toBeLessThanOrEqual(4 * Number.EPSILON * expected[idx]),
      )
      // exact decimals where the mantissa is exact
      if (min === 1e-13) expect(result[1]).toBe(3e-13)
    })

    test(`fills powers of ten skipped by strided majors and never repeats a major`, () => {
      const majors = generate_log_ticks(1e-12, 1, 5) // [1e-12, 1e-9, 1e-6, 1e-3, 1]
      const minors = generate_log_minor_ticks([1e-12, 1], majors)
      expect(minors.map((tick) => Math.round(Math.log10(tick)))).toStrictEqual([
        -11, -10, -8, -7, -5, -4, -2, -1,
      ])
      // descending domains work the same
      expect(generate_log_minor_ticks([10, 1], [1, 10])).toStrictEqual([
        2, 3, 4, 5, 6, 7, 8, 9,
      ])
      // 1-2-5 majors are excluded from the minors
      expect(generate_log_minor_ticks([1, 10], [1, 2, 5, 10])).toStrictEqual([
        3, 4, 6, 7, 8, 9,
      ])
    })

    test.each([
      [[0, 10]],
      [[-1, 10]],
      [[5, 5]],
      [[1, Infinity]],
      [[1e-300, 1e300]], // 600 decades: over max_count, none rather than a solid band
      [[1e-100, 1e40], [1]], // 140 one-per-decade minors also paint a band
    ] as [Vec2, number[]?][])(`returns no minor ticks for %j`, (domain, majors = []) => {
      expect(generate_log_minor_ticks(domain, majors)).toStrictEqual([])
    })
  })

  describe(`derived_scale`, () => {
    const hc = 1239.84198 // eV nm
    const energy_to_wavelength = {
      forward: (energy: number) => hc / energy,
      inverse: (nm: number) => hc / nm,
    }
    const two_theta_to_d = {
      // Cu K-alpha: d = lambda / (2 sin theta)
      forward: (two_theta: number) => 1.5406 / (2 * Math.sin((two_theta * Math.PI) / 360)),
      inverse: (d_spacing: number) => (360 / Math.PI) * Math.asin(1.5406 / (2 * d_spacing)),
    }
    const inverse_temperature = {
      forward: (temp: number) => 1000 / temp,
      inverse: (inv: number) => 1000 / inv,
    }
    const linear_map = {
      forward: (val: number) => 3 * val + 2,
      inverse: (val: number) => (val - 2) / 3,
    }
    // a nice number: mantissa 1, 2, 2.5 or 5 times a power of ten (d3's linear tick steps
    // give multiples of those; check the tick is an integer multiple of a 1-2-5 step)
    const is_nice_multiple = (ticks: number[]) => {
      // descending derived domains (decreasing maps) tick in descending order
      const step = Math.abs(ticks[1] - ticks[0])
      const mantissa = step / 10 ** Math.floor(Math.log10(step))
      const nice_step = [1, 2, 2.5, 5, 10].some((nice) => Math.abs(mantissa - nice) < 1e-9)
      return (
        nice_step &&
        ticks.every((tick) => Math.abs(tick / step - Math.round(tick / step)) < 1e-6)
      )
    }
    // oxfmt-ignore
    test.each([
      { name: `energy -> wavelength`, map: energy_to_wavelength, domain: [1.5, 6] as Vec2, decreasing: true },
      { name: `2theta -> d-spacing`, map: two_theta_to_d, domain: [10, 90] as Vec2, decreasing: true },
      { name: `T -> 1000/T`, map: inverse_temperature, domain: [300, 1200] as Vec2, decreasing: true },
      { name: `linear increasing`, map: linear_map, domain: [-4, 7] as Vec2, decreasing: false },
    ])(`$name: nice derived ticks placed via inverse`, ({ map, domain, decreasing }) => {
      const base = scaleLinear().domain(domain).range([50, 650])
      const scale = derived_scale(base, map)
      const [lo, hi] = scale.domain()
      expect([lo, hi]).toStrictEqual([map.forward(domain[0]), map.forward(domain[1])])
      expect(lo > hi).toBe(decreasing)
      const ticks = scale.ticks(8)
      expect(ticks.length).toBeGreaterThanOrEqual(3)
      expect(is_nice_multiple(ticks)).toBe(true)
      for (const tick of ticks) {
        // inside the derived domain, round-tripping within 1e-12 relative
        expect(tick).toBeGreaterThanOrEqual(Math.min(lo, hi))
        expect(tick).toBeLessThanOrEqual(Math.max(lo, hi))
        const base_value = map.inverse(tick)
        // relative to the tick, or to the domain span for a tick at 0
        const scale_ref = Math.max(Math.abs(tick), Math.abs(hi - lo))
        expect(Math.abs(map.forward(base_value) - tick)).toBeLessThanOrEqual(1e-12 * scale_ref)
        // positioned where the base scale puts its preimage, and the pixel inverts back
        expect(scale(tick)).toBe(base(base_value))
        const pixel = scale(tick)
        expect(Math.abs(scale.invert(pixel) - tick)).toBeLessThanOrEqual(1e-12 * scale_ref)
      }
      // a decreasing map runs its derived ticks right to left
      const pixels = ticks.toSorted((left, right) => left - right).map(scale)
      const ascending = pixels.every((px, idx) => idx === 0 || px > pixels[idx - 1])
      expect(ascending).toBe(!decreasing)
      // the base is copied: later changes to it don't move the derived axis
      base.domain([0, 1])
      expect(scale.domain()).toStrictEqual([lo, hi])
    })

    test(`domain/range setters and copy act on the base preimage`, () => {
      const base = scaleLinear().domain([1, 2]).range([0, 100])
      const scale = derived_scale(base, energy_to_wavelength)
      scale.domain([800, 400])
      expect(scale.domain().map((nm) => Math.round(nm))).toStrictEqual([800, 400])
      scale.range([10, 20])
      expect(scale.range()).toStrictEqual([10, 20])
      expect(scale(800)).toBeCloseTo(10, 12)
      const copy = scale.copy()
      copy.range([0, 1])
      expect(scale.range()).toStrictEqual([10, 20])
    })

    test(`log tick scheme gives decades in derived units; a pole at a bound shrinks the domain`, () => {
      const base = scaleLog().domain([0.01, 100]).range([0, 500])
      const ticks = derived_scale(base, energy_to_wavelength, `log`).ticks()
      expect(ticks.map((tick) => Math.round(Math.log10(tick)))).toStrictEqual([2, 3, 4, 5])
      // hc / 0 is not finite: the domain ends at the outermost finite sample, x = 5/64
      const at_zero = scaleLinear().domain([0, 5]).range([0, 1])
      const from_zero = derived_scale(at_zero, energy_to_wavelength)
      expect(from_zero.domain()).toStrictEqual([hc / (5 / 64), hc / 5])
      expect(from_zero.ticks(5)).toStrictEqual([14000, 12000, 10000, 8000, 6000, 4000, 2000])
    })

    // forward must be finite and monotonic over the whole x view, not just at its ends: a pole
    // inside it (1240 / x across 0) or a turning point gives no derived domain or ticks
    test.each([
      [`pole at 0`, energy_to_wavelength, [-1, 1]],
      [`pole off-center`, energy_to_wavelength, [-1, 3]],
      [`turning point`, { forward: (val: number) => val ** 2, inverse: Math.sqrt }, [-2, 3]],
      [
        `NaN inside`,
        {
          forward: (val: number) => (val > 1 && val < 2 ? NaN : val),
          inverse: (val: number) => val,
        },
        [0, 3],
      ],
    ] as const)(`%s: non-monotonic forward gives no ticks`, (_name, map, domain) => {
      const scale = derived_scale(scaleLinear().domain(domain).range([0, 600]), map)
      expect(scale.domain().every(Number.isFinite)).toBe(false)
      expect(scale.ticks(8)).toStrictEqual([])
    })

    test(`create_axis_scales builds a derived x2 over x, rejecting a time x axis`, () => {
      const unit: Vec2 = [0, 1]
      const ranges = { x: [250, 1000] as Vec2, x2: unit, y: unit, y2: unit }
      const pad = { l: 10, r: 10, t: 10, b: 10 }
      const axes = { x: {}, x2: { derive: inverse_temperature }, y: {}, y2: {} }
      // x2's own range plays no part in the derived scale
      const scales = create_axis_scales(axes, ranges, pad, 220, 100)
      expect(scales.x2.domain()).toStrictEqual([4, 1])
      expect(scales.x2(2)).toBe(scales.x(500))
      const time_axes = { ...axes, x: { scale_type: `time` as const } }
      expect(() => create_axis_scales(time_axes, ranges, pad, 100, 100)).toThrow(
        `x2_axis.derive needs a numeric x axis, got scale_type 'time'`,
      )
    })
  })

  describe(`generate_ticks`, () => {
    type Ymd = [number, number, number]
    type TimeTickCase = { ticks: TicksOption; start: Ymd; end: Ymd; expected: Ymd[] }
    const weekly: Ymd[] = [1, 8, 15, 22, 29].map((day) => [2023, 0, day])
    // oxfmt-ignore
    test.each<TimeTickCase>([
      // count request: d3 picks a nice interval, here monthly over 2.5 months
      { ticks: 5, start: [2023, 0, 1], end: [2023, 2, 15], expected: [[2023, 0, 1], [2023, 1, 1], [2023, 2, 1]] },
      { ticks: `month`, start: [2023, 0, 15], end: [2023, 5, 10], expected: [1, 2, 3, 4, 5].map((month) => [2023, month, 1]) },
      { ticks: `year`, start: [2020, 5, 15], end: [2025, 2, 10], expected: [2021, 2022, 2023, 2024, 2025].map((year) => [year, 0, 1]) },
      { ticks: `day`, start: [2023, 0, 30], end: [2023, 1, 3], expected: [[2023, 0, 30], [2023, 0, 31], [2023, 1, 1], [2023, 1, 2], [2023, 1, 3]] },
      // short spans: d3 would tick weekly or daily and miss the month/year start inside
      { ticks: `month`, start: [2023, 0, 25], end: [2023, 1, 4], expected: [[2023, 1, 1]] },
      { ticks: `month`, start: [2023, 0, 3], end: [2023, 0, 28], expected: [] },
      { ticks: `year`, start: [2023, 11, 28], end: [2024, 0, 3], expected: [[2024, 0, 1]] },
      { ticks: `year`, start: [2023, 11, 1], end: [2025, 0, 1], expected: [[2024, 0, 1], [2025, 0, 1]] },
      { ticks: `year`, start: [2024, 1, 1], end: [2024, 10, 1], expected: [] },
      // negative number: interval in days
      { ticks: -7, start: [2023, 0, 1], end: [2023, 0, 29], expected: weekly },
      // reversed domain: the interval count must come from the sorted span, not domain[1]-domain[0]
      { ticks: -7, start: [2023, 0, 29], end: [2023, 0, 1], expected: weekly },
    ])(`time ticks for ticks=$ticks from $start`, ({ ticks, start, end, expected }) => {
      const domain: Vec2 = [new Date(...start).getTime(), new Date(...end).getTime()]
      const scale = scaleTime().domain(domain).range([0, 500])
      const result = generate_ticks(domain, `time`, ticks, scale)
      expect(result.map((tick) => new Date(tick))).toStrictEqual(
        expected.map((parts) => new Date(...parts)),
      )
    })

    // as d3's timeMonth: a 1st with no midnight ticks at 01:00, the next months at 00:00 again.
    // Needs the suite's TZ (America/Asuncion, pinned in vite.config.ts), whose clocks jumped
    // from 00:00 to 01:00 on 2017-10-01
    test(`month ticks return to local midnight after a DST change on the 1st`, () => {
      const domain: Vec2 = [new Date(2017, 8, 15).getTime(), new Date(2018, 1, 15).getTime()]
      const ticks = generate_ticks(domain, `time`, `month`, scaleTime().domain(domain))
      expect(
        ticks.map((tick) => [new Date(tick).getMonth(), new Date(tick).getHours()]),
      ).toStrictEqual([[9, 1], ...[10, 11, 0, 1].map((month) => [month, 0])])
    })

    // Stepping overshoots by float dust (3 * 0.1 = 0.30000000000000004), which PlotAxis's
    // in-domain check would hide, and a whole step past max is no tick
    test.each<[Vec2, number, number[]]>([
      [[0, 0.3], -0.1, [0, 0.1, 0.2, 0.3]],
      // the min bound on a step multiple keeps its tick: -0.3 / 0.1 rounds to -2.9999999999999996
      [[-0.3, 0], -0.1, [-0.3, -0.2, -0.1, 0]],
      [[0.7, 1.3], -0.3, [0.9, 1.2]],
      [[0.7, 1], -0.1, [0.7, 0.8, 0.9, 1]],
      [[-1000, -997.001], -1, [-1000, -999, -998]],
      [[-2, -0.001], -1, [-2, -1]],
    ])(`interval ticks stay inside %j at step %d`, (domain, ticks, expected) => {
      const scale = scaleLinear().domain(domain).range([0, 500])
      const result = generate_ticks(domain, `linear`, ticks, scale)
      expect(result.every((tick) => math.in_range(tick, domain))).toBe(true)
      expect(result.map((tick) => Number(tick.toFixed(12)))).toStrictEqual(expected)
    })

    const fine_steps = [0, 0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.6, 1.8, 2]
    // Ticks are rounded to 12 places so 0.6000000000000001 from interval stepping compares as 0.6
    type TickOptions = Parameters<typeof generate_ticks>[4]
    type TickCase = [string, Vec2, ScaleType, TicksOption | undefined, TickOptions, number[]]
    // only all-fractional ticks drop an integer format, so explicit mixed arrays keep it
    test.each([
      [[0.2, 0.4], `d`, undefined],
      [[0.25, 0.5], `,.0f`, undefined],
      [[0, 1, 2], `d`, `d`],
      [[0.1, 1, 1.1], `d`, `d`],
      [[0.2, 0.4], `.1f`, `.1f`],
      [[], `d`, `d`],
    ])(`tick_label_format(%j, %s) = %s`, (ticks, format, expected) => {
      expect(tick_label_format(ticks, format)).toBe(expected)
    })

    // oxfmt-ignore
    test.each<TickCase>([
      [`log powers of 10`, [1, 1000], `log`, 5, undefined, [1, 10, 100, 1000]],
      // array input is used as-is, even under an integer format
      [`array input`, [0, 100], `linear`, [10, 30, 50], undefined, [10, 30, 50]],
      [`array input under an integer format`, [0, 2], `linear`, [0.5, 1.5], { format: `d` }, [0.5, 1.5]],
      // repeats drop (keyed tick lists throw on one); order and out-of-range positions are the caller's
      [`array input drops repeats only`, [0, 10], `linear`, [5, 5, 20, -3], undefined, [5, 20, -3]],
      [`object keys spelling one value twice`, [0, 1], `linear`, { '0.5': `a`, '0.50': `b`, 1: `c` } as Record<number, string>, undefined, [0.5, 1]],
      [`blank object keys`, [0, 1], `linear`, { '': `a`, ' ': `b`, 1: `c` } as Record<number, string>, undefined, [1]],
      // object input: out-of-domain and non-finite keys drop, the rest sort ascending
      [`object input filters out-of-domain, sorts`, [0, 100], `linear`, { 50: `A`, 10: `B`, 150: `C`, 90: `D`, [-10]: `E`, 30: `F` }, undefined, [10, 30, 50, 90]],
      [`object input filters non-finite values`, [0, 100], `linear`, { 25: `A`, 50: `B`, NaN: `C`, 75: `D`, [Infinity]: `E` }, undefined, [25, 50, 75]],
      [`object input on a reversed domain`, [100, 0], `linear`, { 80: `A`, 20: `B`, 150: `C`, 50: `D` }, undefined, [20, 50, 80]],
      [`negative count is a fixed interval`, [0, 100], `linear`, -10, undefined, [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]],
      [`fractional interval`, [0, 1], `linear`, -0.2, undefined, [0, 0.2, 0.4, 0.6, 0.8, 1]],
      // reversed (descending) domains are first-class: an interval must still emit ticks
      [`interval on a descending domain`, [10, 0], `linear`, -2, undefined, [0, 2, 4, 6, 8, 10]],
      [`explicit count wins over default_count`, [0, 100], `linear`, 5, { default_count: 2 }, [0, 20, 40, 60, 80, 100]],
      [`default_count applies without a ticks option`, [0, 100], `linear`, undefined, { default_count: 2 }, [0, 50, 100]],
      // an integer format rounds every label, so generated half steps would read `0, 1, 1, 2, 2`
      [`integer format keeps distinct integer ticks`, [0, 2], `linear`, 10, { format: `d` }, [0, 1, 2]],
      [`grouped integer format`, [0, 1], `linear`, 10, { format: `,d` }, [0, 1]],
      [`integer format on a descending domain`, [2, 0], `linear`, 10, { format: `d` }, [0, 1, 2]],
      // no integer fits a domain zoomed below one unit: keep the plain (decimal) ticks
      [`integer format with no integer to label`, [0.2, 0.8], `linear`, 6, { format: `d` }, [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]],
      // zero-precision fixed point prints integers too
      [`.0f is an integer format`, [0, 2], `linear`, 10, { format: `.0f` }, [0, 1, 2]],
      [`grouped .0f is an integer format`, [0, 1], `linear`, 10, { format: `,.0f` }, [0, 1]],
      [`.0% percent is not an integer format`, [0, 2], `linear`, 10, { format: `.0%` }, fine_steps],
      [`decimal format keeps fine steps`, [0, 2], `linear`, 10, { format: `.1f` }, fine_steps],
      [`time-style %d is not an integer format`, [0, 2], `linear`, 10, { format: `%d` }, fine_steps],
      // integer data (sample indices, counts) tick by whole units: fractional steps round onto
      // every integer, steps of 1+ stay as they are; positions and steps are the caller's
      [`integer data over a short span`, [-0.5, 2.5], `linear`, undefined, { integer: true }, [0, 1, 2]],
      [`fractional data over a short span`, [-0.5, 2.5], `linear`, undefined, undefined, [-0.5, 0, 0.5, 1, 1.5, 2, 2.5]],
      [`integer data on a descending domain`, [2.5, -0.5], `linear`, undefined, { integer: true }, [0, 1, 2]],
      [`integer data with a tick count`, [0, 2], `linear`, 10, { integer: true }, [0, 1, 2]],
      [`integer data over a wide span`, [0, 1000], `linear`, undefined, { integer: true }, [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]],
      [`integer data keeps a caller step`, [0, 1], `linear`, -0.25, { integer: true }, [0, 0.25, 0.5, 0.75, 1]],
      [`integer data keeps caller positions`, [0, 2], `linear`, [0.5, 1.5], { integer: true }, [0.5, 1.5]],
      [`integer data with no integer in range`, [0.2, 0.8], `linear`, 6, { integer: true }, [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]],
      [`integer data on a log axis`, [0.1, 10], `log`, undefined, { integer: true }, [0.1, 1, 10]],
      [`integer data on an arcsinh axis`, [0, 1], `arcsinh`, undefined, { integer: true }, [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]],
      [`linear count`, [0, 50], `linear`, 6, undefined, [0, 10, 20, 30, 40, 50]],
      [`degenerate linear domain`, [0, 0], `linear`, 5, undefined, [0]],
      [`degenerate arcsinh domain`, [3, 3], `arcsinh`, 10, undefined, [3]],
      [`arcsinh mixed range is symmetric around 0`, [-1000, 1000], `arcsinh`, 10, undefined, [-1000, -100, -10, -1, 0, 1, 10, 100, 1000]],
    ])(`%s`, (_name, domain, type, ticks, opts, expected) => {
      const range: Vec2 = [0, 500]
      const scale =
        type === `log`
          ? scaleLog().domain(domain).range(range)
          : type === `arcsinh`
            ? scale_arcsinh(1).domain(domain).range(range)
            : scaleLinear().domain(domain).range(range)
      const result = generate_ticks(domain, type, ticks, scale, opts)
      expect(result.map((tick) => Number(tick.toFixed(12)))).toStrictEqual(expected)
    })

    // oxfmt-ignore
    test.each<[string, ArrayLike<number | null | undefined>[], boolean]>([
      [`integers`, [[0, 1, 2]], true],
      [`a fraction`, [[0, 1, 2.5]], false],
      [`a fraction in a later column`, [Float64Array.of(1, 2), [3, 3.5]], false],
      [`non-finite values skipped`, [[NaN, null, undefined, Infinity, 3]], true],
      [`no finite value`, [[NaN, null]], false],
      [`no column`, [], false],
      [`large integers`, [[1e15, -(2 ** 40)]], true],
    ])(`integer_valued: %s`, (_name, columns, expected) => {
      expect(integer_valued(columns)).toBe(expected)
    })

    // A negative ticks option is a STEP, so its count rides on the domain: `ticks: -1` over
    // [0, 1e8] built 100,000,001 entries (~800 MB). Time intervals take the same step -> count
    // path. Local, not UTC: d3's year ticks land on local year starts, so 201 holds in any TZ.
    const centuries: Vec2 = [new Date(1900, 0, 1).getTime(), new Date(2100, 0, 1).getTime()]
    // oxfmt-ignore
    // last column: the exact tick count when the option is within the cap, else the throw
    test.each<[string, Vec2, TicksOption, ScaleType, string | number]>([
      [`interval past the cap`, [0, 1e8], -1, `linear`, `a tick interval of 1`],
      [`count past the cap`, [0, 1e8], 5e6, `linear`, `a tick count of 5000000`],
      [`interval within the cap`, [0, 1e8], -1e5, `linear`, 1001],
      [`time day interval past the cap`, centuries, `day`, `time`, `a tick interval of 1 day(s)`],
      [`time fractional day step past the cap`, centuries, -0.001, `time`, `a tick interval of 0.001 day(s)`],
      [`time year interval within the cap`, centuries, `year`, `time`, 201],
    ])(`%s`, (_name, domain, ticks, scale_type, expected) => {
      const scale = scaleLinear().domain(domain).range([0, 500])
      const generate = () => generate_ticks(domain, scale_type, ticks, scale)
      if (typeof expected === `number`) expect(generate()).toHaveLength(expected)
      else expect(generate).toThrow(expected)
    })
  })

  describe(`scale_arcsinh`, () => {
    test(`forward transform maps domain ends to range ends and 0 to the symmetric midpoint`, () => {
      const positive = scale_arcsinh(1).domain([0, 100]).range([0, 100])
      expect([positive(0), positive(100)]).toStrictEqual([0, 100])
      expect(positive(50)).toBeGreaterThan(0)
      expect(positive(50)).toBeLessThan(100)
      const symmetric = scale_arcsinh(1).domain([-100, 100]).range([0, 100])
      expect([symmetric(-100), symmetric(0), symmetric(100)]).toStrictEqual([0, 50, 100])
    })

    // oxfmt-ignore
    test.each([
      { threshold: 1, domain: [0, 100] as Vec2, values: [0, 1, 10, 50, 100] },
      { threshold: 1, domain: [-100, 100] as Vec2, values: [-100, -10, -1, 0, 1, 10, 100] },
      { threshold: 10, domain: [0, 1000] as Vec2, values: [0, 10, 100, 500, 1000] },
    ])(
      `inverse transform (threshold=$threshold, domain=$domain)`,
      ({ threshold, domain, values }) => {
        const scale = scale_arcsinh(threshold).domain(domain).range([0, 500])
        values.forEach((val) => {
          expect(scale.invert(scale(val))).toBeCloseTo(val, 8)
        })
      },
    )

    test(`a smaller threshold puts a value deeper into the log region`, () => {
      const pos_of_10 = (threshold: number) =>
        scale_arcsinh(threshold).domain([0, 1000]).range([0, 100])(10)
      expect(pos_of_10(1)).toBeGreaterThan(pos_of_10(100))
    })

    test(`ticks method delegates to generate_arcsinh_ticks with the scale threshold`, () => {
      const scale = scale_arcsinh(1).domain([-100, 100]).range([0, 500])
      const expected = [-100, -50, -20, -10, -5, 0, 5, 10, 20, 50, 100]
      expect(scale.ticks(10)).toStrictEqual(expected)
      expect(generate_arcsinh_ticks(-100, 100, 1, 10)).toStrictEqual(expected)
    })

    // scale_arcsinh and get_arcsinh_threshold share the validation, so one table covers both
    test.each([0, -1, NaN, Infinity])(`throws for invalid threshold %s`, (threshold) => {
      const error_msg = `arcsinh threshold must be a positive finite number, got ${threshold}`
      expect(() => scale_arcsinh(threshold)).toThrow(error_msg)
      expect(() => get_arcsinh_threshold({ type: `arcsinh`, threshold })).toThrow(error_msg)
    })

    test(`degenerate domain (d_min === d_max) returns midpoints`, () => {
      const scale = scale_arcsinh(1).domain([50, 50]).range([0, 100])
      for (const val of [0, 50, 100, -100]) expect(scale(val)).toBe(50) // range midpoint
      const scale2 = scale_arcsinh(1).domain([42, 42]).range([0, 100])
      for (const val of [0, 50, 100]) expect(scale2.invert(val)).toBe(42) // domain midpoint
    })
  })

  describe(`generate_arcsinh_ticks`, () => {
    // Ticks are rounded to 12 places so 0.6000000000000001 from linear stepping compares as 0.6
    // oxfmt-ignore
    test.each<[string, number, number, number, number, number[]]>([
      [`positive range: decades plus 2x/5x fill to reach count`, 0, 1000, 1, 10, [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]],
      [`negative range mirrors the positive path`, -1000, 0, 1, 10, [-1000, -500, -200, -100, -50, -20, -10, -5, -2, -1]],
      [`range within 2x threshold is spaced linearly`, 0, 1, 1, 5, [0, 0.2, 0.4, 0.6, 0.8, 1]],
      [`large threshold keeps the whole range linear`, 0, 100, 100, 8, [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]],
      // near-linear ticks land on round values, not raw (max - min) / count steps
      [`non-round domain within 2x threshold gets nice ticks`, 0.37, 1.9, 1, 5, [0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.6, 1.8]],
      [`mixed range near zero shares one nice step across zero`, -1.3, 1.7, 1, 5, [-1, -0.5, 0, 0.5, 1, 1.5]],
      // a low count over a wide mixed range keeps the outermost decades, not every one
      [`small count keeps spread-out outer ticks`, -100, 100, 1, 4, [-100, -10, 0, 10, 100]],
      // a view inside one decade holds at most one 1-2-5 multiple, which left the axis bare
      [`sub-decade view without a 1-2-5 multiple gets linear ticks`, 518, 663, 1, 5, [520, 540, 560, 580, 600, 620, 640, 660]],
      [`sub-decade view with one 1-2-5 multiple gets linear ticks`, 1272, 2100, 100, 5, [1400, 1600, 1800, 2000]],
      [`negative sub-decade view mirrors the linear ticks`, -47500, -33000, 1, 3, [-45000, -40000, -35000]],
      [`NaN bounds give no ticks`, NaN, NaN, 1, 5, []],
    ])(`%s`, (_name, min, max, threshold, count, expected) => {
      const ticks = generate_arcsinh_ticks(min, max, threshold, count)
      expect(ticks.map((tick) => Number(tick.toFixed(12)))).toStrictEqual(expected)
    })

    // raw domain extremes must not become ticks (long labels like 1325.8239811994677)
    test(`emits clean round ticks for a non-round domain, at any count`, () => {
      const [min, max] = [-1515.343730040983, 1325.8239811994677]
      const ticks = generate_arcsinh_ticks(min, max, 10, 10)
      for (const tick of ticks) expect(`${tick}`.length).toBeLessThanOrEqual(6)
      // still covers the range with powers of 10 on both sides of zero
      expect(Math.max(...ticks)).toBeGreaterThanOrEqual(1000)
      expect(Math.min(...ticks)).toBeLessThanOrEqual(-1000)
      // a small count snaps the larger-magnitude boundary to the nearest power of 10
      const few = generate_arcsinh_ticks(-1500, 1300, 10, 2)
      expect(few).not.toContain(-1500)
      expect(few).toStrictEqual(expect.arrayContaining([-1000, 0]))
    })

    // ±1 sit almost on 0 in arcsinh space, so their labels would overlap the zero tick
    test(`omits sub-threshold powers that would overlap the zero tick`, () => {
      const ticks = generate_arcsinh_ticks(-1000, 1000, 10, 10)
      expect(ticks).toContain(0)
      const min_nonzero = Math.min(...ticks.filter((tick) => tick !== 0).map(Math.abs))
      expect(min_nonzero).toBeGreaterThanOrEqual(10)
    })

    test.each([
      { min: 1000, max: -100, name: `mixed` },
      { min: 100, max: 0, name: `positive` },
      { min: 0, max: -100, name: `negative` },
      { min: 500, max: -500, name: `symmetric` },
    ])(`reversed domain ($name) [$min, $max] normalizes correctly`, ({ min, max }) => {
      const ticks = generate_arcsinh_ticks(min, max, 1, 8)
      const [lower, upper] = [Math.min(min, max), Math.max(min, max)]
      expect(ticks.every((tick) => tick >= lower && tick <= upper)).toBe(true)
      expect(ticks).toStrictEqual(generate_arcsinh_ticks(lower, upper, 1, 8))
    })
  })

  describe(`type helpers`, () => {
    test.each([
      [`linear`, `linear`, false, 1],
      [`log`, `log`, false, 1],
      [`arcsinh`, `arcsinh`, false, 1],
      [`time`, `time`, true, 1],
      [undefined, `linear`, false, 1],
      [{ type: `arcsinh` }, `arcsinh`, false, 1],
      [{ type: `arcsinh`, threshold: 10 }, `arcsinh`, false, 10],
      [{ type: `arcsinh`, threshold: 42 }, `arcsinh`, false, 42],
    ])(
      `get_scale_type_name(%j) = %s, is_time_scale = %s, get_arcsinh_threshold = %d`,
      (input, expected, expected_is_time, expected_threshold) => {
        const scale_type = input as ScaleType | undefined
        expect(get_scale_type_name(scale_type)).toBe(expected)
        expect(is_time_scale(scale_type)).toBe(expected_is_time)
        expect(get_arcsinh_threshold(scale_type)).toBe(expected_threshold)
      },
    )

    test.each([
      [`linear`, true],
      [`log`, true],
      [`arcsinh`, true],
      [`time`, true],
      [`foo`, false],
      [``, false],
      [`Linear`, false],
    ])(`is_scale_type_name(%s) = %s`, (input, expected) => {
      expect(is_scale_type_name(input)).toBe(expected)
    })
  })

  describe(`resolve_color_scale with arcsinh`, () => {
    const color_fn = (color_scale: ColorScale, auto_range: Vec2) =>
      resolve_color_scale(color_scale, auto_range).color_fn

    test(`rejects bare interpolator names`, () => {
      expect(() => color_fn(`Viridis` as never, [0, 1])).toThrow(
        `Unknown D3 color interpolator: Viridis`,
      )
    })

    test(`returns one color when domain min equals max`, () => {
      const scale = color_fn(
        { type: `arcsinh`, scheme: `interpolateViridis`, value_range: [50, 50] },
        [0, 100], // auto_color_range is ignored when value_range is provided
      )
      expect(new Set([0, 50, 100].map((val) => scale(val))).size).toBe(1)
    })

    test(`maps extreme values to distinct hex colors and near-zero to the midpoint`, () => {
      const scale = color_fn({ type: { type: `arcsinh`, threshold: 1 } }, [-1e12, 1e12])
      const [high, low, tiny, zero] = [1e10, -1e10, 1e-10, 0].map((val) => scale(val))
      for (const color of [high, low, tiny]) expect(color).toMatch(/^#[0-9a-f]{6}$/)
      expect(high).not.toBe(low)
      expect(tiny).toBe(zero) // 1e-10 is indistinguishable from 0 in arcsinh space
      // values around the threshold spread over distinct colors
      const spread = color_fn({ type: { type: `arcsinh`, threshold: 1 } }, [0, 1000])
      const colors = [0, 1, 10, 100, 1000].map((val) => spread(val))
      expect(new Set(colors).size).toBe(colors.length)
    })

    test.each([1e-10, 1e10, 0.001, 1000])(`handles threshold=%s`, (threshold) => {
      const scale = color_fn({ type: { type: `arcsinh`, threshold } }, [-100, 100])
      expect(scale(-100)).not.toBe(scale(100)) // boundaries differ
    })
  })

  // all-negative auto-range would otherwise produce an inverted [LOG_EPS, max<0] domain that
  // makes scaleSequentialLog return undefined for every value
  test.each([
    [[10, 1000], `all-positive`],
    [[-10, -1], `all-negative`],
    [[-5, 50], `mixed sign`],
  ] as [Vec2, string][])(`log color scale stays renderable over %j (%s)`, (values) => {
    const { color_fn } = resolve_color_scale({ type: `log` }, values)
    for (const val of [-1, 0, 1, Math.max(values[1], 1), 1e6])
      expect(color_fn(val)).toMatch(/^#[0-9a-f]{6}$/)
  })
})

test.each([`linear`, `log`, `arcsinh`] as const)(
  `clipped %s color scale matches legend endpoints, both ways round`,
  (type) => {
    const config = {
      scheme: `interpolateBlues`,
      palette_range: [0.3, 1] as Vec2,
      type,
    } as const
    const { color_fn: scale } = resolve_color_scale(config, [1, 100])
    const interpolate = color_interpolator(config)
    expect(scale(1)).toBe(interpolate(0))
    expect(scale(100)).toBe(interpolate(1))
    // out-of-range values clamp to the clipped ends instead of extrapolating past them
    expect([scale(0.5), scale(1e3)]).toStrictEqual([interpolate(0), interpolate(1)])
    // a descending palette_range runs the scheme backwards
    const reversed = resolve_color_scale({ ...config, palette_range: [1, 0.3] }, [1, 100])
    expect([reversed.color_fn(1), reversed.color_fn(100)]).toStrictEqual([
      interpolate(1),
      interpolate(0),
    ])
    // so does a descending value_range: its first end takes the palette start
    const descending = resolve_color_scale({ ...config, value_range: [100, 1] }, [0, 1])
    expect([descending.color_fn(100), descending.color_fn(1)]).toStrictEqual([
      interpolate(0),
      interpolate(1),
    ])
    expect(descending.color_scale.value_range).toStrictEqual([100, 1])
    // a degenerate range maps to the palette middle on every scale type
    const flat = resolve_color_scale({ ...config, value_range: [5, 5] }, [0, 1]).color_fn
    expect(flat(5)).toBe(interpolate(0.5))
    for (const palette_range of [
      [0.5, 0.5],
      [-0.1, 1],
      [0, 1.1],
    ] as Vec2[])
      expect(() => color_interpolator({ palette_range })).toThrow(`Invalid palette_range`)
  },
)

// midpoint takes the palette center, each side spread over its own half (piecewise linear in
// the type's spacing), and a midpoint past a range end leaves the range on one half. NaN marks
// an unmapped value, which gets no color (not RdBu's NaN color, black).
test.each<[ColorScaleConfig, Vec2, number, number]>([
  [{ midpoint: 0 }, [-50, 200], -50, 0],
  [{ midpoint: 0 }, [-50, 200], -25, 0.25],
  [{ midpoint: 0 }, [-50, 200], 0, 0.5],
  [{ midpoint: 0 }, [-50, 200], 100, 0.75],
  [{ midpoint: 0 }, [-50, 200], 200, 1],
  [{ midpoint: 0 }, [-50, 200], -1e3, 0], // clamped
  [{}, [200, -50], -Infinity, 1], // infinities clamp too
  [{ type: `log` }, [0.1, 100], Infinity, 1],
  [{ midpoint: 0 }, [200, -50], 100, 0.25], // descending runs the palette backwards
  [{ midpoint: 0 }, [50, 150], 50, 2 / 3], // range 0.5 widths above the midpoint
  [{ midpoint: 0 }, [50, 150], 150, 1],
  [{ midpoint: 0 }, [-150, -50], -50, 1 / 3],
  // a collapsed range: each side of the midpoint takes its palette end
  [{ midpoint: 0 }, [100, 100], 100, 1],
  [{ midpoint: 0 }, [100, 100], -5, 0],
  [{ midpoint: 0 }, [100, 100], 0, 0.5],
  [{ type: `arcsinh`, midpoint: 0 }, [1, 1], NaN, NaN],
  [{}, [100, 100], -Infinity, 0.5], // without a midpoint, every value mid-palette
  [{}, [0, NaN], 1, NaN], // a NaN range end maps nothing
  [{ symmetric: true }, [-50, 200], -50, 0.375], // range [-200, 200]
  [{ symmetric: true, midpoint: 10 }, [-50, 200], 10, 0.5],
  [{ type: `arcsinh`, symmetric: true }, [-50, 200], 0, 0.5],
  [{ symmetric: true }, [9, 1], 9, 0], // keeps a descending range's direction
  // data past a single set end take its color: the unset end extends away, never flipping
  [{ value_range: [null, 1] }, [2, 10], 2, 1],
  [{ value_range: [0, null] }, [-5, -1], -1, 0],
  [{ type: `log`, value_range: [10, null] }, [0.001, 5], 5, 0],
  // descending data keep their direction: [10, 5], then [20, 12] extended past the set end
  [{ value_range: [null, 5] }, [10, 2], 10, 0],
  [{ value_range: [null, 12] }, [10, 2], 15, 0.625],
  // a symmetric range ending below its midpoint (0) covers only part of the lower palette
  // half: [-10, -2]
  [{ symmetric: true, value_range: [null, -2] }, [1, 9], -2, 0.4],
  // ratio data: 1 sits a third up the log range [0.1, 100], 10 halfway up the upper half
  [{ type: `log`, midpoint: 1 }, [0.1, 100], 1, 0.5],
  [{ type: `log`, midpoint: 1 }, [0.1, 100], 10, 0.75],
  [{ type: `log`, midpoint: 1 }, [0.1, 100], 0, NaN],
  [{ type: `log` }, [0.1, 100], -1, NaN], // no log image
  [{}, [-1, 1], NaN, NaN],
])(`resolve_color_scale(%j over %j).position(%d) = %d`, (config, data, value, expected) => {
  const scale = resolve_color_scale({ scheme: `interpolateRdBu`, ...config }, data)
  const pos = scale.position(value)
  // 1e-12 absorbs the log/asinh round-off (~1e-16 per op) while catching any mapping error
  expect(Math.abs(pos - expected) < 1e-12 ? expected : pos).toStrictEqual(expected)
  // unmapped values get no color, except log's non-positive ones: those take the low end
  const color = Number.isNaN(pos)
    ? value <= 0
      ? scale.color_at(0)
      : undefined
    : scale.color_at(pos)
  expect(scale.color_fn(value)).toBe(color)
})

test(`palette_range [1, 0] flips a symmetric RdBu scale so positive is red`, () => {
  const config: ColorScale = {
    scheme: `interpolateRdBu`,
    symmetric: true,
    palette_range: [1, 0],
  }
  const { color_fn } = resolve_color_scale(config, [-50, 200])
  expect([200, 0, -200].map(color_fn)).toStrictEqual(
    [0, 0.5, 1].map(color_interpolator(`interpolateRdBu`)),
  )
})

test.each<[ColorScaleConfig, string]>([
  [{ type: `log`, symmetric: true }, `symmetric needs a linear or arcsinh scale, got log`],
  [{ type: `time`, symmetric: true }, `symmetric needs a linear or arcsinh scale, got time`],
  [{ midpoint: NaN }, `midpoint must be a finite number (> 0 on log scales), got NaN`],
  [{ midpoint: Infinity }, `got Infinity`],
  [{ midpoint: `0` as never }, `got 0`],
  [{ type: `log`, midpoint: 0, value_range: [1, 10] }, `got 0`],
])(`resolve_value_range(%j) throws %s`, (config, message) => {
  expect(() => resolve_value_range(config, [1, 10])).toThrow(message)
})

test.each<[ColorScale, Vec2]>([
  [`interpolateViridis`, [1, 9]],
  [{ value_range: [2, 5] }, [2, 5]],
  [{ value_range: [null, 5] }, [1, 5]],
  [{ value_range: [2, null] }, [2, 9]],
  [{ value_range: [null, null] }, [1, 9]],
  [{ value_range: [-2, 5] }, [-2, 5]],
  // log scales treat non-positive ends as unset: they have no log image
  [{ type: `log`, value_range: [0, 5] }, [1, 5]],
  [{ type: `log`, value_range: [5, -2] }, [5, 9]],
  // symmetric widens only unset ends, to midpoint (default 0) ± the farther end's distance,
  // keeping the range's direction
  [{ symmetric: true }, [-9, 9]],
  [{ type: `arcsinh`, symmetric: true }, [-9, 9]],
  [{ symmetric: true, midpoint: 10 }, [1, 19]],
  [{ symmetric: true, value_range: [-2, null] }, [-2, 9]],
  // an unset end past the set one extends away from it (resolve_axis_range), never flipping
  [{ symmetric: true, value_range: [null, 0.5] }, [-7.5, 0.5]],
  [{ value_range: [null, 0] }, [-8, 0]],
  [{ value_range: [10, null] }, [10, 18]],
  [{ type: `log`, value_range: [20, null] }, [20, 180]],
  [{ symmetric: true, value_range: [-50, 200] }, [-50, 200]],
])(`resolve_value_range(%j) fills unset ends from the data`, (color_scale, expected) => {
  expect(resolve_value_range(color_scale, [1, 9])).toStrictEqual(expected)
  // a thunk auto range is computed only when an end is unset
  const auto_range = vi.fn((): Vec2 => [1, 9])
  expect(resolve_value_range(color_scale, auto_range)).toStrictEqual(expected)
  const fully_set =
    typeof color_scale === `object` &&
    color_scale.type !== `log` &&
    color_scale.value_range?.every((end) => end != null)
  expect(auto_range).toHaveBeenCalledTimes(fully_set ? 0 : 1)
  // resolve_color_scale maps the resolved ends to the palette ends
  const { color_fn, color_scale: resolved } = resolve_color_scale(color_scale, [1, 9])
  expect(resolved.value_range).toStrictEqual(expected)
  const interpolate = color_interpolator(color_scale)
  expect([color_fn(expected[0]), color_fn(expected[1])]).toStrictEqual([
    interpolate(0),
    interpolate(1),
  ])
})

// a log range extended past its set end over an auto range reaching 0 spans 1.1x, not
// max / LOG_EPS; one not extended keeps its auto end
test.each<[ColorScaleConfig, Vec2, Vec2]>([
  [{ type: `log`, value_range: [5, null] }, [0, 3], [5, 5.5]],
  [{ type: `log`, value_range: [null, 5] }, [3, -1], [5.5, 5]], // descending auto
  [{ type: `log`, value_range: [null, 5] }, [0, 3], [0, 5]],
])(`resolve_value_range(%j) over auto %j = %j`, (color_scale, auto, expected) => {
  expect(resolve_value_range(color_scale, auto)).toStrictEqual(expected)
})

// one end set or cleared, the other kept as stored (set or auto); both auto drop the range
test.each<
  [ColorScaleConfig[`value_range`], 0 | 1, number | null, ColorScaleConfig[`value_range`]]
>([
  [undefined, 1, 5, [null, 5]],
  [[0, null], 1, 5, [0, 5]],
  [[0, 5], 0, null, [null, 5]],
  [[null, 5], 1, null, undefined],
  [undefined, 0, null, undefined],
  [[2, 3], 0, -1, [-1, 3]],
])(`set_range_end(%j, %i, %s) = %j`, (value_range, end_idx, value, expected) => {
  const before = value_range && [...value_range]
  expect(set_range_end(value_range, end_idx, value)).toStrictEqual(expected)
  expect(value_range).toStrictEqual(before) // never mutates the stored range
})

// null = back to auto, undefined = keep the range (partial entry or non-finite value)
test.each<[string, boolean, number | null | undefined]>([
  [`2.5`, false, 2.5],
  [`-1e3`, false, -1000],
  [`  `, false, null],
  [``, true, undefined], // `-` or `1e` mid-typing reads as `` with badInput
  [`1e999`, false, undefined],
])(`range_input_end(value=%j, badInput=%s) = %s`, (value, badInput, expected) => {
  const input = Object.assign(document.createElement(`input`), { type: `number`, value })
  Object.defineProperty(input, `validity`, { value: { badInput } })
  expect(range_input_end(input)).toBe(expected)
})

const red_ramp = (fraction: number) => `rgb(${Math.round(fraction * 255)}, 0, 0)`
test.each<[ColorScale, string | null, ColorScale]>([
  [`interpolateViridis`, `interpolateViridis`, `interpolatePlasma`],
  [{ type: `log` }, `interpolateViridis`, { type: `log`, scheme: `interpolatePlasma` }],
  [
    { scheme: `interpolateBlues`, value_range: [0, 1] },
    `interpolateBlues`,
    { scheme: `interpolatePlasma`, value_range: [0, 1] },
  ],
  // null, MultiSelect's empty single value (undefined would trip its prop fallback)
  [{ scheme: red_ramp }, null, { scheme: `interpolatePlasma` }],
])(`scheme_name(%j) = %s; with_scheme swaps in Plasma`, (color_scale, name, swapped) => {
  expect(scheme_name(color_scale)).toBe(name)
  expect(with_scheme(color_scale, `interpolatePlasma`)).toStrictEqual(swapped)
  // a cleared pick leaves the scheme unset (the default) rather than null
  expect(with_scheme(color_scale, null)).toStrictEqual({
    ...to_color_scale_config(color_scale),
    scheme: undefined,
  })
})

test(`function schemes and bare names normalize to one config`, () => {
  expect(to_color_scale_config(`interpolateBlues`)).toStrictEqual({
    scheme: `interpolateBlues`,
  })
  const interpolate = color_interpolator({ scheme: red_ramp, palette_range: [0.5, 1] })
  expect([interpolate(0), interpolate(1)]).toStrictEqual([`rgb(128, 0, 0)`, `rgb(255, 0, 0)`])
})
