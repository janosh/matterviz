import type { CameraFlight, CameraPose } from '#lib/scene/camera-flight.ts'
import type { Vec3 } from '#lib/math.ts'
import {
  camera_flight_frame,
  create_camera_flight_sampler,
  orbit_camera_flight,
  validate_camera_flight,
} from '#lib/scene/camera-flight.ts'
import { read_pan_offset, set_pan_offset } from '#lib/scene/pan.ts'
import { plan_movie, movie_frame, type MovieRequest } from '#lib/trajectory/movie.ts'
import {
  Matrix4,
  OrthographicCamera,
  PerspectiveCamera,
  Quaternion,
  Vector3,
} from 'three/webgpu'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { describe, expect, it, vi } from 'vite-plus/test'
import { flight_controller, pose } from './mount.ts'

const path = (): CameraFlight => ({
  interpolation: `smooth`,
  keyframes: [
    { ...structuredClone(pose), time: 0 },
    {
      ...structuredClone(pose),
      position: [4, 0, 10],
      time: 2,
      zoom: 4,
      fov: 70,
      pan: [0.2, -0.1],
    },
    { ...structuredClone(pose), position: [10, 0, 10], time: 5 },
  ],
})
// Rolled about the view axis, 40° above an off-origin target
const tilted_position = new Vector3(3, 8, 7)
const tilted_target = new Vector3(1, 0.5, -2)
const tilted: CameraPose = {
  ...pose,
  position: tilted_position.toArray(),
  target: tilted_target.toArray(),
  quaternion: new Quaternion()
    .setFromRotationMatrix(
      new Matrix4().lookAt(tilted_position, tilted_target, new Vector3(0.3, 1, 0).normalize()),
    )
    .toArray(),
}

describe(`movie plans`, () => {
  const video = { width: 1920, height: 1080, fps: 30, duration_s: 12 }
  it.each([1, 6, 5001])(`samples %s source frames independently of video FPS`, (count) => {
    const plan = plan_movie({ video, camera: path() }, count, pose)
    expect(plan.video.frame_count).toBe(360)
    expect(movie_frame(plan, 0)).toStrictEqual({
      source_frame: 0,
      camera_time: 0,
      timestamp_us: 0,
    })
    const last_frame = { source_frame: count - 1, camera_time: 12, timestamp_us: 11_966_667 }
    expect(movie_frame(plan, 359)).toStrictEqual(last_frame)
    expect(plan.camera.keyframes.map(({ time }) => time)).toStrictEqual([0, 4.8, 12])
    // A saved explicit path reproduces the resolved plan, including its frame schedule.
    const serialized = JSON.stringify(plan)
    expect(plan_movie(JSON.parse(serialized), count, pose)).toStrictEqual(plan)
    const edited = JSON.parse(serialized)
    edited.video.fps = 60
    edited.video.duration_s = 4
    edited.camera_viewport_height = 720
    const replanned = plan_movie(edited, count, pose)
    expect(replanned.video.frame_count).toBe(240)
    expect(replanned.camera_viewport_height).toBe(720)
    expect(replanned.camera.keyframes.at(-1)?.time).toBe(4)
    expect(() => movie_frame(plan, 360)).toThrow(`outside`)
  })
  it(`keeps a selected range and holds the initial pose for a single output frame`, () => {
    const plan = plan_movie(
      { video: { ...video, duration_s: 1 / 30 }, frames: { start: 5, end: 8 } },
      10,
      pose,
    )
    expect(movie_frame(plan, 0).source_frame).toBe(5)
    expect(plan.camera.keyframes[0]).toStrictEqual({ ...pose, time: 0 })
    expect(plan.frames).toStrictEqual({ start: 5, end: 8 })
  })
  it(`preserves an explicit irregular source schedule when saving and rendering`, () => {
    const source_frames = [2, 2, 2, 4, 7, 7]
    const request = {
      video: { ...video, fps: 6, duration_s: 1 },
      frames: { start: 2, end: 8 },
    }
    const plan = plan_movie({ ...request, source_frames }, 10, pose)
    source_frames[0] = 9
    // oxlint-disable-next-line unicorn/prefer-structured-clone -- a saved plan goes through JSON
    const restored = plan_movie(JSON.parse(JSON.stringify(plan)), 10, pose)
    expect(restored).toStrictEqual(plan)
    expect(
      Array.from({ length: 6 }, (_unused, idx) => movie_frame(restored, idx)),
    ).toStrictEqual(
      [2, 2, 2, 4, 7, 7].map((source_frame, idx) => ({
        source_frame,
        camera_time: idx / 5,
        timestamp_us: Math.round((idx * 1e6) / 6),
      })),
    )
    // the error names the offending entry, not just the expected shape
    expect(() =>
      plan_movie(
        { video: { ...video, fps: 2, duration_s: 1 }, source_frames: [0, 10] },
        10,
        pose,
      ),
    ).toThrow(`got 2 with 10 at 1`)
  })
  it.each([`perspective`, `orthographic`] as const)(
    `builds a serializable %s orbit`,
    (projection) => {
      const camera = {
        preset: `orbit`,
        turns: 0.5,
        elevation_deg: 30,
        distance_scale: 2,
      } as const
      const plan = plan_movie({ video, camera }, 3, { ...pose, projection })
      validate_camera_flight(plan.camera)
      expect(plan.camera.keyframes[0].zoom).toBe(projection === `orthographic` ? 0.5 : 1)
      for (const frame of plan.camera.keyframes) {
        // Trig and vector products at a radius of 20: allow 16 f64 eps relative.
        expect(Math.abs(Math.hypot(...frame.position) - 20)).toBeLessThan(
          16 * Number.EPSILON * 20,
        )
      }
      expect(plan.camera.keyframes[0].position).not.toStrictEqual(
        plan.camera.keyframes.at(-1)?.position,
      )
    },
  )
  // a turntable turns the viewer's own pose rigidly about its axis: any elevation, roll or axis
  it.each<{ name: string; start: CameraPose; up: Vec3; turns: number }>([
    { name: `level view about +y`, start: pose, up: [0, 1, 0], turns: 0.25 },
    { name: `rolled, tilted view about +y`, start: tilted, up: [0, 1, 0], turns: -1 },
    { name: `rolled, tilted view about +z`, start: tilted, up: [0, 0, 1], turns: 0.5 },
    { name: `view down the axis`, start: pose, up: [0, 0, 1], turns: 2 },
  ])(`turntable turns the $name`, ({ start, up, turns }) => {
    const camera = { preset: `turntable`, up, turns } as const
    const { keyframes } = plan_movie({ video, camera }, 1, start).camera
    const target = new Vector3(...start.target)
    const axis = new Vector3(...up)
    const offset = new Vector3(...start.position).sub(target)
    // ~10 chained f64 trig, quaternion and vector products at a radius of ~12: 64 eps relative
    const tolerance = 64 * Number.EPSILON * offset.length()
    // whole turns (of 360 frames) stop a step short of the sweep, others end on it
    const sweep = 2 * Math.PI * turns * (Number.isInteger(turns) ? 359 / 360 : 1)
    for (const [idx, frame] of keyframes.entries()) {
      const turn = new Quaternion().setFromAxisAngle(
        axis,
        (sweep * idx) / (keyframes.length - 1),
      )
      const position = offset.clone().applyQuaternion(turn).add(target)
      expect(new Vector3(...frame.position).distanceTo(position)).toBeLessThan(tolerance)
      // the orientation turns with it, keeping the view's roll (acos near 1 resolves ~2e-8 rad)
      const orientation = turn.multiply(new Quaternion(...start.quaternion))
      expect(new Quaternion(...frame.quaternion).angleTo(orientation)).toBeLessThan(1e-7)
    }
  })
  // frames of a whole turn are evenly spaced, the first one following the last as the next
  it.each([
    { preset: `orbit`, turns: 1 },
    { preset: `turntable`, turns: -2 },
  ] as const)(`whole turns of a $preset loop without a repeated frame`, (camera) => {
    const plan = plan_movie({ video: { ...video, fps: 4, duration_s: 2 }, camera }, 1, tilted)
    const sample = create_camera_flight_sampler(plan.camera)
    const target = new Vector3(...tilted.target)
    const axis = new Vector3(0, 1, 0) // the presets' default up
    // each camera's arm from the target, in the plane the turn sweeps
    const arms = Array.from({ length: 8 }, (_unused, idx) =>
      new Vector3(...sample(movie_frame(plan, idx).camera_time).position)
        .sub(target)
        .projectOnPlane(axis),
    )
    const steps = arms.map((arm, idx) => arm.angleTo(arms[(idx + 1) % arms.length]))
    // f64 acos of unit-vector products near cos(pi/2 or pi/4): a few 1e-15 rad; allow 1e-9
    const step = (Math.PI * 2 * Math.abs(camera.turns)) / 8
    for (const angle of steps) expect(angle).toBeCloseTo(step, 9)
  })
  it.each([
    { video: { ...video, width: 1919 } },
    { video: { ...video, fps: 0 } },
    { video: { ...video, duration_s: NaN } },
    { video: { ...video, bitrate: -1 } },
    { video, frames: { start: 3, end: 3 } },
    { video, frames: { start: 0, end: 11 } },
    { video, source_frames: [] },
    { video: { ...video, fps: 2, duration_s: 1 }, source_frames: [0, 10] },
    { video: { ...video, fps: 2, duration_s: 1 }, source_frames: [0, 1.5] },
    { video: { ...video, fps: 2, duration_s: 1 }, source_frames: Array(2) },
    {
      video: { ...video, fps: 2, duration_s: 1 },
      frames: { start: 2, end: 4 },
      source_frames: [1, 3],
    },
    { video, camera: { preset: `orbit`, distance_scale: 0 } },
    { video, camera: { preset: `turntable`, turns: 21 } },
    { video, camera: { preset: `turntable`, up: [0, 0, 0] } },
    { video, camera: { preset: `turntable`, turn: 2 } as MovieRequest[`camera`] },
    { video, camera: { preset: `turntable`, elevation_deg: 9 } as MovieRequest[`camera`] },
    { video, fit: 0 },
    { video, fit: 1.2 },
    { video, fit: 0.8, camera: { preset: `orbit`, distance_scale: 2 } },
  ] satisfies MovieRequest[])(`rejects invalid movie settings: %j`, (request) => {
    expect(() => plan_movie(request, 10, pose)).toThrow(/movie|Movie|orbit|does not take/)
  })
})

describe(`camera flight sampling`, () => {
  it.each([`linear`, `smooth`] as const)(
    `samples %s paths independently of render order`,
    (interpolation) => {
      const flight = { ...path(), interpolation }
      const sample = create_camera_flight_sampler(flight)
      expect(sample(-1)).toStrictEqual(pose)
      expect(sample(6)).toStrictEqual({ ...pose, position: [10, 0, 10] })
      expect(sample(2)).toStrictEqual({
        ...pose,
        position: [4, 0, 10],
        zoom: 4,
        fov: 70,
        pan: [0.2, -0.1],
      })
      const midpoint = sample(1)
      expect(midpoint).toStrictEqual({
        ...pose,
        position: [2, 0, 10],
        zoom: 2,
        fov: 60,
        pan: [0.1, -0.05],
      })
      sample(4)
      expect(sample(1)).toStrictEqual(midpoint)
      // Sampling owns its input snapshot and its output arrays.
      flight.keyframes[0].position[0] = 100
      midpoint.position[0] = 200
      expect(sample(1).position).toStrictEqual([2, 0, 10])
      expect(() => sample(NaN)).toThrow(`Invalid camera flight time`)
    },
  )

  it(`interpolates the shortest quaternion arc, including equivalent opposite signs`, () => {
    const flight = path()
    flight.keyframes[1].quaternion = [0, 1, 0, 0]
    const rotation = create_camera_flight_sampler(flight)(1).quaternion
    const direction = new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...rotation))
    // Unit quaternion operations: 8 f64 eps allows the two products plus normalization.
    expect(direction.distanceTo(new Vector3(-1, 0, 0))).toBeLessThan(8 * Number.EPSILON)
    flight.keyframes[1].quaternion = [0, 0, 0, -1]
    expect(create_camera_flight_sampler(flight)(1).quaternion).toStrictEqual(pose.quaternion)
  })

  // A level camera, a tilted rolled one (orbiting a small circle about up, and leveled) and a
  // z-up viewer, which orbits about z as its OrbitControls do
  it.each([
    [pose, [0, 1, 0]],
    [tilted, [0, 1, 0]],
    [tilted, [0, 0, 2]],
  ] as [CameraPose, Vec3][])(
    `flies an exactly circular, uniform orbit from %j about %j`,
    (start, up_dir) => {
      const flight = orbit_camera_flight(start, 8, up_dir)
      expect(flight.keyframes).toHaveLength(9)
      const { quaternion } = flight.keyframes[0]
      expect(flight.keyframes[0]).toStrictEqual({ ...start, time: 0, quaternion })
      expect(flight.keyframes[8]).toStrictEqual({ ...start, time: 8, quaternion })
      expect(() => orbit_camera_flight({ ...start, position: start.target })).toThrow(
        `orbit target`,
      )
      const up = new Vector3(...up_dir).normalize()
      const overhead = new Vector3(...pose.target).addScaledVector(up, 10).toArray()
      expect(() => orbit_camera_flight({ ...pose, position: overhead }, 8, up_dir)).toThrow(
        `89°`,
      )
      const sample = create_camera_flight_sampler(flight)
      const center = new Vector3(...start.target)
      const start_offset = new Vector3(...start.position).sub(center)
      const radius = start_offset.length()
      const height = start_offset.dot(up)
      const in_plane = (vec: Vector3) => vec.clone().projectOnPlane(up)
      // Each sample is a few quaternion products, one slerp and a vector add, each exact to a
      // couple of f64 eps; 64 eps (1.4e-14) of the radius bounds their sum with margin.
      const tol = 64 * Number.EPSILON * radius
      for (let step = 0; step <= 800; step++) {
        const time = step / 100
        const { position, quaternion: rotation } = sample(time)
        const vec = new Vector3(...position).sub(center)
        expect(Math.abs(vec.length() - radius)).toBeLessThan(tol)
        expect(Math.abs(vec.dot(up) - height)).toBeLessThan(tol)
        // No roll: the camera's right axis stays level (measured 0.75 eps)
        const right = new Vector3(1, 0, 0).applyQuaternion(new Quaternion(...rotation))
        expect(Math.abs(right.dot(up))).toBeLessThan(8 * Number.EPSILON)
        // Uniform angular speed: swept azimuth is exactly proportional to time. angleTo is an
        // acos, which resolves angles near 0 and π only to ~sqrt(2 eps) = 2e-8 rad.
        const swept = in_plane(start_offset).angleTo(in_plane(vec))
        const expected = Math.PI - Math.abs(Math.PI - (2 * Math.PI * time) / 8)
        expect(Math.abs(swept - expected)).toBeLessThan(1e-7)
      }
    },
  )

  it.each([
    [0, 5],
    [0.5, 10],
    [1, 15],
    [-1, 5],
    [2, 15],
  ])(`maps progress %s to trajectory frame %s`, (progress, expected) => {
    expect(camera_flight_frame(progress, 5, 15)).toBe(expected)
    expect(camera_flight_frame(progress, 7, 7)).toBe(7)
  })

  it.each<[string, (flight: CameraFlight) => void]>([
    [`empty`, (flight) => (flight.keyframes = [])],
    [`duplicate time`, (flight) => (flight.keyframes[1].time = 0)],
    [`nonzero start`, (flight) => (flight.keyframes[0].time = 1)],
    [`NaN`, (flight) => (flight.keyframes[1].position[0] = NaN)],
    [`sparse vector`, (flight) => Reflect.deleteProperty(flight.keyframes[1].position, 0)],
    [`zero zoom`, (flight) => (flight.keyframes[1].zoom = 0)],
    [`invalid FOV`, (flight) => (flight.keyframes[1].fov = 180)],
    [`non-unit quaternion`, (flight) => (flight.keyframes[1].quaternion = [0, 0, 0, 0])],
    [`mixed projections`, (flight) => (flight.keyframes[1].projection = `orthographic`)],
  ])(`rejects %s before touching a camera`, (_name, corrupt) => {
    const flight = path()
    corrupt(flight)
    expect(() => validate_camera_flight(flight)).toThrow(/keyframe|Keyframe/)
  })
})

it.each([`perspective`, `orthographic`] as const)(
  `restores %s camera, target, zoom and pan on release`,
  (projection) => {
    const camera =
      projection === `perspective` ? new PerspectiveCamera(50) : new OrthographicCamera()
    camera.position.set(0, 0, 10)
    camera.zoom = 3
    set_pan_offset(camera, [20, -30], 800, 600)
    const target = new Vector3(1, 2, 3)
    const active = vi.fn()
    const invalidate = vi.fn()
    const controller = flight_controller(camera, target, active, invalidate)
    // the 360° orbit turns about the axis OrbitControls orbit about
    camera.up.set(0, 0, 1)
    expect(controller.up()).toStrictEqual([0, 0, 1])
    const original = controller.capture()
    const lease = controller.begin()
    expect(() => controller.begin()).toThrow(`already flying`)
    const update_projection = vi.spyOn(camera, `updateProjectionMatrix`)
    lease.apply({ ...pose, projection, position: [2, 4, 8], zoom: 2, pan: [0.25, 0] })
    expect(update_projection).toHaveBeenCalledOnce()
    expect(camera.position.toArray()).toStrictEqual([2, 4, 8])
    expect(read_pan_offset(camera)).toStrictEqual([200, 0])
    expect(camera.zoom).toBe(2)
    lease.restore()
    expect(controller.capture()).toStrictEqual(original)
    expect(active.mock.calls).toStrictEqual([[true], [false]])
    expect(invalidate).toHaveBeenCalledTimes(2)
    lease.restore()
    expect(active).toHaveBeenCalledTimes(2)
    const next = controller.begin()
    next.apply({ ...pose, projection, zoom: 4 })
    next.commit()
    expect(controller.capture().zoom).toBe(4)
    expect(active).toHaveBeenLastCalledWith(false)
    const final = controller.begin()
    // An old lease cannot restore its snapshot or release a newer owner.
    lease.restore()
    next.commit()
    expect(active).toHaveBeenLastCalledWith(true)
    expect(() => next.apply(pose)).toThrow(`lease has ended`)
    expect(() => controller.begin()).toThrow(`already flying`)
    controller.dispose()
    expect(() => final.apply(pose)).toThrow(`replaced`)
    expect(() => final.restore()).not.toThrow()
  },
)

// Commit re-pivots and levels views OrbitControls can't hold, else its next update snaps them
it.each([
  [`target behind`, { ...pose, target: [0, 0, 20] }, false],
  [`rolled`, tilted, false],
  [`held`, create_camera_flight_sampler(orbit_camera_flight(tilted, 8))(1), true],
] satisfies [string, CameraPose, boolean][])(
  `a committed %s view survives the next OrbitControls update`,
  (_name, sampled, held) => {
    const camera = new PerspectiveCamera(50)
    const controls = new OrbitControls(camera)
    const controller = flight_controller(camera, controls.target)
    const lease = controller.begin()
    lease.apply(sampled)
    lease.commit()
    const committed = controller.capture()
    const at_position = expect.objectContaining({ position: sampled.position })
    expect(committed).toStrictEqual(held ? sampled : at_position)
    const forward = ({ quaternion }: CameraPose) =>
      new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...quaternion))
    // Commit keeps the view direction (measured 1 eps); distance, as acos amplifies round-off
    expect(forward(committed).distanceTo(forward(sampled))).toBeLessThan(8 * Number.EPSILON)
    // The update then moves it by round-off (measured 2.8 eps in position, 0.14 in quaternion)
    controls.update()
    const updated = controller.capture()
    const drift = (key: `position` | `quaternion`) =>
      Math.max(...updated[key].map((val, idx) => Math.abs(val - committed[key][idx])))
    expect(drift(`position`)).toBeLessThan(64 * Number.EPSILON)
    expect(drift(`quaternion`)).toBeLessThan(8 * Number.EPSILON)
  },
)
