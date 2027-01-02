import type { Vec2 } from '#lib/math.ts'
import { axis_transform } from '#lib/plot/core/interactions.ts'
import type { Rect } from '#lib/plot/core/layout.ts'
import type { NumericColumn, RefLineStyle, ScaleType } from '#lib/plot/core/types.ts'
import type { CsvSeries } from '#lib/plot/core/utils/chart-export.ts'
import { transpose } from 'd3-array'

// Values on a rectangular grid, drawn as colored cells under a plot's lines and points
export interface PlotHeatmap {
  // Cell centers (one per column of `values`), or cell edges (one more), ascending or
  // descending. Edges lie midway between centers on the axis's scale, so log-spaced centers on
  // a log axis get cells of equal width.
  x: NumericColumn
  y: NumericColumn // as x, for the rows
  // One row per y, one value per x. Cells that are null or NaN stay transparent.
  values: readonly ArrayLike<number | null>[]
  // Lines where the values cross a level, by default black or white against the level's color
  contours?: readonly (RefLineStyle & { level: number })[]
}

// Cell edges of both axes in data coordinates and the centers the tooltip and CSV name
export interface HeatmapGrid {
  x_edges: number[]
  y_edges: number[]
  x_centers: number[]
  y_centers: number[]
  values: PlotHeatmap[`values`]
}

const is_present = (value: number | null | undefined): value is number =>
  value != null && Number.isFinite(value)

const resolve_axis = (
  name: `x` | `y`,
  coords: NumericColumn,
  n_cells: number,
  scale_type?: ScaleType,
): { edges: number[]; centers: number[] } => {
  const given = Array.from(coords)
  if (given.length !== n_cells && given.length !== n_cells + 1) {
    throw new Error(
      `heatmap.${name} needs ${n_cells} cell centers or ${n_cells + 1} edges to match values, got ${given.length}`,
    )
  }
  const direction = Math.sign(given[given.length - 1] - given[0]) || 1
  if (given.some((val, idx) => !(idx === 0 || (val - given[idx - 1]) * direction > 0))) {
    throw new Error(`heatmap.${name} must be finite and strictly ascending or descending`)
  }
  const { forward, inverse } = axis_transform(scale_type)
  const between = (from: number, to: number, frac: number) =>
    inverse(forward(from) + frac * (forward(to) - forward(from)))
  if (given.length === n_cells + 1) {
    const centers = given.slice(1).map((edge, idx) => between(given[idx], edge, 0.5))
    return { edges: given, centers }
  }
  const last = n_cells - 1
  // a lone center has no spacing to go by: one unit wide, as the axis counts them
  const edges =
    n_cells === 1
      ? [-0.5, 0.5].map((half) => inverse(forward(given[0]) + half))
      : [
          between(given[0], given[1], -0.5),
          ...given.slice(1).map((center, idx) => between(given[idx], center, 0.5)),
          between(given[last - 1], given[last], 1.5),
        ]
  return { edges, centers: given }
}

export function resolve_heatmap(
  { x, y, values }: PlotHeatmap,
  scale_types: { x?: ScaleType; y?: ScaleType } = {},
): HeatmapGrid | null {
  const n_cols = values[0]?.length ?? 0
  if (!n_cols) return null
  const ragged = values.findIndex((row) => row.length !== n_cols)
  if (ragged > 0) {
    throw new Error(
      `heatmap.values rows must be equally long: row ${ragged} has ${values[ragged].length} values, row 0 has ${n_cols}`,
    )
  }
  const cols = resolve_axis(`x`, x, n_cols, scale_types.x)
  const rows = resolve_axis(`y`, y, values.length, scale_types.y)
  return {
    x_edges: cols.edges,
    y_edges: rows.edges,
    x_centers: cols.centers,
    y_centers: rows.centers,
    values,
  }
}

// The value and center of the cell at a data position, null outside the grid or on a missing cell
export function heatmap_cell_at(
  { x_edges, y_edges, x_centers, y_centers, values }: HeatmapGrid,
  [x, y]: Vec2,
): { x: number; y: number; value: number } | null {
  const cell_idx = (edges: number[], coord: number) =>
    edges.findIndex((edge, idx) => idx > 0 && (edge - coord) * (edges[idx - 1] - coord) <= 0) -
    1
  const [col, row] = [cell_idx(x_edges, x), cell_idx(y_edges, y)]
  const value = values[row]?.[col]
  return is_present(value) ? { x: x_centers[col], y: y_centers[row], value } : null
}

// The present cells as one CSV series, a row per cell
export function heatmap_csv_series({ x_centers, y_centers, values }: HeatmapGrid): CsvSeries {
  const cells = values.flatMap((row, row_idx) =>
    Array.from(row, (value, col_idx) => ({
      x: x_centers[col_idx],
      y: y_centers[row_idx],
      value,
    })).filter(({ value }) => is_present(value)),
  )
  return {
    label: `heatmap`,
    x: cells.map((cell) => cell.x),
    y: cells.map((cell) => cell.y),
    extras: { color_value: cells.map((cell) => cell.value) },
  }
}

// Paint cells on a canvas at device pixels. Edges round to whole pixels, so neighbours neither
// overlap nor leave antialiased seams.
export function draw_heatmap(
  ctx: CanvasRenderingContext2D,
  { x_edges, y_edges, values }: HeatmapGrid,
  x_scale: (val: number) => number,
  y_scale: (val: number) => number,
  color_of: (value: number) => string,
  pixel_ratio: number,
): void {
  const x_px = x_edges.map((edge) => Math.round(x_scale(edge) * pixel_ratio))
  const y_px = y_edges.map((edge) => Math.round(y_scale(edge) * pixel_ratio))
  values.forEach((row, row_idx) => {
    const [top, bottom] = [y_px[row_idx], y_px[row_idx + 1]]
    for (let col_idx = 0; col_idx < row.length; col_idx++) {
      const value = row[col_idx]
      if (!is_present(value)) continue
      const [left, right] = [x_px[col_idx], x_px[col_idx + 1]]
      ctx.fillStyle = color_of(value)
      ctx.fillRect(
        Math.min(left, right),
        Math.min(top, bottom),
        Math.abs(right - left),
        Math.abs(bottom - top),
      )
    }
  })
}

// Each row's runs of adjacent present cells as rects in the unit square `at_x` and `at_y` map to
export const heatmap_runs = (
  { x_edges, y_edges, values }: HeatmapGrid,
  at_x: (x: number) => number,
  at_y: (y: number) => number,
): Rect[] => {
  const clamped = (fraction: number) => Math.min(Math.max(fraction, 0), 1)
  const xs = x_edges.map((edge) => clamped(at_x(edge)))
  const ys = y_edges.map((edge) => clamped(at_y(edge)))
  const runs: Rect[] = []
  for (const [row_idx, row] of values.entries()) {
    const [y_1, y_2] = [ys[row_idx], ys[row_idx + 1]]
    for (let start = 0; start < row.length; start++) {
      if (!is_present(row[start])) continue
      let end = start + 1
      while (is_present(row[end])) end++
      const [x_1, x_2] = [xs[start], xs[end]]
      const [width, height] = [Math.abs(x_2 - x_1), Math.abs(y_2 - y_1)]
      if (width && height)
        runs.push({ x: Math.min(x_1, x_2), y: Math.min(y_1, y_2), width, height })
      start = end
    }
  }
  return runs
}

// SVG path of the lines where the values cross `level` (marching squares between cell centers,
// linear in pixels). Lines run to the grid's edges, stop at missing cells and close around peaks.
export function heatmap_contour(
  { x_edges, y_edges, x_centers, y_centers, values }: HeatmapGrid,
  level: number,
  x_scale: (val: number) => number,
  y_scale: (val: number) => number,
): string {
  if (!Number.isFinite(level))
    throw new RangeError(`heatmap.contours needs finite levels, got ${level}`)
  const above = (value: number) => value >= level
  // The grid's edges lie half a cell past the outer centers. Values continue their slope there, but
  // cross the level only next to a crossing of the outer centers, so no line shows up at an edge
  const beyond = (outer: number[], inner = outer) =>
    outer.map((value, idx) => {
      const next = 1.5 * value - 0.5 * inner[idx]
      if (Number.isNaN(next)) return value
      const by_crossing = [outer[idx - 1], outer[idx + 1]]
        .filter(is_present)
        .some((side) => above(side) !== above(value))
      return above(next) === above(value) || by_crossing ? next : value
    })
  const extend = (rows: number[][]) => [
    beyond(rows[0], rows[1]),
    ...rows,
    beyond(rows[rows.length - 1], rows[rows.length - 2]),
  ]
  const present = values.map((row) =>
    Array.from(row, (value) => (is_present(value) ? value : NaN)),
  )
  const columns = extend(transpose(extend(present)))
  const grid = transpose(columns)
  const xs = [x_edges[0], ...x_centers, x_edges[x_edges.length - 1]].map(x_scale)
  const ys = [y_edges[0], ...y_centers, y_edges[y_edges.length - 1]].map(y_scale)
  // Crossings by the grid edge they lie on, which the squares on either side share, and the
  // crossings each connects to
  const points = new Map<number, string>()
  const links = new Map<number, number[]>()
  const cross = ([row_1, col_1]: Vec2, [row_2, col_2]: Vec2): number | null => {
    const [from, to] = [grid[row_1][col_1], grid[row_2][col_2]]
    if (above(from) === above(to)) return null
    const key = 2 * (row_1 * xs.length + col_1) + (row_2 - row_1)
    if (!points.has(key)) {
      const between = (start: number, end: number) =>
        Number((start + ((level - from) / (to - from)) * (end - start)).toFixed(2))
      points.set(key, `${between(xs[col_1], xs[col_2])},${between(ys[row_1], ys[row_2])}`)
      links.set(key, [])
    }
    return key
  }
  for (let row = 0; row < ys.length - 1; row++) {
    for (let col = 0; col < xs.length - 1; col++) {
      const corners = [grid[row][col], grid[row][col + 1], grid[row + 1][col], grid[row + 1][col + 1]] // oxfmt-ignore
      // most squares lie on one side of the level
      if (corners.every(above) || !corners.some(above) || corners.some(Number.isNaN)) continue
      const top = cross([row, col], [row, col + 1])
      const left = cross([row, col], [row + 1, col])
      const right = cross([row, col + 1], [row + 1, col + 1])
      const bottom = cross([row + 1, col], [row + 1, col + 1])
      // at a saddle, all four edges cross: the center's side decides which corners connect
      const center = corners.reduce((sum, value) => sum + value, 0) / 4
      const sides =
        above(center) === above(corners[0])
          ? [top, right, bottom, left]
          : [top, left, right, bottom]
      const crossed = sides.filter((key) => key !== null)
      for (let idx = 0; idx < crossed.length; idx += 2) {
        const [from, to] = [crossed[idx], crossed[idx + 1]]
        links.get(from)?.push(to)
        links.get(to)?.push(from)
      }
    }
  }
  // open lines from either end first, so what is left are loops
  const keys = [...links.keys()]
  const ends = keys.filter((key) => links.get(key)?.length === 1)
  let path = ``
  for (const start of [...ends, ...keys]) {
    let [key, next] = [start, links.get(start)?.pop()]
    if (next !== undefined) path += `M${points.get(start)}`
    while (next !== undefined) {
      const back = links.get(next) ?? []
      back.splice(back.indexOf(key), 1)
      path += next === start ? `Z` : `L${points.get(next)}`
      key = next
      next = back.pop()
    }
  }
  return path
}
