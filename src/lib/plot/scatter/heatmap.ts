import { to_rendered_rgb } from '#lib/colors/css-color.ts'
import type { Vec2 } from '#lib/math.ts'
import { axis_transform } from '#lib/plot/core/interactions.ts'
import type { Rect } from '#lib/plot/core/layout.ts'
import type { NumericColumn, RefLineStyle, ScaleType } from '#lib/plot/core/types.ts'
import { line_path } from '#lib/plot/core/svg.ts'
import type { CsvSeries } from '#lib/plot/core/utils/chart-export.ts'
import { clamp01 } from '#lib/utils.ts'
import { extent, pairs } from 'd3-array'
import { contours } from 'd3-contour'
import { curveLinear, curveLinearClosed } from 'd3-shape'
import { clamp } from 'svelte-widgets/utils'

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

// One canvas pixel as its bytes and as the 32-bit word that stores them at once
const pixel_word = new Uint32Array(1)
const pixel_bytes = new Uint8ClampedArray(pixel_word.buffer)
export const color_to_pixel = (color: string, alpha = 1): number => {
  const { r: red = 0, g: green = 0, b: blue = 0, opacity = 0 } = to_rendered_rgb(color) ?? {}
  pixel_bytes.set([red, green, blue, 255 * opacity * alpha])
  return pixel_word[0]
}

// The canvas pixel of every cell, transparent where it is missing
export const heatmap_pixels = (
  { values }: HeatmapGrid,
  color_of: (value: number) => string,
): Uint32Array[] => {
  const pixels = new Map<string, number>() // parsing colors takes longest
  return values.map((row) =>
    Uint32Array.from(row, (value) => {
      if (!is_present(value)) return 0
      const color = color_of(value)
      let pixel = pixels.get(color)
      if (pixel === undefined) pixels.set(color, (pixel = color_to_pixel(color)))
      return pixel
    }),
  )
}

// The pixels from `start` on that cells between `edges` cover, as the index of each one's cell
const covered_pixels = (edges: number[], n_pixels: number) => {
  const px = edges.map((edge) => clamp(Math.round(edge), 0, n_pixels))
  const [start = 0, end = 0] = extent(px)
  const cells = new Uint32Array(end - start)
  for (const [idx, [from, to]] of pairs(px).entries())
    if (!Number.isNaN(from - to))
      cells.fill(idx, Math.min(from, to) - start, Math.max(from, to) - start)
  return { start, cells }
}

// Paint rows of cells on a cleared canvas, given their edges in device pixels. Edges round to whole
// pixels, so neighbours neither overlap nor leave antialiased seams.
export function paint_cells(
  ctx: CanvasRenderingContext2D,
  rows: readonly Uint32Array[],
  x_edges: number[],
  y_edges: number[],
): void {
  const { width, height } = ctx.canvas
  const { start: left, cells: cols } = covered_pixels(x_edges, width)
  const { start: top, cells: row_idxs } = covered_pixels(y_edges, height)
  if (!cols.length || !row_idxs.length) return
  const image = ctx.createImageData(cols.length, row_idxs.length)
  const pixels = new Uint32Array(image.data.buffer)
  for (const [line, row_idx] of row_idxs.entries()) {
    const start = line * cols.length
    if (row_idx === row_idxs[line - 1]) pixels.copyWithin(start, start - cols.length, start)
    else
      for (let col = 0; col < cols.length; col++)
        pixels[start + col] = rows[row_idx][cols[col]]
  }
  ctx.putImageData(image, left, top)
}

// Each row's runs of adjacent present cells as rects in the unit square `at_x` and `at_y` map to
export const heatmap_runs = (
  { x_edges, y_edges, values }: HeatmapGrid,
  at_x: (x: number) => number,
  at_y: (y: number) => number,
): Rect[] => {
  const xs = x_edges.map((edge) => clamp01(at_x(edge)))
  const ys = y_edges.map((edge) => clamp01(at_y(edge)))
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

// Where a contour crosses from one cell center to the next, `frac` of the way between them. Indices
// count the grid's edges as the first and last centers.
type Crossing = { col: number; next_col: number; row: number; next_row: number; frac: number }

// The lines where the values cross `level`, straight between cell centers and on from the outer
// ones to the grid's edges. Null where one is interrupted by missing cells.
export function trace_contour({ values }: HeatmapGrid, level: number): (Crossing | null)[][] {
  if (!Number.isFinite(level))
    throw new RangeError(`heatmap.contours needs finite levels, got ${level}`)
  const with_rim = <Item>(cells: Item[]) => [cells[0], ...cells, cells[cells.length - 1]]
  const grid = with_rim(
    values.map((row) => with_rim(Array.from(row, (val) => (is_present(val) ? val : NaN)))),
  )
  // Unsmoothed ring vertices lie midway between two cells. Null where one is missing, or past the
  // grid, around which d3 closes its rings.
  const crossing = ([x, y]: number[]): Crossing | null => {
    const [col, next_col] = [Math.ceil(x - 1), Math.floor(x)]
    const [row, next_row] = [Math.ceil(y - 1), Math.floor(y)]
    const from = grid[row]?.[col]
    const frac = (level - from) / (grid[next_row]?.[next_col] - from)
    return Number.isNaN(frac) ? null : { col, next_col, row, next_row, frac }
  }
  const rings = contours()
    .size([grid[0].length, grid.length])
    .smooth(false)
    .contour(grid.flat(), level)
  return rings.coordinates.flat().map((ring) => {
    const points = ring.slice(1).map(crossing)
    const gap = Math.max(points.indexOf(null), 0)
    return [...points.slice(gap), ...points.slice(0, gap)] // a line never starts mid-way
  })
}

// SVG path of traced lines
export function contour_path(
  lines: (Crossing | null)[][],
  { x_edges, y_edges, x_centers, y_centers }: HeatmapGrid,
  x_scale: (val: number) => number,
  y_scale: (val: number) => number,
): string {
  const xs = [x_edges[0], ...x_centers, x_edges[x_edges.length - 1]].map(x_scale)
  const ys = [y_edges[0], ...y_centers, y_edges[y_edges.length - 1]].map(y_scale)
  return lines
    .map((points) =>
      line_path(
        points,
        points[0] ? curveLinearClosed : curveLinear,
        (point) =>
          point ? xs[point.col] + point.frac * (xs[point.next_col] - xs[point.col]) : 0,
        (point) =>
          point ? ys[point.row] + point.frac * (ys[point.next_row] - ys[point.row]) : 0,
        Boolean,
      ),
    )
    .join(``)
}
