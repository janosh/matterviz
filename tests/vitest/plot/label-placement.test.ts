import type { InternalPoint } from '#lib/plot/index'
import type { PlotScaleFn } from '#lib/plot/core/scales'
import type { LabelPlacementConfig } from '#lib/plot/core/types'
import {
  type AnchorInfo,
  compute_delta_energy,
  compute_label_positions,
  create_neighbor_index,
  create_obstacle_grid,
  estimate_label_size,
  generate_candidates,
  type LabelState,
  type LabelWarmStart,
  label_leader_segment,
  rect_circle_overlap,
  rect_out_of_bounds_area,
  rect_overlap_area,
  segment_rect_intersects,
  segments_intersect,
} from '#lib/plot/core/utils/label-placement'
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { mock_canvas_context, with_measured_text } from '../setup'

const make_rect = (x_pos: number, y_pos: number, width: number, height: number) => ({
  x: x_pos,
  y: y_pos,
  w: width,
  h: height,
})
const labeled = (x_pos: number, y_pos: number, text: string): LabeledPoint => ({
  x: x_pos,
  y: y_pos,
  text,
})

type LabelSeries = {
  x?: readonly number[]
  y?: readonly number[]
  x_axis?: string
  y_axis?: string
  filtered_data?: InternalPoint[]
}

// === Geometry helpers ===

describe(`rect_overlap_area`, () => {
  test.each([
    [`non-overlapping`, make_rect(0, 0, 10, 10), make_rect(20, 20, 10, 10), 0],
    [`edge-touching`, make_rect(0, 0, 10, 10), make_rect(10, 0, 10, 10), 0],
    [`partial overlap`, make_rect(0, 0, 10, 10), make_rect(5, 5, 10, 10), 25],
    [`fully contained`, make_rect(0, 0, 20, 20), make_rect(5, 5, 5, 5), 25],
    [`identical`, make_rect(5, 5, 10, 20), make_rect(5, 5, 10, 20), 200],
  ])(`%s → %d`, (_label, rect_a, rect_b, expected) => {
    expect(rect_overlap_area(rect_a, rect_b)).toBe(expected)
    expect(rect_overlap_area(rect_b, rect_a)).toBe(expected) // commutative
  })
})

const unit_rect = make_rect(0, 0, 10, 10)

describe(`rect_circle_overlap`, () => {
  // rect (0,0,10,10), exclusion zone inflated by radius r:
  //   left = -r, top = -r, right = 10+r, bottom = 10+r
  // penalty = min(cx-left, right-cx, cy-top, bottom-cy) + r
  test.each([
    { label: `far outside`, cx: 100, cy: 100, r: 3, expected: 0 },
    { label: `center inside rect`, cx: 5, cy: 5, r: 3, expected: 11 },
    { label: `near edge within radius`, cx: 12, cy: 5, r: 3, expected: 4 },
    { label: `outside exclusion zone`, cx: 20, cy: 5, r: 3, expected: 0 },
  ])(`$label → $expected`, ({ cx: center_x, cy: center_y, r: radius, expected }) => {
    expect(rect_circle_overlap(unit_rect, center_x, center_y, radius)).toBe(expected)
  })
})

type Segment = [number, number, number, number]

describe(`segments_intersect`, () => {
  test.each<{ label: string; a: Segment; b: Segment; expected: boolean }>([
    { label: `X-shaped cross`, a: [0, 0, 10, 10], b: [0, 10, 10, 0], expected: true },
    { label: `parallel`, a: [0, 0, 10, 0], b: [0, 5, 10, 5], expected: false },
    { label: `collinear non-overlapping`, a: [0, 0, 5, 0], b: [6, 0, 10, 0], expected: false },
    { label: `L-shape non-crossing`, a: [0, 0, 5, 0], b: [6, -1, 6, 5], expected: false },
    { label: `shared endpoint (strict)`, a: [0, 0, 5, 5], b: [5, 5, 10, 0], expected: false },
  ])(`$label → $expected`, ({ a: seg_a, b: seg_b, expected }) => {
    expect(segments_intersect(...seg_a, ...seg_b)).toBe(expected)
  })
})

describe(`segment_rect_intersects`, () => {
  test.each<{ label: string; seg: Segment; expected: boolean }>([
    { label: `crosses left edge`, seg: [-5, 5, 15, 5], expected: true },
    { label: `entirely outside`, seg: [20, 20, 30, 30], expected: false },
    { label: `entirely inside`, seg: [3, 3, 7, 7], expected: false },
  ])(`$label → $expected`, ({ seg, expected }) => {
    expect(segment_rect_intersects(...seg, unit_rect)).toBe(expected)
  })
})

describe(`rect_out_of_bounds_area`, () => {
  const bounds = { min_x: 0, min_y: 0, max_x: 100, max_y: 100 }

  test.each([
    { label: `fully inside`, rect: make_rect(10, 10, 20, 20), expected: 0 },
    { label: `left overshoot 5px, h=20`, rect: make_rect(-5, 10, 20, 20), expected: 100 },
    { label: `right overshoot 10px, h=20`, rect: make_rect(90, 10, 20, 20), expected: 200 },
    { label: `top overshoot 10px, w=30`, rect: make_rect(10, -10, 30, 10), expected: 300 },
    { label: `bottom overshoot 10px, w=15`, rect: make_rect(10, 90, 15, 20), expected: 150 },
    { label: `left+top combined`, rect: make_rect(-5, -3, 25, 40), expected: 275 },
  ])(`$label → $expected`, ({ rect, expected }) => {
    expect(rect_out_of_bounds_area(rect, bounds)).toBe(expected)
  })
})

// === estimate_label_size ===

describe(`estimate_label_size`, () => {
  // happy-dom has no 2D canvas, so measure_text_line takes its deterministic fallback:
  // 0.6 em per code point. Width adds 10 px breathing room, height is 1.2 em per line.
  // unit parsing (em/rem/pt/unitless/undefined) is resolve_font_size_css's, tested in
  // text-metrics.test.ts
  test.each([
    { text: `abc`, font_size: `10px`, px: 10, n_chars: 3, n_lines: 1 },
    { text: `abc`, font_size: ``, px: 12, n_chars: 3, n_lines: 1 },
    { text: `abc`, font_size: `garbage`, px: 12, n_chars: 3, n_lines: 1 },
    // longest line sets the width, every line (even blank) counts toward the height
    { text: `Li2O\nwbm-123`, font_size: `10px`, px: 10, n_chars: 7, n_lines: 2 },
    { text: `a\r\n\r\nbc`, font_size: `10px`, px: 10, n_chars: 2, n_lines: 3 },
    { text: ``, font_size: `10px`, px: 10, n_chars: 0, n_lines: 1 },
    // relative sizes scale the font size the label inherits (12 px when not given)
    { text: `abc`, font_size: `2em`, px: 24, n_chars: 3, n_lines: 1 },
    { text: `abc`, font_size: `2em`, inherited: 20, px: 40, n_chars: 3, n_lines: 1 },
    { text: `abc`, font_size: `50%`, inherited: 20, px: 10, n_chars: 3, n_lines: 1 },
    { text: `abc`, font_size: `10px`, inherited: 20, px: 10, n_chars: 3, n_lines: 1 },
  ])(
    `$text at $font_size (inherits $inherited) → $n_chars chars x $n_lines lines at $px px`,
    ({ text, font_size, inherited, px: pixel_x, n_chars, n_lines }) => {
      const { width, height } = estimate_label_size(text, font_size, undefined, inherited)
      expect(width).toBeCloseTo(n_chars * pixel_x * 0.6 + 10, 10)
      expect(height).toBeCloseTo(n_lines * pixel_x * 1.2, 10)
    },
  )

  // 9 px/char beats the 6 px/char fallback, so a fallback would report 34 here
  test(`measures with the canvas 2D context when one exists`, async () => {
    const size = await with_measured_text(() => estimate_label_size(`abcd\nab`, `10px`), 9)
    expect(size).toEqual({ width: 46, height: 24 })
  })

  // monospace measures 10 px per character here, any other family 5
  test(`sizes and places labels in their own font family`, () => {
    onTestFinished(() => void vi.restoreAllMocks())
    mock_canvas_context({
      measureText(this: { font: string }, text: string) {
        return { width: text.length * (this.font.includes(`monospace`) ? 10 : 5) }
      },
    })
    // no anneal, and 5 px from the plot's left edge the centred top/bottom candidates would
    // spill out: the label sits right of the marker, its centre moved by half the width change
    const center_x = (font_family?: string) => {
      const series = make_labeled_series([labeled(15, 100, `ab`)], { font_family })
      return place_series(series, { ...default_config, sa_iterations: 0 })[`0-0`].x
    }
    expect(center_x(`monospace`) - center_x()).toBe(5)
  })
})

describe(`label_leader_segment`, () => {
  const root_half = Math.SQRT1_2
  test.each([
    {
      label: `trims from point rim to label edge`,
      point: { x: 0, y: 0 },
      point_radius: 4,
      label_center: { x: 40, y: 0 },
      label_size: { width: 20, height: 10 },
      expected: { x1: 4, y1: 0, x2: 30, y2: 0 },
    },
    {
      label: `trims diagonal leaders in the correct quadrant`,
      point: { x: 10, y: 10 },
      point_radius: 5,
      label_center: { x: 50, y: 50 },
      label_size: { width: 20, height: 20 },
      expected: { x1: 10 + 5 * root_half, y1: 10 + 5 * root_half, x2: 40, y2: 40 },
    },
    {
      label: `hides segments shorter than the minimum visible length`,
      point: { x: 0, y: 0 },
      point_radius: 4,
      label_center: { x: 12, y: 0 },
      label_size: { width: 8, height: 8 },
      expected: null,
    },
    {
      label: `hides segments when the label overlaps the point rim`,
      point: { x: 0, y: 0 },
      point_radius: 8,
      label_center: { x: 12, y: 0 },
      label_size: { width: 30, height: 10 },
      expected: null,
    },
  ])(`$label`, ({ point, point_radius, label_center, label_size, expected }) => {
    const segment = label_leader_segment({
      point,
      point_radius,
      label_center,
      label_size,
      min_length: 6,
      label_padding: 0,
    })
    if (expected === null) expect(segment).toBeNull()
    else {
      for (const key of [`x1`, `y1`, `x2`, `y2`] as const) {
        expect(segment?.[key]).toBeCloseTo(expected[key], 10)
      }
    }
  })
})

// === Candidate generation ===

describe(`generate_candidates`, () => {
  const [axis_x, axis_y, radius, label_w, label_h, gap] = [50, 50, 5, 30, 10, 4]
  const candidates = generate_candidates(axis_x, axis_y, radius, label_w, label_h, gap)

  test(`places 8 top-left corners R, TR, T, TL, L, BL, B, BR at offset radius + gap`, () => {
    // offset = 9: the near edge sits 9 px from the anchor, side positions straddle it by 4.5
    expect(candidates).toEqual([
      { x: 59, y: 44.5 }, // R
      { x: 59, y: 35.5 }, // TR
      { x: 35, y: 31 }, // T
      { x: 11, y: 35.5 }, // TL
      { x: 11, y: 44.5 }, // L
      { x: 11, y: 54.5 }, // BL
      { x: 35, y: 59 }, // B
      { x: 59, y: 54.5 }, // BR
    ])
  })

  test(`no candidate label rect overlaps the marker circle`, () => {
    for (const candidate of candidates) {
      const overlap = rect_circle_overlap(
        make_rect(candidate.x, candidate.y, label_w, label_h),
        axis_x,
        axis_y,
        radius,
      )
      expect(overlap).toBe(0)
    }
  })
})

test(`neighbor index handles collinear anchors spanning a huge extent`, () => {
  const anchors = [0, Number.MAX_VALUE].map((anchor_x) => ({ x: anchor_x, y: 0, radius: 1 }))
  const neighbors = create_neighbor_index(anchors)
  expect(neighbors.collect_anchors(0, Number.MAX_VALUE, 0, 0)).toBe(anchors.length)
})

// Labels are bucketed by their own rect-plus-anchor box, so a query near a label that strayed
// far from its anchor (or off the anchors' grid entirely) still finds it, and stops finding it
// at its old spot once a move re-buckets it
test(`neighbor index follows labels that move away from their anchors`, () => {
  const anchors = Array.from({ length: 16 }, (_, idx) => ({
    x: (idx % 4) * 100,
    y: Math.floor(idx / 4) * 100,
    radius: 3,
  }))
  const labels = anchors.map(({ x, y }, idx) => ({
    x: x + 5,
    y,
    w: 20,
    h: 10,
    anchor_idx: idx,
  }))
  const neighbors = create_neighbor_index(anchors)
  neighbors.place_all(labels)
  const found = (min_x: number, max_x: number, min_y: number, max_y: number) =>
    neighbors.label_candidates.slice(0, neighbors.collect_labels(min_x, max_x, min_y, max_y))
  expect([...found(150, 160, 150, 160)]).not.toContain(0)

  labels[0] = { ...labels[0], x: 150, y: 150 } // far from its anchor at the origin
  neighbors.place(labels[0])
  expect([...found(150, 160, 150, 160)]).toContain(0)
  labels[0] = { ...labels[0], x: 900, y: -400 } // beyond the anchors' grid
  neighbors.place(labels[0])
  expect([...found(890, 930, -410, -380)]).toContain(0)
  expect([...found(150, 160, 150, 160)]).not.toContain(0)
  // candidates stay ascending, which keeps the energy sums float-identical
  const all = found(-1000, 1000, -1000, 1000)
  expect([...all]).toEqual([...all].toSorted((left, right) => left - right))
})

// === compute_delta_energy ===

describe(`compute_delta_energy`, () => {
  const bounds = { min_x: 0, min_y: 0, max_x: 400, max_y: 300 }
  // oxfmt-ignore
  const zero_weights = { overlap: 0, marker: 0, leader_cross: 0, leader_text: 0, distance: 0, bounds: 0 }
  // every term active, so the randomized comparison below exercises all of them at once
  // oxfmt-ignore
  const all_weights = { overlap: 30, marker: 100, leader_cross: 10, leader_text: 8, distance: 0.5, bounds: 100 }

  // The solver always supplies a neighbour index with every label bucketed at its current spot
  const delta_energy = (
    labels: LabelState[],
    anchors: AnchorInfo[],
    changed_idx: number,
    old_state: LabelState,
    new_state: LabelState,
    weights: typeof all_weights,
  ): number => {
    const neighbors = create_neighbor_index(anchors)
    neighbors.place_all(labels)
    const args = [labels, anchors, changed_idx, old_state, new_state] as const
    return compute_delta_energy(...args, 0, weights, bounds, neighbors)
  }

  // One weight switched on at a time, so each case pins the sign of a single energy term.
  // Exact magnitudes are covered by the full-pairwise equivalence test below.
  const label_a = { x: 100, y: 90, w: 30, h: 12, anchor_idx: 0 }
  test.each([
    {
      label: `closer to its anchor → negative distance delta`,
      anchors: [{ x: 100, y: 100, radius: 4 }],
      others: [],
      old_state: { ...label_a, x: 150, y: 150 },
      new_state: { ...label_a, x: 105, y: 95 },
      weights: { ...zero_weights, distance: 1 },
      sign: -1,
    },
    {
      label: `onto another label → positive overlap delta`,
      anchors: [
        { x: 100, y: 100, radius: 4 },
        { x: 200, y: 100, radius: 4 },
      ],
      others: [{ ...label_a, x: 200, anchor_idx: 1 }],
      old_state: label_a,
      new_state: { ...label_a, x: 200 },
      weights: { ...zero_weights, overlap: 30 },
      sign: 1,
    },
    {
      label: `out of bounds → positive bounds delta`,
      anchors: [{ x: 10, y: 10, radius: 4 }],
      others: [],
      old_state: { ...label_a, x: 10, y: 10 },
      new_state: { ...label_a, x: -20, y: 10 },
      weights: { ...zero_weights, bounds: 100 },
      sign: 1,
    },
    {
      label: `onto a marker → positive marker delta`,
      anchors: [{ x: 100, y: 100, radius: 8 }],
      others: [],
      old_state: { ...label_a, x: 120 },
      new_state: { ...label_a, x: 90, y: 94 },
      weights: { ...zero_weights, marker: 100 },
      sign: 1,
    },
  ])(`moving a label $label`, ({ anchors, others, old_state, new_state, weights, sign }) => {
    const delta = delta_energy(
      [old_state, ...others],
      anchors,
      0,
      old_state,
      new_state,
      weights,
    )
    expect(Math.sign(delta)).toBe(sign)
  })

  // deterministic LCG in [0, 1] so the randomized scenes below are reproducible
  const seeded_random = (seed: number) => () => {
    seed = (seed * 1_664_525 + 1_013_904_223) & 0x7fffffff
    return seed / 0x7fffffff
  }

  // Same energy as compute_delta_energy but scoring every marker and label, i.e. without its
  // bounding-box rejection, and querying obstacles afresh rather than from a cache.
  // `all_weights` throughout so every term is exercised.
  const mid = (rect: LabelState) => [rect.x + rect.w / 2, rect.y + rect.h / 2] as const
  // a boolean term the move can switch on or off
  const toggle = (was: boolean, now: boolean, weight: number) =>
    was === now ? 0 : now ? weight : -weight
  const full_delta = (
    labels: LabelState[],
    anchors: AnchorInfo[],
    changed_idx: number,
    old_state: LabelState,
    new_state: LabelState,
    obstacle_overlap = (_rect: LabelState) => 0,
  ): number => {
    const { overlap, marker, leader_cross, leader_text, distance } = all_weights
    const { x: axis_x, y: axis_y } = anchors[new_state.anchor_idx]
    const [old_cx, old_cy] = mid(old_state)
    const [new_cx, new_cy] = mid(new_state)
    let delta =
      distance *
        (Math.hypot(new_cx - axis_x, new_cy - axis_y) -
          Math.hypot(old_cx - axis_x, old_cy - axis_y)) +
      all_weights.bounds *
        (rect_out_of_bounds_area(new_state, bounds) -
          rect_out_of_bounds_area(old_state, bounds))
    for (const { x: coord_x, y: coord_y, radius } of anchors) {
      delta +=
        marker *
        (rect_circle_overlap(new_state, coord_x, coord_y, radius) -
          rect_circle_overlap(old_state, coord_x, coord_y, radius))
    }
    delta += marker * (obstacle_overlap(new_state) - obstacle_overlap(old_state))
    for (const [jdx, other] of labels.entries()) {
      if (jdx === changed_idx) continue
      const { x: neighbor_x, y: neighbor_y } = anchors[other.anchor_idx]
      const [offset_x, offset_y] = mid(other)
      const other_leader = [neighbor_x, neighbor_y, offset_x, offset_y] as const
      delta +=
        overlap * (rect_overlap_area(new_state, other) - rect_overlap_area(old_state, other))
      delta += toggle(
        segments_intersect(axis_x, axis_y, old_cx, old_cy, ...other_leader),
        segments_intersect(axis_x, axis_y, new_cx, new_cy, ...other_leader),
        leader_cross,
      )
      delta += toggle(
        segment_rect_intersects(axis_x, axis_y, old_cx, old_cy, other),
        segment_rect_intersects(axis_x, axis_y, new_cx, new_cy, other),
        leader_text,
      )
      delta += toggle(
        segment_rect_intersects(neighbor_x, neighbor_y, offset_x, offset_y, old_state),
        segment_rect_intersects(neighbor_x, neighbor_y, offset_x, offset_y, new_state),
        leader_text,
      )
    }
    return delta
  }

  // The rejection is only sound if it never changes the number, hence exact equality rather
  // than a tolerance: skipped terms are provably zero. Small spreads pack labels together so
  // the rejection rarely fires, large ones space them out so it almost always does.
  test.each(
    [2, 8, 25].flatMap((count) => [40, 300].map((spread) => [count, spread] as const)),
  )(`matches a full pairwise evaluation (%i labels, spread %i)`, (label_count, spread) => {
    const random = seeded_random(12_345)

    for (let trial = 0; trial < 60; trial++) {
      const anchors = Array.from({ length: label_count }, () => ({
        x: 200 + (random() - 0.5) * spread,
        y: 150 + (random() - 0.5) * spread,
        radius: 2 + random() * 6,
      }))
      const labels = anchors.map((anchor, idx) => ({
        x: anchor.x + (random() - 0.5) * 60,
        y: anchor.y + (random() - 0.5) * 60,
        w: 20 + random() * 90,
        h: 10 + random() * 24,
        anchor_idx: idx,
      }))
      const changed_idx = Math.floor(random() * label_count)
      const old_state = { ...labels[changed_idx] }
      const new_state = {
        ...old_state,
        x: old_state.x + (random() - 0.5) * 300,
        y: old_state.y + (random() - 0.5) * 300,
      }
      // The index skips whole buckets and the box test then rejects single labels, so both
      // have to clear the same bar: either could silently drop a term.
      const args = [labels, anchors, changed_idx, old_state, new_state] as const
      expect(delta_energy(...args, all_weights)).toBe(full_delta(...args))
    }
  })

  // The solver keeps one index across the whole anneal and re-buckets each accepted move, so
  // score a long chain of moves through a single index: a move left un-bucketed, or a stale
  // bucket, drops neighbours that the full evaluation still counts. Obstacle changes come from
  // a per-label cache as in the solver, which must price them exactly like fresh queries.
  test.each([40, 300])(`stays exact across accepted moves (spread %i)`, (spread) => {
    const random = seeded_random(777)
    const anchors = Array.from({ length: 30 }, () => ({
      x: 200 + (random() - 0.5) * spread,
      y: 150 + (random() - 0.5) * spread,
      radius: 2 + random() * 6,
    }))
    const labels = anchors.map((anchor, idx) => ({
      x: anchor.x + 5,
      y: anchor.y - 6,
      w: 20 + random() * 60,
      h: 12,
      anchor_idx: idx,
    }))
    const obstacles = Array.from({ length: 60 }, () => ({
      x: 200 + (random() - 0.5) * spread,
      y: 150 + (random() - 0.5) * spread,
      radius: 2 + random() * 14,
    }))
    const obstacle_overlap = create_obstacle_grid(obstacles, 12)
    const neighbors = create_neighbor_index(anchors)
    neighbors.place_all(labels)
    const obstacle_energy = labels.map(obstacle_overlap)
    for (let move = 0; move < 300; move++) {
      const changed_idx = Math.floor(random() * labels.length)
      const old_state = { ...labels[changed_idx] }
      const new_state = {
        ...old_state,
        x: old_state.x + (random() - 0.5) * 160,
        y: old_state.y + (random() - 0.5) * 160,
      }
      const args = [labels, anchors, changed_idx, old_state, new_state] as const
      const new_obstacle = obstacle_overlap(new_state)
      const change = new_obstacle - obstacle_energy[changed_idx]
      const delta = compute_delta_energy(...args, change, all_weights, bounds, neighbors)
      expect(delta).toBe(full_delta(...args, obstacle_overlap))
      if (random() < 0.6) {
        Object.assign(labels[changed_idx], { x: new_state.x, y: new_state.y })
        obstacle_energy[changed_idx] = new_obstacle
        neighbors.place(labels[changed_idx])
      }
    }
  })

  // The obstacle grid only skips markers that can't reach a rect: its sum matches a full scan,
  // exactly when one cell holds them all, as cells keep their markers in input order
  test(`obstacle grid overlap matches a brute-force scan`, () => {
    const random = seeded_random(7)
    const obstacles = Array.from({ length: 500 }, () => {
      const [at_x, at_y, radius] = [400, 300, 12].map((scale) => random() * scale)
      return { x: at_x, y: at_y, radius }
    })
    const overlap = create_obstacle_grid(obstacles, 10)
    const one_cell = create_obstacle_grid(obstacles, 1000)
    for (let trial = 0; trial < 200; trial++) {
      const [left, top, rect_w, rect_h] = [440, 340, 80, 20].map((scale) => random() * scale)
      const rect = make_rect(left - 20, top - 20, rect_w, rect_h)
      let brute = 0
      for (const { x: at_x, y: at_y, radius } of obstacles)
        brute += rect_circle_overlap(rect, at_x, at_y, radius)
      expect(overlap(rect)).toBeCloseTo(brute, 9)
      expect(one_cell(rect)).toBe(brute)
    }
    expect(create_obstacle_grid([], 10)(make_rect(0, 0, 10, 10))).toBe(0)
  })
})

// === compute_label_positions (integration) ===

// Identity pixel scale shifted by `shift` (a pan slides every anchor by the same amount)
const offset_scale = (shift: number): PlotScaleFn => {
  const scale = ((val: number | Date) =>
    (typeof val === `number` ? val : val.getTime()) + shift) as PlotScaleFn
  scale.invert = (val: number) => val - shift
  scale.domain = (() => [0, 100]) as PlotScaleFn[`domain`]
  scale.range = (() => [0, 400]) as PlotScaleFn[`range`]
  return scale
}
const identity_scale = offset_scale(0)

const default_scales = {
  x: identity_scale,
  x2: identity_scale,
  y: identity_scale,
  y2: identity_scale,
}

const default_bounds = {
  width: 400,
  height: 300,
  pad: { t: 10, b: 10, l: 10, r: 10 },
}

const default_config: LabelPlacementConfig = {
  sa_iterations: 500,
  max_labels: 300,
  leader_line_threshold: 15,
}

type LabeledPoint = {
  x: number
  y: number
  text: string
  point_offset?: { x: number; y: number }
}

function make_labeled_series(
  points: LabeledPoint[],
  label: Partial<NonNullable<InternalPoint[`point_label`]>> = {},
): LabelSeries[] {
  const series = {
    x: points.map((point) => point.x),
    y: points.map((point) => point.y),
    point_style: { fill: `blue`, radius: 4 },
    filtered_data: points.map((point, idx) => ({
      x: point.x,
      y: point.y,
      series_idx: 0,
      point_idx: idx,
      point_style: { fill: `blue`, radius: 4 },
      point_label: { text: point.text, auto_placement: true, font_size: `10px`, ...label },
      point_offset: point.point_offset,
    })),
  }
  return [series]
}

// Default scales and bounds for every case below, so tests read as points plus the one config
// knob they exercise. Pass a prebuilt series to place_series when a case tweaks point fields.
const place_series = (
  series: LabelSeries[],
  config = default_config,
  scales = default_scales,
  offsets?: LabelWarmStart,
) => compute_label_positions(series, config, scales, default_bounds, { warm_start: offsets })

const place = (points: LabeledPoint[], config = default_config) =>
  place_series(make_labeled_series(points), config)

// Unset options keep their defaults: no font_size sizes a label at the 10px ScatterPoint draws
// (not text-metrics' 12px, which placed it too far out), and an `undefined` weight (a spread
// config) no longer turns every score NaN, freezing labels at their first candidates
const sized_points = [labeled(100, 100, `Alpha`), labeled(104, 102, `Beta`)]
test.each([
  [`font_size`, { font_size: undefined }, default_config],
  [`weights`, {}, { ...default_config, weights: { overlap: undefined, marker: undefined } }],
])(`unset %s is placed with its default`, (_name, label, config) => {
  expect(place_series(make_labeled_series(sized_points, label), config)).toEqual(
    place(sized_points),
  )
})

// A series on the secondary axes anchors to the x2/y2 scales, not x/y
test.each([
  [{}, 0, 0],
  [{ x_axis: `x2` }, 30, 0],
  [{ y_axis: `y2` }, 0, 30],
  [{ x_axis: `x2`, y_axis: `y2` }, 30, 30],
] as const)(`series %j anchors labels to its own scales`, (axes, delta_x, delta_y) => {
  const point = labeled(100, 100, `A`)
  const [base] = Object.values(place([point]))
  const [shifted] = Object.values(
    place_series([{ ...make_labeled_series([point])[0], ...axes }], default_config, {
      x: identity_scale,
      x2: offset_scale(30),
      y: identity_scale,
      y2: offset_scale(30),
    }),
  )
  expect(shifted.x - base.x).toBeCloseTo(delta_x, 6)
  expect(shifted.y - base.y).toBeCloseTo(delta_y, 6)
})

function place_and_expect_finite(
  points: LabeledPoint[],
  config = default_config,
): Record<string, { x: number; y: number }> {
  const result = place(points, config)
  expect(Object.keys(result)).toHaveLength(points.length)
  for (const pos of Object.values(result)) {
    expect(Number.isFinite(pos.x) && Number.isFinite(pos.y)).toBe(true)
  }
  return result
}

const estimate_label_width = (text: string, font_size = 10): number =>
  estimate_label_size(text, `${font_size}px`).width

describe(`compute_label_positions`, () => {
  // a marker (labeled if given text) as series data, so cases can mix in unlabeled ones
  const obstacle = (x_pos: number, y_pos: number, idx: number, text = ``, radius = 10) => ({
    x: x_pos,
    y: y_pos,
    series_idx: 0,
    point_idx: idx,
    point_style: { radius },
    point_label: text ? { text, auto_placement: true, font_size: `10px` } : undefined,
  })

  // The anneal is seeded, so a crowded scene lands on exactly one layout. Pinning it catches
  // changes the energy tests can't see, like an accepted move the neighbour index never
  // re-buckets: scoring later moves against stale buckets walks the anneal elsewhere.
  test(`places a seeded crowded scene exactly as before`, () => {
    const points = Array.from({ length: 12 }, (_, idx) => ({
      x: 40 + (idx % 4) * 6,
      y: 50 + Math.floor(idx / 4) * 5,
      text: `label-${idx}`,
    }))
    const positions = place(points, { ...default_config, sa_iterations: 200 })
    const rounded = Object.fromEntries(
      Object.entries(positions).map(([key, { x, y }]) => [
        key,
        [x, y].map((val) => Number(val.toFixed(3))),
      ]),
    )
    expect(rounded).toEqual({
      '0-0': [40, 36],
      '0-1': [157.885, 36.703],
      '0-2': [40.597, 109.005],
      '0-3': [116.694, 22.548],
      '0-4': [98.435, 58.9],
      '0-5': [102.75, 70.999],
      '0-6': [53.202, 22.849],
      '0-7': [92, 45],
      '0-8': [40.637, 127.448],
      '0-9': [45.124, 70.198],
      '0-10': [46.835, 93.893],
      '0-11': [97.891, 106.403],
    })
  })

  // Same for a scene crowded with unlabeled bubbles, cold and after a warm pan: every obstacle
  // term the anneal scores (cached per label and per candidate) has to match a fresh query
  test(`places a seeded bubble scene exactly as before, cold and warm`, () => {
    const bubble = (idx: number, text = ``, radius = 4) =>
      obstacle(20 + ((idx * 37) % 360), 20 + ((idx * 53) % 260), idx, text, radius)
    const labels = Array.from({ length: 6 }, (_, idx) => bubble(idx * 7, `bubble-${idx}`))
    const bubbles = Array.from({ length: 120 }, (_, idx) =>
      bubble(idx * 7 + 3, ``, 3 + ((idx * 11) % 18)),
    )
    const series = [{ filtered_data: [...labels, ...bubbles] }]
    const config = { ...default_config, sa_iterations: 200 }
    const warm_start: LabelWarmStart = new Map()
    const cold = place_series(series, config, default_scales, warm_start)
    const panned = { ...default_scales, x: offset_scale(7) }
    const warm = place_series(series, config, panned, warm_start)
    const as_pairs = (positions: typeof cold) =>
      Object.fromEntries(Object.entries(positions).map(([key, { x, y }]) => [key, [x, y]]))
    expect(as_pairs(cold)).toEqual({
      '0-0': [60.686517703200934, 58.46197271494287],
      '0-7': [296.8527126318789, 110.90356388844248],
      '0-14': [174.71971261925984, 227.6329464819436],
      '0-21': [40, 91],
      '0-28': [337.9137348093272, 187.72515870579525],
      '0-35': [214.302861901991, 35.56590592923615],
    })
    expect(as_pairs(warm)).toEqual({
      '0-0': [60.13721851543316, 56.51831058684891],
      '0-7': [303.246082987784, 111.84244095752399],
      '0-14': [180.72837068044623, 227.07491848974604],
      '0-21': [50.31569279686813, 83.84997683426674],
      '0-28': [344.9137348093272, 187.72515870579525],
      '0-35': [225.11884287733415, 32.940320762643964],
    })
  })

  test(`returns empty for empty series or disabled auto_placement`, () => {
    expect(place_series([])).toEqual({})

    const disabled = make_labeled_series([labeled(10, 10, `A`), labeled(20, 20, `B`)])
    for (const point of disabled[0].filtered_data ?? [])
      point.point_label = { text: point.point_label?.text, auto_placement: false }
    expect(place_series(disabled)).toEqual({})
  })

  test(`translates automatic label positions with point offsets`, () => {
    const config = { ...default_config, sa_iterations: 0 }
    const unshifted = place([labeled(100, 100, `A`)], config)[`0-0`]
    const shifted = place(
      [{ x: 100, y: 100, text: `A`, point_offset: { x: 30, y: 20 } }],
      config,
    )[`0-0`]
    expect(shifted.x - unshifted.x).toBeCloseTo(30)
    expect(shifted.y - unshifted.y).toBeCloseTo(20)
  })

  // Every pan/zoom frame re-runs the solver, and a cold solve is O(sa_iterations x labels)
  // simulated annealing: 60 ms/frame at 50 labels, seconds at 300. Passing the previous
  // layout back in turns that into a short polish.
  describe(`warm start`, () => {
    // Well separated, so the first solve settles into a local optimum. A crowded cloud never
    // does, and the polish would keep improving it — real, but it masks the translation.
    const pan_points = [
      { x: 40, y: 40 },
      { x: 160, y: 60 },
      { x: 280, y: 40 },
      { x: 60, y: 170 },
      { x: 190, y: 200 },
      { x: 300, y: 140 },
    ].map((point, idx) => ({ ...point, text: `Label ${idx}` }))
    const shifted_scales = (shift: number) => {
      const scale = offset_scale(shift)
      return { x: scale, x2: scale, y: scale, y2: scale }
    }

    // Each frame's layout should grow out of the last one. Re-solving from scratch is free to
    // land in a different local optimum every frame, which reads as labels flickering between
    // arrangements while the user drags.
    test(`labels settle instead of churning across an interaction`, () => {
      const crowded = Array.from({ length: 14 }, (_unused, idx) =>
        labeled(30 + (idx % 5) * 22, 40 + Math.floor(idx / 5) * 26, `Label ${idx}`),
      )
      const series = make_labeled_series(crowded)
      // Offsets, not positions: a pan moves every anchor, so only the offset says whether the
      // label kept its place relative to its own point.
      const offsets_of = (
        positions: Record<string, { x: number; y: number }>,
        shift: number,
      ) =>
        Object.fromEntries(
          Object.entries(positions).map(([identifier, pos]) => {
            const point = crowded[Number(identifier.split(`-`)[1])]
            return [identifier, { x: pos.x - point.x - shift, y: pos.y - point.y - shift }]
          }),
        )
      const total_churn = (carry: LabelWarmStart | undefined) => {
        let previous: Record<string, { x: number; y: number }> | null = null
        let churn = 0
        for (let frame = 0; frame < 8; frame++) {
          const shift = frame * 4
          const solved = place_series(series, default_config, shifted_scales(shift), carry)
          const offsets = offsets_of(solved, shift)
          if (previous) {
            for (const [identifier, offset] of Object.entries(offsets)) {
              churn += Math.hypot(
                offset.x - previous[identifier].x,
                offset.y - previous[identifier].y,
              )
            }
          }
          previous = offsets
        }
        return churn
      }

      const cold_churn = total_churn(undefined)
      const warm_churn = total_churn(new Map())
      expect(warm_churn).toBeLessThan(cold_churn / 2)
    })

    test(`omitting the offsets leaves the cold solve untouched`, () => {
      const series = make_labeled_series(pan_points)
      const cold = place_series(series)
      // Same call with an empty map: nothing to warm-start from, so it must solve identically
      const seeded = place_series(series, default_config, default_scales, new Map())
      expect(seeded).toEqual(cold)
    })

    test(`explicit zero iterations disables warm annealing`, () => {
      const result = place_series(
        make_labeled_series(pan_points),
        { ...default_config, sa_iterations: 0, warm_sa_iterations: 100 },
        default_scales,
        // centred on their anchors, at the size each label is placed at
        new Map(
          pan_points.map(({ text }, idx) => [
            `0-${idx}`,
            { x: 0, y: 0, ...estimate_label_size(text, `10px`) },
          ]),
        ),
      )
      expect(result).toEqual(
        Object.fromEntries(
          pan_points.map(({ x: coord_x, y: coord_y }, idx) => [
            `0-${idx}`,
            { x: coord_x, y: coord_y },
          ]),
        ),
      )
    })

    test(`labels that leave the data are dropped from the carried offsets`, () => {
      const offsets: LabelWarmStart = new Map()
      place_series(make_labeled_series(pan_points), default_config, default_scales, offsets)
      place_series(
        make_labeled_series(pan_points.slice(0, 3)),
        default_config,
        default_scales,
        offsets,
      )
      expect(offsets.size).toBe(3) // else a long pan grows the map without bound
    })

    // A label measured after an estimated first solve (BinnedScatterPlot) or given a new font
    // keeps nothing from its old box: a cool warm polish of offsets chosen for the old size
    // left 3-96 overlapping pairs where a cold solve leaves 0-7
    test(`labels that changed size are placed afresh`, () => {
      const offsets: LabelWarmStart = new Map()
      place_series(make_labeled_series(pan_points), default_config, default_scales, offsets)
      const bigger = make_labeled_series(pan_points, { font_size: `16px` })
      expect(place_series(bigger, default_config, default_scales, offsets)).toEqual(
        place_series(bigger),
      )
    })

    // A warm re-solve runs warm_sa_iterations, not the cold sa_iterations budget: the carried
    // layout must come out identical whatever cold budget the config names
    test(`warm re-solve ignores the cold iteration budget`, () => {
      const series = make_labeled_series(
        Array.from({ length: 20 }, (_unused, idx) =>
          labeled((idx % 5) * 9 + 5, Math.floor(idx / 5) * 18 + 5, `Label ${idx}`),
        ),
      )
      const cold_config = { ...default_config, sa_iterations: 300 }
      const warm_solve = (sa_iterations: number) => {
        const offsets: LabelWarmStart = new Map()
        place_series(series, cold_config, shifted_scales(0), offsets)
        return place_series(
          series,
          { ...default_config, sa_iterations, warm_sa_iterations: 20 },
          shifted_scales(1),
          offsets,
        )
      }
      const cold = place_series(series, cold_config, shifted_scales(1))
      expect(warm_solve(300)).toEqual(warm_solve(50))
      expect(warm_solve(300)).not.toEqual(cold)
    })
  })

  test(`well-separated labels stay near their anchors`, () => {
    const anchors = [labeled(50, 50, `A`), labeled(200, 200, `B`)]
    const result = place_and_expect_finite(anchors)
    for (const [idx, key] of Object.keys(result).entries()) {
      const dist = Math.hypot(result[key].x - anchors[idx].x, result[key].y - anchors[idx].y)
      expect(dist).toBeLessThan(40)
    }
  })

  // Labels must clear markers as drawn: a size-scaled radius larger than point_style.radius,
  // unlabeled points' markers, and markers whose label max_neighbors culled
  // a 6 px grid of unlabeled markers from (12, 12)
  const grid_points = (count: number, cols: number, radius: number) =>
    Array.from({ length: count }, (_, idx) =>
      obstacle(12 + (idx % cols) * 6, 12 + Math.floor(idx / cols) * 6, idx + 9, ``, radius),
    )
  // where Alpha's label sits with nothing in the way: right of its radius-4 marker, which is
  // where every case but the first puts a radius-10 obstacle
  const right_x = 100 + 8 + estimate_label_width(`Alpha`) / 2
  test.each([
    { name: `drawn reach`, extra: [], reach: 16 },
    { name: `unlabeled marker`, extra: [obstacle(right_x, 98, 1)] },
    // undrawn points (a line-only series) don't count toward the carpet limit
    {
      name: `unlabeled marker among undrawn points`,
      extra: [obstacle(right_x, 98, 1), ...grid_points(5000, 60, 0)],
    },
    {
      name: `culled label's marker`,
      extra: [
        obstacle(right_x, 98, 1, `B`),
        obstacle(140, 90, 2, `C`),
        obstacle(140, 106, 3, `D`),
      ],
      config: { max_neighbors: { count: 1, radius: 30 } },
    },
  ])(`label clears the $name`, ({ extra, reach, config }) => {
    const [center_x, center_y] = reach ? [100, 100] : [right_x, 98]
    const series = make_labeled_series([labeled(100, 100, `Alpha`)])
    series[0].filtered_data?.push(...extra)
    const positions = compute_label_positions(
      series,
      { ...default_config, ...config },
      default_scales,
      default_bounds,
      reach ? { marker_reach: () => reach } : {},
    )
    expect(Object.keys(positions)).toEqual([`0-0`])
    const { width, height } = estimate_label_size(`Alpha`, `10px`)
    const { x: label_x, y: label_y } = positions[`0-0`]
    const label_rect = make_rect(label_x - width / 2, label_y - height / 2, width, height)
    expect(rect_circle_overlap(label_rect, center_x, center_y, reach ?? 10)).toBe(0)
  })

  // markers carpeting the plot can't be dodged, so placement ignores them rather than pay
  // for an anneal that can't succeed: the label lands where it would on an empty plot. The
  // limit is max_markers_per_label (default 2) markers per label area of the 380 x 280 px view,
  // minus the labels themselves. `carpet` sets the marker count: that limit plus `extra`.
  test.each([
    {
      name: `at the default limit dodge`,
      limit: undefined,
      carpet: 2,
      extra: 0,
      ignored: false,
    },
    {
      name: `past the default limit ignore`,
      limit: undefined,
      carpet: 2,
      extra: 1,
      ignored: true,
    },
    { name: `at a raised limit dodge`, limit: 4, carpet: 4, extra: 0, ignored: false },
    { name: `past a raised limit ignore`, limit: 4, carpet: 4, extra: 1, ignored: true },
    {
      name: `under an Infinity limit dodge`,
      limit: Infinity,
      carpet: 4,
      extra: 1,
      ignored: false,
    },
  ])(`markers $name them`, ({ limit, carpet, extra, ignored }) => {
    const series = make_labeled_series([labeled(100, 30, `Alpha`)])
    const alone = place_series(series)
    const { width, height } = estimate_label_size(`Alpha`, `10px`)
    const count = Math.floor((carpet * 380 * 280) / (width * height) - 1) + extra
    series[0].filtered_data?.push(...grid_points(count, 63, 2))
    // an explicit `undefined` (a spread config) keeps the default
    const placed = place_series(series, { ...default_config, max_markers_per_label: limit })
    if (ignored) expect(placed).toEqual(alone)
    else expect(placed).not.toEqual(alone)
  })

  // 0 ignores even a lone unlabeled marker sitting where the label would go
  test(`max_markers_per_label 0 ignores a lone unlabeled marker`, () => {
    const series = make_labeled_series([labeled(100, 100, `Alpha`)])
    const alone = place_series(series)
    series[0].filtered_data?.push(obstacle(right_x, 98, 1))
    expect(place_series(series)).not.toEqual(alone)
    expect(place_series(series, { ...default_config, max_markers_per_label: 0 })).toEqual(
      alone,
    )
  })

  test.each([-1, NaN, -Infinity])(
    `max_markers_per_label %s throws`,
    (max_markers_per_label) => {
      const series = make_labeled_series([labeled(100, 100, `Alpha`)])
      expect(() => place_series(series, { ...default_config, max_markers_per_label })).toThrow(
        `max_markers_per_label must be >= 0, got ${max_markers_per_label}`,
      )
    },
  )

  test(`falls back to clamped offset when exceeding max_labels`, () => {
    // Points spread across the plot, including near edges
    const points = Array.from({ length: 10 }, (_, idx) =>
      labeled(idx * 40, idx * 30, `P${idx}`),
    )
    points.push(labeled(380, 150, `RR`)) // its label (380 + 8 + ~22px > max_x=390) clamps
    const result = place_and_expect_finite(points, { ...default_config, max_labels: 5 })
    // Positions are label centres, like solved ones: every whole label stays within the plot
    // bounds (pad=10 each side), the one at the left edge included
    const label_h = 12 // 10px font * 1.2 line height
    for (const [idx, pos] of Object.values(result).entries()) {
      const half_w = estimate_label_width(points[idx].text) / 2
      expect(pos.x - half_w).toBeGreaterThanOrEqual(10)
      expect(pos.x + half_w).toBeLessThanOrEqual(390)
      expect(pos.y - label_h / 2).toBeGreaterThanOrEqual(10)
      expect(pos.y + label_h / 2).toBeLessThanOrEqual(290)
    }
    // Interior labels sit right of their marker (radius 4 + gap 4), not centred on it
    const mid_key = Object.keys(result)[3]
    expect(result[mid_key].x).toBe(points[3].x + 8 + estimate_label_width(`P3`) / 2)
    expect(result[mid_key].y).toBe(points[3].y - label_h / 2 + 4)
    // the right-edge label ends exactly at max_x
    expect(result[`0-10`].x).toBe(390 - estimate_label_width(`RR`) / 2)
  })

  test(`candidate_gap controls candidate distance from marker radius`, () => {
    const series = make_labeled_series([labeled(100, 100, `A`)])
    const gap_at = (candidate_gap: number) =>
      place_series(series, { ...default_config, sa_iterations: 0, candidate_gap })[`0-0`]
    const [no_gap, large_gap] = [gap_at(0), gap_at(20)]

    expect(Math.hypot(no_gap.x - 100, no_gap.y - 100)).toBeLessThan(
      Math.hypot(large_gap.x - 100, large_gap.y - 100),
    )
  })

  test(`SA minimizes bounding-box overlap for dense cluster`, () => {
    const points = [
      labeled(100, 100, `Alpha`),
      labeled(102, 101, `Beta`),
      labeled(99, 103, `Gamma`),
      labeled(101, 99, `Delta`),
      labeled(103, 102, `Epsilon`),
      labeled(98, 100, `Zeta`),
    ]
    const result = place_and_expect_finite(points, { ...default_config, sa_iterations: 2000 })
    const entries = Object.entries(result)

    const font_size = 10
    const label_rects = entries.map(([_key, pos], idx) => {
      const label_width = estimate_label_width(points[idx].text, font_size)
      const label_height = font_size * 1.2
      return make_rect(
        pos.x - label_width / 2,
        pos.y - label_height / 2,
        label_width,
        label_height,
      )
    })

    let total_overlap = 0
    for (let idx = 0; idx < label_rects.length; idx++) {
      for (let jdx = idx + 1; jdx < label_rects.length; jdx++) {
        total_overlap += rect_overlap_area(label_rects[idx], label_rects[jdx])
      }
    }
    expect(total_overlap).toBeLessThan(50)
  })

  const cluster_points = Array.from({ length: 6 }, (_, idx) =>
    labeled(100 + idx, 100 + idx, `C${idx}`),
  )
  const cull_points = [...cluster_points, labeled(350, 50, `Lonely`)]
  const all_label_ids = cull_points.map((_point, idx) => `0-${idx}`)

  test.each([
    { label: `disabled culling keeps all`, max_neighbors: undefined, kept: all_label_ids },
    {
      label: `tight budget culls dense cluster, keeps isolated`,
      max_neighbors: { count: 1, radius: 30 },
      kept: [`0-6`],
    },
    {
      label: `generous budget keeps all`,
      max_neighbors: { count: 5, radius: 30 },
      kept: all_label_ids,
    },
    {
      label: `small radius keeps all`,
      max_neighbors: { count: 1, radius: 1 },
      kept: all_label_ids,
    },
  ])(`max_neighbors $label`, ({ max_neighbors, kept }) => {
    const result = place(cull_points, { ...default_config, max_neighbors })
    expect(Object.keys(result).toSorted()).toEqual([...kept].toSorted())
  })

  // A kept non-finite anchor poisons every delta, so no move ever beats `delta < 0` and the
  // whole scene freezes at its greedy positions -- not just the offending label.
  test.each([
    [`NaN`, NaN],
    [`Infinity`, Infinity],
  ])(`drops %s anchors without disturbing the rest`, (_name, bad) => {
    const good: LabeledPoint[] = [labeled(20, 20, `A`), labeled(26, 24, `B`)]
    const poisoned = place([good[0], labeled(bad, 30, `X`), good[1]])
    expect(Object.keys(poisoned)).toEqual([`0-0`, `0-2`])
    expect(Object.values(poisoned)).toEqual(Object.values(place(good)))
  })

  test(`negative label size and marker radius clamp to zero`, () => {
    const place_sized = (width: number, height: number, radius: number) => {
      const series = make_labeled_series([labeled(20, 20, `A`), labeled(30, 25, `B`)])
      for (const point of series[0].filtered_data ?? []) {
        point.point_label = { ...point.point_label, size: { width, height } }
        point.point_style = { ...point.point_style, radius }
      }
      return place_series(series)
    }
    expect(place_sized(-40, -12, -5)).toEqual(place_sized(0, 0, 0))
  })

  test(`high distance weight keeps labels closer to anchors than high overlap weight`, () => {
    const anchors = [labeled(50, 50, `A`), labeled(52, 51, `B`)]
    const weighted = (weights: LabelPlacementConfig[`weights`]) =>
      place(anchors, { ...default_config, weights })

    const avg_dist = (res: Record<string, { x: number; y: number }>) => {
      const positions = Object.values(res)
      const dist_sum = positions.reduce(
        (sum, pos, idx) => sum + Math.hypot(pos.x - anchors[idx].x, pos.y - anchors[idx].y),
        0,
      )
      return dist_sum / positions.length
    }

    expect(avg_dist(weighted({ distance: 100, overlap: 0 }))).toBeLessThan(
      avg_dist(weighted({ distance: 0, overlap: 100 })),
    )
  })
})
