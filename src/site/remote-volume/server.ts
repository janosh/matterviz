/// <reference types="node" />
// Serves the fields of a cube or CHGCAR file on loopback for the isosurface demo's dev-only
// "Connect to the local Node server" section, to a trusted machine of the same byte order.
// Needs Node 24.2+ and the built package:
//   vp run package:dist
//   vpx src/site/remote-volume/server.ts src/site/isosurfaces/Fe-spin-CHGCAR.gz
// Replies are native-endian binary. `geometry` extracts a signed isosurface in the original
// cell, `scalars` samples a field at posted vertex positions and `slice` samples a plane of at
// most 1024 * 1024 pixels in total (either side may be longer), the last reply cached.
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { arrayBuffer } from 'node:stream/consumers'
import { isDeepStrictEqual } from 'node:util'
import { gunzipSync } from 'node:zlib'
import type { VolumetricFileData } from 'matterviz'
import {
  compute_isosurface_geometries,
  cubic_surface_volume,
  MAX_CUBIC_GRID_POINTS,
  parse_volumetric_file,
  prepare_geometry_grid,
  resolve_volume_window,
  sample_remote_slice,
  sample_volume_at_positions,
  upsample_volume,
  type IsosurfaceRequest,
  type SliceRequest,
  type VolumetricData,
} from 'matterviz/isosurface/compute'

function surface(
  volume: VolumetricData,
  { window, interpolation, isovalue }: Omit<IsosurfaceRequest, 'signal'>,
) {
  // Bound extraction to the original cell, even for requests made outside the demo.
  if (!isDeepStrictEqual(window, resolve_volume_window(volume)))
    throw new Error(`This example serves only the original volume window`)
  if (!Number.isFinite(isovalue) || ![`linear`, `cubic`].includes(interpolation))
    throw new Error(`Invalid isovalue or interpolation`)
  const cubic = interpolation === `cubic`
  const source = cubic ? cubic_surface_volume(volume, window ? 0 : Math.abs(isovalue)) : volume
  const grid = prepare_geometry_grid(source, window, cubic ? MAX_CUBIC_GRID_POINTS : undefined)
  return compute_isosurface_geometries({
    volumes: [{ ...grid, surfaces: [{ token: volume.id, isovalue }] }],
  }).surfaces[0]
}

export function volume_server({ structure, volumes }: VolumetricFileData) {
  const volumetric_data = volumes.map(({ values: _values, order: _order, ...rest }) => rest)
  const metadata = JSON.stringify({ structure, volumetric_data })
  const fields = new Map(
    volumes.map((volume) => [volume.id, { volume, refined: upsample_volume(volume) }]),
  )
  let last: { url: string; data: Float32Array } | undefined
  async function serve(request: IncomingMessage, response: ServerResponse) {
    const { method, url = ``, headers, socket } = request
    const origin = `http://localhost:3000`
    if (
      headers.host !== `127.0.0.1:${socket.localPort}` ||
      (headers.origin && headers.origin !== origin)
    )
      return response.writeHead(403).end()
    response.setHeader(`Access-Control-Allow-Origin`, origin)
    if (method === `OPTIONS`)
      return response.writeHead(204, { 'Access-Control-Allow-Methods': `GET, POST` }).end()
    response.setHeader(`Cache-Control`, `no-store`)
    if (url === `/volumes` && method === `GET`)
      return response.writeHead(200, { 'Content-Type': `application/json` }).end(metadata)
    if (url.length > 4096) return response.writeHead(414).end()
    const [path, query] = url.split(`?`)
    if (![`/geometry`, `/slice`, `/scalars`].includes(path))
      return response.writeHead(404).end()
    if (method !== (path === `/scalars` ? `POST` : `GET`)) return response.writeHead(405).end()
    response.setHeader(`Content-Type`, `application/octet-stream`)
    const input: { volume_id: string } = JSON.parse(decodeURIComponent(query))
    const field = fields.get(input.volume_id)
    if (!field) throw new Error(`Unknown field`)
    const { volume, refined } = field
    if (path === `/geometry`) {
      const { positions, normals, indices } = surface(
        volume,
        input as Omit<IsosurfaceRequest, 'signal'>,
      )
      // One uint32 component count, two equal-length float32 arrays, then uint32 indices.
      for (const array of [new Uint32Array([positions.length]), positions, normals, indices])
        response.write(new Uint8Array(array.buffer, array.byteOffset, array.byteLength))
      return response.end()
    }
    if (path === `/scalars`) {
      const bytes = Number(headers[`content-length`])
      if (!Number.isSafeInteger(bytes) || bytes % 12 || bytes > 48 * 1024 ** 2)
        throw new Error(`Expected at most 48 MiB of Float32 xyz triples`)
      const positions = new Float32Array(await arrayBuffer(request))
      const data = sample_volume_at_positions(volume, positions, {
        out_of_bounds: volume.periodic ? `clamp` : `fallback`,
      })
      return response.end(new Uint8Array(data.buffer))
    }
    const plane = input as Omit<SliceRequest, 'signal'>
    if (last?.url !== url) last = { url, data: sample_remote_slice(refined, plane) }
    return response.end(new Uint8Array(last.data.buffer))
  }
  return createServer((request, response) => {
    void serve(request, response).catch((error: unknown) =>
      response.writeHead(400).end(String(error)),
    )
  })
}

if (import.meta.main) {
  const file = process.argv[2]
  if (!file) throw new Error(`Pass a CHGCAR or cube filename`)
  const bytes = readFileSync(file)
  const contents = file.endsWith(`.gz`) ? gunzipSync(bytes) : bytes
  const parsed = parse_volumetric_file(contents.toString(), file)
  if (!parsed?.volumes.length) throw new Error(`No volume in ${file}`)
  volume_server(parsed).listen(8787, `127.0.0.1`, () => {
    console.info(`Serving ${parsed.volumes.length} fields at http://127.0.0.1:8787/volumes`)
  })
}
