<script lang="ts">
  // Orbit camera and lights of a reciprocal-space scene (BrillouinZoneScene, FermiSurfaceScene):
  // orbits the zone's centroid from a distance set by `size`, fitting `fit_extent` to the
  // viewport, and mirrors the Threlte scene and camera into bindables (see bind_renderer)
  import type { Vec3 } from '#lib/math.ts'
  import { bind_renderer } from '#lib/scene/bind-renderer.svelte.ts'
  import { create_scene_camera, resolve_scene_controls } from '#lib/scene/props.svelte.ts'
  import type { SceneControlProps } from '#lib/scene/props.svelte.ts'
  import SceneCamera from '#lib/scene/SceneCamera.svelte'
  import SceneLights from '#lib/scene/SceneLights.svelte'
  import type { CameraProjection } from '#lib/settings.ts'
  import {
    ortho_zoom_for_extent,
    perspective_distance_for_extent,
  } from '#lib/structure/camera-fit.ts'
  import * as math from '#lib/math.ts'
  import { untrack } from 'svelte'
  import { default_camera_position, polyhedron_centroid } from './geometry.ts'

  let {
    camera_projection,
    scene = $bindable(),
    camera = $bindable(),
    zone_vertices,
    size,
    fit_extent,
    width,
    height,
    fill,
    set_camera_is_moving,
    ...scene_controls // camera/lighting/interaction props, resolved against shared defaults
  }: SceneControlProps & {
    camera_projection: CameraProjection
    zone_vertices?: Vec3[]
    size: number // characteristic k-space size (k_space_size)
    fit_extent: number // passed to ortho_zoom_for_extent
    width: number // viewport size, needed to turn the relative initial_zoom into a fit
    height: number
    fill?: number // SceneLights' fill light
    set_camera_is_moving: (moving: boolean) => void
  } = $props()

  bind_renderer((threlte_scene, threlte_camera) => {
    scene = threlte_scene
    camera = threlte_camera
  })
  const controls = $derived(resolve_scene_controls(scene_controls))
  const target = $derived(polyhedron_centroid(zone_vertices))
  // initial_zoom is relative (50 = fit to the shorter viewport edge), so it has to go through
  // ortho_zoom_for_extent — handing it to the camera raw treats it as an absolute zoom and
  // renders the zone several times too small.
  const measured = $derived(width > 0 && height > 0)
  // Perspective frames by distance, not zoom: fit_extent's sphere in view along the default
  // direction (a fixed 10 |b| framed the zone at about half the viewport). The viewport size
  // is read untracked: only the first measured one fits (below), a resize keeps the view.
  const fitted_position = (): Vec3 => {
    const fallback = default_camera_position(size)
    if (camera_projection !== `perspective` || !measured) return fallback
    const [view_width, view_height] = untrack(() => [width, height])
    const distance = perspective_distance_for_extent(
      fit_extent,
      view_width,
      view_height,
      controls.fov,
    )
    return math.scale(fallback, distance / Math.hypot(...fallback))
  }
  // Threlte re-applies a changed position prop to the camera, so the default pose is handed
  // over only for a new camera (mount, first measured viewport, new projection). New content
  // (a lattice streamed from a notebook slider, a dropped file) or fov instead rescales the
  // live camera's offset from the target by the change in fit distance: the orbit direction
  // stays and the zone keeps its framing. A view reset refits the default pose (reset_zoom
  // runs before SceneCamera reads position).
  let position = $state.raw<Vec3>(untrack(fitted_position))
  let fitted = untrack(() => ({ position, projection: camera_projection, measured }))
  $effect.pre(() => {
    const next = { position: fitted_position(), projection: camera_projection, measured }
    const same_camera = next.projection === fitted.projection
    // a hidden viewer (zero size) keeps its fit for when it shows again
    if (same_camera && fitted.measured && !next.measured) return
    untrack(() => {
      const live = camera?.position.toArray()
      const ratio = Math.hypot(...next.position) / Math.hypot(...fitted.position)
      const new_camera = !same_camera || next.measured !== fitted.measured
      fitted = next
      if (new_camera || !live) position = next.position
      else if (ratio !== 1) {
        position = math.add(target, math.scale(math.subtract(live, target), ratio))
      }
    })
  })
  const reset_view = () => {
    scene_camera.reset_to_fit()
    position = fitted_position()
  }
  const scene_camera = create_scene_camera({
    controls: () => ({ ...controls, camera_projection }),
    target: () => target,
    fit_zoom: () =>
      measured
        ? ortho_zoom_for_extent(fit_extent, width, height, controls.initial_zoom)
        : controls.initial_zoom,
    measured: () => measured,
    camera: () => camera,
    set_camera_is_moving: (moving) => set_camera_is_moving(moving),
  })
</script>

<SceneCamera
  {camera_projection}
  {position}
  fov={controls.fov}
  zoom={scene_camera.zoom}
  reset_zoom={reset_view}
  orbit_props={scene_camera.orbit_props}
  gizmo={controls.gizmo}
/>

<SceneLights
  ambient={controls.ambient_light}
  directional={controls.directional_light}
  {fill}
/>
