// Rotation link between sibling 3D scenes: every SceneCamera below a host's link joins, and
// any member's view direction change (orbit, auto-rotate, reset, fly-to, landed flight) or a
// late join turns the others alike. Members keep their own target, distance, zoom and pan, so
// scenes in different units stay framed. `same_scale` links those too, for scenes that show the
// same region in the same units: zoom and pan relative to each canvas' own fit, so a member in
// fullscreen fills it as the others fill theirs. Assumes a shared Cartesian frame and up
// vector; auto-rotating members each add their own steps, so let one auto-rotate.
import { getContext, setContext, tick, untrack } from 'svelte'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { flight_holds } from './fly-to.ts'
import { restore_camera_view } from './pan.ts'

export type OrbitLink = {
  // `fit_zoom` is the zoom that frames the member's scene in its canvas, read by `same_scale`
  join: (controls: OrbitControls, fit_zoom?: () => number) => (() => void) | undefined
  // Call once a member's zoom has followed a changed fit (its canvas was resized). Until then it
  // neither leads nor follows: its camera still holds the old canvas' zoom.
  settle: (controls: OrbitControls) => void
  // Restores a member's own earlier view without leading, then takes up the others'
  adopt: (controls: OrbitControls, restore: () => void) => void
  // Call before a member's reset: it leads even if it changes the fit, once that has settled
  reset: (controls: OrbitControls) => void
}

type Member = { fit_zoom: () => number; settled_fit: number; resetting: boolean }

// A link group, independent of Svelte context (for tests and custom hosts)
export function create_orbit_link(same_scale = false): OrbitLink {
  const members = new Map<OrbitControls, Member>()
  const is_settled = ({ fit_zoom, settled_fit }: Member): boolean =>
    !same_scale || fit_zoom() === settled_fit
  // set while followers are moved: their own events must not lead in turn
  let following = false
  const move_followers = (move: () => void): void => {
    if (following) return
    following = true
    try {
      move()
    } finally {
      following = false
    }
  }
  const follow = (leader: OrbitControls, move: (follower: OrbitControls) => void): void =>
    move_followers(() => {
      for (const [controls, member] of members) {
        // a camera flight's poses are absolute, nothing else moves its camera
        if (controls !== leader && !flight_holds(controls) && is_settled(member))
          move(controls)
      }
    })
  const direction = new Vector3()
  // Sets `direction` to the member's view direction; false when it has none (camera on its
  // target or at a non-finite position)
  const read_direction = ({ object, target }: OrbitControls): boolean => {
    direction.subVectors(object.position, target)
    const length_sq = direction.lengthSq()
    if (!(length_sq > 0 && Number.isFinite(length_sq))) return false
    direction.normalize()
    return true
  }
  const aim = (member: OrbitControls, leader: OrbitControls): void => {
    const { object: camera, target, domElement: canvas } = member
    // a perspective and an orthographic view have no scale in common
    const copies_view = same_scale && camera.type === leader.object.type
    if (copies_view) {
      target.copy(leader.target)
      // a perspective scene is as large as its canvas is high
      const [size, leader_size] = [member, leader].map((ctrl) =>
        camera instanceof PerspectiveCamera
          ? (ctrl.domElement?.clientHeight ?? 0)
          : (members.get(ctrl)?.fit_zoom() ?? 1),
      )
      restore_camera_view(
        camera,
        leader.object,
        canvas?.clientWidth ?? 0,
        canvas?.clientHeight ?? 0,
        size && leader_size ? size / leader_size : 1, // no size while hidden
      )
    } else {
      const distance = camera.position.distanceTo(target)
      camera.position.copy(target).addScaledVector(direction, distance)
    }
    // re-aims the camera and emits `change` (none for an unmoved pose) to re-render its
    // canvas, skipping the member's own auto-rotate step so followers don't add theirs
    const { autoRotate } = member
    member.autoRotate = false
    const moved = member.update()
    member.autoRotate = autoRotate
    if (copies_view && !moved) member.dispatchEvent({ type: `change` }) // update() misses zoom and pan
  }
  // Turns a member that joined late or was resized to the others' view
  const adopt_view = (controls: OrbitControls): void => {
    // the last test leaves the leader's view direction in `direction`
    const leader = [...members].find(
      ([peer, member]) => peer !== controls && is_settled(member) && read_direction(peer),
    )?.[0]
    if (leader && !flight_holds(controls)) move_followers(() => aim(controls, leader))
  }
  // A follower's own change (e.g. its damping gliding on during a re-aim) must not overwrite
  // the shared direction the remaining followers are still aimed along
  const lead = (controls: OrbitControls, member: Member): void => {
    if (following || !is_settled(member) || !read_direction(controls)) return
    member.resetting = false
    follow(controls, (follower) => aim(follower, controls))
  }
  return {
    join: (controls, fit_zoom = () => 1) => {
      // untracked: a changed fit settles rather than joins anew
      const member = { fit_zoom, settled_fit: untrack(fit_zoom), resetting: false }
      members.set(controls, member)
      untrack(() => adopt_view(controls))
      const on_change = () => lead(controls, member)
      // Followers see the leader's gesture as their own, so their hosts track it like a drag
      const on_start = () => follow(controls, (peer) => peer.dispatchEvent({ type: `start` }))
      const on_end = () => follow(controls, (peer) => peer.dispatchEvent({ type: `end` }))
      controls.addEventListener(`change`, on_change)
      controls.addEventListener(`start`, on_start)
      controls.addEventListener(`end`, on_end)
      return () => {
        members.delete(controls)
        controls.removeEventListener(`change`, on_change)
        controls.removeEventListener(`start`, on_start)
        controls.removeEventListener(`end`, on_end)
      }
    },
    settle: (controls) => {
      const member = members.get(controls)
      if (!member || is_settled(member)) return
      member.settled_fit = member.fit_zoom()
      if (member.resetting) lead(controls, member)
      else adopt_view(controls)
    },
    adopt: (controls, restore) => {
      move_followers(restore)
      if (members.has(controls)) adopt_view(controls)
    },
    reset: (controls) => {
      const member = members.get(controls)
      if (member) member.resetting = true
    },
  }
}

const ORBIT_LINK = Symbol(`orbit-link`)

// A link that only takes members while `enabled`, read on every join: a member joining inside
// an effect re-joins when it changes
const gate = (link: OrbitLink, enabled: () => boolean): OrbitLink => ({
  ...link,
  join: (controls, fit_zoom) => (enabled() ? link.join(controls, fit_zoom) : undefined),
})

// In a host, during init: link the rotations of all scenes rendered below it, and with
// `same_scale` their zoom and pan
export const link_orbits = (enabled = () => true, { same_scale = false } = {}): void => {
  setContext(ORBIT_LINK, gate(create_orbit_link(same_scale), enabled))
}

// In a component between host and scenes, during init: keep its scenes out of the enclosing
// link while `enabled` is false (e.g. a multi-view grid, whose panes look along fixed axes)
export function scope_orbit_link(enabled: () => boolean): OrbitLink | undefined {
  const parent = getContext<OrbitLink | undefined>(ORBIT_LINK)
  return parent && setContext(ORBIT_LINK, gate(parent, enabled))
}

// In a scene camera, during init: join the enclosing link (if any) once controls exist
export function join_orbit_link(
  controls: () => OrbitControls | undefined,
  fit_zoom?: () => number,
): void {
  const link = getContext<OrbitLink | undefined>(ORBIT_LINK)
  if (!link) return
  $effect(() => {
    const orbit_controls = controls()
    return orbit_controls ? link.join(orbit_controls, fit_zoom) : undefined
  })
  $effect(() => {
    void fit_zoom?.()
    // the camera takes on the new zoom later in this flush
    void tick().then(() => {
      const orbit_controls = controls()
      if (orbit_controls) link.settle(orbit_controls)
    })
  })
}
