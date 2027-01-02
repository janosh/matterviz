// Orbit link (scene/orbit-link): orbiting one member turns the others to its view direction,
// each keeping its own orbit target and distance, and its gestures read as theirs
import { camera_flight_registry } from '#lib/scene/camera-flight.ts'
import { camera_resets } from '#lib/scene/camera-reset.ts'
import { lock_fly_to } from '#lib/scene/fly-to.ts'
import {
  create_orbit_link,
  join_orbit_link,
  link_orbits,
  scope_orbit_link,
} from '#lib/scene/orbit-link.svelte.ts'
import { build_orbit_props, SCENE_CONTROL_DEFAULTS } from '#lib/scene/props.svelte.ts'
import SceneCamera from '#lib/scene/SceneCamera.svelte'
import { type Component, type ComponentProps, flushSync, mount, unmount } from 'svelte'
import { read_pan_offset, set_pan_offset } from '#lib/scene/pan.ts'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import {
  Matrix4,
  OrthographicCamera,
  PerspectiveCamera,
  Quaternion,
  Vector3,
} from 'three/webgpu'
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { mount_scene, pose } from './mount.ts'

// Real controls on a camera at `position` orbiting `target`
const make_controls = (
  position: Vector3,
  target = new Vector3(),
  camera: PerspectiveCamera | OrthographicCamera = new PerspectiveCamera(),
): OrbitControls => {
  camera.position.copy(position)
  const controls = new OrbitControls(camera, document.createElement(`div`))
  controls.target.copy(target)
  controls.update()
  onTestFinished(() => controls.dispose())
  return controls
}
const view_dir = ({ object, target }: OrbitControls): Vector3 =>
  object.position.clone().sub(target).normalize()
const distance = ({ object, target }: OrbitControls): number =>
  object.position.distanceTo(target)
// Orbit `controls` to look from `direction` at its target, as a drag would
const orbit = (controls: OrbitControls, direction: Vector3): void => {
  const radius = distance(controls)
  controls.object.position
    .copy(controls.target)
    .addScaledVector(direction.clone().normalize(), radius)
  controls.update()
}
// f64 vector math through three's spherical round trip: ~1e-15, far below any visible error
const expect_parallel = (dir_a: Vector3, dir_b: Vector3): void => {
  expect(dir_a.distanceTo(dir_b)).toBeLessThan(1e-12)
}

// A link the members join in order
const link_all = (...members: OrbitControls[]): void => {
  const link = create_orbit_link()
  for (const controls of members) link.join(controls)
}

// A crystal-sized scene off the origin and a zone-sized one at it, as a structure (Å) beside
// its Fermi surface (Å⁻¹)
const setups = () => [
  make_controls(new Vector3(10, 3, 8), new Vector3(1, 2, 3)),
  make_controls(new Vector3(0.5, 0.15, 0.4)),
  make_controls(new Vector3(0, 0, 7), new Vector3(-1, 0, 0)),
]

describe(`create_orbit_link`, () => {
  test.each([0, 1, 2])(
    `member %i leads, the others turn alike and keep their framing`,
    (lead) => {
      const members = setups()
      link_all(...members)
      const before = members.map((controls) => ({
        target: controls.target.clone(),
        distance: distance(controls),
      }))
      const direction = new Vector3(-2, 1, 3).normalize()
      orbit(members[lead], direction)
      for (const [idx, controls] of members.entries()) {
        expect_parallel(view_dir(controls), direction)
        const { target, distance: radius } = before[idx]
        expect(controls.target.toArray()).toStrictEqual(target.toArray())
        expect(Math.abs(distance(controls) - radius)).toBeLessThan(1e-12 * radius)
        // re-aimed: the camera looks at its own target along the shared direction
        const forward = controls.object.getWorldDirection(new Vector3())
        expect_parallel(forward, direction.clone().negate())
      }
    },
  )

  // a perspective scene's pixel pan grows with its canvas height, whatever its fit
  test.each([
    [0, 0, 1],
    [300, 900, 3],
    [300, 0, 1], // a hidden follower
  ])(
    `with same_scale, canvases %i and %i px high share zoom, target and %ix pan`,
    (...args) => {
      const [leader_height, follower_height, pan_scale] = args
      const members = setups()
      const link = create_orbit_link(true)
      for (const [idx, controls] of members.entries()) {
        const clientHeight = { value: idx ? follower_height : leader_height }
        Object.defineProperties(controls.domElement, { clientHeight })
        link.join(controls, () => 1 + idx)
      }
      const [leader, ...others] = members
      const changed = vi.fn()
      others[0].addEventListener(`change`, changed)
      Object.assign(leader.object, { zoom: 2.5 })
      set_pan_offset(leader.object, [12, -7], 100, 100)
      leader.dispatchEvent({ type: `change` }) // neither moved the camera
      expect(changed).toHaveBeenCalledWith(expect.objectContaining({ type: `change` })) // re-renders the follower
      for (const { object, target } of others) {
        expect(object).toMatchObject({ zoom: 2.5 })
        expect(read_pan_offset(object)).toStrictEqual([12 * pan_scale, -7 * pan_scale])
        expect(target.toArray()).toStrictEqual(leader.target.toArray())
        expect(object.position.distanceTo(leader.object.position)).toBeLessThan(1e-12)
        // as SceneCamera does once the canvas has a size
        set_pan_offset(object, read_pan_offset(object), 400, 300)
        expect(object.projectionMatrix.elements.every(Number.isFinite)).toBe(true)
      }
    },
  )

  test(`with same_scale, a resized member neither leads nor follows until it has refitted`, () => {
    const link = create_orbit_link(true)
    const fits = [1, 1, 1]
    const members = fits.map((_, idx) => {
      const camera = new OrthographicCamera()
      const controls = make_controls(new Vector3(0, 0, 5), new Vector3(), camera)
      link.join(controls, () => fits[idx])
      return controls
    })
    const set_zoom = (idx: number, zoom: number) => {
      Object.assign(members[idx].object, { zoom })
      members[idx].dispatchEvent({ type: `change` })
    }
    const zooms = () =>
      members.map(({ object }) => (object instanceof OrthographicCamera ? object.zoom : NaN))
    set_zoom(0, 2)
    expect(zooms()).toStrictEqual([2, 2, 2])
    // fullscreen: OrbitControls clamps the old zoom to the new limits before it is rescaled
    fits[1] = 3
    set_zoom(1, 3)
    expect(zooms()).toStrictEqual([2, 3, 2])
    set_zoom(0, 2.5)
    expect(zooms()).toStrictEqual([2.5, 3, 2.5])
    link.settle(members[1])
    expect(zooms()).toStrictEqual([2.5, 7.5, 2.5])
    // it now leads, by as much as it is zoomed beyond its own fit
    set_pan_offset(members[1].object, [30, -6], 300, 300)
    set_zoom(1, 6)
    expect(zooms()).toStrictEqual([2, 6, 2])
    expect(read_pan_offset(members[0].object)).toStrictEqual([10, -2])
    fits[1] = 1
    set_zoom(1, 6)
    link.settle(members[1])
    expect(zooms()).toStrictEqual([2, 2, 2])
    // a reset that changes the fit leads once that has settled, only then
    fits[1] = 4
    link.reset(members[1])
    set_zoom(1, 4)
    expect(zooms()).toStrictEqual([2, 4, 2])
    link.settle(members[1])
    expect(zooms()).toStrictEqual([1, 4, 1])
    fits[1] = 1
    link.settle(members[1])
    expect(zooms()).toStrictEqual([1, 1, 1])
  })

  test(`forwards the leader's start and end once to every follower, never back`, () => {
    const members = setups()
    const link = create_orbit_link()
    const events = members.map((controls) => {
      link.join(controls)
      const seen: string[] = []
      for (const type of [`start`, `end`] as const)
        controls.addEventListener(type, () => seen.push(type))
      return seen
    })
    const [leader] = members
    leader.dispatchEvent({ type: `start` })
    orbit(leader, new Vector3(1, 1, 1))
    leader.dispatchEvent({ type: `end` })
    for (const seen of events) expect(seen).toStrictEqual([`start`, `end`])
  })

  test(`a left member stops following both ways`, () => {
    const [scene_a, scene_b] = setups()
    const link = create_orbit_link()
    const leave_a = link.join(scene_a)
    link.join(scene_b)
    leave_a?.()
    const dir_b = view_dir(scene_b)
    orbit(scene_a, new Vector3(1, 0, 0))
    expect(view_dir(scene_b).toArray()).toStrictEqual(dir_b.toArray())
    const dir_a = view_dir(scene_a)
    orbit(scene_b, new Vector3(0, 0, 1))
    expect(view_dir(scene_a).toArray()).toStrictEqual(dir_a.toArray())
  })

  test(`a late joiner takes up the others' view, an unframed peer has none to give`, () => {
    const [late, early, unframed] = setups()
    const link = create_orbit_link()
    unframed.object.position.copy(unframed.target) // camera on its target: no direction
    link.join(unframed)
    const before = view_dir(early)
    link.join(early)
    expect(view_dir(early).toArray()).toStrictEqual(before.toArray())
    const direction = new Vector3(1, -2, 2).normalize()
    orbit(early, direction)
    const [target, radius] = [late.target.clone(), distance(late)]
    link.join(late)
    expect_parallel(view_dir(late), direction)
    expect(late.target.toArray()).toStrictEqual(target.toArray())
    expect(Math.abs(distance(late) - radius)).toBeLessThan(1e-12 * radius)
  })

  test(`a member restoring its own view follows the others`, () => {
    const [returning, peer] = setups()
    const link = create_orbit_link(true)
    link.join(peer)
    link.join(returning)
    const direction = view_dir(peer)
    const position = peer.object.position.toArray()
    link.adopt(returning, () => orbit(returning, new Vector3(1, 0, 0)))
    expect(peer.object.position.toArray()).toStrictEqual(position)
    expect_parallel(view_dir(returning), direction)
  })

  // A damped follower still gliding from its own drag moves off the view when re-aimed: the
  // followers after it must still take the leader's direction, not its
  test(`a damped follower's glide does not steer the followers after it`, () => {
    const [leader, damped, last] = setups()
    damped.enableDamping = true
    damped.rotateLeft(0.8) // applies 5% of the turn, leaving the rest to glide on
    link_all(leader, damped, last)
    const direction = new Vector3(2, 1, -1).normalize()
    orbit(leader, direction)
    expect(view_dir(damped).distanceTo(direction)).toBeGreaterThan(1e-3)
    expect_parallel(view_dir(last), direction)
  })

  // threlte's task calls update() once per frame on each controls; azimuth about +y from +z.
  // Each auto-rotating member adds its own steps, a follower's re-aim none
  test.each([
    [false, 1],
    [true, 2],
  ])(`an auto-rotating leader (follower too: %s) turns both %dx`, (both, rate) => {
    const azimuth = ({ object }: OrbitControls) =>
      Math.atan2(object.position.x, object.position.z)
    const [solo, leader, follower] = [5, 5, 3].map((dist) =>
      make_controls(new Vector3(0, 0, dist)),
    )
    solo.autoRotate = true
    leader.autoRotate = true
    follower.autoRotate = both
    link_all(leader, follower)
    for (let frame = 0; frame < 10; frame++) {
      for (const controls of [solo, leader, follower]) controls.update()
    }
    expect(Math.abs(azimuth(leader) / azimuth(solo) - rate)).toBeLessThan(1e-12)
    expect(Math.abs(azimuth(follower) - azimuth(leader))).toBeLessThan(1e-12)
  })

  test.each([NaN, Infinity])(`a leader at a %s position moves no follower`, (bad) => {
    const [leader, follower] = setups()
    link_all(leader, follower)
    const before = follower.object.position.toArray()
    leader.object.position.set(bad, 0, 0)
    leader.dispatchEvent({ type: `change` })
    expect(follower.object.position.toArray()).toStrictEqual(before)
  })

  // OrbitControls emits no `change` for an unmoved pose, so a follower already looking along
  // the view (e.g. after a zoom-only wheel tick) neither moves nor re-renders
  test(`a leader that only zoomed changes no follower`, () => {
    const [leader, follower] = setups()
    link_all(leader, follower)
    orbit(leader, new Vector3(1, 1, 1))
    const on_change = vi.fn()
    follower.addEventListener(`change`, on_change)
    leader.object.position.lerp(leader.target, 0.5) // dolly in along the view direction
    leader.update()
    expect(on_change).not.toHaveBeenCalled()
  })

  test(`a member a camera flight holds stays where the flight puts it`, () => {
    const [leader, flying] = setups()
    link_all(leader, flying)
    lock_fly_to(flying, true)
    onTestFinished(() => lock_fly_to(flying, false))
    const before = flying.object.position.toArray()
    orbit(leader, new Vector3(1, 2, 0))
    expect(flying.object.position.toArray()).toStrictEqual(before)
  })
})

describe(`orbit link context`, () => {
  // A host linking its scenes: `linked` joins directly, `scoped` through scope_orbit_link
  // gated by `scope.enabled` (as a multi-view grid pane)
  test(`a scope keeps its scenes out while disabled and lets them back in`, () => {
    const [linked, scoped] = setups()
    const scope = $state({ enabled: false })
    const Host: Component = () => {
      link_orbits()
      join_orbit_link(() => linked)
      scope_orbit_link(() => scope.enabled)
      join_orbit_link(() => scoped)
      return {}
    }
    const host = mount(Host, { target: document.body })
    onTestFinished(() => void unmount(host))
    flushSync()
    const before = view_dir(scoped)
    orbit(linked, new Vector3(0, 1, 2))
    expect(view_dir(scoped).toArray()).toStrictEqual(before.toArray())

    scope.enabled = true
    flushSync()
    const direction = new Vector3(3, -1, 1).normalize()
    orbit(linked, direction)
    expect_parallel(view_dir(scoped), direction)
  })

  // The real SceneCamera joins. A camera flight and a reset set its camera directly, whose
  // pan (like a zoom) OrbitControls.update() emits no event for
  test(`a SceneCamera leads its host's link once a camera flight lands and on reset`, () => {
    const [peer] = setups()
    const props = $state<ComponentProps<typeof SceneCamera>>({
      camera_projection: `perspective`,
      position: [0, 0, 10],
      orbit_props: build_orbit_props({
        ...SCENE_CONTROL_DEFAULTS,
        camera_projection: `perspective`,
        target: [0, 0, 0],
        min_zoom: undefined,
        max_zoom: undefined,
      }),
      orbit_controls: undefined, // bound back by SceneCamera
    })
    const { canvas, unmount_scene } = mount_scene((anchor) => {
      link_orbits(() => true, { same_scale: true })
      join_orbit_link(() => peer)
      return SceneCamera(anchor, props)
    })
    onTestFinished(unmount_scene)
    flushSync()
    const { orbit_controls: own } = props
    if (!own) throw new Error(`SceneCamera bound no controls`)
    const direction = new Vector3(1, 2, 2).normalize()
    orbit(peer, direction)
    expect_parallel(view_dir(own), direction)

    const controller = camera_flight_registry.get(canvas)
    if (!controller) throw new Error(`SceneCamera registered no flight controller`)
    const landed = new Vector3(10, 0, 0)
    const look = new Matrix4().lookAt(landed, new Vector3(), new Vector3(0, 1, 0))
    const lease = controller.begin()
    lease.apply({
      ...pose,
      position: landed.toArray(),
      quaternion: new Quaternion().setFromRotationMatrix(look).toArray(),
    })
    expect_parallel(view_dir(peer), direction) // a flight in progress leads nobody
    lease.commit()
    expect(view_dir(peer).distanceTo(new Vector3(1, 0, 0))).toBeLessThan(1e-12)

    const reset = camera_resets.get(canvas)
    reset?.() // to the pose the pan below and the next reset keep
    const panning = controller.begin()
    panning.apply({ ...pose, pan: [0.1, -0.05] }) // of the 800x600 viewport
    panning.commit()
    expect(read_pan_offset(peer.object)).toStrictEqual([80, -30])
    reset?.()
    expect(read_pan_offset(peer.object)).toStrictEqual([0, 0])
  })

  test(`without a host, joining is a no-op`, () => {
    const add_listener = vi.spyOn(OrbitControls.prototype, `addEventListener`)
    const [lone] = setups()
    add_listener.mockClear()
    const Lone: Component = () => {
      join_orbit_link(() => lone)
      return {}
    }
    const lone_scene = mount(Lone, { target: document.body })
    onTestFinished(() => void unmount(lone_scene))
    flushSync()
    expect(add_listener).not.toHaveBeenCalled()
  })
})
