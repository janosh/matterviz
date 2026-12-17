import { identity_token } from 'svelte-widgets/utils'
import { MAX_SORTED_LOBES } from './geometry.ts'
import type { IsosurfaceResult, VolumeSource } from './types.ts'

// Both replacing a field and retargeting the same metadata object invalidate its samples.
export const field_key = (volume: VolumeSource) => `${identity_token(volume)}:${volume.id}`

export function validate_scalars(
  scalars: Float32Array | undefined,
  vertices: number,
  id?: string,
) {
  if (!(scalars instanceof Float32Array) || scalars.length !== vertices)
    throw new RangeError(
      `Expected one scalar per vertex for ${id ?? `surface`}, got ${scalars?.length ?? 0} scalars for ${vertices} vertices`,
    )
  if (scalars.includes(Infinity) || scalars.includes(-Infinity))
    throw new RangeError(`Infinite scalar in ${id ?? `surface`}`)
}

// Check borrowed buffers once per reply, before allocating Three objects or swapping any
// layers. Vertex colors allow NaN for points outside a finite color grid.
export function validate_surface(
  { positions, normals, indices, scalars, lobes }: IsosurfaceResult,
  color_volume_id?: string,
): void {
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
  if (scalars !== undefined || (color_volume_id && vertices))
    validate_scalars(scalars, vertices, color_volume_id)
  for (let idx = 0; idx < positions.length; idx++)
    if (!Number.isFinite(positions[idx]) || !Number.isFinite(normals[idx]))
      throw new RangeError(`Nonfinite position or normal at component ${idx}`)
  // oxlint-disable-next-line typescript/prefer-for-of -- 0.09 vs 0.86 ms for 70k triangles in Node 26
  for (let idx = 0; idx < indices.length; idx++)
    if (indices[idx] >= vertices) throw new RangeError(`Invalid vertex index ${indices[idx]}`)

  if (!lobes) return
  const { offsets, spheres } = lobes
  const count = offsets.length - 1
  if (
    !(offsets instanceof Uint32Array) ||
    !(spheres instanceof Float32Array) ||
    count < 1 ||
    count > MAX_SORTED_LOBES ||
    spheres.length !== 4 * count ||
    offsets[0] !== 0 ||
    offsets[count] !== indices.length
  )
    throw new RangeError(`Invalid surface lobe layout`)
  for (let idx = 0; idx < count; idx++)
    if (offsets[idx] >= offsets[idx + 1] || offsets[idx] % 3 || spheres[4 * idx + 3] < 0)
      throw new RangeError(`Invalid range or radius for lobe ${idx}`)
  if (!spheres.every(Number.isFinite)) throw new RangeError(`Invalid lobe bounds`)
}
