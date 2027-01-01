import {
  least_squares_fit,
  PARITY_METRICS,
  parity_overlays,
  parity_pairs,
  with_parity,
} from '#lib/plot/scatter/parity.ts'
import type { ScaleType } from '#lib/plot/core/types.ts'
import { describe, expect, test } from 'vite-plus/test'

const pairs = { xs: [1, 2, 3, 4, 5, 6], ys: [1.1, 1.9, 3.2, 3.8, 5.3, 5.9] }

describe(`parity`, () => {
  // references from NumPy (sklearn-equivalent formulas), all in [0, 1]: atol 1e-15 is a few ulps
  test.each([
    [`MAE`, 0.16666666666666666],
    [`RMSE`, 0.18257418583505536],
    [`MSE`, 0.03333333333333333],
    [`MAPE`, 0.05722222222222224],
    [`R2`, 0.9885714285714285],
    [`R2_adj`, 0.9857142857142857],
  ] as const)(`%s matches NumPy`, (name, expected) => {
    expect(Math.abs(PARITY_METRICS[name](pairs) - expected)).toBeLessThan(1e-15)
  })

  // sklearn's r2_score on degenerate input (force_finite): 1 exact, 0 inexact, NaN for one pair
  test.each([
    [`constant exact`, { xs: [2, 2, 2], ys: [2, 2, 2] }, 1],
    [`constant inexact`, { xs: [2, 2, 2], ys: [1, 2, 3] }, 0],
    [`one pair`, { xs: [1], ys: [1] }, NaN],
  ])(`R2 of %s matches sklearn`, (_name, input, expected) => {
    expect(PARITY_METRICS.R2(input)).toBe(expected)
  })

  // np.polyfit(x, y, 1) in display space; the closed form differs from lstsq by float dust
  test.each([
    [{ x: false, y: false }, 0.9942857142857146, 0.053333333333335294, [1, 6]],
    [{ x: true, y: true }, 0.9634032024920707, 0.024574077440692815, [1, 6]],
  ])(`least_squares_fit %j matches np.polyfit`, (log, slope, intercept, x_span) => {
    const fit = least_squares_fit(pairs, log)
    expect(Math.abs((fit?.slope ?? NaN) - slope)).toBeLessThan(1e-13)
    expect(Math.abs((fit?.intercept ?? NaN) - intercept)).toBeLessThan(1e-13)
    expect(fit?.x_span[0]).toBeCloseTo(x_span[0], 12)
    expect(fit?.x_span[1]).toBeCloseTo(x_span[1], 12)
  })

  test.each([
    [`one point`, { xs: [1], ys: [2] }, { x: false, y: false }],
    [`constant x`, { xs: [2, 2, 2], ys: [1, 2, 3] }, { x: false, y: false }],
    [`one positive point on log`, { xs: [-1, 0, 3], ys: [1, 2, 3] }, { x: true, y: false }],
  ])(`least_squares_fit is null for %s`, (_name, input, log) => {
    expect(least_squares_fit(input, log)).toBeNull()
  })

  test(`least_squares_fit handles a million points (no argument-spread stack overflow)`, () => {
    const xs = Array.from({ length: 1e6 }, (_, idx) => idx)
    const fit = least_squares_fit(
      { xs, ys: xs.map((val) => 2 * val + 1) },
      { x: false, y: false },
    )
    expect(fit).toStrictEqual({ slope: 2, intercept: 1, x_span: [0, 999_999] })
  })

  test(`parity_pairs keeps finite numeric pairs of visible primary-axis series`, () => {
    const series = [
      { x: [1, `a`, 3, NaN], y: [1, 2, Infinity, 4] },
      { x: [5], y: [6], visible: false },
      { x: [7], y: [0.5], y_axis: `y2` as const },
      { x: [7], y: [0.5], x_axis: `x2` as const },
      null,
      { x: new Float64Array([8, 9]), y: [8.5] }, // shorter y caps the pairs
    ]
    expect(parity_pairs(series)).toStrictEqual({ xs: [1, 8], ys: [1, 8.5] })
  })

  test(`overlays: identity line, auto fit when R² > 0.3, metric and custom badge lines`, () => {
    const config = { metrics: [`MAE`, `R2`, { label: `Max err`, value: 0.3 }] } as const
    const { ref_lines, badge_lines, fit_label } = parity_overlays(pairs, config, {})
    expect(ref_lines.map(({ type, label }) => [type, label])).toStrictEqual([
      [`diagonal`, `y = x`],
      [`segment`, `LS fit`],
    ])
    expect(badge_lines).toStrictEqual([`MAE = 0.167`, `R² = 0.989`, `Max err = 0.3`])
    expect(fit_label).toBe(`LS fit: y = 0.99x + 0.053`)
    expect(ref_lines[1].annotation?.text).toBe(fit_label)
    // uncorrelated data: R² < 0.3, so no auto fit; an explicit fit_line still draws one
    const noise = { xs: [1, 2, 3, 4], ys: [3, 1, 4, 1] }
    expect(parity_overlays(noise, {}, {}).fit_label).toBeNull()
    expect(parity_overlays(noise, { fit_line: true }, {}).fit_label).not.toBeNull()
    // arcsinh axes have no straight-segment fit; no pairs, no badge lines
    expect(parity_overlays(pairs, { fit_line: true }, { x: `arcsinh` }).fit_label).toBeNull()
    // y = x is a curve on mixed axes, which a straight diagonal would misdraw
    const identity = (x: ScaleType, y: ScaleType) =>
      parity_overlays(pairs, { fit_line: false }, { x, y }).ref_lines.length
    expect(identity(`log`, `log`)).toBe(1)
    expect(identity(`log`, `linear`)).toBe(0)
    expect(identity({ type: `arcsinh`, threshold: 2 }, `arcsinh`)).toBe(0)
    const empty = parity_overlays({ xs: [], ys: [] }, { identity_line: false }, {})
    expect(empty).toStrictEqual({ ref_lines: [], badge_lines: [], fit_label: null })
  })

  // the segment is straight in log-log space: its ends are the fit evaluated at the x span
  test(`a log-log fit segment ends on 10^(slope log10(x) + intercept)`, () => {
    const { ref_lines } = parity_overlays(pairs, { fit_line: true }, { x: `log`, y: `log` })
    const fit = least_squares_fit(pairs, { x: true, y: true })
    if (!fit || ref_lines[1]?.type !== `segment`) throw new Error(`expected a fit segment`)
    const fit_y = (x_val: number) => 10 ** (fit.slope * Math.log10(x_val) + fit.intercept)
    expect(ref_lines[1].p1).toStrictEqual([1, fit_y(1)])
    expect(ref_lines[1].p2[0]).toBeCloseTo(6, 12)
    expect(ref_lines[1].p2[1]).toBeCloseTo(fit_y(6), 12)
    expect(fit_y(6)).not.toBeCloseTo(fit.slope * 6 + fit.intercept, 1) // not the linear fit
  })

  // Python passes metric names through unchecked: a typo or prototype key must not render
  test.each([`r2`, `toString`])(
    `an unknown metric %s throws naming the known ones`,
    (name) => {
      const config = { metrics: [name] } as unknown as Parameters<typeof parity_overlays>[1]
      expect(() => parity_overlays(pairs, config, {})).toThrow(
        `parity: unknown metric '${name}', expected one of MAE, RMSE, MSE, MAPE, R2, R2_adj`,
      )
    },
  )

  test(`with_parity appends after the caller's lines and can move the fit into the badge`, () => {
    const series = [{ x: pairs.xs, y: pairs.ys }]
    const mine = { type: `horizontal` as const, y: 2, id: `mine` }
    const plot = { annotation: `Model A`, ref_lines: [mine] }
    expect(with_parity(series, undefined, {}, plot)).toStrictEqual(plot)
    const inline = with_parity(series, { metrics: [`MAE`] }, {}, plot)
    expect(inline.annotation).toBe(`Model A\nMAE = 0.167`)
    expect(inline.ref_lines.map(({ label, id }) => label ?? id)).toStrictEqual([
      `mine`,
      `y = x`,
      `LS fit`,
    ])
    expect(inline.ref_lines[2].annotation?.text).toBe(`LS fit: y = 0.99x + 0.053`)
    const in_badge = with_parity(
      series,
      { metrics: [`MAE`] },
      {},
      { ...plot, fit_in_badge: true },
    )
    expect(in_badge.annotation).toBe(`Model A\nMAE = 0.167\nLS fit: y = 0.99x + 0.053`)
    expect(in_badge.ref_lines.every((line) => line.annotation === undefined)).toBe(true)
  })

  test(`with_parity appends to text badges and leaves snippets alone`, () => {
    const badge = (annotation: unknown, series = [{ x: [1], y: [2] }]) =>
      with_parity(series, { metrics: [`MAE`] }, {}, { annotation: annotation as never })
        .annotation
    expect(badge(undefined)).toBe(`MAE = 1`)
    expect(badge(undefined, [])).toBeUndefined() // no pairs, no metrics
    const snippet = () => {}
    expect(badge(snippet)).toBe(snippet)
  })
})
