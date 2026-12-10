import ChemPotDiagram3D from '#lib/chempot-diagram/ChemPotDiagram3D.svelte'
import type ChemPotScene3D from '#lib/chempot-diagram/ChemPotScene3D.svelte'
import type { PhaseData } from '#lib/convex-hull/types.ts'
import type * as scene_module from '#lib/scene/index.ts'
import type * as threlte_core from '@threlte/core'
import { type ComponentProps, flushSync, mount, tick, unmount } from 'svelte'
import * as THREE from 'three/webgpu'
import { expect, onTestFinished, test, vi } from 'vite-plus/test'
import { threlte_stub } from '../isosurface/threlte-stub.ts'
import { mount_scene } from '../scene/mount.ts'
import { load_json } from '../test-fixtures.ts'

// happy-dom has no WebGPU: the diagram renders a recording stub in place of its scene, whose
// live props then drive the real scene mounted against Threlte without a renderer
vi.mock(`#lib/scene/index.ts`, async (original) => ({
  ...(await original<typeof scene_module>()),
  webgpu_available: () => true,
}))
vi.mock(`@threlte/core`, async (original) => ({
  ...(await original<typeof threlte_core>()),
  Canvas: Reflect.get(
    (await import(`../isosurface/threlte-stub.ts`)).threlte_stub.T,
    `Canvas`,
  ),
}))
vi.mock(`#lib/chempot-diagram/ChemPotScene3D.svelte`, async () => ({
  default: Reflect.get(
    (await import(`../isosurface/threlte-stub.ts`)).threlte_stub.T,
    `Scene`,
  ),
}))

const entries = load_json<PhaseData[]>(`${import.meta.dirname}/pd_entries_test.json.gz`)

// New entries (e.g. streamed from a notebook slider) rebuild the hull geometry. It must swap
// into the mounted hull mesh and material: remounting them rebuilt the render pipeline (a
// visible hitch) on every update.
test(`an entries update swaps the hull geometry into the same mesh and material`, async () => {
  vi.spyOn(console, `error`).mockImplementation(() => undefined)
  const props = $state({ entries, config: { default_min_limit: -25 } })
  const diagram = mount(ChemPotDiagram3D, { target: document.body, props })
  onTestFinished(() => {
    void unmount(diagram)
    threlte_stub.reset()
    document.body.innerHTML = ``
  })
  await tick()
  await vi.waitFor(() => expect(document.querySelector(`.spinner`)).toBeNull())
  const stub = threlte_stub.nodes.find(({ tag }) => tag === `Scene`)
  if (!stub) throw new Error(`scene stub not mounted`)
  // the stub's props object itself, so the real scene reads the diagram's live deriveds
  const scene_props = stub.props as ComponentProps<typeof ChemPotScene3D>
  const { default: Scene } = await vi.importActual<{ default: typeof ChemPotScene3D }>(
    `#lib/chempot-diagram/ChemPotScene3D.svelte`,
  )
  const { scene, unmount_scene } = mount_scene((anchor) => Scene(anchor, scene_props))
  onTestFinished(unmount_scene)
  flushSync()
  const hull_mesh = () => {
    const { hull_geometry } = scene_props
    const meshes = scene.getObjectsByProperty(`type`, `Mesh`)
    return meshes.find(
      (obj): obj is THREE.Mesh => obj instanceof THREE.Mesh && obj.geometry === hull_geometry,
    )
  }
  const before = { geometry: scene_props.hull_geometry, mesh: hull_mesh() }
  const material = before.mesh?.material
  expect(material).toBeInstanceOf(THREE.MeshBasicMaterial)
  if (!before.geometry) throw new Error(`no hull geometry`)
  const dispose = vi.spyOn(before.geometry, `dispose`)

  // lower the energy of the first compound so its domain, and with it the hull, changes
  const compound_idx = entries.findIndex((entry) => Object.keys(entry.composition).length > 1)
  props.entries = entries.map((entry, idx) =>
    idx === compound_idx ? { ...entry, energy: (entry.energy ?? 0) - 0.5 } : entry,
  )
  await vi.waitFor(() => expect(scene_props.hull_geometry).not.toBe(before.geometry))
  flushSync()
  const after = hull_mesh()
  expect(after?.geometry).toBe(scene_props.hull_geometry)
  expect(after).toBe(before.mesh)
  expect(after?.material).toBe(material)
  expect(dispose).toHaveBeenCalledOnce() // the replaced geometry is freed, not leaked
})
