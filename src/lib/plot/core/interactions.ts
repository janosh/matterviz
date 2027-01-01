import { LOG_EPS, type Point2D, type Vec2 } from '#lib/math.ts'
import {
  type AxisRanges,
  type LegendConfig,
  type LegendItem,
  type ScaleType,
  type Y2SyncConfig,
  type Y2SyncMode,
  get_arcsinh_threshold,
  get_scale_type_name,
  is_y2_sync_mode,
} from '#lib/plot/core/types.ts'
import { union_ranges } from '#lib/plot/core/shared-axes.ts'

// Combine two optional handlers into one that runs the component's own handler first, then
// the caller's observer, with the same arguments (either may be undefined)
export const chain_callbacks =
  <Args extends unknown[]>(
    own: ((...args: Args) => void) | undefined,
    observer: ((...args: Args) => void) | undefined,
  ) =>
  (...args: Args): void => {
    own?.(...args)
    observer?.(...args)
  }

// Mouse event coordinates relative to `element` (default: the event's currentTarget)
export function get_relative_coords(
  evt: MouseEvent,
  element: EventTarget | null = evt.currentTarget,
): Point2D | null {
  if (!(element instanceof Element)) return null

  const box = element.getBoundingClientRect()
  return { x: evt.clientX - box.left, y: evt.clientY - box.top }
}

// Anchor tooltips at the cursor (mouse hover) so they follow the pointer across wide
// shapes; callers fall back to the shape's center on keyboard focus (no cursor).
export const pointer_pos = (
  event: Event | undefined,
  element: Element | null,
): Point2D | null => (event instanceof MouseEvent ? get_relative_coords(event, element) : null)

export const is_activation_key = (evt: KeyboardEvent): boolean =>
  !evt.defaultPrevented && !evt.isComposing && (evt.key === `Enter` || evt.key === ` `)

// Next flat index of a one-tab-stop keyboard cursor over `total` points: arrows step and
// wrap, Home/End jump. null for other keys or when there is nothing to walk.
export function step_point_cursor(
  key: string,
  current: number | null,
  total: number,
): number | null {
  if (total === 0) return null
  if (key === `Home`) return 0
  if (key === `End`) return total - 1
  const forward = key === `ArrowRight` || key === `ArrowDown`
  if (!forward && key !== `ArrowLeft` && key !== `ArrowUp`) return null
  if (current === null) return forward ? 0 : total - 1
  return (current + (forward ? 1 : -1) + total) % total
}

// True when focus leaves `root` entirely (incl. a null relatedTarget) rather than moving
// between marks, i.e. the keyboard's mouseleave that should clear the tooltip
export const focus_left = (event: FocusEvent, root: Element | null | undefined): boolean =>
  !root || !(event.relatedTarget instanceof Node) || !root.contains(event.relatedTarget)

// Integer value of the delegated event target's nearest `attr` ancestor within `root`,
// or null when the event didn't hit an indexed element
export function closest_data_idx(
  event: Event,
  attr: string,
  root?: Element | null,
): number | null {
  const target = event.target instanceof Element ? event.target.closest(`[${attr}]`) : null
  if (!target || (root && !root.contains(target))) return null
  const idx = Number(target.getAttribute(attr))
  return Number.isInteger(idx) ? idx : null
}

// Normalize Y2 sync config (handle shorthand string vs full object)
export function normalize_y2_sync(sync: Y2SyncConfig | Y2SyncMode | undefined): Y2SyncConfig {
  if (!sync || sync === `none`) return { mode: `none` }
  const config = typeof sync === `string` ? { mode: sync } : sync
  // untyped hosts (anywidget JSON) can send a typo or omit mode, which would silently align
  if (!is_y2_sync_mode(config.mode)) {
    throw new Error(`Unknown y2 sync mode ${JSON.stringify(config.mode)}`)
  }
  return config
}

const all_finite = (...ranges: Vec2[]) =>
  ranges.every(([value_a, value_b]) => Number.isFinite(value_a) && Number.isFinite(value_b))

// Calculate synced y2 range based on sync mode. Alignment is about heights on screen, so it is
// solved in each axis' scale space.
export function sync_y2_range(
  y1_range: Vec2,
  y2_base_range: Vec2,
  sync: Y2SyncConfig,
  scale_types: { y?: ScaleType; y2?: ScaleType } = {},
): Vec2 {
  if (sync.mode === `none`) return y2_base_range
  if (!all_finite(y1_range, y2_base_range)) return y2_base_range

  // Synced: Y2 has exact same range as Y1
  if (sync.mode === `synced`) return [y1_range[0], y1_range[1]]

  // Align: Position so align_val (default 0) is at same relative position on both axes
  // Y2 range expands as needed to show all data while maintaining alignment
  const align_value = sync.align_value ?? 0
  const is_log = [scale_types.y, scale_types.y2].some(
    (scale_type) => get_scale_type_name(scale_type) === `log`,
  )
  if (is_log && align_value <= 0) return y2_base_range // has no height on a log axis
  const y1_axis = axis_transform(scale_types.y)
  const y2_axis = axis_transform(scale_types.y2)
  const [y1_start, y1_end] = y1_range.map(y1_axis.forward)
  const y2_base = y2_base_range.map(y2_axis.forward)
  const align_val = y2_axis.forward(align_value)
  const y1_span = y1_end - y1_start
  if (y1_span === 0) return y2_base_range

  // align_val's fraction from y1's LOW end; solve ascending, then hand the pair back pointing
  // y1's way (descending y1 [10, 0] against y2 data [0, 5] gives [5, 0]). y2 always follows
  // y1's direction (an inverted y2 could not keep e.g. 0 at the bottom over positive data),
  // so a descending y2 base only contributes its extent.
  const descending = y1_span < 0
  const frac = (y1_axis.forward(align_value) - Math.min(y1_start, y1_end)) / Math.abs(y1_span)

  // Ensure Y2 range includes both align_val and all data (either base order)
  const y2_min_data = Math.min(...y2_base, align_val)
  const y2_max_data = Math.max(...y2_base, align_val)

  // Calculate minimum span needed to fit all data while keeping align_val at frac
  // Constraints: y2_min <= y2_min_data AND y2_max >= y2_max_data
  let y2_span = y2_max_data - y2_min_data
  if (frac > 0) y2_span = Math.max(y2_span, (align_val - y2_min_data) / frac)
  if (frac < 1) y2_span = Math.max(y2_span, (y2_max_data - align_val) / (1 - frac))

  // When align_val is outside y1_range (frac < 0 or > 1), the formula can produce
  // a range that omits y2_base_range or align_val. Ensure both are always included.
  const y2_min = y2_axis.inverse(Math.min(align_val - frac * y2_span, y2_min_data))
  const y2_max = y2_axis.inverse(Math.max(align_val + (1 - frac) * y2_span, y2_max_data))
  return descending ? [y2_max, y2_min] : [y2_min, y2_max]
}

// Forward/inverse transforms onto an axis's visual metric (identity for linear/time), so
// pan and pinch are uniform in screen space (linear math on log axes stretches and crosses
// zero). Non-positive log bounds recover at LOG_EPS.
export function axis_transform(scale_type?: ScaleType): {
  forward: (val: number) => number
  inverse: (val: number) => number
} {
  const name = get_scale_type_name(scale_type)
  if (name === `log`) {
    return { forward: (val) => Math.log(val > 0 ? val : LOG_EPS), inverse: Math.exp }
  }
  if (name === `arcsinh`) {
    const threshold = get_arcsinh_threshold(scale_type)
    return {
      forward: (val) => Math.asinh(val / threshold),
      inverse: (val) => Math.sinh(val) * threshold,
    }
  }
  return { forward: (val) => val, inverse: (val) => val }
}

// Underflow to zero is just as invalid for a log axis as overflow to Infinity.
export const is_log_range = (range: Vec2): boolean =>
  range.every((value) => Number.isFinite(value) && value > 0)
export function validate_log_range(range: Vec2): Vec2 {
  if (!is_log_range(range))
    throw new RangeError(`Cannot represent logarithmic range [${range.join(`, `)}]`)
  return range
}

// Snapshot the four axis ranges as fresh tuples at pan/zoom/touch interaction start
export const snapshot_ranges = (ranges: AxisRanges): AxisRanges => ({
  x: [...ranges.x],
  x2: [...ranges.x2],
  y: [...ranges.y],
  y2: [...ranges.y2],
})

// Pan a range by a pixel delta uniformly in screen space (`pixel_span`: the axis' px extent)
export function pan_range_by_pixels(
  range: Vec2,
  pixel_delta: number,
  pixel_span: number,
  scale_type?: ScaleType,
): Vec2 {
  if (pixel_span === 0) return range
  const { forward, inverse } = axis_transform(scale_type)
  const [param_0, param_1] = [forward(range[0]), forward(range[1])]
  const t_delta = (pixel_delta / pixel_span) * (param_1 - param_0)
  const next: Vec2 = [inverse(param_0 + t_delta), inverse(param_1 + t_delta)]
  return get_scale_type_name(scale_type) === `log` ? validate_log_range(next) : next
}

// Zoom a range by `factor` (pinch: >1 zooms in) about the point `anchor` of the way along it
// in screen space (default: its center, on log axes the geometric mean).
export function zoom_range_by_factor(
  range: Vec2,
  factor: number,
  scale_type?: ScaleType,
  anchor = 0.5,
): Vec2 {
  // Guard invalid factors (0/negative/NaN) that would emit Infinity/NaN into axis state
  if (!Number.isFinite(factor) || factor <= 0) return range
  const { forward, inverse } = axis_transform(scale_type)
  const [param_0, param_1] = [forward(range[0]), forward(range[1])]
  const fixed = param_0 + anchor * (param_1 - param_0)
  const span = (param_1 - param_0) / factor
  const next: Vec2 = [inverse(fixed - anchor * span), inverse(fixed + (1 - anchor) * span)]
  if (get_scale_type_name(scale_type) === `log`) return validate_log_range(next)
  return all_finite(next) ? next : range // a span that overflows must not reach axis state
}

// [min, max] of a pair in either order (an inverted axis stores its range high-to-low, a drag
// rect its edges in drag order). Returns the input itself when sorted to keep identity.
export const range_bounds = (range: Vec2): Vec2 =>
  range[0] <= range[1] ? range : [range[1], range[0]]

// Point a range the way `current` runs, so a zoom keeps a descending axis descending
export const orient_range = (range: Vec2, current: Vec2): Vec2 => {
  const [lower, upper] = range_bounds(range)
  return current[0] > current[1] ? [upper, lower] : [lower, upper]
}

// Invert a drag-rect edge pair through a scale (Dates from time scales become epoch numbers)
// to a range oriented like `current`, which it replaces. Null if non-finite or zero-span.
export function invert_rect_range(
  scale: { invert: (pixel_x: number) => number | Date },
  a_px: number,
  b_px: number,
  current: Vec2,
): Vec2 | null {
  // Number() also turns a time scale's Date into epoch ms
  const inverted: Vec2 = [Number(scale.invert(a_px)), Number(scale.invert(b_px))]
  const range = orient_range(inverted, current)
  return range.every(Number.isFinite) && range[0] !== range[1] ? range : null
}

// Drag rect in svg px, edges ascending whichever way it was dragged
export type PixelRect = { x: Vec2; y: Vec2 }

// Whether a mark spanning the px pairs (either order) overlaps a drag rect, i.e. an Alt+drag
// selects it. False for non-finite geometry, which draws nothing.
export const overlaps_rect = (rect: PixelRect, [x_a, x_b]: Vec2, [y_a, y_b]: Vec2): boolean =>
  Math.min(x_a, x_b) <= rect.x[1] &&
  Math.max(x_a, x_b) >= rect.x[0] &&
  Math.min(y_a, y_b) <= rect.y[1] &&
  Math.max(y_a, y_b) >= rect.y[0]

// Strict per-bound equality of two [min, max] ranges
export const vec2_equal = (value_a: Vec2, value_b: Vec2): boolean =>
  value_a[0] === value_b[0] && value_a[1] === value_b[1]

// True when all four axis ranges match. The range-sync effects use this to skip
// no-op writes that would otherwise re-trigger the effect and loop.
export const axis_ranges_equal = (value_a: AxisRanges, value_b: AxisRanges): boolean =>
  vec2_equal(value_a.x, value_b.x) &&
  vec2_equal(value_a.x2, value_b.x2) &&
  vec2_equal(value_a.y, value_b.y) &&
  vec2_equal(value_a.y2, value_b.y2)

// [min, max] range where either bound may be null (unset)
export type RangeLimit = [number | null, number | null]
type AxisRangeOverride = { range?: RangeLimit; scale_type?: ScaleType }
type AutoRanges = Record<keyof AxisRanges, readonly number[]>

// An axis's explicit bounds. A log axis has no place for one <= 0 or NaN, so it counts as unset: pinned
// at LOG_EPS instead, `range: [0, null]` would squash the data under a dozen empty decades.
export function log_safe_range({ range, scale_type }: AxisRangeOverride): RangeLimit {
  const [lower, upper] = range ?? [null, null]
  if (get_scale_type_name(scale_type) !== `log`) return [lower, upper]
  const positive = (bound: number | null) => (bound !== null && bound > 0 ? bound : null)
  return [positive(lower), positive(upper)]
}

// A single explicit bound pins that endpoint, never the direction; crossing the auto endpoint
// extends it by the auto span (min 10% of a numeric bound; time axes keep the duration, or one
// day). Two explicit endpoints may describe a descending or collapsed range.
export function resolve_axis_range(axis: AxisRangeOverride, auto: readonly number[]): Vec2 {
  const { scale_type } = axis
  const [lower_pin, upper_pin] = log_safe_range(axis)
  const [lower, upper] = [lower_pin ?? auto[0], upper_pin ?? auto[1]]
  const [lower_fixed, upper_fixed] = [lower_pin != null, upper_pin != null]
  if (lower < upper || lower_fixed === upper_fixed || !all_finite([lower, upper]))
    return [lower, upper]

  const type_name = get_scale_type_name(scale_type)
  if (type_name === `log`) {
    // span the auto range's ratio, or 1.1x when it reaches 0 (max / LOG_EPS spanned decades)
    const auto_min = Math.min(auto[0], auto[1])
    const factor = auto_min > 0 ? Math.max(Math.max(auto[0], auto[1]) / auto_min, 1.1) : 1.1
    return validate_log_range(lower_fixed ? [lower, lower * factor] : [upper / factor, upper])
  }
  const { forward, inverse } = axis_transform(scale_type)
  const bound = forward(lower_fixed ? lower : upper)
  const auto_span = Math.abs(forward(auto[1]) - forward(auto[0]))
  const span =
    type_name === `time`
      ? auto_span || 86_400_000
      : Math.max(auto_span, Math.abs(bound) * 0.1) || 1
  return lower_fixed ? [lower, inverse(bound + span)] : [inverse(bound - span), upper]
}

// One range for both x and y (`shared_xy_range`), so a y = x line runs corner to corner. Each
// bound is the one either axis pins explicitly (pins on both must agree), else the union of the
// auto ranges backed by data (of both while neither is). Throws on mixed scale types, whose
// shared range would draw y = x as a curve.
export function shared_xy_range(
  axes: { x: AxisRangeOverride; y: AxisRangeOverride },
  auto: { x: readonly number[]; y: readonly number[] },
  has_data: { x?: boolean; y?: boolean },
): { range: RangeLimit; auto: Vec2 } {
  const [x_type, y_type] = [axes.x.scale_type, axes.y.scale_type].map(get_scale_type_name)
  if (x_type !== y_type)
    throw new Error(`shared_xy_range needs x and y on one scale, got ${x_type} and ${y_type}`)
  const [x_range, y_range] = [log_safe_range(axes.x), log_safe_range(axes.y)]
  const pin = (bound_idx: 0 | 1): number | null => {
    const [x_pin, y_pin] = [x_range[bound_idx], y_range[bound_idx]]
    if (x_pin != null && y_pin != null && x_pin !== y_pin) {
      const side = bound_idx ? `upper` : `lower`
      throw new Error(`shared_xy_range got conflicting ${side} bounds x=${x_pin}, y=${y_pin}`)
    }
    return x_pin ?? y_pin
  }
  const backed = [has_data.x !== false && auto.x, has_data.y !== false && auto.y]
  const sources = backed.some(Boolean) ? backed : [auto.x, auto.y]
  // A non-finite union skips the range sync like any non-finite auto range
  return { range: [pin(0), pin(1)], auto: union_ranges(sources) ?? [NaN, NaN] }
}

// Merge each axis's explicit range over its auto range per bound. Returns null for any
// non-finite bound so the caller skips the sync (NaN breaks scales and loops effects).
export function resolve_axis_ranges(
  axes: Record<keyof AxisRanges, AxisRangeOverride>,
  auto: AutoRanges,
): AxisRanges | null {
  const next: AxisRanges = {
    x: resolve_axis_range(axes.x, auto.x),
    x2: resolve_axis_range(axes.x2, auto.x2),
    y: resolve_axis_range(axes.y, auto.y),
    y2: resolve_axis_range(axes.y2, auto.y2),
  }
  return all_finite(next.x, next.x2, next.y, next.y2) ? next : null
}

// Threshold for distinguishing pinch-zoom from pan in touch gestures
// Scale change > this value triggers zoom instead of pan
export const PINCH_ZOOM_THRESHOLD = 0.1

// Minimum start distance (px) between two touches to treat the gesture as a valid pinch.
// Guards curr_dist / start_dist scale from blowing up on near-coincident touches
export const MIN_TOUCH_DISTANCE_PIXELS = 10

// Adopt the new range unless nothing backs it (`has_data` false: every series hidden, no
// pin), so a legend toggle doesn't jump the plot. A flag, not a range sentinel: data
// spanning exactly [0, 1] must still be adopted.
export function expand_range_if_needed(
  current: Vec2,
  new_range: Vec2,
  has_data: boolean,
): { range: Vec2; changed: boolean } {
  // Guard against NaN/Infinity - prefer valid range, fall back to [0, 1] if both invalid
  const current_valid = all_finite(current)
  const new_valid = all_finite(new_range)
  if (!current_valid && !new_valid) return { range: [0, 1], changed: true }
  if (!new_valid) return { range: current, changed: false }
  if (!current_valid) return { range: new_range, changed: true }
  if (!has_data) return { range: current, changed: false }

  const changed = new_range[0] !== current[0] || new_range[1] !== current[1]
  return { range: new_range, changed }
}

// Plots report a hover on every pointer move: wrap a handler to run only when the hovered item,
// named by key_of (null for none), changes, e.g. to skip repeated site searches
export const on_change = <Value>(
  key_of: (value: Value) => string | null,
  handler: (value: Value) => void,
): ((value: Value) => void) => {
  let last_key: string | null = null
  return (value) => {
    const key = key_of(value)
    if (key === last_key) return
    last_key = key
    handler(value)
  }
}

// Plot props reporting the series under the pointer (curve point or legend entry), chained after
// the caller's handlers; spread them last. Empty when nobody listens.
type SeriesHoverProps<PointEvent> = {
  on_point_hover?: (event: PointEvent | null) => void
  legend?: LegendConfig | null
}
export const series_hover_props = <PointEvent extends { series_idx: number }>(
  on_series_hover: ((series_idx: number | null) => void) | undefined,
  { on_point_hover, legend = {} }: SeriesHoverProps<PointEvent>,
): SeriesHoverProps<PointEvent> =>
  on_series_hover
    ? {
        on_point_hover: (event) => {
          on_series_hover(event?.series_idx ?? null)
          on_point_hover?.(event)
        },
        legend: legend && {
          ...legend,
          on_item_hover: (item: LegendItem | null) => {
            on_series_hover(item && item.series_idx >= 0 ? item.series_idx : null)
            legend.on_item_hover?.(item)
          },
        },
      }
    : {}

// Whether a pointer released (or moved) more than 5 px from where it was pressed, i.e. the
// gesture was a drag (pan, orbit, zoom rectangle) rather than a click
export const is_drag = (press: Vec2, { clientX, clientY }: MouseEvent): boolean =>
  Math.hypot(clientX - press[0], clientY - press[1]) > 5
