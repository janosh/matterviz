import type { SunburstLayoutOptions, SunburstSort, TreemapNode } from '#lib/plot/index.ts'
import {
  align_tiling,
  header_strip,
  lerp_rects,
  tile_rects,
  treemap_hover_veil,
} from '#lib/plot/treemap/treemap.ts'
import { compute_sunburst_layout } from '#lib/plot/core/utils/hierarchy-layout.ts'
import { DEFAULT_FONT_SPEC } from '#lib/plot/core/text-metrics.ts'
import { DEFAULTS } from '#lib/settings.ts'
import {
  corner_label_lines,
  measure_treemap_label_block,
  normalize_treemap_label_lines,
  place_treemap_label,
  wrap_label_words,
} from '#lib/plot/treemap/labels.ts'
import { describe, expect, test } from 'vite-plus/test'
import { tree } from './hierarchy-fixtures.ts'

const size = { width: 400, height: 300 }

// One-shot semantic layout + root tiling, the way the Treemap component composes them
// (it calls compute_sunburst_layout and tile_rects separately so zoom re-tiles cheaply)
const compute_treemap_layout = (
  data: TreemapNode | TreemapNode[],
  tile_size: { width: number; height: number },
  opts: Omit<SunburstLayoutOptions, `sort`> & {
    sort?: SunburstSort
    top_level_gap?: number
    padding_inner?: number
    padding_top?: number
    padding_outer?: number
  } = {},
) => {
  const {
    top_level_gap = DEFAULTS.treemap.top_level_gap,
    padding_inner = DEFAULTS.treemap.padding_inner,
    padding_top = DEFAULTS.treemap.padding_top,
    padding_outer = DEFAULTS.treemap.padding_outer,
    sort = `descending`,
    ...tree_opts
  } = opts
  const { arcs, root, max_depth } = compute_sunburst_layout(data, { sort, ...tree_opts })
  const pad = { top_level_gap, padding_inner, padding_top, padding_outer }
  const rects = tile_rects(arcs, 0, tile_size, pad)
  return { arcs, rects, root, max_depth }
}
const no_pad = { top_level_gap: 0, padding_inner: 0, padding_top: 0, padding_outer: 0 }

const area = (rect: { width: number; height: number }) => rect.width * rect.height
const all_coords_finite = (
  rects: readonly { x: number; y: number; width: number; height: number }[],
) => rects.every((rect) => [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite))

describe(`compute_treemap_layout`, () => {
  test(`reuses sunburst tree semantics and tiles areas proportional to values`, () => {
    const { arcs, rects, root, max_depth } = compute_treemap_layout(tree, size, no_pad)
    expect(root).toBe(arcs[0])
    expect(max_depth).toBe(2)
    // semantic fields come from the shared sunburst layout (ids, colors,
    // breadcrumbs); the default descending sort puts A2 (6) before A1 (4)
    expect(arcs.map((arc) => arc.id)).toStrictEqual([``, `A`, `A/A2`, `A/A1`, `B`])
    expect(arcs[3]).toMatchObject({
      label_path: [`A`, `A1`],
      fraction: expect.closeTo(0.2, 9),
      parent_fraction: expect.closeTo(0.4, 9),
    })
    // d3's squarify (golden-ratio target) tiles the 400x300 area as two 400x150
    // rows for the equal-value A/B pair; inside A's row, A2 (6) and A1 (4) sit side
    // by side at 240px and 160px. Zero padding -> areas exactly proportional.
    expect(rects.map((rect) => [rect.x, rect.y, rect.width, rect.height])).toStrictEqual(
      [
        [0, 0, 400, 300],
        [0, 0, 400, 150], // A
        [0, 0, 240, 150], // A2
        [240, 0, 160, 150], // A1
        [0, 150, 400, 150], // B
      ].map((row) => row.map((val) => expect.closeTo(val, 9))),
    )
    // opt-out restores input order
    const unsorted = compute_treemap_layout(tree, size, { ...no_pad, sort: `none` })
    expect(unsorted.arcs.map((arc) => arc.id)).toStrictEqual([``, `A`, `A/A1`, `A/A2`, `B`])
  })

  test(`hover veil covers unrelated subtrees once and preserves ancestors`, () => {
    const { arcs, rects } = compute_treemap_layout(tree, size, no_pad)
    expect(treemap_hover_veil(arcs, rects, null)).toBe(``)
    expect(treemap_hover_veil(arcs, rects, 0)).toBe(``)
    expect(treemap_hover_veil(arcs, rects, 1)).toBe(`M0,150h400v150h-400Z`)
    expect(treemap_hover_veil(arcs, rects, 3)).toBe(`M0,0h240v150h-240ZM0,150h400v150h-400Z`)
    // B dims A once, rather than painting A and both its children over one another.
    expect(treemap_hover_veil(arcs, rects, 4)).toBe(`M0,0h400v150h-400Z`)
    const zoomed = tile_rects(arcs, 1, size, no_pad)
    expect(treemap_hover_veil(arcs, zoomed, 3)).toBe(`M0,0h240v300h-240Z`)
  })

  test(`top_level_gap separates only the top-level cells of the view`, () => {
    const pad = { ...no_pad, top_level_gap: 4 }
    const { arcs, rects } = compute_treemap_layout(tree, size, pad)
    const [, rect_a, rect_a2, rect_a1, rect_b] = rects
    expect(rect_b.y - (rect_a.y + rect_a.height)).toBeCloseTo(4, 9)
    expect(rect_a1.x - (rect_a2.x + rect_a2.width)).toBeCloseTo(0, 9)
    // zoomed into A, its children are the top level
    const [, , zoomed_a2, zoomed_a1] = tile_rects(arcs, 1, size, pad)
    expect(zoomed_a1.x - (zoomed_a2.x + zoomed_a2.width)).toBeCloseTo(4, 9)
  })

  // d3 applies paddingTop after paddingOuter, so the reserved strip is the larger of the two
  test.each([
    [20, 0, 20],
    [20, 4, 20],
    [4, 10, 10],
  ])(
    `padding_top=%i, padding_outer=%i: branch children sit below a %ipx header strip, inset on other edges`,
    (padding_top, padding_outer, strip) => {
      expect(header_strip(padding_top, padding_outer)).toBe(strip)
      const opts = { ...no_pad, padding_top, padding_outer }
      const [rect_a, ...kids] = compute_treemap_layout(tree, size, opts).rects.slice(1, 4)
      expect(Math.min(...kids.map((kid) => kid.y)) - rect_a.y).toBeCloseTo(strip, 9)
      for (const kid of kids) {
        expect(kid.x).toBeGreaterThanOrEqual(rect_a.x + padding_outer)
        expect(kid.x + kid.width).toBeLessThanOrEqual(
          rect_a.x + rect_a.width - padding_outer + 1e-6,
        )
        expect(kid.y + kid.height).toBeLessThanOrEqual(
          rect_a.y + rect_a.height - padding_outer + 1e-6,
        )
      }
    },
  )

  test(`empty data, zero size and oversized padding_top produce layouts without NaN`, () => {
    expect(compute_treemap_layout([], size)).toMatchObject({ rects: [], root: null })
    const { rects } = compute_treemap_layout(tree, { width: 0, height: 300 }, no_pad)
    expect(rects.every((rect) => area(rect) === 0)).toBe(true)
    expect(all_coords_finite(rects)).toBe(true)
    // padding_top larger than a cell collapses children without NaN
    const tiny = { width: 60, height: 40 }
    expect(
      all_coords_finite(
        compute_treemap_layout(tree, tiny, { ...no_pad, padding_top: 500 }).rects,
      ),
    ).toBe(true)
  })

  test.each([
    [`NaN`, Number.NaN],
    [`Infinity`, Number.POSITIVE_INFINITY],
    [`negative`, -5],
  ])(`%s leaf values are coerced to zero-size cells, not NaN rects`, (_desc, bad_value) => {
    const { rects } = compute_treemap_layout(
      [
        { label: `good`, value: 10 },
        { label: `bad`, value: bad_value },
      ],
      size,
      no_pad,
    )
    expect(all_coords_finite(rects)).toBe(true)
    expect(area(rects[2])).toBe(0) // bad leaf collapses
    expect(area(rects[1])).toBeCloseTo(size.width * size.height, 4) // good leaf fills
  })

  test(`value_mode total: a shortfall stays unfilled, an overflow clamps to the chart`, () => {
    const total_rects = (children: TreemapNode[]) =>
      compute_treemap_layout({ label: `P`, value: 10, children }, size, {
        value_mode: `total`,
        ...no_pad,
      }).rects
    // parent worth 10, single child worth 3 -> child fills 30% of the parent cell
    const shortfall = total_rects([{ label: `c1`, value: 3 }])
    expect(area(shortfall[1])).toBeCloseTo(size.width * size.height * 0.3, 6)
    const overflow = total_rects([
      { label: `c1`, value: 8 },
      { label: `c2`, value: 4 },
    ])
    expect(all_coords_finite(overflow)).toBe(true)
    for (const rect of overflow) {
      expect(rect.x + rect.width).toBeLessThanOrEqual(size.width + 1e-6)
      expect(rect.y + rect.height).toBeLessThanOrEqual(size.height + 1e-6)
    }
  })

  test(`min_fraction bucketing carries over from the shared layout`, () => {
    const long_tail: TreemapNode[] = [
      { label: `big`, value: 82 },
      { label: `s1`, value: 3 },
      { label: `s2`, value: 3 },
      { label: `s3`, value: 12 },
    ]
    const { rects } = compute_treemap_layout(long_tail, size, {
      min_fraction: 0.05,
      ...no_pad,
    })
    // labels/is_other come from the shared layout (sunburst-layout tests); rects[3] is
    // Other (s1 + s2 = 6%)
    expect(area(rects[3])).toBeCloseTo(size.width * size.height * 0.06, 6)
  })
})

describe(`tile_rects`, () => {
  const { arcs } = compute_sunburst_layout(tree)

  test(`re-tiling a subtree fills the viewport and gives outside nodes independent zero rects`, () => {
    const rects = tile_rects(arcs, 1, size, no_pad) // zoom into A
    expect(rects[1]).toMatchObject({ x: 0, y: 0, ...size }) // A fills the viewport
    // A1/A2 split A's area 4:6
    expect(area(rects[2])).toBeCloseTo(size.width * size.height * 0.4, 6)
    expect(area(rects[3])).toBeCloseTo(size.width * size.height * 0.6, 6)
    // B (outside the zoomed subtree) collapses to a zero rect
    expect(area(rects[4])).toBe(0)
    // root (idx 0) and B (idx 4) are both outside A's subtree -> zero rects;
    // mutating one must not leak into the other (regression: shared constant)
    rects[0].width = 999
    expect(rects[4].width).toBe(0)
  })

  test.each([
    [`bad root idx`, 99],
    [`negative idx`, -1],
  ])(`returns all-zero rects for %s`, (_desc, root_idx) => {
    const rects = tile_rects(arcs, root_idx, size, no_pad)
    expect(rects).toHaveLength(arcs.length)
    expect(rects.every((rect) => area(rect) === 0)).toBe(true)
  })
})

describe(`lerp_rects`, () => {
  const from = [{ x: 0, y: 0, width: 100, height: 100 }]
  const target = [{ x: 50, y: 20, width: 200, height: 60 }]

  test.each([
    [0, from[0]],
    [1, target[0]],
    [0.5, { x: 25, y: 10, width: 150, height: 80 }],
  ])(`t=%f interpolates rects`, (fraction, expected) => {
    expect(lerp_rects(from, target, fraction)[0]).toStrictEqual(expected)
  })
})

test(`normalize_treemap_label_lines ignores nullish and empty-label array entries`, () => {
  expect(normalize_treemap_label_lines([`kept`, null, undefined, { text: `` }])).toStrictEqual(
    [{ text: `kept` }],
  )
})

describe(`place_treemap_label`, () => {
  // happy-dom has no canvas, so text-metrics' fallback measures 0.6px per character
  // per px of font size: 'label' at 10px = 30px wide, 11px tall (1.1 line height)
  const font = DEFAULT_FONT_SPEC
  const block = (
    lines: { text: string; font_scale?: number; font_weight?: number }[] = [{ text: `label` }],
    font_size = 10,
  ) => measure_treemap_label_block(lines, font_size, font)
  const base = {
    block: block(),
    header: false,
    fit: `hide` as const,
    min_font_size: 6,
    header_height: 0,
    margin: 0,
  }
  const rect = (width: number, height: number) => ({ x: 0, y: 0, width, height })

  test(`measures the widest line and stacks line heights; weight/scale per line`, () => {
    expect(block()).toMatchObject({ font_size: 10, width: 30, height: 11 })
    const two = block([
      { text: `ab`, font_scale: 0.5 },
      { text: `cd`, font_weight: 700 },
    ])
    expect(two.width).toBeCloseTo(12, 9) // 'cd' at 10px (the half-size 'ab' is 6px)
    expect(two.height).toBeCloseTo(5.5 + 11, 9)
  })

  test.each([
    { name: `fits horizontally at max size`, rect: rect(100, 50), rotated: false },
    { name: `rotates in tall-thin cells`, rect: rect(12, 100), rotated: true },
  ])(`$name`, ({ rect: cell, rotated }) => {
    const placement = place_treemap_label({ ...base, rect: cell })
    expect(placement).not.toBeNull()
    expect(Boolean(placement?.transform?.includes(`rotate(-90`))).toBe(rotated)
    expect(placement?.font_size).toBe(10)
    // the single line sits on the cell's vertical center
    expect(placement?.lines.map((line) => line.y)).toStrictEqual([cell.height / 2])
  })

  test(`leaf fitting reserves margin on every edge`, () => {
    const cell = rect(40, 12) // 30x11 block fits with margin 0 but not 4 (32x4 left)
    expect(place_treemap_label({ ...base, rect: cell })).not.toBeNull()
    expect(place_treemap_label({ ...base, rect: cell, margin: 4 })).toBeNull()
  })

  // oxfmt-ignore
  test.each([
    // 'label' at 10px = 30px wide; a 20px-wide cell gives ratio 2/3
    { name: `shrink scales to the exact fit ratio`, fit: `shrink`, width: 20, font_px: 20 / 3 },
    { name: `clip keeps the max size on overflow`, fit: `clip`, width: 3, font_px: 10 },
  ] as const)(`$name`, ({ fit, width, font_px }) => {
    // tall cell so only width constrains and rotation stays unattractive
    const placement = place_treemap_label({
      ...base,
      fit,
      header: true, // header disables the rotated candidate
      header_height: 100,
      rect: rect(width, 100),
    })
    expect(placement?.font_size).toBeCloseTo(font_px, 9)
    expect(placement?.x).toBe(0) // header labels left-align at the margin
  })

  test.each([
    { name: `hide drops overflowing labels`, opts: { rect: rect(3, 3) } },
    { name: `empty lines`, opts: { rect: rect(100, 50), block: block([]) } },
    { name: `NaN width`, opts: { rect: rect(Number.NaN, 50) } },
    { name: `zero-height sliver`, opts: { rect: rect(100, 0) } },
    { name: `header without a strip`, opts: { rect: rect(100, 50), header: true } },
  ])(`returns null for $name`, ({ opts }) => {
    expect(place_treemap_label({ ...base, ...opts })).toBeNull()
  })

  test(`min > max collapses to max; font_scale lines stack cumulatively`, () => {
    const placement = place_treemap_label({
      ...base,
      block: block([{ text: `ab`, font_scale: 0.5 }, { text: `cd` }]),
      min_font_size: 99,
      rect: rect(100, 50),
    })
    expect(placement?.font_size).toBe(10)
    // block height = (0.5 + 1) * 10 * 1.1 = 16.5, centered on y=25:
    // line 1 spans [16.75, 22.25] (center 19.5), line 2 [22.25, 33.25] (center 27.75)
    expect(placement?.lines.map((line) => line.y)).toStrictEqual([19.5, 27.75])
  })

  test.each([
    // 'label' 30x11 at 10px: line centers 5.5 below the corner plus the margin
    {
      name: `horizontal: anchored at the top-left corner`,
      cell: rect(100, 50),
      rotated: false,
    },
    // rotated in a tall thin cell: anchored at the bottom-left, rotated about it
    { name: `rotated: reads upward from the bottom-left`, cell: rect(14, 100), rotated: true },
  ])(`top-left $name`, ({ cell, rotated }) => {
    const placement = place_treemap_label({
      ...base,
      rect: cell,
      margin: 1,
      align: `top-left`,
    })
    const pivot_y = rotated ? cell.height - 1 : 1
    expect(placement).toMatchObject({ x: 1, start: true })
    expect(placement?.lines.map((line) => line.y)).toStrictEqual([pivot_y + 5.5])
    expect(placement?.transform).toBe(rotated ? `rotate(-90, 1, ${pivot_y})` : undefined)
  })

  test.each([`center`, `top-left`] as const)(
    `%s shrink rejects overflow below the minimum`,
    (align) => {
      const opts = { ...base, fit: `shrink` as const, align }
      expect(place_treemap_label({ ...opts, rect: rect(18, 12) })?.font_size).toBe(6)
      expect(place_treemap_label({ ...opts, rect: rect(12, 17) })).toBeNull()
      expect(
        place_treemap_label({ ...opts, rect: rect(17, 100), header: true, header_height: 16 }),
      ).toBeNull()
    },
  )
})

test.each([
  [`default_keys`, [`default_`, `keys`]],
  [`__init__`, [`__init__`]],
  [`test-set size`, [`test-`, `set`, `size`]],
  [`mass -2.5\u00A0kg`, [`mass`, `-2.5\u00A0kg`]],
  [`a_long_name`, [`a_`, `long_`, `name`]],
] as const)(`wraps %s at word boundaries`, (name, expected) => {
  expect(wrap_label_words(name).map((line) => line.text)).toStrictEqual(expected)
})

test.each([
  {
    name: `label+value: suffix on a dimmer line, underscore wraps, then the name alone`,
    variants: [{ text: `free_energy 20.1k` }, { text: `free_energy` }],
    expected: [
      [`free_energy`, `20.1k`],
      [`free_`, `energy`, `20.1k`],
      [`free_energy`],
      [`free_`, `energy`],
    ],
  },
  {
    name: `bare label without underscores`,
    variants: [{ text: `mace` }],
    expected: [[`mace`]],
  },
  { name: `no label`, variants: [], expected: [] },
])(`corner_label_lines $name`, ({ variants, expected }) => {
  const candidates = corner_label_lines(variants)
  expect(candidates.map((lines) => lines.map((line) => line.text))).toStrictEqual(expected)
  const suffix = candidates[0]?.at(-1)
  if (expected[0]?.length === 2)
    expect(suffix).toMatchObject({ font_scale: 0.9, opacity: 0.75 })
})

describe(`align_tiling`, () => {
  const rect = (coord_x: number) => ({ x: coord_x, y: 0, width: 10, height: 10 })
  // parent P (idx 0) with children; ids are what alignment matches on
  const arcs = (ids: string[]) =>
    ids.map((identifier, idx) => ({ id: identifier, parent_idx: idx === 0 ? null : 0 }))

  const tiling = (ids: string[], x_coords: number[]) => ({
    rects: x_coords.map(rect),
    arcs: arcs(ids),
    root_idx: 0,
  })

  test.each([
    // `b` moved from index 1 to index 2 between the two tilings
    [
      `matches by id, not position`,
      [`P`, `b`, `c`],
      [0, 10, 20],
      [`P`, `c`, `b`],
      [0, 50, 60],
      [0, 20, 10],
    ],
    // Nodes revealed by a dissolved bucket have no counterpart; starting them at their
    // parent's old rect makes them unfold out of the region the bucket occupied
    [
      `a new cell starts from its nearest surviving ancestor`,
      [`P`, `P/Other`],
      [0, 10],
      [`P`, `P/a`, `P/b`],
      [0, 30, 40],
      [0, 0, 0],
    ],
    [
      `a cell with no ancestor in the previous tiling starts where it lands`,
      [`Q`],
      [0],
      [`P`, `P/a`],
      [5, 6],
      [5, 6],
    ],
    // The realigned array is what lerp_rects consumes, which needs equal lengths
    [
      `always returns one rect per cell of the new tiling`,
      [`P`, `x`, `y`],
      [0, 10, 20],
      [`P`],
      [0],
      [0],
    ],
  ])(`%s`, (_name, prev_ids, prev_x, next_ids, next_x, expected_x) => {
    const next = tiling(next_ids, next_x)
    const { start, end } = align_tiling(tiling(prev_ids, prev_x), next)
    expect(start).toStrictEqual(expected_x.map(rect))
    expect(end).toStrictEqual(next.rects) // no zoom between these, so no camera waypoints
  })

  // Cells outside a zoom root's subtree tile to zero rects at the origin. Morphing to or from
  // those dragged every other cell into the top-left corner; they follow the camera instead.
  // Root R (400x300) has children A (left half) and B (right half), B a child B/c.
  const [view, left, right] = [
    { x: 0, y: 0, width: 400, height: 300 },
    { x: 0, y: 0, width: 200, height: 300 },
    { x: 200, y: 0, width: 200, height: 300 },
  ]
  const zero = { x: 0, y: 0, width: 0, height: 0 }
  const tree_arcs = [
    { id: `R`, parent_idx: null },
    { id: `A`, parent_idx: 0 },
    { id: `B`, parent_idx: 0 },
    { id: `B/c`, parent_idx: 2 },
  ]
  const root_view = { arcs: tree_arcs, rects: [view, left, right, right], root_idx: 0 }
  // zoomed into B: it fills the view, R and A lie outside its subtree
  const b_view = { arcs: tree_arcs, rects: [zero, zero, view, view], root_idx: 2 }

  test(`zooming in, cells leaving the view slide out past its edge, not into a corner`, () => {
    const { start, end } = align_tiling(root_view, b_view)
    expect(start).toStrictEqual([view, left, right, right])
    // the camera doubles x about B's left edge: A's span [0, 200] maps to [-400, 0], clipped
    // to a zero-width sliver on the left edge, full height; R maps to [-400, 400] -> the view
    expect(end).toStrictEqual([view, { x: 0, y: 0, width: 0, height: 300 }, view, view])
    const mid = lerp_rects(start, end, 0.5)
    expect(mid[1]).toStrictEqual({ x: 0, y: 0, width: 100, height: 300 }) // still full height
  })

  test(`zooming out, cells entering the view slide in from its edge, not out of a corner`, () => {
    const { start, end } = align_tiling(b_view, root_view)
    // B's rect in the new tiling is the right half: the camera maps it onto the old view,
    // so A (left half) starts squashed against the left edge rather than at (0, 0, 0, 0)
    expect(start).toStrictEqual([view, { x: 0, y: 0, width: 0, height: 300 }, view, view])
    expect(end).toStrictEqual(root_view.rects)
  })
})
