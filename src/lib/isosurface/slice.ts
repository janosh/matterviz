// Plane slicing for volumetric data: trilinear samples along an hkl or Cartesian plane
import { clamp } from 'svelte-widgets/utils'
import type { Vec2, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import { lower_corner, upper_corner, type ScalarGridArray } from './grid.ts'
import { type DisplayRange, sanitize_display_range, UNIT_CELL_RANGE } from './sampling.ts'
import type { VolumeSliceSettings } from './slice-settings.ts'
import type { RemoteVolume, VolumeSource, VolumetricData } from './types.ts'

export { upsample_volume } from './spline.ts'

const PLANE_TOLERANCE = 1e-9
const DEFAULT_MAX_PIXELS = 1024 * 1024

export const volume_center = (volume: VolumeSource): Vec3 =>
  math.add(volume.origin, math.create_frac_to_cart(volume.lattice)([0.5, 0.5, 0.5]))

// Cartesian slice point, defaulting to the volume center, else the origin
export const resolve_slice_cartesian_point = (
  point: Vec3 | undefined,
  volume?: VolumeSource,
): Vec3 => point ?? (volume ? volume_center(volume) : [0, 0, 0])

export interface CartesianPlane {
  point: Vec3 // absolute Cartesian point on the plane
  normal: Vec3 // Cartesian plane normal (normalization is handled internally)
  up?: Vec3 // optional preferred in-plane orientation
}

export interface PlaneSliceOptions {
  resolution?: number | Vec2 // scalar = longest side, tuple = exact [width, height]
  max_pixels?: number
  fractional_bounds?: DisplayRange
}

interface SliceQuery {
  volume_id: string
  plane: CartesianPlane
  resolution: Vec2 // exact [width, height] after applying the pixel budget
}

export interface SliceRequest extends SliceQuery {
  signal: AbortSignal // stays client-side
}

// The viewer reconstructs clipping and range from the sampled plane.
export interface SliceSamples extends SliceQuery {
  data: ScalarGridArray
}

export type SliceProvider = (request: SliceRequest) => Promise<SliceSamples | null>

interface SliceLayout {
  width: number
  height: number
  point: Vec3
  normal: Vec3
  u_axis: Vec3
  v_axis: Vec3
  u_range: Vec2
  v_range: Vec2
  polygon: Vec2[] // exact convex cell/plane intersection in local (u, v)
}

export interface SliceResult extends SliceLayout {
  data: ScalarGridArray // row-major [height * width]
  mask: Uint8Array // 1 inside the exact cell/plane intersection, 0 outside
  min: number
  max: number
}

// Maps unit-cube corners to the Cartesian corners of the cell block spanning `bounds`
const bounded_cell_corner = (volume: VolumeSource, bounds: DisplayRange) => {
  const frac_to_cart = math.create_frac_to_cart(volume.lattice)
  return (unit: Vec3): Vec3 =>
    math.add(volume.origin, frac_to_cart(unit.map((bit, axis) => bounds[axis][bit]) as Vec3))
}

const plane_basis = (normal: Vec3, up_vector?: Vec3): [Vec3, Vec3] => {
  if (!up_vector) return math.compute_in_plane_basis(normal)
  const normal_projection = math.dot(up_vector, normal)
  const projected = math.subtract(up_vector, math.scale(normal, normal_projection))
  if (Math.hypot(...projected) < PLANE_TOLERANCE) return math.compute_in_plane_basis(normal)
  const u_axis = math.normalize_vec(projected)
  return [u_axis, math.cross_3d(normal, u_axis)]
}

// Edges as flat [start_u, start_v, delta_u, delta_v] quadruples, so the per-pixel test below
// reads typed scalars (the same doubles the polygon's Vec2 arithmetic would produce)
const polygon_edges = (polygon: Vec2[]): Float64Array => {
  const edges = new Float64Array(polygon.length * 4)
  for (const [point_idx, start] of polygon.entries()) {
    const end = polygon[(point_idx + 1) % polygon.length]
    edges.set([start[0], start[1], end[0] - start[0], end[1] - start[1]], point_idx * 4)
  }
  return edges
}

// Inside (or within PLANE_TOLERANCE of) a convex polygon: no edge may see the point on the
// opposite side from another
const point_in_convex_polygon = (u_coord: number, v_coord: number, edges: Float64Array) => {
  let orientation = 0
  for (let edge_idx = 0; edge_idx < edges.length; edge_idx += 4) {
    const cross =
      edges[edge_idx + 2] * (v_coord - edges[edge_idx + 1]) -
      edges[edge_idx + 3] * (u_coord - edges[edge_idx])
    if (cross <= PLANE_TOLERANCE && cross >= -PLANE_TOLERANCE) continue
    const current_orientation = cross > 0 ? 1 : -1
    if (orientation && current_orientation !== orientation) return false
    orientation = current_orientation
  }
  return true
}

// u extent of a convex polygon along the line v = v_coord (all of u when the line misses
// it), only as a starting guess for the exact test
const polygon_row_extent = (v_coord: number, edges: Float64Array): Vec2 => {
  let [u_min, u_max] = [Infinity, -Infinity]
  for (let edge_idx = 0; edge_idx < edges.length; edge_idx += 4) {
    const fraction = (v_coord - edges[edge_idx + 1]) / edges[edge_idx + 3]
    if (!(fraction >= 0 && fraction <= 1)) continue // also skips horizontal edges (NaN, ±∞)
    const u_coord = edges[edge_idx] + fraction * edges[edge_idx + 2]
    u_min = Math.min(u_min, u_coord)
    u_max = Math.max(u_max, u_coord)
  }
  return u_min <= u_max ? [u_min, u_max] : [-Infinity, Infinity]
}

// First index past `idx` where floor(start + index * step) leaves `floor_value`
const cell_exit = (idx: number, start: number, step: number, floor_value: number): number => {
  if (step === 0) return Infinity
  const exit =
    step > 0
      ? Math.ceil((floor_value + 1 - start) / step)
      : Math.floor((floor_value - start) / step) + 1
  return Math.max(exit, idx + 1)
}

// Trilinear samples at grid coordinates start + idx * step (idx < count) into out[offset +
// idx]. Within one cell the 8-corner blend is a cubic in idx, so each cell costs one gather and
// each pixel one Horner step. Matches trilinear_interpolate up to rounding.
function sample_grid_run(
  { periodic, values, dims }: VolumetricData,
  [start_x, start_y, start_z]: Vec3,
  [step_x, step_y, step_z]: Vec3,
  count: number,
  out: ScalarGridArray,
  offset: number,
): void {
  if (values.length === 0) return void out.fill(0, offset, offset + count)
  const [size_x, size_y, size_z] = dims
  const stride_x = size_y * size_z
  let idx = 0
  while (idx < count) {
    const at_x = start_x + idx * step_x
    const at_y = start_y + idx * step_y
    const at_z = start_z + idx * step_z
    const [floor_x, floor_y, floor_z] = [Math.floor(at_x), Math.floor(at_y), Math.floor(at_z)]
    const end = Math.min(
      count,
      cell_exit(idx, start_x, step_x, floor_x),
      cell_exit(idx, start_y, step_y, floor_y),
      cell_exit(idx, start_z, step_z, floor_z),
    )
    // periodic cells wrap; finite ones clamp the lower corner to n - 2 (singleton axes to 0)
    const x_0 = lower_corner(size_x, floor_x, periodic)
    const y_0 = lower_corner(size_y, floor_y, periodic)
    const z_0 = lower_corner(size_z, floor_z, periodic)
    const x_1 = upper_corner(size_x, x_0, periodic)
    const y_1 = upper_corner(size_y, y_0, periodic)
    const z_1 = upper_corner(size_z, z_0, periodic)
    // in-cell fractions at idx: periodic cells start at the unwrapped floor, finite ones at
    // the clamped lower corner
    const ax = at_x - (periodic ? floor_x : x_0)
    const ay = at_y - (periodic ? floor_y : y_0)
    const az = at_z - (periodic ? floor_z : z_0)
    const c000 = values[x_0 * stride_x + y_0 * size_z + z_0]
    const c001 = values[x_0 * stride_x + y_0 * size_z + z_1]
    const c010 = values[x_0 * stride_x + y_1 * size_z + z_0]
    const c011 = values[x_0 * stride_x + y_1 * size_z + z_1]
    const c100 = values[x_1 * stride_x + y_0 * size_z + z_0]
    const c101 = values[x_1 * stride_x + y_0 * size_z + z_1]
    const c110 = values[x_1 * stride_x + y_1 * size_z + z_0]
    const c111 = values[x_1 * stride_x + y_1 * size_z + z_1]
    // trilinear blend as a polynomial in the in-cell fractions X, Y, Z ...
    const k_x = c100 - c000
    const k_y = c010 - c000
    const k_z = c001 - c000
    const k_xy = c110 - c100 - c010 + c000
    const k_xz = c101 - c100 - c001 + c000
    const k_yz = c011 - c010 - c001 + c000
    const k_xyz = c111 - c110 - c101 - c011 + c100 + c010 + c001 - c000
    // ... with X = ax + t * step_x (likewise Y, Z): a cubic in t = idx - segment start
    const coef_0 =
      c000 +
      k_x * ax +
      k_y * ay +
      k_z * az +
      k_xy * ax * ay +
      k_xz * ax * az +
      k_yz * ay * az +
      k_xyz * ax * ay * az
    const coef_1 =
      k_x * step_x +
      k_y * step_y +
      k_z * step_z +
      k_xy * (ax * step_y + ay * step_x) +
      k_xz * (ax * step_z + az * step_x) +
      k_yz * (ay * step_z + az * step_y) +
      k_xyz * (step_x * ay * az + ax * step_y * az + ax * ay * step_z)
    const coef_2 =
      k_xy * step_x * step_y +
      k_xz * step_x * step_z +
      k_yz * step_y * step_z +
      k_xyz * (step_x * step_y * az + step_x * ay * step_z + ax * step_y * step_z)
    const coef_3 = k_xyz * step_x * step_y * step_z
    for (let t_idx = 0; idx < end; idx++, t_idx++)
      out[offset + idx] = ((coef_3 * t_idx + coef_2) * t_idx + coef_1) * t_idx + coef_0
  }
}

const resolve_resolution = (
  resolution: number | Vec2,
  u_span: number,
  v_span: number,
  max_pixels = DEFAULT_MAX_PIXELS,
): Vec2 => {
  const at_least_2 = (count: number): number => {
    if (!Number.isSafeInteger(Math.round(count)) || count < 0)
      throw new RangeError(`Invalid slice resolution ${count}`)
    return Math.max(2, Math.round(count))
  }
  let counts: Vec2
  if (Array.isArray(resolution)) {
    counts = [at_least_2(resolution[0]), at_least_2(resolution[1])]
  } else {
    const n_longest = at_least_2(resolution)
    const longest_span = Math.max(u_span, v_span, PLANE_TOLERANCE)
    const scaled = (span: number): number => at_least_2((n_longest * span) / longest_span)
    counts = [scaled(u_span), scaled(v_span)]
  }
  const pixel_budget = Number.isFinite(max_pixels)
    ? Math.max(4, Math.floor(max_pixels))
    : DEFAULT_MAX_PIXELS
  const shrink = Math.min(1, Math.sqrt(pixel_budget / (counts[0] * counts[1])))
  if (shrink >= 1) return counts
  counts = counts.map((count) => Math.max(2, Math.floor(count * shrink))) as Vec2
  if (counts[0] * counts[1] > pixel_budget) {
    const axis = counts[0] >= counts[1] ? 0 : 1
    counts[axis] = Math.max(2, Math.floor(pixel_budget / counts[axis === 0 ? 1 : 0]))
  }
  return counts
}

// Unit normal of a plane with a finite point and a finite, non-degenerate normal, else null
const valid_unit_normal = ({ point, normal, up }: CartesianPlane): Vec3 | null =>
  math.is_finite_vec3(point) &&
  math.is_finite_vec3(normal) &&
  (up === undefined || math.is_finite_vec3(up)) &&
  Math.hypot(...normal) >= PLANE_TOLERANCE
    ? math.normalize_vec(normal)
    : null

// Cartesian corners (counter-clockwise about the normal) of the plane's cut through the cell
// block `fractional_bounds` spans: the outline sample_plane_slice fills. Empty on a miss.
export function slice_cell_polygon(
  volume: VolumeSource,
  plane: CartesianPlane,
  fractional_bounds: DisplayRange = UNIT_CELL_RANGE,
): Vec3[] {
  const normal = valid_unit_normal(plane)
  if (!normal) return []
  const corner = bounded_cell_corner(
    volume,
    sanitize_display_range(fractional_bounds, volume.periodic),
  )
  const edges = math.UNIT_CUBE_EDGES.map(([start, end]) => [corner(start), corner(end)])
  return math.plane_polyhedron_section(edges, normal, math.dot(normal, plane.point), {
    plane_tol: PLANE_TOLERANCE,
    merge_tol: PLANE_TOLERANCE,
  })
}

// Plane geometry depends only on metadata. Compute it identically for local and remote samples.
function slice_layout(
  volume: VolumeSource,
  plane: CartesianPlane,
  options: PlaneSliceOptions,
): SliceLayout | null {
  const normal = valid_unit_normal(plane)
  if (!normal) return null
  const [u_axis, v_axis] = plane_basis(normal, plane.up)
  const polygon = slice_cell_polygon(volume, plane, options.fractional_bounds).map(
    (corner): Vec2 => {
      const relative = math.subtract(corner, plane.point)
      return [math.dot(relative, u_axis), math.dot(relative, v_axis)]
    },
  )
  if (polygon.length < 3) return null

  // Sampling bounds: the (u, v) bounding box of the cell/plane intersection
  const { min, max, width: u_span, height: v_span } = math.compute_bounding_box_2d(polygon)
  const u_range: Vec2 = [min[0], max[0]]
  const v_range: Vec2 = [min[1], max[1]]
  if (u_span <= PLANE_TOLERANCE || v_span <= PLANE_TOLERANCE) return null

  const [width, height] = resolve_resolution(
    options.resolution ?? Math.max(...volume.dims),
    u_span,
    v_span,
    options.max_pixels,
  )
  return {
    width,
    height,
    point: [...plane.point],
    normal,
    u_axis,
    v_axis,
    u_range,
    v_range,
    polygon,
  }
}

// Snapshot only the sampler inputs, including when a host passes a class instance.
const copy_plane = ({ point, normal, up }: CartesianPlane): CartesianPlane => ({
  point: [...point],
  normal: [...normal],
  up: up && [...up],
})

// Compare exactly, treating +0 and -0 alike as JSON does.
const same_plane = (expected: CartesianPlane, actual: CartesianPlane): boolean =>
  ([`point`, `normal`, `up`] as const).every((key) => {
    const vector = expected[key]
    const received = actual?.[key]
    return vector === undefined
      ? received === undefined
      : math.is_finite_vec3(received) && vector.every((coord, idx) => coord === received[idx])
  })

export async function request_plane_slice(
  volume: RemoteVolume,
  plane: CartesianPlane,
  resolution: number | Vec2,
  provider: SliceProvider,
  signal: AbortSignal,
): Promise<SliceResult | null> {
  const layout = slice_layout(volume, plane, { resolution })
  if (!layout) return null
  const { width, height } = layout
  const volume_id = volume.id
  // Sliders and providers can both reuse their own vectors while the request is in flight.
  const expected_plane = copy_plane(plane)
  signal.throwIfAborted()
  const samples = await provider({
    volume_id,
    plane: copy_plane(expected_plane),
    resolution: [width, height],
    signal,
  })
  signal.throwIfAborted()
  if (samples === null) return null
  if (samples.volume_id !== volume_id || !same_plane(expected_plane, samples.plane))
    throw new RangeError(`Slice response does not match the requested field and plane`)
  const { data, resolution: dims } = samples
  if (
    !math.is_finite_vec2(dims) ||
    dims[0] !== width ||
    dims[1] !== height ||
    !(data instanceof Float32Array || data instanceof Float64Array) ||
    data.length !== width * height
  )
    throw new RangeError(`Expected a ${width}×${height} slice with one scalar per pixel`)
  return finish_slice(layout, data)
}

// On the host, cache upsample_volume(volume) per field for the viewer's coarse-grid
// smoothing. The exact dimensions come from the client. Never resize a mismatched reply.
export function sample_remote_slice(
  volume: VolumetricData,
  { volume_id, plane, resolution }: SliceQuery,
  precision: `float64` | `float32` = `float64`,
): SliceSamples | null {
  if (volume.id !== volume_id) throw new RangeError(`Wrong volume for slice ${volume_id}`)
  if (precision !== `float32` && precision !== `float64`)
    throw new RangeError(`Invalid slice precision`)
  if (!plane || !valid_unit_normal(plane)) throw new RangeError(`Invalid slice plane`)
  if (
    !math.is_finite_vec2(resolution) ||
    !resolution.every((count) => Number.isInteger(count) && count >= 2) ||
    resolution[0] * resolution[1] > DEFAULT_MAX_PIXELS
  )
    throw new RangeError(`Invalid remote slice resolution`)
  const layout = slice_layout(volume, plane, { resolution })
  if (!layout) return null
  const BufferType = precision === `float32` ? Float32Array : Float64Array
  const data = new BufferType(layout.width * layout.height).fill(Number.NaN)
  visit_slice_rows(layout, row_sampler(volume, layout, data))
  return { volume_id, plane: copy_plane(plane), resolution: [...resolution], data }
}

// Sample a scalar volume on an arbitrary absolute Cartesian plane.
export function sample_plane_slice(
  volume: VolumetricData,
  plane: CartesianPlane,
  options: PlaneSliceOptions = {},
): SliceResult | null {
  const layout = slice_layout(volume, plane, options)
  if (!layout) return null
  const data = new Float64Array(layout.width * layout.height).fill(Number.NaN)
  return finish_slice(layout, data, row_sampler(volume, layout, data))
}

type SliceRow = (start: number, end: number, u_coord: number, v_coord: number) => void

// Grid coordinates (periodic point i at i/n, finite at i/(n-1)) are affine in (u, v).
function row_sampler(
  volume: VolumetricData,
  { point, u_axis, v_axis, width, u_range }: SliceLayout,
  data: ScalarGridArray,
): SliceRow {
  const recip = math.reciprocal_lattice(volume.lattice)
  const to_grid = (cart: Vec3): Vec3 =>
    math
      .mul_3x3_vec3(recip, cart)
      .map((frac, axis) => frac * (volume.dims[axis] - (volume.periodic ? 0 : 1))) as Vec3
  const plane_grid = to_grid(math.subtract(point, volume.origin))
  const u_grid = to_grid(u_axis)
  const v_grid = to_grid(v_axis)
  const run_step = math.scale(u_grid, (u_range[1] - u_range[0]) / (width - 1))
  return (start, end, u_coord, v_coord) => {
    const run_start = math.add(
      plane_grid,
      math.scale(u_grid, u_coord),
      math.scale(v_grid, v_coord),
    )
    sample_grid_run(volume, run_start, run_step, end - start, data, start)
  }
}

// A convex polygon covers one run of each row. Local and host sampling and client
// clipping all walk the same runs, so a response never needs to carry a mask.
function visit_slice_rows(
  { width, height, u_range, v_range, polygon }: SliceLayout,
  visit: SliceRow,
): void {
  const u_step = (u_range[1] - u_range[0]) / (width - 1)
  const v_step = (v_range[1] - v_range[0]) / (height - 1)
  const edges = polygon_edges(polygon)
  const u_at = (col: number): number => u_range[0] + col * u_step
  const col_at = (u_coord: number): number =>
    clamp(Math.round((u_coord - u_range[0]) / u_step), 0, width - 1)
  for (let row = 0; row < height; row++) {
    const v_value = v_range[0] + row * v_step
    // Walk from the analytic ends to where the exact test flips.
    const inside = (col: number): boolean => point_in_convex_polygon(u_at(col), v_value, edges)
    const [u_min, u_max] = polygon_row_extent(v_value, edges)
    let first_col = col_at(u_min)
    if (inside(first_col)) while (first_col > 0 && inside(first_col - 1)) first_col--
    else while (first_col < width && !inside(first_col)) first_col++
    if (first_col >= width) continue
    let last_col = Math.max(first_col, col_at(u_max))
    if (inside(last_col)) while (last_col < width - 1 && inside(last_col + 1)) last_col++
    else while (last_col > first_col && !inside(last_col)) last_col--
    visit(row * width + first_col, row * width + last_col + 1, u_at(first_col), v_value)
  }
}

function finish_slice(
  layout: SliceLayout,
  data: ScalarGridArray,
  sample?: SliceRow,
): SliceResult {
  const mask = new Uint8Array(data.length)
  let min = Infinity
  let max = -Infinity
  visit_slice_rows(layout, (start, end, u_coord, v_coord) => {
    sample?.(start, end, u_coord, v_coord)
    mask.fill(1, start, end)
    // Keep pixel reductions in the loop's stack frame, updating the closure once per row.
    let row_min = Infinity
    let row_max = -Infinity
    for (let idx = start; idx < end; idx++) {
      const value = data[idx]
      if (!Number.isFinite(value)) {
        if (sample) data[idx] = Number.NaN
        else if (!Number.isNaN(value)) throw new RangeError(`Infinite remote slice value`)
        continue
      }
      row_min = Math.min(row_min, value)
      row_max = Math.max(row_max, value)
    }
    min = Math.min(min, row_min)
    max = Math.max(max, row_max)
  })
  return {
    ...layout,
    data,
    mask,
    min: min === Infinity ? 0 : min,
    max: max === -Infinity ? 0 : max,
  }
}

// The (h k l) plane at fraction `position` of the cell's extent along h·b₁ + k·b₂ + l·b₃, so 0
// and 1 touch the outermost corners. Null for (0 0 0) or a degenerate normal.
export function hkl_slice_plane(
  volume: VolumeSource,
  miller_indices: Vec3,
  position: number,
): CartesianPlane | null {
  if (miller_indices.every((index) => index === 0)) return null
  const plane_normal = math.miller_plane_normal(volume.lattice, miller_indices)
  if (Math.hypot(...plane_normal) < PLANE_TOLERANCE) return null // degenerate normal
  const normal = math.normalize_vec(plane_normal)
  const corner = bounded_cell_corner(volume, UNIT_CELL_RANGE)
  const projections = math.UNIT_CUBE_EDGES.flat().map((unit) => math.dot(corner(unit), normal))
  const [normal_min, normal_max] = math.array_extent(projections)
  return {
    point: math.scale(normal, normal_min + position * (normal_max - normal_min)),
    normal,
  }
}

// The plane a VolumeSliceView samples: hkl + position, or Cartesian point (default: cell center)
export const resolve_slice_plane = (
  volume: VolumeSource,
  settings: VolumeSliceSettings,
): CartesianPlane | null =>
  settings.plane_mode === `hkl`
    ? hkl_slice_plane(volume, settings.miller_indices, settings.position)
    : {
        point: resolve_slice_cartesian_point(settings.cartesian_point, volume),
        normal: settings.cartesian_normal,
        up: settings.cartesian_up,
      }
