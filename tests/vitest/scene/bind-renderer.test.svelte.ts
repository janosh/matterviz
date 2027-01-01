import { globSync, readFileSync } from 'node:fs'
import { renderer_registry, scene_registry } from '#lib/scene/capture.ts'
import {
  bind_renderer,
  create_renderer,
  webgpu_available,
} from '#lib/scene/bind-renderer.svelte.ts'
import { currentWritable } from '@threlte/core'
import type * as threlte_core from '@threlte/core'
import { flushSync } from 'svelte'
import { type Camera, type Scene, type WebGPURenderer, WebGPUBackend } from 'three/webgpu'
import { beforeAll, describe, expect, onTestFinished, test, vi } from 'vite-plus/test'

// Stub only useThrelte: the real currentWritable's `.current` is a non-reactive read while
// `.subscribe` is the reactive channel the fix depends on.
let fake_threlte: {
  scene: Scene
  camera: ReturnType<typeof currentWritable<Camera>>
  renderer?: WebGPURenderer
}
vi.mock(`@threlte/core`, async (original) => ({
  ...(await original<typeof threlte_core>()),
  useThrelte: () => fake_threlte,
}))

const fake_camera = (identifier: number) => ({ id: identifier }) as unknown as Camera
const fake_scene = { name: `scene` } as unknown as Scene

// WebGPURenderer falls back to WebGL2 without WebGPU, so a browser with only WebGL2 (Firefox
// on Linux has no navigator.gpu, #525) must still mount the canvas
test.each([
  [`WebGPU and WebGL2`, true, true, true],
  [`only WebGL2`, false, true, true],
  [`only WebGPU`, true, false, true],
  [`neither (happy-dom, SSR)`, false, false, false],
])(`webgpu_available with %s: %s`, (_, gpu, webgl2, expected) => {
  if (gpu) {
    Object.defineProperty(navigator, `gpu`, { value: {}, configurable: true })
    onTestFinished(() => void Reflect.deleteProperty(navigator, `gpu`))
  }
  if (webgl2) {
    vi.stubGlobal(`WebGL2RenderingContext`, {})
    onTestFinished(() => void vi.unstubAllGlobals())
  }
  expect(webgpu_available()).toBe(expected)
})

test(`bind_renderer registers the canvas and re-binds on every camera swap until teardown`, () => {
  const [cam1, cam2, cam3] = [fake_camera(1), fake_camera(2), fake_camera(3)]
  const dom_element = document.createElement(`canvas`)
  const renderer = { domElement: dom_element } as unknown as WebGPURenderer
  fake_threlte = { scene: fake_scene, camera: currentWritable(cam1), renderer }
  const on_bind = vi.fn()

  const cleanup = $effect.root(() => {
    bind_renderer(on_bind)
  })
  flushSync()
  expect(on_bind.mock.calls).toStrictEqual([[fake_scene, cam1]]) // initial bind
  expect(renderer_registry.get(dom_element)).toBe(renderer)
  expect(scene_registry.get(dom_element)).toStrictEqual({
    scene: fake_scene,
    camera: cam1,
    ready: undefined,
  })

  // Threlte replaces the active camera (e.g. remount on a cell/supercell change);
  // the subscription must re-fire on_bind so consumers and the export registry follow it.
  fake_threlte.camera.set(cam2)
  expect(on_bind.mock.calls).toStrictEqual([
    [fake_scene, cam1],
    [fake_scene, cam2],
  ])
  expect(scene_registry.get(dom_element)?.camera).toBe(cam2)

  // After teardown the subscription is gone: further swaps must not re-bind.
  cleanup()
  fake_threlte.camera.set(cam3)
  expect(on_bind).toHaveBeenCalledTimes(2)
  expect(scene_registry.get(dom_element)?.camera).toBe(cam2)
})

// three floors the drawing buffer but styled the canvas at the measured fractional size, so the
// browser resampled (blurred) every frame; the canvas is now styled at the size drawn
test(`create_renderer styles the canvas at its drawing buffer size`, async () => {
  const error_spy = vi.spyOn(console, `error`).mockImplementation(() => {})
  const canvas = document.createElement(`canvas`)
  const renderer = create_renderer(canvas)
  renderer.setSize(574.5, 234.67)
  expect([canvas.width, canvas.height]).toStrictEqual([574, 234])
  expect([canvas.style.width, canvas.style.height]).toStrictEqual([`574px`, `234px`])
  renderer.setPixelRatio(2)
  expect([canvas.width, canvas.height]).toStrictEqual([1149, 469])
  expect([canvas.style.width, canvas.style.height]).toStrictEqual([`574.5px`, `234.5px`])
  // an explicit updateStyle=false still leaves the style alone
  renderer.setSize(300.25, 200.75, false)
  expect(canvas.style.width).toBe(`574.5px`)
  await vi.waitUntil(() => error_spy.mock.calls.length > 0)
})

// three's destroyAttribute calls data.buffer.destroy() unguarded, which threw for a refused
// upload from an effect teardown, outside Svelte's error boundaries, and froze the page.
describe(`destroyAttribute guard`, () => {
  beforeAll(async () => {
    // create_renderer installs the guard before constructing anything, so no GPU is needed;
    // three's WebGL2 fallback init() rejects in happy-dom, swallowed to keep stderr clean.
    const error_spy = vi.spyOn(console, `error`).mockImplementation(() => {})
    create_renderer(document.createElement(`canvas`))
    await vi.waitUntil(() => error_spy.mock.calls.length > 0)
    error_spy.mockRestore()
  })

  // three's shipped types stop at Backend's public surface, same reason the source declares its
  // own view of the DataMap methods, so reach the patched method through a local type
  const backend_proto = WebGPUBackend.prototype as unknown as {
    destroyAttribute: (attribute: object) => void
  }
  // three's own destroyAttribute lives on attributeUtils; stubbing it isolates our override
  const fake_backend = (data: { buffer?: { destroy: () => void } }) => ({
    get: vi.fn(() => data),
    delete: vi.fn(),
    attributeUtils: { destroyAttribute: vi.fn() },
  })

  // no buffer: createBuffer threw before it assigned one. With one, three's own path deletes.
  test.each([
    [`drops the entry instead of throwing when the upload was refused`, undefined],
    [`delegates to three untouched when the upload succeeded`, { destroy: vi.fn() }],
  ])(`%s`, (_name, buffer) => {
    const backend = fake_backend({ buffer })
    const attribute = { name: `position` }
    expect(() => backend_proto.destroyAttribute.call(backend, attribute)).not.toThrow()
    expect(backend.delete.mock.calls).toStrictEqual(buffer ? [] : [[attribute]])
    expect(backend.attributeUtils.destroyAttribute.mock.calls).toStrictEqual(
      buffer ? [[attribute]] : [],
    )
  })

  test(`looks interleaved attributes up by their shared buffer data`, () => {
    const interleaved_data = { array: new Float32Array(3) }
    const backend = fake_backend({})
    const attribute = { isInterleavedBufferAttribute: true, data: interleaved_data }

    backend_proto.destroyAttribute.call(backend, attribute)
    expect(backend.get).toHaveBeenCalledExactlyOnceWith(interleaved_data)
    // the dead entry lives under the shared data too, so that is what gets dropped
    expect(backend.delete).toHaveBeenCalledExactlyOnceWith(interleaved_data)
  })
})

// Threlte's <Canvas> defaults to PCFSoftShadowMap, which WebGPURenderer warns has been removed on
// every mount. No scene here casts shadows, so every canvas turns shadow maps off.
test(`every Threlte <Canvas> disables shadow maps`, () => {
  const canvases = globSync(`src/lib/**/*.svelte`).flatMap((path) =>
    [...readFileSync(path, `utf8`).matchAll(/<Canvas\s[^>]*>/g)].map(([tag]) => [path, tag]),
  )
  expect(canvases.length).toBeGreaterThanOrEqual(7)
  for (const [path, tag] of canvases) expect(tag, path).toContain(`shadows={false}`)
})
