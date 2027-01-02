import { line_curve_factory } from '#lib/plot/core/curves.ts'
import {
  bar_path,
  interpolate_path,
  line_path,
  path_points,
  violin_path,
} from '#lib/plot/core/svg.ts'
import type { LineCurve } from '#lib/plot/core/types.ts'
import { line } from 'd3-shape'
import { describe, expect, it } from 'vite-plus/test'
import { make_rng } from '../numeric-helpers.ts'

describe(`bar_path`, () => {
  it.each([
    [0, 0, 10, 20, 0, true, `M0,0h10v20h-10Z`],
    [5, 10, 20, 30, 0, false, `M5,10h20v30h-20Z`],
    [0, 0, 10, 20, -5, true, `M0,0h10v20h-10Z`],
    [0, 0, 10, 20, NaN, true, `M0,0h10v20h-10Z`],
    // zero-extent bars never get arcs, whatever the radius
    [0, 0, 10, 0, 5, true, `M0,0h10v0h-10Z`],
  ])(
    `returns simple rect path when radius is 0, negative, NaN or the bar is flat (x=%d, y=%d, w=%d, h=%d, r=%d, vertical=%s)`,
    (coord_x, coord_y, width_value, height_value, radius, vertical, expected) => {
      expect(bar_path(coord_x, coord_y, width_value, height_value, radius, vertical)).toBe(
        expected,
      )
    },
  )

  it.each([
    [`vertical default`, undefined, false, `M10,80V25A5,5 0 0 1 15,20H45A5,5 0 0 1 50,25V80Z`],
    [`vertical top`, true, false, `M10,80V25A5,5 0 0 1 15,20H45A5,5 0 0 1 50,25V80Z`],
    [`horizontal right`, false, false, `M10,20H45A5,5 0 0 1 50,25V75A5,5 0 0 1 45,80H10Z`],
    [`vertical bottom`, true, true, `M10,20V75A5,5 0 0 0 15,80H45A5,5 0 0 0 50,75V20Z`],
    [`horizontal left`, false, true, `M50,20H15A5,5 0 0 0 10,25V75A5,5 0 0 0 15,80H50Z`],
  ])(`rounds the %s corners`, (_name, vertical, flip, expected) => {
    expect(bar_path(10, 20, 40, 60, 5, vertical, flip)).toBe(expected)
  })

  // Callers pass the configured radius unclamped; the path clamps it to half the narrower side.
  it.each([
    [`width`, 4, 60, `M10,80V22A2,2 0 0 1 12,20H12A2,2 0 0 1 14,22V80Z`],
    [`height`, 40, 3, `M10,23V21.5A1.5,1.5 0 0 1 11.5,20H48.5A1.5,1.5 0 0 1 50,21.5V23Z`],
  ])(`clamps the radius to half the bar %s`, (_side, width_value, height_value, expected) => {
    expect(bar_path(10, 20, width_value, height_value, 5, true)).toBe(expected)
  })
})

describe(`violin_path`, () => {
  const orient = (cross: number, val: number): [number, number] => [cross, val]
  it.each([
    [`both`, `M50,0L54,10L50,20L50,20L46,10L50,0Z`],
    [`positive`, `M50,0L54,10L50,20L50,20L50,0Z`],
    [`negative`, `M50,0L46,10L50,20L50,20L50,0Z`],
  ] as const)(`draws side=%s around the center and closes the path`, (side, expected) => {
    expect(violin_path([0, 10, 20], [0, 4, 0], 50, side, orient)).toBe(expected)
  })
  it(`returns an empty path for an empty grid`, () => {
    expect(violin_path([], [], 0, `both`, orient)).toBe(``)
  })
})

describe(`line_path`, () => {
  type Pt = [number, number]
  const is_finite_pt = ([x, y]: Pt) => Number.isFinite(x) && Number.isFinite(y)
  const d3_path = (points: Pt[], curve: LineCurve) =>
    line().defined(is_finite_pt).curve(line_curve_factory(curve))(points) ?? ``
  const ours = (points: Pt[], curve: LineCurve) =>
    line_path(
      points,
      line_curve_factory(curve),
      (pt) => pt[0],
      (pt) => pt[1],
      is_finite_pt,
    )
  // ties at half a thousandth, -0, values rounding to -0, past int32 thousandths, gaps
  const edge_values = [0, -0, -0.0004, 0.0005, -0.0005, 1.0005, 2.5e-7, 999.9995, 123.4565]
  const edge_values_big = [2_147_483.647, -2_147_483.648, 3e6, -7.5e9, 1e21, 0.1 + 0.2]
  const rng = make_rng(4)
  const random_points = (n_points: number, scale: number): Pt[] =>
    Array.from({ length: n_points }, (_, idx) => [
      idx * scale * 0.37 - scale,
      (rng() - 0.5) * scale,
    ])
  const cases: [string, Pt[]][] = [
    [`small px`, random_points(500, 800)],
    [`large`, random_points(200, 3e7)],
    [`edges`, edge_values.map((val, idx) => [idx + val, val])],
    [`beyond int32`, edge_values_big.map((val, idx) => [idx, val])],
    [
      `gaps`,
      [
        [0, 1],
        [1, NaN],
        [2, 3],
        [Infinity, 4],
        [4, 5],
        [5, 6.0004],
      ],
    ],
    [`single point`, [[1.23456, 7.8901]]],
    [`empty`, []],
  ]
  const curves: LineCurve[] = [
    `monotone`,
    `monotone-y`,
    `linear`,
    `step`,
    `step-before`,
    `step-after`,
    `natural`,
    `basis`,
    `cardinal`,
    `catmull-rom`,
  ]
  it.each(
    cases.flatMap(([name, points]) => curves.map((curve) => [name, curve, points] as const)),
  )(`writes d3's path text exactly (%s, %s)`, (_name, curve, points) => {
    expect(ours(points, curve)).toBe(d3_path(points, curve))
  })
})

describe(`path_points`, () => {
  it.each([
    [`a straight line`, `M0,0L3,4`, 2.5, [[0, 0], [1.5, 2], [3, 4]]], // oxfmt-ignore
    // 12 long through its control points, so in quarters: on the curve, not its chord
    [`a curve`, `M0,0C0,4,4,4,4,0`, 3, [[0, 0], [0.625, 2.25], [2, 3], [3.375, 2.25], [4, 0]]], // oxfmt-ignore
    [`a pen lift`, `M0,0L1,0M5,0L6,0`, 9, [[0, 0], [1, 0], [5, 0], [6, 0]]], // oxfmt-ignore
    [`no path`, ``, 1, []],
  ])(`%s`, (_name, path, step, expected) => {
    expect(path_points(path, step, [0, 9, 0, 9])).toStrictEqual(
      expected.map((point) => point.map((coord) => expect.closeTo(coord, 10))),
    )
  })

  it.each([`M-4e9,5L4e9,5`, `M-4e9,5C-1e9,5,1e9,5,4e9,5`])(
    `samples only the visible part of %s`,
    (path) => {
      const xs = path_points(path, 4, [0, 100, 0, 10]).map(([x]) => x)
      expect(xs.length).toBeLessThan(100)
      const gaps = [0, ...xs, 100].slice(1).map((x, idx) => x - [0, ...xs][idx])
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0)
      expect(Math.max(...gaps)).toBeLessThanOrEqual(4)
    },
  )
})

describe(`interpolate_path`, () => {
  it.each([
    [`same commands`, `M0,0L10,0`, `M0,10L10,20`, `M0,5L10,10`],
    [`a line gains points along itself`, `M0,0L10,0`, `M0,0L5,8L10,0`, `M0,0L5,4L10,0`],
    [`a line loses points`, `M0,0L5,8L10,0`, `M0,0L10,0`, `M0,0L5,4L10,0`],
    [
      `a curve splits without changing shape`,
      `M0,0C0,8,8,8,8,0`,
      `M0,0C0,4,2,6,4,6C6,6,8,4,8,0`,
      `M0,0C0,4,2,6,4,6C6,6,8,4,8,0`,
    ],
    [`a line becomes a curve`, `M0,0L4,0`, `M0,0C2,2,4,4,8,0`, `M0,0C3,1,4,2,6,0`],
    [`a curve becomes a line`, `M0,0C2,2,4,4,8,0`, `M0,0L4,0`, `M0,0L6,0`],
    [`a closed fill`, `M0,0L4,0L4,4Z`, `M0,0L8,0L8,4Z`, `M0,0L6,0L6,4Z`],
    [`the pen lifts`, `M0,0L2,0L4,0L6,0`, `M0,0L2,0M4,2L6,2`, `M0,0L2,0M4,1L6,1`],
    [
      `points added at a pen lift`,
      `M0,0L2,0M4,0L6,0`,
      `M0,0L1,0L2,0L3,0L4,0L5,0L6,0`,
      `M0,0L1,0L2,0L2.5,0L4,0L5,0L6,0`,
    ],
    [`an inner gap closes`, `M0,0L2,0Z`, `M0,0L2,0ZM4,0L6,0Z`, `M0,0L1.25,0ZM2.75,0L4,0Z`],
    [`coordinates round to 3 digits`, `M0,0L1,-1`, `M0.0001,0L2.2222,-2`, `M0,0L1.611,-1.5`],
    [`growing from nothing`, ``, `M2,0L4,0L6,0`, `M2,0L3,0L4,0`],
    [`shrinking to a point`, `M2,0L4,0L6,0`, `M2,0Z`, `M2,0L3,0L4,0`],
    [`shrinking to nothing`, `M2,0L4,0L6,0`, ``, `M2,0L3,0L4,0`],
    [`nothing to nothing`, ``, ``, ``],
  ])(`%s`, (_desc, from, to, halfway) => {
    const path_at = interpolate_path(from, to)
    expect(path_at(0.5)).toBe(halfway)
    expect(path_at(1)).toBe(to)
  })
})
