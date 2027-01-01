import { create_snapshot_provider, type VolumeSnapshot } from '#lib/isosurface/snapshot.ts'
import type { SliceRequest } from '#lib/isosurface/slice.ts'
import { resolve_volume_window } from '#lib/isosurface/sampling.ts'
import { expect, test } from 'vite-plus/test'
import { make_volume, remote_volume, triangle_mesh } from '../test-fixtures.ts'

const field = remote_volume(make_volume([[[1]]], { id: `density` }))
const volumes = [field, { ...field, id: `esp` }]
const level = {
  volume_id: field.id,
  isovalue: 0.25,
  interpolation: `linear` as const,
  window: resolve_volume_window(field),
}
const esp = new Float32Array([1, NaN, -1])
const surface = { ...level, ...triangle_mesh(), colors: { esp } }
const query: Omit<SliceRequest, 'signal'> = {
  volume_id: field.id,
  resolution: [2, 3],
  plane: { point: [0, 0, 2], normal: [0, 0, 1] },
}
const slice = { ...query, data: new Float32Array([1, NaN, 2, 3, 4, 5]) }
const { signal } = new AbortController()

test(`replays the signed level, window and color within round-off, borrowing the saved buffers`, async () => {
  const negative = {
    ...surface,
    isovalue: -0.25,
    positions: surface.positions.map((value) => -value),
  }
  const provider = create_snapshot_provider({ volumes, surfaces: [surface, negative] })
  expect(provider.slice).toBeUndefined()
  const { geometry } = provider
  if (!geometry) throw new Error(`Missing geometry method`)
  const mesh = await geometry({ ...level, color_volume_id: `esp`, signal })
  expect(mesh.positions).toBe(surface.positions)
  expect(mesh.scalars).toBe(esp)
  const other = await geometry({ ...level, signal, isovalue: -0.25 })
  expect(other.positions).toBe(negative.positions)
  expect(other.scalars).toBeUndefined()
  // A float32 level sits within 6e-8 of the float64 a layer requests.
  const float32 = await geometry({ ...level, signal, isovalue: 0.25 * (1 + 5e-7) })
  expect(float32.positions).toBe(surface.positions)
  for (const change of [
    { window: null },
    { interpolation: `cubic` as const },
    { isovalue: 0.251 },
  ])
    await expect(geometry({ ...level, signal, ...change })).rejects.toThrow(
      /Unavailable.*Saved: 0\.25/,
    )
  await expect(geometry({ ...level, signal: AbortSignal.abort() })).rejects.toThrow(/abort/i)
})

test(`matches copied positions and rejects conflicting or absent samples`, async () => {
  const other = { ...surface, isovalue: 0.75, colors: { esp: esp.slice() } }
  const { scalars } = create_snapshot_provider({ volumes, surfaces: [surface, other] })
  if (!scalars) throw new Error(`Missing scalar method`)
  const request = { volume_id: `esp`, positions: surface.positions.slice(), signal }
  expect(await scalars(request)).toBe(esp)
  await expect(scalars({ ...request, volume_id: `toString` })).rejects.toThrow(/Unavailable/)
  await expect(scalars({ ...request, positions: surface.normals })).rejects.toThrow(
    /Unavailable/,
  )
  const conflict = { ...other, colors: { esp: new Float32Array(3) } }
  const provider = create_snapshot_provider({ volumes, surfaces: [surface, conflict] })
  await expect(provider.scalars?.(request)).rejects.toThrow(/Ambiguous/)
})

test(`matches oriented planes within round-off and exact sample dimensions, independent of property order`, async () => {
  const provider = create_snapshot_provider({ volumes, slices: [slice] })
  expect(Object.keys(provider)).toStrictEqual([`slice`])
  const { normal, point } = query.plane
  expect(await provider.slice?.({ ...query, signal, plane: { normal, point } })).toBe(
    slice.data,
  )
  // NumPy and the viewer differ by up to 1e-15 of the cell on an HKL plane.
  const recomputed = { normal: [1e-16, 0, 1], point: [0, 0, 2 + 4e-15] } as typeof query.plane
  expect(await provider.slice?.({ ...query, signal, plane: recomputed })).toBe(slice.data)
  // The viewer samples along the unit normal, so its length doesn't matter.
  const scaled = { point, normal: [0, 0, 1e3] } as typeof query.plane
  expect(await provider.slice?.({ ...query, signal, plane: scaled })).toBe(slice.data)
  const tilted = { point, normal: [0, 1e-3, 1] } as typeof query.plane
  await expect(provider.slice?.({ ...query, signal, plane: tilted })).rejects.toThrow(
    /Unavailable/,
  )
  await expect(
    provider.slice?.({ ...query, signal, plane: { normal, point: [0, 0, 2.001] } }),
  ).rejects.toThrow(/Unavailable/)
  await expect(provider.slice?.({ ...query, signal, resolution: [3, 2] })).rejects.toThrow(
    /Unavailable.*3×2.*Saved: 2×3/,
  )
  await expect(
    provider.slice?.({ ...query, signal, plane: { normal, point, up: [0, 1, 0] } }),
  ).rejects.toThrow(/Unavailable/)
})

test.each<[Partial<VolumeSnapshot>, RegExp]>([
  [{}, /Empty/],
  [{ volumes: [make_volume([[[1]]])] }, /metadata/],
  [{ volumes: [{ ...field, data_range: { ...field.data_range, min: 2 } }] }, /data range/],
  [{ surfaces: [surface, surface] }, /Duplicate/],
  [{ surfaces: [surface, { ...surface, isovalue: 0.25 + 1e-8 }] }, /Duplicate/],
  [{ surfaces: [surface], volumes: [field] }, /Unknown.*esp/],
  [{ surfaces: [{ ...surface, isovalue: NaN }] }, /Invalid/],
  [{ surfaces: [{ ...surface, indices: new Uint32Array([0, 1, 3]) }] }, /vertex index/],
  [{ slices: [slice, slice] }, /Duplicate/],
  [
    { slices: [slice, { ...slice, plane: { ...query.plane, point: [0, 0, 2 + 1e-12] } }] },
    /Duplicate/,
  ],
  [
    { slices: [{ ...slice, resolution: [2, 3, 4] as unknown as [number, number] }] },
    /resolution/,
  ],
  [{ slices: [{ ...slice, resolution: [1, 6] }] }, /resolution/],
  [{ slices: [{ ...slice, data: new Float32Array(4) }] }, /scalars/],
])(`rejects invalid snapshots (%#)`, (overrides, error) => {
  expect(() => create_snapshot_provider({ volumes, ...overrides })).toThrow(error)
})
