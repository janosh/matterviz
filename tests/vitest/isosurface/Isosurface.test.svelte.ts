// Mounts Isosurface.svelte against a recording Threlte stub: layer resolution, geometry
// rebuild/reuse, lobe signs, render ordering and cross-volume vertex coloring.
import { ISOSURFACE_ERROR_CONTEXT } from '#lib/isosurface/context.ts'
import type * as geometry_module from '#lib/isosurface/geometry.ts'
import Isosurface from '#lib/isosurface/Isosurface.svelte'
import type {
  IsosurfaceLayer,
  IsosurfaceProvider,
  ScalarProvider,
  VolumeSource,
  IsosurfaceSettings,
  VolumetricData,
} from '#lib/isosurface/types.ts'
import { DEFAULT_ISOSURFACE_SETTINGS, MAX_GRID_POINTS } from '#lib/isosurface/types.ts'
import type * as worker_client from 'svelte-widgets/worker-client'
import { parse_supercell_matrix } from '#lib/structure/supercell.ts'
import { compute_isosurface_geometries } from '#lib/isosurface/geometry.ts'
import {
  prepare_geometry_grid,
  sample_volume_at_positions,
  type VolumeWindow,
} from '#lib/isosurface/sampling.ts'
import { flushSync, mount, unmount } from 'svelte'
import {
  AgXToneMapping,
  BufferAttribute,
  type BufferGeometry,
  Material,
  NeutralToneMapping,
  NodeMaterial,
} from 'three/webgpu'
import { shell_front_alpha } from '#lib/isosurface/shell-alpha.ts'
import { agx_exposure } from '#lib/scene/tone-mapping.ts'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import { empty_mesh, make_grid, make_volume, remote_volume } from '../test-fixtures.ts'
import { threlte_stub } from './threlte-stub.ts'

// Threlte's on-demand renderer only repaints on invalidate(); the component must call it
// after mutating three objects the <T> props don't track (vertex colours, rebuilt geometry)
const invalidate = vi.hoisted(() => vi.fn())
const tone_mapping = vi.hoisted(() => ({ current: 0 }))
vi.mock(`@threlte/core`, async () => ({
  T: (await import(`./threlte-stub.ts`)).threlte_stub.T,
  useThrelte: () => ({
    invalidate,
    renderer: { toneMappingExposure: 1 },
    toneMapping: tone_mapping,
  }),
}))
// Large volumes go through the geometry worker; tests swap it for a controllable stub
const compute_geometries_async = vi.hoisted(() => {
  const release = vi.fn()
  return Object.assign(vi.fn(), { release, mount: () => release })
})
vi.mock(`#lib/isosurface/async-geometry.svelte.ts`, () => ({ compute_geometries_async }))
// Hosts that disable workers (anywidget) leave `Worker` defined, so the gate must be
// can_create_worker rather than `typeof Worker`; flip `workers_disabled` to simulate one
const worker_gate = vi.hoisted(() => ({ workers_disabled: false }))
vi.mock(`svelte-widgets/worker-client`, async (import_original) => {
  const original = await import_original<typeof worker_client>()
  return {
    ...original,
    can_create_worker: () => !worker_gate.workers_disabled && original.can_create_worker(),
  }
})

// Throws from the main-thread extraction (e.g. a RangeError when a typed array can't be
// allocated) while set
const sync_failure = vi.hoisted(() => ({ error: null as Error | null }))
vi.mock(`#lib/isosurface/geometry.ts`, async (import_original) => {
  const original = await import_original<typeof geometry_module>()
  return {
    ...original,
    compute_isosurface_geometries: (input: geometry_module.GeometryInput) => {
      if (sync_failure.error) throw sync_failure.error
      return original.compute_isosurface_geometries(input)
    },
  }
})

const SIZE = 10
// Gaussian blob centred in the cell (positive field) and a signed variant with a negative
// blob in the opposite corner so the -isovalue lobe has somewhere to live
const blob = (center: number, ...idx: number[]) =>
  Math.exp(-idx.reduce((sum, coord) => sum + (coord - center) ** 2, 0) / 4)
const blob_volume = (label: string, field: (...idx: number[]) => number) =>
  make_volume(make_grid(SIZE, SIZE, SIZE, field), { label })
const positive_volume = () => blob_volume(`density`, (...idx) => blob(5, ...idx))
const signed_volume = () => blob_volume(`spin`, (...idx) => blob(3, ...idx) - blob(7, ...idx))
// ≥ 200k grid points routes geometry through the worker
const big_n = 59
const big_volume = (): VolumetricData => ({
  ...positive_volume(),
  values: new Float64Array(big_n ** 3).fill(0.1),
  dims: [big_n, big_n, big_n],
})

type Props = {
  volumes: VolumeSource[]
  geometry_provider?: IsosurfaceProvider
  scalar_provider?: ScalarProvider
  settings: IsosurfaceSettings
  on_error?: (message: string) => void
  building?: boolean
  supercell?: ReturnType<typeof parse_supercell_matrix>
}
let teardown: (() => void) | undefined

// One explicit layer on the density fixture with the classic blue/red lobe colours.
const layer = (
  isovalue: number,
  overrides: Partial<IsosurfaceLayer> = {},
): IsosurfaceLayer => ({
  volume_id: `0`,
  isovalue,
  color: `#3b82f6`,
  opacity: 0.6,
  visible: true,
  show_negative: false,
  negative_color: `#ef4444`,
  ...overrides,
})
const with_layers = (
  layers: IsosurfaceLayer[],
  extra: Partial<IsosurfaceSettings> = {},
): IsosurfaceSettings => ({ ...DEFAULT_ISOSURFACE_SETTINGS, layers, ...extra })

const mount_isosurface = (overrides: Partial<Props> = {}, context?: Map<unknown, unknown>) => {
  const props = $state<Props>({
    volumes: [positive_volume()],
    settings: with_layers([layer(0.3)]),
    ...overrides,
  })
  const component = mount(Isosurface, { target: document.body, props, context })
  teardown = () => void unmount(component)
  return props
}
// Geometry rebuilds run on the next animation frame (fake rAF ticks every 16 ms)
const settle = async () => {
  await vi.advanceTimersByTimeAsync(100)
  flushSync()
}
const meshes = () => threlte_stub.nodes.filter((node) => node.tag === `Mesh`)
// Wireframe <T.MeshBasicMaterial> nodes, plus SurfaceMaterial's <T is={material}> recorded under
// the material's type with its build-time flags and the color/opacity uniforms it sets
const materials = () =>
  threlte_stub.nodes.flatMap((node) => {
    if (node.tag.endsWith(`Material`)) return [node]
    const { is: material, ...uniforms } = node.props
    if (!(material instanceof Material)) return []
    const { type, transparent, depthWrite, vertexColors, side } = material
    return [{ tag: type, props: { transparent, depthWrite, vertexColors, side, ...uniforms } }]
  })
const geometry_of = (node: { props: Record<string, unknown> }) =>
  node.props.geometry as BufferGeometry
// Large grids then route through the mocked worker client: only `typeof Worker` is consulted,
// so the stub never runs. Each job stays pending until the test resolves it.
const hold_worker_jobs = () => {
  vi.stubGlobal(`Worker`, vi.fn())
  const pending: {
    resolve: (value?: geometry_module.GeometryResult) => void
    signal: AbortSignal
  }[] = []
  compute_geometries_async.mockImplementation(
    (
      { volumes }: geometry_module.GeometryInput,
      _options: unknown,
      { signal }: { signal: AbortSignal },
    ) =>
      new Promise((resolve) => {
        const empty = { ...empty_mesh, lobes: null, marching_cubes_ms: 0 }
        const surfaces = volumes.flatMap((job) =>
          job.surfaces.map(({ token }) => ({ ...empty, token })),
        )
        pending.push({ resolve: (result = { surfaces }) => resolve(result), signal })
      }),
  )
  return pending
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [`setTimeout`, `clearTimeout`, `requestAnimationFrame`, `cancelAnimationFrame`],
  })
  threlte_stub.reset()
  tone_mapping.current = AgXToneMapping
})
afterEach(() => {
  teardown?.()
  teardown = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
  compute_geometries_async.mockReset()
  compute_geometries_async.release.mockReset()
})

function mount_provider() {
  const volume = remote_volume(positive_volume())
  const mesh = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    scalars: new Float32Array([0, 1, 2]),
  }
  const provider = vi.fn<IsosurfaceProvider>().mockResolvedValue(mesh)
  const on_error = vi.fn()
  const props = mount_isosurface({
    volumes: [volume, { ...volume, id: `color` }, { ...volume, id: `other` }],
    geometry_provider: provider,
    on_error,
  })
  return { mesh, provider, props, on_error }
}

test.each([false, true])(
  `keep colors until the replacement arrives (rename=%s)`,
  async (rename) => {
    const { mesh, provider, props } = mount_provider()
    const surface = props.settings.layers[0]
    surface.color_volume_id = `color`
    await settle()
    const colors = () => geometry_of(meshes()[0]).getAttribute(`color`).array.slice()
    const original = colors()
    const pending = Promise.withResolvers<typeof mesh>()
    provider.mockReturnValueOnce(pending.promise)
    if (rename) props.volumes[1].id = `new`
    surface.color_volume_id = rename ? `new` : `other`
    surface.color_scale = { value_range: [0, 8] }
    await settle()
    expect(provider.mock.calls.at(-1)?.[0].color_volume_id).toBe(surface.color_volume_id)
    expect(colors()).toEqual(original)
    pending.resolve({ ...mesh, scalars: new Float32Array([8, 4, NaN]) })
    await settle()
    expect(colors()).not.toEqual(original)
  },
)

test.each([
  [[0, 1], `2 scalars for 3 vertices`],
  [[1, -Infinity, 2], `Infinite scalar`],
  [[Infinity, 0, 1], `Infinite scalar`],
] as const)(`invalid provider scalars %j preserve the last mesh`, async (values, message) => {
  const { mesh, provider, props, on_error } = mount_provider()
  await settle()
  const previous = geometry_of(meshes()[0])
  provider.mockResolvedValueOnce({ ...mesh, scalars: new Float32Array(values) })
  props.settings.layers[0].color_volume_id = `color`
  await settle()
  expect(on_error).toHaveBeenCalledWith(expect.stringContaining(message))
  expect(geometry_of(meshes()[0])).toBe(previous)
})

test(`provider keeps scalar colors local and supersedes pending quality changes`, async () => {
  const { mesh, provider, props, on_error } = mount_provider()
  await settle()
  expect(provider).toHaveBeenCalledWith(
    expect.objectContaining({ quality: `fine`, color_volume_id: undefined }),
  )
  props.settings.layers[0].color_volume_id = `color`
  await settle()
  expect(geometry_of(meshes()[0]).getAttribute(`color`)).toBeDefined()
  props.settings.layers[0].opacity = 0.4
  props.settings.layers[0].color_scale = { value_range: [0, 3] }
  await settle()
  expect(provider).toHaveBeenCalledTimes(2)
  const previous = geometry_of(meshes()[0])
  const pending = Promise.withResolvers<typeof mesh>()
  provider.mockReturnValueOnce(pending.promise)
  props.settings.quality = `coarse`
  await settle()
  const [request] = provider.mock.calls[2]
  expect(request.quality).toBe(`coarse`)
  provider.mockRejectedValueOnce(new Error(`offline`))
  props.settings.layers[0].isovalue = 0.45
  await settle()
  expect(request.signal.aborted).toBe(true)
  pending.resolve(mesh)
  await settle()
  expect(on_error).toHaveBeenCalledWith(expect.stringContaining(`offline`))
  expect(geometry_of(meshes()[0])).toBe(previous)
})

test(`remote requests carry the signed threshold, window and interpolation without UI state`, async () => {
  const { props, provider } = mount_provider()
  props.settings.interpolation = `cubic`
  props.settings.display_range = [
    [0.2, 0.8],
    [0, 1],
    [0, 1],
  ]
  props.settings.layers = [layer(-0.4, { show_negative: true })]
  await settle()
  expect(provider.mock.calls.map(([request]) => request.isovalue)).toEqual([-0.4, 0.4])
  for (const [request] of provider.mock.calls) {
    const { signal, ...payload } = request
    expect(signal.aborted).toBe(false)
    expect(structuredClone(payload)).toMatchObject({
      volume_id: `0`,
      window: { range: props.settings.display_range },
      interpolation: `cubic`,
    })
    expect(payload).not.toHaveProperty(`layer`)
  }
})

test(`local grids stay local and changing local colors makes no remote calls`, async () => {
  const { provider, props, mesh } = mount_provider()
  props.volumes.push({ ...positive_volume(), id: `local` })
  props.settings.layers.push(layer(0.5, { volume_id: `local`, opacity: 1 }))
  await settle()
  expect(provider).toHaveBeenCalledTimes(1)
  expect(meshes().some((node) => geometry_of(node).getAttribute(`position`).count > 3)).toBe(
    true,
  )
  props.settings.layers[0].color_volume_id = `local`
  await settle()
  expect(provider).toHaveBeenCalledTimes(1)
  const remote = meshes()
    .map(geometry_of)
    .find((geometry) => geometry.getAttribute(`position`).array === mesh.positions)
  expect(remote?.getAttribute(`color`)?.count).toBe(mesh.positions.length / 3)
})

test(`local surfaces paint during a stalled remote request and survive its failure`, async () => {
  const { provider, props, mesh, on_error } = mount_provider()
  const pending = Promise.withResolvers<typeof mesh>()
  provider.mockReturnValueOnce(pending.promise)
  props.volumes.push({ ...positive_volume(), id: `local` })
  props.settings.layers.push(layer(0.5, { volume_id: `local`, opacity: 1 }))
  await settle()
  expect(meshes()).toHaveLength(1)
  const local = geometry_of(meshes()[0])
  pending.reject(new Error(`offline`))
  await settle()
  expect(on_error).toHaveBeenCalledOnce()
  expect(meshes()).toHaveLength(1)
  expect(geometry_of(meshes()[0])).toBe(local)
  expect(provider).toHaveBeenCalledOnce()
})

test(`remote edits leave a pending worker job alone`, async () => {
  const pending = hold_worker_jobs()
  const { provider, props, mesh } = mount_provider()
  const stalled = Promise.withResolvers<typeof mesh>()
  provider.mockReturnValue(stalled.promise)
  props.volumes.push({ ...big_volume(), id: `local` })
  props.settings.layers.push(layer(0.5, { volume_id: `local`, opacity: 1 }))
  for (const isovalue of [0.3, 0.4, 0.5]) {
    props.settings.layers[0].isovalue = isovalue
    await settle()
  }
  expect(pending).toHaveLength(1)
  expect(pending[0].signal.aborted).toBe(false)
  const { token } = compute_geometries_async.mock.calls[0][0].volumes[0].surfaces[0]
  pending[0].resolve({ surfaces: [{ ...mesh, token, lobes: null, marching_cubes_ms: 1 }] })
  await settle()
  expect(meshes()).toHaveLength(1)
  stalled.resolve(mesh)
  await settle()
  expect(meshes()).toHaveLength(3)
  expect(pending).toHaveLength(1)
})

test(`one request serves identical layers with independent geometries when adding a layer`, async () => {
  const { provider, props } = mount_provider()
  props.settings.layers = [
    layer(0.3, { opacity: 1 }),
    layer(0.3, { opacity: 1, color: `red` }),
  ]
  await settle()
  expect(provider).toHaveBeenCalledTimes(1)
  const geometries = meshes().map(geometry_of)
  expect(new Set(geometries).size).toBe(2)
  props.settings.layers.push(layer(0.3, { opacity: 1, color: `green` }))
  await settle()
  expect(provider).toHaveBeenCalledOnce()
  expect(new Set(meshes().map(geometry_of)).size).toBe(3)
  for (const [idx, geometry] of geometries.entries())
    expect(geometry_of(meshes()[idx])).toBe(geometry)
  props.settings.layers.push(layer(0.5, { opacity: 1 }))
  await settle()
  expect(provider).toHaveBeenCalledTimes(2)
  expect(meshes().map(geometry_of)).toEqual(expect.arrayContaining(geometries))
})

test(`remote colors on local geometry require a provider`, async () => {
  const remote = remote_volume(positive_volume())
  const on_error = vi.fn()
  mount_isosurface({
    volumes: [positive_volume(), { ...remote, id: `remote` }],
    settings: with_layers([layer(0.3, { color_volume_id: `remote` })]),
    on_error,
  })
  await settle()
  expect(on_error).toHaveBeenCalledWith(
    expect.stringContaining(`Missing scalar provider for remote`),
  )
  expect(meshes()).toHaveLength(0)
})

test(`local meshes send only transferable positions to a remote color field`, async () => {
  const { props, provider, on_error } = mount_provider()
  const color = signed_volume()
  const sample = vi.fn<ScalarProvider>(async ({ positions }) => {
    const points = structuredClone(positions, { transfer: [positions.buffer] })
    return sample_volume_at_positions(color, points)
  })
  props.scalar_provider = sample
  props.volumes[0] = positive_volume()
  const surface = props.settings.layers[0]
  surface.opacity = 1
  await settle()
  const positions = geometry_of(meshes()[0]).getAttribute(`position`).array
  surface.color_volume_id = `color`
  await settle()
  expect(sample).toHaveBeenCalledExactlyOnceWith({
    volume_id: `color`,
    positions: expect.any(Float32Array),
    signal: expect.any(AbortSignal),
  })
  const geometry = geometry_of(meshes()[0])
  expect(geometry.getAttribute(`position`).array).toBe(positions)
  expect(positions.length).toBeGreaterThan(0)
  const colors = geometry.getAttribute(`color`).array.slice()
  surface.color_scale = { value_range: [-2, 2] }
  await settle()
  expect(geometry.getAttribute(`color`).array).not.toEqual(colors)
  // Closures with identical source can capture different colors.
  for (const [hex, rgb] of [
    [`#ff0000`, [1, 0, 0]],
    [`#0000ff`, [0, 0, 1]],
  ] as const) {
    surface.color_scale = { scheme: () => hex }
    await settle()
    expect(geometry.getAttribute(`color`).array.slice(0, 3)).toEqual(new Float32Array(rgb))
  }
  expect(sample).toHaveBeenCalledOnce()
  const pending = Promise.withResolvers<Float32Array>()
  sample.mockReturnValueOnce(pending.promise)
  surface.color_volume_id = `other`
  await settle()
  surface.color_volume_id = `color`
  await settle()
  expect(sample).toHaveBeenCalledTimes(2)
  expect(sample.mock.calls[1][0].signal.aborted).toBe(true)
  pending.reject(new Error(`obsolete`))
  await settle()
  expect(on_error).not.toHaveBeenCalled()
  sample.mockResolvedValueOnce(new Float32Array(2))
  surface.color_volume_id = `other`
  await settle()
  expect(on_error).toHaveBeenCalledWith(expect.stringContaining(`2 scalars`))
  expect(geometry_of(meshes()[0])).toBe(geometry)
  expect(provider).not.toHaveBeenCalled()
})

test(`sampling a local field never overwrites provider-owned scalars`, async () => {
  const { mesh, props } = mount_provider()
  props.volumes.push({ ...positive_volume(), id: `local` })
  const before = mesh.scalars.slice()
  props.settings.layers[0].color_volume_id = `color`
  await settle()
  props.settings.layers[0].color_volume_id = `local`
  await settle()
  expect(mesh.scalars).toEqual(before)
  expect(geometry_of(meshes()[0]).getAttribute(`color`).count).toBe(3)
})

test.each([
  [`normal count`, { normals: new Float32Array(3) }],
  [`index range`, { indices: new Uint32Array([0, 1, 3]) }],
  [`triangle count`, { indices: new Uint32Array(2) }],
  [`nonfinite vertices`, { positions: new Float32Array(9).fill(NaN) }],
  [
    `lobe ranges`,
    { lobes: { offsets: new Uint32Array([0, 6]), spheres: new Float32Array(4) } },
  ],
] as const)(`rejects invalid provider %s before replacing the mesh`, async (_case, bad) => {
  const { mesh, props, provider, on_error } = mount_provider()
  await settle()
  const original = geometry_of(meshes()[0])
  provider.mockResolvedValueOnce({ ...mesh, ...bad })
  props.settings.layers[0].isovalue = 0.5
  await settle()
  expect(on_error).toHaveBeenCalledOnce()
  expect(geometry_of(meshes()[0])).toBe(original)
})

test(`a failed color change can return to the cached remote samples`, async () => {
  const { props, provider, on_error } = mount_provider()
  props.volumes.push({ ...positive_volume(), id: `local` })
  const surface = props.settings.layers[0]
  surface.color_volume_id = `color`
  await settle()
  const colors = () => geometry_of(meshes()[0]).getAttribute(`color`).array.slice()
  const before = colors()
  provider.mockRejectedValueOnce(new Error(`offline`))
  surface.color_volume_id = `local`
  await settle()
  expect(on_error).toHaveBeenCalledOnce()
  surface.color_volume_id = `color`
  await settle()
  expect(colors()).toEqual(before)
  expect(provider).toHaveBeenCalledTimes(2)
})

test(`retained mirrored meshes keep their polarity across a failed sign change`, async () => {
  const { props, provider, on_error } = mount_provider()
  props.settings.layers = [layer(0.2, { show_negative: true, opacity: 1 })]
  await settle()
  const previous = meshes().map(geometry_of)
  const colors = () => materials().map((material) => material.props.color)
  const surface = props.settings.layers[0]
  expect(colors()).toEqual([surface.color, surface.negative_color])
  provider.mockRejectedValueOnce(new Error(`offline`))
  surface.isovalue = -0.3
  await settle()
  expect(on_error).toHaveBeenCalledOnce()
  expect(meshes()).toHaveLength(2)
  for (const [idx, node] of meshes().entries()) expect(geometry_of(node)).toBe(previous[idx])
  expect(colors()).toEqual([surface.color, surface.negative_color])
})

test.each([false, true])(
  `a failed mirror only cancels unshared work (shared=%s)`,
  async (shared) => {
    const { props, provider, mesh, on_error } = mount_provider()
    const pending = Promise.withResolvers<typeof mesh>()
    provider.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error(`offline`))
    props.settings.layers = [layer(0.2, { show_negative: true, opacity: 1 })]
    if (shared) props.settings.layers.push(layer(0.2, { opacity: 1 }))
    await settle()
    expect(on_error).toHaveBeenCalledOnce()
    expect(provider.mock.calls[0][0].signal.aborted).toBe(!shared)
    pending.resolve(mesh)
    await settle()
    expect(meshes()).toHaveLength(Number(shared))
    expect(provider).toHaveBeenCalledTimes(2)
  },
)

test.each([false, true])(
  `failed replacement hides removed layers and previous fields (rename=%s)`,
  async (rename) => {
    const { props, provider, on_error } = mount_provider()
    props.settings.layers.push(layer(0.4))
    await settle()
    expect(meshes().length).toBeGreaterThan(1)
    provider.mockRejectedValueOnce(new Error(`unavailable`))
    props.settings.layers[0].visible = false
    if (rename) props.volumes[0].id = `new`
    props.settings.layers[1].volume_id = rename ? `new` : `other`
    await settle()
    expect(on_error).toHaveBeenCalledOnce()
    expect(meshes()).toHaveLength(0)
  },
)

test(`an empty remote surface needs no color samples`, async () => {
  const { props, provider, on_error } = mount_provider()
  props.settings.layers[0].color_volume_id = `other`
  provider.mockResolvedValueOnce(empty_mesh)
  await settle()
  expect(on_error).not.toHaveBeenCalled()
  expect(meshes()).toHaveLength(0)
})

test(`a moving layer keeps other pending signed levels and discards late results`, async () => {
  const { provider, props, mesh, on_error } = mount_provider()
  const pending = Promise.withResolvers<typeof mesh>()
  provider.mockReturnValue(pending.promise)
  props.settings.layers = Array.from({ length: 6 }, (_, idx) =>
    layer(0.1 * (idx + 1), { show_negative: true, opacity: 1 }),
  )
  for (let frame = 0; frame < 20; frame++) {
    props.settings.layers[0].isovalue = 0.1 + frame * 0.001
    await settle()
  }
  const signals = provider.mock.calls.map(([request]) => request.signal)
  // 12 initial levels and only the two moving signs for each subsequent frame
  expect(signals).toHaveLength(12 + 19 * 2)
  expect(signals.filter((signal) => signal.aborted)).toHaveLength(19 * 2)
  pending.resolve(mesh)
  await settle()
  expect(meshes()).toHaveLength(12)
  expect(on_error).not.toHaveBeenCalled()
})

// shell_front_alpha evaluated on numbers instead of shader nodes
class Scalar {
  constructor(readonly value: number) {}
  oneMinus = () => new Scalar(1 - this.value)
  mul = (factor: Scalar | number) =>
    new Scalar(this.value * (factor instanceof Scalar ? factor.value : factor))
  add = (term: number) => new Scalar(this.value + term)
  min = (cap: number) => new Scalar(Math.min(this.value, cap))
}
test.each([
  [0.01, 1, 0.01],
  [0.01, 0.3, 0.0198],
  [0.01, 0, 0.03],
  [0.9, 1, 0.9],
  [0.9, 0, 1],
])(`shell front alpha at pass opacity %s and facing %s is %s`, (opacity, facing, expected) => {
  const alpha = shell_front_alpha(new Scalar(facing), new Scalar(opacity)).value
  expect(alpha).toBeCloseTo(expected, 12)
})

describe(`Isosurface`, () => {
  test(`a single layer renders a two-pass transparent surface`, async () => {
    mount_isosurface()
    expect(meshes()).toHaveLength(0) // nothing before the next frame
    await settle()

    const mesh_nodes = meshes()
    expect(mesh_nodes).toHaveLength(2)
    expect(mesh_nodes.map((node) => node.props.renderOrder)).toEqual([0, 1])
    const geometry = geometry_of(mesh_nodes[0])
    expect(geometry_of(mesh_nodes[1])).toBe(geometry) // both passes share one geometry
    expect(geometry.getAttribute(`position`).count).toBeGreaterThan(0)
    expect(geometry.getAttribute(`normal`).count).toBe(geometry.getAttribute(`position`).count)
    expect(geometry.getAttribute(`color`)).toBeUndefined()
    // a translucent satin layer takes the shell material (opaque ones stay standard, below)
    expect(materials().map((node) => node.tag)).toEqual(
      Array(2).fill(`MeshPhysicalNodeMaterial`),
    )
    // the back and front passes split the layer's 0.6 so both together cover 0.6
    expect(materials()[0].props).toMatchObject({
      color: `#3b82f6`,
      opacity: 1 - Math.sqrt(0.4),
      transparent: true,
      depthWrite: false,
      vertexColors: false,
    })
  })

  // Scene fog would land after the shell's rim darkening (or after untone_agx), so every
  // tone mapping skips it and fades in the outputNode; only AgX untones, its exposure a
  // renderer uniform so changing it never rebuilds the shader
  test.each([AgXToneMapping, NeutralToneMapping])(`tone mapping %s`, async (tone) => {
    tone_mapping.current = tone
    mount_isosurface()
    await settle()
    const surface = threlte_stub.nodes.find((node) => node.props.is instanceof Material)?.props
      .is
    if (!(surface instanceof NodeMaterial)) throw new TypeError(`no surface material`)
    expect(surface.fog).toBe(false)
    const output_nodes: unknown[] = []
    surface.outputNode?.traverse((node: unknown) => output_nodes.push(node))
    expect(output_nodes.includes(agx_exposure)).toBe(tone === AgXToneMapping)
  })

  test.each([
    {
      desc: `opaque surfaces use one double-sided pass`,
      settings: with_layers([layer(0.3, { opacity: 1 })]),
      n_meshes: 1,
    },
    {
      desc: `wireframe uses a basic material`,
      settings: with_layers([layer(0.3)], { wireframe: true }),
      n_meshes: 1,
    },
    {
      desc: `isovalue 0 renders the nodal surface once, even with show_negative`,
      settings: with_layers([layer(0, { show_negative: true })]),
      n_meshes: 2,
    },
    {
      desc: `a non-finite isovalue renders nothing`,
      settings: with_layers([layer(Number.NaN)]),
      n_meshes: 0,
    },
    { desc: `no layers render nothing`, settings: DEFAULT_ISOSURFACE_SETTINGS, n_meshes: 0 },
  ])(`$desc`, async ({ settings, n_meshes }) => {
    // the signed field has a positive and a negative lobe
    mount_isosurface({ settings, volumes: [signed_volume()] })
    await settle()
    expect(meshes()).toHaveLength(n_meshes)
    if (settings.wireframe) {
      expect(materials()[0].tag).toBe(`MeshBasicMaterial`)
      expect(materials()[0].props).toMatchObject({ wireframe: true })
    }
    if (settings.layers[0]?.opacity === 1) {
      expect(materials()[0].tag).toBe(`MeshStandardNodeMaterial`)
      expect(materials()[0].props).toMatchObject({ transparent: false, depthWrite: true })
    }
  })

  // A mirrored pair colours each lobe by the sign of the value drawn, not which lobe mirrors
  // the other; a lone surface keeps `color` even at a negative isovalue
  const [blue, red] = [`#3b82f6`, `#ef4444`]
  test(`transparent mirrored lobes share a priority so the camera can depth-sort both signs`, async () => {
    const volume = blob_volume(
      `orbital`,
      (x, y, z) =>
        Math.exp(-((x - 2) ** 2 + (y - 2) ** 2 + (z - 2) ** 2)) +
        Math.exp(-((x - 7) ** 2 + (y - 7) ** 2 + (z - 7) ** 2)) -
        Math.exp(-((x - 2) ** 2 + (y - 7) ** 2 + (z - 7) ** 2)),
    )
    mount_isosurface({
      volumes: [volume],
      settings: with_layers([layer(0.3, { show_negative: true })]),
    })
    await settle()
    const nodes = meshes()
    expect(nodes).toHaveLength(6) // two positive lobes, one negative, back and front faces each
    expect(new Set(nodes.map((node) => node.props.renderOrder))).toEqual(new Set([0]))
    // one material per sign and side, shared by that pass's lobes
    expect(materials()).toHaveLength(4)
    expect(new Set(nodes.map((node) => node.props.material)).size).toBe(4)
    const centers = nodes.map((node) =>
      geometry_of(node).boundingSphere?.center.toArray().join(`,`),
    )
    expect(new Set(centers).size).toBe(3)
  })

  test.each([
    [0.3, true, [blue, blue, red, red]],
    [-0.3, true, [blue, blue, red, red]],
    [-0.3, false, [blue, blue]],
  ])(`lobes at %s, show_negative=%s`, async (isovalue, show_negative, expected_colors) => {
    mount_isosurface({
      volumes: [signed_volume()],
      settings: with_layers([layer(isovalue, { show_negative })]),
    })
    await settle()
    const x_of = (idx: number) => geometry_of(meshes()[idx]).getAttribute(`position`).getX(0)
    // ordered by x: the positive blob sits at grid (3,3,3), the negative one at (7,7,7), and
    // both passes of a lobe share its colour
    const colors = [...meshes().keys()]
      .toSorted((idx_a, idx_b) => x_of(idx_a) - x_of(idx_b))
      .map((idx) => materials()[idx].props.color)
    expect(colors).toEqual(expected_colors)
  })

  // Every supercell extracts one window with the halo on its outer faces: a diagonal one in
  // base fractions, a sheared one in its own frame (halo / |M_i| = 0.1 / √2 along a and b)
  const sheared_pad = 0.1 / Math.SQRT2
  // oxfmt-ignore
  test.each([
    [`2 1 1`, { range: [[-0.1, 2.1], [-0.1, 1.1], [-0.1, 1.1]] }],
    [`1 1 0 -1 1 0 0 0 1`, { range: [[-sheared_pad, 1 + sheared_pad], [-sheared_pad, 1 + sheared_pad], [-0.1, 1.1]], frame: parse_supercell_matrix(`1 1 0 -1 1 0 0 0 1`) }],
  ] as [string, VolumeWindow][])(`supercell %s extracts window %j`, async (scaling, window) => {
    // isovalue 0.001 crosses the cell faces (the blob is ~0.002 there), so padding shows
    const volume = positive_volume()
    const settings = with_layers([layer(0.001, { opacity: 1 })], { halo: 0.1 })
    mount_isosurface({ volumes: [volume], settings, supercell: parse_supercell_matrix(scaling) })
    await settle()
    const job = { ...prepare_geometry_grid(volume, window), surfaces: [{ token: ``, isovalue: 0.001 }] }
    const [{ positions }] = compute_isosurface_geometries({ volumes: [job] }).surfaces
    expect(meshes().map((node) => geometry_of(node).getAttribute(`position`).array)).toEqual([positions])
    expect(threlte_stub.nodes.some((node) => node.tag === `Group`)).toBe(false)
  })

  test(`layers skip missing volume IDs without retargeting`, async () => {
    const base = layer(0.3, { color: `#112233`, opacity: 1 })
    mount_isosurface({
      volumes: [{ ...signed_volume(), id: `spin` }, positive_volume()],
      settings: with_layers([
        base,
        { ...base, color: `#445566`, volume_id: `7` }, // out of range: skipped, not clamped
        { ...base, color: `#778899`, visible: false },
      ]),
    })
    await settle()
    expect(meshes()).toHaveLength(1)
    expect(materials()[0].props.color).toBe(`#112233`)
  })

  test(`outer shells render before inner shells`, async () => {
    mount_isosurface({
      settings: with_layers([layer(0.6, { opacity: 1 }), layer(0.2, { opacity: 1 })]),
    })
    await settle()
    // entries sort by isovalue / abs_max ascending, render_order = 2 * rank
    expect(meshes().map((node) => node.props.renderOrder)).toEqual([0, 2])
    const [outer, inner] = meshes().map(
      (node) => geometry_of(node).getAttribute(`position`).count,
    )
    expect(outer).toBeGreaterThan(inner)
  })

  test(`color-only changes reuse geometry; isovalue and interpolation rebuild it`, async () => {
    // mirrored, so crossing opacity 1 turns on lobe sorting, which must not re-mesh either
    const props = mount_isosurface({
      settings: with_layers([layer(0.3, { opacity: 1, show_negative: true })]),
    })
    await settle()
    const geometry = geometry_of(meshes()[0])
    const dispose = vi.spyOn(geometry, `dispose`)

    props.settings.layers[0].color = `#abcdef`
    props.settings.layers[0].opacity = 0.5
    await settle()
    expect(geometry_of(meshes()[0])).toBe(geometry)
    expect(materials()[0].props).toMatchObject({ color: `#abcdef`, opacity: 1 - Math.SQRT1_2 })
    expect(dispose).not.toHaveBeenCalled()

    props.settings.layers[0].isovalue = 0.5
    await settle()
    expect(geometry_of(meshes()[0])).not.toBe(geometry)
    expect(dispose).toHaveBeenCalledTimes(1)
    const native_count = geometry_of(meshes()[0]).getIndex()?.count ?? 0
    props.settings.interpolation = `cubic`
    await settle()
    expect(geometry_of(meshes()[0]).getIndex()?.count).toBeGreaterThan(3 * native_count)
    props.settings.interpolation = `linear`
    await settle()
    expect(geometry_of(meshes()[0]).getIndex()?.count).toBe(native_count)
  })

  // A slider drag changes the isovalue every frame; a trailing debounce never fired until the
  // pointer rested, so the surface froze for the whole drag
  test(`an isovalue changed every frame rebuilds the surface every frame`, async () => {
    const props = mount_isosurface({ settings: with_layers([layer(0.3, { opacity: 1 })]) })
    await settle()
    for (const isovalue of [0.32, 0.34, 0.36, 0.38]) {
      const previous = geometry_of(meshes()[0])
      props.settings.layers[0].isovalue = isovalue
      flushSync()
      await vi.advanceTimersByTimeAsync(16)
      flushSync()
      expect(geometry_of(meshes()[0])).not.toBe(previous)
    }
  })

  // Aborting a superseded worker job on every drag frame meant a large grid never finished
  // preparing; now one job runs at a time, the latest request reruns once it lands, and only a
  // job for a volume that left the scene is aborted
  test(`worker rebuilds run one at a time and rerun with the latest isovalue`, async () => {
    const pending = hold_worker_jobs()
    const props = mount_isosurface({ volumes: [big_volume()] })
    await settle()
    for (const isovalue of [0.4, 0.5]) {
      props.settings.layers[0].isovalue = isovalue
      await settle()
    }
    expect(pending).toHaveLength(1)
    expect(pending[0].signal.aborted).toBe(false)
    pending[0].resolve()
    await settle()
    const isovalues = compute_geometries_async.mock.calls.map(
      ([input]) => input.volumes[0].surfaces[0].isovalue,
    )
    expect(isovalues).toEqual([0.3, 0.5])

    props.volumes = [big_volume()]
    flushSync()
    expect(pending[1].signal.aborted).toBe(true)
  })

  test(`a worker reply missing a signed level fails the whole pair`, async () => {
    const pending = hold_worker_jobs()
    const on_error = vi.fn()
    mount_isosurface({
      volumes: [big_volume()],
      settings: with_layers([layer(0.3, { show_negative: true })]),
      on_error,
    })
    await settle()
    pending[0].resolve(first_worker_result())
    await settle()
    expect(on_error).toHaveBeenCalledWith(expect.stringContaining(`Incomplete surface batch`))
    expect(pending).toHaveLength(1)
    expect(meshes()).toHaveLength(0)
  })

  function first_worker_result() {
    const [level] = compute_geometries_async.mock.calls[0][0].volumes[0].surfaces
    const job = { ...prepare_geometry_grid(positive_volume(), null), surfaces: [level] }
    return compute_isosurface_geometries({ volumes: [job] })
  }

  test(`dropping a pending mirror keeps the positive surface and reverting releases its worker`, async () => {
    const pending = hold_worker_jobs()
    const props = mount_isosurface({ volumes: [big_volume()], building: false })
    const surface = props.settings.layers[0]
    await settle()
    pending[0].resolve(first_worker_result())
    await settle()
    const positive = geometry_of(meshes()[0])
    surface.show_negative = true
    await settle()
    surface.show_negative = false
    surface.isovalue = 0.4
    await settle()
    pending[1].resolve()
    await settle()
    expect(meshes().map(geometry_of)).toContain(positive)
    surface.isovalue = 0.3
    await settle()
    expect(pending[2].signal.aborted).toBe(true)
    expect(props.building).toBe(false)
    expect(geometry_of(meshes()[0])).toBe(positive)
  })

  test(`a completed local worker frame paints while a newer level is pending`, async () => {
    const pending = hold_worker_jobs()
    const props = mount_isosurface({ volumes: [big_volume()] })
    await settle()
    props.settings.layers[0].isovalue = 0.4
    await settle()
    pending[0].resolve(first_worker_result())
    await settle()
    expect(pending).toHaveLength(2)
    expect(meshes()).toHaveLength(2)
    pending[1].resolve()
    await settle()
    expect(meshes()).toHaveLength(0)
  })

  // StructureScene holds a scene snapshot's render acknowledgement while this is true, so
  // exports of large grids used to capture the atoms without their surfaces
  test(`building stays true until a worker rebuild and its queued rerun swap in`, async () => {
    const pending = hold_worker_jobs()
    // a bindable writes back only to a prop the parent passes
    const props = mount_isosurface({ volumes: [big_volume()], building: false })
    flushSync()
    expect(props.building).toBe(true) // requested on mount, before its frame runs it
    await settle()
    props.settings.layers[0].isovalue = 0.4
    await settle()
    pending[0].resolve()
    await settle()
    expect(props.building).toBe(true) // the rerun at 0.4 is in flight
    invalidate.mockClear()
    pending[1].resolve()
    await settle()
    expect(props.building).toBe(false)
    expect(invalidate).toHaveBeenCalled() // a fresh frame for whoever waits on the flag
  })

  // A rebuild requested while a worker job runs is queued for the next frame; the job's end
  // must not clear the flag before that rerun starts
  test(`building stays true for a rebuild requested before a worker job ends`, async () => {
    const pending = hold_worker_jobs()
    const props = mount_isosurface({ volumes: [big_volume()], building: false })
    await settle()
    props.settings.layers[0].isovalue = 0.4
    flushSync() // queues a frame for the rebuild, which has not run yet
    pending[0].resolve()
    await vi.advanceTimersByTimeAsync(0) // microtasks only, no frame
    expect(props.building).toBe(true)
    await settle()
    expect(pending).toHaveLength(2)
    expect(props.building).toBe(true)
  })

  // The rerun queued behind an in-flight worker rebuild used to fire after unmount, starting
  // a worker job (and writing state) for a destroyed component
  test(`a rerun queued behind a worker rebuild is dropped on unmount`, async () => {
    const pending = hold_worker_jobs()
    const props = mount_isosurface({ volumes: [big_volume()] })
    await settle()
    props.settings.layers[0].isovalue = 0.4
    await settle() // queues the rerun behind the in-flight job
    expect(compute_geometries_async.release).not.toHaveBeenCalled()
    teardown?.()
    teardown = undefined
    // its claim released: an idle worker outlived every isosurface
    expect(compute_geometries_async.release).toHaveBeenCalledOnce()
    pending[0].resolve()
    await settle()
    expect(compute_geometries_async).toHaveBeenCalledOnce()
  })

  // the rerun posts the new (halo-widened) window, and the worker never receives the source volume
  test(`a range change during a worker job re-extracts the new window`, async () => {
    const pending = hold_worker_jobs()
    const props = mount_isosurface({ volumes: [big_volume()] })
    await settle()
    props.settings.halo = 0.25
    await settle()
    pending[0].resolve()
    await settle()
    const jobs = compute_geometries_async.mock.calls.map(([input]) => input.volumes[0])
    expect(jobs.map(({ clip }) => clip?.range[0])).toEqual([
      [0, 1],
      [-0.25, 1.25],
    ])
    for (const { grid } of jobs)
      expect(grid.values.length).toBeLessThanOrEqual(MAX_GRID_POINTS)
  })

  test(`cubic worker meshes share mirrored levels, keep nodal and explicit windows in their own frame`, async () => {
    const pending = hold_worker_jobs()
    const volume = make_volume(
      make_grid(56, 49, 32, (idx_x, idx_y, idx_z) =>
        Math.exp(-((idx_x - 28) ** 2 + (idx_y - 24) ** 2 + (idx_z - 16) ** 2) / 64),
      ),
      { periodic: false },
    )
    const props = mount_isosurface({
      volumes: [volume],
      settings: with_layers([layer(0.3, { show_negative: true }), layer(0)], {
        interpolation: `cubic`,
      }),
    })
    await settle()
    const [[job]] = compute_geometries_async.mock.calls
    expect(job.volumes).toHaveLength(2)
    const [focused, nodal] = job.volumes
    expect(focused.surfaces.map(({ isovalue }: { isovalue: number }) => isovalue)).toEqual([
      0.3, -0.3,
    ])
    expect(focused.origin[0]).toBeGreaterThan(0)
    expect(nodal.grid.dims).toEqual([111, 97, 63])
    expect(nodal.origin).toEqual(volume.origin)
    props.settings.display_range = [
      [0.25, 1],
      [0, 1],
      [0, 1],
    ]
    pending[0].resolve()
    await settle()
    const [cropped] = compute_geometries_async.mock.calls[1]
    expect(cropped.volumes).toHaveLength(1)
    expect(cropped.volumes[0].origin).toEqual([1.25, 0, 0])
    expect(cropped.volumes[0].surfaces).toHaveLength(3)
  })

  test(`large grids stay on the main thread where workers are disabled`, async () => {
    hold_worker_jobs()
    worker_gate.workers_disabled = true
    try {
      mount_isosurface({ volumes: [big_volume()] })
      await settle()
      expect(compute_geometries_async).not.toHaveBeenCalled()
    } finally {
      worker_gate.workers_disabled = false
    }
  })

  // the gate counts the output: a 10³ unit cell tiled over 6 x 6 x 6 cells is 216k points
  test.each([
    [`1 1 1`, false],
    [`6 6 6`, true],
  ])(`a small grid in supercell %s uses the worker: %s`, async (scaling, worker) => {
    hold_worker_jobs()
    mount_isosurface({ supercell: parse_supercell_matrix(scaling) })
    await settle()
    expect(compute_geometries_async).toHaveBeenCalledTimes(Number(worker))
  })

  test(`color source volume drives vertex colors and a white base color`, async () => {
    const colored = layer(0.3, { color: `#112233`, opacity: 1, color_volume_id: `1` })
    const props = mount_isosurface({
      volumes: [
        { ...positive_volume(), id: `unrelated`, origin: [3, 0, 0] },
        positive_volume(),
        { ...signed_volume(), id: `1`, origin: [0.1, 0, 0] },
      ],
      settings: with_layers([colored]),
    })
    await settle()
    const geometry = geometry_of(meshes()[0])
    const color_attr = geometry.getAttribute(`color`)
    expect(color_attr.count).toBe(geometry.getAttribute(`position`).count)
    expect(materials()[0].props).toMatchObject({ vertexColors: true, color: `#ffffff` })
    const before = Float32Array.from(color_attr.array)

    props.volumes = props.volumes.toReversed()
    await settle()
    expect(geometry_of(meshes()[0])).toBe(geometry)
    expect(Float32Array.from(color_attr.array)).toEqual(before)
    expect(props.settings.layers[0]).toEqual(colored)

    props.volumes = props.volumes.filter((volume) => volume.id !== `unrelated`)
    await settle()
    expect(geometry_of(meshes()[0])).toBe(geometry)
    expect(Float32Array.from(color_attr.array)).toEqual(before)

    // Remapping through a different colormap reuses the color buffer in place; the in-place
    // needsUpdate is invisible to Threlte, so the on-demand renderer must be invalidated
    invalidate.mockClear()
    props.settings.layers = [{ ...colored, color_scale: `interpolateRdBu` }]
    await settle()
    expect(geometry_of(meshes()[0])).toBe(geometry)
    expect(geometry.getAttribute(`color`).array).toBe(color_attr.array)
    expect(Float32Array.from(color_attr.array)).not.toEqual(before)
    expect(invalidate).toHaveBeenCalled()
    // null value_range ends auto-fit to the surface like an unset range; a set end overrides
    const rdbu_auto = Float32Array.from(color_attr.array)
    for (const [value_range, same] of [
      [[null, null], true],
      [[null, 1e9], false],
    ] as const) {
      props.settings.layers = [
        {
          ...colored,
          color_scale: { scheme: `interpolateRdBu`, value_range: [...value_range] },
        },
      ]
      await settle()
      expect(
        Float32Array.from(color_attr.array).every((val, idx) => val === rdbu_auto[idx]),
      ).toBe(same)
    }
    props.settings.layers = [{ ...colored, color_scale: `interpolateRdBu` }]
    await settle()

    // Replacing a scalar field under the same ID resamples it without rebuilding geometry.
    const before_replacement = Float32Array.from(color_attr.array)
    props.volumes = props.volumes.map((volume) =>
      volume.id === `1` ? { ...positive_volume(), id: `1` } : volume,
    )
    await settle()
    expect(geometry_of(meshes()[0])).toBe(geometry)
    expect(Float32Array.from(color_attr.array)).not.toEqual(before_replacement)
    const replaced_colors = Float32Array.from(color_attr.array)

    // Clearing the color source drops the attribute and restores the solid color
    props.settings.layers = [{ ...colored, color_volume_id: undefined }]
    await settle()
    expect(geometry.getAttribute(`color`)).toBeUndefined()
    expect(materials()[0].props).toMatchObject({ vertexColors: false, color: `#112233` })

    // restoring the same source recolors although its color inputs match the cleared ones
    props.settings.layers = [{ ...colored, color_scale: `interpolateRdBu` }]
    await settle()
    expect(Float32Array.from(geometry.getAttribute(`color`).array)).toEqual(replaced_colors)
  })

  // Every rebuild remapped and re-uploaded all colour-mapped surfaces, also those it reused
  test(`rebuilding one colour-mapped layer leaves the others' colours untouched`, async () => {
    const colored = (isovalue: number) => layer(isovalue, { opacity: 1, color_volume_id: `1` })
    const props = mount_isosurface({
      volumes: [positive_volume(), { ...signed_volume(), id: `1` }],
      settings: with_layers([colored(0.3), colored(0.6)]),
    })
    await settle()
    const [kept, rebuilt] = meshes().map(geometry_of)
    // three bumps an attribute's version on every needsUpdate (GPU re-upload)
    const color_version = () => {
      const color_attr = kept.getAttribute(`color`)
      return color_attr instanceof BufferAttribute ? color_attr.version : -1
    }
    const kept_version = color_version()
    expect(kept_version).toBeGreaterThanOrEqual(0)
    props.settings.layers[1].isovalue = 0.5
    await settle()
    expect(geometry_of(meshes()[0])).toBe(kept)
    expect(color_version()).toBe(kept_version)
    const fresh = geometry_of(meshes()[1])
    expect(fresh).not.toBe(rebuilt)
    expect(fresh.getAttribute(`color`).count).toBe(fresh.getAttribute(`position`).count)
  })

  test(`removing all volumes disposes every geometry`, async () => {
    const props = mount_isosurface()
    await settle()
    const dispose = vi.spyOn(geometry_of(meshes()[0]), `dispose`)
    props.volumes = []
    flushSync()
    expect(meshes()).toHaveLength(0)
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  // A worker that dies after construction (chunk 404, OOM, module import failure) used to be
  // console.error'd only, leaving the user staring at an unchanged scene with no explanation,
  // and a main-thread extraction that threw (e.g. typed-array allocation failure) was an
  // unhandled rejection. Standalone usage reports through the on_error prop; inside a host
  // (Structure) the handler comes from context, and an explicit prop still wins over it
  test.each([
    [`worker`, `on_error prop`, true, false],
    [`worker`, `context handler`, false, true],
    [`worker`, `prop over context`, true, true],
    [`main thread`, `on_error prop`, true, false],
    [`main thread`, `context handler`, false, true],
  ])(`%s failure reports through %s`, async (path, _label, with_prop, with_context) => {
    const error_text =
      path === `worker`
        ? `Failed to fetch dynamically imported module`
        : `Array buffer allocation failed`
    if (path === `worker`) {
      hold_worker_jobs()
      compute_geometries_async.mockRejectedValueOnce(new Error(error_text))
    } else sync_failure.error = new RangeError(error_text)
    const error_spy = vi.spyOn(console, `error`).mockImplementation(() => {})
    const prop_handler = vi.fn()
    const context_handler = vi.fn()
    const props = mount_isosurface(
      {
        volumes: [path === `worker` ? big_volume() : positive_volume()],
        on_error: with_prop ? prop_handler : undefined,
        building: false,
      },
      with_context ? new Map([[ISOSURFACE_ERROR_CONTEXT, context_handler]]) : undefined,
    )
    try {
      await settle()
    } finally {
      sync_failure.error = null
    }
    expect(compute_geometries_async).toHaveBeenCalledTimes(path === `worker` ? 1 : 0)
    const [winner, loser] = with_prop
      ? [prop_handler, context_handler]
      : [context_handler, prop_handler]
    expect(winner).toHaveBeenCalledExactlyOnceWith(`Isosurface geometry failed: ${error_text}`)
    expect(loser).not.toHaveBeenCalled()
    expect(meshes()).toHaveLength(0)
    expect(error_spy).toHaveBeenCalled()
    expect(props.building).toBe(false)
    if (path === `main thread`) {
      // the failed rebuild left no stale state: the next geometry change extracts again
      props.settings = with_layers([layer(0.4)])
      await settle()
      expect(meshes()).toHaveLength(2) // back + front pass of the translucent surface
    }
  })
})
