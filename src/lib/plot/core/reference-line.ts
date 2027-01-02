// Reference line utilities: helper functions and coordinate resolution
import {
  array_extent,
  subtract,
  to_degrees,
  to_radians,
  type Vec2,
  type Vec4,
} from '#lib/math.ts'
import {
  type DecorationPoint,
  type DecorationScene,
  type DecorationSolution,
  type ReferenceAnnotationBaseline,
  type ReferenceAnnotationCandidate,
  type ReferenceAnnotationDecorationItem,
  type ReferenceAnnotationPosition,
  type ReferenceAnnotationSide,
  type ReferenceAnnotationTextAnchor,
  decoration_placement_rects,
  get_decoration_placement,
  solve_decorations,
} from '#lib/plot/core/decorations/index.ts'
import { range_bounds } from '#lib/plot/core/interactions.ts'
import {
  layout_text_lines,
  parse_text_segments,
  type Rect,
  type TextLine,
} from '#lib/plot/core/layout.ts'
import type {
  AxisKey,
  RefLine,
  RefLineAnnotation,
  RefLineValue,
} from '#lib/plot/core/types.ts'
import { resolve_font_size_css, resolve_font_spec } from '#lib/plot/core/text-metrics.ts'

export type IndexedRefLine = RefLine & { idx: number }
type Scale = (val: number) => number
// Ranges and scales of all four axes as reference lines see them. The frame substitutes x/y
// for x2/y2 while no series carries data there, so every entry is always a real axis.
export type ReferenceLineAxes = {
  ranges: Record<AxisKey, Vec2>
  scales: Record<AxisKey, Scale>
}
// Sorted data bounds and pixel scales of the two axes one line is drawn against
export type RefLineAxes = {
  x_min: number
  x_max: number
  y_min: number
  y_max: number
  x_scale: Scale
  y_scale: Scale
}

const reference_annotation_id = (line_idx: number): string =>
  `reference-annotation-${line_idx}`

// `idx` is the line's position in the caller's `ref_lines` (what click/hover events report as
// `line_idx`), so it is assigned before hidden lines are dropped
export const index_ref_lines = (ref_lines: readonly RefLine[] | undefined): IndexedRefLine[] =>
  (ref_lines ?? []).flatMap((line, idx) => (line.visible === false ? [] : [{ ...line, idx }]))

// The single place a line's x_axis/y_axis is read. Bounds are sorted so an inverted range
// such as [1, 0] keeps its lines.
export function resolve_ref_line_axes(
  line: RefLine,
  { ranges, scales }: ReferenceLineAxes,
): RefLineAxes {
  const x_axis = line.x_axis === `x2` ? `x2` : `x`
  const y_axis = line.y_axis === `y2` ? `y2` : `y`
  const [x_min, x_max] = range_bounds(ranges[x_axis])
  const [y_min, y_max] = range_bounds(ranges[y_axis])
  return { x_min, x_max, y_min, y_max, x_scale: scales[x_axis], y_scale: scales[y_axis] }
}

const apply_span = (
  start_val: number,
  end_val: number,
  span?: [number | null, number | null],
): Vec2 => {
  if (!span) return [start_val, end_val]
  return [
    span[0] !== null ? Math.max(start_val, span[0]) : start_val,
    span[1] !== null ? Math.min(end_val, span[1]) : end_val,
  ]
}

// Convert RefLineValue (number | Date | string) to a finite number. Strings may be numeric
// ("42", "-5") or ISO dates ("2024-06-15"). Anything else is a caller bug: drawing such a
// line at 0 would silently mislabel the data, so it throws instead.
export function normalize_value(value: RefLineValue): number {
  let numeric = NaN
  if (typeof value === `number`) numeric = value
  else if (value instanceof Date) numeric = value.getTime()
  // Number("") is 0, so blank strings stay NaN instead of reaching numeric conversion. Untyped
  // (Python/JSON) hosts can omit the value
  else if (typeof value === `string` && value.trim() !== ``) {
    numeric = Number.isFinite(Number(value)) ? Number(value) : Date.parse(value)
  }
  if (Number.isFinite(numeric)) return numeric
  throw new TypeError(`Invalid reference line value: ${String(value)}`)
}

export const normalize_point = (point: [RefLineValue, RefLineValue]): Vec2 => [
  normalize_value(point[0]),
  normalize_value(point[1]),
]

// Clip the line p1 + t·(p2 - p1) to the rect [x_min, x_max, y_min, y_max] with Liang-Barsky.
// t_range [0, 1] clips the segment p1→p2, [-Infinity, Infinity] the infinite line through both.
// Returns the clipped [x1, y1, x2, y2] in p1→p2 order, or null if nothing is inside.
function clip_to_rect(
  [p1x, p1y]: Vec2,
  [p2x, p2y]: Vec2,
  [x_min, x_max, y_min, y_max]: Vec4,
  [t_min, t_max]: Vec2 = [0, 1],
): Vec4 | null {
  const delta_x = p2x - p1x
  const delta_y = p2y - p1y
  // p: direction, q: signed distance to the left, right, bottom and top boundaries
  const p_vals = [-delta_x, delta_x, -delta_y, delta_y]
  const q_vals = [p1x - x_min, x_max - p1x, p1y - y_min, y_max - p1y]
  let [t_enter, t_leave] = [t_min, t_max]
  for (let idx = 0; idx < 4; idx++) {
    const t_val = q_vals[idx] / p_vals[idx]
    // Parallel to this boundary: outside it means no intersection
    if (p_vals[idx] === 0) {
      if (q_vals[idx] < 0) return null
    } else if (p_vals[idx] < 0) t_enter = Math.max(t_enter, t_val) // entering
    else t_leave = Math.min(t_leave, t_val) // leaving
  }
  if (t_enter > t_leave) return null
  return [
    p1x + t_enter * delta_x,
    p1y + t_enter * delta_y,
    p1x + t_leave * delta_x,
    p1y + t_leave * delta_y,
  ]
}

// The visible part [x1, y1, x2, y2] of a diagonal in data space, or null
function clip_diagonal(
  { slope, intercept, x_span, y_span }: Extract<RefLine, { type: `diagonal` }>,
  { x_min, x_max, y_min, y_max }: RefLineAxes,
): Vec4 | null {
  const [x_lo, x_hi] = apply_span(x_min, x_max, x_span)
  const seg = clip_to_rect(
    [x_lo, slope * x_lo + intercept],
    [x_hi, slope * x_hi + intercept],
    [x_lo, x_hi, ...apply_span(y_min, y_max, y_span)],
  )
  // Degenerate (single-point) result means the line only grazes a corner
  return seg && !(seg[0] === seg[2] && seg[1] === seg[3]) ? seg : null
}

// relative coords: 0 = min, 1 = max of the axis, interpolated linearly in pixels
const relative_px = (scale: Scale, min: number, max: number, frac: number): number =>
  scale(min) + frac * (scale(max) - scale(min))

// Pixel position of a segment's or line's point in its coord_mode
const point_to_px =
  ({ coord_mode }: RefLine, { x_min, x_max, y_min, y_max, x_scale, y_scale }: RefLineAxes) =>
  ([x_val, y_val]: Vec2): Vec2 =>
    coord_mode === `relative`
      ? [relative_px(x_scale, x_min, x_max, x_val), relative_px(y_scale, y_min, y_max, y_val)]
      : [x_scale(x_val), y_scale(y_val)]

// Arrowheads of a segment drawn between `endpoints` (resolve_line_endpoints) with a stroke of
// `width` px: the heads' SVG path and the shaft's endpoints, which stop inside the heads so a
// thick one doesn't blunt their tips. An end cut off by the plot's edge gets no head.
export function segment_arrow(
  ref_line: RefLine,
  axes: RefLineAxes,
  endpoints: Vec4,
  width: number,
): { shaft: Vec4; heads: string } | null {
  if (ref_line.type !== `segment` || !ref_line.arrow) return null
  const [x_1, y_1, x_2, y_2] = endpoints
  const length = Math.hypot(x_2 - x_1, y_2 - y_1)
  if (!length) return null
  const along: Vec2 = [(x_2 - x_1) / length, (y_2 - y_1) / length]
  const ends = { start: [ref_line.p1, x_1, y_1, -1], end: [ref_line.p2, x_2, y_2, 1] } as const
  const shaft: Vec4 = [...endpoints]
  const heads = ([`start`, `end`] as const).map((name, end_idx) => {
    const [point, tip_x, tip_y, sign] = ends[name]
    const [true_x, true_y] = point_to_px(ref_line, axes)(normalize_point(point))
    const cut = Math.hypot(true_x - tip_x, true_y - tip_y) > 1e-6
    if (cut || ![name, `both`].includes(ref_line.arrow ?? ``)) return ``
    const head = Math.min(5 + 3 * width, ref_line.arrow === `both` ? length / 2 : length)
    const [back_x, back_y] = [tip_x - sign * head * along[0], tip_y - sign * head * along[1]]
    const half = 0.4 * head
    shaft[2 * end_idx] = tip_x - 0.8 * sign * head * along[0]
    shaft[2 * end_idx + 1] = tip_y - 0.8 * sign * head * along[1]
    return `M${tip_x},${tip_y}L${back_x - half * along[1]},${back_y + half * along[0]}L${back_x + half * along[1]},${back_y - half * along[0]}Z`
  })
  return { shaft, heads: heads.join(``) }
}

// Compute the screen coordinates for a reference line against the axes it is drawn on (see
// resolve_ref_line_axes). Returns [x1, y1, x2, y2] in pixel coordinates, or null if the line
// is not visible. Lines are drawn straight in pixel space, so extension, clipping and relative
// coords all happen there: on log/arcsinh axes data-space math would bend a line away from its
// defining points and change a clipped segment's shape on zoom.
export function resolve_line_endpoints(ref_line: RefLine, axes: RefLineAxes): Vec4 | null {
  const { x_min, x_max, y_min, y_max, x_scale, y_scale } = axes
  // Spans narrow the visible rect like every other bound; they never widen it
  const [x_lo, x_hi] = apply_span(x_min, x_max, ref_line.x_span)
  const [y_lo, y_hi] = apply_span(y_min, y_max, ref_line.y_span)
  if (x_lo > x_hi || y_lo > y_hi) return null
  const finite = (pixels: Vec4 | null): Vec4 | null =>
    pixels?.every(Number.isFinite) ? pixels : null

  if (ref_line.type === `horizontal` || ref_line.type === `vertical`) {
    const is_horizontal = ref_line.type === `horizontal`
    const value = normalize_value(is_horizontal ? ref_line.y : ref_line.x)
    const [scale, min, max] = is_horizontal ? [y_scale, y_min, y_max] : [x_scale, x_min, x_max]
    const relative = ref_line.coord_mode === `relative`
    if (relative ? value < 0 || value > 1 : value < min || value > max) return null
    const px = relative ? relative_px(scale, min, max, value) : scale(value)
    return finite(
      is_horizontal
        ? [x_scale(x_lo), px, x_scale(x_hi), px]
        : [px, y_scale(y_lo), px, y_scale(y_hi)],
    )
  }
  if (ref_line.type === `diagonal`) {
    // slope/intercept define a data-space line (a curve on nonlinear axes, see
    // diagonal_curve), so it is clipped in data space
    const seg = clip_diagonal(ref_line, axes)
    return seg && finite([x_scale(seg[0]), y_scale(seg[1]), x_scale(seg[2]), y_scale(seg[3])])
  }
  if (ref_line.type !== `segment` && ref_line.type !== `line`) return null

  let [p1, p2] = [normalize_point(ref_line.p1), normalize_point(ref_line.p2)]
  // Infinite lines run toward increasing data x (then y), independent of point order
  if (ref_line.type === `line` && (p1[0] > p2[0] || (p1[0] === p2[0] && p1[1] > p2[1]))) {
    ;[p1, p2] = [p2, p1]
  }
  const to_px = point_to_px(ref_line, axes)
  const [px_1, px_2] = [to_px(p1), to_px(p2)]
  if (![...px_1, ...px_2].every(Number.isFinite)) return null
  const [rect_x_1, rect_x_2] = [x_scale(x_lo), x_scale(x_hi)]
  const [rect_y_1, rect_y_2] = [y_scale(y_lo), y_scale(y_hi)]
  const rect: Vec4 = [
    Math.min(rect_x_1, rect_x_2),
    Math.max(rect_x_1, rect_x_2),
    Math.min(rect_y_1, rect_y_2),
    Math.max(rect_y_1, rect_y_2),
  ]
  if (ref_line.type === `segment`) return finite(clip_to_rect(px_1, px_2, rect))
  // Coincident points define no direction
  if (px_1[0] === px_2[0] && px_1[1] === px_2[1]) return null
  const seg = clip_to_rect(px_1, px_2, rect, [-Infinity, Infinity])
  // Degenerate (single-point) result means the line only grazes a corner
  return seg && !(seg[0] === seg[2] && seg[1] === seg[3]) ? finite(seg) : null
}

// SVG path of a diagonal that nonlinear axes bend, else null: y = slope * x + intercept at every
// x stays straight on log-log axes only as a power law. Halved until its points lie within 4 px.
export function diagonal_curve(ref_line: RefLine, axes: RefLineAxes): string | null {
  const seg = ref_line.type === `diagonal` ? clip_diagonal(ref_line, axes) : null
  if (!seg) return null
  const at = (frac: number): Vec2 => [
    axes.x_scale(seg[0] + frac * (seg[2] - seg[0])),
    axes.y_scale(seg[1] + frac * (seg[3] - seg[1])),
  ]
  const [start, end] = [at(0), at(1)]
  const [chord_x, chord_y] = subtract(end, start)
  const off_chord = (frac: number): number => {
    const [off_x, off_y] = subtract(at(frac), start)
    return Math.abs(chord_x * off_y - chord_y * off_x) / Math.hypot(chord_x, chord_y)
  }
  if (![0.1, 0.5, 0.9].some((frac) => off_chord(frac) > 0.05)) return null
  const trace = (frac_a: number, px_a: Vec2, frac_b: number, px_b: Vec2): Vec2[] => {
    const mid = (frac_a + frac_b) / 2
    if (Math.hypot(...subtract(px_b, px_a)) <= 4 || mid === frac_a || mid === frac_b)
      return [px_b]
    const px_mid = at(mid)
    return [...trace(frac_a, px_a, mid, px_mid), ...trace(mid, px_mid, frac_b, px_b)]
  }
  return `M${[start, ...trace(0, start, 1, end)].map((point) => point.join(`,`)).join(`L`)}`
}

type AnnotationPosition = Omit<ReferenceAnnotationCandidate, `position` | `side` | `rect`>

const POSITION_TEXT_ANCHOR: Record<
  ReferenceAnnotationPosition,
  ReferenceAnnotationTextAnchor
> = { start: `start`, center: `middle`, end: `end` }
const SIDE_BASELINE: Record<ReferenceAnnotationSide, ReferenceAnnotationBaseline> = {
  above: `auto`,
  below: `hanging`,
  left: `middle`,
  right: `middle`,
}

export function compute_annotation_position(
  coord_x_1: number,
  coord_y_1: number,
  coord_x_2: number,
  coord_y_2: number,
  annotation: {
    position?: `start` | `center` | `end`
    side?: `above` | `below` | `left` | `right`
    offset?: { x?: number; y?: number }
    gap?: number
    edge_padding?: number
    rotate?: boolean
  },
): AnnotationPosition {
  const position = annotation.position ?? `end`
  const side = annotation.side ?? `above`
  const gap = annotation.gap ?? 8 // pixels from line
  const edge_padding = annotation.edge_padding ?? 4 // pixels from plot edge at start/end

  // Fraction along line: start=0, center=0.5, end=1
  const frac = position === `start` ? 0 : position === `center` ? 0.5 : 1

  // Calculate base position with edge padding applied along line direction
  const delta_x = coord_x_2 - coord_x_1
  const delta_y = coord_y_2 - coord_y_1
  const len = Math.hypot(delta_x, delta_y)

  let base_x = coord_x_1 + frac * delta_x
  let base_y = coord_y_1 + frac * delta_y

  if (len > 0 && position !== `center`) {
    // At 'end', move back toward start; at 'start', move toward end
    const inward = position === `end` ? -edge_padding : edge_padding
    base_x += (delta_x / len) * inward
    base_y += (delta_y / len) * inward
  }

  let perp_x = 0
  let perp_y = 0
  if (len > 0) {
    // Perpendicular vector (normalized)
    const normal_x = -delta_y / len
    const normal_y = delta_x / len
    let sign: number
    if (side === `above` || side === `below`) {
      // In SVG, y increases downward. Flip sign if 'above' and the normal points down
      // (normal_y > 0), or if 'below' and it points up (normal_y <= 0)
      sign = (side === `above`) === normal_y > 0 ? -1 : 1
    } else {
      // left/right offset in screen space (right -> +x), regardless of endpoint order
      // (vertical ref lines are stored bottom->top, which flips the perpendicular). Horizontal
      // lines (normal_x == 0) fall back to right = up (-y), left = down (+y).
      const want_right = side === `right`
      if (Math.abs(normal_x) > 1e-9) sign = (want_right ? 1 : -1) * Math.sign(normal_x)
      else sign = want_right ? -1 : 1
    }
    perp_x = sign * normal_x * gap
    perp_y = sign * normal_y * gap
  } else {
    // a single point: the text sits on that side of it
    perp_x = side === `left` ? -gap : side === `right` ? gap : 0
    perp_y = side === `above` ? -gap : side === `below` ? gap : 0
  }

  const beside_anchor = len > 0 ? POSITION_TEXT_ANCHOR[position] : `middle`
  const text_anchor = side === `left` ? `end` : side === `right` ? `start` : beside_anchor

  // Keep the text readable: never upside down
  let rotation: number | undefined
  if (annotation.rotate && len > 0) {
    const angle = to_degrees(Math.atan2(delta_y, delta_x))
    rotation = angle > 90 ? angle - 180 : angle < -90 ? angle + 180 : angle
  }

  return {
    x: base_x + perp_x + (annotation.offset?.x ?? 0),
    y: base_y + perp_y + (annotation.offset?.y ?? 0),
    text_anchor,
    dominant_baseline: SIDE_BASELINE[side],
    rotation,
  }
}

interface ReferenceAnnotationMetrics {
  text_width: number
  font_size: number
  text_ascent: number
  text_descent: number
  padding: number
  line_height: number
  lines: readonly TextLine[]
}

const AUTO_ANNOTATION_POSITIONS = [`end`, `center`, `start`] as const
const AUTO_ANNOTATION_SIDES = [`above`, `below`, `right`, `left`] as const

export const estimate_reference_annotation_metrics = (
  annotation: RefLineAnnotation,
): ReferenceAnnotationMetrics => {
  const padding =
    typeof annotation.padding === `number` &&
    Number.isFinite(annotation.padding) &&
    annotation.padding >= 0
      ? annotation.padding
      : 2
  const inherited_font = resolve_font_spec(
    typeof document === `undefined` ? null : document.documentElement,
  )
  // Match SVG default `12px` when unset; resolve em/rem/% against inherited size.
  const font_size = resolve_font_size_css(
    annotation.font_size ?? `12px`,
    inherited_font.font_size,
  )
  const line_height = font_size * 1.2
  const font = {
    ...inherited_font,
    ...(annotation.font_family &&
      annotation.font_family !== `inherit` && { font_family: annotation.font_family }),
    font_size,
    line_height,
  }
  const lines = layout_text_lines(parse_text_segments(annotation.text), Infinity, font)
  return {
    text_width: Math.max(...lines.map(({ metrics }) => metrics.width)),
    font_size,
    text_ascent: lines[0].metrics.ascent,
    text_descent: lines[0].metrics.descent,
    padding,
    line_height,
    lines,
  }
}

// y of an annotation's first line relative to its anchor, which the text block hangs from,
// straddles or stands on
export const first_line_offset = (
  baseline: ReferenceAnnotationBaseline,
  { line_height, lines }: ReferenceAnnotationMetrics,
): number =>
  ({ hanging: 0, middle: -0.5, auto: -1 })[baseline] * line_height * (lines.length - 1)

export const reference_annotation_text_rect = (
  anchor: AnnotationPosition,
  metrics: ReferenceAnnotationMetrics,
): Rect => {
  const anchor_fraction = { start: 0, middle: 0.5, end: 1 }[anchor.text_anchor]
  const { text_ascent, text_descent, line_height, lines } = metrics
  const first_height = text_ascent + text_descent
  const above_anchor = { hanging: 0, middle: first_height / 2, auto: text_ascent }
  const text_top =
    anchor.y +
    first_line_offset(anchor.dominant_baseline, metrics) -
    above_anchor[anchor.dominant_baseline]
  return {
    x: anchor.x - metrics.padding - metrics.text_width * anchor_fraction,
    y: text_top - metrics.padding,
    width: metrics.text_width + 2 * metrics.padding,
    height: first_height + line_height * (lines.length - 1) + 2 * metrics.padding,
  }
}

const rotate_rect_around = (
  rect: Rect,
  pivot: DecorationPoint,
  rotation_degrees: number | undefined,
): Rect => {
  if (!rotation_degrees) return rect
  const rotation_radians = to_radians(rotation_degrees)
  const cos_rotation = Math.cos(rotation_radians)
  const sin_rotation = Math.sin(rotation_radians)
  const corners = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x + rect.width, y: rect.y + rect.height },
    { x: rect.x, y: rect.y + rect.height },
  ].map(({ x: coord_x, y: coord_y }) => {
    const delta_x = coord_x - pivot.x
    const delta_y = coord_y - pivot.y
    return {
      x: pivot.x + delta_x * cos_rotation - delta_y * sin_rotation,
      y: pivot.y + delta_x * sin_rotation + delta_y * cos_rotation,
    }
  })
  const [x_min, x_max] = array_extent(corners.map((corner) => corner.x))
  const [y_min, y_max] = array_extent(corners.map((corner) => corner.y))
  return { x: x_min, y: y_min, width: x_max - x_min, height: y_max - y_min }
}

const annotation_candidate = (
  endpoints: Vec4,
  annotation: RefLineAnnotation,
  metrics: ReferenceAnnotationMetrics,
  position: ReferenceAnnotationPosition,
  side: ReferenceAnnotationSide,
): ReferenceAnnotationCandidate => {
  const anchor = compute_annotation_position(...endpoints, { ...annotation, position, side })
  const unrotated_rect = reference_annotation_text_rect(anchor, metrics)
  return {
    position,
    side,
    ...anchor,
    rect: rotate_rect_around(unrotated_rect, anchor, anchor.rotation),
  }
}

// Existing explicit position/side requests are pinned. Unspecified annotations receive a stable
// preferred-first cross product of line positions and sides for obstacle-aware selection.
export function create_reference_annotation_candidates(
  endpoints: Vec4,
  annotation: RefLineAnnotation,
  metrics: ReferenceAnnotationMetrics = estimate_reference_annotation_metrics(annotation),
): ReferenceAnnotationCandidate[] {
  const preferred_position = annotation.position ?? `end`
  const preferred_side = annotation.side ?? `above`
  if (annotation.position !== undefined || annotation.side !== undefined) {
    return [
      annotation_candidate(endpoints, annotation, metrics, preferred_position, preferred_side),
    ]
  }
  return AUTO_ANNOTATION_POSITIONS.flatMap((position) =>
    AUTO_ANNOTATION_SIDES.map((side) =>
      annotation_candidate(endpoints, annotation, metrics, position, side),
    ),
  )
}

// Min gap (px) kept between a reference annotation and other decorations
const REFERENCE_ANNOTATION_CLEARANCE = 4

function create_reference_annotation_items(
  lines: readonly IndexedRefLine[],
  axes: ReferenceLineAxes,
): ReferenceAnnotationDecorationItem[] {
  const items: ReferenceAnnotationDecorationItem[] = []
  for (const line of lines) {
    const { annotation } = line
    if (!annotation) continue
    const endpoints = resolve_line_endpoints(line, resolve_ref_line_axes(line, axes))
    if (!endpoints) continue
    const candidates = create_reference_annotation_candidates(endpoints, annotation)
    items.push({
      id: reference_annotation_id(line.idx),
      kind: `reference-annotation`,
      footprint: { width: candidates[0].rect.width, height: candidates[0].rect.height },
      clearance: REFERENCE_ANNOTATION_CLEARANCE,
      candidates,
      pinned: annotation.position !== undefined || annotation.side !== undefined,
    })
  }
  return items
}

// Labels with a set position or side stay put, so the legend and other decorations avoid them
export const pinned_annotation_rects = (
  lines: readonly IndexedRefLine[],
  axes: ReferenceLineAxes,
): Rect[] =>
  create_reference_annotation_items(lines, axes).flatMap(({ pinned, candidates }) =>
    pinned ? [candidates[0].rect] : [],
  )

export function solve_reference_annotations({
  base_solution,
  exclusion_rects = [],
  lines,
  obstacles,
  ranges,
  scales,
  ...scene
}: Omit<DecorationScene, `items` | `obstacles_norm`> &
  ReferenceLineAxes & {
    base_solution: DecorationSolution
    lines: readonly IndexedRefLine[]
    obstacles: () => DecorationScene[`obstacles_norm`]
  }): DecorationSolution {
  const items = create_reference_annotation_items(lines, { ranges, scales })
  if (items.length === 0) return base_solution
  // `scene.base_pad` includes marginal reservations, so normalized obstacles project onto
  // the same pixels the annotation candidates were built from
  const annotations = solve_decorations({
    ...scene,
    // pinned labels ignore the data, whose obstacles a pan would rebuild on every frame
    obstacles_norm: items.every(({ pinned }) => pinned) ? [] : obstacles(),
    exclusion_rects: [...exclusion_rects, ...decoration_placement_rects(base_solution)],
    items,
  })
  return {
    ...base_solution,
    placements: [...base_solution.placements, ...annotations.placements],
  }
}

export const get_reference_annotation_placement = (
  solution: DecorationSolution,
  line_idx: number,
): ReferenceAnnotationCandidate | undefined =>
  get_decoration_placement(solution, reference_annotation_id(line_idx))?.reference_annotation
