import type { CameraPose } from '#lib/scene/camera-flight.ts'
import type { FlightTimeline } from '#lib/scene/camera-flight-session.ts'
import { create_camera_flight_session } from '#lib/scene/camera-flight-session.ts'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { expect, it, vi } from 'vite-plus/test'
import { flight_controller } from './mount.ts'

// `blocked_idx`: preparing that MD frame hangs until `pending` resolves, ignoring cancellation
function setup(blocked_idx?: number) {
  const camera = new PerspectiveCamera(50)
  camera.position.set(0, 0, 10)
  const active = vi.fn()
  const controller = flight_controller(camera, new Vector3(), active)
  const original = controller.capture()
  // Target on the view axis, so OrbitControls holds it and commits keep it as is
  const moved: CameraPose = { ...original, position: [5, 0, 10], target: [5, 0, 0] }
  let playing = true
  const pending = Promise.withResolvers<undefined>()
  const timeline: FlightTimeline = {
    start: 0,
    end: 10,
    current: 7,
    prepare: vi.fn(async (idx, signal) => {
      if (idx === blocked_idx) await pending.promise
      signal.throwIfAborted()
      timeline.current = idx
    }),
    begin: vi.fn(() => {
      const was_playing = playing
      playing = false
      return () => {
        playing = was_playing
      }
    }),
  }
  const on_change = vi.fn()
  const camera_source = { controller }
  const session = create_camera_flight_session({
    controller: () => camera_source.controller,
    timeline: () => timeline,
    settle: async () => {},
    on_change,
  })
  const camera_state = { controller, original, moved, active, camera_source }
  return { ...camera_state, timeline, on_change, session, pending, playing: () => playing }
}

it(`keeps inspected views editable and restores the original camera, MD frame and playback`, async () => {
  const { controller, original, moved, timeline, session, active, playing } = setup()
  await session.run(`seek`, ({ show }) => show(moved, 3))
  expect(controller.capture()).toStrictEqual(moved)
  expect(timeline.current).toBe(3)
  expect(playing()).toBe(false)
  expect(active).toHaveBeenLastCalledWith(false)
  // A second inspection must not replace the saved origin.
  await session.run(`seek`, ({ show }) => show({ ...moved, zoom: 2 }, 5))
  await session.restore()
  expect(controller.capture()).toStrictEqual(original)
  expect(timeline.current).toBe(7)
  expect(playing()).toBe(true)
  await session.restore()
  expect(playing()).toBe(true)
})

it(`lets the latest scrub win even if an older frame resolver ignores cancellation`, async () => {
  const { controller, moved, timeline, session, pending } = setup(1)
  const stale = session.run(`seek`, ({ show }) => show({ ...moved, zoom: 9 }, 1))
  await vi.waitFor(() =>
    expect(timeline.prepare).toHaveBeenCalledWith(1, expect.any(AbortSignal)),
  )
  expect(await session.run(`seek`, ({ show }) => show(moved, 2))).toBe(true)
  expect(await stale).toBe(false)
  expect(controller.capture()).toStrictEqual(moved)
  expect(timeline.current).toBe(2)
  pending.resolve(undefined)
  await Promise.resolve()
  expect(controller.capture()).toStrictEqual(moved)
  expect(timeline.current).toBe(2)
  await session.restore()
})

it(`restores after switching projection away and back to a replacement camera`, async () => {
  const { session, moved, original, controller, camera_source } = setup()
  await session.run(`seek`, ({ show }) => show(moved, 2))
  controller.dispose()
  camera_source.controller = setup().controller
  await session.run(`seek`, ({ show }) => show({ ...moved, zoom: 4 }, 3))
  await session.restore()
  expect(camera_source.controller.capture()).toStrictEqual(original)
})

it.each([false, true])(
  `thumbnail collection restores the view and playback (failure=%s)`,
  async (failure) => {
    const { controller, original, moved, timeline, session, active, playing, on_change } =
      setup()
    const result = session.run(`thumbnails`, async ({ pose, show }) => {
      expect(pose).toStrictEqual(original)
      await show(moved, 2)
      expect(playing()).toBe(false)
      if (failure) throw new Error(`thumbnail failed`)
    })
    if (failure) await expect(result).rejects.toThrow(`thumbnail failed`)
    else expect(await result).toBe(true)
    expect(controller.capture()).toStrictEqual(original)
    expect(timeline.current).toBe(7)
    expect(playing()).toBe(true)
    expect(active).toHaveBeenLastCalledWith(false)
    expect(on_change).toHaveBeenLastCalledWith(null, false)
  },
)

it(`pause releases the camera at its current view and return cancels pending frame work`, async () => {
  const { controller, moved, original, timeline, session, active, pending } = setup(4)
  const playback = session.run(`play`, async ({ show }) => {
    await show(moved, 3)
    await show({ ...moved, zoom: 2 }, 4)
  })
  await vi.waitFor(() =>
    expect(timeline.prepare).toHaveBeenCalledWith(4, expect.any(AbortSignal)),
  )
  session.cancel()
  expect(await playback).toBe(false)
  expect(controller.capture()).toStrictEqual(moved)
  expect(active).toHaveBeenLastCalledWith(false)
  await session.restore()
  expect(controller.capture()).toStrictEqual(original)
  expect(timeline.current).toBe(7)
  pending.resolve(undefined)
})

it(`releases the lease after a failed pause hook and can run again`, async () => {
  const { session, timeline, controller, original, moved, active } = setup()
  timeline.begin = () => {
    throw new Error(`cannot pause`)
  }
  await expect(session.run(`seek`, ({ show }) => show(moved, 2))).rejects.toThrow(
    `cannot pause`,
  )
  expect(active).toHaveBeenLastCalledWith(false)
  expect(controller.capture()).toStrictEqual(original)
  timeline.begin = undefined
  expect(await session.run(`seek`, ({ show }) => show(moved, 2))).toBe(true)
  await session.restore()
})

it(`disposal aborts pending reads and releases the camera without reviving old playback`, async () => {
  const { session, timeline, controller, original, moved, active, playing } = setup()
  timeline.prepare = vi.fn(() => new Promise<void>(() => {}))
  const task = session.run(`seek`, ({ show }) => show(moved, 2))
  await vi.waitFor(() =>
    expect(timeline.prepare).toHaveBeenCalledWith(2, expect.any(AbortSignal)),
  )
  session.dispose()
  expect(await task).toBe(false)
  expect(controller.capture()).toStrictEqual(original)
  expect(active).toHaveBeenLastCalledWith(false)
  expect(playing()).toBe(false)
  expect(await session.run(`seek`, ({ show }) => show(moved, 1))).toBe(false)
})

it.each([`dispose`, `cancel`, `restore`] as const)(
  `%s leaves no abort reason whose captured stack retains the caller`,
  async (method) => {
    const { session, timeline, moved } = setup()
    // Held like a superseded frame read holds them: the signal outlives the call that aborts it
    const signals: AbortSignal[] = []
    timeline.prepare = (_idx, signal) => {
      signals.push(signal)
      return new Promise<void>(() => {})
    }
    const task = session.run(`seek`, ({ show }) => show(moved, 2))
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    // The caller is the receiver of a frame on the stack an abort reason would capture
    const caller = (() => {
      const owner = { stop: () => void session[method]() }
      owner.stop()
      return new WeakRef(owner)
    })()
    expect(await task).toBe(false)
    expect(signals[0].aborted).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 0)) // a WeakRef target lives out its task
    setFlagsFromString(`--expose-gc`)
    runInNewContext(`gc`)()
    expect(caller.deref()).toBeUndefined()
  },
)
