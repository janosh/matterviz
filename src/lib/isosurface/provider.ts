import type { Vec2 } from '#lib/math.ts'
import { identity_token, plain_copy } from 'svelte-widgets/utils'
import { MAX_SORTED_LOBES } from './geometry.ts'
import {
  type CartesianPlane,
  finish_slice,
  slice_layout,
  type SliceProvider,
  type SliceResult,
} from './slice.ts'
import {
  is_local_volume,
  type IsosurfaceResult,
  type RemoteVolume,
  type VolumeSource,
} from './types.ts'

export const slice_sources = (volumes: VolumeSource[], provider?: SliceProvider) =>
  provider ? volumes : volumes.filter(is_local_volume)

// Both replacing a field and retargeting the same metadata object invalidate its samples.
export const field_key = (volume: VolumeSource) => `${identity_token(volume)}:${volume.id}`

export function validate_scalars(
  scalars: Float32Array | undefined,
  count: number,
  id: string,
): asserts scalars is Float32Array {
  if (!(scalars instanceof Float32Array) || scalars.length !== count)
    throw new RangeError(
      `Expected ${count} Float32 scalars for ${id}, got ${scalars?.length ?? `no`} ${scalars?.constructor.name ?? `value`}`,
    )
  if (scalars.includes(Infinity) || scalars.includes(-Infinity))
    throw new RangeError(`Infinite scalar in ${id}`)
}

// Check borrowed buffers once per reply, before allocating Three objects or swapping any
// layers. Scalars are checked when they color the surface.
export function validate_surface({
  positions,
  normals,
  indices,
  lobes,
}: IsosurfaceResult): void {
  if (
    !(positions instanceof Float32Array) ||
    !(normals instanceof Float32Array) ||
    !(indices instanceof Uint32Array) ||
    positions.length % 3 ||
    positions.length !== normals.length ||
    indices.length % 3 ||
    (indices.length === 0) !== (positions.length === 0)
  )
    throw new TypeError(`Expected matching xyz positions and normals and triangle indices`)
  const vertices = positions.length / 3
  for (let idx = 0; idx < positions.length; idx++)
    if (!Number.isFinite(positions[idx]) || !Number.isFinite(normals[idx]))
      throw new RangeError(`Nonfinite position or normal at component ${idx}`)
  // oxlint-disable-next-line typescript/prefer-for-of -- 0.09 vs 0.86 ms for 70k triangles in Node 26
  for (let idx = 0; idx < indices.length; idx++)
    if (indices[idx] >= vertices) throw new RangeError(`Invalid vertex index ${indices[idx]}`)

  if (!lobes) return
  const { offsets, spheres } = lobes
  if (
    !(offsets instanceof Uint32Array) ||
    !(spheres instanceof Float32Array) ||
    offsets.length < 2 ||
    offsets.length > MAX_SORTED_LOBES + 1 ||
    spheres.length !== 4 * (offsets.length - 1) ||
    spheres.some((value, idx) => !Number.isFinite(value) || (idx % 4 === 3 && value < 0)) ||
    offsets[0] !== 0 ||
    offsets.at(-1) !== indices.length ||
    offsets.some((offset, idx) => offset % 3 || (idx && offset <= offsets[idx - 1]))
  )
    throw new RangeError(`Invalid surface lobes`)
}

// Null when the plane misses the cell. Only the samples come from the host.
export async function request_plane_slice(
  volume: RemoteVolume,
  plane: CartesianPlane,
  resolution: number | Vec2,
  provider: SliceProvider | undefined,
  signal: AbortSignal,
): Promise<SliceResult | null> {
  const { id } = volume
  if (!provider) throw new Error(`Missing slice provider for ${id}`)
  const layout = slice_layout(volume, plane, { resolution })
  if (!layout) return null
  const { width, height } = layout
  signal.throwIfAborted()
  const data = await provider({
    volume_id: id,
    plane: plain_copy(plane),
    resolution: [width, height],
    signal,
  })
  signal.throwIfAborted()
  validate_scalars(data, width * height, id)
  return finish_slice(layout, data, volume)
}
