import {
  pad_rect,
  point_in_rect,
  rect_within_rect,
  rects_overlap,
  type Rect,
} from '#lib/plot/core/layout.ts'
import type {
  Obstacle,
  ReferenceAnnotationCandidate,
  ReferenceAnnotationDecorationItem,
} from './types.ts'

const OBSTACLE_PENALTY = 10_000
const PREFERENCE_PENALTY = 0.001

const validate_candidate = (
  candidate: ReferenceAnnotationCandidate,
  item_id: string,
  candidate_idx: number,
): void => {
  const { x, y, rect } = candidate
  if (
    ![x, y, rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
    rect.width < 0 ||
    rect.height < 0
  ) {
    throw new Error(
      `Reference annotation "${item_id}" candidate ${candidate_idx} has invalid geometry: ${JSON.stringify(candidate)}`,
    )
  }
}

// Select one of a reference annotation's line-anchored candidates; pinned items keep the first
export function place_reference_annotation({
  item: { id, candidates, clearance = 0, pinned },
  obstacles = [],
  exclusion_rects = [],
  bounds,
}: {
  item: ReferenceAnnotationDecorationItem
  obstacles?: readonly Obstacle[]
  exclusion_rects?: readonly Rect[]
  // The whole SVG, which clips a label reaching past it
  bounds?: Rect
}): ReferenceAnnotationCandidate {
  if (candidates.length === 0) {
    throw new Error(`Reference annotation "${id}" requires at least one candidate`)
  }
  candidates.forEach((candidate, idx) => validate_candidate(candidate, id, idx))
  if (pinned) return candidates[0]

  // Rectangle collisions and clipped text dominate point collisions, and candidate order is
  // the final deterministic tie-breaker so an obstacle-free annotation keeps its first candidate
  const penalties = candidates.map(({ rect }, candidate_idx) => {
    const collision_rect = clearance > 0 ? pad_rect(rect, clearance) : rect
    const exclusion_count = exclusion_rects.filter((other) =>
      rects_overlap(collision_rect, other),
    ).length
    // a point on the border counts; a bar merely touching the label does not
    const obstacle_count = obstacles.filter(({ x, y, width = 0, height = 0 }) =>
      width || height
        ? rects_overlap({ x, y, width, height }, collision_rect)
        : point_in_rect({ x, y }, collision_rect),
    ).length
    // the text itself, not its clearance, must fit
    const clipped = bounds && !rect_within_rect(rect, bounds) ? 1 : 0
    return (
      (exclusion_count + clipped) * ((obstacles.length + 1) * OBSTACLE_PENALTY) +
      obstacle_count * OBSTACLE_PENALTY +
      candidate_idx * PREFERENCE_PENALTY
    )
  })
  return candidates[penalties.indexOf(Math.min(...penalties))]
}
