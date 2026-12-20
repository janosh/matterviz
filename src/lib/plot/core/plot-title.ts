import { assert_non_negative } from '#lib/math.ts'
import {
  DEFAULT_FONT_SPEC,
  graphemes,
  measure_text_line,
  wrap_text_paragraph,
} from '#lib/plot/core/text-metrics.ts'
import type { FontSpec, TextLineMetrics } from '#lib/plot/core/text-metrics.ts'
import type { Sides } from '#lib/plot/core/layout.ts'
import { label_to_text } from 'svelte-widgets/utils'

type PlotTitleAlign = `start` | `middle` | `end`
type PlotTitleFontOverrides = Partial<FontSpec>
export type PlotTitleLineKind = `title` | `subtitle`

export interface PlotTitleConfig {
  text?: string
  subtitle?: string
  align?: PlotTitleAlign
  max_lines?: number
  gap?: number
  font?: PlotTitleFontOverrides
  subtitle_font?: PlotTitleFontOverrides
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

const normalized_font = (
  overrides: PlotTitleFontOverrides | undefined,
  fallback: Readonly<FontSpec>,
): FontSpec => {
  type StringKey =
    | `font_family`
    | `font_style`
    | `font_variant`
    | `font_weight`
    | `font_stretch`
  const string_value = (key: StringKey): string => {
    const value = overrides?.[key]?.trim()
    return value?.length ? value : fallback[key]
  }
  const positive_value = (key: `font_size` | `line_height`): number => {
    const value = overrides?.[key]
    return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback[key]
  }

  return {
    font_family: string_value(`font_family`),
    font_size: positive_value(`font_size`),
    font_style: string_value(`font_style`),
    font_variant: string_value(`font_variant`),
    font_weight: string_value(`font_weight`),
    font_stretch: string_value(`font_stretch`),
    line_height: positive_value(`line_height`),
  }
}

// Titles draw as SVG text, so markup that axis labels render (E<sub>F</sub>) reads as text
const normalize_label = (value: string | undefined): string =>
  label_to_text(value ?? ``).trim()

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

const wrapped_lines = (
  label: string,
  available_width: number,
  max_lines: number,
  font: Readonly<FontSpec>,
  measure: PlotTitleMeasure,
): string[] => {
  const lines = label
    .split(/\r\n|\r|\n/u)
    .flatMap((paragraph) => wrap_text_paragraph(paragraph, available_width, font, measure))
  if (lines.length <= max_lines) return lines

  const visible_lines = lines.slice(0, max_lines)
  visible_lines[max_lines - 1] = truncate_with_ellipsis(
    visible_lines[max_lines - 1],
    available_width,
    font,
    measure,
  )
  return visible_lines
}

const resolve_block = (
  kind: PlotTitleLineKind,
  label: string,
  anchor_x: number,
  top_y: number,
  available_width: number,
  max_lines: number,
  font: Readonly<FontSpec>,
  measure: PlotTitleMeasure,
): PlotTitleBlockLayout | null => {
  if (!label) return null

  const text_lines = wrapped_lines(label, available_width, max_lines, font, measure)
  const lines = text_lines.map((text, line_idx): PlotTitleLine => {
    const metrics = measure(text, font)
    const line_top = top_y + line_idx * font.line_height
    const centered_leading = (font.line_height - metrics.height) / 2
    return {
      kind,
      text,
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
    label,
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
  const block = (kind: PlotTitleLineKind, label: string, top: number, font: FontSpec) =>
    resolve_block(kind, label, anchor_x, top, available_width, max_lines, font, measure)
  const subtitle_label = normalize_label(config?.subtitle)
  const title = block(
    `title`,
    normalize_label(config?.text),
    top_y,
    normalized_font(config?.font, DEFAULT_PLOT_TITLE_FONT),
  )
  const subtitle = block(
    `subtitle`,
    subtitle_label,
    top_y + (title?.height ?? 0) + (title && subtitle_label ? gap : 0),
    normalized_font(config?.subtitle_font, DEFAULT_PLOT_SUBTITLE_FONT),
  )
  const block_height =
    (title?.height ?? 0) + (title && subtitle ? gap : 0) + (subtitle?.height ?? 0)
  return { align, block_height, title, subtitle }
}
