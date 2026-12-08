// Parity-plot overlays derived from the plotted (x, y) pairs: a y = x line, a least-squares fit
// that is straight in the displayed (linear or log) space, and regression metrics for the
// annotation badge. Built from the visible primary-axis series, so they follow legend toggles.

import { format_num } from 'svelte-widgets/format'
import type { PlotAnnotation, RefLine, RefLineStyle, ScaleType } from '#lib/plot/core/types.ts'
import { get_scale_type_name } from '#lib/plot/core/types.ts'

type Pairs = { xs: number[]; ys: number[] }
type Metric = (pairs: Pairs) => number

// sklearn's r2_score: NaN for fewer than 2 pairs, and for constant x 1 if exact else 0.
// Cached per pairs: the badge and the fit's default both ask, as does R2_adj.
const r2_cache = new WeakMap<Pairs, number>()
const r2: Metric = (pairs) => {
  const cached = r2_cache.get(pairs)
  if (cached !== undefined) return cached
  const { xs, ys } = pairs
  const n_pairs = xs.length
  let [mean, res, tot] = [0, 0, 0]
  for (let idx = 0; idx < n_pairs; idx++) mean += xs[idx]
  mean /= n_pairs
  for (let idx = 0; idx < n_pairs; idx++) {
    res += (xs[idx] - ys[idx]) ** 2
    tot += (xs[idx] - mean) ** 2
  }
  const value = n_pairs < 2 ? NaN : tot > 0 ? 1 - res / tot : Number(res === 0)
  r2_cache.set(pairs, value)
  return value
}
const mean_of = ({ xs, ys }: Pairs, term: (x_val: number, y_val: number) => number) => {
  let sum = 0
  for (let idx = 0; idx < xs.length; idx++) sum += term(xs[idx], ys[idx])
  return sum / xs.length
}

// y is the prediction of x. MAPE and R2 equal sklearn's; adjusted R2 needs 3+ pairs
export const PARITY_METRICS = {
  MAE: (pairs) => mean_of(pairs, (x_val, y_val) => Math.abs(x_val - y_val)),
  RMSE: (pairs) => Math.sqrt(mean_of(pairs, (x_val, y_val) => (x_val - y_val) ** 2)),
  MSE: (pairs) => mean_of(pairs, (x_val, y_val) => (x_val - y_val) ** 2),
  MAPE: (pairs) =>
    mean_of(
      pairs,
      (x_val, y_val) => Math.abs(x_val - y_val) / Math.max(Math.abs(x_val), Number.EPSILON),
    ),
  R2: r2,
  R2_adj: (pairs) => {
    const n_pairs = pairs.xs.length
    return n_pairs > 2 ? 1 - ((1 - r2(pairs)) * (n_pairs - 1)) / (n_pairs - 2) : NaN
  },
} satisfies Record<string, Metric>
export type ParityMetric = keyof typeof PARITY_METRICS
const METRIC_LABELS: Partial<Record<ParityMetric, string>> = { R2: `R²`, R2_adj: `R²_adj` }

export interface ParityConfig {
  // Dashed gray y = x line; a style object restyles it (default true)
  identity_line?: boolean | RefLineStyle
  // Least-squares fit over the pairs' x span, labeled with its equation. Unset draws it when
  // R² > 0.3; a style object restyles it
  fit_line?: boolean | RefLineStyle
  // Badge lines: built-in metrics, or label/value pairs computed elsewhere (default MAE, R²).
  // Built-ins cover every finite pair, also ones a log axis can't plot
  metrics?: readonly (ParityMetric | { label: string; value: number })[]
  format?: string // format_num spec for metric values (default `.3~g`)
}

export interface ParityOverlays {
  ref_lines: RefLine[]
  badge_lines: string[]
  fit_label: string | null // the fit's equation, also the fit line's annotation
}

// The badge text with parity lines appended. A snippet badge stays as is: it renders itself
export const with_badge_lines = (
  annotation: PlotAnnotation | undefined,
  lines: readonly string[],
): PlotAnnotation | undefined =>
  typeof annotation === `function` || !lines.length
    ? annotation
    : [annotation, ...lines].filter(Boolean).join(`\n`)

// Least squares in display space (log10 on log axes), so the fit draws as a straight segment.
// Null for fewer than 2 usable points, constant x, or axes other than linear/log.
export function least_squares_fit(
  { xs, ys }: Pairs,
  log: { x: boolean; y: boolean },
): { slope: number; intercept: number; x_span: [number, number] } | null {
  // display-space pairs in typed buffers, then two indexed passes: means, then (co)variance
  const [fit_xs, fit_ys] = [new Float64Array(xs.length), new Float64Array(xs.length)]
  let [n_fit, x_mean, y_mean] = [0, 0, 0]
  for (let idx = 0; idx < xs.length; idx++) {
    const [x_val, y_val] = [xs[idx], ys[idx]]
    if ((log.x && x_val <= 0) || (log.y && y_val <= 0)) continue
    fit_xs[n_fit] = log.x ? Math.log10(x_val) : x_val
    fit_ys[n_fit] = log.y ? Math.log10(y_val) : y_val
    x_mean += fit_xs[n_fit]
    y_mean += fit_ys[n_fit++]
  }
  if (n_fit < 2) return null
  ;[x_mean, y_mean] = [x_mean / n_fit, y_mean / n_fit]
  // a loop, not Math.min(...fit_xs): spreading a million arguments overflows the stack
  let [cov, var_x, lo, hi] = [0, 0, Infinity, -Infinity]
  for (let idx = 0; idx < n_fit; idx++) {
    const fit_x = fit_xs[idx]
    cov += (fit_x - x_mean) * (fit_ys[idx] - y_mean)
    var_x += (fit_x - x_mean) ** 2
    if (fit_x < lo) lo = fit_x
    if (fit_x > hi) hi = fit_x
  }
  if (!(var_x > 0)) return null
  const slope = cov / var_x
  const x_span: [number, number] = log.x ? [10 ** lo, 10 ** hi] : [lo, hi]
  return { slope, intercept: y_mean - slope * x_mean, x_span }
}

// Finite numeric (x, y) pairs of the visible series on the primary axes (y2 holds e.g. CDFs,
// and the fit and identity line use x's and y's scales). Null entries pass, as in `series`.
export const parity_pairs = (
  series: readonly (
    | {
        x: ArrayLike<unknown>
        y: ArrayLike<number>
        visible?: boolean
        x_axis?: `x` | `x2`
        y_axis?: `y` | `y2`
      }
    | null
    | undefined
  )[],
): Pairs => {
  const pairs: Pairs = { xs: [], ys: [] }
  for (const srs of series) {
    if (!srs) continue
    const { x, y, visible = true, x_axis = `x`, y_axis = `y` } = srs
    if (!visible || x_axis === `x2` || y_axis === `y2`) continue
    const n_points = Math.min(x.length, y.length)
    for (let idx = 0; idx < n_points; idx++) {
      const x_val = x[idx]
      const y_val = y[idx]
      if (typeof x_val !== `number` || !Number.isFinite(x_val) || !Number.isFinite(y_val)) {
        continue
      }
      pairs.xs.push(x_val)
      pairs.ys.push(y_val)
    }
  }
  return pairs
}

export function parity_overlays(
  pairs: Pairs,
  { identity_line = true, fit_line, metrics = [`MAE`, `R2`], format = `.3~g` }: ParityConfig,
  scale_types: { x?: ScaleType; y?: ScaleType },
): ParityOverlays {
  const ref_lines: RefLine[] = []
  if (identity_line) {
    const style = {
      color: `gray`,
      width: 1,
      dash: `6 4`,
      ...(identity_line === true ? {} : identity_line),
    }
    ref_lines.push({
      type: `diagonal`,
      slope: 1,
      intercept: 0,
      style,
      label: `y = x`,
      z_index: `below-points`,
    })
  }
  const has_pairs = pairs.xs.length > 0
  const badge_lines = has_pairs
    ? metrics.map((metric) => {
        if (typeof metric === `string` && !Object.hasOwn(PARITY_METRICS, metric)) {
          const known = Object.keys(PARITY_METRICS).join(`, `)
          throw new Error(`parity: unknown metric '${metric}', expected one of ${known}`)
        }
        const [label, value] =
          typeof metric === `string`
            ? [METRIC_LABELS[metric] ?? metric, PARITY_METRICS[metric](pairs)]
            : [metric.label, metric.value]
        return `${label} = ${format_num(value, format)}`
      })
    : []
  const [x_name, y_name] = [scale_types.x, scale_types.y].map((type) =>
    get_scale_type_name(type ?? `linear`),
  )
  const fits_axes = [x_name, y_name].every((name) => name === `linear` || name === `log`)
  const wants_fit = fit_line ?? (has_pairs && PARITY_METRICS.R2(pairs) > 0.3)
  const log = { x: x_name === `log`, y: y_name === `log` }
  const fit = wants_fit && fits_axes ? least_squares_fit(pairs, log) : null
  if (!fit) return { ref_lines, badge_lines, fit_label: null }
  const { slope, intercept, x_span } = fit
  const fit_y = (x_val: number) => {
    const pos = slope * (log.x ? Math.log10(x_val) : x_val) + intercept
    return log.y ? 10 ** pos : pos
  }
  const [x_term, y_term] = [log.x ? `·log10(x)` : `x`, log.y ? `log10(y)` : `y`]
  const sign = intercept >= 0 ? `+` : `-`
  const fit_label = `LS fit: ${y_term} = ${format_num(slope, `.2~g`)}${x_term} ${sign} ${format_num(Math.abs(intercept), `.2~g`)}`
  const style = {
    color: `currentColor`,
    width: 2,
    dash: `8 4`,
    ...(fit_line === true || !fit_line ? {} : fit_line),
  }
  ref_lines.push({
    type: `segment`,
    p1: [x_span[0], fit_y(x_span[0])],
    p2: [x_span[1], fit_y(x_span[1])],
    style,
    label: `LS fit`,
    annotation: { text: fit_label, position: `end`, side: `below`, color: style.color },
  })
  return { ref_lines, badge_lines, fit_label }
}

// A plot's annotation and ref lines with its parity overlays added, after the caller's lines so
// their indices hold. `fit_in_badge` moves the fit's equation from its line into the badge, for
// plots whose ref lines draw no annotations.
export function with_parity(
  series: Parameters<typeof parity_pairs>[0],
  parity: ParityConfig | undefined,
  scale_types: { x?: ScaleType; y?: ScaleType },
  plot: {
    annotation?: PlotAnnotation
    ref_lines?: readonly RefLine[]
    fit_in_badge?: boolean
  },
): { annotation?: PlotAnnotation; ref_lines: readonly RefLine[] } {
  const { annotation, ref_lines = [], fit_in_badge = false } = plot
  if (!parity) return { annotation, ref_lines }
  const overlays = parity_overlays(parity_pairs(series), parity, scale_types)
  const { badge_lines, fit_label } = overlays
  const lines = fit_in_badge
    ? overlays.ref_lines.map(({ annotation: _label, ...line }) => line)
    : overlays.ref_lines
  return {
    annotation: with_badge_lines(
      annotation,
      fit_in_badge && fit_label ? [...badge_lines, fit_label] : badge_lines,
    ),
    ref_lines: [...ref_lines, ...lines],
  }
}
