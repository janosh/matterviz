import { is_finite_matrix3x3, is_finite_vec2, is_finite_vec3 } from '#lib/math.ts'
import { validate_scalars, validate_surface } from './provider.ts'
import { requested_slice_layout, type SliceRequest } from './slice.ts'
import {
  index_volumes,
  type IsosurfaceRequest,
  type IsosurfaceResult,
  type RemoteVolume,
  type VolumeProvider,
} from './types.ts'

type Level = Omit<IsosurfaceRequest, 'signal' | 'color_volume_id'>
type Plane = Omit<SliceRequest, 'signal'>
type Surface = Level &
  Omit<IsosurfaceResult, 'scalars'> & { colors?: Record<string, Float32Array> }

// Borrow immutable replies. Structure and display settings stay with the viewer.
export interface VolumeSnapshot {
  volumes: RemoteVolume[]
  surfaces?: Surface[]
  slices?: (Plane & { data: Float32Array })[]
}

// Hosts recompute levels and planes, so their numbers match within round-off: NumPy and the
// viewer agree on HKL planes to 1e-15 of the cell, a float32 level is within 6e-8 of its
// float64. The field, interpolation, pixel size and which optional parts exist stay exact.
type Key = { exact: string; level: number; coords: number[] }
const level_key = ({ volume_id, isovalue, interpolation, window }: Level): Key => ({
  exact: JSON.stringify([volume_id, interpolation, !window, !window?.frame]),
  level: isovalue,
  coords: [window?.range ?? [], window?.frame ?? []].flat(2),
})
// Slices depend on the normal's direction only, so compare unit normals.
const plane_key = ({ volume_id, plane: { point, normal, up }, resolution }: Plane): Key => ({
  exact: JSON.stringify([volume_id, resolution, !up]),
  level: 0,
  coords: [point, normal.map((value) => value / Math.hypot(...normal)), up ?? []].flat(),
})
const within = (left: number, right: number, rtol: number, floor: number) =>
  Math.abs(left - right) <= rtol * Math.max(floor, Math.abs(left), Math.abs(right))
// A zero level stays exact (it has no mirrored lobe). Coordinates below 1 compare absolutely.
const same_query = (left: Key, right: Key, slack = 1) =>
  left.exact === right.exact &&
  within(left.level, right.level, slack * 1e-6, 0) &&
  left.coords.length === right.coords.length &&
  left.coords.every((value, idx) => within(value, right.coords[idx], slack * 1e-9, 1))

function describe_query(query: Level | Plane) {
  if (`isovalue` in query) {
    const { isovalue, interpolation, window } = query
    return `${isovalue} (${interpolation})${window ? ` in ${JSON.stringify(window)}` : ''}`
  }
  const {
    resolution,
    plane: { point, normal, up },
  } = query
  return `${resolution.join('×')} through [${point}], normal [${normal}]${up ? `, up [${up}]` : ''}`
}

function lookup<Query extends Level | Plane, Entry extends Query>(
  entries: Entry[],
  key: (entry: Query) => Key,
  kind: string,
) {
  const saved = entries.map((entry) => ({ entry, key: key(entry) }))
  // Entries stay twice the tolerance apart, so no request can hit two of them.
  const duplicate = saved.some((left, idx) =>
    saved.some((right, other) => other > idx && same_query(left.key, right.key, 2)),
  )
  if (duplicate) throw new Error(`Duplicate snapshot ${kind}`)
  return (request: Query & { signal: AbortSignal }) => {
    request.signal.throwIfAborted()
    const query = key(request)
    const reply = saved.find((item) => same_query(item.key, query))?.entry
    if (reply) return reply
    const choices = entries
      .filter((entry) => entry.volume_id === request.volume_id)
      .map(describe_query)
    throw new Error(
      `Unavailable snapshot ${kind} for ${request.volume_id} at ${describe_query(request)}. Saved: ${choices.join('; ') || 'none'}`,
    )
  }
}

function validate_metadata(volume: RemoteVolume) {
  const { id, dims, lattice, origin, periodic, data_range } = volume
  if (
    `values` in volume ||
    `grid` in volume ||
    `arrays` in volume ||
    !is_finite_matrix3x3(lattice) ||
    !is_finite_vec3(origin) ||
    typeof periodic !== `boolean` ||
    !is_finite_vec3(dims) ||
    !dims.every((size) => Number.isSafeInteger(size) && size > 0) ||
    !data_range
  )
    throw new TypeError(`Expected snapshot metadata without a grid for ${id}`)
  const { min, max, abs_max, mean } = data_range
  if (![min, max, abs_max, mean].every(Number.isFinite) || min > max || abs_max < 0)
    throw new RangeError(`Invalid snapshot data range for ${id}`)
}

// The generic Object.is loop took 68 µs vs 16 µs for 5,324 vertices in Node 26.
// Mesh coordinates are finite. NaN gaps in duplicate scalar arrays must compare equal.
function same_samples(left: Float32Array, right: Float32Array) {
  if (left.length !== right.length) return false
  for (let idx = 0; idx < left.length; idx++)
    if (left[idx] !== right[idx] && !Object.is(left[idx], right[idx])) return false
  return true
}

const color_for = ({ colors }: Surface, id?: string) =>
  id && colors && Object.hasOwn(colors, id) ? colors[id] : undefined

export function create_snapshot_provider({
  volumes,
  surfaces = [],
  slices = [],
}: VolumeSnapshot): VolumeProvider {
  const fields = index_volumes(volumes)
  volumes.forEach(validate_metadata)
  if (!surfaces.length && !slices.length) throw new Error(`Empty volume snapshot`)
  const field = (id: string) => {
    const volume = fields.get(id)
    if (!volume) throw new Error(`Unknown snapshot volume ${id}`)
    return volume
  }

  const provider: VolumeProvider = {}
  for (const surface of surfaces) {
    const { volume_id, isovalue, interpolation, window, colors } = surface
    field(volume_id)
    if (
      !Number.isFinite(isovalue) ||
      ![`linear`, `cubic`].includes(interpolation) ||
      (window !== null &&
        (window?.range?.length !== 3 ||
          !window.range.every((pair) => is_finite_vec2(pair) && pair[0] < pair[1]) ||
          (window.frame !== undefined && !is_finite_matrix3x3(window.frame))))
    )
      throw new TypeError(`Invalid snapshot surface query for ${volume_id}`)
    validate_surface(surface)
    for (const [id, values] of Object.entries(colors ?? {})) {
      field(id)
      validate_scalars(values, surface.positions.length / 3, id)
    }
  }
  if (surfaces.length) {
    const surface_for = lookup(surfaces, level_key, `surface`)
    provider.geometry = async (request) => {
      const surface = surface_for(request)
      const { positions, normals, indices, lobes } = surface
      const scalars = color_for(surface, request.color_volume_id)
      return { positions, normals, indices, lobes, scalars }
    }
  }
  // Switching fields sends a copy. Only exact coordinates identify a saved color array.
  if (surfaces.some(({ colors }) => colors && Object.keys(colors).length))
    provider.scalars = async ({ volume_id, positions, signal }) => {
      signal.throwIfAborted()
      let match: Float32Array | undefined
      for (const surface of surfaces) {
        const values = color_for(surface, volume_id)
        if (!values || !same_samples(positions, surface.positions)) continue
        if (match && !same_samples(match, values))
          throw new Error(`Ambiguous snapshot colors for ${volume_id}`)
        match ??= values
      }
      if (!match)
        throw new Error(`Unavailable snapshot colors for ${volume_id} at these positions`)
      return match
    }
  for (const entry of slices) {
    const { width, height } = requested_slice_layout(field(entry.volume_id), entry)
    validate_scalars(entry.data, width * height, entry.volume_id)
  }
  if (slices.length) {
    const slice_for = lookup(slices, plane_key, `slice`)
    provider.slice = async (request) => slice_for(request).data
  }
  return provider
}
