import { pad_rect, point_in_rect, rects_overlap, type Rect } from '#lib/plot/core/layout.ts'
import type {
  Obstacle,
  ReferenceAnnotationCandidate,
  ReferenceAnnotationDecorationItem,
} from './types.ts'

const OBSTACLE_PENALTY = 10_000
const PREFERENCE_PENALTY = 0.001

type ReferenceAnnotationPlacementConfig = {
  item: ReferenceAnnotationDecorationItem
  obstacles?: readonly Obstacle[]
  exclusion_rects?: readonly Rect[]
  // The drawable canvas (whole SVG): a label reaching past it gets clipped
  bounds?: Rect
}

// Pixels of `rect` outside `bounds`, summed over the four sides
const overflow_px = (rect: Rect, bounds: Rect): number =>
  Math.max(0, bounds.x - rect.x) +
  Math.max(0, bounds.y - rect.y) +
  Math.max(0, rect.x + rect.width - (bounds.x + bounds.width)) +
  Math.max(0, rect.y + rect.height - (bounds.y + bounds.height))

type ReferenceAnnotationPlacementResult = {
  candidate: ReferenceAnnotationCandidate
  score: number
}

const validate_candidate = (
  candidate: ReferenceAnnotationCandidate,
  item_id: string,
  candidate_idx: number,
): void => {
  const values = [
    candidate.x,
    candidate.y,
    candidate.rect.x,
    candidate.rect.y,
    candidate.rect.width,
    candidate.rect.height,
  ]
  if (
    values.some((value) => !Number.isFinite(value)) ||
    candidate.rect.width < 0 ||
    candidate.rect.height < 0
  ) {
    throw new Error(
      `Reference annotation "${item_id}" candidate ${candidate_idx} has invalid geometry: ${JSON.stringify(candidate)}`,
    )
  }
}

// Higher is better. Leaving the canvas (clipped text) weighs like a rectangle collision, both
// dominate point collisions, then less overflow wins, and candidate order is the final
// deterministic tie-breaker so an obstacle-free annotation keeps its first candidate.
const score_reference_annotation_candidate = ({
  candidate,
  candidate_idx,
  clearance = 0,
  obstacles = [],
  exclusion_rects = [],
  bounds,
}: {
  candidate: ReferenceAnnotationCandidate
  candidate_idx: number
  clearance?: number
  obstacles?: readonly Obstacle[]
  exclusion_rects?: readonly Rect[]
  bounds?: Rect
}): number => {
  const collision_rect = clearance > 0 ? pad_rect(candidate.rect, clearance) : candidate.rect
  const exclusion_count = exclusion_rects.filter((rect) =>
    rects_overlap(collision_rect, rect),
  ).length
  // a point on the border counts; a bar merely touching the label does not
  const obstacle_count = obstacles.filter(({ x, y, width = 0, height = 0 }) =>
    width || height
      ? rects_overlap({ x, y, width, height }, collision_rect)
      : point_in_rect({ x, y }, collision_rect),
  ).length
  // the text itself, not its clearance, must fit
  const overflow = bounds ? overflow_px(candidate.rect, bounds) : 0
  return (
    -(exclusion_count + (overflow > 0 ? 1 : 0)) * ((obstacles.length + 1) * OBSTACLE_PENALTY) -
    obstacle_count * OBSTACLE_PENALTY -
    overflow -
    candidate_idx * PREFERENCE_PENALTY
  )
}

// Select one of a reference annotation's line-anchored candidates. Pinned items intentionally
// retain candidate zero; their score still reports any collision for diagnostics.
export function place_reference_annotation({
  item,
  obstacles = [],
  exclusion_rects = [],
  bounds,
}: ReferenceAnnotationPlacementConfig): ReferenceAnnotationPlacementResult {
  if (item.candidates.length === 0) {
    throw new Error(`Reference annotation "${item.id}" requires at least one candidate`)
  }
  for (const [candidate_idx, candidate] of item.candidates.entries()) {
    validate_candidate(candidate, item.id, candidate_idx)
  }

  const score_at = (candidate: ReferenceAnnotationCandidate, candidate_idx: number): number =>
    score_reference_annotation_candidate({
      candidate,
      candidate_idx,
      clearance: item.clearance,
      obstacles,
      exclusion_rects,
      bounds,
    })

  if (item.pinned) {
    return { candidate: item.candidates[0], score: score_at(item.candidates[0], 0) }
  }

  let best_candidate = item.candidates[0]
  let best_score = score_at(best_candidate, 0)
  for (let candidate_idx = 1; candidate_idx < item.candidates.length; candidate_idx++) {
    const candidate = item.candidates[candidate_idx]
    const score = score_at(candidate, candidate_idx)
    if (score > best_score) {
      best_candidate = candidate
      best_score = score
    }
  }
  return { candidate: best_candidate, score: best_score }
}
