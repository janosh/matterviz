import { once } from 'node:events'
import type { IncomingMessage } from 'node:http'
import * as compute from 'matterviz/isosurface/compute'
import { request_plane_slice } from '#lib/isosurface/provider.ts'
import { beforeAll, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { connect_volume } from '../../../examples/remote-volume/client.ts'
import { volume_server } from '../../../examples/remote-volume/server.ts'
import { cubic_matrix, make_linear_volume, remote_volume } from '../test-fixtures.ts'

const volume = { ...make_linear_volume(5, cubic_matrix(1), false), id: `ρ total` }
const server = volume_server(volume)
let origin: string
beforeAll(async () => {
  server.listen(0, `127.0.0.1`)
  await once(server, `listening`)
  const address = server.address()
  if (!address || typeof address === `string`) throw new Error(`Expected a TCP port`)
  origin = `http://127.0.0.1:${address.port}`
  return () => server[Symbol.asyncDispose]()
})

test(`HTTP example transfers metadata and binary slices, reuses the last reply and cancels stale fetches`, async () => {
  const sample = vi.spyOn(compute, `sample_remote_slice`)
  onTestFinished(() => sample.mockRestore())
  const {
    volumetric_data: [metadata],
    volume_provider: { slice },
  } = await connect_volume(origin)
  expect(metadata).toStrictEqual(remote_volume(volume))
  const controller = new AbortController()
  const plane: compute.CartesianPlane = { point: [0, 0, 0.25], normal: [0, 0, 1] }
  const load = () => request_plane_slice(metadata, plane, [12, 9], slice, controller.signal)
  const expected = compute.sample_plane_slice(compute.upsample_volume(volume), plane, {
    resolution: [12, 9],
  })
  if (!expected) throw new Error(`Expected a plane inside the unit cube`)
  for (const result of [await load(), await load()]) {
    expect(result?.data).toEqual(Float32Array.from(expected.data))
    expect(result?.mask).toEqual(expected.mask)
  }
  expect(sample).toHaveBeenCalledOnce()
  plane.point[2] = 0.75
  expect((await load())?.data).not.toEqual(Float32Array.from(expected.data))
  expect(sample).toHaveBeenCalledTimes(2)

  // Wait for GET itself. The preflight does not carry the caller’s signal.
  const abort_get = ({ method }: IncomingMessage) => {
    if (method === `GET`) controller.abort()
  }
  server.prependListener(`request`, abort_get)
  onTestFinished(() => void server.off(`request`, abort_get))
  await expect(load()).rejects.toMatchObject({ name: `AbortError` })
})

test.each([
  `{`,
  JSON.stringify({
    volume_id: volume.id,
    plane: { point: [0, 0, 0], normal: [0, 0, 1] },
    resolution: [1025, 1024],
  }),
])(`HTTP example rejects malformed or oversized requests %s`, async (payload) => {
  const response = await fetch(`${origin}/slice?${encodeURIComponent(payload)}`)
  expect(response.status).toBe(400)
})
