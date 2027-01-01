// Mounts Isosurface.svelte against a recording Threlte stub: layer resolution, geometry
// rebuild/reuse, lobe signs, render ordering and cross-volume vertex coloring.
import { ISOSURFACE_ERROR_CONTEXT } from '#lib/isosurface/context.ts'
import * as coloring from '#lib/isosurface/coloring.ts'
import * as geometry_module from '#lib/isosurface/geometry.ts'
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
import * as worker_client from 'svelte-widgets/worker-client'
import { parse_supercell_matrix } from '#lib/structure/supercell.ts'
import {
  prepare_geometry_grid,
  sample_volume_at_positions,
  type VolumeWindow,
} from '#lib/isosurface/sampling.ts'
import { flushSync, mount, unmount, type ComponentProps } from 'svelte'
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
import {
  empty_mesh,
  make_grid,
  make_volume,
  remote_volume,
  triangle_mesh,
} from '../test-fixtures.ts'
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

type Props = ComponentProps<typeof Isosurface> & {
  volumes: VolumeSource[]
  settings: IsosurfaceSettings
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
// Worker jobs remain pending until the test resolves them.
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

function mount_worker() {
  const pending = hold_worker_jobs()
  const props = mount_isosurface({ volumes: [big_volume()], building: false })
  return { props, pending, surface: props.settings.layers[0] }
}

function first_worker_result() {
  const [level] = compute_geometries_async.mock.calls[0][0].volumes[0].surfaces
  const job = { ...prepare_geometry_grid(positive_volume(), null), surfaces: [level] }
  return geometry_module.compute_isosurface_geometries({ volumes: [job] })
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

const geometries = () => meshes().map(geometry_of)
const first_geometry = () => geometry_of(meshes()[0])
const vertex_colors = () => first_geometry().getAttribute(`color`).array.slice()

function mount_provider(overrides: Partial<IsosurfaceLayer> = {}) {
  const local = positive_volume()
  const volume = remote_volume(local)
  const mesh = triangle_mesh()
  const provider = vi.fn<IsosurfaceProvider>().mockResolvedValue(mesh)
  const sample = vi.fn<ScalarProvider>().mockResolvedValue(new Float32Array([0, 1, 2]))
  const on_error = vi.fn()
  const props = mount_isosurface({
    volumes: [
      volume,
      { ...volume, id: `color` },
      { ...volume, id: `other` },
      { ...local, id: `local` },
    ],
    settings: with_layers([layer(0.3, overrides)]),
    volume_provider: { geometry: provider, scalars: sample },
    on_error,
  })
  const { settings, volumes } = props
  const [surface] = settings.layers
  const change = (patch: Partial<IsosurfaceLayer>) => {
    Object.assign(surface, patch)
    return settle()
  }
  const pending = Promise.withResolvers<typeof mesh>()
  return { mesh, provider, sample, on_error, props, change, pending, settings, volumes }
}

test.each([`other`, `renamed`])(`keep colors until %s field arrives`, async (id) => {
  const { provider, sample, volumes, change } = mount_provider({ color_volume_id: `color` })
  await settle()
  const geometry = first_geometry()
  const original = vertex_colors()
  const pending = Promise.withResolvers<Float32Array>()
  sample.mockReturnValueOnce(pending.promise)
  if (id === `renamed`) volumes[1].id = id
  await change({ color_volume_id: id, color_scale: { value_range: [0, 8] } })
  expect(sample.mock.lastCall?.[0].volume_id).toBe(id)
  expect(vertex_colors()).toStrictEqual(original)
  pending.resolve(new Float32Array([8, 4, NaN]))
  await settle()
  expect(vertex_colors()).not.toStrictEqual(original)
  expect(first_geometry()).toBe(geometry)
  expect(provider).toHaveBeenCalledOnce()
})

test(`replacing the scalar callback repaints equal-range colors on the same mesh`, async () => {
  const { props, provider } = mount_provider({ color_volume_id: `color` })
  await settle()
  const geometry = first_geometry()
  const original = vertex_colors()
  props.volume_provider = {
    geometry: provider,
    scalars: async () => new Float32Array([2, 1, 0]),
  }
  await settle()
  expect(first_geometry()).toBe(geometry)
  expect(vertex_colors().slice(0, 3)).toStrictEqual(original.slice(6))
  expect(vertex_colors()).not.toStrictEqual(original)
})

test(`scalars in a geometry reply save the request for their own color only`, async () => {
  const { mesh, provider, sample, settings, change } = mount_provider({
    color_volume_id: `color`,
  })
  provider.mockResolvedValue({ ...mesh, scalars: new Float32Array([0, 1, 2]) })
  settings.layers.push(layer(0.3, { color_volume_id: `other` }))
  await settle()
  expect(provider).toHaveBeenCalledOnce()
  await change({ isovalue: 0.5 })
  expect(provider).toHaveBeenCalledTimes(2)
  expect(sample.mock.calls.map(([{ volume_id }]) => volume_id)).toStrictEqual([`other`])
})

test.each([`other`, `renamed`])(`late inline scalars never color %s field`, async (id) => {
  const { mesh, provider, sample, volumes, change, pending } = mount_provider({
    color_volume_id: `color`,
  })
  provider.mockReturnValueOnce(pending.promise)
  await settle()
  if (id === `renamed`) volumes[1].id = id
  await change({ color_volume_id: id })
  const inline = { ...mesh, scalars: new Float32Array([0, 1, 2]) }
  pending.resolve(inline)
  await settle()
  expect(provider).toHaveBeenCalledOnce()
  expect(sample.mock.calls.map(([{ volume_id }]) => volume_id)).toStrictEqual([id])
})

test(`returning to a displayed level before new colors arrive requests no mesh`, async () => {
  const { provider, sample, change } = mount_provider({ color_volume_id: `color` })
  await settle()
  const displayed = first_geometry()
  sample.mockReturnValueOnce(Promise.withResolvers<Float32Array>().promise)
  await change({ isovalue: 0.5 })
  await change({ isovalue: 0.3 })
  expect(provider).toHaveBeenCalledTimes(2)
  expect(first_geometry()).toBe(displayed)
})

test.each([true, false])(`bad colors preserve the mesh (inline=%s)`, async (inline) => {
  const scalars = new Float32Array(2)
  const { mesh, provider, sample, change, on_error } = mount_provider()
  await settle()
  const previous = first_geometry()
  if (inline) provider.mockResolvedValueOnce({ ...mesh, scalars })
  else sample.mockResolvedValueOnce(scalars)
  await change({ isovalue: 0.5, color_volume_id: `color` })
  expect(on_error).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining(`got 2 Float32Array`),
  )
  expect(sample).toHaveBeenCalledTimes(Number(!inline))
  expect(first_geometry()).toBe(previous)
  await change({ color_volume_id: undefined })
  expect(first_geometry()).not.toBe(previous)
  expect(provider).toHaveBeenCalledTimes(2)
})

test(`bad geometry preserves the displayed mesh`, async () => {
  const { mesh, provider, change, on_error } = mount_provider()
  await settle()
  const previous = first_geometry()
  provider.mockResolvedValueOnce({ ...mesh, indices: new Uint32Array([0, 1, 3]) })
  await change({ isovalue: 0.5 })
  expect(on_error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`vertex index`))
  expect(first_geometry()).toBe(previous)
})

test(`provider skips style edits and supersedes pending interpolation changes`, async () => {
  const { mesh, provider, sample, props, settings, change, on_error, pending } =
    mount_provider()
  await settle()
  expect(provider.mock.calls[0][0]).toMatchObject({
    interpolation: `linear`,
    color_volume_id: undefined,
  })
  await change({ color_volume_id: `color` })
  expect(first_geometry().getAttribute(`color`)).toBeDefined()
  await change({ opacity: 0.4, color_scale: { value_range: [0, 3] } })
  props.volume_provider = { geometry: provider, scalars: sample } // only the object is new
  await settle()
  expect(provider).toHaveBeenCalledOnce()
  expect(sample).toHaveBeenCalledOnce()
  const previous = first_geometry()
  provider.mockReturnValueOnce(pending.promise)
  settings.interpolation = `cubic`
  await settle()
  const [{ interpolation, signal }] = provider.mock.calls[1]
  expect(interpolation).toBe(`cubic`)
  provider.mockRejectedValueOnce(new Error(`offline`))
  await change({ isovalue: 0.45 })
  expect(signal.aborted).toBe(true)
  pending.resolve(mesh)
  await settle()
  expect(on_error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`offline`))
  expect(first_geometry()).toBe(previous)
})

test(`signed requests carry the host window without UI state`, async () => {
  const { props, settings, provider } = mount_provider({ show_negative: true, isovalue: -0.4 })
  settings.interpolation = `cubic`
  settings.display_range = [
    [0.2, 0.8],
    [0, 1],
    [0, 1],
  ]
  await settle()
  expect(provider.mock.calls.map(([request]) => request.isovalue)).toStrictEqual([-0.4, 0.4])
  for (const [{ signal, ...payload }] of provider.mock.calls) {
    expect(signal.aborted).toBe(false)
    expect(structuredClone(payload)).toMatchObject({
      volume_id: `0`,
      window: { range: settings.display_range },
      interpolation: `cubic`,
    })
    expect(payload).not.toHaveProperty(`layer`)
  }
  settings.display_range = undefined
  props.supercell = parse_supercell_matrix(`1 1 0 -1 1 0 0 0 1`)
  await settle()
  const frame = provider.mock.lastCall?.[0].window?.frame
  expect(structuredClone(frame)).toStrictEqual(props.supercell)
})

const mirrored = { show_negative: true, opacity: 1 }

test(`a failed sign change preserves both geometries and their polarity`, async () => {
  const { provider, settings, change, on_error } = mount_provider({
    ...mirrored,
    isovalue: 0.2,
  })
  await settle()
  const previous = geometries()
  const { color, negative_color } = settings.layers[0]
  const polarity = () => materials().map((material) => material.props.color)
  expect(polarity()).toStrictEqual([color, negative_color])
  provider.mockRejectedValueOnce(new Error(`offline`))
  await change({ isovalue: -0.3 })
  expect(on_error).toHaveBeenCalledOnce()
  expect(meshes()).toHaveLength(2)
  for (const [idx, geometry] of geometries().entries()) expect(geometry).toBe(previous[idx])
  expect(polarity()).toStrictEqual([color, negative_color])
})

test(`local layers survive a stalled remote request and its failure`, async () => {
  const { provider, settings, pending, on_error } = mount_provider()
  provider.mockReturnValueOnce(pending.promise)
  settings.layers.push(layer(0.5, { volume_id: `local`, opacity: 1 }))
  await settle()
  expect(meshes()).toHaveLength(1)
  const local = first_geometry()
  expect(local.getAttribute(`position`).count).toBeGreaterThan(3)
  pending.reject(new Error(`offline`))
  await settle()
  expect(on_error).toHaveBeenCalledOnce()
  expect(meshes()).toHaveLength(1)
  expect(first_geometry()).toBe(local)
  expect(provider).toHaveBeenCalledOnce()
})

test(`remote edits leave a pending worker job alone`, async () => {
  const pending = hold_worker_jobs()
  const { provider, mesh, settings, volumes, change, pending: stalled } = mount_provider()
  provider.mockReturnValue(stalled.promise)
  volumes.push({ ...big_volume(), id: `big` })
  settings.layers.push(layer(0.5, { volume_id: `big`, opacity: 1 }))
  for (const isovalue of [0.3, 0.4, 0.5]) await change({ isovalue })
  expect(pending).toHaveLength(1)
  expect(pending[0].signal.aborted).toBe(false)
  pending[0].resolve(first_worker_result())
  await settle()
  expect(meshes()).toHaveLength(1)
  stalled.resolve(mesh)
  await settle()
  expect(meshes()).toHaveLength(3)
  expect(pending).toHaveLength(1)
})

test(`waiting layers in reverse shell order keep their color ranges`, async () => {
  const { provider, pending, settings, change } = mount_provider({ color_volume_id: `color` })
  const range = vi.spyOn(coloring, `scalar_extrema`)
  settings.layers.push(layer(0.1, { color_volume_id: `color` }))
  await settle()
  expect(range).toHaveBeenCalledTimes(2)
  await change({ color_scale: `interpolateTurbo` })
  expect(range).toHaveBeenCalledTimes(2)
  provider.mockReturnValue(pending.promise)
  await change({ isovalue: 0.5 }) // first one pending, then both
  settings.layers[1].isovalue = 0.2
  await change({ isovalue: 0.6 })
  expect(range).toHaveBeenCalledTimes(2)
})

test(`hiding a duplicate keeps the other layer's colors while its replacement loads`, async () => {
  const { settings, volumes, sample, change } = mount_provider({
    opacity: 1,
    color_volume_id: `color`,
  })
  sample.mockResolvedValueOnce(new Float32Array([2, 1, 0]))
  volumes.push({ ...volumes[1], id: `third` })
  settings.layers.push(layer(0.3, { opacity: 1, color_volume_id: `other` }))
  await settle()
  const [, kept] = geometries()
  const colors = kept.getAttribute(`color`).array.slice()
  const pending = Promise.withResolvers<Float32Array>()
  sample.mockReturnValueOnce(pending.promise)
  settings.layers[1].color_volume_id = `third`
  await change({ visible: false })
  expect(first_geometry()).toBe(kept)
  pending.reject(new Error(`offline`))
  await settle()
  expect(vertex_colors()).toStrictEqual(colors)
})

test(`a duplicate layer shares the request but owns its geometry`, async () => {
  const { provider, settings, change, pending } = mount_provider({ opacity: 1 })
  settings.layers.push(layer(0.3, { opacity: 1, color: `red` }))
  await settle()
  expect(provider).toHaveBeenCalledOnce()
  const original = geometries()
  expect(new Set(original).size).toBe(2)
  for (const [isovalue, calls] of [
    [0.3, 1],
    [0.5, 2],
  ]) {
    settings.layers.push(layer(isovalue, { opacity: 1, color: `green` }))
    await settle()
    expect(provider).toHaveBeenCalledTimes(calls)
    const current = geometries()
    expect(new Set(current).size).toBe(settings.layers.length)
    for (const [idx, geometry] of original.entries()) expect(current[idx]).toBe(geometry)
  }
  // A layer can request the mesh that another one still shows while its own loads.
  provider.mockReturnValueOnce(pending.promise)
  settings.layers[3].isovalue = 0.6
  await change({ isovalue: 0.5 })
  expect(new Set(geometries()).size).toBe(4)
})

test.each([`local`, `remote`])(`remote colors on %s geometry need scalars`, async (kind) => {
  const { mesh, provider, on_error, props } = mount_provider({ color_volume_id: `color` })
  // Inline scalars only save a request. They don't replace the callback.
  provider.mockResolvedValue({ ...mesh, scalars: new Float32Array([0, 1, 2]) })
  if (kind === `local`) props.volumes[0] = positive_volume()
  props.volume_provider = { geometry: provider }
  await settle()
  expect(on_error).toHaveBeenCalledWith(
    expect.stringContaining(`Missing scalar provider for color`),
  )
  expect(meshes()).toHaveLength(0)
})

test(`a remote color field gets transferable positions and resamples only on field changes`, async () => {
  const { props, provider, change, on_error } = mount_provider({ opacity: 1 })
  const color = signed_volume()
  const sample = vi.fn<ScalarProvider>(async ({ positions }) => {
    const points = structuredClone(positions, { transfer: [positions.buffer] })
    return sample_volume_at_positions(color, points)
  })
  props.volume_provider = { geometry: provider, scalars: sample }
  props.volumes[0] = positive_volume()
  await settle()
  const geometry = first_geometry()
  const positions = geometry.getAttribute(`position`)
  await change({ color_volume_id: `color` })
  expect(sample).toHaveBeenCalledExactlyOnceWith({
    volume_id: `color`,
    positions: expect.any(Float32Array),
    signal: expect.any(AbortSignal),
  })
  expect(first_geometry()).toBe(geometry)
  expect(geometry.getAttribute(`position`)).toBe(positions)
  expect(positions.array.length).toBeGreaterThan(0)
  const original = vertex_colors()
  await change({ color_scale: { value_range: [-2, 2] } })
  expect(vertex_colors()).not.toStrictEqual(original)
  // Closures with identical source can capture different colors.
  for (const [hex, rgb] of [
    [`#ff0000`, [1, 0, 0]],
    [`#0000ff`, [0, 0, 1]],
  ] as const) {
    await change({ color_scale: { scheme: () => hex } })
    expect(vertex_colors().slice(0, 3)).toStrictEqual(new Float32Array(rgb))
  }
  expect(first_geometry()).toBe(geometry)
  expect(sample).toHaveBeenCalledOnce()
  const pending = Promise.withResolvers<Float32Array>()
  sample.mockReturnValueOnce(pending.promise)
  await change({ color_volume_id: `other` })
  await change({ color_volume_id: `color` })
  expect(sample).toHaveBeenCalledTimes(2)
  expect(sample.mock.calls[1][0].signal.aborted).toBe(true)
  pending.reject(new Error(`obsolete`))
  await settle()
  expect(on_error).not.toHaveBeenCalled()
  expect(first_geometry()).toBe(geometry)
  expect(provider).not.toHaveBeenCalled()
})

test(`local grids and colors stay local alongside a remote mesh`, async () => {
  const { provider, settings, mesh, change } = mount_provider()
  settings.layers.push(layer(0.5, { volume_id: `local`, opacity: 1 }))
  await settle()
  expect(provider).toHaveBeenCalledOnce()
  expect(geometries().some((geo) => geo.getAttribute(`position`).count > 3)).toBe(true)
  await change({ color_volume_id: `local` })
  expect(provider).toHaveBeenCalledOnce()
  const remote = geometries().find(
    (geo) => geo.getAttribute(`position`).array === mesh.positions,
  )
  expect(remote?.getAttribute(`color`)?.count).toBe(mesh.positions.length / 3)
})

test.each([undefined, `local`])(`switch a remote color to %s offline`, async (id) => {
  const { provider, sample, change, on_error } = mount_provider({ color_volume_id: `color` })
  await settle()
  const geometry = first_geometry()
  const original = vertex_colors()
  provider.mockRejectedValue(new Error(`offline`))
  sample.mockRejectedValue(new Error(`offline`))
  await change({ color_volume_id: id })
  expect(on_error).not.toHaveBeenCalled()
  expect(provider).toHaveBeenCalledOnce()
  expect(first_geometry()).toBe(geometry)
  if (id) expect(vertex_colors()).not.toStrictEqual(original)
  else expect(first_geometry().getAttribute(`color`)).toBeUndefined()
  // Local colors must not be written into the host's buffer.
  expect(await sample.mock.results[0].value).toStrictEqual(new Float32Array([0, 1, 2]))
})

test.each([false, true])(`mirror fails (shared=%s)`, async (shared) => {
  const { provider, settings, mesh, on_error, pending } = mount_provider(mirrored)
  provider.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error(`offline`))
  if (shared) settings.layers.push(layer(0.3, { opacity: 1 }))
  await settle()
  expect(on_error).toHaveBeenCalledOnce()
  pending.resolve(mesh)
  await settle()
  expect(meshes()).toHaveLength(Number(shared))
  expect(provider).toHaveBeenCalledTimes(2)
})

test.each([`other`, `renamed`])(`failed switch to %s hides old fields`, async (id) => {
  const { settings, volumes, provider, on_error, change } = mount_provider()
  settings.layers.push(layer(0.4))
  await settle()
  expect(meshes().length).toBeGreaterThan(1)
  provider.mockRejectedValueOnce(new Error(`unavailable`))
  if (id === `renamed`) volumes[0].id = id
  settings.layers[1].volume_id = id
  await change({ visible: false })
  expect(on_error).toHaveBeenCalledOnce()
  expect(meshes()).toHaveLength(0)
})

test(`an empty remote surface needs no color samples`, async () => {
  const { provider, sample, on_error } = mount_provider({ color_volume_id: `other` })
  provider.mockResolvedValueOnce(empty_mesh)
  await settle()
  expect(sample).not.toHaveBeenCalled()
  expect(on_error).not.toHaveBeenCalled()
  expect(meshes()).toHaveLength(0)
})

test(`a moving layer keeps other pending signed levels and discards late results`, async () => {
  const { provider, settings, mesh, change, on_error, pending } = mount_provider(mirrored)
  provider.mockReturnValue(pending.promise)
  for (let idx = 2; idx <= 6; idx++) settings.layers.push(layer(idx / 10, mirrored))
  for (let frame = 0; frame < 20; frame++) await change({ isovalue: 0.1 + frame * 0.001 })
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
    expect(mesh_nodes.map((node) => node.props.renderOrder)).toStrictEqual([0, 1])
    const geometry = geometry_of(mesh_nodes[0])
    expect(geometry_of(mesh_nodes[1])).toBe(geometry) // both passes share one geometry
    expect(geometry.getAttribute(`position`).count).toBeGreaterThan(0)
    expect(geometry.getAttribute(`normal`).count).toBe(geometry.getAttribute(`position`).count)
    expect(geometry.getAttribute(`color`)).toBeUndefined()
    // a translucent satin layer takes the shell material (opaque ones stay standard, below)
    expect(materials().map((node) => node.tag)).toStrictEqual(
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
    expect(new Set(nodes.map((node) => node.props.renderOrder))).toStrictEqual(new Set([0]))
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
    expect(colors).toStrictEqual(expected_colors)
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
    const [{ positions }] = geometry_module.compute_isosurface_geometries({ volumes: [job] }).surfaces
    expect(meshes().map((node) => geometry_of(node).getAttribute(`position`).array)).toStrictEqual([positions])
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
    expect(meshes().map((node) => node.props.renderOrder)).toStrictEqual([0, 2])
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

    // a host replaces its settings to move the slider. The same meshes and materials take the
    // new geometry: three recompiles the shaders of new ones
    const scene = [...threlte_stub.nodes]
    const surface_materials = scene.map(({ props: { is } }) => is)
    props.settings = with_layers([{ ...props.settings.layers[0], isovalue: 0.5 }])
    await settle()
    expect(threlte_stub.nodes).toHaveLength(scene.length)
    for (const [idx, node] of threlte_stub.nodes.entries()) {
      expect(node).toBe(scene[idx])
      expect(node.props.is).toBe(surface_materials[idx])
    }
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
    const { props, pending } = mount_worker()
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
    expect(isovalues).toStrictEqual([0.3, 0.5])

    props.volumes = [big_volume()]
    flushSync()
    expect(pending[1].signal.aborted).toBe(true)
  })

  test(`dropping a pending mirror keeps the positive surface and reverting releases its worker`, async () => {
    const { props, surface, pending } = mount_worker()
    await settle()
    pending[0].resolve(first_worker_result())
    await settle()
    const positive = first_geometry()
    surface.show_negative = true
    await settle()
    surface.show_negative = false
    surface.isovalue = 0.4
    await settle()
    pending[1].resolve()
    await settle()
    expect(geometries()).toContain(positive)
    surface.isovalue = 0.3
    await settle()
    expect(pending[2].signal.aborted).toBe(true)
    expect(props.building).toBe(false)
    expect(first_geometry()).toBe(positive)
  })

  // A scene snapshot waits for building to clear, including any queued rerun.
  test.each([
    [true, false],
    [false, false],
    [false, true],
  ])(
    `building waits for the last frame (early=%s, populated=%s)`,
    async (early, populated) => {
      const { props, surface, pending } = mount_worker()
      flushSync()
      expect(props.building).toBe(true)
      await settle()
      surface.isovalue = 0.4
      if (early) flushSync()
      else await settle()
      pending[0].resolve(populated ? first_worker_result() : undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(props.building).toBe(true)
      await settle()
      expect(pending).toHaveLength(2)
      expect(props.building).toBe(true)
      expect(meshes()).toHaveLength(populated ? 2 : 0)
      invalidate.mockClear()
      pending[1].resolve()
      await settle()
      expect(meshes()).toHaveLength(0)
      expect(props.building).toBe(false)
      expect(invalidate).toHaveBeenCalled()
    },
  )

  // The rerun queued behind an in-flight worker rebuild used to fire after unmount, starting
  // a worker job (and writing state) for a destroyed component
  test(`a rerun queued behind a worker rebuild is dropped on unmount`, async () => {
    const { props, pending } = mount_worker()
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
    const { props, pending } = mount_worker()
    await settle()
    props.settings.halo = 0.25
    await settle()
    // the finished window draws until its replacement lands, else a drag shows nothing
    pending[0].resolve(first_worker_result())
    await settle()
    expect(meshes()).toHaveLength(2)
    const jobs = compute_geometries_async.mock.calls.map(([input]) => input.volumes[0])
    expect(jobs.map(({ clip }) => clip?.range[0])).toStrictEqual([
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
    expect(
      focused.surfaces.map(({ isovalue }: { isovalue: number }) => isovalue),
    ).toStrictEqual([0.3, -0.3])
    expect(focused.origin[0]).toBeGreaterThan(0)
    expect(nodal.grid.dims).toStrictEqual([111, 97, 63])
    expect(nodal.origin).toStrictEqual(volume.origin)
    props.settings.display_range = [
      [0.25, 1],
      [0, 1],
      [0, 1],
    ]
    pending[0].resolve()
    await settle()
    const [cropped] = compute_geometries_async.mock.calls[1]
    expect(cropped.volumes).toHaveLength(1)
    expect(cropped.volumes[0].origin).toStrictEqual([1.25, 0, 0])
    expect(cropped.volumes[0].surfaces).toHaveLength(3)
  })

  test(`large grids stay on the main thread where workers are disabled`, async () => {
    hold_worker_jobs()
    // Embedded hosts can disable workers even when global Worker exists.
    vi.spyOn(worker_client, `can_create_worker`).mockReturnValue(false)
    mount_isosurface({ volumes: [big_volume()] })
    await settle()
    expect(compute_geometries_async).not.toHaveBeenCalled()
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
    expect(Float32Array.from(color_attr.array)).toStrictEqual(before)
    expect(props.settings.layers[0]).toStrictEqual(colored)

    props.volumes = props.volumes.filter((volume) => volume.id !== `unrelated`)
    await settle()
    expect(geometry_of(meshes()[0])).toBe(geometry)
    expect(Float32Array.from(color_attr.array)).toStrictEqual(before)

    // Remapping through a different colormap reuses the color buffer in place; the in-place
    // needsUpdate is invisible to Threlte, so the on-demand renderer must be invalidated
    invalidate.mockClear()
    props.settings.layers = [{ ...colored, color_scale: `interpolateRdBu` }]
    await settle()
    expect(geometry_of(meshes()[0])).toBe(geometry)
    expect(geometry.getAttribute(`color`).array).toBe(color_attr.array)
    expect(Float32Array.from(color_attr.array)).not.toStrictEqual(before)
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
    expect(Float32Array.from(color_attr.array)).not.toStrictEqual(before_replacement)
    const replaced_colors = Float32Array.from(color_attr.array)

    // Clearing the color source drops the attribute and restores the solid color
    props.settings.layers = [{ ...colored, color_volume_id: undefined }]
    await settle()
    expect(geometry.getAttribute(`color`)).toBeUndefined()
    expect(materials()[0].props).toMatchObject({ vertexColors: false, color: `#112233` })

    // restoring the same source recolors although its color inputs match the cleared ones
    props.settings.layers = [{ ...colored, color_scale: `interpolateRdBu` }]
    await settle()
    expect(Float32Array.from(geometry.getAttribute(`color`).array)).toStrictEqual(
      replaced_colors,
    )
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
    const scan = vi.spyOn(coloring, `scalar_extrema`)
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
    expect(scan).toHaveBeenCalledOnce()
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
    } else {
      vi.spyOn(geometry_module, `compute_isosurface_geometries`).mockImplementationOnce(() => {
        throw new RangeError(error_text)
      })
    }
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
    await settle()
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
