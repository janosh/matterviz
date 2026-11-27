// Segment data and label helpers shared by PieChart, BubbleChart and BarChart
import { format_num } from 'svelte-widgets/format'
import type { ColorSchemeName } from '#lib/colors/index.ts'
import { ELEMENT_COLOR_SCHEMES, opaque_contrast_color } from '#lib/colors/index.ts'
import type { CompositionType } from '#lib/composition/index.ts'
import type { ElementSymbol } from '#lib/element/index.ts'
import type { FillPattern, ResolvedPattern } from '#lib/plot/core/patterns.ts'
import { resolve_pattern } from '#lib/plot/core/patterns.ts'
import type { SVGAttributes } from 'svelte/elements'
import { format_amount } from './format.ts'
import { fractional_composition } from './parse.ts'

export type ChartSegment = {
  element: ElementSymbol
  amount: number
  fraction: number
  color: string
  text_color: string // contrast color for text drawn on top of the segment fill
  pattern?: ResolvedPattern // hatch/texture fill drawn over `color`, see ElementPatterns
}

// Per-element hatch/texture fills for the composition charts, e.g. { Fe: 'diagonal', O: '.' }
export type ElementPatterns = Partial<Record<ElementSymbol, FillPattern>>

export type ChartLabelOptions = { show_amounts: boolean; show_percentages: boolean }

// Shared SVG, data, color and label contract for all three composition charts.
export type CompositionChartProps = SVGAttributes<SVGSVGElement> & {
  composition: CompositionType
  size?: number
  show_labels?: boolean
  show_amounts?: boolean
  show_percentages?: boolean
  // Element color scheme used for the segment colors
  color_scheme?: ColorSchemeName
  patterns?: ElementPatterns // hatch/texture fill per element symbol
  svg_node?: SVGSVGElement | null
}

// Positive-amount elements in insertion order with their atomic fraction and scheme color.
// `pattern_prefix` scopes the SVG <pattern> ids so several charts can share a page.
export const composition_segments = (
  composition: CompositionType,
  color_scheme: ColorSchemeName,
  patterns: ElementPatterns,
  pattern_prefix: string,
): ChartSegment[] => {
  const fractions = fractional_composition(composition)
  const colors = ELEMENT_COLOR_SCHEMES[color_scheme] ?? ELEMENT_COLOR_SCHEMES.Vesta
  return (Object.entries(fractions) as [ElementSymbol, number][]).map(
    ([element, fraction]) => {
      const color = colors[element] ?? `#cccccc`
      const spec = patterns[element]
      const pattern = spec && resolve_pattern(spec, color, pattern_prefix)
      return {
        element,
        amount: composition[element] ?? 0,
        fraction,
        color,
        // Labels sit on the tile backdrop: the segment color, or the page in `replace` mode
        text_color: opaque_contrast_color(pattern?.bg ?? color),
        pattern,
      }
    },
  )
}

// Amount/percentage suffix rendered after the element symbol; `=` separates amount from
// percentage when both are shown (Fe2=20%)
export const segment_suffix = (
  { amount, fraction }: ChartSegment,
  { show_amounts, show_percentages }: ChartLabelOptions,
): string =>
  (show_amounts ? format_amount(amount) : ``) +
  (show_amounts && show_percentages ? `=` : ``) +
  (show_percentages ? format_num(fraction, `.1~%`) : ``)

// Hover/aria text: "Fe: 2 atoms (40%)", amount rounded like the visible labels
// Noun follows the shown number so 1.0000001 reads "1 atom"
export const segment_title = ({ element, amount, fraction }: ChartSegment): string => {
  const shown = format_amount(amount)
  return `${element}: ${shown} ${shown === `1` ? `atom` : `atoms`} (${format_num(fraction, `.1~%`)})`
}

// Shrink `base_scale` so a label of `n_chars` characters (≈0.6em each) fits `available_space`
// px, never below `min_scale_factor` of the base
export const fit_font_scale = (
  base_scale: number,
  n_chars: number,
  available_space: number,
  min_scale_factor = 0.7,
  base_font_size = 16,
): number => {
  const text_width = n_chars * 0.6 * base_font_size * base_scale
  return available_space > 0 && text_width > available_space
    ? Math.max(base_scale * (available_space / text_width), base_scale * min_scale_factor)
    : base_scale
}
