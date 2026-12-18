// Pure helpers shared by Sunburst and Treemap (labels, coloring, dimming, handler payloads,
// breadcrumbs, color-bar layout, keyboard nav), all on compute_sunburst_layout's flat
// pre-order arc arrays, so each chart keeps only its geometry.

import { is_opaque_color, opaque_contrast_color } from '#lib/colors/index.ts'
import { format_value } from '#lib/labels.ts'
import type { Vec2 } from '#lib/math.ts'
import { type ResolvedPattern, resolve_pattern } from '#lib/plot/core/patterns.ts'
import { resolve_color_scale } from '#lib/plot/core/scales.ts'
import type { FontSpec } from '#lib/plot/core/text-metrics.ts'
import {
  DEFAULT_FONT_SPEC,
  graphemes,
  measure_text_line,
  resolve_font_spec,
} from '#lib/plot/core/text-metrics.ts'
import type { ColorScale, ColorScaleConfig, LegendItem } from '#lib/plot/core/types.ts'
import type {
  PositionedArc,
  SunburstLabelText,
  SunburstNodeHandlerProps,
} from '#lib/plot/core/utils/hierarchy-layout.ts'

// === Labels ===

// The semantic node fields label formatting needs (subset of PositionedArc)
interface LabeledNode {
  id: string | number
  label?: string
  label_short?: string
  value: number
  fraction: number
  parent_fraction?: number
}

export const node_display_name = (node: LabeledNode): string => node.label ?? `${node.id}`

// A node's label per label_text mode (plotly textinfo); percent is of the root total
export function node_label_str(
  node: LabeledNode,
  label_text: SunburstLabelText,
  value_format: string,
): string {
  const name = node_display_name(node)
  if (label_text === `label`) return name
  const val = format_value(node.value, value_format)
  if (label_text === `value`) return val
  if (label_text === `label+value`) return `${name} ${val}`
  if (label_text === `label+parent-percent`) {
    return `${name} (${format_value(node.parent_fraction ?? node.fraction, `.0%`)})`
  }
  const pct = format_value(node.fraction, `.1%`)
  if (label_text === `percent`) return pct
  if (label_text === `label+value+percent`) return `${name} ${val} (${pct})`
  return `${name} ${pct}` // label+percent
}

// Base + optional richer/compact variants for fit-aware rendering: compound modes degrade
// to the bare label, then to `label_short` (if any) before the label is hidden.
export function node_label_variants(
  node: LabeledNode,
  label_text: SunburstLabelText,
  value_format: string,
): { text: string; extended?: string; short?: string } {
  const short = node.label_short
  const text = node_label_str(node, label_text, value_format)
  if (!label_text.startsWith(`label+`)) return { text, short }
  return { text: node_display_name(node), extended: text, short }
}

// `text` if it fits `max_width` px, else its longest fitting prefix + ellipsis keeping at
// least `min_chars` (a lone initial shouldn't pose as a name). Null if even that's too wide.
export function ellipsize_to_width(
  text: string,
  max_width: number,
  font: Readonly<FontSpec>,
  min_chars = 2,
): string | null {
  if (measure_text_line(text, font).width <= max_width) return text
  const chars = graphemes(text)
  const width_of = (count: number) =>
    measure_text_line(`${chars.slice(0, count).join(``)}…`, font).width
  if (chars.length <= min_chars || width_of(min_chars) > max_width) return null
  // Binary search the longest fitting prefix: widths grow with the prefix.
  let fits = min_chars
  let too_wide = chars.length
  while (too_wide - fits > 1) {
    const mid = (fits + too_wide) >> 1
    if (width_of(mid) <= max_width) fits = mid
    else too_wide = mid
  }
  return `${chars.slice(0, fits).join(``)}…`
}

// Chart svgs default to 11px labels, not text-metrics' 12px (used before the svg mounts)
const LABEL_FONT_FALLBACK: Readonly<FontSpec> = { ...DEFAULT_FONT_SPEC, font_size: 11 }

// The font node labels actually render in, for canvas-measured label fitting
export const resolve_label_font = (svg_element: SVGSVGElement | null): FontSpec =>
  resolve_font_spec(svg_element, LABEL_FONT_FALLBACK)

export interface HierarchyNodeInfo {
  // Fit-aware label chain, richest first (extended -> label -> label_short); rendering
  // picks the first that fits. Empty when the node has no base label.
  variants: { text: string; width: number }[]
  aria: string
  fill: string // the node's color, also the backdrop of its pattern (label contrast keys off it)
  label_fill: string
  // Hatch/texture tile the node paints with instead of its flat `fill` (undefined: none)
  pattern?: ResolvedPattern
  // Blurred halo behind the label over pattern strokes: tile backdrop, or the page
  label_halo?: string
  clickable?: boolean
}

// Per-node label variants, widths, colors, aria string and clickability. All
// zoom-independent, so computed once per layout/option change, not per tween frame.
export function compute_node_infos<Metadata>(
  arcs: readonly PositionedArc<Metadata>[],
  opts: {
    label_text: SunburstLabelText | null
    value_format: string
    value_unit?: string
    describe_metric?: (arc: PositionedArc<Metadata>) => string
    font: Readonly<FontSpec>
    color_for: (arc: PositionedArc<Metadata>) => string
    pattern_prefix: string // scopes pattern ids to the chart instance
    clickable?: (arc: PositionedArc<Metadata>) => boolean
  },
): HierarchyNodeInfo[] {
  const { label_text, value_format, font, color_for, pattern_prefix, clickable } = opts
  // Black/white label text for opaque fills, translucent ones inherit. Memoized per fill:
  // categorical coloring repeats a few fills across thousands of nodes.
  const contrast_cache = new Map<string, string>()
  const contrast = (fill: string): string => {
    let label_fill = contrast_cache.get(fill)
    if (label_fill === undefined) {
      label_fill = opaque_contrast_color(fill)
      contrast_cache.set(fill, label_fill)
    }
    return label_fill
  }
  return arcs.map((arc) => {
    const { text, extended, short } =
      label_text === null ? { text: `` } : node_label_variants(arc, label_text, value_format)
    const fill = color_for(arc)
    const pattern = arc.pattern && resolve_pattern(arc.pattern, fill, pattern_prefix)
    // Only Sunburst needs the plain width. Treemap measures styled blocks instead.
    const variants = []
    for (const variant of text ? [extended, text, short] : []) {
      if (variant === undefined) continue
      let width: number | undefined
      variants.push({
        text: variant,
        get width() {
          return (width ??= measure_text_line(variant, font).width)
        },
      })
    }
    let aria = `${node_display_name(arc)}: ${format_value(arc.value, value_format)}`
    if (opts.value_unit) aria += ` ${opts.value_unit}`
    if (arc.other_count) aria += ` (${arc.other_count} grouped)`
    if (opts.describe_metric) aria += `, ${opts.describe_metric(arc)}`
    return {
      variants,
      aria,
      fill,
      // Labels sit on the tile backdrop: the node color, or the page in `replace` mode
      label_fill: contrast(pattern?.bg ?? fill),
      pattern,
      label_halo:
        pattern && (is_opaque_color(pattern.bg) ? pattern.bg : `var(--page-bg, white)`),
      ...(clickable ? { clickable: clickable(arc) } : {}),
    }
  })
}

// === Coloring + dimming ===

// Rounding an incomplete measurement to 100% (or a small positive one to 0%)
// would make it indistinguishable from an exact endpoint.
export function format_metric(value: number, format = `.4~g`, change = false): string {
  const text = format_value(value, format)
  if (change) {
    if (value === 0) return `0 pp`
    if (/^[+−-]?0$/.test(text)) return value > 0 ? `>0 pp` : `<0 pp`
    return `${text} pp`
  }
  if (value > 0 && value < 1) {
    if (text === `100%`) return `<100%`
    if (text === `0%`) return `>0%`
  }
  return text
}

// Continuous coloring. Run the accessor once per node and resolve the domain for the bar.
export function compute_metric_colors<Metadata>(
  arcs: readonly PositionedArc<Metadata>[],
  color_values: ((arc: PositionedArc<Metadata>) => number | null) | undefined,
  color_scale: ColorScale,
  missing_color?: string,
): {
  color_scale: ColorScaleConfig & { value_range: Vec2 }
  data_range: Vec2
  values: (number | null)[]
  colors: string[]
} | null {
  if (!color_values) return null
  // Track the extent inline: spreading a large array into Math.min/max overflows the stack
  let min_val = Infinity
  let max_val = -Infinity
  const vals = arcs.map((arc) => {
    const val = arc.depth === 0 ? null : color_values(arc)
    if (val == null || !Number.isFinite(val)) return null
    if (val < min_val) min_val = val
    if (val > max_val) max_val = val
    return val
  })
  if (min_val > max_val) return null // no finite values
  const data_range: Vec2 = [min_val, max_val]
  const { color_fn, color_scale: resolved } = resolve_color_scale(color_scale, data_range)
  return {
    color_scale: resolved,
    data_range,
    values: vals,
    colors: vals.map((val, idx) =>
      val == null ? (missing_color ?? arcs[idx].color) : color_fn(val),
    ),
  }
}

const MUTED_OPACITY = 0.12

// Legend muting (hover uses one overlay per chart so it never invalidates every node)
export function compute_node_dim<Metadata>(
  arcs: readonly PositionedArc<Metadata>[],
  muted_ids: ReadonlySet<string | number>,
): (idx: number) => { opacity: number; label_opacity: number | undefined } {
  return (idx) => {
    const arc = arcs[idx]
    const muted = arc.path.length > 0 && muted_ids.has(arc.path[0])
    return {
      opacity: muted ? MUTED_OPACITY : 1,
      // labels dim only when muted, not when hover-inactive (undefined omits the attr)
      label_opacity: muted ? MUTED_OPACITY : undefined,
    }
  }
}

// Toggle one depth-1 category's muted state (legend click)
export function toggle_muted(
  muted_ids: Set<string | number>,
  identifier: string | number | undefined,
): void {
  if (identifier !== undefined && !muted_ids.delete(identifier)) muted_ids.add(identifier)
}

// Legend: one item per depth-1 category; toggling mutes (dims) rather than removes
export function hierarchy_legend_items<Metadata>(
  depth1_arcs: readonly PositionedArc<Metadata>[],
  muted_ids: ReadonlySet<string | number>,
  color_for: (arc: PositionedArc<Metadata>) => string,
): LegendItem[] {
  return depth1_arcs.map((arc, idx) => ({
    series_idx: idx,
    label: node_display_name(arc),
    visible: !muted_ids.has(arc.id),
    display_style: {
      symbol_type: `Square` as const,
      symbol_color: color_for(arc),
      pattern: arc.pattern,
    },
  }))
}

// === Events + navigation ===

// Handler props: the node minus its layout geometry, plus the resolved parent id
export function node_handler_props<Metadata>(
  arcs: readonly PositionedArc<Metadata>[],
  arc: PositionedArc<Metadata>,
  color: string,
): SunburstNodeHandlerProps<Metadata> {
  const { x0: _x0, x1: _x1, y0: _y0, y1: _y1, subtree_end: _end, parent_idx, ...node } = arc
  return {
    ...node,
    type: `node`,
    color,
    parent_id: parent_idx != null ? arcs[parent_idx].id : null,
  }
}

// True while a text selection exists in the chart: the mouseup ending a label selection
// drag also fires a click, which must not zoom or fire on_node_click
export function selection_within(wrapper: HTMLElement | undefined): boolean {
  const selection = globalThis.getSelection?.()
  return Boolean(
    selection &&
    !selection.isCollapsed &&
    selection.anchorNode &&
    wrapper?.contains(selection.anchorNode),
  )
}

// Ancestor chain from the root to the current zoom root (clickable breadcrumb trail)
export function ancestor_chain<Metadata>(
  arcs: readonly PositionedArc<Metadata>[],
  zoom_root: PositionedArc<Metadata> | null,
): PositionedArc<Metadata>[] {
  if (!zoom_root || zoom_root.depth === 0) return []
  const chain: PositionedArc<Metadata>[] = []
  let cur: PositionedArc<Metadata> | null = zoom_root
  while (cur) {
    chain.unshift(cur)
    cur = cur.parent_idx != null ? arcs[cur.parent_idx] : null
  }
  return chain
}

// Structural subset shared by every hierarchy chart's pre-order node representation.
type PreorderNode = Pick<PositionedArc, `node_idx` | `subtree_end` | `parent_idx` | `depth`>

// Arrow-key navigation over pre-order nodes: Left/Right cycle visible siblings (wrapping),
// Down enters the first child, Up returns to the parent (never the depth-0 root). Returns
// the target node_idx, or null for non-arrow keys or no qualifying target.
export function arrow_nav_target(
  nodes: readonly PreorderNode[],
  is_visible: (idx: number) => boolean,
  current_idx: number,
  key: string,
): number | null {
  const current = nodes[current_idx]
  if (!current) return null
  if (key === `ArrowDown`) {
    // pre-order: a branch's first child directly follows it
    const child = nodes[current.node_idx + 1]
    return child && child.parent_idx === current.node_idx && is_visible(child.node_idx)
      ? child.node_idx
      : null
  }
  const parent = current.parent_idx != null ? nodes[current.parent_idx] : null
  if (key === `ArrowUp`) {
    return parent && parent.depth > 0 && is_visible(parent.node_idx) ? parent.node_idx : null
  }
  if (key !== `ArrowRight` && key !== `ArrowLeft`) return null
  // Walk siblings via contiguous pre-order subtree ranges (no sort, no full scan)
  const last = parent?.subtree_end ?? nodes.length - 1
  const siblings: number[] = []
  for (let idx = (parent?.node_idx ?? 0) + 1; idx <= last; idx = nodes[idx].subtree_end + 1) {
    if (is_visible(idx)) siblings.push(idx)
  }
  if (siblings.length < 2) return null
  const current_pos = siblings.indexOf(current.node_idx)
  const step = key === `ArrowRight` ? 1 : -1
  return siblings[(current_pos + step + siblings.length) % siblings.length]
}

// === Color bar layout ===

export const COLOR_BAR_GAP = 8

// Structural subset of ColorBar's props the layout needs, so this stays a pure module.
type ColorBarLayoutProps = {
  orientation?: `horizontal` | `vertical`
  tick_side?: `primary` | `secondary` | `inside`
  tick_labels?: number | unknown[]
}

export type ColorBarSide = `left` | `right`

type ColorBarLayout = {
  side: ColorBarSide
  is_vertical: boolean
  tick_side: `primary` | `secondary` | `inside`
  tick_padding: string
  inner_width: number
  inner_height: number
  plot_left: number
  offset_px: number // inset of a vertical bar from the side it reserves
}

// Cap either reserve at half its axis so a bad measurement can't collapse the chart.
const reserve_space = (size: number, available: number): number =>
  size > 0 ? Math.min(size + 2 * COLOR_BAR_GAP, available / 2) : 0

// Vertical bars sit beside the chart and reserve width; horizontal bars sit below
export function color_bar_layout(opts: {
  color_bar: ColorBarLayoutProps | null
  side: ColorBarSide
  measured: { width: number; height: number }
  avail_width: number
  avail_height: number
  pad: { l: number; r: number }
  tick_space_var: string
}): ColorBarLayout {
  const { color_bar, side, measured, avail_width, avail_height, pad, tick_space_var } = opts
  const is_vertical = color_bar?.orientation === `vertical`
  const tick_side =
    color_bar?.tick_side ?? (is_vertical && side === `left` ? `secondary` : `primary`)
  const has_ticks = Array.isArray(color_bar?.tick_labels)
    ? color_bar.tick_labels.length > 0
    : (color_bar?.tick_labels ?? 4) > 0
  const vertical_reserve = is_vertical ? reserve_space(measured.width, avail_width) : 0
  const horizontal_reserve = is_vertical ? 0 : reserve_space(measured.height, avail_height)
  return {
    side,
    is_vertical,
    tick_side,
    tick_padding:
      !has_ticks || tick_side === `inside`
        ? `0`
        : tick_side === `primary`
          ? `0 var(${tick_space_var}, 5em) 0 0`
          : `0 0 0 var(${tick_space_var}, 5em)`,
    inner_width: avail_width - vertical_reserve,
    inner_height: avail_height - horizontal_reserve,
    plot_left: pad.l + (side === `left` ? vertical_reserve : 0),
    offset_px: (side === `left` ? pad.l : pad.r) + COLOR_BAR_GAP,
  }
}
