import {
  create_snapshot_provider,
  type VolumeSnapshot,
  volume_from_binary,
  volume_from_json,
} from 'matterviz'
import { decode_binary_envelope, is_binary_envelope } from 'matterviz/io'
import { is_plain_object } from 'svelte-widgets/utils'

// One envelope per snapshot. Array references keep arbitrary field IDs out of buffer names.
type Wire<Value> =
  Value extends Record<string, Float32Array>
    ? [string, string][]
    : Value extends ArrayBufferView
      ? string
      : Value extends object
        ? { [Key in keyof Value]: Wire<Value[Key]> }
        : Value

function snapshot_props(raw: unknown) {
  const { fields, arrays } = decode_binary_envelope(raw, `volume-snapshot`)
  const { volumes, surfaces = [], slices = [] } = fields as Wire<VolumeSnapshot>
  const buffer = (name: string) => {
    if (!Object.hasOwn(arrays, name)) throw new Error(`Missing snapshot array ${name}`)
    return arrays[name].values
  }
  // The provider validates array types, sizes and references for native and widget snapshots.
  const snapshot = {
    volumes,
    surfaces: surfaces.map(({ positions, normals, indices, colors, lobes, ...query }) => ({
      ...query,
      positions: buffer(positions),
      normals: buffer(normals),
      indices: buffer(indices),
      colors: colors && Object.fromEntries(colors.map(([id, name]) => [id, buffer(name)])),
      lobes: lobes && { offsets: buffer(lobes.offsets), spheres: buffer(lobes.spheres) },
    })),
    slices: slices.map(({ data, ...query }) => ({ ...query, data: buffer(data) })),
  } as VolumeSnapshot
  return { volumetric_data: volumes, volume_provider: create_snapshot_provider(snapshot) }
}

export function volume_props(raw: unknown) {
  if (is_plain_object(raw) && raw.kind === `volume-snapshot`) return snapshot_props(raw)
  const volumetric_data = (Array.isArray(raw) ? raw : [raw]).map((volume) =>
    is_binary_envelope(volume) ? volume_from_binary(volume) : volume_from_json(volume),
  )
  return { volumetric_data, volume_provider: undefined }
}
