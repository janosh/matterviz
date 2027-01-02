import { is_finite_number } from '#lib/utils.ts'
import { leading_number } from '#lib/math.ts'

export interface FontSpec {
  font_family: string
  font_size: number
  font_style: string
  font_variant: string
  font_weight: string
  font_stretch: string
  line_height: number
}

export interface TextLineMetrics {
  readonly text: string
  readonly width: number
  readonly ascent: number
  readonly descent: number
  readonly height: number
  // The glyphs' own extent above and below the baseline, inside the font box (ascent/descent)
  readonly ink_ascent: number
  readonly ink_descent: number
  readonly source: `canvas` | `fallback`
}

type TextWidthMeasure = (text: string, font: Readonly<FontSpec>) => { readonly width: number }

interface FontReadiness {
  readonly ready: PromiseLike<unknown>
}

export const DEFAULT_FONT_SPEC: Readonly<FontSpec> = Object.freeze({
  font_family: `sans-serif`,
  font_size: 12,
  font_style: `normal`,
  font_variant: `normal`,
  font_weight: `400`,
  font_stretch: `normal`,
  line_height: 16,
})

const FALLBACK_CHARACTER_WIDTH = 0.6
const FALLBACK_ASCENT = 0.8
const FALLBACK_DESCENT = 0.2

let measurement_canvas: HTMLCanvasElement | null = null
// Font last assigned per context, so a run in one font (tick wrapping) skips re-parsing it
const context_fonts = new WeakMap<CanvasRenderingContext2D, string>()
let metrics_revision = 0
let line_metrics_by_font: Record<string, Record<string, TextLineMetrics>> = Object.create(null)
let cached_line_count = 0
const MAX_CACHED_LINES = 10_000

const positive_number = (value: number | undefined, fallback: number): number =>
  is_finite_number(value) && value > 0 ? value : fallback
// Numbers too: a font_weight of 400, as CSS and Python write it
const non_blank = (value: string | number | undefined, fallback: string): string =>
  String(value ?? ``).trim() || fallback

// Chromium serializes named font stretches as percentages, which canvas font shorthand rejects
// silently. Map the standard equivalents back to accepted keywords.
const FONT_STRETCH_PERCENTAGES: Readonly<Record<string, string>> = {
  '50%': `ultra-condensed`,
  '62.5%': `extra-condensed`,
  '75%': `condensed`,
  '87.5%': `semi-condensed`,
  '100%': `normal`,
  '112.5%': `semi-expanded`,
  '125%': `expanded`,
  '150%': `extra-expanded`,
  '200%': `ultra-expanded`,
}

// Blank strings and non-positive or non-finite numbers take the fallback's value
export const normalize_font_spec = (
  font: Partial<FontSpec> | undefined,
  fallback: Readonly<FontSpec> = DEFAULT_FONT_SPEC,
): FontSpec => ({
  font_family: non_blank(font?.font_family, fallback.font_family),
  font_size: positive_number(font?.font_size, fallback.font_size),
  font_style: non_blank(font?.font_style, fallback.font_style),
  font_variant: non_blank(font?.font_variant, fallback.font_variant),
  font_weight: non_blank(font?.font_weight, fallback.font_weight),
  font_stretch: non_blank(font?.font_stretch, fallback.font_stretch),
  line_height: positive_number(font?.line_height, fallback.line_height),
})

const parse_font_size = (value: string, fallback: number): number =>
  positive_number(leading_number(value), fallback)

const parse_line_height = (
  value: string,
  font_size: number,
  // Already normalized, so both fields are positive
  fallback: Readonly<FontSpec>,
): number => {
  const fallback_ratio = fallback.line_height / fallback.font_size
  const normalized = value.trim().toLowerCase()
  if (!normalized || normalized === `normal`) return font_size * fallback_ratio

  const parsed = leading_number(normalized)
  if (!(parsed > 0) || !Number.isFinite(parsed)) return font_size * fallback_ratio
  if (/^[\d.]+$/u.test(normalized) || normalized.endsWith(`em`)) return parsed * font_size
  if (normalized.endsWith(`%`)) return (parsed / 100) * font_size
  return parsed
}

// Resolve a CSS font-size to pixels. Bare numbers and px are absolute; em/% scale from
// parent_font_size (typically the inherited computed size from resolve_font_spec), rem from the
// root element's font size (16 px without a DOM).
export function resolve_font_size_css(
  value: string | undefined,
  parent_font_size: number = DEFAULT_FONT_SPEC.font_size,
): number {
  const parent = positive_number(parent_font_size, DEFAULT_FONT_SPEC.font_size)
  const normalized = value?.trim().toLowerCase() ?? ``

  const match =
    /^(?<magnitude>[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(?<unit>px|pt|em|rem|%)?$/u.exec(
      normalized,
    )
  if (!match) return parse_font_size(normalized, parent)

  const parsed = Number(match.groups?.magnitude)
  if (!(parsed > 0) || !Number.isFinite(parsed)) return parent
  const unit = match.groups?.unit
  if (unit === `em`) return parsed * parent
  if (unit === `rem`) {
    const root = globalThis.document && getComputedStyle(document.documentElement).fontSize
    return parsed * parse_font_size(root || ``, 16)
  }
  if (unit === `%`) return (parsed / 100) * parent
  return unit === `pt` ? parsed * (96 / 72) : parsed
}

// Resolve the inherited font actually applied to an HTML or SVG element. Computed font sizes
// are pixels in browsers; deterministic fallback values keep this safe during SSR and tests.
export function resolve_font_spec(
  element: HTMLElement | SVGElement | null | undefined,
  fallback: Readonly<FontSpec> = DEFAULT_FONT_SPEC,
): FontSpec {
  const normalized_fallback = normalize_font_spec(fallback)
  const view = element?.ownerDocument.defaultView
  if (!element || !view) return normalized_fallback

  const style = view.getComputedStyle(element)
  const font_size = parse_font_size(style.fontSize, normalized_fallback.font_size)
  const computed: FontSpec = {
    font_family: style.fontFamily,
    font_size,
    font_style: style.fontStyle,
    font_variant: style.fontVariant,
    font_weight: style.fontWeight,
    font_stretch: style.fontStretch,
    line_height: parse_line_height(style.lineHeight, font_size, normalized_fallback),
  }
  return normalize_font_spec(computed, normalized_fallback)
}

// Canvas font syntax excludes line-height. Omitting normal qualifiers also canonicalizes
// equivalent computed styles (for example `normal` and weight `400`) to one cache key.
export function font_spec_to_css(font: Readonly<FontSpec>): string {
  const normalized = normalize_font_spec(font)
  const font_stretch =
    FONT_STRETCH_PERCENTAGES[normalized.font_stretch] ?? normalized.font_stretch
  const qualifiers = [
    normalized.font_style === `normal` ? `` : normalized.font_style,
    // The font shorthand only accepts small-caps. Other computed variants like
    // tabular-nums invalidate the whole canvas font, losing its weight and family.
    normalized.font_variant.split(` `).includes(`small-caps`) ? `small-caps` : ``,
    [`normal`, `400`].includes(normalized.font_weight) ? `` : normalized.font_weight,
    font_stretch === `normal` ? `` : font_stretch,
  ].filter(Boolean)
  return [...qualifiers, `${normalized.font_size}px`, normalized.font_family].join(` `)
}

const fallback_line_metrics = (text: string, font: Readonly<FontSpec>): TextLineMetrics => {
  const code_point_count = Array.from(text).length
  const ascent = font.font_size * FALLBACK_ASCENT
  const descent = font.font_size * FALLBACK_DESCENT
  return {
    text,
    width: code_point_count * font.font_size * FALLBACK_CHARACTER_WIDTH,
    ascent,
    descent,
    height: ascent + descent,
    ink_ascent: ascent,
    ink_descent: descent,
    source: `fallback`,
  }
}

const get_canvas_context = (): CanvasRenderingContext2D | null => {
  if (typeof document === `undefined`) return null
  measurement_canvas ??= document.createElement(`canvas`)
  return measurement_canvas.getContext(`2d`)
}

const finite_metric = (value: number | undefined, fallback: number): number =>
  is_finite_number(value) && value >= 0 ? value : fallback

const uncached_line_metrics = (
  text: string,
  font: Readonly<FontSpec>,
  font_css: string,
): TextLineMetrics => {
  const fallback = fallback_line_metrics(text, font)
  const context = get_canvas_context()
  // no DOM, or a stubbed canvas (test doubles, headless shims) without text measurement
  if (typeof context?.measureText !== `function`) return fallback

  if (context_fonts.get(context) !== font_css) {
    // an unparsable shorthand (`var()`, `inherit` family) keeps the old font: reset size first
    context.font = `${font.font_size}px ${DEFAULT_FONT_SPEC.font_family}`
    context.font = font_css
    context_fonts.set(context, font_css)
  }
  const measured = context.measureText(text)
  const width = finite_metric(measured.width, fallback.width)
  const ascent = finite_metric(
    measured.fontBoundingBoxAscent,
    finite_metric(measured.actualBoundingBoxAscent, fallback.ascent),
  )
  const descent = finite_metric(
    measured.fontBoundingBoxDescent,
    finite_metric(measured.actualBoundingBoxDescent, fallback.descent),
  )
  return {
    text,
    width,
    ascent,
    descent,
    height: ascent + descent,
    // ink may sit wholly below or above the baseline (`_`, `°`): negative extents are real
    ink_ascent: measured.actualBoundingBoxAscent ?? ascent,
    ink_descent: measured.actualBoundingBoxDescent ?? descent,
    source: `canvas`,
  }
}

// Normalising a spec and joining its canvas shorthand costs more than the cache lookup it
// guards, and tick wrapping measures hundreds of substrings against one stable font object.
const css_by_font_spec = new WeakMap<Readonly<FontSpec>, string>()
const canonical_font_css = (font: Readonly<FontSpec>): string => {
  let font_css = css_by_font_spec.get(font)
  if (font_css === undefined) {
    font_css = font_spec_to_css(font)
    css_by_font_spec.set(font, font_css)
  }
  return font_css
}

// User-perceived characters, so cutting a string never splits an emoji or a
// combining mark.
const grapheme_segmenter = new Intl.Segmenter(`en`, { granularity: `grapheme` })
export const graphemes = (text: string): string[] =>
  Array.from(grapheme_segmenter.segment(text), ({ segment }) => segment)

// Cache each line under its canonical canvas font. Multiline blocks therefore reuse repeated
// lines and fonts while still applying their own line-height.
export function measure_text_line(text: string, font: Readonly<FontSpec>): TextLineMetrics {
  const font_css = canonical_font_css(font)
  const cached = line_metrics_by_font[font_css]?.[text]
  if (cached) return cached
  // Panning a numeric axis mints new labels forever, so the cache needs a ceiling.
  if (cached_line_count >= MAX_CACHED_LINES) clear_text_metrics_cache()
  // Normalising is only needed to build fallback metrics, which a hit never reaches.
  const metrics = uncached_line_metrics(text, normalize_font_spec(font), font_css)
  ;(line_metrics_by_font[font_css] ??= Object.create(null))[text] = metrics
  cached_line_count += 1
  return metrics
}

const split_overlong_word = (
  word: string,
  available_width: number,
  font: Readonly<FontSpec>,
  measure: TextWidthMeasure,
): string[] => {
  if (measure(word, font).width <= available_width) return [word]

  const chunks: string[] = []
  let chunk = ``
  // By grapheme, so a break never strands a combining mark or splits an emoji sequence
  for (const character of graphemes(word)) {
    const candidate = `${chunk}${character}`
    if (chunk && measure(candidate, font).width > available_width) {
      chunks.push(chunk)
      chunk = character
    } else chunk = candidate
  }
  if (chunk) chunks.push(chunk)
  return chunks
}

// Whitespace a line may wrap at: no-break spaces stay within words
export const BREAKABLE_SPACE_RE = /[^\S\u00A0\u202F]/u

// Greedily wrap one paragraph at word boundaries, splitting only words wider than the line.
// Callers choose whether an empty paragraph contributes a blank line.
export function wrap_text_paragraph(
  paragraph: string,
  available_width: number,
  font: Readonly<FontSpec>,
  measure: TextWidthMeasure = measure_text_line,
  preserve_empty_line = false,
): string[] {
  const trimmed = paragraph.trim()
  if (!trimmed) return preserve_empty_line ? [``] : []
  const words = trimmed.split(BREAKABLE_SPACE_RE).filter(Boolean)
  if (available_width <= 0) return [words.join(` `)]

  const lines: string[] = []
  let line = ``
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word
    if (measure(candidate, font).width <= available_width) {
      line = candidate
      continue
    }
    if (line) lines.push(line)
    const chunks = split_overlong_word(word, available_width, font, measure)
    lines.push(...chunks.slice(0, -1))
    line = chunks.at(-1) ?? ``
  }
  if (line) lines.push(line)
  return lines
}

// Clear cached browser and fallback measurements. The returned monotonic revision can be
// copied into Svelte state so derived layout reruns without this pure module owning observers.
export function clear_text_metrics_cache(): number {
  line_metrics_by_font = Object.create(null)
  cached_line_count = 0
  measurement_canvas = null
  metrics_revision += 1
  return metrics_revision
}

export const get_text_metrics_revision = (): number => metrics_revision

// Every axis and plot title asks for invalidation independently, so without memoizing per
// `ready` promise a page of N plots clears the cache N times, each clear re-running every
// dependent layout.
const invalidation_by_readiness = new WeakMap<object, Promise<number>>()

// One-shot font readiness hook for browser hosts. Await the returned revision and assign it to
// reactive state; no FontFaceSet event listener or other long-lived observer is retained here.
export function invalidate_text_metrics_after_fonts_ready(
  font_readiness: FontReadiness | undefined = typeof document === `undefined`
    ? undefined
    : document.fonts,
): Promise<number> {
  const ready = font_readiness?.ready
  if (!ready) return Promise.resolve(metrics_revision)
  const shared = invalidation_by_readiness.get(ready)
  if (shared) return shared
  const pending = Promise.resolve(ready).then(() => clear_text_metrics_cache())
  invalidation_by_readiness.set(ready, pending)
  // A cached rejection would be replayed to every later caller, so evict and let them retry
  pending.catch(() => invalidation_by_readiness.delete(ready))
  return pending
}

// Component-side hook: calls `on_ready` with the new metrics revision once web fonts land,
// unless the returned cleanup ran first (return it from onMount/$effect). Fonts that never
// resolve keep the fallback measurements, which is fine. `font_readiness` as above.
export function on_fonts_ready(
  on_ready: (revision: number) => void,
  font_readiness?: FontReadiness,
): () => void {
  let active = true
  void invalidate_text_metrics_after_fonts_ready(font_readiness).then(
    (revision) => active && on_ready(revision),
    () => {},
  )
  return () => (active = false)
}
