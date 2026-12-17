import type { RemoteVolume, SliceProvider } from 'matterviz/isosurface/compute'

export async function connect_volume(origin: string, metadata_signal?: AbortSignal) {
  const metadata = await fetch(`${origin}/volume`, { signal: metadata_signal })
  if (!metadata.ok) throw new Error(`Volume request failed (${metadata.status})`)
  const volume: RemoteVolume = await metadata.json()

  const slice: SliceProvider = async ({ signal, ...request }) => {
    const query = encodeURIComponent(JSON.stringify(request))
    const reply = await fetch(`${origin}/slice?${query}`, { signal })
    if (!reply.ok) throw new Error(await reply.text())
    if (reply.status === 204) return null
    const identity = reply.headers.get(`Slice`)
    if (!identity) throw new Error(`Missing slice identity`)
    return {
      ...JSON.parse(decodeURIComponent(identity)),
      data: new Float32Array(await reply.arrayBuffer()),
    }
  }
  return { volumetric_data: [volume], volume_provider: { slice } }
}
