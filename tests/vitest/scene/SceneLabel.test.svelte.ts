import type { Vec3 } from '#lib/math.ts'
import SceneLabel from '#lib/scene/SceneLabel.svelte'
import { type ComponentProps, createRawSnippet, flushSync, mount, unmount } from 'svelte'
import { type Group, Mesh, PerspectiveCamera, PlaneGeometry, Vector3 } from 'three/webgpu'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import { stub_state, threlte_stub } from '../isosurface/threlte-stub.ts'

vi.mock(`@threlte/core`, async (original) =>
  (await import(`../isosurface/threlte-stub.ts`)).mock_threlte_core(original),
)
afterEach(() => threlte_stub.reset())

// Mounts a label on the stub's 800x600 canvas, whose camera sits at z = 10. The stub records
// <T is={anchor}> without placing it, so `draw_at` does, then steps a frame.
const mount_label = (props: Partial<ComponentProps<typeof SceneLabel>> = {}) => {
  const children = createRawSnippet(() => ({ render: () => `<b class="chip">Γ</b>` }))
  const component = mount(SceneLabel, { target: document.body, props: { ...props, children } })
  flushSync()
  const label = document.querySelector<HTMLElement>(`.chip`)?.parentElement
  if (!label) throw new Error(`label not mounted`)
  const anchor = threlte_stub.nodes[0].props.is as Group
  const draw_at = (...position: Vec3) => {
    anchor.position.set(...position)
    for (const task of stub_state.tasks) task()
    return label.style
  }
  return { label, draw_at, unmount: () => void unmount(component) }
}

test(`a label sits on its projected point, stacked by depth, and hides behind the camera`, () => {
  const { label, draw_at, unmount: remove } = mount_label({ center: true, z_range: [2000, 0] })
  expect(label.style.transform).toContain(`translate3d(400.00px, 300.00px, 0)`) // before a frame
  const camera = new PerspectiveCamera().translateZ(10)
  camera.updateMatrixWorld()
  // oxfmt-ignore
  const positions: Vec3[] = [[1, -2, 3], [0, 0, 9], [-2, 1, -500]]
  for (const position of positions) {
    const { transform, zIndex, display } = draw_at(...position)
    const { x, y } = new Vector3(...position).project(camera)
    const [left, top] = [400 * (1 + x), 300 * (1 - y)].map((px) => px.toFixed(2))
    expect(transform).toBe(`translate3d(${left}px, ${top}px, 0) translate(-50%, -50%)`)
    // 2000 at the near plane (0.1) to 0 at the far one (2000)
    const depth = new Vector3(...position).distanceTo(camera.position)
    expect(Number(zIndex)).toBe(Math.round((2000 * (2000 - depth)) / (2000 - 0.1)))
    expect(display).toBe(``)
  }
  expect(draw_at(0, 0, 11).display).toBe(`none`)
  expect(draw_at(0, 0, 0).display).toBe(``)
  remove()
  expect(document.querySelector(`.chip`)).toBeNull()
})

test(`occluding objects hide a label behind them, not one in front`, () => {
  const wall = new Mesh(new PlaneGeometry(4, 4))
  const { draw_at, unmount: remove } = mount_label({ occlude: [wall] })
  expect(draw_at(0, 0, -1).display).toBe(`none`)
  expect(draw_at(0, 0, 1).display).toBe(``)
  expect(draw_at(4, 0, -1).display).toBe(``) // past the wall's edge
  remove()
})

test.each([
  [{}, `none`, true],
  [{ interactive: true, follow_camera: false }, ``, false],
])(`%o has pointer-events %j and follows the camera: %s`, (props, pointer_events, follows) => {
  const { label, unmount: remove } = mount_label(props)
  expect(label.style.pointerEvents).toBe(pointer_events)
  expect((stub_state.task_specs[0].options.running as () => boolean)()).toBe(follows)
  remove()
})
