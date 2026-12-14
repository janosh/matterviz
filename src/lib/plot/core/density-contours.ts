// Gaussian kernel density contours of screen-space points, ported from layerchart's Density
// mark (itself a wrapper of d3-contour's contourDensity). The density grid is rebuilt here
// rather than via contourDensity so contour levels can be iso-proportions: the fraction of
// the gridded density mass each contour encloses (0.5 = densest half). Unlike d3's raw
// density thresholds, those mean the same thing for series of different sizes and spreads.

import { blur2 } from 'd3-array'
import { contours, type ContourMultiPolygon } from 'd3-contour'
import { quantile_unordered, sorted_numbers, type Vec2 } from '#lib/math.ts'

// Cells the series-wide level grid may hold per frame; past this its cells double, up to the
// kernel's own scale
const MAX_LEVEL_CELLS = 250_000

type DensityContourOptions = {
  width: number // grid extent in px; points are in [0, width] x [0, height]
  height: number
  bandwidth?: number // standard deviation of the Gaussian kernel in px (d3 semantics)
  cell_size?: number // grid cell size in px, rounded down to a power of two like d3
  origin?: [number, number] // px mapped to the grid's [0, 0] corner (default [0, 0])
  // Number of evenly spaced enclosed-mass fractions (4 -> 0.2, 0.4, 0.6, 0.8), or the
  // fractions themselves, each in (0, 1)
  levels?: number | readonly number[]
}

export type DensityContour = {
  fraction: number // share of the gridded density mass this contour encloses
  path: string // SVG path data, in the same px frame as the input points
}

// Size the level grid with the same power-of-two cells the blur actually uses. A zero
// cell size would otherwise never grow in the loop that keeps the grid within budget.
const grid_options = ({
  bandwidth = 20,
  cell_size = 4,
}: Pick<DensityContourOptions, `bandwidth` | `cell_size`>) => {
  if (!Number.isFinite(bandwidth) || bandwidth < 0)
    throw new RangeError(`density_grid: invalid bandwidth ${bandwidth}`)
  if (!Number.isFinite(cell_size) || cell_size < 1)
    throw new RangeError(`density_grid: invalid cell_size ${cell_size}`)
  return { bandwidth, cell_size: 2 ** Math.floor(Math.log2(cell_size)) }
}

// Point mass splatted bilinearly onto a padded grid and blurred like d3's contourDensity
// (three box blurs approximating a Gaussian of std `bandwidth`). Points with a non-finite
// coordinate or outside the padded grid are skipped. Unlike d3, the +1 neighbour of a point
// in the last column is dropped rather than wrapped into the next row's first cell.
export function density_grid(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  opts: Pick<DensityContourOptions, `width` | `height` | `bandwidth` | `cell_size` | `origin`>,
) {
  const { width, height, origin = [0, 0] } = opts
  const { bandwidth, cell_size } = grid_options(opts)
  // d3's box-blur radius whose three passes give variance r(r + 1) = bandwidth^2
  const blur_radius = (Math.sqrt(4 * bandwidth * bandwidth + 1) - 1) / 2
  const offset = blur_radius * 3 // px of padding so the blur isn't cut off
  const n_cols = Math.floor((width + offset * 2) / cell_size)
  const n_rows = Math.floor((height + offset * 2) / cell_size)
  // Row-major point mass per cell; typed, so a write past the last row drops like in d3
  const values = new Float64Array(n_cols * n_rows)
  const inv_cell = 1 / cell_size
  for (let idx = 0; idx < xs.length; idx++) {
    const grid_x = (xs[idx] - origin[0] + offset) * inv_cell
    const grid_y = (ys[idx] - origin[1] + offset) * inv_cell
    // Negated so NaN fails too
    if (!(grid_x >= 0 && grid_x < n_cols && grid_y >= 0 && grid_y < n_rows)) continue
    const col = Math.floor(grid_x)
    const row = Math.floor(grid_y)
    const frac_x = grid_x - col - 0.5
    const frac_y = grid_y - row - 0.5
    const cell = col + row * n_cols
    values[cell] += (1 - frac_x) * (1 - frac_y)
    values[cell + n_cols] += (1 - frac_x) * frac_y
    if (col + 1 < n_cols) {
      values[cell + 1] += frac_x * (1 - frac_y)
      values[cell + 1 + n_cols] += frac_x * frac_y
    }
  }
  blur2({ data: values, width: n_cols, height: n_rows }, blur_radius * inv_cell)
  return { values, n_cols, n_rows, cell_size, offset }
}

// Enclosed-mass fractions from the `levels` option, validated, deduplicated and ascending
export function density_level_fractions(
  levels: DensityContourOptions[`levels`] = 4,
): number[] {
  if (typeof levels === `number`) {
    if (!Number.isInteger(levels) || levels < 1) {
      throw new RangeError(`density levels must be a positive integer, got ${levels}`)
    }
    return Array.from({ length: levels }, (_, idx) => (idx + 1) / (levels + 1))
  }
  for (const fraction of levels) {
    if (!(fraction > 0 && fraction < 1))
      throw new RangeError(`density level fractions must lie in (0, 1), got ${fraction}`)
  }
  return sorted_numbers(new Set(levels))
}

// Density threshold whose superlevel set {cells >= threshold} holds each `fraction` of the
// grid's mass (the highest-density region). Fractions must ascend, as
// density_level_fractions returns them; NaN for all when the grid holds no mass.
export function mass_thresholds(values: Float64Array, fractions: readonly number[]): number[] {
  const sorted = values.toSorted() // native numeric ascending, swept from the top
  let total = 0
  for (const val of sorted) total += val
  if (!(total > 0)) return fractions.map(() => NaN)
  let [cumulative, cell_idx] = [0, sorted.length]
  return fractions.map((fraction) => {
    while (cell_idx > 0 && cumulative < fraction * total) cumulative += sorted[--cell_idx]
    return sorted[Math.min(cell_idx, sorted.length - 1)]
  })
}

// Both density layers use the same paired finite samples and 0.5–99.5% core. Reuse
// one scratch array for both axes since quantile selection permutes its input.
function density_core(xs: ArrayLike<number>, ys: ArrayLike<number>) {
  const indices = new Uint32Array(xs.length)
  let count = 0
  for (let idx = 0; idx < xs.length; idx++) {
    if (Number.isFinite(xs[idx]) && Number.isFinite(ys[idx])) indices[count++] = idx
  }
  if (!count) return null
  const picked: number[] = Array(count)
  const extent = (values: ArrayLike<number>): Vec2 => {
    for (let rank = 0; rank < count; rank++) picked[rank] = values[indices[rank]]
    return [quantile_unordered(picked, 0.005), quantile_unordered(picked, 0.995)]
  }
  return { finite: indices.subarray(0, count), x: extent(xs), y: extent(ys) }
}

// Densities (points per px^2) whose superlevel sets hold each fraction of the whole series'
// mass. Gridded over the series' own core extent (0.5-99.5th percentiles, so one far outlier
// can't inflate the grid) rather than the view, so panning moves contours without reshaping
// them. Past MAX_LEVEL_CELLS the grid coarsens, but never past the kernel's scale, where
// square cells would blur the levels (or collapse an axis under one-axis zoom). A series too
// large to grid that finely (zoomed far in) returns null: its contours use the view's mass.
export function level_densities(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  fractions: readonly number[],
  opts: Pick<DensityContourOptions, `bandwidth` | `cell_size`> = {},
): number[] | null {
  let { bandwidth, cell_size } = grid_options(opts)
  const core = density_core(xs, ys)
  if (!core) return fractions.map(() => NaN)
  const {
    x: [x_lo, x_hi],
    y: [y_lo, y_hi],
  } = core
  const [width, height] = [x_hi - x_lo, y_hi - y_lo]
  const pad = 6 * bandwidth // blur padding on both sides, as density_grid adds it
  const n_cells = (cell: number) => ((width + pad) / cell) * ((height + pad) / cell)
  while (n_cells(cell_size) > MAX_LEVEL_CELLS && cell_size * 2 <= Math.max(4, bandwidth)) {
    cell_size *= 2
  }
  // Negated so a non-finite extent (absurd zoom) is too large as well
  if (!(n_cells(cell_size) <= MAX_LEVEL_CELLS)) return null
  const grid = density_grid(xs, ys, {
    width,
    height,
    bandwidth,
    cell_size,
    origin: [x_lo, y_lo],
  })
  return mass_thresholds(grid.values, fractions).map((value) => value / grid.cell_size ** 2)
}

// Gaussian KDE at each point relative to the densest point (1), gridded over the points' core
// extent (0.5-99.5th percentiles, so far outliers can't squeeze the bulk into a few cells) with
// each axis' span mapped to POINT_DENSITY_PX cells, plus a margin of up to 3 kernel stds
// (half the core at most). Points beyond the margin take its edge value with the Gaussian
// falloff of their extra distance, plus their own mass (positive, for log color scales).
// `bandwidth` is the kernel std as a fraction of each span, in (0, 1]; by default Scott's rule,
// n^(-1/6) standard deviations averaged over both axes. Kernels narrower than a cell widen to
// one, below which the grid's bilinear splat distorts. Non-finite points get NaN. Within
// ~0.04 of the peak of an exact KDE (box blurs, nearest-cell sampling), so sparse tails can be
// off by half their own value: fine on a linear color scale, coarse on a log one.
const POINT_DENSITY_PX = 256
export function point_densities(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  bandwidth?: number,
): Float64Array {
  if (bandwidth !== undefined && !(bandwidth > 0 && bandwidth <= 1)) {
    throw new RangeError(`point_densities: bandwidth must be in (0, 1], got ${bandwidth}`)
  }
  // indexed loops throughout: callback array builders took ~half the time at 1M points
  const n_points = xs.length
  const out = new Float64Array(n_points).fill(NaN)
  const core = density_core(xs, ys)
  if (!core) return out
  const { finite } = core
  const n_finite = finite.length
  const max_px = POINT_DENSITY_PX - 1
  // One axis in grid px, its core mapped onto [0, max_px], plus its std over the core only,
  // so a few far outliers can't widen the kernel for the bulk
  const to_px = (vals: ArrayLike<number>, [lo, hi]: Vec2) => {
    const span = hi - lo || 1
    const scale = max_px / span
    const px = new Float64Array(n_points)
    if (!Number.isFinite(span)) {
      // Opposite extremes can overflow the subtraction. Halve before subtracting.
      const half_scale = max_px / (hi / 2 - lo / 2)
      for (let idx = 0; idx < n_points; idx++) px[idx] = (vals[idx] / 2 - lo / 2) * half_scale
    } else if (!Number.isFinite(scale)) {
      // Tiny spans can overflow the reciprocal scale. Divide the offset first.
      for (let idx = 0; idx < n_points; idx++) px[idx] = ((vals[idx] - lo) / span) * max_px
    } else {
      for (let idx = 0; idx < n_points; idx++) px[idx] = (vals[idx] - lo) * scale
    }
    return px
  }
  const px_xs = to_px(xs, core.x)
  const px_ys = to_px(ys, core.y)
  const core_std = (px: Float64Array) => {
    const clipped = (rank: number) => Math.min(Math.max(px[finite[rank]], 0), max_px)
    let [mean, variance] = [0, 0]
    for (let rank = 0; rank < n_finite; rank++) mean += clipped(rank)
    mean /= n_finite
    for (let rank = 0; rank < n_finite; rank++) variance += (clipped(rank) - mean) ** 2
    return Math.sqrt(variance / n_finite)
  }
  const bandwidth_px = Math.max(
    1,
    bandwidth === undefined
      ? ((core_std(px_xs) + core_std(px_ys)) / 2) * n_finite ** (-1 / 6)
      : bandwidth * max_px,
  )
  // density_grid's own padding replicates edge values in its blur, so it reads too high there
  const margin = Math.min(3 * bandwidth_px, POINT_DENSITY_PX / 2)
  const size = POINT_DENSITY_PX + 2 * margin
  const { values, n_cols, offset } = density_grid(px_xs, px_ys, {
    width: size,
    height: size,
    bandwidth: bandwidth_px,
    cell_size: 1,
    origin: [-margin, -margin],
  })
  const lone_point = 1 / (2 * Math.PI * bandwidth_px ** 2) // the blurred peak of unit mass
  const to_cell = (px: number) => Math.floor(px + margin + offset)
  const to_margin = (px: number) => Math.min(Math.max(px, -margin), max_px + margin)
  let max_density = 0
  for (const idx of finite) {
    const px_x = px_xs[idx]
    const px_y = px_ys[idx]
    const near_x = to_margin(px_x)
    const near_y = to_margin(px_y)
    const near = values[to_cell(near_x) + to_cell(near_y) * n_cols]
    const outside_sq = (px_x - near_x) ** 2 + (px_y - near_y) ** 2
    out[idx] = outside_sq
      ? near * Math.exp(-outside_sq / (2 * bandwidth_px ** 2)) + lone_point
      : near
    max_density = Math.max(max_density, out[idx])
  }
  for (const idx of finite) out[idx] /= max_density
  return out
}

// GeoJSON MultiPolygon -> SVG path with every coordinate mapped through `to_px` and rounded
// to 0.01 px. Holes keep d3's opposite winding, so the default nonzero fill cuts them out.
export function multipolygon_path(
  { coordinates }: Pick<ContourMultiPolygon, `coordinates`>,
  to_px: (val: number) => number = (val) => val,
): string {
  const fmt = (val: number) => Math.round(to_px(val) * 100) / 100
  let path = ``
  for (const polygon of coordinates) {
    for (const ring of polygon) {
      if (ring.length === 0) continue
      path += `M${ring.map(([x, y]) => `${fmt(x)},${fmt(y)}`).join(`L`)}Z`
    }
  }
  return path
}

// Iso-proportion density contours of the whole series (see level_densities), drawn on a grid
// over [0, width] x [0, height]. Outermost (largest enclosed fraction) first so filled layers
// stack with the densest core on top. Empty when there is no mass to contour in view.
// `densities` passes level_densities' result in, which a pan leaves unchanged.
export function density_contours(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  opts: DensityContourOptions & { densities?: readonly number[] | null },
): DensityContour[] {
  const fractions = density_level_fractions(opts.levels)
  if (xs.length === 0 || opts.width <= 0 || opts.height <= 0) return []
  const grid = density_grid(xs, ys, opts)
  const cell_area = grid.cell_size ** 2
  const levels =
    opts.densities === undefined ? level_densities(xs, ys, fractions, opts) : opts.densities
  const thresholds = levels
    ? levels.map((value) => value * cell_area)
    : mass_thresholds(grid.values, fractions)
  const contour_of = contours().size([grid.n_cols, grid.n_rows])
  // d3-contour's types want a plain array (it only indexes it)
  const values = Array.from(grid.values)
  // d3 returns rings in grid units; map them back to the caller's px frame
  const to_px = (val: number) => val * grid.cell_size - grid.offset
  const rings: DensityContour[] = []
  for (let idx = fractions.length - 1; idx >= 0; idx--) {
    if (!(thresholds[idx] > 0)) continue
    const path = multipolygon_path(contour_of.contour(values, thresholds[idx]), to_px)
    if (path) rings.push({ fraction: fractions[idx], path })
  }
  return rings
}
