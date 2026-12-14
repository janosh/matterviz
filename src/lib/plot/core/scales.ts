import { clamp } from 'svelte-widgets/utils'
import { get_d3_interpolator, is_palette_range } from '#lib/colors/scale-names.ts'
import type { D3InterpolateName } from '#lib/colors/scale-names.ts'
import type { Vec2 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import {
  axis_transform,
  range_bounds,
  resolve_axis_range,
  validate_log_range,
} from '#lib/plot/core/interactions.ts'
import {
  type AxisDerive,
  type ColorScale,
  type ColorScaleConfig,
  type ScaleType,
  type SizeScaleConfig,
  type TimeInterval,
  get_arcsinh_threshold,
  get_scale_type_name,
  is_time_scale,
  SCALE_DEFAULTS,
} from '#lib/plot/core/types.ts'
import { clamp01 } from '#lib/utils.ts'
import { range, ticks as d3_ticks } from 'd3-array'
import type { ScaleContinuousNumeric, ScaleTime } from 'd3-scale'
import { scaleLinear, scaleLog, scaleSequential, scaleTime } from 'd3-scale'

// Type for ticks parameter - can be count, array of values, time interval, or object mapping values to labels
export type TicksOption = number | number[] | TimeInterval | Record<number, string>

// A value -> label mapping (as opposed to a tick count, positions or a time interval). The
// `& object` keeps TS from narrowing interval strings away (they have a numeric index too).
export const is_tick_label_map = (
  ticks: TicksOption | null | undefined,
): ticks is Record<number, string> & object =>
  ticks != null && typeof ticks === `object` && !Array.isArray(ticks)

const MS_PER_DAY = 86_400_000

// Every tick is measured and rendered, and a negative `axis.ticks` is a STEP whose count rides
// on the domain: `ticks: -1` over [0, 1e8] built 100,000,001 entries (~800 MB)
const MAX_TICKS = 10_000
const assert_tick_count = (count: number, requested: string, span: number): void => {
  if (count > MAX_TICKS) {
    throw new Error(
      `generate_ticks: ${requested} over a span of ${span} asks for ${Math.ceil(count)} ticks, past the ${MAX_TICKS} cap`,
    )
  }
}

// Dedupe and sort numeric array (used in tick generation)
const dedupe_sort = (arr: number[]): number[] => math.sorted_numbers(new Set(arr))

// Formats that print every value as an integer: `d` types (`d`, `,d`, `~d`) and zero-precision
// fixed point (`.0f`, `,.0f`), but no time (`%d`) or percent (`.0%`) format
export const is_integer_format = (format: string | null | undefined): boolean =>
  typeof format === `string` &&
  !format.includes(`%`) &&
  (format.endsWith(`d`) || format.endsWith(`.0f`))

// Ticks rounded to the integers their labels read, deduped and in-domain (input order kept).
// A domain no integer fits keeps the plain ticks, which tick_label_format labels as decimals.
export const integer_ticks = (ticks: readonly number[], domain: Vec2): number[] => {
  const ints = [...new Set(ticks.map(Math.round))].filter((tick) =>
    math.in_range(tick, domain),
  )
  return ints.length > 0 ? ints : [...ticks]
}

// Whether a plot's data on one axis are integers (sample indices, epochs, counts, years): at
// least one finite value and no fractional one. Non-finite values are skipped like the range
// scans skip them; the scan stops at the first fractional value, so float data cost little.
export function integer_valued(
  columns: Iterable<ArrayLike<number | null | undefined>>,
): boolean {
  let n_finite = 0
  for (const values of columns) {
    // indexed, not for-of: typed and other array-likes carry no iterator type
    const { length } = values
    for (let idx = 0; idx < length; idx++) {
      const val = values[idx]
      if (typeof val !== `number` || !Number.isFinite(val)) continue
      if (!Number.isInteger(val)) return false
      n_finite++
    }
  }
  return n_finite > 0
}

// Tick label format: all-fractional ticks (integer_ticks' fallback) get default decimal
// labels since an integer format would read `0` for all; others keep the format
export const tick_label_format = (
  ticks: readonly number[],
  format: string | undefined,
): string | undefined =>
  is_integer_format(format) && ticks.length > 0 && !ticks.some(Number.isInteger)
    ? undefined
    : format

// --- Arcsinh Scale Implementation ---
// Linear near zero, logarithmic for large |x|, and unlike log handles negatives.
// Formula: y = asinh(x / threshold) = ln(x/c + sqrt((x/c)² + 1))

export interface ArcsinhScale {
  (value: number): number
  domain(): Vec2
  domain(domain: Vec2): ArcsinhScale
  range(): Vec2
  range(range: Vec2): ArcsinhScale
  invert(value: number): number
  ticks(count?: number): number[]
  copy(): ArcsinhScale
}

export type PlotScaleFn =
  | ScaleContinuousNumeric<number, number>
  | ScaleTime<number, number>
  | ArcsinhScale

export function scale_arcsinh(threshold = 1): ArcsinhScale {
  if (!Number.isFinite(threshold) || threshold <= 0) {
    throw new Error(`arcsinh threshold must be a positive finite number, got ${threshold}`)
  }

  let current_domain: Vec2 = [0, 1]
  let current_range: Vec2 = [0, 1]

  const arcsinh_transform = (coord_x: number): number => Math.asinh(coord_x / threshold)
  const transformed_domain = (): Vec2 => [
    arcsinh_transform(current_domain[0]),
    arcsinh_transform(current_domain[1]),
  ]

  const scale = ((value: number): number => {
    const [r_min, r_max] = current_range
    const [t_min, t_max] = transformed_domain()
    // A degenerate domain maps to the range midpoint
    if (t_max === t_min) return (r_min + r_max) / 2
    const frac = (arcsinh_transform(value) - t_min) / (t_max - t_min)
    return r_min + frac * (r_max - r_min)
  }) as ArcsinhScale

  scale.domain = function (domain?: Vec2): Vec2 | ArcsinhScale {
    if (domain === undefined) return current_domain
    current_domain = domain
    return scale
  } as ArcsinhScale[`domain`]

  scale.range = function (output_range?: Vec2): Vec2 | ArcsinhScale {
    if (output_range === undefined) return current_range
    current_range = output_range
    return scale
  } as ArcsinhScale[`range`]

  scale.invert = (value: number): number => {
    const [d_min, d_max] = current_domain
    const [r_min, r_max] = current_range
    // Identical domain endpoints (degenerate case) map to the domain midpoint
    if (d_max === d_min || r_max === r_min) return (d_min + d_max) / 2

    const [t_min, t_max] = transformed_domain()
    const frac = (value - r_min) / (r_max - r_min)
    return Math.sinh(t_min + frac * (t_max - t_min)) * threshold
  }

  scale.ticks = (count = 10): number[] =>
    generate_arcsinh_ticks(current_domain[0], current_domain[1], threshold, count)

  scale.copy = () => scale_arcsinh(threshold).domain(current_domain).range(current_range)

  return scale
}

// Arcsinh ticks: symmetric around zero when possible, with powers of 10 for large values.
// On mixed ranges, count=1 yields just [0]; count>=2 yields zero plus symmetric powers per side.
export function generate_arcsinh_ticks(
  min: number,
  max: number,
  threshold = 1,
  count = 10,
): number[] {
  // Normalize reversed domains (min > max)
  const [lower, upper] = min <= max ? [min, max] : [max, min]
  if (!(lower < upper)) return lower === upper && Number.isFinite(lower) ? [lower] : []

  // For purely positive or purely negative ranges, use log-like spacing
  if (lower >= 0) return generate_positive_arcsinh_ticks(lower, upper, threshold, count)
  if (upper <= 0) {
    // Negative range: mirror the positive logic
    return generate_positive_arcsinh_ticks(-upper, -lower, threshold, count)
      .map((tick) => -tick)
      .toReversed()
  }

  // Mixed range inside the near-linear zone: one shared nice step, so both sides of zero match
  // (per-side steps gave -0.2 spacing below zero and 0.5 above on [-1.3, 1.7])
  if (Math.max(upper, -lower) <= threshold * 2) {
    return count > 0 ? dedupe_sort(d3_ticks(lower, upper, count)) : []
  }

  // Mixed range: symmetric ticks around zero, budget split across both sides so count=4
  // yields ~5 ticks (0, ±a, ±b) like linear/log colorbars rather than collapsing to 3
  const half_count = Math.floor(count / 2)
  // Positive ticks up to `bound`; the negative side mirrors them
  const side = (bound: number) =>
    generate_positive_arcsinh_ticks(0, bound, threshold, half_count).filter((tick) => tick > 0)
  return dedupe_sort([0, ...side(upper), ...side(-lower).map((tick) => -tick)])
}

function generate_positive_arcsinh_ticks(
  min: number,
  max: number,
  threshold: number,
  count: number,
): number[] {
  if (count <= 0 || max <= min) return []
  const in_range = (val: number): boolean => val >= min && val <= max

  // Small range near threshold: arcsinh is near-linear there, so use linear nice ticks.
  // Raw (max - min) / count steps put ticks at unrounded values like 0.676 and 1.288.
  if (max <= threshold * 2) return dedupe_sort(d3_ticks(min, max, count).filter(in_range))

  // Large range: threshold plus powers of 10 (and 2x/5x), never raw (unrounded) domain ends.
  // Powers start at the threshold, below which arcsinh is near-linear and ticks pile onto 0.
  const min_power = Math.floor(Math.log10(Math.max(min, threshold)))
  const powers = range(min_power, Math.ceil(Math.log10(max)) + 1).map((power) => 10 ** power)
  const ticks = [threshold, ...powers].filter(in_range)
  // Intermediate values (2x, 5x) for sparser regions
  if (ticks.length < count) {
    ticks.push(
      ...powers
        .slice(0, -1)
        .flatMap((base) => [base * 2, base * 5])
        .filter(in_range),
    )
  }

  const result = dedupe_sort(ticks)
  // A view inside one decade (zoomed to [518, 663] or [24467, 36156]) holds at most one
  // 1-2-5 multiple, leaving the axis bare: arcsinh is smooth there, so use linear nice ticks
  if (result.length < Math.min(2, count))
    return dedupe_sort(d3_ticks(min, max, count).filter(in_range))
  // Respect `count` by dropping near-zero ticks first: they crowd together in arcsinh space,
  // while the largest-magnitude ones anchor the range extent
  return result.length > count ? result.slice(-count) : result
}

// Create a scale function based on type, domain, and range. Time axes are linear scales over
// epoch milliseconds (tick generation alone is time-aware), so no Date wrapping is needed.
export function create_scale(
  scale_type: ScaleType,
  domain: Vec2,
  output_range: Vec2,
): ScaleContinuousNumeric<number, number> | ArcsinhScale {
  const [min_val, max_val] = domain
  const type_name = get_scale_type_name(scale_type)

  if (type_name === `log`) {
    // Recover non-positive bounds without flooring valid small values. A fully invalid
    // domain stays finite and recoverable, without widening a collapsed view.
    return scaleLog()
      .domain(positive_log_domain(min_val, max_val, 1))
      .range(output_range)
  }
  if (type_name === `arcsinh`) {
    return scale_arcsinh(get_arcsinh_threshold(scale_type)).domain(domain).range(output_range)
  }
  return scaleLinear().domain(domain).range(output_range)
}

const DERIVE_SAMPLES = 64
// Scale of an axis showing a function of another (x2_axis.derive): derived values sit where
// `base` puts their inverse; the domain is the forward image of base's (descending for a
// decreasing map). forward is sampled at DERIVE_SAMPLES pixel steps of base's view: a pole on
// an end sample (1240/E at E = 0) shrinks the domain to the outermost finite samples, while a
// non-finite interior sample, a map that is not strictly monotonic (constant included) or an
// inverse that doesn't undo forward gives a NaN domain: the axis shows no ticks, not misplaced
// ones. A log tick scheme over a domain that isn't strictly positive ticks linearly.
export function derived_scale(
  base: ScaleContinuousNumeric<number, number> | ArcsinhScale,
  { forward, inverse }: AxisDerive,
  tick_scale_type: ScaleType = `linear`,
): ArcsinhScale {
  // d3's linear/log scales fit the ArcsinhScale surface used here (call, domain, range, invert)
  let current = base.copy() as ArcsinhScale
  const scale = ((value: number): number => current(inverse(value))) as ArcsinhScale
  const derived_domain = (): Vec2 => {
    const [lo, hi] = current.domain()
    const [px_lo, px_hi] = current.range()
    const bases = [
      lo,
      ...Array.from({ length: DERIVE_SAMPLES - 1 }, (_, idx) =>
        current.invert(px_lo + ((idx + 1) / DERIVE_SAMPLES) * (px_hi - px_lo)),
      ),
      hi,
    ]
    const first = Number(!Number.isFinite(forward(lo)))
    const last = bases.length - 1 - Number(!Number.isFinite(forward(hi)))
    const kept = bases.slice(first, last + 1)
    const values = kept.map(forward)
    const steps = values.slice(1).map((value, idx) => value - values[idx])
    const tol = 1e-9 * Math.max(Math.abs(lo), Math.abs(hi))
    const valid =
      values.every(Number.isFinite) &&
      (steps.every((step) => step > 0) || steps.every((step) => step < 0)) &&
      kept.every((value, idx) => Math.abs(inverse(values[idx]) - value) <= tol)
    return valid ? [values[0], values[values.length - 1]] : [NaN, NaN]
  }
  scale.domain = function (domain?: Vec2): Vec2 | ArcsinhScale {
    if (domain === undefined) return derived_domain()
    current = current.copy().domain([inverse(domain[0]), inverse(domain[1])])
    return scale
  } as ArcsinhScale[`domain`]
  scale.range = function (output_range?: Vec2): Vec2 | ArcsinhScale {
    if (output_range === undefined) return current.range()
    current = current.copy().range(output_range)
    return scale
  } as ArcsinhScale[`range`]
  scale.invert = (pixel: number): number => forward(current.invert(pixel))
  scale.ticks = (count = 10): number[] => {
    const domain = derived_domain()
    if (!domain.every(Number.isFinite)) return []
    const tick_type = derived_tick_type(tick_scale_type, domain)
    return generate_ticks(domain, tick_type, count, create_scale(tick_type, domain, [0, 1]))
  }
  scale.copy = () => derived_scale(current, { forward, inverse }, tick_scale_type)
  return scale
}

// A derived axis's tick scheme over `domain`: log needs it strictly positive, else linear
export const derived_tick_type = (tick_scale_type: ScaleType, domain: Vec2): ScaleType =>
  get_scale_type_name(tick_scale_type) === `log` && !(Math.min(...domain) > 0)
    ? `linear`
    : tick_scale_type

// Minor ticks of a log axis: 2..9 x each decade (2 and 5 past 4 decades, none past 8) plus every
// power of ten strided majors skip, minus the majors. Over `max_count` (40 at one per decade) gives none, not a band.
export function generate_log_minor_ticks(
  domain: Vec2,
  major_ticks: readonly number[],
  max_count = 150,
): number[] {
  const [min, max] = range_bounds(domain)
  if (!(min > 0) || !Number.isFinite(max) || !(max > min)) return []
  const n_decades = Math.log10(max / min)
  const mantissas =
    n_decades <= 4 ? [1, 2, 3, 4, 5, 6, 7, 8, 9] : n_decades <= 8 ? [1, 2, 5] : [1]
  // one tick per decade past 8 decades: over 40 of those already reads as a band
  const cap = mantissas.length === 1 ? Math.min(max_count, 40) : max_count
  const [min_power, max_power] = [Math.floor(Math.log10(min)), Math.ceil(Math.log10(max))]
  if (max_power - min_power > cap) return []
  const is_major = (tick: number): boolean =>
    major_ticks.some((major) => Math.abs(major - tick) <= 1e-9 * tick)
  const ticks: number[] = []
  for (let power = min_power; power <= max_power; power++) {
    for (const mantissa of mantissas) {
      // dividing by an exact power of ten keeps 3e-1 at 0.3 rather than 3 * 0.1 = 0.30000000000000004
      const tick = power < 0 ? mantissa / 10 ** -power : mantissa * 10 ** power
      if (tick >= min && tick <= max && !is_major(tick)) ticks.push(tick)
    }
  }
  return ticks.length > cap ? [] : ticks
}

// Build the four axis scales for a 2D plot in one call: x/x2 share the horizontal pixel span,
// y/y2 the inverted vertical one; an x2 with `derive` is a derived_scale over x. Shared by
// cartesian-frame and BarPlot/BoxPlot/Histogram.
export function create_axis_scales<A extends { scale_type?: ScaleType; derive?: AxisDerive }>(
  axes: { x: A; x2: A; y: A; y2: A },
  ranges: { x: Vec2; x2: Vec2; y: Vec2; y2: Vec2 },
  pad: { l: number; r: number; t: number; b: number },
  width: number,
  height: number,
) {
  const x_px: Vec2 = [pad.l, width - pad.r]
  const y_px: Vec2 = [height - pad.b, pad.t]
  const scale = (axis: A, domain: Vec2, pixel_x: Vec2) =>
    create_scale(axis.scale_type ?? `linear`, domain, pixel_x)
  const x_scale = scale(axes.x, ranges.x, x_px)
  const { derive } = axes.x2
  if (derive && get_scale_type_name(axes.x.scale_type) === `time`) {
    throw new Error(`x2_axis.derive needs a numeric x axis, got scale_type 'time'`)
  }
  return {
    x: x_scale,
    x2: derive
      ? derived_scale(x_scale, derive, axes.x2.scale_type ?? axes.x.scale_type)
      : scale(axes.x2, ranges.x2, x_px),
    y: scale(axes.y, ranges.y, y_px),
    y2: scale(axes.y2, ranges.y2, y_px),
  }
}

// Local-time starts (as d3's time ticks) of every month or year in [min_val, max_val]
const calendar_starts = (
  min_val: number,
  max_val: number,
  unit: `month` | `year`,
): number[] => {
  const first = new Date(min_val)
  const date = new Date(min_val)
  // setFullYear, not the Date constructor, which reads years 0-99 as 1900-1999
  date.setFullYear(first.getFullYear(), unit === `year` ? 0 : first.getMonth(), 1)
  const starts: number[] = []
  let time = date.setHours(0, 0, 0, 0)
  while (time <= max_val) {
    if (time >= min_val) starts.push(time)
    if (unit === `year`) date.setFullYear(date.getFullYear() + 1)
    else date.setMonth(date.getMonth() + 1)
    // re-floored: after a DST change at midnight on the 1st, setMonth keeps the 01:00
    time = date.setHours(0, 0, 0, 0)
  }
  return starts
}

// Unified tick generation function
export function generate_ticks(
  domain: Vec2,
  scale_type: ScaleType,
  ticks_option: TicksOption | undefined,
  scale_fn: PlotScaleFn, // D3 scale function with .ticks() method
  // `integer`: the axis's data are integers (see integer_valued), so its generated linear ticks
  // (default or a tick count) step by whole units; tick positions, labels and steps still win
  options: { default_count?: number; format?: string; integer?: boolean } = {},
): number[] {
  const { default_count = 8, format, integer = false } = options
  // Descending domains are supported; branches below need ascending bounds (else zero ticks)
  const [min_val, max_val] = range_bounds(domain)
  const positive_count =
    typeof ticks_option === `number` && ticks_option > 0 ? ticks_option : undefined
  if (positive_count) {
    assert_tick_count(positive_count, `a tick count of ${positive_count}`, max_val - min_val)
  }

  // No repeats (keyed tick lists throw on one); arrays keep order and out-of-range positions
  if (is_tick_label_map(ticks_option)) {
    return dedupe_sort(
      Object.keys(ticks_option)
        .map(tick_key_value)
        .filter((val) => Number.isFinite(val) && val >= min_val && val <= max_val),
    )
  }

  if (Array.isArray(ticks_option)) return [...new Set(ticks_option)]

  // Integer formats round each generated label: 0.5 steps read `0, 1, 1, 2`. Integer data
  // (sample indices, counts) have nothing between whole units to mark, so their fractional
  // steps round onto every integer the same way (steps of 1+ are integers already). A tick
  // count only asks for a density (charts merge in a default one), so it rounds too. Explicit
  // positions and label maps returned above, and steps (negative counts), are the caller's.
  const integer_data =
    integer &&
    (ticks_option === undefined || positive_count !== undefined) &&
    get_scale_type_name(scale_type) === `linear`
  if (is_integer_format(format) || integer_data) {
    const ticks = generate_ticks(domain, scale_type, ticks_option, scale_fn, { default_count })
    return math.sorted_numbers(integer_ticks(ticks, domain))
  }

  if (is_time_scale(scale_type)) {
    // Interval requests (`day`/`month`/`year` or a negative day count) ask d3 for one tick per
    // interval in the domain, so it picks that interval; a positive number is a plain count.
    const INTERVAL_DAYS: Record<string, number> = { day: 1, month: 30, year: 365 }
    const interval_days: number | undefined =
      typeof ticks_option === `number` && ticks_option < 0
        ? -ticks_option
        : typeof ticks_option === `string`
          ? INTERVAL_DAYS[ticks_option]
          : undefined
    const count =
      interval_days !== undefined
        ? Math.max(1, Math.ceil((max_val - min_val) / (interval_days * MS_PER_DAY)))
        : (positive_count ?? 10)
    // Interval counts ride on the domain: `day` over two centuries asks for 73k ticks
    if (interval_days !== undefined) {
      assert_tick_count(count, `a tick interval of ${interval_days} day(s)`, max_val - min_val)
    }
    // Month and year starts are listed outright: d3 picks its interval from the count, so a
    // short span (`month` over 10 days) gets weekly ticks and none of them a month start
    if (ticks_option === `month` || ticks_option === `year`) {
      return calendar_starts(min_val, max_val, ticks_option)
    }
    const dates = scaleTime()
      .domain([new Date(min_val), new Date(max_val)])
      .ticks(count)
    return dates.map((date) => date.getTime())
  }

  const type_name = get_scale_type_name(scale_type)

  if (type_name === `log`) return generate_log_ticks(min_val, max_val, positive_count)

  if (type_name === `arcsinh`) {
    const threshold = get_arcsinh_threshold(scale_type)
    return generate_arcsinh_ticks(min_val, max_val, threshold, positive_count ?? default_count)
  }

  // Linear scale with interval (negative number indicates interval): every multiple k of the
  // step inside the domain. k comes from the bounds in step units, where float error is about
  // |k| * 2e-16, so a 1e-9 step tolerance (far below anything visible) keeps a bound that
  // lands on a multiple (-0.3 / 0.1 = -2.9999999999999996) up to |k| ~ 1e6. Ticks divide by
  // the inverse step when it is an integer, so 0.1 steps read 0.3, not 3 * 0.1 = 0.30000000000000004
  // (PlotAxis hides labels outside the domain); clamping absorbs dust on other steps.
  if (typeof ticks_option === `number` && ticks_option < 0) {
    const interval = Math.abs(ticks_option)
    const first = Math.ceil(min_val / interval - 1e-9)
    const last = Math.floor(max_val / interval + 1e-9)
    assert_tick_count(last - first + 1, `a tick interval of ${interval}`, max_val - min_val)
    const inverse = 1 / interval
    const tick_at = Number.isInteger(inverse)
      ? (step: number) => step / inverse
      : (step: number) => step * interval
    return range(first, last + 1).map((step) => clamp(tick_at(step), min_val, max_val))
  }

  return scale_fn.ticks(positive_count ?? default_count).map(Number)
}

// Finite raw-array extent with a count for padding and renderability checks.
export type RunningExtent = {
  min?: number
  max?: number
  min_positive?: number
  n_finite: number
}

export const empty_extent = (): RunningExtent => ({ n_finite: 0 })

// Fold values into acc without concatenating series or allocating point objects. With
// `weights` (index-aligned), values whose weight is non-finite are skipped, as binning drops them.
export function accumulate_extent(
  acc: RunningExtent,
  values: ArrayLike<number | null | undefined>,
  weights?: ArrayLike<number>,
): RunningExtent {
  let min_positive = acc.min_positive ?? Infinity
  // indexed, not for-of: typed and other array-likes (dense series) carry no iterator type
  const { length } = values
  for (let idx = 0; idx < length; idx++) {
    const val = values[idx]
    if (typeof val !== `number` || !Number.isFinite(val)) continue
    if (weights && !Number.isFinite(weights[idx])) continue
    acc.n_finite++
    if (acc.min === undefined || val < acc.min) acc.min = val
    if (acc.max === undefined || val > acc.max) acc.max = val
    if (val > 0 && val < min_positive) min_positive = val
  }
  if (min_positive < Infinity) acc.min_positive = min_positive
  return acc
}

// Series slice the colour/size scale builders read; null entries are skipped
type ScaleValueSeries =
  | {
      color_values?: ArrayLike<number | null> | null
      size_values?: ArrayLike<number | null> | null
    }
  | null
  | undefined

// Collect only the channel a caller needs; color-only hosts must not scan size samples.
export function collect_series_extent(
  series: readonly ScaleValueSeries[],
  channel: `color_values` | `size_values`,
): RunningExtent {
  const extent = empty_extent()
  for (const srs of series) {
    const values = srs?.[channel]
    if (values) accumulate_extent(extent, values)
  }
  return extent
}

// Auto [min, max] of a colour/size extent, [0, 1] if empty. Log scales use the smallest
// positive value for a non-positive min (LOG_EPS would squash values into the ramp's top).
export const auto_scale_range = (
  { min = 0, max = 1, min_positive }: RunningExtent,
  scale_type?: ScaleType,
): Vec2 => [get_scale_type_name(scale_type) === `log` ? (min_positive ?? min) : min, max]

// Finite colour and size extents without concatenating series. NaN/null entries use the
// series colour/radius, so they must not widen either scale.
export function collect_scale_ranges(
  series: readonly ScaleValueSeries[],
  scale_types: { color?: ScaleType; size?: ScaleType } = {},
): {
  color_extent: RunningExtent
  color_range: Vec2
  size_range: Vec2
} {
  const color_extent = collect_series_extent(series, `color_values`)
  return {
    color_extent,
    color_range: auto_scale_range(color_extent, scale_types.color),
    size_range: collect_size_range(series, scale_types.size),
  }
}

// Size bounds without retaining a copy of every sample. Reuse across radius/type changes.
export const collect_size_range = (
  series: readonly ScaleValueSeries[],
  scale_type?: ScaleType,
): Vec2 => auto_scale_range(collect_series_extent(series, `size_values`), scale_type)

// Pixel scale holding values below a log axis's domain floor at the floor (bar baselines,
// whisker lows) instead of NaN geometry. Non-log scales are returned unchanged.
export const log_floor_scale = (
  scale: (val: number) => number,
  scale_type: ScaleType | undefined,
  domain: readonly number[],
): ((val: number) => number) => {
  if (get_scale_type_name(scale_type) !== `log`) return scale
  const floor = Math.min(...domain)
  return (val) => scale(Math.max(val, floor))
}

// Preserve positive bounds and direction, replacing a non-positive lower bound (LOG_EPS
// only as last resort). `widen` expands collapsed auto domains, stays 1 for exact views.
export const positive_log_domain = (lower: number, upper: number, widen = 1.1): Vec2 => {
  const descending = lower > upper
  const [low, high] = descending ? [upper, lower] : [lower, upper]
  const floor =
    low > 0
      ? low
      : high > 0
        ? Math.min(math.LOG_EPS, Math.max(Number.MIN_VALUE, high / 10))
        : math.LOG_EPS
  const ceiling = high > floor ? high : floor * widen
  return validate_log_range(descending ? [ceiling, floor] : [floor, ceiling])
}

// Range padding factor that leaves `edge_px` between the outermost data and the frame of an
// axis `axis_px` long, so marks centred on the data ends draw whole (0.05 when too short, 0
// when nothing reaches past the data)
export const edge_range_padding = (edge_px: number, axis_px: number): number =>
  edge_px <= 0 ? 0 : axis_px > 2 * edge_px ? edge_px / (axis_px - 2 * edge_px) : 0.05

export function nice_range_from_extent(
  { min: min_ext, max: max_ext, min_positive, n_finite }: RunningExtent,
  limits: [number | null, number | null],
  scale_type: ScaleType,
  padding_factor: number,
  {
    is_time = false,
    edge_padding = 0,
    nice = true,
  }: {
    is_time?: boolean
    // Padding factor of marks centred on the data ends (edge_range_padding). After nicing, each
    // automatic end widens just enough for those marks to draw whole (also when the other end
    // is pinned, and past an end snapped to an observed 0), not by a whole extra tick step.
    edge_padding?: number
    // false keeps the padded data ends instead of rounding them out to nice tick values
    nice?: boolean
  } = {},
): Vec2 {
  // An inset would cut the data ends off (no caller passes one), and NaN poisons the range
  if (!(padding_factor >= 0))
    throw new RangeError(`range_padding must be >= 0, got ${padding_factor}`)
  const [min, max] = limits
  const type_name = get_scale_type_name(scale_type)
  // Invalid log samples must not hide a smaller positive sample in the same series.
  if (!is_time && type_name === `log`) min_ext = min_positive ?? min_ext
  let [data_min, data_max] = resolve_axis_range(
    { range: limits, scale_type: is_time ? `time` : scale_type },
    [min_ext ?? 0, max_ext ?? 1],
  )
  const can_snap_zero =
    min_ext !== undefined &&
    max_ext !== undefined &&
    min_ext < max_ext &&
    !is_time &&
    type_name !== `log`
  const snap_zero_min = can_snap_zero && min === null && min_ext === 0 && data_min === 0
  const snap_zero_max = can_snap_zero && max === null && max_ext === 0 && data_max === 0
  const { forward, inverse } =
    !is_time && type_name === `log`
      ? { forward: Math.log10, inverse: (value: number) => 10 ** value }
      : axis_transform(is_time ? `time` : scale_type)
  // A log bound <= 0 is invalid and replaced like a missing one
  const is_auto = (bound: number | null): boolean =>
    bound === null || (!is_time && type_name === `log` && bound <= 0)

  // Widen the automatic ends of `ends` least so each data end inside it sits the marks'
  // share f / (1 + 2f) of the axis (in the scale's metric) inside the frame. Moving one end
  // shrinks the other's share, so when both fall short they solve together: data ± f·span.
  const fit_marks = (ends: Vec2): Vec2 => {
    const [lower, upper] = ends
    if (!(edge_padding > 0) || min_ext === undefined || max_ext === undefined) return ends
    const [lo, hi, data_lo, data_hi] = [lower, upper, min_ext, max_ext].map(forward)
    if (!(lo < hi)) return ends
    const inside = (value: number): boolean => value >= lo && value <= hi
    const fit_lo = is_auto(min) && inside(data_lo)
    const fit_hi = is_auto(max) && inside(data_hi)
    const share = edge_padding / (1 + 2 * edge_padding)
    // the end that leaves its data end exactly `share` of the axis, given the opposite end
    const lo_for = (top: number) => (data_lo - share * top) / (1 - share)
    const hi_for = (bottom: number) => (data_hi - share * bottom) / (1 - share)
    let new_lo = fit_lo ? Math.min(lo, lo_for(hi)) : lo
    let new_hi = fit_hi ? Math.max(hi, hi_for(new_lo)) : hi
    if (fit_lo && new_hi > hi && lo_for(new_hi) < new_lo) {
      const pad = edge_padding * (data_hi - data_lo)
      new_lo = Math.min(new_lo, data_lo - pad)
      new_hi = Math.max(new_hi, data_hi + pad)
    }
    // the asinh/sinh round trip can land an ulp inside the end it widens
    return [
      new_lo < lo ? Math.min(lower, inverse(new_lo)) : lower,
      new_hi > hi ? Math.max(upper, inverse(new_hi)) : upper,
    ]
  }

  // Apply padding *only if* limits were NOT provided
  if (min === null && max === null && n_finite > 0) {
    // Compared in the scale's metric: [1e15, 1e15 + 1] is one point on a log axis, where
    // padding by the zero span left nice() a collapsed [1e15, 1e15]
    if (forward(data_min) !== forward(data_max)) {
      if (!is_time && type_name === `log`)
        [data_min, data_max] = positive_log_domain(data_min, data_max)
      // Pad in the scale's metric; linear and time transforms are identity functions. The
      // asinh/sinh round trip can land an ulp inside the data, which would cull the end points.
      const lower = forward(data_min)
      const upper = forward(data_max)
      const padding = (upper - lower) * padding_factor
      data_min = Math.min(data_min, inverse(lower - padding))
      data_max = Math.max(data_max, inverse(upper + padding))
      // Handle single data point case with fixed relative padding
    } else if (is_time) {
      data_min -= MS_PER_DAY
      data_max += MS_PER_DAY
    } else if (type_name === `log`) {
      ;[data_min, data_max] = positive_log_domain(data_min, data_max, 1)
      data_min = Math.max(Number.MIN_VALUE, data_min / 1.1)
      data_max *= 1.1
    } else if (type_name === `arcsinh`) {
      // Arcsinh: 10% padding in transformed space
      const asinh_val = forward(data_min)
      const padding = Math.abs(asinh_val) * 0.1 || 0.1 // Use 0.1 if transformed value is 0 (i.e. data_min = 0)
      data_min = inverse(asinh_val - padding)
      data_max = inverse(asinh_val + padding)
    } else {
      const padding_abs = data_min === 0 ? 1 : Math.abs(data_min * 0.1) // 10% additive padding, or 1 if value is 0
      data_min -= padding_abs
      data_max += padding_abs
    }
    if (!is_time && type_name === `log`) validate_log_range([data_min, data_max])
  }

  // If time or no range after padding, return the (potentially padded) domain directly
  if (data_min === data_max) return [data_min, data_max]
  if (is_time) return fit_marks([data_min, data_max])

  // D3's nice() for pretty boundaries, except arcsinh and `nice: false`, which keep the padded
  // domain (a log one floored at its smallest positive value)
  if (type_name === `arcsinh` || !nice) {
    const ends: Vec2 =
      type_name === `log` ? positive_log_domain(data_min, data_max) : [data_min, data_max]
    const result = fit_marks([snap_zero_min ? 0 : ends[0], snap_zero_max ? 0 : ends[1]])
    return type_name === `log` ? validate_log_range(result) : result
  }

  const scale =
    type_name === `log`
      ? scaleLog().domain(positive_log_domain(data_min, data_max))
      : scaleLinear().domain([data_min, data_max])

  scale.nice()
  const [nice_min = data_min, nice_max = data_max] = scale.domain()
  // Nice ticks may expand automatic endpoints, but must not round a valid explicit bound.
  const lower = min !== null && (type_name !== `log` || min > 0) ? min : nice_min
  const upper = max !== null && (type_name !== `log` || max > 0) ? max : nice_max
  const result = fit_marks([snap_zero_min ? 0 : lower, snap_zero_max ? 0 : upper])
  return type_name === `log` ? validate_log_range(result) : result
}

// d3's fine log ticks step through every mantissa 1-9 whatever the count. Keep the set
// (all, 1-2-5 or 1 mantissas) closest to the count (ties keep the denser), then every n-th
// tick if that still overshoots by more than one ([2..8] -> [2, 4, 6, 8] for 5).
const thin_log_ticks = (ticks: number[], count: number): number[] => {
  const mantissa = (tick: number): number => tick / 10 ** Math.floor(Math.log10(tick) + 1e-9)
  const has_mantissa = (digits: number[]) => (tick: number) =>
    digits.some((digit) => Math.abs(mantissa(tick) - digit) < 1e-9)
  const best = [[1, 2, 5], [1]]
    .map((digits) => ticks.filter(has_mantissa(digits)))
    .filter((subset) => subset.length >= 2)
    .reduce(
      (closest, subset) =>
        Math.abs(subset.length - count) < Math.abs(closest.length - count) ? subset : closest,
      ticks,
    )
  if (best.length <= count + 1) return best
  const stride = Math.ceil(best.length / (count + 1))
  return best.filter((_, idx) => idx % stride === 0)
}

// Log ticks: powers of 10 (with an explicit count, every n-th past count + 1 of them, at
// least two); 1-2-5 mantissas under three decades when > 5 ticks are asked; d3's mantissa
// ticks (thinned toward the count) where fewer than two powers fit.
export function generate_log_ticks(min: number, max: number, count?: number): number[] {
  ;[min, max] = positive_log_domain(Math.min(min, max), Math.max(min, max), 1)
  const min_power = Math.floor(Math.log10(min))
  const max_power = Math.ceil(Math.log10(max))
  const in_range = (tick: number): boolean => tick >= min && tick <= max
  const powers = range(min_power, max_power + 1).map((power: number) => 10 ** power)
  const tick_count = count !== undefined && count > 0 ? count : 5
  // Exponents a multiple of the stride, so 1 stays a tick
  const all_powers = powers.filter(in_range)
  const stride = count ? Math.ceil(all_powers.length / (tick_count + 1)) : 1
  const strided = all_powers.filter((tick) => Math.round(Math.log10(tick)) % stride === 0)
  const in_range_powers = strided.length >= 2 ? strided : all_powers
  // Powers of ten, or d3's fine mantissa ticks when fewer than two powers fall in range
  const fine_ticks =
    in_range_powers.length < 2
      ? thin_log_ticks(scaleLog().domain([min, max]).ticks(tick_count), tick_count)
      : []
  const base_ticks = fine_ticks.length > 0 ? fine_ticks : in_range_powers
  // Decades the domain actually spans: floor/ceil of the bounds would count [0.5, 50] as three
  if (Math.log10(max / min) < 3 && tick_count > 5) {
    const mantissa_ticks = powers
      .flatMap((power) => [power, power * 2, power * 5])
      .filter(in_range)
    // A generous count densifies sparse powers with 1-2-5 mantissas, but never swaps in fewer
    // ticks than a smaller count gets (e.g. [2, 5] instead of d3's [2..8] on [2, 8])
    if (mantissa_ticks.length > base_ticks.length) return mantissa_ticks
  }
  return base_ticks
}

// Map ticks sit at Number(key), so keys not in JS's spelling (`0.50`, `1e3`) match by value,
// but a blank key names none (Number('') and Number(' ') are 0)
const tick_key_value = (key: string): number => (key.trim() ? Number(key) : Number.NaN)
export const get_tick_label = (
  tick_value: number,
  ticks_option: TicksOption | undefined,
): string | null =>
  is_tick_label_map(ticks_option)
    ? (ticks_option[tick_value] ??
      Object.entries(ticks_option).find(([key]) => tick_key_value(key) === tick_value)?.[1] ??
      null)
    : null

// Log domain shared by every colour-scale builder: non-positive bounds fall back to LOG_EPS
// (no NaN), positive bounds are kept however small and in the caller's order. Equal bounds
// widen 10% each way so the value sits mid-ramp, as on linear/arcsinh scales.
const log_color_domain = ([lower, upper]: Vec2): Vec2 => {
  const safe_lo = lower > 0 ? lower : math.LOG_EPS
  const safe_hi = upper > 0 ? upper : math.LOG_EPS
  return validate_log_range(
    safe_lo === safe_hi ? [safe_lo / 1.1, safe_lo * 1.1] : [safe_lo, safe_hi],
  )
}

// Scale positioning ticks and gradient stops along a color ramp (ColorBar). Unlike
// create_scale's axis floor, log uses log_color_domain.
export const color_ramp_scale = (scale_type: ScaleType, domain: Vec2, output: Vec2) =>
  get_scale_type_name(scale_type) === `log`
    ? scaleLog().domain(log_color_domain(domain)).range(output)
    : create_scale(scale_type, domain, output)

// Bare scheme names expand to a config so every component reads one shape. default_scheme
// fills an unset scheme for components whose palette default isn't viridis (diverging slices).
export const to_color_scale_config = (
  color_scale: ColorScale,
  default_scheme?: ColorScaleConfig[`scheme`],
): ColorScaleConfig => {
  const config = typeof color_scale === `string` ? { scheme: color_scale } : color_scale
  return config.scheme || !default_scheme ? config : { ...config, scheme: default_scheme }
}

// A color or size scale's set value_range ends win; unset ends fall back to the lazily
// computed auto_range, except one landing on or past the set end extends away from it as on
// one-sided axis ranges (resolve_axis_range), so the ramp never flips against the auto
// range's direction and data past the set end take its color or radius. A color scale's
// `symmetric` widens the range to its midpoint (default 0) ± the farther end's distance,
// keeping the range's direction. Log scales treat a non-positive end as unset (LOG_EPS would
// squash colors into the ramp's top, radii onto the smallest marker). Validates a color
// scale's midpoint and symmetric.
export const resolve_value_range = (
  scale:
    | D3InterpolateName
    | (Pick<ColorScaleConfig | SizeScaleConfig, `type` | `value_range`> &
        Pick<ColorScaleConfig, `midpoint` | `symmetric`>),
  auto_range: Vec2 | (() => Vec2),
): Vec2 => {
  const config = typeof scale === `string` ? {} : scale
  const { type, value_range = [null, null], midpoint, symmetric } = config
  const is_log = get_scale_type_name(type) === `log`
  if (midpoint !== undefined && !(Number.isFinite(midpoint) && (!is_log || midpoint > 0)))
    throw new Error(
      `color_scale.midpoint must be a finite number (> 0 on log scales), got ${midpoint}`,
    )
  if (symmetric && is_log)
    throw new Error(`color_scale.symmetric needs a linear or arcsinh scale, got log`)
  const [lower, upper] = value_range.map((end) =>
    is_log && end != null && end <= 0 ? null : end,
  )
  if (lower != null && upper != null) return [lower, upper]
  let auto = typeof auto_range === `function` ? auto_range() : auto_range
  const descending = auto[0] > auto[1]
  // A log range extended past its set end spans the auto range's ratio, which a non-positive
  // auto end would blow up to max / LOG_EPS: span 1.1x instead
  const [naive_start, naive_end] = [lower ?? auto[0], upper ?? auto[1]]
  const extends_past = descending ? naive_start <= naive_end : naive_start >= naive_end
  const auto_max = Math.max(...auto)
  if (is_log && extends_past && Math.min(...auto) <= 0 && auto_max > 0) {
    auto = descending ? [auto_max, auto_max / 1.1] : [auto_max / 1.1, auto_max]
  }
  // resolve_axis_range expects an ascending auto range: resolve a descending one mirrored
  const [start, end] = descending
    ? resolve_axis_range(
        { range: [upper, lower], scale_type: type },
        auto.toReversed(),
      ).toReversed()
    : resolve_axis_range({ range: [lower, upper], scale_type: type }, auto)
  if (!symmetric) return [start, end]
  const center = midpoint ?? 0
  const radius = Math.max(Math.abs(start - center), Math.abs(end - center))
  const sign = start <= end ? 1 : -1
  return [lower ?? center - sign * radius, upper ?? center + sign * radius]
}

// value_range with one end pinned to `value` (null returns it to auto), the other end kept
// set or auto (never a resolved value, which a one-sided range may extend past the data).
// Undefined once both ends are auto. Backs the min/max inputs of color range controls.
export const set_range_end = (
  value_range: ColorScaleConfig[`value_range`],
  end_idx: 0 | 1,
  value: number | null,
): ColorScaleConfig[`value_range`] => {
  const ends: [number | null, number | null] = [...(value_range ?? [null, null])]
  ends[end_idx] = value
  return ends.some((end) => end != null) ? ends : undefined
}

// The end a color range's min/max <input type="number"> sets via set_range_end: null when
// emptied (back to auto), undefined to keep the range on a partial entry (`-`, `1e` read as
// `` but are flagged by badInput) or a non-finite value
export const range_input_end = ({
  value,
  validity,
  valueAsNumber,
}: Pick<HTMLInputElement, `value` | `validity` | `valueAsNumber`>):
  | number
  | null
  | undefined =>
  validity.badInput
    ? undefined
    : value.trim() === ``
      ? null
      : Number.isFinite(valueAsNumber)
        ? valueAsNumber
        : undefined

// ColorScaleSelect binding: the shown scheme name (null for a function, as MultiSelect's
// empty single value) and the color scale with a picked scheme swapped in, a bare name
// staying a name
export const scheme_name = (color_scale: ColorScale): D3InterpolateName | null => {
  const { scheme = SCALE_DEFAULTS.scheme } = to_color_scale_config(color_scale)
  return typeof scheme === `string` ? scheme : null
}
export const with_scheme = (
  color_scale: ColorScale,
  scheme: D3InterpolateName | null | undefined,
): ColorScale =>
  typeof color_scale === `string` && scheme
    ? scheme
    : { ...to_color_scale_config(color_scale), scheme: scheme ?? undefined }

// t in [0, 1] -> color over the palette_range slice of the scheme (descending runs backwards).
// Shared by density cells, legend ramps and color bars so clipped palettes stay identical.
export function color_interpolator(color_scale: ColorScale) {
  const { scheme = SCALE_DEFAULTS.scheme, palette_range = [0, 1] } =
    to_color_scale_config(color_scale)
  if (!is_palette_range(palette_range))
    throw new Error(`Invalid palette_range: ${palette_range}`)
  const [start, end] = palette_range
  const interpolate = typeof scheme === `function` ? scheme : get_d3_interpolator(scheme)
  return (fraction: number): string => interpolate(start + fraction * (end - start))
}

// Data value -> color, plus the config with value_range resolved for ColorBar to draw.
// value_range[0] takes the palette start whichever way the range runs; values outside it
// take the end colors, so clipped or cyclic palettes never extrapolate.
export function resolve_color_scale(
  color_scale: ColorScale,
  auto_range: Vec2 | (() => Vec2),
): {
  color_fn: (value: number) => string
  // A value's place along the palette in [0, 1] (NaN where the scale can't map it, e.g. <= 0
  // on log), and the color at such a place, e.g. to quantize colors into a few steps
  position: (value: number) => number
  color_at: (fraction: number) => string
  color_scale: ColorScaleConfig & { value_range: Vec2 }
} {
  const config = to_color_scale_config(color_scale)
  const value_range = resolve_value_range(config, auto_range)
  const type_name = get_scale_type_name(config.type)
  const is_log = type_name === `log`
  // a symmetric range centers on the midpoint, 0 unless set
  const midpoint = config.midpoint ?? (config.symmetric ? 0 : undefined)
  // a value's place along value_range in the type's spacing, unclamped as a midpoint may lie
  // outside the range. log's lerp keeps an infinite place signed (d3's default gives NaN).
  // Linear is plain arithmetic, as d3's call overhead dominates per-voxel LUT lookups, with a
  // collapsed range placing every value mid-way like d3.
  const lerp = (start: number, end: number) => (frac: number) => start + frac * (end - start)
  const [range_start, range_end] = value_range
  const span = range_end - range_start
  const place = is_log
    ? scaleLog().domain(log_color_domain(value_range)).interpolate(lerp)
    : type_name === `arcsinh`
      ? scale_arcsinh(get_arcsinh_threshold(config.type)).domain(value_range)
      : (value: number) => (span === 0 ? 0.5 : (value - range_start) / span)
  // piecewise: [range start, midpoint] -> [0, 0.5] and [midpoint, range end] -> [0.5, 1], the
  // identity without a midpoint (center 0.5). A midpoint past a range end leaves the range on
  // one palette half, starting off-center.
  const center = midpoint === undefined ? 0.5 : place(midpoint)
  const position = (value: number): number => {
    // non-positive values have no log image, so stay unmapped like NaN
    if (Number.isNaN(value) || (is_log && value <= 0)) return NaN
    if (midpoint === undefined) return clamp01(place(value))
    // a collapsed range has no extent to place values along, so they take the palette end
    // on their side of the midpoint
    if (range_start === range_end) return 0.5 + Math.sign(value - midpoint) / 2
    const pos = clamp01(place(value))
    if (pos === center) return 0.5
    return pos < center ? pos / (2 * center) : 0.5 + (pos - center) / (2 * (1 - center))
  }
  // d3's [0, 1] sequential scale gives unmapped (NaN) positions no color, not a scheme's NaN
  // color (RdBu: black). Only on log scales, color_fn clamps non-positive values to the low
  // end like others under the range, so every number renders.
  const color_at = color_interpolator(config)
  const color_of_position = scaleSequential(color_at)
  const log_floor = (value: number) => (is_log && value <= 0 ? Number.MIN_VALUE : value)
  return {
    color_fn: (value) => color_of_position(position(log_floor(value))),
    position,
    color_at,
    color_scale: { ...config, value_range },
  }
}

export function create_size_scale(config: SizeScaleConfig, auto_range: Vec2) {
  const [min_radius, max_radius] = config.radius_range ?? SCALE_DEFAULTS.radius
  const [min_val, max_val] = resolve_value_range(config, auto_range)

  const type_name = get_scale_type_name(config.type)

  if (type_name === `log`) {
    return scaleLog()
      .domain(positive_log_domain(min_val, max_val))
      .range([min_radius, max_radius])
      .clamp(true)
  }
  if (type_name === `arcsinh`) {
    const arcsinh_scale = scale_arcsinh(get_arcsinh_threshold(config.type))
      .domain([min_val, max_val])
      .range([min_radius, max_radius])

    // Order the bounds first: a descending radius_range would otherwise collapse the scale to
    // the constant min_radius (this branch clamps by hand, unlike d3's .clamp(true) below).
    const [lo_radius, hi_radius] = range_bounds([min_radius, max_radius])
    const clamped = (value: number): number =>
      clamp(arcsinh_scale(value), lo_radius, hi_radius)
    // Size legends pick their values from domain and ticks
    return Object.assign(clamped, {
      domain: () => arcsinh_scale.domain(),
      range: () => arcsinh_scale.range(),
      ticks: (count?: number) => arcsinh_scale.ticks(count),
    })
  }

  return scaleLinear().domain([min_val, max_val]).range([min_radius, max_radius]).clamp(true)
}
