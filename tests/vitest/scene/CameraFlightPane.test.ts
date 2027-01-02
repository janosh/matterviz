import { renderer_registry, scene_registry } from '#lib/scene/capture.ts'
import { camera_flight_registry } from '#lib/scene/camera-flight.ts'
import CameraFlightPane from '#lib/scene/CameraFlightPane.svelte'
import { mount, tick, unmount } from 'svelte'
import { type WebGPURenderer, PerspectiveCamera, Scene } from 'three/webgpu'
import { expect, onTestFinished, test, vi } from 'vite-plus/test'
import { doc_query, drag, fire, keydown, mock_canvas_context, pointer } from '../setup.ts'
import { flight_controller } from './mount.ts'
import { stub } from '../stub.ts'
import type { ExportProps } from 'svelte-widgets/export'

// A flight pane over a 10-frame timeline, with an orbit planned
async function mount_orbit(extra: Pick<ExportProps, `export_formats` | `on_export`> = {}) {
  mock_canvas_context()
  let n_images = 0
  vi.spyOn(HTMLCanvasElement.prototype, `toDataURL`).mockImplementation(
    () => `data:,image-${++n_images}`,
  )
  const canvas = document.createElement(`canvas`)
  const camera = new PerspectiveCamera(50)
  camera.position.set(0, 0, 10)
  camera_flight_registry.set(canvas, flight_controller(camera))
  const renderer = { init: vi.fn(), render: vi.fn() }
  renderer_registry.set(canvas, stub<WebGPURenderer>(renderer))
  scene_registry.set(canvas, { scene: new Scene(), camera })
  const timeline = { start: 0, end: 9, current: 4, prepare: async () => {} }
  const props = { open: true, canvas, timeline, on_show_export: vi.fn(), ...extra }
  const pane = mount(CameraFlightPane, {
    target: document.body,
    props: { ...props, filename: `md`, class_prefix: `md` },
  })
  onTestFinished(() => unmount(pane))
  await tick()
  find_button(`360° orbit`)?.click()
  await vi.waitFor(() =>
    expect(document.querySelectorAll(`.waypoint`).length).toBeGreaterThan(1),
  )
}
const find_button = (text: string) =>
  [...document.querySelectorAll(`button`)].find((button) => button.textContent === text)

// The playhead caption numbers MD frames from 1 like the trajectory's step input
test(`numbers the MD frame caption from 1 and lets file drops on waypoints reach the viewer`, async () => {
  await mount_orbit()
  expect(doc_query(`.playhead`).textContent).toContain(`MD frame 5 (1–10)`)
  // a file dropped on a waypoint reaches the enclosing viewer's drop zone; a waypoint
  // dragged onto another is the pane's own reorder
  const reached_viewer = vi.fn()
  document.body.addEventListener(`drop`, reached_viewer)
  onTestFinished(() => document.body.removeEventListener(`drop`, reached_viewer))
  const [first_waypoint, second_waypoint] = document.querySelectorAll(`.waypoint`)
  const drop_on = (target: Element) => {
    const event = new Event(`drop`, { bubbles: true, cancelable: true })
    Object.defineProperty(event, `dataTransfer`, { value: null })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  expect(drop_on(first_waypoint)).toBe(false)
  expect(reached_viewer).toHaveBeenCalledOnce()
  const drag_start = new Event(`dragstart`, { bubbles: true })
  Object.defineProperty(drag_start, `dataTransfer`, { value: { setData: vi.fn() } })
  second_waypoint.dispatchEvent(drag_start)
  expect(drop_on(first_waypoint)).toBe(true)
  expect(reached_viewer).toHaveBeenCalledOnce()
  // the default 10 s and other round durations are no step mismatch against min 0.1
  const duration = doc_query<HTMLInputElement>(`input[aria-label="Flight duration"]`)
  for (const typed of [`10`, `2`, `0.25`]) {
    duration.value = typed
    expect(duration.validity.stepMismatch, typed).toBe(false)
  }
})

// The path file is the viewer's `camera_path` export format
test.each([
  [undefined, true],
  [[`png`, `camera_path`], true],
  [[`png`], false],
] as const)(
  `export_formats=%j offers Save path (%s), which on_export takes`,
  async (export_formats, offered) => {
    const on_export = vi.fn()
    await mount_orbit({ export_formats, on_export })
    // the path files open in a strip under the action row
    expect(find_button(`Load path`)).toBeUndefined()
    find_button(`Path files ▸`)?.click()
    await tick()
    expect(find_button(`Load path`)).toBeDefined()
    expect(document.querySelector(`.files .export-destination`) !== null).toBe(offered)
    const save_path = find_button(`Save path`)
    expect(save_path !== undefined).toBe(offered)
    save_path?.click()
    await vi.waitFor(() =>
      expect(
        on_export.mock.calls.map(([format, { filename, mime }]) => [format, filename, mime]),
      ).toStrictEqual(offered ? [[`camera_path`, `md-camera.json`, `application/json`]] : []),
    )
  },
)

const images = () =>
  [...document.querySelectorAll(`.waypoint img`)].map((img) =>
    Number(img.getAttribute(`src`)?.split(`-`)[1]),
  )
const field = (label: string) => doc_query<HTMLInputElement>(`input[aria-label="${label}"]`)

// the orbit's 9 views sit 1.25 s apart on a 200 px track of 10 s
test.each([
  [`to its pointer`, 60, `3`],
  [`no further than 0.01 s before the next view`, 190, `3.74`],
  [`no further than 0.01 s after the previous view`, 0, `1.26`],
])(`dragging a timeline marker retimes its view %s`, async (_label, client_x, time) => {
  await mount_orbit()
  doc_query(`.markers`).getBoundingClientRect = () => new DOMRect(0, 0, 200, 28)
  await fire(doc_query(`[aria-label="Go to view 3"]`))
  const marker = doc_query(`[aria-label="View 3 timeline marker"]`)
  marker.setPointerCapture = vi.fn()
  await fire(marker, pointer(`pointerdown`, { button: 0 }))
  await fire(marker, pointer(`pointermove`, { clientX: client_x }))
  expect(Number(marker.style.left.slice(0, -1))).toBeCloseTo(10 * Number(time), 10)
  // the view keeps its time until the release, and for good when the drag is cancelled
  expect(field(`Keyframe 3 time`).value).toBe(`2.5`)
  await fire(marker, pointer(`pointercancel`))
  expect([marker.style.left, field(`Keyframe 3 time`).value]).toStrictEqual([`25%`, `2.5`])
  await drag(marker, { button: 0 }, [50, 0], [client_x, 0])
  expect(field(`Keyframe 3 time`).value).toBe(time)
})

test(`Ctrl/Cmd+Z undoes and Shift redoes flight edits, leaving inputs their own undo`, async () => {
  await mount_orbit()
  const reached_viewer = vi.fn()
  document.documentElement.addEventListener(`keydown`, reached_viewer)
  onTestFinished(() => document.documentElement.removeEventListener(`keydown`, reached_viewer))
  const section = doc_query(`.camera-flight`)
  for (const [target, key, init, n_views, handled] of [
    [field(`Flight duration`), `z`, { ctrlKey: true }, 9, false],
    [section, `z`, {}, 9, false],
    [section, `z`, { ctrlKey: true }, 0, true],
    [section, `Z`, { metaKey: true, shiftKey: true }, 9, true],
  ] as const) {
    reached_viewer.mockClear()
    const event = keydown(key, { ...init, cancelable: true })
    await fire(target, event)
    expect(images()).toHaveLength(n_views)
    expect([event.defaultPrevented, reached_viewer.mock.calls.length]).toStrictEqual(
      handled ? [true, 0] : [false, 1],
    )
  }
})

test(`arrow buttons reorder the selected view, Delete drops it and re-times the rest`, async () => {
  await mount_orbit()
  const later = doc_query(`[aria-label="Move selected view later"]`)
  await fire(later)
  await fire(later)
  expect(images()).toStrictEqual([2, 3, 1, 4, 5, 6, 7, 8, 9])
  await fire(doc_query(`[aria-label="Move selected view earlier"]`))
  expect(images()).toStrictEqual([2, 1, 3, 4, 5, 6, 7, 8, 9])
  await fire(doc_query(`[aria-label="Delete selected view"]`))
  expect(images()).toStrictEqual([2, 3, 4, 5, 6, 7, 8, 9])
  // 8 views over the same 10 s
  expect(field(`Keyframe 2 time`).value).toBe(`1.429`)
})

test(`a flight duration under 0.1 s is refused with its reason until a valid one`, async () => {
  await mount_orbit()
  const duration = field(`Flight duration`)
  for (const [typed, alert, last_time] of [
    [`0.05`, `Duration must be at least 0.1 s, got 0.05`, `10 s`],
    [`4`, undefined, `4 s`],
  ]) {
    duration.value = typed ?? ``
    await fire(duration, new Event(`change`, { bubbles: true }))
    expect(document.querySelector(`[role="alert"]`)?.textContent).toBe(alert)
    expect(duration.getAttribute(`aria-invalid`)).toBe(String(alert !== undefined))
    expect(doc_query(`[aria-label="Go to view 9"] small`).textContent?.trim()).toBe(last_time)
  }
})
