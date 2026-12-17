import CanvasTooltip from '#lib/scene/CanvasTooltip.svelte'
import type { Vec3 } from '#lib/math.ts'
import { clip_bounds } from '#lib/plot/core/decorations/tooltip.ts'
import { createRawSnippet, flushSync } from 'svelte'
import { PerspectiveCamera } from 'three/webgpu'
import { expect, onTestFinished, test, vi } from 'vite-plus/test'
import { mount_scene } from './mount.ts'

vi.mock(`#lib/plot/core/decorations/tooltip.ts`, async (import_original) => {
  const original = await import_original<{ clip_bounds: typeof clip_bounds }>()
  return { ...original, clip_bounds: vi.fn(original.clip_bounds) }
})

const px = (length: string) => Number(length.replace(/px$/, ``))

test(`a projected neighbour displaces the tooltip even when the anchor stays still`, () => {
  let neighbor = $state<Vec3>([0, -1, 0])
  const { camera, render_frame, unmount_scene } = mount_scene((anchor) =>
    CanvasTooltip(anchor, {
      position: [0, 0, 0],
      anchor_radius: 0.5,
      avoid_spheres: (add: (center: Vec3, radius: number) => void) => add(neighbor, 0.3),
      fallback_size: { width: 100, height: 50 },
      children: createRawSnippet(() => ({ render: () => `<b>O</b>` })),
    }),
  )
  onTestFinished(unmount_scene)
  const cam = camera.current
  if (!(cam instanceof PerspectiveCamera)) throw new TypeError(`expected a perspective camera`)
  Object.assign(cam, { fov: 50, aspect: 800 / 600 }).updateProjectionMatrix()
  cam.position.set(0, 0, 10)
  cam.lookAt(0, 0, 0)
  cam.updateMatrixWorld()
  render_frame()
  flushSync()
  const tip = document.querySelector<HTMLElement>(`[role="tooltip"]`)
  if (!tip) throw new Error(`missing tooltip`)
  // The lower neighbour rules out the preferred spot below the centered anchor.
  expect(px(tip.style.left)).toBeGreaterThan(400)
  expect(px(tip.style.top)).toBe(275)
  neighbor = [1, 0, 0]
  flushSync()
  expect(px(tip.style.left)).toBe(350)
  expect(px(tip.style.top)).toBeGreaterThan(300)
  // Rolling the camera moves that same atom below the anchor.
  cam.rotateZ(Math.PI / 2)
  cam.updateMatrixWorld()
  render_frame()
  flushSync()
  expect(px(tip.style.left)).toBeGreaterThan(400)
})

// A PlotTooltip offset from the projected anchor by its on-screen radius, hidden behind the
// camera, its clip box measured once per showing, not per anchor move. The anchor is projected
// in the canvas, the tooltip placed in its layer of the host: where the host's border or
// padding sets the canvas in from that layer's corner, the tooltip moves along
test.each<[string, Vec3, number, [number, number]]>([
  [`point anchor`, [0, 0, 0], 0, [0, 0]],
  [`sphere anchor`, [0, 0, 0], 1, [0, 0]],
  [`off-center anchor`, [2, 1, 0], 0.5, [0, 0]],
  [`anchor in an inset canvas`, [2, 1, 0], 0.5, [24, 16]],
])(`%s at %j with radius %s, canvas at %j`, async (_desc, position, anchor_radius, inset) => {
  const props = $state({ position, anchor_radius })
  const children = createRawSnippet(() => ({ render: () => `<b>Fe</b>` }))
  const { camera, dom, render_frame, unmount_scene } = mount_scene((anchor) =>
    CanvasTooltip(anchor, {
      get position() {
        return props.position
      },
      get anchor_radius() {
        return props.anchor_radius
      },
      bg_color: `#000000`,
      children,
    }),
  )
  onTestFinished(unmount_scene)
  // happy-dom has no layout: the tooltip's layer sits at the origin, the canvas inset from it
  dom.getBoundingClientRect = () => new DOMRect(inset[0], inset[1], 800, 600)
  const cam = camera.current
  if (!(cam instanceof PerspectiveCamera))
    throw new TypeError(`expected threlte's default camera`)
  Object.assign(cam, { fov: 50, aspect: 800 / 600 }).updateProjectionMatrix()
  cam.position.set(0, 0, 10)
  cam.lookAt(0, 0, 0)
  cam.updateMatrixWorld()
  render_frame()
  flushSync()

  const tip = document.querySelector<HTMLElement>(`[role="tooltip"].plot-tooltip`)
  if (!tip) throw new Error(`tooltip not rendered`)
  expect(tip.textContent).toBe(`Fe`)
  // projection by hand: NDC from the camera's frustum, then 800x600 pixels
  const half_height = 10 * Math.tan((25 * Math.PI) / 180) // world units at the anchor's depth
  const px_per_unit = 300 / half_height
  const [screen_x, screen_y] = [
    inset[0] + 400 + position[0] * px_per_unit,
    inset[1] + 300 - position[1] * px_per_unit,
  ]
  const radius_px = anchor_radius * px_per_unit
  // f64 matrix math; style:left/top serialize 6 decimals, so 1e-5 px
  expect(Math.abs(px(tip.style.left) - (screen_x + radius_px + 4))).toBeLessThan(1e-5)
  expect(Math.abs(px(tip.style.top) - (screen_y + 4))).toBeLessThan(1e-5)

  vi.mocked(clip_bounds).mockClear()
  props.position = [position[0] + 1, position[1], position[2]]
  flushSync()
  expect(Math.abs(px(tip.style.left) - (screen_x + px_per_unit + radius_px + 4))).toBeLessThan(
    1e-5,
  )
  expect(clip_bounds).not.toHaveBeenCalled()
  // a scroll moves the clip box relative to the host: a shown tooltip re-measures
  document.dispatchEvent(new Event(`scroll`))
  await new Promise(requestAnimationFrame)
  expect(clip_bounds).toHaveBeenCalledOnce()

  props.position = [0, 0, 20] // behind the camera
  flushSync()
  expect(document.querySelector(`.plot-tooltip`)).toBeNull()
})
