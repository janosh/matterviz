// Treemap label fitting: structured multiline label blocks measured once per node
// (text metrics are zoom-independent) and placed per frame with pure arithmetic.

import type { Rect } from '#lib/plot/core/layout.ts'
import {
  BREAKABLE_SPACE_RE,
  type FontSpec,
  measure_text_line,
} from '#lib/plot/core/text-metrics.ts'
import type { TreemapArc } from '#lib/plot/treemap/treemap.ts'
import type { ClassValue } from 'svelte/elements'

export type TreemapLabelFit = `hide` | `shrink` | `clip`
// A number includes that many levels, counting from the original root.
export type TreemapLabelMode = `never` | `always` | `auto` | number
// center (default): labels centered in leaf cells; top-left: anchored at the cell's
// top-left corner (rotated ones read upward from the bottom-left), like file-size maps
export type TreemapLabelAlign = `center` | `top-left`

export interface TreemapLabelLine {
  text: string
  // CSS hook for targeting lines. Must NOT change text metrics (font-size,
  // font-family, font-weight, letter-spacing): fitting measures only the base
  // font plus font_scale/font_weight below, so metric-altering classes cause
  // mis-fit and overflow.
  class?: ClassValue
  font_scale?: number // per-line multiplier on the fitted base font size
  font_weight?: string | number
  opacity?: number
  fill?: string
}

type TreemapLabelContent = string | TreemapLabelLine | null | undefined

export type TreemapLabelFormatter<
  Metadata extends Record<string, unknown> = Record<string, unknown>,
> = (arc: TreemapArc<Metadata>) => TreemapLabelContent | readonly TreemapLabelContent[]

// Dimensions at the largest render size. Fitting during zoom uses only arithmetic.
export interface TreemapLabelBlock {
  lines: readonly TreemapLabelLine[]
  font_size: number
  width: number
  height: number
  line_height: number
}

export interface TreemapLabelPlacement {
  x: number
  lines: (TreemapLabelLine & { y: number; font_scale: number })[]
  font_size: number
  header: boolean
  start: boolean // text-anchor start (headers and top-left labels) instead of middle
  transform?: string
}

// Required details may shrink the name. Optional ones only fill spare space.
export function label_details(
  depth: number,
  metric: string | null,
  metric_labels: TreemapLabelMode,
  value: string,
  value_labels: TreemapLabelMode,
) {
  const required: string[] = []
  const all: string[] = []
  for (const [mode, text] of [
    [metric_labels, metric],
    [value_labels, value],
  ] as const) {
    if (!text || mode === `never` || (typeof mode === `number` && depth > mode)) continue
    all.push(text)
    if (mode !== `auto`) required.push(text)
  }
  return {
    required: detail_lines(required),
    optional: all.length > required.length ? detail_lines(all, !required.length) : [],
  }
}

const DETAIL_SCALE = 2 / 3
const MIN_DETAIL_SIZE = 6

// A compact second line first, then separate lines in narrow cells. When both
// details are optional, prefer the color metric if only one fits.
function detail_lines(texts: string[], allow_single = false): TreemapLabelLine[][] {
  const line = (text: string) => ({
    text,
    class: `label-detail`,
    font_scale: DETAIL_SCALE,
    font_weight: 300,
  })
  if (!texts.length) return []
  const options = [[line(texts.join(` · `))]]
  if (texts.length > 1) {
    const separate = texts.map(line)
    options.push(separate)
    if (allow_single) options.push(...separate.map((detail) => [detail]))
  }
  return options
}

const LINE_HEIGHT = 1.1
const MIN_FONT_SIZE = 0.5
const MIN_FONT_SCALE = 0.05
// Coerce a user-provided font size to a usable px value (0.5px floor guards
// against zero/negative sizes; non-finite input falls back)
export const safe_font_size = (font_size: number, fallback: number): number =>
  Number.isFinite(font_size) ? Math.max(MIN_FONT_SIZE, font_size) : fallback

export function normalize_treemap_label_lines(
  content: ReturnType<TreemapLabelFormatter>,
): TreemapLabelLine[] {
  if (content == null) return []
  const lines = Array.isArray(content) ? content : [content]
  return lines.flatMap((line) => {
    const normalized = typeof line === `string` ? { text: line } : line
    return normalized?.text ? [{ ...normalized }] : []
  })
}

// Keep separators visible in identifiers, including leading and trailing underscores
// in names like __init__. Only break between words.
export const wrap_label_words = (name: string): TreemapLabelLine[] =>
  name
    .replaceAll(/(?<=[\p{L}\d][_-])(?=[\p{L}\d])/gu, ` `)
    .split(BREAKABLE_SPACE_RE)
    .filter(Boolean)
    .map((text) => ({ text }))

// Top-left label candidates, richest first: the name with its label+... suffix (e.g. the
// value) on a smaller, dimmer line below, then with the name wrapped after underscores,
// then the name alone (unwrapped, wrapped). `variants` is the node's fit chain
// (`name suffix`, name, short) from hierarchy-chart's node_label_variants.
export function corner_label_lines(
  variants: readonly { text: string }[],
): TreemapLabelLine[][] {
  const [first, second] = variants
  if (!first?.text) return []
  const name = second && first.text.startsWith(`${second.text} `) ? second.text : first.text
  const has_suffix = name !== first.text
  const wrapped = wrap_label_words(name)
  const names = [[{ text: name }]]
  if (wrapped.length > 1) names.push(wrapped)
  const suffix = { text: first.text.slice(name.length + 1), font_scale: 0.9, opacity: 0.75 }
  return [...(has_suffix ? names.map((lines) => [...lines, suffix]) : []), ...names]
}

const line_scale = (line: TreemapLabelLine): number =>
  Number.isFinite(line.font_scale) ? Math.max(MIN_FONT_SCALE, line.font_scale ?? 1) : 1

// Small optical sizes can be wider per em. Measure at the smallest allowed size
// and scale up to the ceiling so shrinking doesn't underestimate their width.
export function measure_treemap_label_block(
  lines: readonly TreemapLabelLine[],
  font_size: number,
  font: Readonly<FontSpec>,
  min_font_size = font_size,
): TreemapLabelBlock {
  const reference = Math.min(font_size, safe_font_size(min_font_size, MIN_FONT_SIZE))
  let width = 0
  let line_height = LINE_HEIGHT
  let total_scale = 0
  for (const line of lines) {
    const scale = line_scale(line)
    const line_font_size = reference * scale
    const line_font: FontSpec = {
      ...font,
      font_size: line_font_size,
      font_weight: line.font_weight == null ? font.font_weight : `${line.font_weight}`,
    }
    const metrics = measure_text_line(line.text, line_font)
    width = Math.max(width, metrics.width * (font_size / reference))
    line_height = Math.max(line_height, metrics.height / line_font_size)
    total_scale += scale
  }
  return {
    lines,
    font_size,
    width,
    height: total_scale * font_size * line_height,
    line_height,
  }
}

// Measure once per cell at the smallest readable size, independent of how
// many wrapped variants the name has or how large it gets during zoom.
export const measure_auto_details = (
  options: TreemapLabelLine[][],
  font: Readonly<FontSpec>,
) =>
  options.map((lines) =>
    measure_treemap_label_block(lines, MIN_DETAIL_SIZE / DETAIL_SCALE, font),
  )

export function place_treemap_label({
  rect,
  block,
  name = block,
  optional,
  header,
  fit,
  min_font_size,
  header_height,
  margin,
  align = `center`,
}: {
  rect: Rect
  block: TreemapLabelBlock
  name?: TreemapLabelBlock // before any required details
  optional?: readonly TreemapLabelBlock[] // detail rows only, richest first
  header: boolean // label the branch's header strip instead of the cell center
  fit: TreemapLabelFit
  align?: TreemapLabelAlign
  min_font_size: number // px floor for shrink mode
  header_height: number // header strip height (treemap.ts' header_strip)
  margin: number // px clearance between label text and cell edges
}): TreemapLabelPlacement | null {
  if (block.lines.length === 0) return null
  const max_font_size = block.font_size
  const safe_min_font_size = Math.min(
    max_font_size,
    safe_font_size(min_font_size, MIN_FONT_SIZE),
  )
  const strip_height = Math.min(rect.height, header_height)
  const available_width = Math.max(0, rect.width - 2 * margin)
  const label_height = header ? strip_height : rect.height
  const available_height = Math.max(0, label_height - 2 * (header ? 2 : margin))
  // Single guard for all degenerate geometry (zero/negative/NaN rects, missing
  // header strips, margin-swallowed slivers): negated > 0 so NaN also bails
  // instead of emitting NaN SVG coordinates, same idiom as tile_rects.
  if (!(available_width > 0) || !(available_height > 0)) return null
  const fit_ratio = (block_width: number, block_height: number): number =>
    block_width > 0 && block_height > 0
      ? Math.min(1, available_width / block_width, available_height / block_height)
      : 0
  const horizontal_ratio = fit_ratio(block.width, block.height)
  // rotated 90°: the block's width runs along the cell's height (swapped args)
  const vertical_ratio = header ? 0 : fit_ratio(block.height, block.width)
  const rotated = vertical_ratio > horizontal_ratio
  const best_ratio = Math.max(horizontal_ratio, vertical_ratio)

  if (fit === `hide` && best_ratio < 1) return null
  const font_size = fit === `shrink` ? max_font_size * best_ratio : max_font_size
  if (font_size < safe_min_font_size) return null
  let block_height = block.height * (font_size / max_font_size)
  let lines = block.lines
  let spacing = block.line_height
  const top_left = align === `top-left` && !header
  // Fit only the numbers into the space left by the name. Centered stacks
  // can use the same 2px vertical clearance as headers on both sides.
  if (optional?.length && (fit !== `clip` || best_ratio >= 1)) {
    const width = rotated ? available_height : available_width
    const height = (rotated ? rect.width : label_height) - 2 * (top_left ? margin : 2)
    const target_size = font_size * DETAIL_SCALE
    const min_detail = Math.max(MIN_DETAIL_SIZE, target_size * DETAIL_SCALE)
    for (const detail of optional) {
      const line_height = Math.max(name.line_height, detail.line_height)
      const name_height =
        name.height * (font_size / max_font_size) * (line_height / name.line_height)
      const size = Math.min(
        target_size,
        (width * MIN_DETAIL_SIZE) / detail.width,
        (height - name_height) / (line_height * detail.lines.length),
      )
      if (size < min_detail) continue
      spacing = line_height
      block_height = name_height + size * spacing * detail.lines.length
      lines = [
        ...name.lines,
        ...detail.lines.map((line) => ({ ...line, font_scale: size / font_size })),
      ]
      break
    }
  }
  const center_x = rect.x + rect.width / 2
  const center_y = rect.y + label_height / 2
  // top-left: lines start at the corner; rotated ones at the bottom-left corner, where
  // rotate(-90) turns the line stacking direction (down) into rightward
  const pivot_x = rect.x + margin
  const pivot_y = rotated ? rect.y + rect.height - margin : rect.y + margin
  const coord_x = header || top_left ? pivot_x : center_x
  let line_top = top_left ? pivot_y : center_y - block_height / 2
  const placed_lines = lines.map((line) => {
    const font_scale = line_scale(line)
    const line_height = font_size * font_scale * spacing
    line_top += line_height / 2
    const coord_y = line_top
    line_top += line_height / 2
    return { ...line, font_scale, y: coord_y }
  })

  const [rotate_x, rotate_y] = top_left ? [pivot_x, pivot_y] : [center_x, center_y]
  return {
    x: coord_x,
    lines: placed_lines,
    font_size,
    header,
    start: header || top_left,
    ...(rotated ? { transform: `rotate(-90, ${rotate_x}, ${rotate_y})` } : {}),
  }
}
