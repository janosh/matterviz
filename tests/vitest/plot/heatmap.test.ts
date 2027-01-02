import {
  draw_heatmap,
  heatmap_cell_at,
  heatmap_contour,
  heatmap_csv_series,
  heatmap_runs,
  resolve_heatmap,
} from '#lib/plot/scatter/heatmap.ts'
import { contours } from 'd3-contour'
import { describe, expect, test, vi } from 'vite-plus/test'

describe(`resolve_heatmap`, () => {
  const row = [1, 2, 3]
  test.each([
    [`centers`, [1, 2, 4], undefined, [0.5, 1.5, 3, 5], [1, 2, 4]],
    [`descending centers`, [4, 2, 1], undefined, [5, 3, 1.5, 0.5], [4, 2, 1]],
    [`edges`, [0, 1, 3, 4], undefined, [0, 1, 3, 4], [0.5, 2, 3.5]],
    [`centers on a log axis`, [1, 100, 1e4], `log`, [0.1, 10, 1e3, 1e5], [1, 100, 1e4]],
    [`edges on a log axis`, [1, 100, 1e4, 1e6], `log`, [1, 100, 1e4, 1e6], [10, 1e3, 1e5]],
  ] as const)(`%s`, (_name, x, scale, x_edges, x_centers) => {
    const grid = resolve_heatmap({ x: [...x], y: [7], values: [row] }, { x: scale })
    const close = (values: readonly number[]) =>
      values.map((value): unknown => expect.closeTo(value, 8))
    expect(grid?.x_edges).toStrictEqual(close(x_edges))
    expect(grid?.x_centers).toStrictEqual(close(x_centers))
    expect([grid?.y_edges, grid?.y_centers]).toStrictEqual([[6.5, 7.5], [7]])
  })

  test.each([
    [{ x: [1, 2], y: [1], values: [row] }, `heatmap.x needs 3 cell centers or 4 edges`],
    [{ x: row, y: [1, 2, 3], values: [row] }, `heatmap.y needs 1 cell centers or 2 edges`],
    [{ x: [1, 3, 2], y: [1], values: [row] }, `strictly ascending or descending`],
    [{ x: [1, Number.NaN, 2], y: [1], values: [row] }, `must be finite`],
    [{ x: row, y: [1, 2], values: [row, [1]] }, `row 1 has 1 values, row 0 has 3`],
  ])(`%j throws %s`, (heatmap, message) => {
    expect(() => resolve_heatmap(heatmap)).toThrow(message)
  })

  test(`a lone center's cell is one unit wide on its axis`, () => {
    const at = (x: `log` | undefined) =>
      resolve_heatmap({ x: [0.3], y: [7], values: [[1]] }, { x })?.x_edges
    expect(at(undefined)).toStrictEqual([-0.2, 0.8])
    const [low, high] = [0.3 * Math.exp(-0.5), 0.3 * Math.exp(0.5)]
    expect(at(`log`)).toStrictEqual([expect.closeTo(low, 8), expect.closeTo(high, 8)])
  })

  test(`no cells make no grid`, () => {
    expect(resolve_heatmap({ x: [], y: [], values: [] })).toBeNull()
  })
})

// columns at x 0..1..3, rows at y 10..20..30 top down in data order
const grid = resolve_heatmap({
  x: [0, 1, 3],
  y: [10, 20, 30],
  values: [
    [1, null],
    [Number.NaN, 4],
  ],
})
if (!grid) throw new Error(`no grid`)

test.each([
  [[0.5, 15], { x: 0.5, y: 15, value: 1 }],
  [[2.9, 29], { x: 2, y: 25, value: 4 }],
  [[2, 15], null], // null
  [[0.5, 25], null], // NaN
  [[3.1, 25], null], // outside
  [[2, 9], null],
] as const)(`cell at %j is %j`, (at, expected) => {
  expect(heatmap_cell_at(grid, [...at])).toStrictEqual(expected)
})

test(`exports the present cells as one series`, () => {
  expect(heatmap_csv_series(grid)).toMatchObject({
    label: `heatmap`,
    x: [0.5, 2],
    y: [15, 25],
    extras: { color_value: [1, 4] },
  })
})

test(`runs cover each row's adjacent present cells, clipped to the unit square`, () => {
  const values = [
    [1, 2],
    [null, 4],
  ]
  // x edges 0, 1, 3 and y edges 10, 20, 30, the plot showing x 0 to 2 and y 30 to 10 downward
  const at_x = (x: number) => x / 2
  const at_y = (y: number) => (30 - y) / 20
  expect(heatmap_runs({ ...grid, values }, at_x, at_y)).toStrictEqual([
    { x: 0, y: 0.5, width: 1, height: 0.5 },
    { x: 0.5, y: 0, width: 0.5, height: 0.5 },
  ])
  // a descending x axis mirrors them, rows off the plot drop out
  expect(
    heatmap_runs(
      { ...grid, values },
      (x) => 1 - x / 2,
      (y) => y / 20,
    ),
  ).toStrictEqual([{ x: 0, y: 0.5, width: 1, height: 0.5 }])
})

test(`paints each present cell on whole device pixels, neighbours sharing edges`, () => {
  const rects: unknown[] = []
  const ctx = { fillStyle: ``, fillRect: vi.fn() }
  ctx.fillRect.mockImplementation((...rect) => rects.push([ctx.fillStyle, ...rect]))
  const filled = { ...grid, values: [[1, 2], [Number.NaN, 4]] } // oxfmt-ignore
  draw_heatmap(
    ctx as unknown as CanvasRenderingContext2D,
    filled,
    (x) => 10.3 * x,
    (y) => 100 - 2 * y, // up the screen
    (value) => `c${value}`,
    2,
  )
  // x edges 0, 20.6 and 61.8 px round to 0, 21 and 62; y edges are 160, 120 and 80 px
  expect(rects).toStrictEqual([
    [`c1`, 0, 120, 21, 40],
    [`c2`, 21, 120, 41, 40],
    [`c4`, 21, 80, 41, 40],
  ])
})

describe(`heatmap_contour`, () => {
  const contour = (
    values: (number | null)[][],
    level: number,
    scale = (val: number) => val,
  ) => {
    const centers = (count: number) => Array.from({ length: count }, (_, idx) => idx)
    const made = resolve_heatmap({
      x: centers(values[0].length),
      y: centers(values.length),
      values,
    })
    return made ? heatmap_contour(made, level, scale, scale) : null
  }
  // oxfmt-ignore
  test.each([
    [`a step runs to the grid's edges`, [[0, 1], [0, 1]], 0.5, `M0.5,-0.5L0.5,0L0.5,1L0.5,1.5`],
    [`values interpolate`, [[0, 1], [0, 1]], 0.25, `M0.25,-0.5L0.25,0L0.25,1L0.25,1.5`],
    [`a plane's line stays straight`, [[0, 1, 2], [1, 2, 3]], 1.75, `M2.25,-0.5L2,-0.25L1.75,0L1,0.75L0.75,1L0.25,1.5`],
    [`a level past the values`, [[0.1, 1]], 0, ``],
    [`a peak is a loop`, [[0, 0, 0], [0, 1, 0], [0, 0, 0]], 0.5, `M1,0.5L1.5,1L1,1.5L0.5,1Z`],
    [`missing cells end a line`, [[0, 1], [null, 1]], 0.5, `M0.5,-0.5L0.5,0`],
    [`no crossing`, [[0, 1], [0, 1]], 2, ``],
  ])(`%s`, (_name, values, level, expected) => {
    expect(contour(values, level)).toBe(expected)
  })

  test(`goes through the scales and rejects a missing level`, () => {
    expect(contour([[0, 1]], 0.5, (val) => 10 * val)).toBe(`M5,-5L5,0L5,5`)
    expect(() => contour([[0, 1]], Number.NaN)).toThrow(`needs finite levels, got NaN`)
  })

  // the center's 0.5 lies above level 0.4, connecting the two high corners, and below 0.6
  test.each([
    [0.4, /0\.6,0L1,0\.4|1,0\.4L0\.6,0/],
    [0.6, /0\.4,0L0,0\.4|0,0\.4L0\.4,0/],
  ])(`splits a saddle at level %s by its center`, (level, corner) => {
    const path = contour([[1, 0], [0, 1]], level) ?? `` // oxfmt-ignore
    expect(path).toMatch(corner)
    expect(path.split(`M`)).toHaveLength(3)
  })

  test(`crosses where d3-contour does inside the grid`, () => {
    const [n_cols, n_rows] = [23, 17]
    const field = Array.from({ length: n_rows }, (_row, row) =>
      Array.from(
        { length: n_cols },
        (_col, col) => Math.sin(col * 0.9 + row * 0.4) * Math.cos(row * 1.1 - col * 0.3),
      ),
    )
    for (const level of [-0.4, 0.05, 0.7]) {
      const own = [
        ...new Set((contour(field, level) ?? ``).split(/[MLZ]+/).filter(Boolean)),
      ].map((point) => point.split(`,`).map(Number))
      const inside = ([x, y]: number[]) =>
        x >= 0 && x <= n_cols - 1 && y >= 0 && y <= n_rows - 1
      const rings = contours()
        .size([n_cols, n_rows])
        .contour(field.flat(), level)
        .coordinates.flat(2)
      // d3's cells are centered on half integers, and it closes its rings along the border
      const theirs = rings.map(([x, y]) => [x - 0.5, y - 0.5]).filter(inside)
      const key = (point: number[]) => point.map((val) => (val + 1e-9).toFixed(2)).join(`,`)
      const unique = (found: number[][]) => [...new Set(found.map(key))].toSorted()
      expect(theirs.length).toBeGreaterThan(20)
      expect(unique(own.filter(inside))).toStrictEqual(unique(theirs))
    }
  })
})
