// The movie controller a viewer hands out through on_controller. happy-dom can't draw, so the 3D
// scene is a stub that reports each frame as rendered; frames, plan and camera are real.
import { camera_flight_registry } from '#lib/scene/camera-flight.ts'
import { scene_registry } from '#lib/scene/capture.ts'
import type { TrajectoryViewerController } from '#lib/trajectory/movie.ts'
import { Hdf5GroupSelectionRequiredError } from '#lib/trajectory/parse/hdf5-errors.ts'
import Trajectory from '#lib/trajectory/Trajectory.svelte'
import { type ComponentProps, flushSync, mount, unmount } from 'svelte'
import { PerspectiveCamera, Scene } from 'three/webgpu'
import { beforeEach, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { flight_controller, pose } from '../scene/mount.ts'
import type { scene_stub } from '../structure/scene-stub.ts'
import { mock_canvas_context, mock_parse_worker, rejection_of } from '../setup.ts'
import { make_ambiguous_hdf5 } from './fixtures.ts'

vi.mock(`@threlte/core`, async (import_original) => ({
  ...(await import_original<Record<string, unknown>>()),
  Canvas: (await import(`../structure/scene-stub.ts`)).Canvas,
}))
vi.mock(`#lib/structure/StructureScene.svelte`, () => ({
  default: (anchor: Element, props: NonNullable<typeof scene_stub.props>) => {
    const canvas = document.createElement(`canvas`)
    anchor.before(canvas)
    const camera = new PerspectiveCamera(50)
    camera.position.set(0, 0, 10)
    props.camera = camera
    camera_flight_registry.set(canvas, flight_controller(camera))
    scene_registry.set(canvas, { scene: new Scene(), camera })
    $effect(() => props.on_rendered?.(props.render_token))
  },
}))

beforeEach(mock_parse_worker)

const xyz = [0, 1, 2]
  .map(
    (step) =>
      `2\nProperties=species:S:1:pos:R:3 energy=${step}\nH ${step} -1 0\nO 0.5 ${step} 4\n`,
  )
  .join(``)
const source = { filename: `run.xyz`, data: xyz }
const video = { width: 64, height: 48, fps: 30, duration_s: 0.1 } // 3 frames

const mount_viewer = (props: ComponentProps<typeof Trajectory> = {}, gpu = true) => {
  const { userAgent, platform } = navigator
  vi.stubGlobal(`navigator`, { userAgent, platform, ...(gpu ? { gpu: {} } : {}) })
  mock_canvas_context()
  const on_controller = vi.fn<(controller: TrajectoryViewerController | null) => void>()
  const component = mount(Trajectory, {
    target: document.body,
    props: { display_mode: `structure`, on_controller, ...props },
  })
  onTestFinished(async () => {
    await unmount(component)
    vi.unstubAllGlobals()
  })
  flushSync()
  const controller = on_controller.mock.calls.at(-1)?.[0]
  if (!controller) throw new Error(`controller not registered`)
  return controller
}
const step_of = (viewer: TrajectoryViewerController) => viewer.state().current_step_idx
const is_playing = () =>
  document.querySelector(`.play-button`)?.getAttribute(`aria-label`) === `Pause`

test(`inspect reports the shown frame's atom bounds and the camera`, async () => {
  const viewer = mount_viewer()
  await viewer.load(source)
  await viewer.prepare_frame(2)
  const info = await viewer.inspect()
  expect(info).toMatchObject({ frame_count: 3, atom_count: 2, filename: `run.xyz` })
  expect(info.bounds).toStrictEqual({ min: [0.5, -1, 0], max: [2, 2, 4] })
  expect(info.camera).toStrictEqual(pose)
})

test(`a movie films its planned frames, then returns the viewer to its own`, async () => {
  const viewer = mount_viewer()
  await viewer.load(source)
  const plan = await viewer.plan_movie({ source_frames: [2, 0, 1], video })
  viewer.play()
  await vi.waitFor(() => expect(is_playing()).toBe(true))
  const filmed: number[] = []
  const on_progress = vi.fn()
  const on_frame = async () => {
    filmed.push(step_of(viewer))
    expect(is_playing()).toBe(false)
    const second = viewer.render_movie(plan, async () => {})
    await expect(second).rejects.toThrow(`A movie is already rendering in this viewer`)
  }
  await viewer.render_movie(plan, on_frame, { on_progress })
  expect(filmed).toStrictEqual([2, 0, 1])
  expect(on_progress).toHaveBeenLastCalledWith(100)
  await vi.waitFor(() => expect(is_playing()).toBe(true))
  viewer.pause()
  viewer.set_step(1)
  // a failing encoder gives the viewer back too, paused as it was, and free for the next film
  const failing = viewer.render_movie(plan, () => Promise.reject(new Error(`disk full`)))
  await expect(failing).rejects.toThrow(`disk full`)
  expect([step_of(viewer), is_playing()]).toStrictEqual([1, false])
  await viewer.render_movie(plan, async () => {})
})

test(`a plan made for a longer run is refused before the viewer moves`, async () => {
  const viewer = mount_viewer()
  await viewer.load(source)
  const plan = await viewer.plan_movie({ video })
  await viewer.prepare_frame(1)
  const on_frame = vi.fn()
  const longer = { ...plan, frames: { start: 0, end: 9 } }
  await expect(viewer.render_movie(longer, on_frame)).rejects.toThrow(
    `Invalid movie frame range 0..9 for 3 frames`,
  )
  expect(on_frame).not.toHaveBeenCalled()
  expect(step_of(viewer)).toBe(1)
  await expect(viewer.prepare_frame(3)).rejects.toThrow(`Movie source frame 4 is unavailable`)
})

test(`load rejects with the reason a source can't be filmed`, async () => {
  vi.spyOn(console, `error`).mockImplementation(() => {})
  const viewer = mount_viewer()
  const cancelled = AbortSignal.abort(new Error(`changed my mind`))
  await expect(viewer.load(source, { signal: cancelled })).rejects.toThrow(`changed my mind`)
  expect(viewer.state().total_frames).toBe(0)
  await expect(viewer.load({ filename: `notes.xyz`, data: `not atoms` })).rejects.toThrow(
    /notes\.xyz/,
  )
  // a file holding several runs names them, and loads once one is chosen
  const ambiguous = { filename: `runs.h5`, data: await make_ambiguous_hdf5() }
  const error = await rejection_of(viewer.load(ambiguous))
  if (!(error instanceof Hdf5GroupSelectionRequiredError)) throw new TypeError(`got ${error}`)
  expect(error.groups).toHaveLength(8)
  await viewer.load(ambiguous, { hdf5_group_path: `/molecules/nh3/replicas/0` })
  expect((await viewer.inspect()).bounds.min).toStrictEqual([9, 0, 0])
})

test.each([
  [`without WebGPU`, {}, false],
  [`showing plots only`, { display_mode: `plot` }, true],
] as const)(`a viewer %s loads the run but asks for the structure view`, async (...args) => {
  const [_label, props, gpu] = args
  const viewer = mount_viewer(props, gpu)
  await expect(viewer.load(source)).rejects.toThrow(
    `Select a view mode containing the structure before rendering a movie`,
  )
  expect(viewer.state().total_frames).toBe(3)
})
