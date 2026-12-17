import { clamp } from 'svelte-widgets/utils'
import type { Rect } from '#lib/plot/core/layout.ts'

const DIRECTIONS = [`right-below`, `left-below`, `right-above`, `left-above`] as const
type TooltipPlacementDirection = (typeof DIRECTIONS)[number]

export type TooltipPlacementConfig = {
  anchor: { x: number; y: number }
  tooltip_size: { width: number; height: number }
  bounds: Rect
  exclusion_rects?: readonly Rect[]
  offset?: { x: number; y: number }
  // Center the tooltip on the anchor along this axis instead of placing it to one side, e.g.
  // `x` for a chip below or above a tile; only the other axis then flips
  center?: `x` | `y`
  // Prefer a free side inside this box, e.g. a canvas inside a larger scroll container.
  prefer_inside?: Rect
}

// A pointer hangs down and right from its hotspot, so the rect it occupies is not
// centered on the anchor. Generous enough for the arrow and the hand. Callers tracking
// a live cursor pass this as an exclusion rect (see PlotTooltip's `avoid_cursor`).
export const DEFAULT_CURSOR_SIZE = { width: 18, height: 24 } as const

type TooltipPlacementCandidate = {
  direction: TooltipPlacementDirection
  x: number
  y: number
  rect: Rect
  overlap_area: number
  distance_penalty: number
  flip_penalty: number
  score: number
}

// Pixel overlap dominates displacement caused by clamping, which in turn dominates flipping.
// Candidate order remains the final tie-breaker.
const OVERLAP_WEIGHT = 1_000_000
const DISTANCE_WEIGHT = 1000

const validate_rect = (rect: Rect, label: string): void => {
  const { x: coord_x, y: coord_y, width, height } = rect
  if (![coord_x, coord_y, width, height].every(Number.isFinite) || width < 0 || height < 0) {
    throw new Error(`${label} has invalid geometry: ${JSON.stringify(rect)}`)
  }
}

const clamp_axis = (value: number, size: number, start: number, extent: number): number =>
  clamp(value, start, start + Math.max(0, extent - size))

const intersection_area = (left: Rect, right: Rect): number => {
  const width = Math.max(
    0,
    Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x),
  )
  const height = Math.max(
    0,
    Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y),
  )
  return width * height
}

// Generate the four physical quadrants in a stable order. Signed offsets only select the
// preferred quadrant; their magnitudes determine the gap from the anchor.
export function get_tooltip_placement_candidates({
  anchor,
  tooltip_size,
  bounds,
  exclusion_rects = [],
  offset = { x: 10, y: 10 },
  center: alignment,
  prefer_inside,
}: TooltipPlacementConfig): TooltipPlacementCandidate[] {
  const { width, height } = tooltip_size
  if (
    ![anchor.x, anchor.y, width, height, offset.x, offset.y].every(Number.isFinite) ||
    width < 0 ||
    height < 0
  ) {
    throw new Error(
      `Tooltip placement has invalid geometry: ${JSON.stringify({
        anchor,
        tooltip_size,
        offset,
      })}`,
    )
  }
  validate_rect(bounds, `Tooltip bounds`)
  for (const [rect_idx, rect] of exclusion_rects.entries()) {
    validate_rect(rect, `Tooltip exclusion rectangle ${rect_idx}`)
  }

  const offset_x = Math.abs(offset.x)
  const offset_y = Math.abs(offset.y)
  const preferred_right = offset.x >= 0
  const preferred_below = offset.y >= 0

  const candidate = (
    direction: TooltipPlacementDirection,
    center?: `x` | `y`,
    box = bounds,
    edge = false,
  ) => {
    const right = direction.startsWith(`right`)
    const below = direction.endsWith(`below`)
    const raw_x =
      center === `x`
        ? anchor.x - width / 2
        : right
          ? anchor.x + offset_x
          : anchor.x - offset_x - width
    const raw_y =
      center === `y`
        ? anchor.y - height / 2
        : below
          ? anchor.y + offset_y
          : anchor.y - offset_y - height
    const coord_x =
      edge && center === `y`
        ? box.x + (right ? box.width - width : 0)
        : clamp_axis(raw_x, width, box.x, box.width)
    const coord_y =
      edge && center === `x`
        ? box.y + (below ? box.height - height : 0)
        : clamp_axis(raw_y, height, box.y, box.height)
    const rect = { x: coord_x, y: coord_y, width, height }
    const overlap_area = exclusion_rects.reduce(
      (total, exclusion_rect) => total + intersection_area(rect, exclusion_rect),
      0,
    )
    const distance_penalty = Math.hypot(coord_x - raw_x, coord_y - raw_y)
    // A flip's cost is the physical move to the opposite side. This selects the relevant
    // axis at a single edge instead of relying on quadrant order when one-axis flips tie.
    // A centered axis has no side to flip to, so its two candidates tie and order picks one.
    const flip_penalty =
      (center !== `x` && right !== preferred_right ? width + 2 * offset_x : 0) +
      (center !== `y` && below !== preferred_below ? height + 2 * offset_y : 0)
    const score = -(
      overlap_area * OVERLAP_WEIGHT +
      distance_penalty * DISTANCE_WEIGHT +
      flip_penalty
    )
    return {
      direction,
      x: coord_x,
      y: coord_y,
      rect,
      overlap_area,
      distance_penalty,
      flip_penalty,
      score,
    }
  }
  const corners = (box = bounds) =>
    DIRECTIONS.map((direction) => candidate(direction, alignment, box))
  if (prefer_inside && !alignment) {
    validate_rect(prefer_inside, `Preferred tooltip bounds`)
    // Only oversized tooltips (e.g. on small gallery cards) need the outer clip box.
    const left = Math.max(bounds.x, prefer_inside.x + 4)
    const top = Math.max(bounds.y, prefer_inside.y + 4)
    const right = Math.min(bounds.x + bounds.width, prefer_inside.x + prefer_inside.width - 4)
    const bottom = Math.min(
      bounds.y + bounds.height,
      prefer_inside.y + prefer_inside.height - 4,
    )
    const box = { x: left, y: top, width: right - left, height: bottom - top }
    if (width <= box.width && height <= box.height) {
      const sides = [
        [`right-below`, `x`],
        [`right-below`, `y`],
        [`right-above`, `x`],
        [`left-below`, `y`],
      ] as const
      const clear = (entry: TooltipPlacementCandidate) => entry.overlap_area === 0
      const nearby = sides.map(([direction, axis]) => candidate(direction, axis, box))
      if (nearby.some(clear)) return nearby
      // Slide along the side, just past the blocking neighbours. Trying each
      // neighbour separately would make a crowded structure quadratic.
      const shifted: TooltipPlacementCandidate[] = []
      for (const [idx, [direction, axis]] of sides.entries()) {
        const { rect } = nearby[idx]
        const size = axis === `x` ? `width` : `height`
        let start = box[axis]
        let end = start + box[size]
        for (const obstacle of exclusion_rects) {
          if (!intersection_area(rect, obstacle)) continue
          if (obstacle[axis] > anchor[axis]) end = Math.min(end, obstacle[axis] - 4)
          else start = Math.max(start, obstacle[axis] + obstacle[size] + 4)
        }
        // Keep the hovered site aligned with the tooltip along the sliding axis.
        if (start <= anchor[axis] && anchor[axis] <= end && end - start >= rect[size])
          shifted.push(
            candidate(direction, axis, { ...box, [axis]: start, [size]: end - start }),
          )
      }
      if (shifted.some(clear)) return shifted
      const distant = sides.map(([direction, axis]) => candidate(direction, axis, box, true))
      if (distant.some(clear)) return distant
      return [...nearby, ...shifted, ...distant, ...corners(box)]
    }
  }
  return corners()
}

export const place_tooltip = (config: TooltipPlacementConfig): TooltipPlacementCandidate =>
  get_tooltip_placement_candidates(config).reduce((best, candidate) =>
    candidate.score > best.score ? candidate : best,
  )

export type TooltipSide = `top` | `bottom` | `left` | `right`

// PlotTooltip props placing it beside `rect` (a hovered tile, cell or symbol) rather than at
// a point: anchored at the rect's center, offset past its half extent on `side` plus `gap`,
// and kept off the rect, so a flip at the bounds lands on the opposite side, never on it
export function beside_rect(rect: Rect, side: TooltipSide = `bottom`, gap = 4) {
  const [half_width, half_height] = [rect.width / 2 + gap, rect.height / 2 + gap]
  const offset = {
    top: { x: 0, y: -half_height },
    bottom: { x: 0, y: half_height },
    left: { x: -half_width, y: 0 },
    right: { x: half_width, y: 0 },
  }[side]
  return {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
    offset,
    // centered along the side it sits on, so a chip below a tile hangs under its middle
    center: side === `top` || side === `bottom` ? (`x` as const) : (`y` as const),
    exclusion_rects: [rect],
    avoid_cursor: false,
  }
}

// Style of a layer for the overlays of a positioned host: an element filling the box their
// left/top count from, to measure positions against. That box is not the host's border box:
// it starts inside the border, and inside the padding too where the host places its children
// in a grid cell (the chart shells), and it moves with the content of a host that scrolls.
export const OVERLAY_LAYER_STYLE = `position: absolute; inset: 0; pointer-events: none`

// The box that would cut off an overlay positioned in `layer` (see OVERLAY_LAYER_STYLE), in
// the layer's coordinates: the padding box (inside the border and scrollbars) of the nearest
// ancestor that clips its overflow, else the viewport. Pass it as PlotTooltip's constrain_to
// so a tooltip may leave its plot but not a scroll container.
export function clip_bounds(layer: HTMLElement): Rect {
  const origin = layer.getBoundingClientRect()
  // the shorthand lists both axes when they differ, so any clipping value counts
  const clips = (node: HTMLElement) =>
    /hidden|clip|scroll|auto/.test(getComputedStyle(node).overflow)
  let clip: HTMLElement | null = layer
  while (clip && !clips(clip)) clip = clip.parentElement
  if (!clip) {
    const { innerWidth: width, innerHeight: height } = globalThis
    return { x: -origin.left, y: -origin.top, width, height }
  }
  const { left, top } = clip.getBoundingClientRect()
  const { clientLeft, clientTop, clientWidth: width, clientHeight: height } = clip
  return { x: left + clientLeft - origin.left, y: top + clientTop - origin.top, width, height }
}
