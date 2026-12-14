import {
  pareto_indices,
  pareto_staircase,
  running_best_indices,
  running_best_line,
} from '#lib/plot/core/frontier.ts'
import { describe, expect, it } from 'vite-plus/test'

type Better = `higher` | `lower`
// flat x and y lists (zipped into points) keep each table row on one line
const pts = (xs: number[], ys: number[]) => xs.map((x, idx) => ({ x, y: ys[idx] }))

describe(`running_best_indices`, () => {
  it.each<[string, number[], number[], Better, number[]]>([
    [`strict improvements all count`, [1, 2], [0.5, 0.7], `higher`, [0, 1]],
    [`regressions are skipped`, [1, 2, 3], [0.5, 0.4, 0.6], `higher`, [0, 2]],
    [`equal values are no new record`, [1, 2], [0.5, 0.5], `higher`, [0]],
    [`lower-better flips the comparison`, [1, 2, 3], [1.2, 1.5, 0.8], `lower`, [0, 2]],
    [
      `unsorted input keeps input order`,
      [3, 1, 2, 2.5],
      [0.9, 0.5, 0.7, 0.6],
      `higher`,
      [0, 1, 2],
    ],
    // equal points tie: every copy of a record point counts
    [`twins on a record both count`, [1, 2, 2], [0.5, 0.9, 0.9], `higher`, [0, 1, 2]],
    // same-x ties go best-first, whatever the input order
    [`same-x tie, better first`, [1, 2, 2], [0.5, 0.9, 0.7], `higher`, [0, 1]],
    [`same-x tie, worse first`, [1, 2, 2], [0.5, 0.7, 0.9], `higher`, [0, 2]],
    [`empty input`, [], [], `higher`, []],
  ])(`%s`, (_desc, xs, ys, better, expected) => {
    expect(running_best_indices(pts(xs, ys), better)).toEqual(expected)
  })
})

describe(`running_best_line`, () => {
  it.each<[string, number[], number[], Better, number, number[], number[]]>([
    [
      `steps at records, extends to end_x`,
      [1, 2, 3],
      [0.5, 0.4, 0.8],
      `higher`,
      5,
      [1, 3, 3, 5],
      [0.5, 0.5, 0.8, 0.8],
    ],
    [`one record extends to end_x`, [1], [0.5], `higher`, 3, [1, 3], [0.5, 0.5]],
    [`lower-better steps down`, [1, 2], [0.5, 0.3], `lower`, 2, [1, 2, 2], [0.5, 0.5, 0.3]],
  ])(`%s`, (_desc, xs, ys, better, end_x, x, y) => {
    expect(running_best_line(pts(xs, ys), better, end_x)).toEqual({ x, y })
  })

  it.each([
    [`no points`, [], [], 9],
    [`one record, end_x before it`, [2], [0.6], 1],
    [`one record, end_x at it`, [2], [0.6], 2],
  ])(`returns null without a segment (%s)`, (_desc, xs, ys, end_x) => {
    expect(running_best_line(pts(xs, ys), `higher`, end_x)).toBeNull()
  })
})

describe(`pareto_indices`, () => {
  it.each<[string, number[], number[], Better, Better, number[]]>([
    // (3, 0.7) is dominated by (2, 0.8); input order is kept
    [
      `drops dominated points`,
      [1, 2, 3, 4],
      [0.5, 0.8, 0.7, 0.9],
      `lower`,
      `higher`,
      [0, 1, 3],
    ],
    [
      `unsorted input keeps input order`,
      [4, 3, 1, 2],
      [0.9, 0.7, 0.5, 0.8],
      `lower`,
      `higher`,
      [0, 2, 3],
    ],
    [
      `axis directions flip domination`,
      [1, 2, 3, 4],
      [0.5, 0.8, 0.7, 0.9],
      `higher`,
      `lower`,
      [0, 2, 3],
    ],
    // equal points don't dominate each other, a same-x worse one is dominated
    [
      `duplicates of a frontier point all count`,
      [1, 2, 2, 2],
      [0.5, 0.8, 0.8, 0.6],
      `lower`,
      `higher`,
      [0, 1, 2],
    ],
    [`one point dominates all`, [1, 2, 3], [0.9, 0.5, 0.1], `lower`, `higher`, [0]],
    [`empty input`, [], [], `lower`, `higher`, []],
  ])(`%s`, (_desc, xs, ys, x_better, y_better, expected) => {
    expect(pareto_indices(pts(xs, ys), x_better, y_better)).toEqual(expected)
  })
})

describe(`pareto_staircase`, () => {
  // cost vs fidelity: x lower=better (e.g. wall time), y higher=better (score);
  // (3, 0.7) is dominated by (2, 0.8)
  const points = pts([1, 2, 3, 4], [0.5, 0.8, 0.7, 0.9])

  it.each([
    [`sorted input`, points],
    [
      `reversed input with duplicate and same-x ties`,
      [...points, points[1], ...pts([2, 3], [0.6, 0.8])].toReversed(),
    ],
  ])(`traces corners between non-dominated points (%s)`, (_desc, input) => {
    expect(pareto_staircase(input, `lower`, `higher`)).toEqual({
      x: [1, 2, 2, 4, 4],
      y: [0.5, 0.5, 0.8, 0.8, 0.9],
    })
  })

  it.each([
    [`horizontal`, pts([1, 2], [0.5, 0.5]), { x: [1, 2], y: [0.5, 0.5] }],
    [`vertical`, pts([1, 1], [0.9, 0.5]), { x: [1, 1], y: [0.5, 0.9] }],
  ])(`keeps a two-vertex staircase (%s)`, (_desc, input, expected) => {
    expect(pareto_staircase(input, `lower`, `higher`)).toEqual(expected)
  })

  it(`flips domination with the axis directions`, () => {
    // higher x and lower y: (2, 0.8) is now dominated by (3, 0.7)
    expect(pareto_staircase(points, `higher`, `lower`)).toEqual({
      x: [4, 3, 3, 1, 1],
      y: [0.9, 0.9, 0.7, 0.7, 0.5],
    })
  })

  // 600k points would overflow Math.max(...spread) when taking the extents
  it.each([1, 200_000])(`draws an L through an all-dominating point (%s cohorts)`, (reps) => {
    const cohort = pts([1, 2, 3], [0.9, 0.5, 0.1])
    // vertical lead-in from the worst y, horizontal tail-out to the worst x
    expect(pareto_staircase(Array(reps).fill(cohort).flat(), `lower`, `higher`)).toEqual({
      x: [1, 1, 3],
      y: [0.1, 0.9, 0.9],
    })
  })

  it.each([
    [`no points`, []],
    [`one point`, [points[0]]],
    [`identical points`, [points[0], { ...points[0] }]],
  ])(`returns null with no region to frame (%s)`, (_desc, input) => {
    expect(pareto_staircase(input, `lower`, `higher`)).toBeNull()
  })
})

it.each([NaN, Infinity, -Infinity])(`rejects non-finite coordinates (%s)`, (bad) => {
  for (const point of pts([bad, 1], [1, bad])) {
    const error = new RangeError(
      `Frontier coordinates must be finite: x=${point.x}, y=${point.y}`,
    )
    // validated before any length guard, so a lone bad point throws too
    for (const input of [[point], [{ x: 1, y: 0.5 }, point]]) {
      expect(() => pareto_staircase(input, `lower`, `higher`)).toThrow(error)
      expect(() => pareto_indices(input, `lower`, `higher`)).toThrow(error)
      expect(() => running_best_indices(input, `higher`)).toThrow(error)
      expect(() => running_best_line(input, `higher`, 9)).toThrow(error)
    }
  }
  expect(() => running_best_line(pts([1], [0.5]), `higher`, bad)).toThrow(
    new RangeError(`end_x must be finite: ${bad}`),
  )
})
