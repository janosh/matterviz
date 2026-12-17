/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { gunzipSync } from 'node:zlib'
import {
  parse_volumetric_file,
  sample_remote_slice,
  upsample_volume,
  type SliceSamples,
  type VolumetricData,
} from 'matterviz/isosurface/compute'

export function volume_server(volume: VolumetricData) {
  const { values: _values, order: _order, ...metadata } = volume
  const field = upsample_volume(volume)
  // Reuse the refined field for every plane and bound the reply cache to one slice.
  let last: { url: string; samples: SliceSamples | null } | undefined
  return createServer((request, response) => {
    const { method, url = ``, headers, socket } = request
    if (headers.host !== `127.0.0.1:${socket.localPort}`) return response.writeHead(403).end()
    response.setHeader(`Access-Control-Allow-Origin`, `http://localhost:3000`)
    if (method === `OPTIONS`)
      return response.writeHead(204, { 'Access-Control-Allow-Methods': `GET` }).end()
    if (method !== `GET`) return response.writeHead(405).end()
    response.setHeader(`Cache-Control`, `no-store`)
    if (url === `/volume`)
      return response
        .writeHead(200, { 'Content-Type': `application/json` })
        .end(JSON.stringify(metadata))
    if (!url.startsWith(`/slice?`)) return response.writeHead(404).end()
    if (url.length > 4096) return response.writeHead(414).end()
    if (last?.url !== url) {
      try {
        const input = JSON.parse(decodeURIComponent(url.slice(`/slice?`.length)))
        last = { url, samples: sample_remote_slice(field, input, `float32`) }
      } catch (error) {
        return response.writeHead(400).end(String(error))
      }
    }
    if (!last.samples) return response.writeHead(204).end()
    const { data, ...identity } = last.samples
    response.writeHead(200, {
      'Content-Type': `application/octet-stream`,
      'Access-Control-Expose-Headers': `Slice`,
      Slice: encodeURIComponent(JSON.stringify(identity)),
    })
    response.end(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  })
}

if (import.meta.main) {
  const file = process.argv[2]
  if (!file) throw new Error(`Pass a CHGCAR or cube filename`)
  const bytes = readFileSync(file)
  const contents = file.endsWith(`.gz`) ? gunzipSync(bytes) : bytes
  const volume = parse_volumetric_file(contents.toString(), file)?.volumes[0]
  if (!volume) throw new Error(`No volume in ${file}`)
  volume_server(volume).listen(8787, `127.0.0.1`, () => {
    console.info(`Serving ${volume.id} at http://127.0.0.1:8787/volume`)
  })
}
