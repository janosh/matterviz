import { assert_non_negative } from '#lib/math.ts'
import {
  DEFAULT_FONT_SPEC,
  graphemes,
  measure_text_line,
  normalize_font_spec,
} from '#lib/plot/core/text-metrics.ts'
import type { FontSpec, TextLineMetrics } from '#lib/plot/core/text-metrics.ts'
import {
  layout_text_lines,
  parse_text_segments,
  type Sides,
  type TextLine,
  type TextSegment,
} from '#lib/plot/core/layout.ts'

type PlotTitleAlign = `start` | `middle` | `end`
export type PlotTitleLineKind = `title` | `subtitle`

export interface PlotTitleConfig {
  text?: string // \n breaks lines, <sub> and <sup> shift text
  subtitle?: string
  align?: PlotTitleAlign
  max_lines?: number
  gap?: number
  font?: Partial<FontSpec>
  subtitle_font?: Partial<FontSpec>
}

export type PlotTitleProp = string | PlotTitleConfig

export const normalize_plot_title = (
  title: PlotTitleProp | null | undefined,
): PlotTitleConfig | null => (typeof title === `string` ? { text: title } : (title ?? null))

export const pad_for_plot_title = (
  pad: Required<Sides>,
  config: PlotTitleConfig | null,
  width: number,
  height: number,
): Required<Sides> => {
  const title_height =
    width > 0 && height > 0
      ? resolve_plot_title(config, { width: Math.max(0, width - pad.l - pad.r) }).block_height
      : 0
  return { ...pad, t: pad.t + title_height }
}

interface PlotTitleLayoutInput {
  width: number
  x?: number
  y?: number
}

export type PlotTitleMeasure = (text: string, font: Readonly<FontSpec>) => TextLineMetrics

interface PlotTitleLine {
  readonly kind: PlotTitleLineKind
  readonly text: string
  readonly segments: readonly TextSegment[]
  readonly x: number
  // SVG baseline, not the top of the line box.
  readonly y: number
  readonly width: number
  readonly ascent: number
  readonly descent: number
  readonly source: TextLineMetrics[`source`]
}

export interface PlotTitleBlockLayout {
  readonly kind: PlotTitleLineKind
  // Unwrapped text used as the accessible label.
  readonly label: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly font: Readonly<FontSpec>
  readonly lines: readonly PlotTitleLine[]
}

interface ResolvedPlotTitle {
  // SVG text-anchor of every line
  readonly align: PlotTitleAlign
  readonly block_height: number
  readonly title: PlotTitleBlockLayout | null
  readonly subtitle: PlotTitleBlockLayout | null
}

// Default title fonts at full size, which narrow plots scale down (see resolve_font)
const DEFAULT_PLOT_TITLE_FONT: Readonly<FontSpec> = Object.freeze({
  ...DEFAULT_FONT_SPEC,
  font_size: 18,
  font_weight: `600`,
  line_height: 22,
})

const DEFAULT_PLOT_SUBTITLE_FONT: Readonly<FontSpec> = Object.freeze({
  ...DEFAULT_FONT_SPEC,
  font_size: 13,
  line_height: 17,
})

const DEFAULT_PLOT_TITLE_GAP = 4

// `font` over the defaults, which shrink with the plot's width (78% at 300px, full size from
// 600px) and whose line spacing follows the font size
const resolve_font = (
  font: Partial<FontSpec> | undefined,
  defaults: Readonly<FontSpec>,
  width: number,
): FontSpec => {
  const scale = Math.min(1, Math.max(0.78, 0.56 + width / 1364))
  const fluid = { ...defaults, font_size: defaults.font_size * scale }
  const { font_size } = normalize_font_spec(font, fluid)
  const line_height = defaults.line_height * (font_size / defaults.font_size)
  return normalize_font_spec(font, { ...fluid, line_height })
}

const truncate_with_ellipsis = (
  line: string,
  available_width: number,
  font: Readonly<FontSpec>,
  measure: PlotTitleMeasure,
): string => {
  const ellipsis = `…`
  if (available_width <= 0) return `${line}${ellipsis}`
  const characters = graphemes(line.trimEnd())
  while (characters.length > 0) {
    const candidate = `${characters.join(``).trimEnd()}${ellipsis}`
    if (measure(candidate, font).width <= available_width) return candidate
    characters.pop()
  }
  return ellipsis
}

// A shortened line's segments: the characters kept, then the ellipsis
const cut_segments = (segments: readonly TextSegment[], text: string): TextSegment[] => {
  let room = text.length - 1
  const kept = segments.flatMap(({ text: part, shift }) => {
    const head = part.slice(0, room)
    room -= head.length
    return head ? [{ text: head, shift }] : []
  })
  return [...kept, { text: `…` }]
}

const wrapped_lines = (
  segments: readonly TextSegment[],
  available_width: number,
  max_lines: number,
  font: Readonly<FontSpec>,
  measure: PlotTitleMeasure,
): TextLine[] => {
  const lines = layout_text_lines(segments, available_width, font, measure).filter(
    ({ text }) => text,
  )
  if (lines.length <= max_lines) return lines
  const visible_lines = lines.slice(0, max_lines)
  const last = visible_lines[max_lines - 1]
  const text = truncate_with_ellipsis(last.text, available_width, font, measure)
  visible_lines[max_lines - 1] = {
    text,
    segments: cut_segments(last.segments, text),
    metrics: measure(text, font),
  }
  return visible_lines
}

const resolve_block = (
  kind: PlotTitleLineKind,
  value: string | undefined,
  anchor_x: number,
  top_y: number,
  available_width: number,
  max_lines: number,
  font: Readonly<FontSpec>,
  measure: PlotTitleMeasure,
): PlotTitleBlockLayout | null => {
  const all_segments = parse_text_segments(value ?? ``)
  if (!all_segments.length) return null

  const text_lines = wrapped_lines(all_segments, available_width, max_lines, font, measure)
  const lines = text_lines.map(({ text, segments, metrics }, line_idx): PlotTitleLine => {
    const line_top = top_y + line_idx * font.line_height
    const centered_leading = (font.line_height - metrics.height) / 2
    return {
      kind,
      text,
      segments,
      x: anchor_x,
      y: line_top + centered_leading + metrics.ascent,
      width: metrics.width,
      ascent: metrics.ascent,
      descent: metrics.descent,
      source: metrics.source,
    }
  })
  return {
    kind,
    label: all_segments.map(({ text }) => text).join(``),
    x: anchor_x,
    y: top_y,
    width: Math.max(0, ...lines.map(({ width }) => width)),
    height: lines.length * font.line_height,
    font,
    lines,
  }
}

const validate_layout_input = (
  config: PlotTitleConfig | null | undefined,
  input: PlotTitleLayoutInput,
): { gap: number; max_lines: number } => {
  const { gap = DEFAULT_PLOT_TITLE_GAP, max_lines } = config ?? {}
  assert_non_negative(input.width, `Plot title width`)
  assert_non_negative(gap, `Plot title gap`)
  for (const name of [`x`, `y`] as const) {
    const value = input[name]
    if (value !== undefined && !Number.isFinite(value))
      throw new RangeError(`Plot title ${name} must be finite, got ${value}`)
  }
  if (max_lines !== undefined && (!Number.isInteger(max_lines) || max_lines < 1)) {
    throw new RangeError(`Plot title max_lines must be a positive integer, got ${max_lines}`)
  }
  return { gap, max_lines: max_lines ?? Number.POSITIVE_INFINITY }
}

// Resolve title and subtitle line boxes without owning reactive or component state. Supplying a
// measure callback makes measurement fully deterministic in tests and non-browser exporters.
export function resolve_plot_title(
  config: PlotTitleConfig | null | undefined,
  input: PlotTitleLayoutInput,
  measure: PlotTitleMeasure = measure_text_line,
): ResolvedPlotTitle {
  const { gap, max_lines } = validate_layout_input(config, input)
  const { width: available_width, x: coord_x = 0, y: top_y = 0 } = input
  const { align = `middle` } = config ?? {}
  const anchor_x =
    align === `start`
      ? coord_x
      : align === `end`
        ? coord_x + available_width
        : coord_x + available_width / 2
  const block = (
    kind: PlotTitleLineKind,
    label: string | undefined,
    top: number,
    font: FontSpec,
  ) => resolve_block(kind, label, anchor_x, top, available_width, max_lines, font, measure)
  const subtitle_label = config?.subtitle
  const title = block(
    `title`,
    config?.text,
    top_y,
    resolve_font(config?.font, DEFAULT_PLOT_TITLE_FONT, available_width),
  )
  const subtitle = block(
    `subtitle`,
    subtitle_label,
    top_y + (title?.height ?? 0) + (title && subtitle_label ? gap : 0),
    resolve_font(config?.subtitle_font, DEFAULT_PLOT_SUBTITLE_FONT, available_width),
  )
  const block_height =
    (title?.height ?? 0) + (title && subtitle ? gap : 0) + (subtitle?.height ?? 0)
  return { align, block_height, title, subtitle }
}
