import { MAX_SORTED_LOBES } from '#lib/isosurface/geometry.ts'
import { validate_scalars, validate_surface } from '#lib/isosurface/provider.ts'
import { expect, test } from 'vite-plus/test'
import { triangle_mesh } from '../test-fixtures.ts'

test.each([
  [new Float32Array(2), /got 2 Float32Array/],
  [new Float64Array(3), /got 3 Float64Array/],
  [new Float32Array([1, -Infinity, 2]), /Infinite scalar/],
  [new Float32Array([Infinity, 0, 1]), /Infinite scalar/],
] as const)(`rejects invalid scalar buffers (%#)`, (data, error) => {
  expect(() => validate_scalars(data as Float32Array, 3, `spin`)).toThrow(error)
})

const lobes = (offsets: number[], spheres = new Float32Array(4 * (offsets.length - 1))) => ({
  lobes: { offsets: new Uint32Array(offsets), spheres },
})

test.each([
  [/positions and normals/, { normals: new Float32Array(3) }],
  [/vertex index/, { indices: new Uint32Array([0, 1, 3]) }],
  [/triangle indices/, { indices: new Uint32Array(2) }],
  [/Nonfinite/, { positions: new Float32Array(9).fill(NaN) }],
  [/triangle indices/, { indices: new Uint32Array() }],
  [/surface lobes/, lobes([0, 6])],
  [/surface lobes/, lobes([0, 1, 3])],
  [/surface lobes/, lobes([0, 3], new Float32Array([0, 0, 0, -1]))],
  [/surface lobes/, lobes([0, 3], new Float32Array([NaN, 0, 0, 1]))],
] as const)(`rejects invalid geometry (%#)`, (error, bad) => {
  expect(() => validate_surface({ ...triangle_mesh(), ...bad })).toThrow(error)
})

test(`remote lobe counts obey the local draw-call limit`, () => {
  const check = (count: number) =>
    validate_surface({
      ...triangle_mesh(),
      indices: new Uint32Array(3 * count),
      ...lobes(Array.from({ length: count + 1 }, (_, idx) => 3 * idx)),
    })
  check(MAX_SORTED_LOBES)
  expect(() => check(MAX_SORTED_LOBES + 1)).toThrow(/surface lobes/)
})
