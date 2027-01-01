import type { DataSeries } from '#lib/plot/index.ts'
import { assert_series_lengths } from '#lib/plot/core/types.ts'
import {
  type CleaningConfig,
  type InvalidValueMode,
  clean_multi_series,
  clean_series,
  clean_xyz,
  detect_instability,
  smooth_moving_average,
} from '#lib/plot/core/data-cleaning.ts'
import { mount, unmount } from 'svelte'
import { describe, expect, it, onTestFinished, vi } from 'vite-plus/test'
import DataCleaningDemo from '../../../src/routes/(demos)/plot/data-cleaning/+page.svelte'
import { max_abs_error } from '../numeric-helpers.ts'
import { fire, form_controls } from '../setup.ts'

it(`updates the accessible highlighted example when cleaning options change`, async () => {
  const target = document.createElement(`div`)
  document.body.append(target)
  const component = mount(DataCleaningDemo, { target })
  onTestFinished(() => unmount(component))
  const example = target.querySelector(`[aria-label="Data cleaning example"]`)
  await vi.waitFor(() => expect(example?.querySelector(`.pl-k`)?.textContent).toBe(`import`))
  expect(example?.getAttribute(`tabindex`)).toBe(`0`)
  await fire(form_controls(target).control(`Apply Bounds`))
  await vi.waitFor(() => {
    expect(example?.getAttribute(`aria-busy`)).toBe(`false`)
    expect(example?.textContent).toContain(`bounds: { min: 0, max: 30, mode: 'clamp' }`)
  })
})

const linear = (length: number, slope = 1): { x: number[]; y: number[] } => {
  const coord_x = Array.from({ length }, (_, idx) => idx)
  return { x: coord_x, y: coord_x.map((val) => slope * val) }
}

// Linear ramp followed by exponentially growing oscillations
const unstable = (stable_length: number, unstable_length: number, growth_rate = 0.1) => {
  const coord_x = Array.from({ length: stable_length + unstable_length }, (_, idx) => idx)
  const coord_y = coord_x.map((val, idx) => {
    if (idx < stable_length) return val * 0.1
    const unstable_idx = idx - stable_length
    return val * 0.1 + Math.exp(growth_rate * unstable_idx) * Math.sin(unstable_idx * 2)
  })
  return { x: coord_x, y: coord_y }
}

const alternating = (length: number, high = 10) =>
  Array.from({ length }, (_, idx) => (idx % 2 ? high : 0))

// Series of y against its own index as x
const indexed = (coord_y: number[]) => ({ x: coord_y.map((_, idx) => idx), y: coord_y })
// Cleans y against its index and returns the x (= original index) values that survived
const kept_indices = (coord_y: number[], config: Parameters<typeof clean_series>[1]) =>
  clean_series(indexed(coord_y), { ...config, in_place: false }).series.x

describe(`detect_instability`, () => {
  it.each([0.5, 0.1, 1e-100, -1.1])(`doesn't truncate a linear ramp of slope %s`, (slope) => {
    const { x: xs, y: ys } = linear(100, slope)
    expect(detect_instability(xs, ys)).toMatchObject({
      detected: false,
      onset_index: -1,
      onset_x: NaN,
      method_scores: { derivative_variance: 0 },
    })
    ys.fill(NaN, 25, 27)
    expect(detect_instability(xs, ys)).toMatchObject({
      detected: false,
      onset_index: -1,
      onset_x: NaN,
      method_scores: { sign_changes: 0 },
    })
  })

  it.each([indexed([]), indexed([42]), indexed([1, 2, NaN, 4, 5, 6, 7, 8, 9])])(
    `returns the empty result below two windows ($y.length points)`,
    ({ x: xs, y: ys }) => {
      expect(detect_instability(xs, ys, { window_size: 5 })).toStrictEqual({
        detected: false,
        onset_index: -1,
        onset_x: NaN,
        combined_score: 0,
        method_scores: { derivative_variance: 0, amplitude_growth: 0, sign_changes: 0 },
      })
    },
  )

  it.each([0, -1, 1.5, Infinity, NaN])(`rejects detection window %s`, (window_size) => {
    expect(() => detect_instability([], [], { window_size })).toThrow(/window_size/)
  })

  const gapped = [0, 0, NaN, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1]
  it.each([
    { values: gapped, onset: 6, score: 4 / 3 },
    { values: gapped.map((val) => val * 1e-200), onset: 6, score: 4 / 3 }, // products underflow
    // An old sign change leaves as a new one enters.
    { values: [0, 1, 0, 1, 0, -1, 0, 1, 2, 3, 4], onset: -1, score: 1 },
  ])(`counts sign changes in $values`, ({ values, onset, score }) => {
    const result = detect_instability(
      values.map((_, idx) => idx * 2),
      values,
      { oscillation_weights: { derivative_variance: 0, amplitude_growth: 0 } },
    )
    expect(result).toMatchObject({
      detected: onset >= 0,
      onset_index: onset,
      onset_x: onset < 0 ? NaN : onset * 2,
      combined_score: score,
      method_scores: { sign_changes: score },
    })
  })

  it(`locates the first oscillation window after the ramp`, () => {
    const { x: xs, y: ys } = unstable(50, 50, 0.2)
    expect(detect_instability(xs, ys, { oscillation_threshold: 2 })).toMatchObject({
      detected: true,
      onset_index: 52,
      onset_x: 52,
    })
  })

  it.each([0, -0.5])(`excludes methods with weight %s`, (disabled) => {
    const { x: xs, y: ys } = unstable(30, 30, 0.3)
    const off = { derivative_variance: disabled, amplitude_growth: disabled }
    expect(
      detect_instability(xs, ys, { oscillation_weights: { ...off, sign_changes: disabled } }),
    ).toMatchObject({ detected: false, onset_index: -1, combined_score: 0 })
    const amplitude = detect_instability(xs, ys, {
      oscillation_weights: { ...off, amplitude_growth: 1 },
    })
    expect(amplitude.onset_index).toBe(32)
    expect(amplitude.combined_score).toBe(
      (amplitude.method_scores.amplitude_growth + amplitude.method_scores.sign_changes) / 2,
    )
  })

  it.each([1, 1e-100])(
    `detects a tenfold increase in alternating slopes at scale %s`,
    (scale) => {
      const { x: xs, y: ys } = indexed([
        ...alternating(50, scale),
        ...alternating(50, scale * 10),
      ])
      const result = detect_instability(xs, ys, {
        oscillation_weights: { sign_changes: 0, amplitude_growth: 0 },
      })
      // First window crossing the step: [1, -1, 1, -1, 10] has 17.5x the baseline variance.
      expect(result).toMatchObject({
        onset_index: 49,
        onset_x: 49,
        combined_score: 17.5,
        method_scores: { derivative_variance: 17.5 },
      })
    },
  )

  it(`compares the combined score against oscillation_threshold`, () => {
    // a clean ramp scores 0 on derivative variance (flat baseline) and sign changes, and
    // exactly 1x baseline amplitude (score 1/10), so combined = (0 + 0.1 + 0) / 3. No
    // method reports an onset, so only the threshold comparison can flag it
    const { x: coord_x, y: coord_y } = linear(100, 0.5)
    const low = detect_instability(coord_x, coord_y, { oscillation_threshold: 0.0001 })
    expect(low.combined_score).toBeCloseTo(0.1 / 3, 9)
    expect(low).toMatchObject({ detected: true, onset_index: -1 })
    expect(
      detect_instability(coord_x, coord_y, { oscillation_threshold: 0.05 }).detected,
    ).toBe(false)
    expect(
      detect_instability(coord_x, coord_y, {
        oscillation_weights: { sign_changes: -0.5 },
        oscillation_threshold: 0.06,
      }),
    ).toMatchObject({ detected: false, onset_index: -1, combined_score: 0.05 })
  })
})

describe(`smooth_moving_average`, () => {
  const min = Number.MIN_VALUE
  const max = Number.MAX_VALUE
  it.each([
    { values: [], window: 3, expected: [] },
    { values: [1, 2, 3, 4, 5], window: 1, expected: [1, 2, 3, 4, 5] },
    { values: [min, min], window: 3, expected: [min, min] },
    { values: [1e-300, 1e-300], window: Number.MAX_SAFE_INTEGER, expected: [1e-300, 1e-300] },
    { values: Array(3).fill(max / 3), window: 5, expected: Array(3).fill(max / 3) },
    { values: [max, max, max], window: 5, expected: [max, max, max] },
    { values: [1, 10, 1, 10, 1], window: 3, expected: [5.5, 4, 7, 4, 5.5] },
    { values: [1, 2, NaN, 4, 5], window: 3, expected: [1.5, 1.5, 3, 4.5, 4.5] },
    { values: [1, NaN, Infinity, NaN, 5], window: 3, expected: [1, 1, Infinity, 5, 5] },
  ])(`window $window over $values`, ({ values, window, expected }) => {
    const result = smooth_moving_average(values, window)
    expect(result).toStrictEqual(expected)
    expect(result).not.toBe(values)
    for (const indices of [[], values.map((_, idx) => idx).filter((idx) => idx % 2 === 0)]) {
      expect(smooth_moving_average(values, window, indices)).toStrictEqual(
        indices.map((idx) => expected[idx]),
      )
    }
  })

  it(`stays exact for huge magnitudes and after cancellation`, () => {
    const huge = Array<number>(1000).fill(1e306)
    expect(smooth_moving_average(huge, 3)).toStrictEqual(huge)
    expect(
      smooth_moving_average([1e16, -1e16, 1e16, -1e16, 1, 2, 3, 4, 5], 5).slice(6),
    ).toStrictEqual([3, 3.5, 4])
    expect(smooth_moving_average([1e100, 1e50, 1, -1e100, -1e50], 5)[2]).toBe(0.2)
    expect(smooth_moving_average([max, max, min, min, min], 3).slice(-2)).toStrictEqual([
      min,
      min,
    ])
    expect(smooth_moving_average([max, 8 * min, -max], 5)).toStrictEqual(
      Array(3).fill(3 * min),
    )
    const cutoff = 2 ** -1022 * 8
    expect(
      smooth_moving_average([max, -max, cutoff, -cutoff / 2, -cutoff / 2, 4 * min], 13),
    ).toStrictEqual(Array(6).fill(min))
    // reference: Python math.fsum / 65
    const wide = Array.from({ length: 65 }, (_, idx) => 10 ** (-300 + idx * 9))
    expect(smooth_moving_average(wide, 131)).toStrictEqual(
      Array(65).fill(1.5384615400000002e274),
    )
  })

  it.each([0, -1, 1.5, NaN, Infinity])(`rejects window %s`, (window) => {
    expect(() => smooth_moving_average([1, 2, 3], window)).toThrow(RangeError)
  })

  it.each([[-1], [3], [1, 1], [2, 0], [NaN], [1.5], Array<number>(1)])(
    `rejects invalid sample indices %j`,
    (...indices) => {
      expect(() => smooth_moving_average([1, 2, 3], 3, indices)).toThrow(RangeError)
    },
  )

  it(`processes wide windows with linear work`, () => {
    const values = Array.from({ length: 10_000 }, (_, idx) => idx)
    const finite_check = vi.spyOn(Number, `isFinite`)
    const result = smooth_moving_average(values, 501)
    const checks = finite_check.mock.calls.length
    finite_check.mockRestore()
    expect(checks).toBeLessThanOrEqual(3 * values.length)
    expect(result.slice(250, -250)).toStrictEqual(values.slice(250, -250))
    expect(result[0]).toBe(125)
    expect(result.at(-1)).toBe(9874)
  })
})

describe(`clean_series`, () => {
  it(`rejects misaligned raw values before cleaning`, () => {
    expect(() => clean_series({ id: `energy`, x: [0, 1], y: [2, 3], raw_y: [2] })).toThrow(
      `aligned arrays`,
    )
  })

  it.each([
    { values: [], kept: [] },
    { values: [10], kept: [0] },
    { values: [NaN, NaN, NaN], kept: [] },
    { values: [Infinity, -Infinity, Infinity], kept: [] },
    { values: [NaN, 1, 2, 3, NaN], kept: [1, 2, 3] },
  ])(`removes invalid points of $values`, ({ values, kept }) => {
    const removed = values.length - kept.length
    expect(clean_series(indexed(values))).toMatchObject({
      series: { x: kept, y: kept.map((idx) => values[idx]) },
      quality: { points_removed: removed, invalid_values_found: removed },
    })
  })

  it.each([false, true])(`keeps every aligned array in sync (in_place=%s)`, (in_place) => {
    const sample = (rows: number[], line_breaks: number[]): DataSeries => {
      const point_ids = rows.map((idx) => `abcde`[idx])
      return {
        x: rows,
        y: rows.map((idx) => [0, NaN, 4, 6, 8][idx]),
        raw_y: rows.map((idx) => [0, 2, 8, 12, 16][idx]),
        metadata: point_ids.map((id) => ({ id })),
        color_values: rows.map((idx) => idx + 1),
        size_values: rows.map((idx) => 10 * (idx + 1)),
        x_error: rows.map((idx) => idx + 1),
        y_error: { lower: 1, upper: rows.map((idx) => 10 * (idx + 1)) },
        point_style: rows.map((radius) => ({ radius })),
        point_hover: rows.map((scale) => ({ scale })),
        point_label: rows.map((idx) => ({ text: `${idx}` })),
        point_offset: rows.map((coord) => ({ x: coord, y: coord })),
        point_ids,
        line_breaks,
      }
    }
    const original = sample([0, 1, 2, 3, 4], [1, 2, 4])
    const input = structuredClone(original)
    const { series, quality } = clean_series(input, { in_place })
    expect(series === input).toBe(in_place)
    if (!in_place) expect(input).toStrictEqual(original)
    expect(() => assert_series_lengths(series)).not.toThrow()
    expect(quality.invalid_values_found).toBe(1)
    // The break at the dropped point merges with the next break.
    expect(series).toStrictEqual(sample([0, 2, 3, 4], [1, 3]))
  })

  it(`drops empty stretches and preserves scalar metadata`, () => {
    const edge_breaks = { ...indexed([NaN, 5, 6, NaN]), line_breaks: [1, 3] }
    expect(clean_series(edge_breaks).series.line_breaks).toStrictEqual([])
    const metadata = { key: `value` }
    const { series } = clean_series({
      ...indexed([0, NaN]),
      metadata,
      color_values: null,
      x_error: 2,
      y_error: { lower: [1, 2], upper: 3 },
      point_label: { text: `all` },
    })
    expect(series.metadata).toBe(metadata)
    expect(series).toMatchObject({
      color_values: null,
      x_error: 2,
      point_label: { text: `all` },
      y_error: { lower: [1], upper: 3 },
    })
  })

  it(`mutates in place by default, including interpolated values`, () => {
    const series: DataSeries = { x: [0, 1, 2, 3, 4], y: [0, NaN, 4, 6, 8] }
    expect(clean_series(series, { invalid_values: `interpolate` }).series).toBe(series)
    expect(series.y).toStrictEqual([0, 2, 4, 6, 8])
  })

  // edges hold the nearest finite value; runs interpolate linearly; nothing finite -> 0
  // oxfmt-ignore
  it.each([
    { label: `edges`, y: [NaN, 2, 4, 6, NaN], cleaned: [2, 2, 4, 6, 6], count: 2 },
    { label: `interior`, y: [0, NaN, NaN, NaN, 8], cleaned: [0, 2, 4, 6, 8], count: 3 },
    { label: `all missing`, y: [NaN, NaN], cleaned: [0, 0], count: 2 },
    { label: `opposite extremes`, y: [-1e308, NaN, 1e308], cleaned: [-1e308, 0, 1e308], count: 1 },
    {
      label: `same-sign extremes`,
      y: [1e308, NaN, 1.5e308],
      cleaned: [1e308, 1.25e308, 1.5e308],
      count: 1,
    },
    {
      label: `subnormal endpoints`,
      y: [Number.MIN_VALUE, NaN, Number.MIN_VALUE],
      cleaned: Array<number>(3).fill(Number.MIN_VALUE),
      count: 1,
    },
    {
      label: `long gap`,
      y: [7, ...Array<number>(2048).fill(NaN), 7],
      cleaned: Array<number>(2050).fill(7),
      count: 2048,
    },
  ])(`interpolates $label in linear work`, ({ y: coord_y, cleaned, count }) => {
    const finite_check = vi.spyOn(Number, `isFinite`)
    const { series, quality } = clean_series(indexed(coord_y), {
      invalid_values: `interpolate`,
      in_place: false,
    })
    const checks = finite_check.mock.calls.length
    finite_check.mockRestore()
    // Includes detection/quality passes; rescanning the unfilled tail costs O(gap²).
    expect(checks).toBeLessThan(100 * coord_y.length)
    expect(series.y).toStrictEqual(cleaned)
    expect(quality).toMatchObject({ points_removed: 0, invalid_values_found: count })
  })

  it.each([
    [`uneven x`, [0, 1, 10], [0, 1, 10]],
    [`descending x`, [10, 1, 0], [0, 9, 10]],
    [`x that doesn't run between its neighbors`, [0, 20, 10], [0, 5, 10]],
  ])(`interpolates y by distance in %s`, (_desc, x, y) => {
    const options = { invalid_values: `interpolate`, in_place: false } as const
    expect(clean_series({ x, y: [0, NaN, 10] }, options).series.y).toStrictEqual(y)
  })

  it(`propagates invalid values when asked`, () => {
    const { series, quality } = clean_series(
      { x: [0, 1, 2, 3, 4], y: [0, NaN, 4, Infinity, 8] },
      { invalid_values: `propagate`, in_place: false },
    )
    expect(series.y).toStrictEqual([0, NaN, 4, Infinity, 8])
    expect(quality).toMatchObject({ points_removed: 0, invalid_values_found: 2 })
  })

  it.each([
    { mode: `clamp`, x: [0, 1, 2, 3, 4], y: [0, 5, 10, 15, 20], removed: 0 },
    { mode: undefined, x: [0, 1, 2, 3, 4], y: [0, 5, 10, 15, 20], removed: 0 }, // default clamp
    { mode: `filter`, x: [1, 2, 3], y: [5, 10, 15], removed: 2 },
    { mode: `null`, x: [0, 1, 2, 3, 4], y: [NaN, 5, 10, 15, NaN], removed: 0 },
  ] as const)(`applies $mode bounds`, ({ mode, x: coord_x, y: coord_y, removed }) => {
    const { series, quality } = clean_series(
      { x: [0, 1, 2, 3, 4], y: [-10, 5, 10, 15, 100] },
      { bounds: { min: 0, max: 20, mode }, in_place: false },
    )
    expect(series.x).toStrictEqual(coord_x)
    expect(series.y).toStrictEqual(coord_y)
    expect(quality).toMatchObject({ bounds_violations: 2, points_removed: removed })
  })

  it.each([
    { side: `max`, values: [0, 2, 4, 6, 8], slope: 1.5, expected: [0, 1.5, 3, 4.5, 6] },
    { side: `min`, values: [0, 0, 0, 0, 0], slope: 0.5, expected: [0, 0.5, 1, 1.5, 2] },
  ])(`resolves x-dependent $side`, ({ side, values, slope, expected }) => {
    const bounds = { [side]: (value: number) => value * slope }
    expect(clean_series(indexed(values), { bounds })).toMatchObject({
      series: { y: expected },
      quality: { bounds_violations: 4 },
    })
  })

  // Only the two neighbours at distance one contribute to the center.
  const adjacent = 2 * Math.exp(-0.5)
  it.each([
    { smooth: { type: `moving_avg`, window: 3 }, center: 20 / 3 },
    { smooth: { type: `savgol`, window: 5 }, center: 240 / 35 },
    {
      smooth: { type: `gaussian`, sigma: 1 },
      center: (10 * adjacent) / (1 + adjacent + 2 * Math.exp(-2)),
    },
  ] as const)(`applies $smooth.type smoothing`, ({ smooth, center }) => {
    const { series } = clean_series(indexed(alternating(5)), { smooth })
    expect(series.y[2]).toBeCloseTo(center, 13)
    expect(series.y.every((value) => value > 0 && value < 10)).toBe(true)
  })

  it(`gaussian smoothing is exact on a constant over a clustered x grid`, () => {
    // Nadaraya-Watson (sum(w*y)/sum(w)), not the DOS convolution: on this irregular grid a
    // density-weighted pass ranged 0.235..1.950 and a measure-weighted one droops at the ends
    const coord_x = [0, 0.1, 0.2, 0.3, 0.4, 2, 4, 6, 8, 9.6, 9.7, 9.8, 9.9, 10]
    const { series } = clean_series(
      { x: coord_x, y: coord_x.map(() => 1) },
      { smooth: { type: `gaussian`, sigma: 1 }, in_place: false },
    )
    for (const val of series.y) expect(val).toBeCloseTo(1, 12)
  })

  describe(`savgol smoothing`, () => {
    const savgol = (
      coord_y: number[],
      window: number,
      polynomial_order?: number,
      invalid_values?: InvalidValueMode,
    ) =>
      clean_series(indexed(coord_y), {
        smooth: { type: `savgol`, window, polynomial_order },
        invalid_values,
        in_place: false,
      }).series.y

    it.each([{ values: [] }, { values: [1, 2] }])(
      `returns $values unchanged when shorter than a kernel`,
      ({ values }) => expect(savgol(values, 5)).toStrictEqual(values),
    )

    it.each([
      [0, 2, /window must/],
      [3.5, 2, /window must/],
      [5, -1, /polynomial_order/],
      [5, 1.5, /polynomial_order/],
      [5, 4, /below window size 3/], // only three samples remain after removing the gap
    ] as const)(`rejects window=%s order=%s`, (window, order, error) => {
      expect(() => savgol([1, 2, NaN, 4], window, order)).toThrow(error)
    })

    // Include both edges: a truncated kernel bent the first value from 5 to 4.31.
    it.each([
      [21, 3, 2],
      [21, 1, 2],
      [6, 9, 2],
      [21, 5, 2],
      [21, 7, 3],
      [155, 101, 3],
    ])(`reproduces a quadratic of length %i, window=%i order=%i`, (length, window, order) => {
      const quad = Array.from({ length }, (_, idx) => 2 * idx * idx - 3 * idx + 5)
      const out = savgol(quad, window, order)
      expect(out).toHaveLength(length)
      // Largest measured error across the fitted windows was 2.1 eps at the data scale.
      expect(max_abs_error(out, quad)).toBeLessThan(4 * Number.EPSILON * Math.max(...quad))
    })

    it(`renormalizes over finite neighbours`, () => {
      // Window weights [-3, 12, 17, 12, -3] divided by the sum of the surviving weights.
      const smoothed = savgol([1, 2, NaN, 4, 5, 6, 7], 5, 2, `propagate`)
      expect(smoothed).toStrictEqual(
        [41 / 29, 17 / 13, 3, 104 / 23, 92 / 19, 117 / 19, 88 / 13].map((value) =>
          expect.closeTo(value, 13),
        ),
      )
      // A fully determined fit (window = order + 1) has no neighbours to smooth a NaN center with
      expect(savgol([1, 2, NaN, 4, 5], 3, 2, `propagate`)[2]).toBeNaN()
      // an edge window holding a gap keeps the renormalized estimate, the clean edge is fitted
      const gapped = savgol([NaN, 1, 2, 3, 4, 5, 6, 7], 5, 2, `propagate`)
      expect(gapped[0]).toBeCloseTo(2 / 3, 9) // renormalized over [1, 2], not the fit's 0
      expect(gapped.slice(-2)).toStrictEqual([expect.closeTo(6, 9), expect.closeTo(7, 9)])
    })
  })

  describe(`local outliers`, () => {
    const outliers = { window_half: 5, mad_threshold: 2 }

    it.each([
      { y: [] },
      { y: [1, 2, 3] }, // below window size
      { y: Array.from({ length: 30 }, (_, idx) => idx * 0.5) },
      { y: Array<number>(30).fill(5) }, // zero MAD
      // one-sided edge windows must not flag the endpoints of a monotonic series
      { y: Array.from({ length: 30 }, (_, idx) => idx * 50) },
    ])(`keeps every point of $y.length smooth values`, ({ y: coord_y }) => {
      const { series, quality } = clean_series(indexed(coord_y), {
        local_outliers: outliers,
        in_place: false,
      })
      expect(series.y).toStrictEqual(coord_y)
      expect(quality).toMatchObject({ outliers_removed: 0, points_removed: 0 })
    })

    it.each([
      { spikes: { 15: 100 }, length: 30, slope: 0.5 },
      { spikes: { 10: 100, 25: -100, 40: 50 }, length: 50, slope: 0.5 },
      { spikes: { 20: 50, 21: -30, 22: 60 }, length: 50, slope: 0.5 },
      { spikes: { 15: 100 }, length: 30, slope: 0 },
      { spikes: { 20: 50, 21: -30, 22: 60 }, length: 50, slope: 0 },
    ])(`removes exactly the spiked indices $spikes`, ({ spikes, length, slope }) => {
      const coord_y = Array.from({ length }, (_, idx) => idx * slope)
      for (const [idx, val] of Object.entries(spikes)) coord_y[Number(idx)] = val
      const expected = coord_y.map((_, idx) => idx).filter((idx) => !(idx in spikes))
      expect(kept_indices(coord_y, { local_outliers: outliers })).toStrictEqual(expected)
    })

    it.each([
      { window_half: 0 },
      { window_half: 1.5 },
      { window_half: Infinity },
      { mad_threshold: 0 },
      { mad_threshold: NaN },
      { mad_threshold: Infinity },
    ])(`rejects invalid local outlier settings %j`, (local_outliers) => {
      expect(() => kept_indices([1, 2, 3], { local_outliers })).toThrow(RangeError)
    })

    it(`skips NaN, respects mad_threshold and tolerates regular oscillation`, () => {
      const with_nan = Array.from({ length: 20 }, (_, idx) => (idx === 2 ? NaN : idx + 1))
      const { quality } = clean_series(indexed(with_nan), {
        local_outliers: {},
        in_place: false,
      })
      expect(quality).toMatchObject({ invalid_values_found: 1, outliers_removed: 0 })

      const bumped = Array.from({ length: 50 }, (_, idx) => idx + Math.sin(idx) * 2)
      bumped[25] += 10
      expect(kept_indices(bumped, { local_outliers: { mad_threshold: 1.5 } })).not.toContain(
        25,
      )
      expect(kept_indices(bumped, { local_outliers: { mad_threshold: 5 } })).toHaveLength(50)

      const sine = Array.from({ length: 100 }, (_, idx) => Math.sin(idx / 10) * 5)
      expect(
        kept_indices(sine, { local_outliers: { window_half: 10, mad_threshold: 3 } }),
      ).toHaveLength(100)
    })
  })

  it.each([
    { truncation_mode: `mark_unstable`, length: 80, expected: { stable_range: [0, 42] } },
    { truncation_mode: `hard_cut`, length: 42, expected: { truncated_at_x: 42 } },
  ] as const)(
    `$truncation_mode at the detected onset`,
    ({ truncation_mode, length, expected }) => {
      const { x: xs, y: ys } = unstable(40, 40, 0.3)
      const raw_y = xs.map((value) => value * 2)
      const { series, quality } = clean_series(
        { x: xs, y: ys, raw_y },
        { oscillation_threshold: 2, truncation_mode, in_place: false },
      )
      expect(series).toStrictEqual({
        x: xs.slice(0, length),
        y: ys.slice(0, length),
        raw_y: raw_y.slice(0, length),
      })
      expect(quality).toMatchObject({
        ...expected,
        points_removed: 80 - length,
        oscillation_detected: true,
      })
    },
  )

  it(`removes local outliers after invalid values, keeping aux arrays aligned`, () => {
    const { x: coord_x, y: coord_y } = linear(100, 0.5)
    coord_y[20] = NaN
    coord_y[50] = 500
    const { series, quality } = clean_series(
      {
        x: coord_x,
        y: coord_y,
        raw_y: coord_x.map((val) => val * 4),
        metadata: coord_x.map((identifier) => ({ id: identifier })),
      },
      { local_outliers: { window_half: 5, mad_threshold: 3 }, in_place: false },
    )
    expect(quality).toMatchObject({ invalid_values_found: 1, outliers_removed: 1 })
    const kept = coord_x.filter((idx) => idx !== 20 && idx !== 50)
    expect(series).toStrictEqual({
      x: kept,
      y: kept.map((idx) => idx / 2),
      raw_y: kept.map((idx) => idx * 4),
      metadata: kept.map((id) => ({ id })),
    })
  })

  it(`composes removal, clamping and smoothing`, () => {
    const { series, quality } = clean_series(
      { x: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], y: [-10, NaN, 5, 10, 15, 100, 8, 6, 4, 2] },
      {
        bounds: { min: 0, max: 20, mode: `clamp` },
        smooth: { type: `moving_avg`, window: 3 },
        in_place: false,
      },
    )
    expect(series.x).toStrictEqual([0, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(quality).toMatchObject({ invalid_values_found: 1, bounds_violations: 2 })
    // clamped to [0, 5, 10, 15, 20, 8, 6, 4, 2] before the 3-point average
    expect(series.y).toStrictEqual([2.5, 5, 10, 15, 43 / 3, 34 / 3, 6, 4, 3])
  })

  it(`handles 50k points without recursion limits`, () => {
    const { x: coord_x } = linear(50_000)
    const coord_y = coord_x.map((val) => Math.sin(val / 100) * 10)
    const { series, quality } = clean_series(
      { x: coord_x, y: coord_y },
      {
        bounds: { min: -5, max: 5 },
        smooth: { type: `moving_avg`, window: 11 },
        in_place: false,
      },
    )
    expect(series.x).toHaveLength(50_000)
    expect(series.y).toHaveLength(50_000)
    const violations = coord_y.filter((value) => Math.abs(value) > 5).length
    expect(quality.bounds_violations).toBe(violations)
  })
})

describe(`clean_multi_series`, () => {
  const full = [0, 1, 2, 3, 4]
  const short = [0, 1, 2]
  const gapped = [
    [0, NaN, 4, 6, 8],
    [10, 12, NaN, 16, 18],
  ]

  // Quality counts are per column. Removed rows are shared across columns.
  // oxfmt-ignore
  it.each<{
    desc: string
    xs: number[]
    ys: number[][]
    config?: CleaningConfig
    kept: number[]
    cleaned_y: number[][]
    counts: [invalid: number, violations: number][]
  }>([
    {
      desc: `empty y`, xs: short, ys: [],
      kept: short, cleaned_y: [], counts: [],
    },
    {
      desc: `shared valid indices`, xs: full, ys: gapped,
      kept: [0, 3, 4], cleaned_y: [[0, 6, 8], [10, 16, 18]], counts: [[1, 0], [1, 0]],
    },
    {
      desc: `overlapping removals`, xs: full, ys: [[NaN, 1, 2, -3, -4], [Infinity, -1, 3, 4, -5]],
      config: { bounds: { min: 0, mode: `filter` } },
      kept: [2], cleaned_y: [[2], [3]], counts: [[1, 2], [1, 2]],
    },
    {
      desc: `interpolation`, xs: full, ys: gapped, config: { invalid_values: `interpolate` },
      kept: full, cleaned_y: [[0, 2, 4, 6, 8], [10, 12, 14, 16, 18]], counts: [[1, 0], [1, 0]],
    },
    {
      desc: `clamping`, xs: short, ys: [[-5, 5, 15], [0, 10, 20]],
      config: { bounds: { min: 0, max: 10 } },
      kept: short, cleaned_y: [[0, 5, 10], [0, 10, 10]], counts: [[0, 2], [0, 1]],
    },
    {
      desc: `filtering`, xs: full, ys: [[-10, 5, 10, 15, 100], [0, 5, 10, 15, 20]],
      config: { bounds: { min: 0, max: 20, mode: `filter` } },
      kept: [1, 2, 3], cleaned_y: [[5, 10, 15], [5, 10, 15]], counts: [[0, 2], [0, 0]],
    },
    {
      desc: `interpolation before filtering`, xs: short, ys: [[-5, NaN, 5], [0, 5, 10]],
      config: { invalid_values: `interpolate`, bounds: { min: 1, max: 10, mode: `filter` } },
      kept: [2], cleaned_y: [[5], [10]], counts: [[1, 2], [0, 1]],
    },
  ])(`cleans $desc`, ({ xs, ys, config, kept, cleaned_y, counts }) => {
    const original = structuredClone([xs, ...ys])
    const quality = counts.map(([invalid_values_found, bounds_violations]) => ({
      invalid_values_found, bounds_violations, points_removed: xs.length - kept.length,
      oscillation_detected: false,
    }))
    expect(clean_multi_series(xs, ys, config)).toStrictEqual({ x: kept, cleaned_y, quality })
    expect([xs, ...ys]).toStrictEqual(original)
  })

  // silently truncating to the shortest array hid upstream length bugs
  it(`rejects y arrays misaligned with x`, () => {
    expect(() => clean_multi_series(short, [gapped[0], short])).toThrow(
      `clean_multi_series: aligned arrays must have equal lengths, got x=3, y[0]=5, y[1]=3`,
    )
  })
})

describe(`clean_xyz`, () => {
  it(`drops an index when any coordinate is invalid`, () => {
    const result = clean_xyz(
      [0, NaN, 2, 3, 4],
      [10, 11, NaN, 13, 14],
      [100, 101, 102, NaN, 104],
    )
    expect(result).toMatchObject({ x: [0, 4], y: [10, 14], z: [100, 104] })
    expect(result.quality).toMatchObject({ points_removed: 3, invalid_values_found: 3 })
  })

  it(`interpolates each coordinate, rejects misaligned arrays and handles empties`, () => {
    const interpolated = clean_xyz(
      [0, NaN, 2, 3, 4],
      [0, Infinity, 2, 3, 4],
      [0, NaN, 4, 6, 8],
      { invalid_values: `interpolate` },
    )
    expect(interpolated).toMatchObject({
      x: [0, 1, 2, 3, 4],
      y: [0, 1, 2, 3, 4],
      z: [0, 2, 4, 6, 8],
    })
    expect(interpolated.quality.invalid_values_found).toBe(3)
    expect(clean_xyz([], [], [])).toMatchObject({
      x: [],
      y: [],
      z: [],
      quality: { points_removed: 0, invalid_values_found: 0 },
    })
    expect(() => clean_xyz([0, 1, 2, 3, 4], [0, 1, 2], [0, 1, 2, 3])).toThrow(
      `clean_xyz: aligned arrays must have equal lengths, got x=5, y=3, z=4`,
    )
  })

  it(`smooths only the dependent y/z axes`, () => {
    const coord_x = [0, 1, 2, 3]
    const coord_y = alternating(4)
    const result = clean_xyz(coord_x, coord_y, coord_y.toReversed(), {
      smooth: { type: `moving_avg`, window: 3 },
    })
    const means = [5, 10 / 3, 20 / 3, 5]
    expect(result).toMatchObject({ x: coord_x, y: means, z: means.toReversed() })
  })

  // x-dependent bounds resolve against x even when filtering on another axis
  it.each([
    [`filter`, [1, 3, 5], [1, 4, 8], 2],
    [`clamp`, [1, 2, 3, 4, 5], [1, 4, 4, 8, 8], 0],
    [`null`, [1, 2, 3, 4, 5], [1, NaN, 4, NaN, 8], 0],
  ] as const)(
    `applies %s on primary_axis using x for dynamic bounds`,
    (mode, coord_x, coord_y, points_removed) => {
      const result = clean_xyz([1, 2, 3, 4, 5], [1, 5, 4, 10, 8], [0, 0, 0, 0, 0], {
        primary_axis: `y`,
        bounds: { max: (x_val) => x_val * 2, mode }, // max = 2, 4, 6, 8, 10
      })
      expect(result).toMatchObject({ x: coord_x, y: coord_y, z: coord_x.map(() => 0) })
      expect(result.quality).toMatchObject({ bounds_violations: 2, points_removed })
    },
  )
})
