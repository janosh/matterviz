import {
  box_point_offsets,
  compute_box_stats,
  compute_box_whiskers,
  summarize_box_samples,
  WHISKER_MODES,
} from '#lib/plot/box/box-plot.ts'
import { dodge } from '#lib/plot/core/dodge.ts'
import { quantile as d3_quantile } from 'd3-array'
import { describe, expect, test } from 'vite-plus/test'

const one_to_ten = Array.from({ length: 10 }, (_, idx) => idx + 1)

describe(`compute_box_stats`, () => {
  test(`prepared samples remain reusable when percentile selection precedes std whiskers`, () => {
    const values = Array.from({ length: 200 }, (_, idx) => Math.sin(idx * 1.7) * 1e8 + idx)
    const summary = summarize_box_samples(values)
    Object.freeze(summary.values)
    for (const whisker_mode of [`std`, `percentile`, `std`, `tukey`, `minmax`] as const) {
      expect(compute_box_whiskers(summary, { whisker_mode })).toStrictEqual(
        compute_box_stats(values, { whisker_mode }),
      )
    }
  })

  // Reference values hand-computed with the type-7 rule q(p) = x[(n-1)p] (linear interpolation
  // between order statistics), which is numpy.percentile's and R quantile()'s default. The
  // 9-point sample would give Tukey hinges of 4 / 18 (medians of the halves excluding the
  // median) — this implementation deliberately does not use hinges.
  // oxfmt-ignore
  test.each([
    { desc: `1 to 10, interpolated`, data: one_to_ten, q1: 3.25, median: 5.5, q3: 7.75, whiskers: [1, 10], outliers: [] },
    { desc: `9 points, exact order statistics`, data: [2, 3, 5, 7, 11, 13, 17, 19, 23], q1: 5, median: 11, q3: 17, whiskers: [2, 23], outliers: [] },
    // IQR = 36.5 -> upper fence 94.75: 128 is an outlier
    { desc: `8 points, interpolated`, data: [1, 2, 4, 8, 16, 32, 64, 128], q1: 3.5, median: 12, q3: 40, whiskers: [1, 64], outliers: [128] },
    // IQR = 13 -> fences [-14, 38]: 40 is an outlier and the upper whisker stops at 23
    { desc: `10 points with a 1.5 IQR outlier`, data: [40, 2, 3, 5, 7, 11, 13, 17, 19, 23], q1: 5.5, median: 12, q3: 18.5, whiskers: [2, 23], outliers: [40] },
    // fences [3.75, 13.75] keep only the 10s: the low whisker stops at q1 instead of running up into the box
    { desc: `in-range data only above q1`, data: [0, 10, 10, 10], q1: 7.5, median: 10, q3: 10, whiskers: [7.5, 10], outliers: [0] },
    { desc: `in-range data only below q3`, data: [0, 5, 2, 2], q1: 1.5, median: 2, q3: 2.75, whiskers: [0, 2.75], outliers: [5] },
    // zero-width fences leave no datum in range: whiskers collapse onto the box, not onto the outliers
    { desc: `whisker_range 0`, data: [0, 10], whisker_range: 0, q1: 2.5, median: 5, q3: 7.5, whiskers: [2.5, 7.5], outliers: [0, 10] },
  ])(`type-7 quartiles and tukey whiskers: $desc`, ({ data, whisker_range, q1: quartile_1, median, q3: quartile_3, whiskers, outliers }) => {
    const stats = compute_box_stats(data, { whisker_range })
    expect(stats).toStrictEqual({
      n: data.length, min: Math.min(...data), max: Math.max(...data),
      mean: data.reduce((sum, value) => sum + value, 0) / data.length,
      q1: quartile_1, median, q3: quartile_3,
      whisker_low: whiskers[0], whisker_high: whiskers[1], outliers,
    })
    expect([stats.q1, stats.median, stats.q3]).toStrictEqual(
      [0.25, 0.5, 0.75].map((prob) => d3_quantile(data, prob)),
    )
  })

  // One skewed sample [1..9, 100] under each whisker mode. tukey: q3 = 7.75, IQR = 4.5 ->
  // upper fence 14.5, so 100 is an outlier and the whisker stops at 9. std (range 1): mean
  // 14.5 + sample std sqrt(8182.5 / 9) ~ 44.65 caps the whisker below the outlier; the low
  // whisker clamps to the data minimum in every mode.
  const skewed = [1, 2, 3, 4, 5, 6, 7, 8, 9, 100]
  test.each([
    { whisker_mode: `tukey`, whisker_high: 9, outliers: [100] },
    { whisker_mode: `minmax`, whisker_high: 100, outliers: [] },
    {
      whisker_mode: `std`,
      whisker_range: 1,
      whisker_high: 14.5 + Math.sqrt(8182.5 / 9),
      outliers: [100],
    },
  ] as const)(
    `$whisker_mode whiskers on a skewed sample`,
    ({ whisker_high, outliers, ...opts }) => {
      const stats = compute_box_stats(skewed, opts)
      expect(stats.whisker_low).toBe(1)
      expect(stats.whisker_high).toBeCloseTo(whisker_high, 10)
      expect(stats.outliers).toStrictEqual(outliers)
      expect(compute_box_stats(skewed, { ...opts, collect_outliers: false })).toStrictEqual({
        ...stats,
        outliers: [],
      })
    },
  )

  // Type-7 interpolation on 1..100: p05=5.95, p95=95.05; p10=10.9, p90=90.1.
  test.each<[string, [number, number] | undefined, [number, number]]>([
    [`default 5th/95th`, undefined, [5.95, 95.05]],
    [`custom 10th/90th`, [10, 90], [10.9, 90.1]],
  ])(`percentile bounds: %s`, (_desc, percentiles, [low, high]) => {
    const data = Array.from({ length: 100 }, (_, idx) => idx + 1)
    const measure = (whisker_percentiles?: [number, number]) =>
      compute_box_stats(data, { whisker_mode: `percentile`, whisker_percentiles })
    const stats = measure(percentiles)
    expect(stats.whisker_low).toBeCloseTo(low, 10)
    expect(stats.whisker_high).toBeCloseTo(high, 10)
    expect(stats.outliers).toStrictEqual(data.filter((value) => value < low || value > high))
    // Reversed percentiles preserve every statistic, including the outlier values/count.
    const [lower, upper] = percentiles ?? [5, 95]
    expect(measure([upper, lower])).toStrictEqual(stats)
  })

  test(`std mode clamps whiskers to data extent`, () => {
    // mean = 5.5, sample std ≈ 3.0277 => bounds ≈ [0.96, 10.04], clamped to [1, 10]
    const stats = compute_box_stats(one_to_ten, { whisker_mode: `std`, whisker_range: 1.5 })
    expect(stats).toMatchObject({ whisker_low: 1, whisker_high: 10, outliers: [] })
  })

  test.each([{ values: [] }, { values: [42] }, { values: [3, 3, 3, 3] }])(
    `flat or empty box for $values`,
    ({ values }) => {
      const level = values[0] ?? NaN
      expect(compute_box_stats(values)).toStrictEqual({
        n: values.length,
        min: level,
        max: level,
        q1: level,
        median: level,
        q3: level,
        mean: level,
        whisker_low: level,
        whisker_high: level,
        outliers: [],
      })
    },
  )

  test(`filters non-finite samples and non-positive log values without mutating inputs`, () => {
    const values = Object.freeze([3, NaN, 1, Infinity, 2, -Infinity])
    const typed = new Float64Array([NaN, 0, 3, -1, 1, Infinity, 2])
    const snapshot = typed.slice()
    const expected = { n: 3, min: 1, max: 3, q1: 1.5, median: 2, q3: 2.5, mean: 2 }
    expect(compute_box_stats(values)).toMatchObject(expected)
    const summary = summarize_box_samples(typed, true)
    expect(summary).toMatchObject(expected)
    expect(summary.values.toSorted((left, right) => left - right)).toStrictEqual([1, 2, 3])
    expect(typed).toStrictEqual(snapshot)
  })

  test(`per-mode whisker ordering stays consistent`, () => {
    const data = [...one_to_ten, 50]
    for (const mode of WHISKER_MODES) {
      const stats = compute_box_stats(data, { whisker_mode: mode })
      expect(stats.whisker_low).toBeLessThanOrEqual(stats.q1)
      expect(stats.q1).toBeLessThanOrEqual(stats.median)
      expect(stats.median).toBeLessThanOrEqual(stats.q3)
      expect(stats.q3).toBeLessThanOrEqual(stats.whisker_high)
    }
  })

  // Property test: the in-place quickselect runs 3+ times on the same array per call.
  // Cross-check quartiles + tukey whiskers/outliers against independent d3/sort references
  // over randomized inputs (duplicates, negatives, floats) to catch any selection corruption.
  test(`quartiles + tukey whiskers match d3/sort references on randomized inputs`, () => {
    let state = 42
    const rand = () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
    let worst_quartile = 0
    for (let trial = 0; trial < 400; trial++) {
      const sample_count = 4 + Math.floor(rand() * 60)
      const mode = trial % 3
      const arr = Array.from({ length: sample_count }, () =>
        mode === 0
          ? Math.floor(rand() * 5) // heavy duplicates
          : mode === 1
            ? (rand() - 0.5) * 1000 // floats incl. negatives
            : Math.floor((rand() - 0.5) * 20),
      )
      const sorted = arr.toSorted((left, right) => left - right)
      const quartile_1 = d3_quantile(sorted, 0.25) as number
      const quartile_3 = d3_quantile(sorted, 0.75) as number
      const stats = compute_box_stats(arr, { whisker_mode: `tukey` })
      worst_quartile = Math.max(
        worst_quartile,
        Math.abs(stats.q1 - quartile_1),
        Math.abs(stats.median - (d3_quantile(sorted, 0.5) as number)),
        Math.abs(stats.q3 - quartile_3),
      )
      const iqr = quartile_3 - quartile_1
      const lower = quartile_1 - 1.5 * iqr
      const upper = quartile_3 + 1.5 * iqr
      // matplotlib boxplot_stats: extreme in-fence datum, clamped so it never enters the box
      const in_bounds = sorted.filter((val) => val >= lower && val <= upper)
      const whisker_low = Math.min(in_bounds[0] ?? quartile_1, quartile_1)
      const whisker_high = Math.max(in_bounds.at(-1) ?? quartile_3, quartile_3)
      expect(stats.whisker_low).toBeCloseTo(whisker_low, 9)
      expect(stats.whisker_high).toBeCloseTo(whisker_high, 9)
      expect(stats.outliers).toStrictEqual(sorted.filter((val) => val < lower || val > upper))
    }
    expect(worst_quartile).toBeLessThan(1e-9)
  })
})

describe(`box_point_offsets`, () => {
  const value_px = Array.from({ length: 200 }, (_, idx) => 100 + 30 * Math.sin(idx * 1.3))

  // Centers stay within half_width - radius so whole points fit the slot
  test.each([`strip`, `swarm`] as const)(`%s keeps points inside the slot`, (mode) => {
    const opts = { radius: 3, half_width: 20, side: `both` as const, seed: 1 }
    const offsets = box_point_offsets(value_px, mode, opts)
    expect(offsets).toHaveLength(value_px.length)
    expect(Math.max(...offsets.map(Math.abs))).toBeLessThanOrEqual(17)
    expect(box_point_offsets(value_px, mode, opts)).toStrictEqual(offsets)
    // A slot narrower than one point puts every point on the center line
    const narrow = box_point_offsets(value_px, mode, { ...opts, half_width: 2 })
    expect(narrow).toHaveLength(value_px.length)
    expect(narrow.every((offset) => offset === 0)).toBe(true)
  })

  test(`an uncrowded swarm is the plain dodge, a crowded one piles at the edges`, () => {
    const opts = { side: `both` as const, seed: 0 }
    const roomy = box_point_offsets(value_px, `swarm`, { ...opts, radius: 1, half_width: 500 })
    expect(roomy).toStrictEqual(dodge(value_px, 1, { padding: 0.5 }))
    const tight = box_point_offsets(value_px, `swarm`, { ...opts, radius: 3, half_width: 8 })
    const at_edge = tight.filter((offset) => Math.abs(offset) === 5)
    expect(at_edge.length).toBeGreaterThan(0)
  })

  // Half violins: every sample stays on the violin's half, reaching across most of it
  test.each([
    [`strip`, `positive`],
    [`strip`, `negative`],
    [`swarm`, `positive`],
    [`swarm`, `negative`],
  ] as const)(`%s on the %s side`, (mode, side) => {
    const offsets = box_point_offsets(value_px, mode, {
      radius: 2,
      half_width: 30,
      side,
      seed: 3,
    })
    const signed = [...offsets].map((offset) => (side === `negative` ? -offset : offset))
    expect(Math.min(...signed)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...signed)).toBeGreaterThan(14)
    expect(Math.max(...signed)).toBeLessThanOrEqual(28)
  })

  test(`strip jitter changes with the seed, swarm does not depend on it`, () => {
    const opts = { radius: 2, half_width: 20, side: `both` as const }
    expect(box_point_offsets(value_px, `strip`, { ...opts, seed: 1 })).not.toStrictEqual(
      box_point_offsets(value_px, `strip`, { ...opts, seed: 2 }),
    )
    expect(box_point_offsets(value_px, `swarm`, { ...opts, seed: 1 })).toStrictEqual(
      box_point_offsets(value_px, `swarm`, { ...opts, seed: 2 }),
    )
  })
})
