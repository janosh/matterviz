import { once } from 'node:events'
import type { IncomingMessage } from 'node:http'
import * as compute from 'matterviz/isosurface/compute'
import { make_volume } from '#lib/isosurface/types.ts'
import { request_plane_slice } from '#lib/isosurface/provider.ts'
import { beforeAll, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { connect_volume } from '../../../examples/remote-volume/client.ts'
import { volume_server } from '../../../examples/remote-volume/server.ts'
import {
  cubic_matrix,
  make_crystal,
  make_linear_volume,
  remote_volume,
} from '../test-fixtures.ts'

const volume = { ...make_linear_volume(5, cubic_matrix(1), false), id: `ρ total` }
// One isolated peak fits the cubic grid budget. The linear budget resamples it away.
const values = new Float64Array(80 ** 3)
values[40 * (80 ** 2 + 80 + 1)] = 1
const periodic = make_volume(values, [80, 80, 80], {
  ...remote_volume(volume),
  id: `spin`,
  periodic: true,
})
const structure = make_crystal(1, [[`Fe`, [0.5, 0.5, 0.5]]])
const server = volume_server({ structure, volumes: [volume, periodic] })
let origin: string
let remote: Awaited<ReturnType<typeof connect_volume>>
beforeAll(async () => {
  server.listen(0, `127.0.0.1`)
  await once(server, `listening`)
  const address = server.address()
  if (!address || typeof address === `string`) throw new Error(`Expected a TCP port`)
  origin = `http://127.0.0.1:${address.port}`
  remote = await connect_volume(origin)
  return () => server[Symbol.asyncDispose]()
})

test(`HTTP example transfers metadata and binary slices, reuses the last reply and cancels stale fetches`, async () => {
  const sample = vi.spyOn(compute, `sample_remote_slice`)
  onTestFinished(() => sample.mockRestore())
  const {
    structure: received,
    volumetric_data: [metadata, spin],
  } = remote
  const { slice } = remote.volume_provider
  expect(received).toEqual(structure)
  expect(spin).toStrictEqual(remote_volume(periodic))
  // Reusing metadata must not overwrite the new grid with the previous field's shape or range.
  expect(spin).toMatchObject({ dims: [80, 80, 80], data_range: { min: 0, max: 1 } })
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
  [`linear`, volume],
  [`cubic`, periodic],
] as const)(
  `HTTP geometry and scalar samples with %s interpolation`,
  async (interpolation, field) => {
    const { geometry, scalars } = remote.volume_provider
    const signal = new AbortController().signal
    const window = compute.resolve_volume_window(field)
    const isovalue = 0.5
    const request = { volume_id: field.id, window, isovalue, interpolation, signal }
    const mesh = await geometry(request)
    const grid = compute.prepare_geometry_grid(field, window, compute.MAX_CUBIC_GRID_POINTS)
    if (interpolation === `cubic`) expect(mesh.indices).toHaveLength(24)
    const [expected] = compute.compute_isosurface_geometries({
      volumes: [{ ...grid, surfaces: [{ token: field.id, isovalue }] }],
    }).surfaces
    expect(mesh.positions.length).toBeGreaterThan(0)
    expect(mesh.positions).toEqual(expected.positions)
    expect(mesh.normals).toEqual(expected.normals)
    expect(mesh.indices).toEqual(expected.indices)
    const { positions } = mesh
    expect(await scalars({ volume_id: volume.id, positions, signal })).toEqual(
      compute.sample_volume_at_positions(volume, positions, { out_of_bounds: `fallback` }),
    )
  },
)

test(`HTTP sampling honors subarrays, out-of-bounds vertices and malformed requests`, async () => {
  const { scalars, geometry } = remote.volume_provider
  const request = { volume_id: volume.id, signal: new AbortController().signal }
  const positions = new Float32Array([99, 0, 0, 0.5, 0, 0, 2, 99]).subarray(1, 7)
  expect(await scalars({ ...request, positions })).toEqual(new Float32Array([2, NaN]))
  await expect(scalars({ ...request, positions: positions.subarray(1) })).rejects.toThrow(
    /xyz/,
  )
  const window = compute.resolve_volume_window(periodic)
  await expect(
    geometry({ ...request, interpolation: `linear`, isovalue: 1, window }),
  ).rejects.toThrow(/original volume window/)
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
