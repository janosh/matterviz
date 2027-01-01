import MoveControls from '#lib/scene/MoveControls.svelte'
import { pointer_events } from '#lib/scene/pointer-events.svelte.ts'
import { T, useThrelte } from '@threlte/core'
import type { Component } from 'svelte'
import { flushSync } from 'svelte'
import { InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry } from 'three/webgpu'
import { expect, onTestFinished, test } from 'vite-plus/test'
import { mount_scene } from './mount.ts'

const HANDLERS = [`enter`, `leave`, `move`, `down`, `missed`].map((name) => `onpointer${name}`)

// Two 1x1 squares side by side, the right one a pair of instances (upper and lower half), below
// a canvas at (100, 50). The camera on +z draws them 78 px wide, meeting at the canvas center.
function mount_squares() {
  const events: string[] = []
  const left = new Mesh(new PlaneGeometry(), new MeshBasicMaterial())
  left.position.set(-0.5, 0, 0)
  const right = new InstancedMesh(new PlaneGeometry(1, 0.5), new MeshBasicMaterial(), 2)
  for (const idx of [0, 1])
    right.setMatrixAt(idx, new Matrix4().makeTranslation(0.5, 0.25 - idx / 2, 0))
  let set_enabled: ReturnType<typeof pointer_events>[`set_enabled`] = () => {}
  const Square = T as unknown as Component<Record<string, unknown>>
  const { dom, canvas, scene, camera, unmount_scene } = mount_scene((anchor) => {
    ;({ set_enabled } = pointer_events())
    for (const [name, is] of Object.entries({ left, right })) {
      const handlers = [...HANDLERS, `onclick`, `oncontextmenu`].map((key) => [
        key,
        ({ instanceId = `` }: { instanceId?: number | string }) =>
          events.push(`${key.replace(/^on(?:pointer)?/, ``)} ${name}${instanceId}`),
      ])
      Square(anchor, { is, ...Object.fromEntries(handlers) })
    }
    return {}
  })
  onTestFinished(unmount_scene)
  dom.append(canvas)
  canvas.getBoundingClientRect = () => new DOMRect(100, 50, 800, 600)
  flushSync()
  camera.current.updateMatrixWorld()
  scene.updateMatrixWorld()
  // `types` with the pointer `offset` px from the canvas center; returns the handlers it ran
  const point = (types: string, offset: [number, number], target: Element = canvas) => {
    const [clientX, clientY] = [500 + offset[0], 350 + offset[1]]
    for (const type of types.split(` `))
      target.dispatchEvent(new PointerEvent(type, { clientX, clientY, bubbles: true }))
    return events.splice(0)
  }
  return { dom, point, set_enabled }
}
const [on_left, on_right_0, on_right_1, off]: [number, number][] = [
  [-30, 0],
  [30, -15],
  [30, 15],
  [300, 0],
]

test(`hovers tell instances apart, leave the old mark first and end off the scene`, () => {
  const { dom, point, set_enabled } = mount_squares()
  expect(point(`pointermove`, on_left)).toStrictEqual([`enter left`, `move left`])
  expect(point(`pointermove`, on_left)).toStrictEqual([`move left`])
  const onto_right = [`leave left`, `enter right0`, `move right0`]
  expect(point(`pointermove`, on_right_0)).toStrictEqual(onto_right)
  const onto_other_half = [`leave right0`, `enter right1`, `move right1`]
  expect(point(`pointermove`, on_right_1)).toStrictEqual(onto_other_half)
  expect(point(`pointermove`, off)).toStrictEqual([`leave right1`])
  // a label over the canvas is no part of the scene, and neither is a click on it off the marks
  const label = document.createElement(`span`)
  dom.append(label)
  point(`pointermove`, on_left)
  expect(point(`pointermove`, on_left, label)).toStrictEqual([`leave left`])
  expect(point(`pointerdown click`, on_left, label)).toStrictEqual([])
  // OrbitControls' pointer capture sends the events to the wrapper
  expect(point(`pointermove`, on_left, dom)).toStrictEqual([`enter left`, `move left`])
  expect(point(`pointercancel`, on_left)).toStrictEqual([`leave left`])
  point(`pointermove`, on_left)
  set_enabled(false)
  expect(point(`pointermove`, on_left)).toStrictEqual([`leave left`])
  expect(point(`pointermove`, on_left)).toStrictEqual([])
})

test(`a click needs its press nearby on the same object; the others hear they were missed`, () => {
  const { point } = mount_squares()
  const press = (offset: [number, number]) => point(`pointerdown`, offset)
  expect(point(`click`, on_left)).toStrictEqual([]) // no press, e.g. one a gizmo handle swallowed
  expect(press(on_left)).toStrictEqual([`down left`])
  expect(point(`click`, [-38, 0])).toStrictEqual([`missed right`, `click left`])
  press(on_left)
  expect(point(`click`, [-39, 0])).toStrictEqual([]) // a 9 px drag
  press([-3, 0])
  expect(point(`click`, [3, 0])).toStrictEqual([`missed left`, `missed right`]) // slid onto the other square
  press([30, -3])
  expect(point(`click`, [30, 3])).toStrictEqual([`missed left`, `missed right`]) // onto the other half
  press(on_left)
  expect(point(`click`, [-81, 0])).toStrictEqual([])
  press(on_right_1)
  expect(point(`contextmenu`, on_right_1)).toStrictEqual([`contextmenu right1`])
  press(off)
  expect(point(`click`, off)).toStrictEqual([`missed left`, `missed right`])
})

test(`MoveControls leaves the canvas the touch scrolling it had`, async () => {
  const { dom, scene, unmount_scene } = mount_scene((anchor) => {
    useThrelte().dom.style.touchAction = `pan-y`
    return MoveControls(anchor, { position: [0, 0, 0] })
  })
  flushSync()
  expect([dom.style.touchAction, scene.children.length]).toStrictEqual([`none`, 2])
  await unmount_scene()
  expect([dom.style.touchAction, scene.children.length]).toStrictEqual([`pan-y`, 0])
})
