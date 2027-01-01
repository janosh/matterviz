import { array_extent, array_max, type Point2D } from '#lib/math.ts'
import type { FacetAxis } from '#lib/plot/core/facets.ts'
import { rect_overlap_area, type Rect } from '#lib/plot/core/layout.ts'
import type { PlotScaleFn } from '#lib/plot/core/scales.ts'
import type { FontSpec } from '#lib/plot/core/text-metrics.ts'
import {
  DEFAULT_FONT_SPEC,
  measure_text_line,
  resolve_font_size_css,
} from '#lib/plot/core/text-metrics.ts'
import type {
  InternalPoint,
  LabelPlacementConfig,
  LabelPlacementWeights,
} from '#lib/plot/core/types.ts'

// Defaults merged under a user's label_placement_config. 1000 anneal sweeps per label halve the
// solve of 2000 for a slightly looser fit; pass sa_iterations: 2000 for the tightest layout.
export const LABEL_PLACEMENT_DEFAULTS = {
  sa_iterations: 1000,
  max_labels: 300,
  leader_line_threshold: 15,
  // dodging a carpet can't succeed and only costs time (100k points made a solve ~20x slower)
  max_markers_per_label: 2,
} satisfies Partial<LabelPlacementConfig>

// Font size ScatterPoint draws a label without its own `font_size` at, so placement sizes
// such labels as drawn (the text-metrics default is 12px)
export const POINT_LABEL_FONT_SIZE = `10px`

// Anneal budget and start temperature for a warm re-solve: it only nudges what moved
const WARM_SA_ITERATIONS = 12
const WARM_START_TEMP = 0.05

interface PlotBounds {
  min_x: number
  min_y: number
  max_x: number
  max_y: number
}

export interface AnchorInfo {
  x: number
  y: number
  radius: number
}

export interface LabelState extends Rect {
  anchor_idx: number
}

// Collected data for a single label before SA begins
interface LabelInfo {
  id: string
  point: InternalPoint
  anchor: AnchorInfo
  width: number
  height: number
  candidates: Point2D[]
}

export interface LabelSize {
  width: number
  height: number
}

// Per label id: last solve's label centre offset from its anchor and the size it was placed at
export type LabelWarmStart = Map<string, Point2D & LabelSize>
// Each placed label's centre and size (px) by `series_id-point_idx`
export type LabelPositions = Record<string, Point2D & LabelSize>

type LeaderLineSegment = Record<`x1` | `y1` | `x2` | `y2`, number>

interface LeaderLineOptions {
  point: Point2D
  point_radius: number
  label_center: Point2D
  label_size: LabelSize
  min_length?: number
  label_padding?: number
}

const DEFAULT_WEIGHTS: Required<LabelPlacementWeights> = {
  overlap: 30,
  marker: 100,
  leader_cross: 10,
  leader_text: 8,
  distance: 0.5,
  bounds: 100,
}
const NEIGHBOR_CELL_OFFSETS = [-1, 0, 1] as const

const copy_state = (target: LabelState, source: LabelState) => {
  target.x = source.x
  target.y = source.y
  target.width = source.width
  target.height = source.height
  target.anchor_idx = source.anchor_idx
}

// Line step of stacked label lines in font sizes (ScatterPoint's tspans, estimate_label_size)
export const LABEL_LINE_HEIGHT = 1.2

// Measures each line with the shared canvas-backed text metrics (deterministic 0.6 em per
// code point without a canvas). Relative sizes (em, %) scale `inherited_font_size`.
const measure_label = (
  text: string,
  font_size_str?: string,
  font_family = DEFAULT_FONT_SPEC.font_family,
  inherited_font_size?: number,
) => {
  const font_size = resolve_font_size_css(font_size_str, inherited_font_size)
  const font: FontSpec = { ...DEFAULT_FONT_SPEC, font_family, font_size }
  const lines = text.split(/\r?\n/).map((line) => measure_text_line(line, font))
  return { font, lines, width: array_max(lines.map((line) => line.width)) }
}

// The +10 px breathing room and LABEL_LINE_HEIGHT are layout constants the candidate geometry
// was tuned against
export function estimate_label_size(...args: Parameters<typeof measure_label>): LabelSize {
  const { font, lines, width } = measure_label(...args)
  return { width: width + 10, height: lines.length * (font.font_size * LABEL_LINE_HEIGHT) }
}

// The drawn label's ink box (and its centre's y offset from the label centre), where leader
// lines end. ScatterPoint's dominant-baseline middle puts the baseline half an x-height below
// the centre, with extra lines stacked LABEL_LINE_HEIGHT apart around it.
export function label_ink_box(...args: Parameters<typeof measure_label>) {
  const { font, lines, width } = measure_label(...args)
  const baseline_y = measure_text_line(`x`, font).ink_ascent / 2
  const half_stack = ((lines.length - 1) / 2) * LABEL_LINE_HEIGHT * font.font_size
  const top = baseline_y - half_stack - lines[0].ink_ascent
  const bottom = baseline_y + half_stack + lines[lines.length - 1].ink_descent
  return { width, height: bottom - top, center_y: (top + bottom) / 2 }
}

// === Geometry helpers ===

export function rect_circle_overlap(
  rect: Rect,
  center_x: number,
  center_y: number,
  radius: number,
): number {
  // Inflate rect by radius to create an exclusion zone around the marker
  const left = rect.x - radius
  const top = rect.y - radius
  const right = rect.x + rect.width + radius
  const bottom = rect.y + rect.height + radius
  if (center_x < left || center_x > right || center_y < top || center_y > bottom) return 0
  // Penalty proportional to how deep the marker center is inside the exclusion zone
  const delta_x = Math.min(center_x - left, right - center_x)
  const delta_y = Math.min(center_y - top, bottom - center_y)
  return Math.min(delta_x, delta_y) + radius
}

export function segments_intersect(
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  bx1: number,
  by1: number,
  bx2: number,
  by2: number,
): boolean {
  const d1x = ax2 - ax1,
    d1y = ay2 - ay1
  const d2x = bx2 - bx1,
    d2y = by2 - by1
  const cross = d1x * d2y - d1y * d2x
  if (Math.abs(cross) < 1e-10) return false
  const t_val = ((bx1 - ax1) * d2y - (by1 - ay1) * d2x) / cross
  const u_val = ((bx1 - ax1) * d1y - (by1 - ay1) * d1x) / cross
  return t_val > 0 && t_val < 1 && u_val > 0 && u_val < 1
}

export function segment_rect_intersects(
  sx1: number,
  sy1: number,
  sx2: number,
  sy2: number,
  rect: Rect,
): boolean {
  const rect_x = rect.x,
    rect_y = rect.y,
    rx2 = rect_x + rect.width,
    ry2 = rect_y + rect.height
  // A crossing lies strictly inside both, so a segment whose bounding box clears the rect
  // cannot cross an edge. At pixel-scale coordinates the 1e-6 px margin dwarfs the float
  // error of the exact test below, so the result never changes.
  if (
    Math.max(sx1, sx2) < rect_x - 1e-6 ||
    Math.min(sx1, sx2) > rx2 + 1e-6 ||
    Math.max(sy1, sy2) < rect_y - 1e-6 ||
    Math.min(sy1, sy2) > ry2 + 1e-6
  )
    return false
  return (
    segments_intersect(sx1, sy1, sx2, sy2, rect_x, rect_y, rx2, rect_y) ||
    segments_intersect(sx1, sy1, sx2, sy2, rx2, rect_y, rx2, ry2) ||
    segments_intersect(sx1, sy1, sx2, sy2, rect_x, ry2, rx2, ry2) ||
    segments_intersect(sx1, sy1, sx2, sy2, rect_x, rect_y, rect_x, ry2)
  )
}

export function rect_out_of_bounds_area(rect: Rect, bounds: PlotBounds): number {
  let penalty = 0
  if (rect.x < bounds.min_x) penalty += (bounds.min_x - rect.x) * rect.height
  if (rect.y < bounds.min_y) penalty += (bounds.min_y - rect.y) * rect.width
  if (rect.x + rect.width > bounds.max_x)
    penalty += (rect.x + rect.width - bounds.max_x) * rect.height
  if (rect.y + rect.height > bounds.max_y)
    penalty += (rect.y + rect.height - bounds.max_y) * rect.width
  return penalty
}

export function label_leader_segment({
  point,
  point_radius,
  label_center,
  label_size,
  min_length = 6,
  label_padding = 1,
}: LeaderLineOptions): LeaderLineSegment | null {
  const delta_x = label_center.x - point.x
  const delta_y = label_center.y - point.y
  const center_distance = Math.hypot(delta_x, delta_y)
  if (center_distance <= 0) return null

  const unit_x = delta_x / center_distance
  const unit_y = delta_y / center_distance
  const start_x = point.x + unit_x * point_radius
  const start_y = point.y + unit_y * point_radius
  const half_width = label_size.width / 2 + label_padding
  const half_height = label_size.height / 2 + label_padding
  const edge_distance = Math.min(
    Math.abs(unit_x) > 0.001 ? half_width / Math.abs(unit_x) : Infinity,
    Math.abs(unit_y) > 0.001 ? half_height / Math.abs(unit_y) : Infinity,
  )
  const visible_length = center_distance - point_radius - edge_distance
  if (visible_length <= min_length) return null

  const end_x = label_center.x - unit_x * edge_distance
  const end_y = label_center.y - unit_y * edge_distance
  return { x1: start_x, y1: start_y, x2: end_x, y2: end_y }
}

// 8 candidate positions around anchor: R, TR, T, TL, L, BL, B, BR
// Positions are top-left corner of the label bounding box.
// All positions keep a full `offset` gap from the marker edge.
export function generate_candidates(
  axis_x: number,
  axis_y: number,
  point_radius: number,
  label_width: number,
  label_height: number,
  gap: number,
): Point2D[] {
  const offset = point_radius + gap
  return [
    { x: axis_x + offset, y: axis_y - label_height + offset / 2 }, // R  (baseline just below center)
    { x: axis_x + offset, y: axis_y - label_height - offset / 2 }, // TR
    { x: axis_x - label_width / 2, y: axis_y - label_height - offset }, // T
    { x: axis_x - label_width - offset, y: axis_y - label_height - offset / 2 }, // TL
    { x: axis_x - label_width - offset, y: axis_y - label_height + offset / 2 }, // L  (baseline just below center)
    { x: axis_x - label_width - offset, y: axis_y + offset / 2 }, // BL
    { x: axis_x - label_width / 2, y: axis_y + offset }, // B
    { x: axis_x + offset, y: axis_y + offset / 2 }, // BR
  ]
}

const no_obstacles = (_rect: Rect) => 0

// Clamped cell index along one grid axis: whatever lies beyond the edge shares the edge cells.
// Monotonic, so boxes that overlap always share a cell.
const grid_axis = (origin: number, size: number, count: number) => (coord: number) =>
  Math.min(count - 1, Math.max(0, Math.floor((coord - origin) / size)))

// Summed rect_circle_overlap with markers other than the labels' own (unlabeled points, culled
// labels), each in its centre's cell of a static grid, so a query grows by the widest radius
// and meets none twice. Kept apart from the label index, so they stay out of its queries.
export function create_obstacle_grid(obstacles: AnchorInfo[], cell_px: number) {
  if (obstacles.length === 0) return no_obstacles
  const [origin_x, far_x] = array_extent(obstacles.map((obstacle) => obstacle.x))
  const [origin_y, far_y] = array_extent(obstacles.map((obstacle) => obstacle.y))
  // cells at least the widest radius wide, so one big marker can't widen every query window
  const max_radius = array_max(obstacles.map((obstacle) => obstacle.radius))
  const cell_size = Math.max(cell_px, max_radius)
  const cols = Math.floor((far_x - origin_x) / cell_size) + 1
  const rows = Math.floor((far_y - origin_y) / cell_size) + 1
  const col_of = grid_axis(origin_x, cell_size, cols)
  const row_of = grid_axis(origin_y, cell_size, rows)
  // CSR: x, y, radius triples counting-sorted by cell (stable), cell `idx` at starts[idx]
  const cells = Int32Array.from(obstacles, ({ x, y }) => row_of(y) * cols + col_of(x))
  const starts = new Int32Array(cols * rows + 1)
  for (const cell of cells) starts[cell + 1] += 3
  for (let cell = 0; cell < cols * rows; cell++) starts[cell + 1] += starts[cell]
  const flat = new Float64Array(obstacles.length * 3)
  const ends = starts.slice(0, -1) // each cell's next free slot
  obstacles.forEach(({ x, y, radius }, idx) => {
    const slot = (ends[cells[idx]] += 3) - 3
    flat[slot] = x
    flat[slot + 1] = y
    flat[slot + 2] = radius
  })
  return (rect: Rect) => {
    let total = 0
    const col_lo = col_of(rect.x - max_radius)
    const col_hi = col_of(rect.x + rect.width + max_radius)
    const row_hi = row_of(rect.y + rect.height + max_radius)
    for (let row = row_of(rect.y - max_radius); row <= row_hi; row++) {
      for (let col = col_lo; col <= col_hi; col++) {
        const cell = row * cols + col
        for (let pos = starts[cell]; pos < starts[cell + 1]; pos += 3)
          total += rect_circle_overlap(rect, flat[pos], flat[pos + 1], flat[pos + 2])
      }
    }
    return total
  }
}

// Two grids over the anchors' extent: anchors are bucketed once (queries grow by the widest
// marker radius), labels by every cell their rect-plus-anchor box covers, re-bucketed when an
// accepted move changes those cells. Hits go through a bitset to keep candidates in ascending
// index order, so compute_delta_energy's sums stay float-identical to the unpruned scan.
// Requires labels[idx].anchor_idx === idx. Exported for the equivalence test.
type NeighborIndex = ReturnType<typeof create_neighbor_index>
export function create_neighbor_index(anchors: AnchorInfo[]) {
  // `far_*` rather than max_x/max_y so the query boxes below don't shadow them
  const [origin_x, far_x] = array_extent(anchors.map((anchor) => anchor.x))
  const [origin_y, far_y] = array_extent(anchors.map((anchor) => anchor.y))
  // ~1 anchor per cell measured fastest; the dominant-extent floor caps collinear grids.
  const extent_x = far_x - origin_x
  const extent_y = far_y - origin_y
  const size = Math.max(
    1,
    Math.sqrt((extent_x * extent_y) / anchors.length),
    Math.max(extent_x, extent_y) / anchors.length,
  )
  const cols = Math.floor(extent_x / size) + 1
  const rows = Math.floor(extent_y / size) + 1
  const col_of = grid_axis(origin_x, size, cols)
  const row_of = grid_axis(origin_y, size, rows)
  const anchor_lists: number[][] = Array.from({ length: cols * rows }, () => [])
  anchors.forEach(({ x: coord_x, y: coord_y }, idx) =>
    anchor_lists[row_of(coord_y) * cols + col_of(coord_x)].push(idx),
  )
  const anchor_cells = anchor_lists.map((bucket) => Int32Array.from(bucket))
  // Marker circles reach `radius` past their anchor
  const max_radius = anchors.reduce((widest, { radius }) => Math.max(widest, radius), 0)
  const label_cells: number[][] = Array.from({ length: cols * rows }, () => [])
  // col_lo, col_hi, row_lo, row_hi of the cells each label is bucketed in; -1 before placed
  const spans = new Int32Array(anchors.length * 4).fill(-1)
  const bits = new Uint32Array((anchors.length + 31) >>> 5)
  const anchor_candidates = new Int32Array(anchors.length)
  const label_candidates = new Int32Array(anchors.length)

  // Marks every index bucketed in the cells spanning the box, then drains them ascending
  const gather = (
    cells: readonly ArrayLike<number>[],
    out: Int32Array,
    min_x: number,
    max_x: number,
    min_y: number,
    max_y: number,
  ): number => {
    const col_lo = col_of(min_x)
    const col_hi = col_of(max_x)
    const row_hi = row_of(max_y)
    for (let row = row_of(min_y); row <= row_hi; row++) {
      for (let col = col_lo; col <= col_hi; col++) {
        const cell = cells[row * cols + col]
        // oxlint-disable-next-line typescript/prefer-for-of -- an iterator cost ~20% of the anneal
        for (let pos = 0; pos < cell.length; pos++) {
          const idx = cell[pos]
          bits[idx >>> 5] |= 1 << (idx & 31)
        }
      }
    }
    let count = 0
    for (let word = 0; word < bits.length; word++) {
      let mask = bits[word]
      bits[word] = 0
      while (mask !== 0) {
        out[count++] = (word << 5) | (31 - Math.clz32(mask & -mask))
        mask &= mask - 1
      }
    }
    return count
  }

  // (Re)buckets `label` by the box spanning its rect and anchor; every moved label needs this
  // before the next query
  const place = (label: LabelState) => {
    const idx = label.anchor_idx
    const { x: coord_x, y: coord_y } = anchors[idx]
    const col_lo = col_of(Math.min(label.x, coord_x))
    const col_hi = col_of(Math.max(label.x + label.width, coord_x))
    const row_lo = row_of(Math.min(label.y, coord_y))
    const row_hi = row_of(Math.max(label.y + label.height, coord_y))
    const at = idx * 4
    if (
      spans[at] === col_lo &&
      spans[at + 1] === col_hi &&
      spans[at + 2] === row_lo &&
      spans[at + 3] === row_hi
    )
      return
    if (spans[at] !== -1) {
      for (let row = spans[at + 2]; row <= spans[at + 3]; row++) {
        for (let col = spans[at]; col <= spans[at + 1]; col++) {
          const cell = label_cells[row * cols + col]
          const pos = cell.indexOf(idx)
          // splice(-1) would drop another label's entry instead
          if (pos === -1) throw new Error(`label ${idx} missing from cell ${col},${row}`)
          cell.splice(pos, 1)
        }
      }
    }
    for (let row = row_lo; row <= row_hi; row++) {
      for (let col = col_lo; col <= col_hi; col++) label_cells[row * cols + col].push(idx)
    }
    spans[at] = col_lo
    spans[at + 1] = col_hi
    spans[at + 2] = row_lo
    spans[at + 3] = row_hi
  }

  return {
    anchor_candidates,
    label_candidates,
    place,
    // Buckets every label, which callers must do once before their first query
    place_all(labels: LabelState[]) {
      for (const label of labels) place(label)
    },
    // Fills `anchor_candidates` with the anchors whose marker can reach the box, ascending
    collect_anchors: (min_x: number, max_x: number, min_y: number, max_y: number): number =>
      gather(
        anchor_cells,
        anchor_candidates,
        min_x - max_radius,
        max_x + max_radius,
        min_y - max_radius,
        max_y + max_radius,
      ),
    // Fills `label_candidates` with the labels whose rect-plus-anchor box can reach the box
    collect_labels: (min_x: number, max_x: number, min_y: number, max_y: number): number =>
      gather(label_cells, label_candidates, min_x, max_x, min_y, max_y),
  }
}

// Compute energy delta when only label at `changed_idx` moves. `obstacle_change` is its
// obstacle overlap at `new_state` minus at `old_state`, which the solver caches.
export function compute_delta_energy(
  labels: LabelState[],
  anchors: AnchorInfo[],
  changed_idx: number,
  old_state: LabelState,
  new_state: LabelState,
  obstacle_change: number,
  weights: Required<LabelPlacementWeights>,
  bounds: PlotBounds,
  neighbors: NeighborIndex,
): number {
  let delta = 0
  const anchor = anchors[new_state.anchor_idx]

  const old_cx = old_state.x + old_state.width / 2,
    old_cy = old_state.y + old_state.height / 2
  const new_cx = new_state.x + new_state.width / 2,
    new_cy = new_state.y + new_state.height / 2

  delta +=
    weights.distance *
    (Math.hypot(new_cx - anchor.x, new_cy - anchor.y) -
      Math.hypot(old_cx - anchor.x, old_cy - anchor.y))

  delta +=
    weights.bounds *
    (rect_out_of_bounds_area(new_state, bounds) - rect_out_of_bounds_area(old_state, bounds))

  // Every term below is confined to the box spanned by both rects and the anchor (for the
  // leader lines), so anything disjoint from it contributes exactly zero
  const box_min_x = Math.min(old_state.x, new_state.x, anchor.x)
  const box_max_x = Math.max(
    old_state.x + old_state.width,
    new_state.x + new_state.width,
    anchor.x,
  )
  const box_min_y = Math.min(old_state.y, new_state.y, anchor.y)
  const box_max_y = Math.max(
    old_state.y + old_state.height,
    new_state.y + new_state.height,
    anchor.y,
  )
  const misses_box = (min_x: number, max_x: number, min_y: number, max_y: number) =>
    max_x < box_min_x || min_x > box_max_x || max_y < box_min_y || min_y > box_max_y

  const { anchor_candidates, label_candidates } = neighbors
  const anchor_count = neighbors.collect_anchors(box_min_x, box_max_x, box_min_y, box_max_y)

  for (let pos = 0; pos < anchor_count; pos++) {
    const { x: coord_x, y: coord_y, radius } = anchors[anchor_candidates[pos]]
    if (misses_box(coord_x - radius, coord_x + radius, coord_y - radius, coord_y + radius))
      continue
    delta +=
      weights.marker *
      (rect_circle_overlap(new_state, coord_x, coord_y, radius) -
        rect_circle_overlap(old_state, coord_x, coord_y, radius))
  }

  delta += weights.marker * obstacle_change

  // Pairwise interactions with all other labels, each reaching over its rect and its anchor
  const label_count = neighbors.collect_labels(box_min_x, box_max_x, box_min_y, box_max_y)
  for (let pos = 0; pos < label_count; pos++) {
    const jdx = label_candidates[pos]
    if (jdx === changed_idx) continue
    const other = labels[jdx]
    const peer = anchors[other.anchor_idx] // the other label's anchor
    if (
      misses_box(
        Math.min(other.x, peer.x),
        Math.max(other.x + other.width, peer.x),
        Math.min(other.y, peer.y),
        Math.max(other.y + other.height, peer.y),
      )
    )
      continue
    const other_cx = other.x + other.width / 2,
      other_cy = other.y + other.height / 2

    delta +=
      weights.overlap *
      (rect_overlap_area(new_state, other) - rect_overlap_area(old_state, other))

    // Leader line crossing delta (changed label's leader vs other's leader)
    // spelled out rather than spread from a shared tuple, which allocated once per pair
    const old_cross = segments_intersect(
      anchor.x,
      anchor.y,
      old_cx,
      old_cy,
      peer.x,
      peer.y,
      other_cx,
      other_cy,
    )
    const new_cross = segments_intersect(
      anchor.x,
      anchor.y,
      new_cx,
      new_cy,
      peer.x,
      peer.y,
      other_cx,
      other_cy,
    )
    if (new_cross !== old_cross) delta += (new_cross ? 1 : -1) * weights.leader_cross

    // Changed label's leader crossing other label's rect
    const old_text = segment_rect_intersects(anchor.x, anchor.y, old_cx, old_cy, other)
    const new_text = segment_rect_intersects(anchor.x, anchor.y, new_cx, new_cy, other)
    if (new_text !== old_text) delta += (new_text ? 1 : -1) * weights.leader_text

    // Other label's leader crossing changed label's rect
    const old_other = segment_rect_intersects(peer.x, peer.y, other_cx, other_cy, old_state)
    const new_other = segment_rect_intersects(peer.x, peer.y, other_cx, other_cy, new_state)
    if (new_other !== old_other) delta += (new_other ? 1 : -1) * weights.leader_text
  }

  return delta
}

function cull_dense_labels(
  label_infos: LabelInfo[],
  max_neighbors: number,
  radius: number,
): LabelInfo[] {
  if (radius <= 0 || label_infos.length <= max_neighbors + 1) return label_infos
  const radius_squared = radius * radius
  const get_cell = (value: number) => Math.floor(value / radius)
  const grid: Record<string, number[]> = {}
  label_infos.forEach(({ anchor }, label_idx) => {
    const key = `${get_cell(anchor.x)},${get_cell(anchor.y)}`
    grid[key] ??= []
    grid[key].push(label_idx)
  })

  return label_infos.filter(({ anchor }, label_idx) => {
    const cell_x = get_cell(anchor.x)
    const cell_y = get_cell(anchor.y)
    let neighbors = 0
    for (const cell_x_offset of NEIGHBOR_CELL_OFFSETS) {
      for (const cell_y_offset of NEIGHBOR_CELL_OFFSETS) {
        const bucket = grid[`${cell_x + cell_x_offset},${cell_y + cell_y_offset}`]
        if (!bucket) continue
        for (const neighbor_idx of bucket) {
          if (neighbor_idx === label_idx) continue
          const delta_x = anchor.x - label_infos[neighbor_idx].anchor.x
          const delta_y = anchor.y - label_infos[neighbor_idx].anchor.y
          if (delta_x * delta_x + delta_y * delta_y <= radius_squared) neighbors += 1
          if (neighbors > max_neighbors) return false
        }
      }
    }
    return true
  })
}

// === Main export ===
interface PlacementSeries {
  // Keys the returned positions, so they survive series reordering (else the series index)
  id?: string | number
  x_axis?: string
  y_axis?: string
  filtered_data?: readonly InternalPoint[]
}

export function compute_label_positions<Series extends PlacementSeries>(
  filtered_series: readonly Series[],
  config: LabelPlacementConfig,
  // Per-axis pixel scales; each point anchors to its series' x/x2 and y/y2 scale
  scales: Record<FacetAxis, PlotScaleFn>,
  bounds: {
    width: number
    height: number
    pad: { t: number; b: number; l: number; r: number }
  },
  {
    warm_start,
    marker_reach = (point) => point.point_style?.radius ?? 3,
    inherited_font_size,
  }: {
    // In/out: last solve's per-label offset from its anchor. Supplying it polishes that layout
    // instead of searching afresh. Overwritten here, so pass one Map per plot and reuse it.
    warm_start?: LabelWarmStart
    // How far a point's drawn marker reaches (0 if not drawn): labels clear every marker
    marker_reach?: (
      point: NonNullable<Series[`filtered_data`]>[number],
      series: Series,
    ) => number
    // Font size (px) the labels' text inherits, which em and % label sizes scale (else 12 px)
    inherited_font_size?: number
  } = {},
): LabelPositions {
  const { width, height, pad } = bounds
  const max_markers_per_label =
    config.max_markers_per_label ?? LABEL_PLACEMENT_DEFAULTS.max_markers_per_label
  if (!(max_markers_per_label >= 0))
    throw new RangeError(`max_markers_per_label must be >= 0, got ${max_markers_per_label}`)

  const plot_bounds: PlotBounds = {
    min_x: pad.l,
    min_y: pad.t,
    max_x: width - pad.r,
    max_y: height - pad.b,
  }

  // Collect all label data in a single pass
  let label_infos: LabelInfo[] = []
  const candidate_gap = config.candidate_gap ?? 4

  const position_of = (point: InternalPoint, { x_axis, y_axis }: Series): Point2D => ({
    x: scales[x_axis === `x2` ? `x2` : `x`](point.x) + (point.point_offset?.x ?? 0),
    y: scales[y_axis === `y2` ? `y2` : `y`](point.y) + (point.point_offset?.y ?? 0),
  })

  for (const series of filtered_series) {
    for (const point of series.filtered_data ?? []) {
      if (!point.point_label?.auto_placement || !point.point_label.text) continue
      const { x: anchor_x, y: anchor_y } = position_of(point, series)
      const radius = Math.max(0, marker_reach(point, series))
      const label_size =
        point.point_label.size ??
        estimate_label_size(
          point.point_label.text,
          point.point_label.font_size ?? POINT_LABEL_FONT_SIZE,
          point.point_label.font_family,
          inherited_font_size,
        )
      const label_width = Math.max(0, label_size.width)
      const label_height = Math.max(0, label_size.height)
      // A non-finite anchor (log scale on a non-positive value) would make every delta NaN,
      // freezing the whole scene at its greedy positions
      if (![anchor_x, anchor_y, label_width, label_height, radius].every(Number.isFinite))
        continue

      label_infos.push({
        id: `${series.id ?? point.series_idx}-${point.point_idx}`,
        point,
        anchor: { x: anchor_x, y: anchor_y, radius },
        width: label_width,
        height: label_height,
        candidates: generate_candidates(
          anchor_x,
          anchor_y,
          radius,
          label_width,
          label_height,
          candidate_gap,
        ),
      })
    }
  }

  // Solve in a canonical order (by anchor, then text): the greedy pass and the anneal depend on
  // it, and hosts reorder series to set paint order without meaning to move labels
  label_infos.sort(
    (info_a, info_b) =>
      info_a.anchor.x - info_b.anchor.x ||
      info_a.anchor.y - info_b.anchor.y ||
      String(info_a.point.point_label?.text).localeCompare(
        String(info_b.point.point_label?.text),
      ),
  )

  if (config.max_neighbors) {
    label_infos = cull_dense_labels(
      label_infos,
      config.max_neighbors.count,
      config.max_neighbors.radius,
    )
  }

  const num_labels = label_infos.length
  if (num_labels === 0) {
    warm_start?.clear()
    return {}
  }

  // Fallback: too many labels, so each takes its right-hand candidate clamped into the plot,
  // reported by its centre like the solved positions (renderers centre labels on them)
  if (config.max_labels && num_labels > config.max_labels) {
    warm_start?.clear() // positions below are a pure function of the anchors, nothing to carry
    return Object.fromEntries(
      label_infos.map(({ id, candidates: [right], width: label_w, height: label_h }) => {
        const left = Math.min(
          Math.max(right.x, plot_bounds.min_x),
          plot_bounds.max_x - label_w,
        )
        const top = Math.min(Math.max(right.y, plot_bounds.min_y), plot_bounds.max_y - label_h)
        const center = { x: left + label_w / 2, y: top + label_h / 2 }
        return [id, { ...center, width: label_w, height: label_h }]
      }),
    )
  }

  // an explicit `undefined` weight keeps its default rather than turning every score NaN
  const overrides = Object.entries(config.weights ?? {}).filter(([, val]) => val !== undefined)
  const weights: Required<LabelPlacementWeights> = {
    ...DEFAULT_WEIGHTS,
    ...Object.fromEntries(overrides),
  }
  const anchors = label_infos.map((info) => info.anchor)

  // Every other drawn, in-view marker (unlabeled points, culled labels) is an obstacle, unless
  // they and the labels' own number past the carpet limit (undrawn points don't count; a limit
  // of 0 is past it at the first)
  function collect_obstacles() {
    const view: Rect = {
      x: pad.l,
      y: pad.t,
      width: width - pad.l - pad.r,
      height: height - pad.t - pad.b,
    }
    const label_area =
      label_infos.reduce((sum, info) => sum + info.width * info.height, 0) / num_labels
    const max_obstacles =
      (max_markers_per_label * view.width * view.height) / label_area - num_labels
    const label_points = new Set(label_infos.map((info) => info.point))
    const obstacles: AnchorInfo[] = []
    for (const series of filtered_series) {
      for (const point of series.filtered_data ?? []) {
        if (label_points.has(point)) continue
        const radius = marker_reach(point, series)
        if (!(radius > 0) || radius === Infinity) continue
        const { x: coord_x, y: coord_y } = position_of(point, series)
        // reaches into view (a NaN position doesn't)
        if (rect_circle_overlap(view, coord_x, coord_y, radius) > 0)
          obstacles.push({ x: coord_x, y: coord_y, radius })
        if (obstacles.length > max_obstacles) return no_obstacles
      }
    }
    const cell_px = Math.max(8, array_max(label_infos.map((info) => info.height)))
    return create_obstacle_grid(obstacles, cell_px)
  }
  const neighbors = create_neighbor_index(anchors)
  const obstacle_overlap = collect_obstacles()

  // Carried-over labels keep their offset from the anchor: a pan moves every anchor alike, so
  // replaying offsets reproduces the previous layout and the anneal only fixes what changed
  const labels: LabelState[] = Array.from({ length: num_labels })
  const placed: LabelState[] = []
  const cold_labels: number[] = []
  const place_label = (idx: number, left: number, top: number) => {
    const { width: w_px, height: h_px } = label_infos[idx]
    placed.push(
      (labels[idx] = { x: left, y: top, width: w_px, height: h_px, anchor_idx: idx }),
    )
  }
  for (let idx = 0; idx < num_labels; idx++) {
    const { id, width: w_px, height: h_px, anchor } = label_infos[idx]
    const offset = warm_start?.get(id)
    // a label that changed size (measured after an estimated first solve, a new font) would
    // keep an offset chosen for its old box, which the cool warm anneal can't untangle
    if (offset && Math.abs(offset.width - w_px) <= 1 && Math.abs(offset.height - h_px) <= 1)
      place_label(idx, anchor.x + offset.x - w_px / 2, anchor.y + offset.y - h_px / 2)
    else cold_labels.push(idx)
  }

  // Greedy initialization for the rest: pick best candidate per label. With nothing carried
  // over this runs over every label in order, scoring against those already placed. Markers
  // come from the index in ascending order, skipping only those contributing exactly zero.
  const { anchor_candidates, collect_anchors } = neighbors
  for (const idx of cold_labels) {
    const { candidates, width: label_width, height: label_height, anchor } = label_infos[idx]
    let best_candidate = candidates[0]
    let best_score = Infinity

    for (const candidate of candidates) {
      const test_rect: Rect = {
        x: candidate.x,
        y: candidate.y,
        width: label_width,
        height: label_height,
      }
      let score = weights.bounds * rect_out_of_bounds_area(test_rect, plot_bounds)

      for (const other of placed) {
        score += weights.overlap * rect_overlap_area(test_rect, other)
      }
      const { x: left, y: top } = test_rect
      const count = collect_anchors(left, left + label_width, top, top + label_height)
      for (let pos = 0; pos < count; pos++) {
        const marker = anchors[anchor_candidates[pos]]
        score +=
          weights.marker * rect_circle_overlap(test_rect, marker.x, marker.y, marker.radius)
      }
      score += weights.marker * obstacle_overlap(test_rect)
      score +=
        weights.distance *
        Math.hypot(
          candidate.x + label_width / 2 - anchor.x,
          candidate.y + label_height / 2 - anchor.y,
        )

      if (score < best_score) {
        best_score = score
        best_candidate = candidate
      }
    }

    place_label(idx, best_candidate.x, best_candidate.y)
  }

  // Simulated annealing. A warm re-solve polishes (fewer steps, started cool, as full heat
  // would shake a good layout apart), but only when most labels carried over
  const is_warm = cold_labels.length * 4 <= num_labels
  const cold_iterations = config.sa_iterations ?? LABEL_PLACEMENT_DEFAULTS.sa_iterations
  const warm_iterations = config.warm_sa_iterations ?? WARM_SA_ITERATIONS
  // `> 0` so a caller that disabled annealing with sa_iterations: 0 keeps it off when warm
  const sa_iterations = is_warm && cold_iterations > 0 ? warm_iterations : cold_iterations
  const start_temp = is_warm ? WARM_START_TEMP : 1
  const total_steps = sa_iterations * num_labels
  const cooling_rate = 1 / total_steps

  // Seeded pseudo-random for deterministic results
  let rng_state = 42
  const next_random = (): number => {
    rng_state = (rng_state * 1664525 + 1013904223) & 0x7fffffff
    return rng_state / 0x7fffffff
  }

  // Reusable scratch objects to avoid allocations in the hot loop
  const old_scratch: LabelState = { x: 0, y: 0, width: 0, height: 0, anchor_idx: 0 }
  const new_scratch: LabelState = { x: 0, y: 0, width: 0, height: 0, anchor_idx: 0 }

  neighbors.place_all(labels)
  // Each label's current obstacle overlap, and a lazy memo of it per candidate slot (NaN until
  // scored; obstacles are finite, so a real overlap never is), as candidates never move
  const obstacle_energy = Float64Array.from(labels, obstacle_overlap)
  const n_candidates = label_infos[0].candidates.length // generate_candidates' fixed count
  const candidate_obstacle = new Float64Array(num_labels * n_candidates).fill(Number.NaN)

  for (let step = 0; step < total_steps; step++) {
    const temperature = Math.max(0.001, start_temp * (1.0 - step * cooling_rate))
    const label_idx = Math.floor(next_random() * num_labels)
    const current = labels[label_idx]
    copy_state(old_scratch, current)
    copy_state(new_scratch, current)

    // 70% try a candidate position, 30% small perturbation
    let new_obstacle: number
    if (next_random() < 0.7) {
      const { candidates } = label_infos[label_idx]
      const cand_idx = Math.floor(next_random() * candidates.length)
      new_scratch.x = candidates[cand_idx].x
      new_scratch.y = candidates[cand_idx].y
      const slot = label_idx * n_candidates + cand_idx
      if (Number.isNaN(candidate_obstacle[slot]))
        candidate_obstacle[slot] = obstacle_overlap(new_scratch)
      new_obstacle = candidate_obstacle[slot]
    } else {
      const max_shift = 30 * temperature + 5
      new_scratch.x += (next_random() - 0.5) * 2 * max_shift
      new_scratch.y += (next_random() - 0.5) * 2 * max_shift
      new_obstacle = obstacle_overlap(new_scratch)
    }

    const delta = compute_delta_energy(
      labels,
      anchors,
      label_idx,
      old_scratch,
      new_scratch,
      new_obstacle - obstacle_energy[label_idx],
      weights,
      plot_bounds,
      neighbors,
    )

    if (delta < 0 || next_random() < Math.exp(-delta / (temperature * 10 + 0.1))) {
      current.x = new_scratch.x
      current.y = new_scratch.y
      obstacle_energy[label_idx] = new_obstacle
      neighbors.place(current)
    }
  }

  // Label centres plus the anchor-relative offsets warm-starting the next solve, rebuilt (not
  // merged) so labels that scrolled out of view or got culled don't linger
  warm_start?.clear()
  const positions: LabelPositions = {}
  for (const [idx, { id: identifier, anchor }] of label_infos.entries()) {
    const label = labels[idx]
    const size = { width: label.width, height: label.height }
    const center = { x: label.x + size.width / 2, y: label.y + size.height / 2 }
    positions[identifier] = { ...center, ...size }
    warm_start?.set(identifier, { x: center.x - anchor.x, y: center.y - anchor.y, ...size })
  }
  return positions
}
