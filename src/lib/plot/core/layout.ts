import { resolve_tick_layout, TICK_LABEL_HEIGHT } from '#lib/plot/core/tick-layout.ts'
import type { MeasuredAxis } from '#lib/plot/core/tick-layout.ts'
import {
  BREAKABLE_SPACE_RE,
  DEFAULT_FONT_SPEC,
  measure_text_line,
  wrap_text_paragraph,
} from '#lib/plot/core/text-metrics.ts'
import { lerp } from '#lib/math.ts'
import { clamp01 } from '#lib/utils.ts'
import type { FontSpec, TextLineMetrics } from '#lib/plot/core/text-metrics.ts'
import type { AxisConfig } from '#lib/plot/core/types.ts'
import { label_to_text, lower_bound } from 'svelte-widgets/utils'

export type Sides = { t?: number; b?: number; l?: number; r?: number }

export const sides_equal = (left: Required<Sides>, right: Required<Sides>): boolean =>
  left.t === right.t && left.b === right.b && left.l === right.l && left.r === right.r

// Default gap between tick labels and axis labels
export const LABEL_GAP_DEFAULT = 20
// Gap between y/y2 tick labels and their rotated title, tighter than an x title's: a rotated
// title's band is its line height, which already holds some air around the glyphs
const Y_LABEL_GAP = 12
// Clearance between a y/y2 title and the SVG edge (a pane divider, the sidebar beside the
// plot), wider than an x title's TITLE_EDGE_AIR: a rotated title's sub/superscripts overhang
// its measured band sideways
export const Y_TITLE_EDGE_AIR = 8
// Single-line axis title height (the title font's line height)
export const AXIS_LABEL_HEIGHT = 20
// Wrapping span for axis titles: the floor for horizontal ones, the cap for vertical ones
export const AXIS_TITLE_WRAP_WIDTH = 200
// Narrowest span a vertical title wraps to, so a sliver of a plot doesn't stack it word by word
const MIN_Y_TITLE_WRAP_WIDTH = 80
// Span an axis title wraps at: an x title's the plot width (at least AXIS_TITLE_WRAP_WIDTH), a
// y title's the plot height (at most that), so a short plot's title (a DOS strip under bands)
// wraps instead of overflowing into the panes above and below
export const axis_title_wrap_width = (horizontal: boolean, plot_extent: number): number =>
  horizontal
    ? Math.max(plot_extent, AXIS_TITLE_WRAP_WIDTH)
    : Math.min(AXIS_TITLE_WRAP_WIDTH, Math.max(plot_extent, MIN_Y_TITLE_WRAP_WIDTH))
// Distance from an x/x2 axis baseline to the title center.
export const AXIS_TITLE_OFFSET = TICK_LABEL_HEIGHT + LABEL_GAP_DEFAULT
// Clearance between an x/x2 title's outer edge and the SVG edge, so a title doesn't touch
// whatever borders the plot there (a stacked pane's divider, the frame of a card)
export const TITLE_EDGE_AIR = 4
// px from an x/x2 axis to its tick labels
export const X_TICK_LABEL_OFFSET = 12

// Height of ChartShell's corner controls row (gear, fullscreen) from the plot's top edge
export const CONTROLS_ROW_HEIGHT = 24
// Per-side floors; measured ticks and titles win when they need more
export const DEFAULT_PLOT_PADDING: Required<Sides> = { t: 20, b: 50, l: 50, r: 12 }
// Least padding beside an axis with hidden tick labels: its tick marks, and half a label of the
// axis it meets
const HIDDEN_LABELS_PAD = 12

const DEFAULT_AXIS_TITLE_FONT: Readonly<FontSpec> = Object.freeze({
  ...DEFAULT_FONT_SPEC,
  font_size: 14,
  line_height: AXIS_LABEL_HEIGHT,
})

export interface TextSegment {
  readonly text: string
  readonly shift?: `sub` | `super`
}

export interface TextLine {
  readonly text: string
  readonly segments: readonly TextSegment[]
  readonly metrics: TextLineMetrics
}

interface AxisTitleLayout {
  // Accessible plain-text label, including the selected option's unit for interactive axes.
  readonly label: string
  readonly lines: readonly TextLine[]
  readonly width: number
  readonly height: number
  readonly line_height: number
  readonly interactive: boolean
}

const append_axis_title_segment = (
  segments: TextSegment[],
  text: string,
  shift?: TextSegment[`shift`],
): void => {
  if (!text) return
  const previous = segments.at(-1)
  if (previous && previous.shift === shift) {
    segments[segments.length - 1] = { text: `${previous.text}${text}`, shift }
  } else segments.push({ text, shift })
}

export const parse_text_segments = (value: string): TextSegment[] => {
  const segments: TextSegment[] = []
  // Shifts of the open <sub>/<sup> tags, innermost last
  const active_shifts: NonNullable<TextSegment[`shift`]>[] = []
  const tag_pattern = /<(?<closing>\/?)(?<tag>sub|sup)(?=[\s/>])[^>]*>/giu
  let cursor = 0
  for (const match of value.matchAll(tag_pattern)) {
    const match_idx = match.index
    const text = label_to_text(value.slice(cursor, match_idx))
    append_axis_title_segment(segments, text, active_shifts.at(-1))
    const tag = match.groups?.tag?.toLowerCase()
    if (tag) {
      const shift = tag === `sub` ? `sub` : `super`
      if (!match.groups?.closing) active_shifts.push(shift)
      else if (active_shifts.includes(shift)) {
        active_shifts.splice(active_shifts.lastIndexOf(shift), 1)
      }
    }
    cursor = match_idx + match[0].length
  }
  append_axis_title_segment(segments, label_to_text(value.slice(cursor)), active_shifts.at(-1))

  while (segments[0] && !segments[0].text.trimStart()) segments.shift()
  while (segments.at(-1) && !segments.at(-1)?.text.trimEnd()) segments.pop()
  if (segments[0]) segments[0] = { ...segments[0], text: segments[0].text.trimStart() }
  const last_idx = segments.length - 1
  if (segments[last_idx]) {
    segments[last_idx] = { ...segments[last_idx], text: segments[last_idx].text.trimEnd() }
  }
  return segments
}

const selected_axis_title = (
  axis: Pick<AxisConfig, `label` | `options` | `selected_key`>,
): { label: string; segments: TextSegment[]; interactive: boolean } => {
  const option = axis.options?.find(({ key }) => key === axis.selected_key)
  const interactive = Boolean(axis.options?.length)
  const placeholder = axis.label?.length ? axis.label : interactive ? `Select axis…` : ``
  const value = option?.unit
    ? `${option.label} (${option.unit})`
    : (option?.label ?? placeholder)
  const segments = parse_text_segments(value)
  return { label: segments.map(({ text }) => text).join(``), segments, interactive }
}

const split_axis_title_paragraphs = (segments: readonly TextSegment[]): TextSegment[][] => {
  const paragraphs: TextSegment[][] = [[]]
  for (const segment of segments) {
    const parts = segment.text.split(/\r\n|\r|\n/u)
    for (const [part_idx, part] of parts.entries()) {
      append_axis_title_segment(paragraphs.at(-1) ?? [], part, segment.shift)
      if (part_idx < parts.length - 1) paragraphs.push([])
    }
  }
  return paragraphs
}

// Spaces collapse only where wrap_text_paragraph breaks, so segments stay aligned with lines
const segments_for_wrapped_lines = (
  paragraph: readonly TextSegment[],
  lines: readonly string[],
): TextSegment[][] => {
  const normalized: TextSegment[] = []
  let pending_space = false
  for (const { text, shift } of paragraph) {
    for (const character of text) {
      if (BREAKABLE_SPACE_RE.test(character)) {
        pending_space = normalized.length > 0
        continue
      }
      if (pending_space) normalized.push({ text: ` ` })
      normalized.push({ text: character, shift })
      pending_space = false
    }
  }
  let character_idx = 0
  return lines.map((line) => {
    while (normalized[character_idx]?.text === ` `) character_idx += 1
    const line_characters = normalized.slice(
      character_idx,
      character_idx + Array.from(line).length,
    )
    character_idx += line_characters.length
    const segments: TextSegment[] = []
    for (const { text, shift } of line_characters) {
      append_axis_title_segment(segments, text, shift)
    }
    return segments
  })
}

// Font size of sub- and superscripts relative to the text around them
export const SHIFTED_TEXT_SCALE = 0.75

// Lines of a text with <sub>/<sup> tags, broken at newlines and where they exceed the width
export const layout_text_lines = (
  segments: readonly TextSegment[],
  available_width: number,
  font: Readonly<FontSpec>,
  measure: (text: string, font: Readonly<FontSpec>) => TextLineMetrics = measure_text_line,
): TextLine[] =>
  split_axis_title_paragraphs(segments).flatMap((paragraph) => {
    const paragraph_text = paragraph.map(({ text }) => text).join(``)
    const text_lines = wrap_text_paragraph(
      paragraph_text,
      available_width,
      font,
      measure,
      true,
    )
    const line_segments = segments_for_wrapped_lines(paragraph, text_lines)
    return text_lines.map((text, line_idx) => {
      const line = line_segments[line_idx]
      const metrics = measure(text, font)
      if (line.every(({ shift }) => !shift)) return { text, segments: line, metrics }
      const small_font = { ...font, font_size: font.font_size * SHIFTED_TEXT_SCALE }
      const widths = line.map(
        (segment) => measure(segment.text, segment.shift ? small_font : font).width,
      )
      const width = widths.reduce((sum, segment_width) => sum + segment_width, 0)
      return { text, segments: line, metrics: { ...metrics, width } }
    })
  })

// Resolve the rendered title block from the same deterministic text metrics used by padding.
// Interactive triggers stay on one line and include their closed-state arrow/padding footprint.
export function resolve_axis_title_layout(
  axis: Pick<AxisConfig, `label` | `options` | `selected_key`>,
  available_width = AXIS_TITLE_WRAP_WIDTH,
): AxisTitleLayout {
  const font = DEFAULT_AXIS_TITLE_FONT
  const { label, segments, interactive } = selected_axis_title(axis)
  const shared = { label, line_height: font.line_height, interactive }
  if (!label) {
    return { ...shared, lines: [], width: 0, height: 0 }
  }
  const safe_width =
    Number.isFinite(available_width) && available_width > 0
      ? available_width
      : AXIS_TITLE_WRAP_WIDTH
  if (interactive) {
    const label_metrics = measure_text_line(label, font)
    // PopoverSelect: 4px horizontal padding on both sides, a 0.3em flex gap and a 0.6em arrow
    const width = label_metrics.width + 8 + 0.9 * font.font_size
    return {
      ...shared,
      lines: [{ text: label, segments, metrics: label_metrics }],
      width,
      height: Math.max(24, font.line_height),
    }
  }
  const lines = layout_text_lines(segments, safe_width, font)
  return {
    ...shared,
    lines,
    width: Math.max(0, ...lines.map(({ metrics }) => metrics.width)),
    height: lines.length * font.line_height,
  }
}

// Left y-title x: centered in the title band of [outer | title | gap | ticks] (not on the
// gap/title boundary, which jammed glyphs into the gap)
export function y_axis_label_x(
  axis: AxisConfig,
  pad_l: number,
  max_tick_width: number,
  plot_height: number,
): number {
  const inside = axis.tick_label?.inside ?? false
  const tick_shift = inside ? 0 : (axis.tick_label?.shift?.x ?? 0)
  const tick_extent = inside ? 0 : max_tick_width + 8 - tick_shift
  const title_height =
    resolve_axis_title_layout(axis, axis_title_wrap_width(false, plot_height)).height ||
    AXIS_LABEL_HEIGHT
  return Math.max(
    title_height / 2 + Y_TITLE_EDGE_AIR,
    pad_l - tick_extent - Y_LABEL_GAP - title_height / 2 + (axis.label_shift?.x ?? 0),
  )
}

// Right y2-title x: mirror of y_axis_label_x (title center in its band).
export function y2_axis_label_x(
  axis: AxisConfig,
  width: number,
  pad_r: number,
  max_tick_width: number,
  plot_height: number,
): number {
  const inside = axis.tick_label?.inside ?? false
  const tick_shift = inside ? 0 : (axis.tick_label?.shift?.x ?? 0) + 8
  const title_height =
    resolve_axis_title_layout(axis, axis_title_wrap_width(false, plot_height)).height ||
    AXIS_LABEL_HEIGHT
  const label_offset =
    (inside ? 0 : max_tick_width) + Y_LABEL_GAP + title_height / 2 + (axis.label_shift?.x ?? 0)
  return Math.min(
    width - title_height / 2 - Y_TITLE_EDGE_AIR,
    width - pad_r + tick_shift + label_offset,
  )
}

// Line spanning the plot area at pixel `pos`: across it (horizontal) or from top to bottom
export const plot_area_line = (
  pos: number,
  horizontal: boolean,
  { width, height, pad }: { width: number; height: number; pad: Required<Sides> },
): { x1: number; x2: number; y1: number; y2: number } =>
  horizontal
    ? { x1: pad.l, x2: width - pad.r, y1: pos, y2: pos }
    : { x1: pos, x2: pos, y1: pad.t, y2: height - pad.b }

// Ignore undefined sides so optional props never override defaults.
export const filter_padding = (
  padding: Partial<Sides> | undefined | null,
  defaults: Required<Sides>,
): Required<Sides> => ({
  ...defaults,
  ...Object.fromEntries(Object.entries(padding ?? {}).filter(([, val]) => val !== undefined)),
})

// An element's full visual footprint incl. overflowing descendants (e.g. absolutely
// positioned colorbar tick labels, which offsetWidth/Height miss)
type Size = { width: number; height: number }
type ElementFootprint = Size & { offset_x: number; offset_y: number }

function measure_full_footprint(element: HTMLElement): ElementFootprint {
  const root = element.getBoundingClientRect()
  let left = root.left
  let top = root.top
  let right = root.right
  let bottom = root.bottom
  for (const child of element.querySelectorAll(`*`)) {
    const rect = child.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) continue
    left = Math.min(left, rect.left)
    top = Math.min(top, rect.top)
    right = Math.max(right, rect.right)
    bottom = Math.max(bottom, rect.bottom)
  }
  return {
    width: right - left,
    height: bottom - top,
    offset_x: left - root.left,
    offset_y: top - root.top,
  }
}

// Full footprint once laid out, else `fallback`. NOT interchangeable with decorations'
// measured_footprint, which returns the offset box (missing overflowing descendants).
export const full_footprint_or = (
  element: HTMLElement | null | undefined,
  fallback: Size,
): ElementFootprint =>
  element?.offsetWidth && element.offsetHeight
    ? measure_full_footprint(element)
    : { ...fallback, offset_x: 0, offset_y: 0 }

export const element_position_for_footprint = (
  placement: { x: number; y: number } | null | undefined,
  footprint: Pick<ElementFootprint, `offset_x` | `offset_y`>,
): { x: number; y: number } | null =>
  placement
    ? { x: placement.x - footprint.offset_x, y: placement.y - footprint.offset_y }
    : null

// Calculate auto-adjusted padding based on tick label widths/heights
// This ensures tick labels don't overlap with axis labels
export interface AutoPaddingConfig {
  padding: Partial<Sides> // User padding (undefined sides will be auto-calculated)
  default_padding: Required<Sides> // Default padding to use as baseline
  x_axis?: MeasuredAxis
  x2_axis?: MeasuredAxis
  y_axis?: MeasuredAxis
  y2_axis?: MeasuredAxis
  width?: number // Plot width, needed to know whether x tick labels have to rotate
  height?: number // Plot height, needed for y/y2 wrapping and thinning
  controls_row?: boolean // whether the corner controls row (gear, fullscreen) is drawn
}

const project_measured_axis = (
  axis: MeasuredAxis,
  target_start: number,
  target_end: number,
): MeasuredAxis => {
  const positions = axis.tick_positions
  if (positions.length === 0) return axis
  const source_extent = axis.axis_extent ?? {
    start: Math.min(...positions),
    end: Math.max(...positions),
  }
  const target_span = target_end - target_start
  // Omitted/zero plot size must not collapse every tick onto 0 or invent a zero extent.
  if (!Number.isFinite(target_span) || target_span === 0) {
    return axis.axis_extent ? axis : { ...axis, axis_extent: source_extent }
  }
  const source_span = source_extent.end - source_extent.start
  // A collapsed source puts every tick at the target's center
  const project = (position: number) =>
    source_span === 0
      ? (target_start + target_end) / 2
      : target_start + ((position - source_extent.start) / source_span) * target_span
  return {
    ...axis,
    tick_positions: positions.map(project),
    axis_extent: { start: target_start, end: target_end },
  }
}

// How far an x/x2 title moves out from its place past one row of tick labels: by the extra band of
// wrapped or rotated labels, or back in where there are none
export const tick_band_shift = ({ tick_label }: AxisConfig, band: number): number =>
  tick_label?.hidden
    ? -TICK_LABEL_HEIGHT
    : tick_label?.inside
      ? 0
      : Math.max(0, band - TICK_LABEL_HEIGHT)

// No ticks is a value, not missing geometry.
const EMPTY_AXIS: MeasuredAxis = { tick_values: [], tick_positions: [] }

export const compute_auto_padding = ({
  padding,
  default_padding: side_defaults,
  x_axis = EMPTY_AXIS,
  x2_axis = EMPTY_AXIS,
  y_axis = EMPTY_AXIS,
  y2_axis = EMPTY_AXIS,
  width,
  height,
  controls_row = false,
}: AutoPaddingConfig): Required<Sides> => {
  // The default sides leave room for tick labels, which an axis hiding them gives back
  const floor = (side: number, axis: MeasuredAxis): number =>
    axis.tick_label?.hidden ? Math.min(side, HIDDEN_LABELS_PAD) : side
  const default_padding = {
    t: floor(side_defaults.t, x2_axis),
    b: floor(side_defaults.b, x_axis),
    l: floor(side_defaults.l, y_axis),
    r: floor(side_defaults.r, y2_axis),
  }
  // Resolve vertical density against the current drawable height. Explicit top/bottom padding
  // is stable; otherwise the default bands provide a deterministic first pass.
  const initial_plot_height =
    height == null
      ? 0
      : Math.max(
          0,
          height - (padding.t ?? default_padding.t) - (padding.b ?? default_padding.b),
        )
  // Padding for a y/y2 side: outside tick offsets, widest tick, title gap, rotated title
  // width and outer air. Titles need their band even when an axis has no ticks.
  const side_pad = (
    axis: MeasuredAxis,
    default_side: number,
    side: `left` | `right`,
    available_height: number,
  ): number => {
    // an unknown height (no height given) leaves the title its default span
    const title_layout = resolve_axis_title_layout(
      axis,
      axis_title_wrap_width(false, height == null ? Infinity : available_height),
    )
    const ticks = axis.tick_values ?? []
    const has_title = title_layout.height > 0
    if (ticks.length === 0 && !has_title) return default_side
    const inside = axis.tick_label?.inside ?? false
    const tick_shift = axis.tick_label?.shift?.x ?? 0
    const has_outside_ticks = ticks.length > 0 && !inside
    const tick_width = has_outside_ticks
      ? resolve_tick_layout(
          project_measured_axis(axis, available_height, 0),
          available_height,
          side === `left` ? `y` : `y2`,
        ).band
      : 0
    const tick_offset = !has_outside_ticks
      ? 0
      : 8 + Math.max(0, side === `left` ? -tick_shift : tick_shift)
    const title_band = has_title ? title_layout.height : 0
    const title_gap = has_title && has_outside_ticks ? Y_LABEL_GAP : 0
    const title_shift = axis.label_shift?.x ?? 0
    const title_shift_outward = Math.max(0, side === `left` ? -title_shift : title_shift)
    return Math.max(
      default_side,
      tick_width +
        title_gap +
        title_band +
        (has_title ? Y_TITLE_EDGE_AIR : 0) +
        tick_offset +
        title_shift_outward,
    )
  }
  const vertical_pads = (available_height: number): [number, number] => [
    padding.l ?? side_pad(y_axis, default_padding.l, `left`, available_height),
    padding.r ?? side_pad(y2_axis, default_padding.r, `right`, available_height),
  ]
  let [pad_l, pad_r] = vertical_pads(initial_plot_height)
  // Horizontal labels can use side padding; score endpoints against the full SVG width.
  const horizontal_tick_layout = (
    axis: MeasuredAxis,
    available_width: number,
    side: `x` | `x2`,
  ) => {
    const projected = project_measured_axis(axis, 0, available_width)
    return resolve_tick_layout(
      width == null
        ? projected
        : { ...projected, axis_extent: { start: -pad_l, end: available_width + pad_r } },
      available_width,
      side,
    )
  }

  // The top y2 tick label can sit entirely above the plot's top edge, right under the chart's
  // corner controls (gear, fullscreen), so a y2 axis keeps the top band clear of that row
  const y2_label = y2_axis.tick_label
  const y2_outside_ticks =
    Boolean(y2_axis.tick_values?.length) && !y2_label?.inside && !y2_label?.hidden
  const controls_floor =
    controls_row && y2_outside_ticks ? CONTROLS_ROW_HEIGHT + TICK_LABEL_HEIGHT : 0
  const top_pad = (available_width: number): number => {
    const ticks = x2_axis.tick_values ?? []
    const title_layout = resolve_axis_title_layout(
      x2_axis,
      axis_title_wrap_width(true, available_width),
    )
    const has_title = title_layout.height > 0
    if (ticks.length === 0 && !has_title) return Math.max(controls_floor, default_padding.t)
    const inside = x2_axis.tick_label?.inside ?? false
    const has_outside_ticks = ticks.length > 0 && !inside
    const tick_shift = x2_axis.tick_label?.shift?.y ?? 0
    const tick_band = has_outside_ticks
      ? horizontal_tick_layout(x2_axis, available_width, `x2`).band
      : 0
    const tick_reach = has_outside_ticks ? tick_band + 8 + Math.max(0, -tick_shift) : 0
    // Rotated/wrapped ticks push the x2 title out by the excess tick band; extra wrapped
    // title lines stack outward in full
    const title_reach = has_title
      ? Math.max(0, x2_axis.label_shift?.y ?? AXIS_TITLE_OFFSET) +
        tick_band_shift(x2_axis, tick_band) +
        title_layout.height -
        title_layout.line_height / 2 +
        TITLE_EDGE_AIR
      : 0
    return Math.max(controls_floor, default_padding.t, tick_reach, title_reach)
  }

  // Bottom depends on the x label angle (rotated labels project their width downward);
  // reserving exactly what the title placement uses avoids dead space
  const bottom_pad = (available_width: number): number => {
    const inside = x_axis.tick_label?.inside ?? false
    const tick_values = x_axis.tick_values ?? []
    const has_outside_ticks = tick_values.length > 0 && !inside
    const title_layout = resolve_axis_title_layout(
      x_axis,
      axis_title_wrap_width(true, available_width),
    )
    const title_height = title_layout.height
    if (!has_outside_ticks && title_height === 0) return default_padding.b
    const band = has_outside_ticks
      ? horizontal_tick_layout(x_axis, available_width, `x`).band
      : TICK_LABEL_HEIGHT
    const tick_shift = Math.max(0, x_axis.tick_label?.shift?.y ?? 0)
    // The title's first line is centered one gap past the labels (half a line further);
    // wrapped lines stack below it in full
    const below_baseline =
      title_height > 0
        ? band +
          LABEL_GAP_DEFAULT +
          title_height -
          title_layout.line_height / 2 +
          TITLE_EDGE_AIR
        : X_TICK_LABEL_OFFSET + band
    const title_shift = title_height > 0 ? Math.max(0, x_axis.label_shift?.y ?? 0) : 0
    const content_reach = below_baseline + tick_shift + title_shift
    return Math.max(default_padding.b, content_reach)
  }

  let plot_width = width == null ? 0 : Math.max(0, width - pad_l - pad_r)
  let pad_t = padding.t ?? top_pad(plot_width)
  let pad_b = padding.b ?? bottom_pad(plot_width)

  // One bounded refinement (avoiding reactive oscillation): y density uses the top/bottom
  // bands selected above, then x/x2 get the resulting horizontal span
  if (height != null) {
    const refined_plot_height = Math.max(0, height - pad_t - pad_b)
    ;[pad_l, pad_r] = vertical_pads(refined_plot_height)
    plot_width = width == null ? 0 : Math.max(0, width - pad_l - pad_r)
    pad_t = padding.t ?? top_pad(plot_width)
    pad_b = padding.b ?? bottom_pad(plot_width)
  }

  return { t: pad_t, b: pad_b, l: pad_l, r: pad_r }
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export const pad_rect = (rect: Rect, padding: number): Rect => ({
  x: rect.x - padding,
  y: rect.y - padding,
  width: rect.width + 2 * padding,
  height: rect.height + 2 * padding,
})

export const centered_rect = (
  center_x: number,
  top_y: number,
  width: number,
  height: number,
): Rect => ({ x: center_x - width / 2, y: top_y, width, height })

export const rect_within_rect = (rect: Rect, bounds: Rect): boolean =>
  rect.x >= bounds.x &&
  rect.x + rect.width <= bounds.x + bounds.width &&
  rect.y >= bounds.y &&
  rect.y + rect.height <= bounds.y + bounds.height

interface ElementPlacementConfig {
  // Bounds of the plot area (in SVG coordinates)
  plot_bounds: Rect
  // Fallback size of the element to place (used before `element` first renders)
  element_size: Size
  // Element to place; once laid out, its full footprint (incl. overflowing descendants)
  // overrides element_size
  element?: HTMLElement | null
  // Minimum distance from plot edges to avoid axis label overlap (default: 12)
  axis_clearance?: number
  // Rectangles to avoid (e.g., already-placed legend when placing colorbar)
  exclude_rects?: Rect[]
  // Also try the spots beside exclude_rects in the corners, next to a colorbar for example
  dock?: boolean
  // Data to avoid covering: points, or rects (bars, bins) where a size is given
  obstacles: readonly { x: number; y: number; width?: number; height?: number }[]
  // Where the element is now and the plot it is in: it stays there, or as far along a resized
  // plot, while that is a free spot
  current?: { rect: Rect; plot_bounds: Rect } | false
}

interface ElementPlacementResult {
  x: number
  y: number
  // Obstacle cells the element covers there, an overlapped exclusion rect outweighing all
  // obstacles together; 0 is a free spot
  overlaps: number
}

// Occupancy grid cell (px). Candidates step by it, and a cell an obstacle touches counts as
// covered wherever the element touches it, so a 0-overlap spot never covers an obstacle.
export const PLACEMENT_CELL = 4

export const point_in_rect = (point: { x: number; y: number }, rect: Rect): boolean =>
  point.x >= rect.x &&
  point.x <= rect.x + rect.width &&
  point.y >= rect.y &&
  point.y <= rect.y + rect.height

export const rects_overlap = (left_rect: Rect, right_rect: Rect): boolean =>
  !(
    left_rect.x + left_rect.width <= right_rect.x ||
    right_rect.x + right_rect.width <= left_rect.x ||
    left_rect.y + left_rect.height <= right_rect.y ||
    right_rect.y + right_rect.height <= left_rect.y
  )

// The first of `boxes` clear of all `taken` ones, which it joins
export const place_rect = (boxes: Rect[], taken: Rect[]): Rect | undefined => {
  const free = boxes.find((box) => !taken.some((other) => rects_overlap(box, other)))
  if (free) taken.push(free)
  return free
}

export const rect_overlap_area = (left: Rect, right: Rect): number =>
  Math.max(
    0,
    Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x),
  ) *
  Math.max(
    0,
    Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y),
  )

// Place a legend/colorbar: where it is now if that is free, else in a free plot corner (or with
// `dock`, beside what fills it), else in the free spot with the most room around it, else where
// it covers the least data. Obstacles and exclusion rects fill an occupancy grid whose summed-area table
// counts any candidate in O(1), so every cell position is tried and every obstacle counts.
export function compute_element_placement(
  config: ElementPlacementConfig,
): ElementPlacementResult {
  const {
    plot_bounds,
    element_size,
    element,
    axis_clearance = 12,
    exclude_rects = [],
    dock = false,
    obstacles,
    current,
  } = config
  // Include overflowing descendants such as colorbar tick labels after first render.
  const { width, height, offset_x, offset_y } = full_footprint_or(element, element_size)
  const plot_left = plot_bounds.x + axis_clearance
  const plot_right = plot_bounds.x + plot_bounds.width - axis_clearance
  const plot_top = plot_bounds.y + axis_clearance
  const plot_bottom = plot_bounds.y + plot_bounds.height - axis_clearance
  // Range of the footprint's top-left corner; an element larger than the area is centered on it
  const span = (lo: number, hi: number, size: number): [number, number] =>
    hi - size >= lo ? [lo, hi - size] : [(lo + hi - size) / 2, (lo + hi - size) / 2]
  const [x_min, x_max] = span(plot_left, plot_right, width)
  const [y_min, y_max] = span(plot_top, plot_bottom, height)

  const cols = Math.max(1, Math.ceil((x_max + width - x_min) / PLACEMENT_CELL))
  const rows = Math.max(1, Math.ceil((y_max + height - y_min) / PLACEMENT_CELL))
  // Summed-area table with a zero row and column: sums[(row + 1) * (cols + 1) + col + 1]
  const sums = new Float64Array((rows + 1) * (cols + 1))
  const cell = (value: number, origin: number, count: number, round = Math.floor) =>
    Math.max(0, Math.min(count, round((value - origin) / PLACEMENT_CELL)))
  const [grid_right, grid_bottom] = [x_max + width, y_max + height]
  // Adds `weight` to every grid cell the rect touches (a zero-size one, a point, marks its
  // cell) and returns the total added; one off the grid, which no candidate can cover, adds none
  const fill = (
    rect: { x: number; y: number; width?: number; height?: number },
    weight: number,
  ) => {
    const { x: left, y: top, width: rect_w = 0, height: rect_h = 0 } = rect
    // negated so NaN coordinates fail too
    if (!(
      left <= grid_right &&
      left + rect_w >= x_min &&
      top <= grid_bottom &&
      top + rect_h >= y_min
    ))
      return 0
    const [col_lo, row_lo] = [cell(left, x_min, cols - 1), cell(top, y_min, rows - 1)]
    const col_hi = Math.max(col_lo + 1, cell(left + rect_w, x_min, cols, Math.ceil))
    const row_hi = Math.max(row_lo + 1, cell(top + rect_h, y_min, rows, Math.ceil))
    for (let row = row_lo; row < row_hi; row++) {
      for (let col = col_lo; col < col_hi; col++)
        sums[(row + 1) * (cols + 1) + col + 1] += weight
    }
    return weight * (row_hi - row_lo) * (col_hi - col_lo)
  }
  let obstacle_weight = 0
  for (const obstacle of obstacles) obstacle_weight += fill(obstacle, 1)
  for (const rect of exclude_rects) fill(rect, obstacle_weight + 1)
  for (let row = 1; row <= rows; row++) {
    for (let col = 1; col <= cols; col++) {
      const idx = row * (cols + 1) + col
      sums[idx] += sums[idx - 1] + sums[idx - cols - 1] - sums[idx - cols - 2]
    }
  }
  const sum_at = (row: number, col: number) => sums[row * (cols + 1) + col]
  // Obstacle weight under the footprint at (left, top), grown by `margin` cells on every side
  const covered = (left: number, top: number, margin = 0): number => {
    const [col_lo, row_lo] = [
      cell(left, x_min, cols) - margin,
      cell(top, y_min, rows) - margin,
    ]
    const col_hi = cell(left + width, x_min, cols, Math.ceil) + margin
    const row_hi = cell(top + height, y_min, rows, Math.ceil) + margin
    const [c_lo, c_hi] = [Math.max(0, col_lo), Math.min(cols, col_hi)]
    const [r_lo, r_hi] = [Math.max(0, row_lo), Math.min(rows, row_hi)]
    return sum_at(r_hi, c_hi) - sum_at(r_lo, c_hi) - sum_at(r_hi, c_lo) + sum_at(r_lo, c_lo)
  }
  // Free margin (cells) around a free spot: the most it can grow and still cover nothing, or
  // no data (an exclusion's weight is a multiple of obstacle_weight + 1)
  const room = (left: number, top: number, data_only = false): number =>
    lower_bound(Math.max(cols, rows), (margin) => {
      const weight = covered(left, top, margin + 1)
      return (data_only ? weight % (obstacle_weight + 1) : weight) > 0
    })
  const at = ({ left, top }: { left: number; top: number }, overlaps: number) => ({
    x: left - offset_x,
    y: top - offset_y,
    overlaps,
  })

  if (current) {
    const along = (side: `x` | `y`, size: `width` | `height`, [lo, hi]: [number, number]) => {
      const { rect, plot_bounds: bounds } = current
      const slack = bounds[size] - rect[size] - 2 * axis_clearance
      const moved = rect[side] - bounds[side] - axis_clearance
      // rounded, for a corner to stay exactly one
      return slack > 0 ? lerp(lo, hi, clamp01(Math.round((1e9 * moved) / slack) / 1e9)) : lo
    }
    const [left, top] = [
      along(`x`, `width`, [x_min, x_max]),
      along(`y`, `height`, [y_min, y_max]),
    ]
    if (covered(left, top) === 0) return at({ left, top }, 0)
  }

  // 1. A free corner, the one with the most room (farthest from the data); ties top-left first.
  // A one-cell lead is a tie: right/bottom corners sit off the grid and round out by a cell, so
  // symmetric data would otherwise flip corners on a 1px resize.
  const gap = Math.ceil(axis_clearance / PLACEMENT_CELL)
  let corner: { left: number; top: number; room: number } | null = null
  for (const top of [y_min, y_max]) {
    for (const step of [PLACEMENT_CELL, -PLACEMENT_CELL]) {
      const edge = step > 0 ? x_min : x_max
      let left = edge
      const on_plot = () => left >= x_min && left <= x_max
      // only an exclusion weighs more than all obstacles together
      if (dock) while (on_plot() && covered(left, top, gap) > obstacle_weight) left += step
      if (!on_plot() || covered(left, top) > 0) continue
      // a docked spot is less expected than a corner, so it needs 3 cells more room to win
      const corner_room = room(left, top, dock) - (left === edge ? 0 : 3)
      if (!corner || corner_room > corner.room + 1) corner = { left, top, room: corner_room }
    }
  }
  if (corner) return at(corner, 0)

  // 2. Else every cell position: the least data covered, then the most room around a free spot,
  // which centers the element in a gap instead of flipping between its ends as the plot resizes
  const steps = (lo: number, hi: number): number[] => [
    ...Array.from(
      { length: Math.ceil((hi - lo) / PLACEMENT_CELL) },
      (_, idx) => lo + idx * PLACEMENT_CELL,
    ),
    hi,
  ]
  let best = { left: x_min, top: y_min, overlaps: Infinity, room: -1 }
  for (const left of steps(x_min, x_max)) {
    for (const top of steps(y_min, y_max)) {
      const overlaps = covered(left, top)
      if (overlaps > best.overlaps) continue
      // a free spot that can't grow past the best one's room is no better: skip its search
      if (overlaps === 0 && best.overlaps === 0 && covered(left, top, best.room + 1) > 0)
        continue
      const spot_room = overlaps === 0 ? room(left, top) : -1
      if (overlaps < best.overlaps || spot_room > best.room)
        best = { left, top, overlaps, room: spot_room }
    }
  }
  return at(best, best.overlaps)
}
