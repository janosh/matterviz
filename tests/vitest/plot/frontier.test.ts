import {
  pareto_staircase,
  running_best_indices,
  running_best_line,
} from '#lib/plot/core/frontier.ts'
import { describe, expect, it } from 'vite-plus/test'

const day = (n: number) => n * 86_400_000

describe(`running_best_indices`, () => {
  it.each([
    {
      desc: `strictly improving series keeps all points`,
      points: [
        { x: day(1), y: 0.5 },
        { x: day(2), y: 0.7 },
      ],
      better: `higher` as const,
      expected: [0, 1],
    },
    {
      desc: `regressions are skipped`,
      points: [
        { x: day(1), y: 0.5 },
        { x: day(2), y: 0.4 },
        { x: day(3), y: 0.6 },
      ],
      better: `higher` as const,
      expected: [0, 2],
    },
    {
      desc: `equal values don't count as new records`,
      points: [
        { x: day(1), y: 0.5 },
        { x: day(2), y: 0.5 },
      ],
      better: `higher` as const,
      expected: [0],
    },
    {
      desc: `lower-better metrics flip the comparison`,
      points: [
        { x: day(1), y: 1.2 },
        { x: day(2), y: 1.5 },
        { x: day(3), y: 0.8 },
      ],
      better: `lower` as const,
      expected: [0, 2],
    },
    {
      desc: `unsorted input is processed in x order`,
      points: [
        { x: day(3), y: 0.9 },
        { x: day(1), y: 0.5 },
        { x: day(2), y: 0.7 },
      ],
      better: `higher` as const,
      expected: [1, 2, 0],
    },
    {
      desc: `same-x tie: only the better point defines the frontier`,
      points: [
        { x: day(1), y: 0.5 },
        { x: day(2), y: 0.9 },
        { x: day(2), y: 0.7 },
      ],
      better: `higher` as const,
      expected: [0, 1],
    },
    {
      desc: `same-x tie with the worse point first in input order`,
      points: [
        { x: day(1), y: 0.5 },
        { x: day(2), y: 0.7 },
        { x: day(2), y: 0.9 },
      ],
      better: `higher` as const,
      expected: [0, 2],
    },
    { desc: `empty input`, points: [], better: `higher` as const, expected: [] },
  ])(`$desc`, ({ points, better, expected }) => {
    expect(running_best_indices(points, better)).toEqual(expected)
  })
})

describe(`running_best_line`, () => {
  it.each([
    {
      desc: `steps at each record, skips the regression, extends to end x`,
      points: [
        { x: day(1), y: 0.5 },
        { x: day(2), y: 0.4 },
        { x: day(3), y: 0.8 },
      ],
      better: `higher` as const,
      end: day(5),
      x: [day(1), day(3), day(3), day(5)],
      y: [0.5, 0.5, 0.8, 0.8],
    },
    {
      desc: `lower-is-better steps down`,
      points: [
        { x: day(1), y: 0.5 },
        { x: day(2), y: 0.3 },
      ],
      better: `lower` as const,
      end: day(2),
      x: [day(1), day(2), day(2)],
      y: [0.5, 0.5, 0.3],
    },
    {
      desc: `end x at or before the last record adds no extension`,
      points: [{ x: day(2), y: 0.6 }],
      better: `higher` as const,
      end: day(1),
      x: [day(2)],
      y: [0.6],
    },
  ])(`$desc`, ({ points, better, end, x, y }) => {
    expect(running_best_line(points, better, end)).toEqual({ x, y })
  })
  it(`returns null without points`, () => {
    expect(running_best_line([], `higher`, day(9))).toBeNull()
  })
})

describe(`pareto_staircase`, () => {
  // cost-vs-fidelity shape: x lower=better (e.g. wall time), y higher=better (score)
  const points = [
    { x: 1, y: 0.5 }, // frontier: cheapest
    { x: 2, y: 0.8 }, // frontier: better but costlier
    { x: 3, y: 0.7 }, // dominated by (2, 0.8)
    { x: 4, y: 0.9 }, // frontier: best but most expensive
  ]

  it.each([
    { input: points },
    { input: [...points, points[1], { x: 2, y: 0.6 }, { x: 3, y: 0.8 }].toReversed() },
  ])(
    `keeps non-dominated points, handles ties, and inserts staircase corners`,
    ({ input }) => {
      const line = pareto_staircase(input, `lower`, `higher`)
      // corner at (next.x, current.y) between consecutive frontier points
      expect(line?.x).toEqual([1, 2, 2, 4, 4])
      expect(line?.y).toEqual([0.5, 0.5, 0.8, 0.8, 0.9])
    },
  )

  it.each([NaN, Infinity, -Infinity])(`rejects non-finite coordinates (%s)`, (bad) => {
    for (const point of [
      { x: bad, y: 1 },
      { x: 1, y: bad },
    ]) {
      for (const draw of [
        () => pareto_staircase([points[0], point], `lower`, `higher`),
        () => running_best_line([points[0], point], `higher`, 9),
        () => pareto_staircase([point], `lower`, `higher`), // validated before any length guard
      ]) {
        expect(draw).toThrow(
          new RangeError(`Frontier coordinates must be finite: x=${point.x}, y=${point.y}`),
        )
      }
    }
    expect(() => running_best_line([points[0]], `higher`, bad)).toThrow(RangeError)
  })

  it.each([
    { desc: `no points`, input: [] },
    { desc: `one point`, input: [points[0]] },
    { desc: `identical points`, input: [points[0], { ...points[0] }] },
  ])(`returns null with no region to frame ($desc)`, ({ input }) => {
    expect(pareto_staircase(input, `lower`, `higher`)).toBeNull()
  })

  it(`flips domination with axis directions`, () => {
    // (4, 0.9) has the best x and (1, 0.5) the best y; both remain on the frontier.
    const line = pareto_staircase(points, `higher`, `lower`)
    expect(line?.x[0]).toBe(4) // sorted best-x first under higher-is-better x
    expect(line?.y.at(-1)).toBe(0.5) // ends at the best-y point
  })

  it.each([1, 200_000])(
    `draws an L through an all-dominating point (%s repeated cohorts)`,
    (repetitions) => {
      const pts = [
        { x: 1, y: 0.9 },
        { x: 2, y: 0.5 },
        { x: 3, y: 0.1 },
      ]
      const line = pareto_staircase(
        Array.from({ length: repetitions }, () => pts).flat(),
        `lower`,
        `higher`,
      )
      // vertical lead-in from the worst-y extent, horizontal tail-out to worst-x extent
      expect(line?.x).toEqual([1, 1, 3])
      expect(line?.y).toEqual([0.1, 0.9, 0.9])
    },
  )

  it.each([
    [`empty input`, []],
    [`single point (no region to frame)`, [{ x: 1, y: 1 }]],
  ])(`returns null for %s`, (_name, pts) => {
    expect(pareto_staircase(pts, `lower`, `higher`)).toBeNull()
  })
})
