import type { Crystal } from 'matterviz'
import type {
  IsosurfaceProvider,
  RemoteVolume,
  ScalarProvider,
  SliceProvider,
} from 'matterviz/isosurface/compute'

export async function connect_volume(origin: string, metadata_signal?: AbortSignal) {
  const metadata = await fetch(`${origin}/volumes`, { signal: metadata_signal })
  if (!metadata.ok) throw new Error(`Volume request failed (${metadata.status})`)
  const {
    structure,
    volumetric_data,
  }: { structure: Crystal; volumetric_data: RemoteVolume[] } = await metadata.json()

  async function load(
    path: string,
    { signal, ...request }: { signal: AbortSignal; volume_id: string },
    body?: Uint8Array<ArrayBuffer>,
  ) {
    const query = encodeURIComponent(JSON.stringify(request))
    const reply = await fetch(`${origin}/${path}?${query}`, {
      signal,
      method: body ? `POST` : `GET`,
      body,
    })
    if (!reply.ok) throw new Error(await reply.text())
    return reply.arrayBuffer()
  }
  const slice: SliceProvider = async (request) =>
    new Float32Array(await load(`slice`, request))
  const scalars: ScalarProvider = async ({ positions, ...request }) => {
    if (!(positions.buffer instanceof ArrayBuffer))
      throw new TypeError(`Expected transferable positions`)
    const bytes = new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength)
    return new Float32Array(await load(`scalars`, request, bytes))
  }
  const geometry: IsosurfaceProvider = async (request) => {
    const buffer = await load(`geometry`, request)
    const [count] = new Uint32Array(buffer, 0, 1)
    return {
      positions: new Float32Array(buffer, 4, count),
      normals: new Float32Array(buffer, 4 + 4 * count, count),
      indices: new Uint32Array(buffer, 4 + 8 * count),
    }
  }
  return { structure, volumetric_data, volume_provider: { geometry, scalars, slice } }
}
