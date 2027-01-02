import type { Vec2 } from '#lib/math.ts'
import { axis_transform } from '#lib/plot/core/interactions.ts'
import type { Rect } from '#lib/plot/core/layout.ts'
import type { NumericColumn, RefLineStyle, ScaleType } from '#lib/plot/core/types.ts'
import type { CsvSeries } from '#lib/plot/core/utils/chart-export.ts'
import { contours } from 'd3-contour'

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

// SVG path of the lines where the values cross `level`, linear in pixels between cell centers and
// straight on from the outer ones to the grid's edges. Lines stop at missing cells.
export function heatmap_contour(
  { x_edges, y_edges, x_centers, y_centers, values }: HeatmapGrid,
  level: number,
  x_scale: (val: number) => number,
  y_scale: (val: number) => number,
): string {
  if (!Number.isFinite(level))
    throw new RangeError(`heatmap.contours needs finite levels, got ${level}`)
  const with_rim = <Item>(cells: Item[]) => [cells[0], ...cells, cells[cells.length - 1]]
  const grid = with_rim(
    values.map((row) => with_rim(Array.from(row, (val) => (is_present(val) ? val : NaN)))),
  )
  const xs = [x_edges[0], ...x_centers, x_edges[x_edges.length - 1]].map(x_scale)
  const ys = [y_edges[0], ...y_centers, y_edges[y_edges.length - 1]].map(y_scale)
  // Unsmoothed ring vertices lie midway between two cells. Null where one is missing, or past the
  // grid, around which d3 closes its rings.
  const crossing = ([x, y]: number[]): string | null => {
    const [col, next_col] = [Math.ceil(x - 1), Math.floor(x)]
    const [row, next_row] = [Math.ceil(y - 1), Math.floor(y)]
    const from = grid[row]?.[col]
    const frac = (level - from) / (grid[next_row]?.[next_col] - from)
    if (Number.isNaN(frac)) return null
    const px_x = xs[col] + frac * (xs[next_col] - xs[col])
    const px_y = ys[row] + frac * (ys[next_row] - ys[row])
    return `${Number(px_x.toFixed(2))},${Number(px_y.toFixed(2))}`
  }
  const rings = contours()
    .size([xs.length, ys.length])
    .smooth(false)
    .contour(grid.flat(), level)
  const paths = rings.coordinates.flat().flatMap((ring) => {
    const points = ring.slice(1).map(crossing)
    const gap = points.indexOf(null)
    if (gap === -1) return `M${points.join(`L`)}Z`
    // from a gap on, each run of points is a line
    const runs = [...points.slice(gap), ...points.slice(0, gap)].map((point) => point ?? `|`)
    const lines = runs.join(`L`).match(/[^L|]+(?:L[^L|]+)+/g) ?? []
    return lines.map((line) => `M${line}`)
  })
  return paths.join(``)
}
