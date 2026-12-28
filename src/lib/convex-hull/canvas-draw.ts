// Canvas drawing for ConvexHullCanvas: markers, points, pulse overlay, labels, faces, plus
// the ternary/quaternary strategies (camera, projection, simplex outline, axes).
import { clamp } from 'svelte-widgets/utils'
import { format_num } from 'svelte-widgets/format'
import { add_alpha, HIGHLIGHT, plot_color } from '#lib/colors/index.ts'
import { get_formula_label_segments } from '#lib/composition/formula-markup.ts'
import type { FormulaLabelSegment } from '#lib/composition/formula-markup.ts'
import { count_atoms_in_composition } from '#lib/composition/reduce.ts'
import type { ElementSymbol } from '#lib/element/index.ts'
import { capitalize, type D3SymbolName } from '#lib/labels.ts'
import { symbol_map } from '#lib/plot/core/symbols.ts'
import { array_extent, mean, mean_point, sorted_numbers, to_radians } from '#lib/math.ts'
import type { Vec3 } from '#lib/math.ts'
import { resolve_color_scale, to_color_scale_config } from '#lib/plot/core/scales.ts'
import {
  centered_rect,
  pad_rect,
  rect_within_rect,
  rects_overlap,
} from '#lib/plot/core/layout.ts'
import type { Rect } from '#lib/plot/core/layout.ts'
import type { ColorScale } from '#lib/plot/core/types.ts'
import type { SpatialIndex } from '#lib/plot/core/spatial-index.ts'
import { build_spatial_index, query_topmost } from '#lib/plot/core/spatial-index.ts'
import { DEFAULTS } from '#lib/settings.ts'
import { clamp01, is_finite_number } from '#lib/utils.ts'
import { ticks } from 'd3-array'
import { symbol } from 'd3-shape'
import { TETRAHEDRON_VERTICES, TRIANGLE_VERTICES } from './barycentric-coords.ts'
import {
  entry_is_stable,
  get_composition_label_entries,
  get_entry_label,
  same_entry,
} from './helpers.ts'
import type {
  ConvexHullEntry,
  HighlightStyle,
  HullFaceColorMode,
  HullOverlay,
  MarkerSymbol,
} from './types.ts'
import { CONVEX_HULL_STYLE } from './types.ts'

export type Projected = { x: number; y: number; depth: number }
export type ProjectPoint = (coord_x: number, coord_y: number, coord_z: number) => Projected

// Marker radius in CSS px before the container scale (stable points are larger)
const stability_radius = (is_stable: boolean): number => (is_stable ? 6 : 4)
export const point_radius = (entry: ConvexHullEntry): number =>
  stability_radius(entry_is_stable(entry))

// === Markers ===

// D3 symbol name of a marker (`circle` → `Circle`), undefined for unknown marker names
export function marker_d3_name(marker: MarkerSymbol): D3SymbolName | undefined {
  const name = capitalize(marker)
  return name in symbol_map ? (name as D3SymbolName) : undefined
}

// d3-shape SVG path for a marker of given radius (as in ScatterPlot), null for unknown names
export function marker_path_data(radius: number, marker: MarkerSymbol): string | null {
  const d3_name = marker_d3_name(marker)
  const symbol_type = d3_name && symbol_map[d3_name]
  return symbol_type
    ? symbol()
        .type(symbol_type)
        .size(Math.PI * radius * radius)()
    : null
}

// Position-independent outlines cached by shape and size (rotation redraws two per point per
// frame off a handful of distinct sizes)
const marker_path_cache = new Map<string, Path2D>()
const MAX_MARKER_PATH_CACHE = 512

export function create_marker_path(size: number, marker: MarkerSymbol): Path2D {
  const rounded_size = Math.max(0, Number((Number.isFinite(size) ? size : 0).toFixed(3)))
  const key = `${marker}|${rounded_size}`
  const cached = marker_path_cache.get(key)
  if (cached) return cached
  const path_data = marker_path_data(rounded_size, marker)
  const path = new Path2D(path_data ?? undefined)
  if (!path_data) path.arc(0, 0, rounded_size, 0, 2 * Math.PI)
  if (marker_path_cache.size > MAX_MARKER_PATH_CACHE) marker_path_cache.clear()
  marker_path_cache.set(key, path)
  return path
}

// === Points ===

type HullPulse = { time: number; opacity: number }
export type HullPoint = { entry: ConvexHullEntry; projected: Projected }
export type HullPointOpts = {
  scale: number // canvas container scale factor
  shadow_factor: number // scales the depth-based shadow offset (0.1 for 3D, 2 for 4D)
  selected_entry: Pick<ConvexHullEntry, `entry_id`> | null
  is_highlighted: (entry: ConvexHullEntry) => boolean
  get_point_color: (entry: ConvexHullEntry) => string
  highlight_style: Required<HighlightStyle>
}

// Points whose rings animate (same_entry: comparing raw entry_ids marks id-less points)
const is_pulsing = (entry: ConvexHullEntry, opts: HullPointOpts): boolean =>
  same_entry(opts.selected_entry, entry) || opts.is_highlighted(entry)

// A circle at `projected`, filled and/or stroked at the given alphas (unset keeps color's own)
export function draw_ring(
  ctx: CanvasRenderingContext2D,
  { x, y }: Projected,
  radius: number,
  color: string,
  { fill, stroke }: { fill?: number; stroke?: { alpha?: number; width: number } },
): void {
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, 2 * Math.PI)
  if (fill !== undefined) {
    ctx.fillStyle = add_alpha(color, fill)
    ctx.fill()
  }
  if (stroke) {
    ctx.lineWidth = stroke.width
    ctx.strokeStyle = stroke.alpha === undefined ? color : add_alpha(color, stroke.alpha)
    ctx.stroke()
  }
}

function draw_highlight_effect(
  ctx: CanvasRenderingContext2D,
  projected: Projected,
  size: number,
  scale: number,
  pulse_time: number,
  style: Required<HighlightStyle>,
): void {
  const { effect, color, size_multiplier, opacity, pulse_speed } = style
  const hl_size = size * size_multiplier
  if (effect === `pulse`) {
    // Smooth pulsating ring with moderate size and opacity changes
    const pulse_val = 0.5 + 0.5 * Math.sin(pulse_time * pulse_speed)
    const alpha = opacity * (0.5 + 0.5 * pulse_val)
    const radius = hl_size + 0.5 * size * pulse_val
    const width = (1.5 + pulse_val) * scale
    draw_ring(ctx, projected, radius, color, { fill: alpha * 0.3, stroke: { alpha, width } })
  } else if (effect === `glow`) {
    // Soft glow: outer halo plus inner stroked disc
    draw_ring(ctx, projected, hl_size * 1.3, color, { fill: opacity * 0.15 })
    const stroke = { alpha: opacity * 0.8, width: 1.5 * scale }
    draw_ring(ctx, projected, hl_size, color, { fill: opacity * 0.4, stroke })
  } else if (effect === `size` || effect === `both`) {
    draw_ring(ctx, projected, hl_size, color, { stroke: { width: 2 * scale } })
  }
}

type MarkerPaths = { shadow: Path2D; body: Path2D }
// A frame's shadow and marker outlines per marker and stability: all points share two sizes,
// so each point skips create_marker_path's rounding and string key (half the frame at 50k)
function frame_marker_paths(scale: number) {
  const memo = new Map<MarkerSymbol, [MarkerPaths | undefined, MarkerPaths | undefined]>()
  return (marker: MarkerSymbol, is_stable: boolean): MarkerPaths => {
    let by_stability = memo.get(marker)
    if (!by_stability) memo.set(marker, (by_stability = [undefined, undefined]))
    const slot = Number(is_stable)
    const size = stability_radius(is_stable) * scale
    by_stability[slot] ??= {
      shadow: create_marker_path(size * 0.8, marker),
      body: create_marker_path(size, marker),
    }
    return by_stability[slot]
  }
}

// Paint a marker at (x, y): a circle (nearly every point) as an arc in place, any other shape
// from its origin-centred outline. Moving the origin for every marker (save, translate,
// restore) was 60% of a 50k-point frame.
function paint_marker(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  outline: Path2D | undefined,
  stroke = false,
): void {
  if (outline) {
    ctx.save()
    ctx.translate(x, y)
    ctx.fill(outline)
    if (stroke) ctx.stroke(outline)
    ctx.restore()
    return
  }
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, 2 * Math.PI)
  ctx.fill()
  if (stroke) ctx.stroke()
}

// One depth-sorted point: shadow, animated rings (only when `pulse` is given) and marker
function draw_hull_point(
  ctx: CanvasRenderingContext2D,
  { entry, projected }: HullPoint,
  opts: HullPointOpts,
  paths: ReturnType<typeof frame_marker_paths>,
  pulse?: HullPulse,
): void {
  const { scale, shadow_factor, highlight_style, is_highlighted, get_point_color } = opts
  const is_stable = entry_is_stable(entry)
  const entry_highlighted = is_highlighted(entry)
  const size = stability_radius(is_stable) * scale
  // oxlint-disable-next-line typescript/prefer-nullish-coalescing
  const marker = entry.marker || `circle`
  const outlines = marker === `circle` ? undefined : paths(marker, is_stable)

  const shadow_offset = Math.abs(entry.z) * shadow_factor * scale
  ctx.fillStyle = `rgba(0, 0, 0, 0.2)`
  const [shadow_x, shadow_y] = [projected.x + shadow_offset, projected.y + shadow_offset]
  paint_marker(ctx, shadow_x, shadow_y, size * 0.8, outlines?.shadow)

  if (pulse) {
    if (same_entry(opts.selected_entry, entry)) {
      const ring = size * (1.8 + 0.3 * Math.sin(pulse.time * 4))
      const { opacity } = pulse
      const stroke = { alpha: opacity, width: 2 * scale }
      draw_ring(ctx, projected, ring, HIGHLIGHT.select, { fill: opacity * 0.6, stroke })
    }
    if (entry_highlighted) {
      draw_highlight_effect(ctx, projected, size, scale, pulse.time, highlight_style)
    }
  }

  const { effect } = highlight_style
  ctx.fillStyle =
    entry_highlighted && (effect === `color` || effect === `both`)
      ? highlight_style.color
      : get_point_color(entry)
  ctx.strokeStyle = is_stable ? `#ffffff` : `#000000`
  ctx.lineWidth = 0.5 * scale
  paint_marker(ctx, projected.x, projected.y, size, outlines?.body, true)
}

// The depth-sorted points that hold still between animation frames
export function draw_hull_points(
  ctx: CanvasRenderingContext2D,
  sorted_points: HullPoint[],
  opts: HullPointOpts,
): void {
  const paths = frame_marker_paths(opts.scale)
  for (const point of sorted_points) {
    if (is_pulsing(point.entry, opts)) continue // drawn on the pulse overlay instead
    draw_hull_point(ctx, point, opts, paths)
  }
}

// Just the selected/highlighted points on the overlay canvas (a full repaint at pulse rate
// costs ms per frame). Each marker is redrawn over its own ring.
export function draw_pulse_overlay(
  ctx: CanvasRenderingContext2D,
  sorted_points: HullPoint[],
  opts: HullPointOpts,
  pulse: HullPulse,
): void {
  // Device pixels under a DPR-scaled context, so this over-covers — right for a full clear
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  const paths = frame_marker_paths(opts.scale)
  for (const point of sorted_points) {
    if (is_pulsing(point.entry, opts)) draw_hull_point(ctx, point, opts, paths, pulse)
  }
}

type HullPickPoint<Entry> = { entry: Entry; cx: number; cy: number; radius: number }

// Build once per camera/data/size change, in the same order the canvas paints points.
export function build_hull_pick_index<Entry extends ConvexHullEntry>(
  painted_points: readonly { entry: Entry; projected: Projected }[],
  container_scale: number,
): SpatialIndex<HullPickPoint<Entry>> {
  let max_radius = 0
  const points = painted_points.map(({ entry, projected }) => {
    const radius = point_radius(entry) * container_scale + 5
    max_radius = Math.max(max_radius, radius)
    return { entry, cx: projected.x, cy: projected.y, radius }
  })
  return build_spatial_index(points, max_radius)
}

// Exact marker-radius picking with paint-order precedence, limited to nearby cells.
export function find_hull_entry_at_mouse<Entry extends ConvexHullEntry>(
  canvas: HTMLCanvasElement | undefined,
  event: MouseEvent,
  index: SpatialIndex<HullPickPoint<Entry>>,
): Entry | null {
  if (!canvas) return null
  const rect = canvas.getBoundingClientRect()
  const pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top }
  return (
    query_topmost(
      index,
      pointer,
      (point) => Math.hypot(pointer.x - point.cx, pointer.y - point.cy) < point.radius,
    )?.entry ?? null
  )
}

// === Simplex outline ===

// Dashed outline of the composition simplex (edges in data coords), one stroke for all edges
export function draw_dashed_edges(
  ctx: CanvasRenderingContext2D,
  edges: [Vec3, Vec3][],
  project: ProjectPoint,
): void {
  ctx.strokeStyle = CONVEX_HULL_STYLE.structure_line.color
  ctx.lineWidth = CONVEX_HULL_STYLE.structure_line.line_width
  ctx.setLineDash(CONVEX_HULL_STYLE.structure_line.dash)
  ctx.beginPath()
  for (const [start, end] of edges) {
    const [from, target] = [project(...start), project(...end)]
    ctx.moveTo(from.x, from.y)
    ctx.lineTo(target.x, target.y)
  }
  ctx.stroke()
  ctx.setLineDash([]) // every later stroke sets its own strokeStyle
}

// Linked-view overlay: segments under the points (tie-lines end at markers), labelled rings over
export function draw_overlay_segments(
  ctx: CanvasRenderingContext2D,
  segments: HullOverlay[`segments`],
  project: ProjectPoint,
): void {
  ctx.lineWidth = 2
  for (const { from, to, color, dashed } of segments) {
    const [start, end] = [project(from.x, from.y, from.z), project(to.x, to.y, to.z)]
    ctx.strokeStyle = color
    ctx.setLineDash(dashed ? [6, 4] : [])
    ctx.beginPath()
    ctx.moveTo(start.x, start.y)
    ctx.lineTo(end.x, end.y)
    ctx.stroke()
  }
  ctx.setLineDash([])
}

export function draw_overlay_rings(
  ctx: CanvasRenderingContext2D,
  rings: HullOverlay[`rings`],
  project: ProjectPoint,
  scale: number,
): void {
  const radius = 10 * Math.max(scale, 0.6)
  ctx.font = `bold ${Math.round(12 * Math.max(scale, 0.8))}px sans-serif`
  ctx.textAlign = `left`
  ctx.textBaseline = `middle`
  for (const { at, color, label } of rings) {
    const point = project(at.x, at.y, at.z)
    draw_ring(ctx, point, radius, color, { stroke: { width: 2 } })
    ctx.fillStyle = color
    if (label) ctx.fillText(label, point.x + radius + 3, point.y)
  }
}

type CornerLabelOpts = {
  project: ProjectPoint
  elements: ElementSymbol[]
  text_color: string
  font_size: number
  offset: number
  width?: number // canvas CSS px; labels shrink with it and are kept inside when given
  height?: number
  // Energy at the middle of the axis drawn at the leftmost corner, whose label keeps off it
  energy_axis_mid?: number
}

// Element symbols just outside each simplex corner, along the centroid-to-corner direction
export function draw_corner_labels(
  ctx: CanvasRenderingContext2D,
  corners: readonly (readonly number[])[],
  centroid: number[],
  { project, elements, text_color, offset, width, height, ...opts }: CornerLabelOpts,
): void {
  const { energy_axis_mid } = opts
  const tips =
    energy_axis_mid !== undefined
      ? corners.map(([x_val = 0, y_val = 0, z_val = 0]) => project(x_val, y_val, z_val))
      : []
  const axis_idx = tips.findIndex(({ x }) => x === Math.min(...tips.map((tip) => tip.x)))
  const font_size = opts.font_size * clamp(0.55 + (width ?? Infinity) / 1333, 0.75, 1)
  ctx.save()
  ctx.fillStyle = text_color
  ctx.font = `bold ${font_size}px Arial`
  ctx.textAlign = `center`
  ctx.textBaseline = `middle`
  for (const [corner_idx, corner] of corners.entries()) {
    const direction = corner.map((coord, axis) => coord - centroid[axis])
    const length = Math.hypot(...direction) || 1
    const [coord_x = 0, coord_y = 0, coord_z = 0] = corner.map(
      (coord, axis) => coord + (direction[axis] / length) * offset,
    )
    const label = elements[corner_idx]
    let { x: label_x, y: label_y } = project(coord_x, coord_y, coord_z)
    if (energy_axis_mid !== undefined && corner_idx === axis_idx) {
      const { y: tip_y } = tips[corner_idx]
      // the axis mostly runs to negative energies: up the screen when seen from below
      const [x_val = 0, y_val = 0, z_val = 0] = corner
      const axis_goes_up =
        project(x_val, y_val, z_val + (energy_axis_mid > 0 ? 1 : -1)).y < tip_y
      label_y = axis_goes_up
        ? Math.max(label_y, tip_y + font_size)
        : Math.min(label_y, tip_y - font_size)
    }
    // Narrow canvases put corners at the edge, which would cut symbols in half: pull them in
    if (width && height) {
      const half_w = ctx.measureText(label).width / 2
      label_x = clamp(label_x, half_w, width - half_w)
      label_y = clamp(label_y, font_size / 2, height - font_size / 2)
    }
    ctx.fillText(label, label_x, label_y)
  }
  ctx.restore()
}

// === Labels ===

const LABEL_FONT_SIZE = 12
const LABEL_FONT = `${LABEL_FONT_SIZE}px Arial`
const LABEL_SUBSCRIPT_FONT = `${LABEL_FONT_SIZE - 1}px Arial`

// Lowest energy first so the most relevant labels claim space before the crowd
function label_priority_energy(entry: ConvexHullEntry): number {
  for (const value of [
    entry.e_form_per_atom,
    entry.z,
    entry.energy_per_atom,
    entry.energy,
    entry.e_above_hull,
  ]) {
    if (is_finite_number(value)) return value
  }
  return Number.POSITIVE_INFINITY
}

export type LabelOpts = {
  project: ProjectPoint
  elements: ElementSymbol[]
  scale: number
  text_color: string
  width: number
  height: number
  show_stable_labels: boolean
  show_unstable_labels: boolean
  max_hull_dist_show_labels: number
  // Paint only these labels; placement still runs over all `entries` (overlay repaints)
  paint_only?: (entry: ConvexHullEntry) => boolean
}

// Compound labels that pass the label toggles, one per composition, most stable first
function hull_label_entries(
  entries: ConvexHullEntry[],
  { show_stable_labels, show_unstable_labels, max_hull_dist_show_labels }: LabelOpts,
): ConvexHullEntry[] {
  const labelled = get_composition_label_entries(
    entries.filter((entry) => {
      if (entry.is_element) return false
      return entry_is_stable(entry)
        ? show_stable_labels
        : show_unstable_labels && (entry.e_above_hull ?? 0) <= max_hull_dist_show_labels
    }),
  )
  // Hull phases first: a deep E_form above the hull must not take a stable phase's label room
  // oxlint-disable-next-line eslint-plugin-unicorn/no-array-sort -- helper returns a fresh array
  return labelled.sort(
    (entry_1, entry_2) =>
      Number(entry_is_stable(entry_2)) - Number(entry_is_stable(entry_1)) ||
      label_priority_energy(entry_1) - label_priority_energy(entry_2) ||
      (entry_1.e_above_hull ?? 0) - (entry_2.e_above_hull ?? 0),
  )
}

function measure_segments(ctx: CanvasRenderingContext2D, segments: FormulaLabelSegment[]) {
  return segments.reduce((sum, segment) => {
    ctx.font = segment.subscript ? LABEL_SUBSCRIPT_FONT : LABEL_FONT
    return sum + ctx.measureText(segment.text).width
  }, 0)
}

// Labels to place, in priority order, with their formula segments and width (fixed fonts):
// cached per entries array and toggles, so camera frames only redo placement (regrouping and
// re-measuring every label per frame was ~4 ms at 50k entries)
type LabelItem = {
  entry: ConvexHullEntry
  segments: FormulaLabelSegment[]
  text_width: number
}
const label_item_cache = new WeakMap<ConvexHullEntry[], { key: string; items: LabelItem[] }>()
function hull_label_items(
  ctx: CanvasRenderingContext2D,
  entries: ConvexHullEntry[],
  opts: LabelOpts,
): LabelItem[] {
  const key = `${opts.show_stable_labels}|${opts.show_unstable_labels}|${opts.max_hull_dist_show_labels}|${opts.elements}`
  const cached = label_item_cache.get(entries)
  if (cached?.key === key) return cached.items
  const items = hull_label_entries(entries, opts).map((entry) => {
    const segments = get_formula_label_segments(get_entry_label(entry, opts.elements))
    return { entry, segments, text_width: measure_segments(ctx, segments) }
  })
  label_item_cache.set(entries, { key, items })
  return items
}

// Formula labels at the first of 8 placements around each point that neither overlaps an
// earlier label nor leaves the canvas
export function draw_hull_labels(
  ctx: CanvasRenderingContext2D,
  entries: ConvexHullEntry[],
  opts: LabelOpts,
): void {
  const { project, scale, text_color, width, height, paint_only } = opts
  const label_height = LABEL_FONT_SIZE + 2
  const padding = Math.max(1, 2 * scale)
  const canvas_rect: Rect = { x: 0, y: 0, width, height }
  // Placed labels per 64 px cell touched: candidates test only nearby ones (20k: 100 -> 18 ms)
  const cols = Math.floor(width / 64) + 1
  const occupied: Rect[][] = []

  ctx.save()
  ctx.fillStyle = text_color
  ctx.textAlign = `left`
  ctx.textBaseline = `top`
  for (const { entry, segments, text_width } of hull_label_items(ctx, entries, opts)) {
    const projected = project(entry.x, entry.y, entry.z)
    const gap = point_radius(entry) * scale + 4 * scale
    const side = gap + scale + text_width / 2
    const half_height = label_height / 2
    // (center_x, top_y) candidates: below, above, right, left, then the four diagonals
    const candidates = [
      [projected.x, projected.y + gap],
      [projected.x, projected.y - gap - label_height],
      [projected.x + side, projected.y - half_height],
      [projected.x - side, projected.y - half_height],
      [projected.x + side, projected.y + gap],
      [projected.x - side, projected.y + gap],
      [projected.x + side, projected.y - gap - label_height],
      [projected.x - side, projected.y - gap - label_height],
    ]
    const placement = candidates.find(([center_x, top_y]) => {
      const rect = pad_rect(centered_rect(center_x, top_y, text_width, label_height), padding)
      if (!rect_within_rect(rect, canvas_rect)) return false
      const cells: Rect[][] = []
      for (let row = Math.floor(rect.y / 64); row <= (rect.y + rect.height) / 64; row++) {
        for (let col = Math.floor(rect.x / 64); col <= (rect.x + rect.width) / 64; col++)
          cells.push((occupied[row * cols + col] ??= []))
      }
      if (cells.some((cell) => cell.some((taken) => rects_overlap(rect, taken)))) return false
      for (const cell of cells) cell.push(rect)
      return true
    })
    if (!placement || (paint_only && !paint_only(entry))) continue

    let text_x = placement[0] - text_width / 2
    for (const segment of segments) {
      ctx.font = segment.subscript ? LABEL_SUBSCRIPT_FONT : LABEL_FONT
      ctx.fillText(
        segment.text,
        text_x,
        placement[1] + (segment.subscript ? LABEL_FONT_SIZE * 0.28 : 0),
      )
      text_x += ctx.measureText(segment.text).width
    }
  }
  ctx.restore()
}

// === Hull faces ===

// A hull face to draw: vertex entries and mean formation energy. A 4D tetrahedron's 4 faces
// share `facet_idx`, so they get one categorical colour.
export type HullFaceSet = {
  vertices: readonly ConvexHullEntry[]
  e_form: number
  facet_idx: number
}

// A drawable hull face: a face set with its projected points
export type HullFace = HullFaceSet & { projected: Projected[]; depth: number }

// Faces of the lower hull, built once per hull: each triangle facet, or the 4 triangles of a
// tetrahedron. A triangle two tetrahedra share is kept once (with the first one's facet_idx),
// since drawing it twice doubles its opacity.
export function hull_face_sets(
  facet_entries: readonly (readonly ConvexHullEntry[])[],
): HullFaceSet[] {
  const vertex_indices = new Map<ConvexHullEntry, number>()
  const vertex_idx = (vertex: ConvexHullEntry): number => {
    const idx = vertex_indices.get(vertex) ?? vertex_indices.size
    vertex_indices.set(vertex, idx)
    return idx
  }
  const faces = new Map<string, HullFaceSet>()
  for (const [facet_idx, facet] of facet_entries.entries()) {
    for (const vertices of facet.length === 3
      ? [facet]
      : [...facet.keys()].map((skip) => facet.toSpliced(skip, 1))) {
      const key = sorted_numbers(vertices.map(vertex_idx)).join(`,`)
      if (!faces.has(key))
        faces.set(key, { vertices, facet_idx, e_form: face_e_form(vertices) })
    }
  }
  return [...faces.values()]
}

// Drawable faces of the lower hull, back to front; shared vertices are projected once
export function build_hull_faces(
  face_sets: readonly HullFaceSet[],
  project: ProjectPoint,
): HullFace[] {
  const projections = new Map<ConvexHullEntry, Projected>()
  const project_vertex = (vertex: ConvexHullEntry): Projected => {
    const projected = projections.get(vertex) ?? project(vertex.x, vertex.y, vertex.z)
    projections.set(vertex, projected)
    return projected
  }
  return face_sets
    .map((face_set) => {
      const projected = face_set.vertices.map(project_vertex)
      return { ...face_set, projected, depth: mean(projected.map((point) => point.depth)) }
    })
    .toSorted((left, right) => left.depth - right.depth)
}

const face_e_form = (vertices: readonly ConvexHullEntry[]): number =>
  mean(vertices.map((vertex) => vertex.e_form_per_atom ?? 0))

type FaceColorOpts = {
  mode: HullFaceColorMode
  uniform_color: string
  color_scale: ColorScale
  element_colors: Record<string, string>
  elements: ElementSymbol[]
}

// Element with the largest mean fraction over the face's vertices
function dominant_element(
  vertices: readonly ConvexHullEntry[],
  elements: ElementSymbol[],
): ElementSymbol {
  const totals = elements.map(() => 0)
  for (const { composition } of vertices) {
    const atoms = count_atoms_in_composition(composition)
    for (const [idx, element] of elements.entries())
      totals[idx] += (composition[element] ?? 0) / atoms
  }
  return elements[totals.indexOf(Math.max(...totals))]
}

// formation_energy face colors (and color bar): the points' scheme over the faces' E_form, at
// least 0.1 eV/atom wide. Not the points' value_range, which spans hull distances (>= 0).
export function face_color_scale(color_scale: ColorScale, e_forms: readonly number[]) {
  const { value_range: _hull_dist_range, ...config } = to_color_scale_config(color_scale)
  const [lower, upper] = array_extent(e_forms)
  return resolve_color_scale(config, [lower, Math.max(upper, lower + 0.1)])
}

// Colour resolver for one frame's faces per hull_face_color_mode
export function face_color_resolver(
  faces: HullFace[],
  opts: FaceColorOpts,
): (face: HullFace) => string {
  const { mode, uniform_color, color_scale, element_colors, elements } = opts
  if (mode === `formation_energy`) {
    const { color_fn } = face_color_scale(
      color_scale,
      faces.map((face) => face.e_form),
    )
    return (face) => color_fn(face.e_form)
  }
  if (mode === `dominant_element`) {
    return (face) => element_colors[dominant_element(face.vertices, elements)] ?? `#888888`
  }
  if (mode === `facet_index`) return (face) => plot_color(face.facet_idx)
  return () => uniform_color
}

// Fill + outline one projected polygon
export function draw_face(
  ctx: CanvasRenderingContext2D,
  projected: Projected[],
  fill: string | CanvasGradient,
  stroke: string,
): void {
  ctx.beginPath()
  ctx.moveTo(projected[0].x, projected[0].y)
  for (const point of projected.slice(1)) ctx.lineTo(point.x, point.y)
  ctx.closePath()
  ctx.fillStyle = fill
  ctx.fill()
  ctx.strokeStyle = stroke
  ctx.lineWidth = 1
  ctx.stroke()
}

export type HullFaceOpts = FaceColorOpts & {
  opacity: number
  e_form_min: number // most negative formation energy, the fully opaque end of uniform mode
  gradient: boolean // uniform mode: per-vertex opacity gradient, else one mean opacity per face
  stroke_alpha: (fill_alpha: number) => number
}

// Lower-hull faces, back to front: uniform mode fades them with E_form, others use fixed alpha
export function draw_hull_faces(
  ctx: CanvasRenderingContext2D,
  faces: HullFace[],
  opts: HullFaceOpts,
): void {
  const { mode, opacity, e_form_min, gradient, stroke_alpha } = opts
  const face_color = face_color_resolver(faces, opts)
  // Fraction of the funnel depth, mapped onto the face opacity
  const norm_alpha = (e_form: number): number =>
    clamp01(e_form / Math.min(e_form_min, -1e-6)) * opacity
  for (const face of faces) {
    const color = face_color(face)
    if (mode !== `uniform` || !gradient) {
      const alpha = mode === `uniform` ? norm_alpha(face.e_form) : opacity
      draw_face(
        ctx,
        face.projected,
        add_alpha(color, alpha),
        add_alpha(color, stroke_alpha(alpha)),
      )
      continue
    }
    // Screen-space linear gradient solving a*x + b*y + c = alpha at the three projected vertices
    const [point_1, point_2, point_3] = face.projected
    const alphas = face.vertices.map((vertex) => norm_alpha(vertex.e_form_per_atom ?? 0))
    const [value_a_1, value_a_2, value_a_3] = alphas
    const det =
      point_1.x * (point_2.y - point_3.y) +
      point_2.x * (point_3.y - point_1.y) +
      point_3.x * (point_1.y - point_2.y)
    const coef_a =
      (value_a_1 * (point_2.y - point_3.y) +
        value_a_2 * (point_3.y - point_1.y) +
        value_a_3 * (point_1.y - point_2.y)) /
      det
    const coef_b =
      (value_a_1 * (point_3.x - point_2.x) +
        value_a_2 * (point_1.x - point_3.x) +
        value_a_3 * (point_2.x - point_1.x)) /
      det
    const mag = Math.hypot(coef_a, coef_b)
    const [alpha_min, alpha_max] = array_extent(alphas)
    const alpha_mean = mean(alphas)
    let fill: string | CanvasGradient = add_alpha(color, alpha_mean)
    if (Math.abs(det) > 1e-9 && mag > 1e-9) {
      const [dir_x, dir_y] = [coef_a / mag, coef_b / mag]
      const center_x = (point_1.x + point_2.x + point_3.x) / 3
      const center_y = (point_1.y + point_2.y + point_3.y) / 3
      const [s_min, s_max] = [(alpha_min - alpha_mean) / mag, (alpha_max - alpha_mean) / mag]
      const grad = ctx.createLinearGradient(
        center_x + dir_x * s_min,
        center_y + dir_y * s_min,
        center_x + dir_x * s_max,
        center_y + dir_y * s_max,
      )
      grad.addColorStop(0, add_alpha(color, alpha_min))
      grad.addColorStop(1, add_alpha(color, alpha_max))
      fill = grad
    }
    draw_face(ctx, face.projected, fill, add_alpha(color, stroke_alpha(alpha_max)))
  }
}

// === Dimension strategies ===

// Zoom + pan are shared; the rotation angles are the strategy's
export type HullCamera = { zoom: number; center_x: number; center_y: number }
type TernaryCamera = HullCamera & { elevation: number; azimuth: number } // degrees
type QuaternaryCamera = HullCamera & { rotation_x: number; rotation_y: number } // radians

// Depth range of an E_form extent: ternary depth axis scales it by `z_scale` about `center`,
// uniform-mode faces fade towards `min`
export type EnergyRange = { min: number; max: number; center: number; z_scale: number }

// Per-frame view the strategies draw against
type HullView = {
  project: ProjectPoint
  energy_range: EnergyRange
  text_color: string
  font_size: number
  scale: number // canvas container scale factor
}

// What differs between ternary (prism with energy axis) and quaternary (tetrahedron) hull
// canvases. Method syntax on purpose: bivariant parameters let a concrete-camera strategy sit
// in a HullCanvasStrategy<HullCamera> record.
export interface HullCanvasStrategy<Camera extends HullCamera = HullCamera> {
  corners: readonly (readonly number[])[]
  camera_default: Camera // initial view, restored by reset_camera
  wheel_clamp: [min: number, max: number] // zoom clamp range
  shadow_factor: number // scales the depth-based point shadow offset
  corner_labels: { font_size: number; offset: number }
  // Uniform-mode faces: a per-vertex opacity gradient down the 3D funnel, or one mean opacity
  // per face for the many thin 4D faces
  face_gradient: boolean
  face_stroke_alpha(fill_alpha: number): number
  // Plain or ⌘/Ctrl drag rotates the view (shift-drag pans)
  rotate(camera: Camera, delta_x: number, delta_y: number): void
  // Canvas point → fractions of the simplex corners under it, null outside the simplex. Only
  // the ternary view has one: a tetrahedron's screen point is a line through it, no single point.
  composition_at?(project: ProjectPoint, pointer: { x: number; y: number }): number[] | null
  // Data coords → view coords [x, y, depth] about the simplex centroid, before the screen
  // transform. Built once per camera change so points skip re-deriving the rotation.
  rotation(camera: Camera, energy_range: EnergyRange): (...point: Vec3) => Vec3
  // Dashed simplex outline, edges in data coords
  outline_edges(energy_range: EnergyRange): [Vec3, Vec3][]
  // Axes drawn over the faces (none in 4D)
  // Returns whether this view shows an energy axis
  draw_axes?(ctx: CanvasRenderingContext2D, camera: Camera, view: HullView): number | undefined
  // Keyboard actions beyond the shared ones
  actions?(camera: Camera, view_scale: number): Record<string, () => void>
  // Orientation gizmo ↔ camera angles (3D only)
  gizmo?: {
    to_three(camera: Camera): { position: Vec3; up: Vec3 }
    from_three(camera: Camera, position: Vec3, view_scale: number): void
  }
}

// E_form axis on the triangle vertex currently projecting leftmost: ticks plus a rotated
// "E_form (eV/atom)" label
function draw_energy_axis(
  ctx: CanvasRenderingContext2D,
  { project, energy_range, text_color, font_size, scale }: HullView,
): number | undefined {
  const { min: e_min, max: e_max, center: e_mid } = energy_range
  if (Math.abs(e_max - e_min) < 1e-6) return undefined
  const projected_vertices = TRIANGLE_VERTICES.map(([vector_x, vector_y]) =>
    project(vector_x, vector_y, e_mid),
  )
  const leftmost_idx = projected_vertices.reduce(
    (min_idx, proj, idx) => (proj.x < projected_vertices[min_idx].x ? idx : min_idx),
    0,
  )
  const [axis_x, axis_y] = TRIANGLE_VERTICES[leftmost_idx]
  const tick_len = 6 * scale

  ctx.save()
  ctx.fillStyle = text_color
  ctx.textAlign = `right`
  ctx.textBaseline = `middle`
  ctx.strokeStyle = CONVEX_HULL_STYLE.structure_line.color
  ctx.font = `${font_size}px Arial`
  let tick_width = 0
  for (const tick of ticks(e_min, e_max, 5)) {
    const { x: coord_x, y: coord_y } = project(axis_x, axis_y, tick)
    const tick_label = format_num(tick, `.2~`)
    tick_width = Math.max(tick_width, ctx.measureText(tick_label).width)
    ctx.beginPath()
    ctx.moveTo(coord_x - tick_len, coord_y)
    ctx.lineTo(coord_x, coord_y)
    ctx.stroke()
    ctx.fillText(tick_label, coord_x - tick_len - 4, coord_y)
  }

  const { x: label_x, y: label_y } = project(axis_x, axis_y, e_mid)
  const sub_font_size = Math.round(font_size * 0.75)
  // past the tick labels, whose font shrinks less than the hull on a phone
  const title_offset = Math.max(50 * scale, tick_len + 4 + tick_width + font_size)
  ctx.translate(Math.max(font_size, label_x - title_offset), label_y)
  ctx.rotate(-Math.PI / 2)
  ctx.textAlign = `left`
  // Measure widths in each font, then draw — ordered to minimize font switches
  ctx.font = `bold ${font_size}px Arial`
  const e_width = ctx.measureText(`E`).width
  const suffix_width = ctx.measureText(` (eV/atom)`).width
  ctx.font = `${sub_font_size}px Arial`
  const form_width = ctx.measureText(`form`).width
  const offset = -(e_width + form_width + suffix_width) / 2
  ctx.fillText(`form`, offset + e_width, font_size * 0.3)
  ctx.font = `bold ${font_size}px Arial`
  ctx.fillText(`E`, offset, 0)
  ctx.fillText(` (eV/atom)`, offset + e_width + form_width, 0)
  ctx.restore()
  return e_mid
}

const GIZMO_CAM_DIST = 5
const MIN_ELEV_FOR_ENERGY_AXIS = 5 // degrees — below this the axis ticks collapse to a point
const TRIANGLE_CENTROID = mean_point(TRIANGLE_VERTICES)
const TETRAHEDRON_CENTROID = mean_point(TETRAHEDRON_VERTICES)

// Center the camera on the triangle's visual center: the bbox center sits sqrt(3)/12 above the
// centroid (rotation center), scaled by cos(elevation) so it only applies near top-down.
function center_ternary_camera(camera: TernaryCamera, view_scale: number): void {
  camera.center_x = 0
  camera.center_y = (Math.sqrt(3) / 12) * view_scale * Math.cos(to_radians(camera.elevation))
}

const ternary_defaults = DEFAULTS.convex_hull.ternary
const TERNARY_HULL_STRATEGY: HullCanvasStrategy<TernaryCamera> = {
  corners: TRIANGLE_VERTICES,
  camera_default: {
    elevation: ternary_defaults.camera_elevation,
    azimuth: ternary_defaults.camera_azimuth,
    zoom: ternary_defaults.camera_zoom,
    center_x: 0,
    center_y: -50, // Shift up to better show the formation energy funnel
  },
  wheel_clamp: [0.5, 10],
  shadow_factor: 0.1,
  corner_labels: { font_size: 16, offset: 0.05 },
  face_gradient: true,
  face_stroke_alpha: (fill_alpha) => Math.min(0.6, fill_alpha * 3),
  rotate(camera, delta_x, delta_y) {
    camera.azimuth += delta_x * 0.3 // drag right rotates clockwise around z
    camera.elevation -= delta_y * 0.3 // drag down tilts the view down
  },
  // The projection is affine, so the pointer's barycentric weights against the projected
  // E_form = 0 triangle are the composition there. Null outside it or when seen edge-on. That is
  // the composition on the E = 0 plane under the cursor, so on a tilted view it shifts with
  // parallax from the hull points drawn above or below that plane.
  composition_at(project, pointer) {
    const [corner_a, corner_b, corner_c] = TRIANGLE_VERTICES.map(([coord_x, coord_y]) =>
      project(coord_x, coord_y, 0),
    )
    const edge_a = [corner_a.x - corner_c.x, corner_a.y - corner_c.y]
    const edge_b = [corner_b.x - corner_c.x, corner_b.y - corner_c.y]
    const offset = [pointer.x - corner_c.x, pointer.y - corner_c.y]
    const det = edge_a[0] * edge_b[1] - edge_b[0] * edge_a[1]
    if (Math.abs(det) < 1e-6 * (Math.hypot(...edge_a) * Math.hypot(...edge_b))) return null
    const weight_a = (offset[0] * edge_b[1] - edge_b[0] * offset[1]) / det
    const weight_b = (edge_a[0] * offset[1] - offset[0] * edge_a[1]) / det
    const weights = [weight_a, weight_b, 1 - weight_a - weight_b]
    return weights.every((weight) => weight >= 0) ? weights : null
  },
  // Rz(azimuth) then Rx(-elevation) about the centroid, energy scaled into the view
  rotation(camera, { center: e_ctr, z_scale }) {
    const [elev, azim] = [to_radians(camera.elevation), to_radians(camera.azimuth)]
    const [cos_az, sin_az] = [Math.cos(azim), Math.sin(azim)]
    const [cos_el, sin_el] = [Math.cos(-elev), Math.sin(-elev)]
    return (coord_x, coord_y, coord_z) => {
      const [delta_x, delta_y, delta_z] = [
        coord_x - TRIANGLE_CENTROID[0],
        coord_y - TRIANGLE_CENTROID[1],
        (coord_z - e_ctr) * z_scale,
      ]
      const [coord_x_1, coord_y_1] = [
        delta_x * cos_az - delta_y * sin_az,
        delta_x * sin_az + delta_y * cos_az,
      ]
      return [
        coord_x_1,
        coord_y_1 * cos_el - delta_z * sin_el,
        coord_y_1 * sin_el + delta_z * cos_el,
      ]
    }
  },
  // Dashed prism: triangles at E_form = 0 and at the lowest E_form, joined at the corners
  outline_edges: ({ min: e_form_min }) =>
    TRIANGLE_VERTICES.flatMap(([corner_x, corner_y], idx): [Vec3, Vec3][] => {
      const [next_x, next_y] = TRIANGLE_VERTICES[(idx + 1) % 3]
      const corner = (z_plane: number): Vec3 => [corner_x, corner_y, z_plane]
      const next = (z_plane: number): Vec3 => [next_x, next_y, z_plane]
      return [
        [corner(0), next(0)],
        [corner(e_form_min), next(e_form_min)],
        [corner(0), corner(e_form_min)],
      ]
    }),
  draw_axes(ctx, camera, view) {
    // Hide the energy axis in near-top-down views where its ticks collapse to a point
    if (Math.abs(camera.elevation) < MIN_ELEV_FOR_ENERGY_AXIS) return undefined
    return draw_energy_axis(ctx, view)
  },
  actions: (camera, view_scale) => ({
    t: () => {
      camera.elevation = 0
      camera.azimuth = 0
      center_ternary_camera(camera, view_scale)
    },
  }),
  gizmo: {
    // elevation/azimuth (degrees) → Three.js camera position + up vector
    to_three({ elevation, azimuth }) {
      const [elev, azim] = [to_radians(elevation), to_radians(azimuth)]
      const [sin_el, cos_el] = [Math.sin(elev), Math.cos(elev)]
      const [sin_az, cos_az] = [Math.sin(azim), Math.cos(azim)]
      return {
        position: [
          -sin_az * sin_el * GIZMO_CAM_DIST,
          -cos_az * sin_el * GIZMO_CAM_DIST,
          cos_el * GIZMO_CAM_DIST,
        ],
        up: [sin_az * cos_el, cos_az * cos_el, sin_el],
      }
    },
    from_three(camera, [cam_x, cam_y, cam_z], view_scale) {
      const dist = Math.hypot(cam_x, cam_y, cam_z)
      if (dist < 1e-6) return
      const elev_rad = Math.acos(clamp(cam_z / dist, -1, 1))
      // sin(elev) >= 0 on acos' [0, π], so dividing both atan2 arguments by it changes nothing
      camera.azimuth =
        Math.sin(elev_rad) > 1e-6 ? (Math.atan2(-cam_x, -cam_y) * 180) / Math.PI : 0
      camera.elevation = (elev_rad * 180) / Math.PI
      center_ternary_camera(camera, view_scale)
    },
  },
}

const quaternary_defaults = DEFAULTS.convex_hull.quaternary
const QUATERNARY_HULL_STRATEGY: HullCanvasStrategy<QuaternaryCamera> = {
  corners: TETRAHEDRON_VERTICES,
  camera_default: {
    rotation_x: quaternary_defaults.camera_rotation_x,
    rotation_y: quaternary_defaults.camera_rotation_y,
    zoom: quaternary_defaults.camera_zoom,
    center_x: 0,
    // At the default rotation the bbox center sits ~0.06 data units below the centroid: shift
    // up to center it, keeping the bottom corner label clear of the colorbar and canvas edge
    center_y: -25,
  },
  wheel_clamp: [1.0, 15],
  shadow_factor: 2,
  corner_labels: { font_size: 18, offset: 0.06 },
  face_gradient: false,
  face_stroke_alpha: (fill_alpha) => Math.min(0.4, fill_alpha * 4),
  rotate(camera, delta_x, delta_y) {
    camera.rotation_y += delta_x * 0.005
    camera.rotation_x = clamp(camera.rotation_x - delta_y * 0.005, -Math.PI / 3, Math.PI / 3)
  },
  // Ry(rotation_y) then Rx(rotation_x) about the centroid (Materials Project camera)
  rotation(camera) {
    const [cos_x, sin_x] = [Math.cos(camera.rotation_x), Math.sin(camera.rotation_x)]
    const [cos_y, sin_y] = [Math.cos(camera.rotation_y), Math.sin(camera.rotation_y)]
    return (coord_x, coord_y, coord_z) => {
      const [center_x, center_y, center_z] = [
        coord_x - TETRAHEDRON_CENTROID[0],
        coord_y - TETRAHEDRON_CENTROID[1],
        coord_z - TETRAHEDRON_CENTROID[2],
      ]
      const [coord_x_1, coord_z_1] = [
        center_x * cos_y - center_z * sin_y,
        center_x * sin_y + center_z * cos_y,
      ]
      return [
        coord_x_1,
        center_y * cos_x - coord_z_1 * sin_x,
        center_y * sin_x + coord_z_1 * cos_x,
      ]
    }
  },
  // Every pair of tetrahedron corners
  outline_edges: () =>
    TETRAHEDRON_VERTICES.flatMap((start, start_idx) =>
      TETRAHEDRON_VERTICES.slice(start_idx + 1).map((end): [Vec3, Vec3] => [
        [...start],
        [...end],
      ]),
    ),
}

export const HULL_CANVAS_STRATEGIES: Record<3 | 4, HullCanvasStrategy> = {
  3: TERNARY_HULL_STRATEGY,
  4: QUATERNARY_HULL_STRATEGY,
}
