<script lang="ts">
  // A single subcanvas (one Threlte <Canvas> + <StructureScene>) used by Structure.svelte
  // for both the regular single view and each pane of the multi-view grid.
  //
  // Each viewport owns its camera: move tracking and reset (on reset_token). The primary pane (index 0) additionally binds out
  // scene/camera for the export pane and receives the on_camera_move/on_camera_reset
  // callbacks so it drives Structure's external camera API. Camera state stays local to each
  // pane; scene_props supplies caller-controlled pose overrides.
  import type { ElementSymbol } from '#lib/element/index.ts'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import type { Vec2, Vec3 } from '#lib/math.ts'
  import type { CameraProjection } from '#lib/settings.ts'
  import type {
    AnyStructure,
    StructureHandlerData,
    StructureView,
  } from '#lib/structure/index.ts'
  import type { DisplacementSummary } from '#lib/structure/measure.ts'
  import type { TrajectoryLinesStats } from '#lib/structure/trajectory-lines.ts'
  import { Canvas } from '@threlte/core'
  import { type ComponentProps, onDestroy, tick, untrack } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import {
    clear_pan_offset,
    create_renderer,
    read_pan_offset,
    restore_camera_view,
    responsive_gizmo_size,
    update_view,
  } from '#lib/scene/index.ts'
  import { scope_orbit_link } from '#lib/scene/orbit-link.svelte.ts'
  import { type Camera, OrthographicCamera, type Scene } from 'three/webgpu'
  import type { AtomPropertyColors } from './atom-properties.ts'
  import type { StructureSession } from './session.svelte.ts'
  import StructureScene from './StructureScene.svelte'

  type SceneProps = ComponentProps<typeof StructureScene>
  type VolumeProps = Pick<
    SceneProps,
    `volumetric_data` | `volume_provider` | `isosurface_settings`
  >
  type OverrideKey =
    | `atom_color_field`
    | `tooltip`
    | `atom_opacity`
    | `volume_color_field`
    | `volume_opacity`
    | `cutaway`
    | `defer_expensive_geometry`
    | `sphere_segments`
    | `slice_polygon`
    | `bonding_options`
    | `bonding_strategy`
    | `scene_children`
    | `vector_max_magnitudes`

  // Self-heal a lost GPU device (driver reset, resource pressure): unlike WebGL there is no
  // "restored" event, so recovery means remounting the <Canvas> for a fresh renderer.
  let canvas_remount_token = $state(0)
  let remount_timer: ReturnType<typeof setTimeout> | undefined
  let recovery_reset_timer: ReturnType<typeof setTimeout> | undefined
  let recovery_attempts = 0
  let recovery_failed = $state(false)
  let pending_recovery_zoom = $state<
    { remount_token: number; stale_camera: OrthographicCamera; zoom: number } | undefined
  >()

  const create_viewport_renderer = (canvas: HTMLCanvasElement) =>
    create_renderer(canvas, {
      // three suppresses losses caused by our own dispose(), so this only fires on real ones.
      on_device_lost: () => {
        // Recovery rebuilds the <Canvas> and a fresh scene re-derives the default camera, so
        // capture the live view first and resume there rather than discarding the user's orbit.
        camera_position = read_camera_position()
        camera_target = read_orbit_target() ?? camera_target
        clearTimeout(recovery_reset_timer)
        if (recovery_attempts >= 3) {
          pending_recovery_zoom = undefined
          recovery_failed = true
          return
        }
        const remount_token = canvas_remount_token + 1
        // Narrow on the live camera, not the projection prop: mid-toggle the two disagree,
        // and only a camera that actually has a zoom has one worth restoring.
        pending_recovery_zoom =
          camera instanceof OrthographicCamera
            ? { remount_token, stale_camera: camera, zoom: camera.zoom }
            : undefined
        recovery_attempts += 1
        // Losses can arrive in bursts (e.g. both panes of a grid evicted at once); keep a
        // single pending remount so the burst doesn't tear down the renderer it just built.
        clearTimeout(remount_timer)
        remount_timer = setTimeout(() => (canvas_remount_token = remount_token), 1000)
        // Reset only after a stable remount; an immediate reset would allow endless
        // eviction ping-pong while the page exceeds its GPU budget.
        recovery_reset_timer = setTimeout(() => (recovery_attempts = 0), 5000)
      },
    })

  let {
    // Multi-view chrome
    in_grid = false,
    active = false,
    label = undefined,
    reset_token = 0,
    interactive = true,
    on_activate = undefined,
    report_moved = undefined,
    view_state,
    on_camera_move = undefined,
    on_camera_reset = undefined,

    // Shared scene inputs (one-way); the session carries the displayed structure, selection
    // and edit state every pane binds to
    session,
    series_key = undefined,
    reference_structure = undefined,
    scene_props = {},
    view_scene_props,
    scene_overrides = {},
    frame_scene_props = {},
    gizmo = false,
    volumetric_data = undefined,
    volume_provider,
    isosurface_settings = undefined,
    property_colors = null,
    active_sites = [],
    camera_direction = undefined,
    camera_up = undefined,
    camera_projection = `orthographic`,
    camera_position = $bindable(undefined),
    camera_target = $bindable(undefined),
    // One-shot fly-to, routed to the primary pane only: `scene_props` is spread into every
    // pane, so putting the request there would collapse all four fixed multi-view directions
    // onto one axis. Bindable because StructureScene clears it as it starts the flight.
    fly_to_request = $bindable(undefined),
    displacement_summary = $bindable(null),

    // scene + camera are bound out for the primary pane (consumed by the export pane)
    scene = $bindable(undefined),
    camera = $bindable(undefined),
    hidden_elements = new SvelteSet<ElementSymbol>(),
    polyhedra_rendered_elements = $bindable([]),
    trajectory_lines_result = $bindable(null),
  }: VolumeProps & {
    in_grid?: boolean
    active?: boolean
    label?: string
    reset_token?: number
    interactive?: boolean
    on_activate?: () => void
    report_moved?: (moved: boolean) => void
    // Parent-owned storage survives a host view replacing this viewport.
    view_state?: {
      get_pose_key: () => string
      pose_key?: string
      camera?: Camera
      target?: Vec3
      key?: unknown
      reset_token?: number
      direction?: Vec3
    }
    on_camera_move?: (data: StructureHandlerData) => void
    on_camera_reset?: (data: StructureHandlerData) => void
    session: StructureSession
    series_key?: unknown
    reference_structure?: AnyStructure // comparison geometry for displacement arrows
    scene_props?: SceneProps
    view_scene_props?: StructureView[`scene_props`]
    // a host's own overrides of scene_props, kept apart so changing one marks only the scene
    // props it feeds (see Structure's shared_viewport_props). Unset keys fall back to scene_props.
    scene_overrides?: Partial<Pick<SceneProps, OverrideKey>>
    // inputs that change per trajectory frame, kept out of `scene_props` so a played frame
    // leaves every other scene prop unmarked (see Structure's shared_viewport_props). Unset
    // keys fall back to `scene_props`; an explicit undefined end frame means a tool trail.
    frame_scene_props?: Pick<
      SceneProps,
      | `render_token`
      | `on_rendered`
      | `show_cell_vectors`
      | `trajectory_position_stream`
      | `show_trajectory_lines`
      | `trajectory_lines_emphasis`
      | `trajectory_line_frame_stride`
      | `trajectory_line_trail_frames`
      | `trajectory_line_end_frame`
    >
    gizmo?: boolean | SceneProps[`gizmo`]
    property_colors?: AtomPropertyColors | null
    active_sites?: number[]
    camera_direction?: Vec3
    camera_up?: Vec3 // overrides scene_props.camera_up, which pairs with its camera_direction
    camera_projection?: CameraProjection
    camera_position?: Vec3
    camera_target?: Vec3
    fly_to_request?: Vec3
    displacement_summary?: DisplacementSummary | null
    scene?: Scene
    camera?: Camera
    hidden_elements?: Set<ElementSymbol>
    polyhedra_rendered_elements?: string[]
    trajectory_lines_result?: TrajectoryLinesStats | null
  } = $props()

  let structure = $derived(session.render_structure)

  const scene_input = <Key extends OverrideKey>(key: Key) =>
    key in scene_overrides ? scene_overrides[key] : scene_props[key]

  // Cell-local dimensions (each pane is responsible for its own zoom sizing) and cursor
  let width = $state(0)
  let height = $state(0)
  let cursor = $state(`default`)

  // Multi-view panes are ~half the viewer, so shrink the gizmo to stay proportional
  let gizmo_prop = $derived.by(() => {
    if (!gizmo || !in_grid) return gizmo
    const size = responsive_gizmo_size(width, height)
    return { ...(typeof gizmo === `object` ? gizmo : {}), size }
  })

  // Multi-view panes look along fixed axes, and the rotation sliders turn the atoms out of the
  // frame the link shares (e.g. with the crystal's Fermi surface), so either keeps the scene
  // out of a host's orbit link (back in, taking up the linked view, once the rotation is reset)
  const orbit_link = scope_orbit_link(() => !in_grid && !scene_props.rotation?.some(Boolean))

  // Internal orbit controls are bound from StructureScene for pose tracking and recovery.
  let orbit_controls = $state<SceneProps[`orbit_controls`]>(undefined)
  let reset_view = $state<(() => void) | undefined>(undefined)
  let initial_computed_zoom = $state<number | undefined>(undefined)
  let camera_is_moving = $state(false)

  const read_orbit_target = (): Vec3 | undefined => {
    if (!orbit_controls?.target) return
    const { x: coord_x, y: coord_y, z: coord_z } = orbit_controls.target
    return [coord_x, coord_y, coord_z]
  }

  const read_camera_position = (): Vec3 | undefined =>
    camera ? [camera.position.x, camera.position.y, camera.position.z] : camera_position
  // Perspective controls dolly instead of changing camera.zoom.
  const read_zoom = (): number | undefined =>
    camera instanceof OrthographicCamera ? camera.zoom : undefined

  // Camera values can be absent before initialization; perspective cameras also have no zoom. Omit rather than emit undefined: JSON.stringify drops
  // such keys, so serialized host payloads would otherwise differ in
  // shape from the one in-process listeners see.
  const camera_event = (
    camera_has_moved: boolean,
    position: Vec3 | undefined,
    target: Vec3 | undefined,
    zoom: number | undefined,
  ): StructureHandlerData => ({
    structure,
    camera_has_moved,
    ...(position !== undefined && { camera_position: position }),
    ...(target !== undefined && { camera_target: target }),
    ...(zoom !== undefined && { camera_zoom: zoom }),
  })

  // Reset this pane's camera. The primary pane is given on_camera_reset, so it also emits.
  // OrbitControls.reset() would restore the pose saved when the controls mounted, which can
  // predate the first fit (a camera at the origin, inside the structure).
  function reset_camera() {
    reset_view?.() // writes the reset pose through the camera_position/camera_target bindings
    report_moved?.(false)
    if (orbit_controls && camera) {
      if (camera_position) camera.position.set(...camera_position)
      if (camera_target) orbit_controls.target.set(...camera_target)
      if (camera instanceof OrthographicCamera && initial_computed_zoom !== undefined) {
        camera.zoom = initial_computed_zoom
        camera.updateProjectionMatrix()
      }
      clear_pan_offset(camera)
      orbit_link?.reset(orbit_controls)
      update_view(orbit_controls)
      adopt_live_view()
    }
    on_camera_reset?.(camera_event(false, camera_position, camera_target, read_zoom()))
  }

  // Last view written or captured here; differing bindable props came from the caller.
  // Zoom and pan are included because a wheel or a pan changes nothing else.
  let self_written: { position?: Vec3; target?: Vec3; zoom?: number; pan?: Vec2 } = {}
  // Damping decays geometrically, so a released camera keeps creeping for seconds after
  // OrbitControls stops dispatching `change` (whose floor is a 1e-3 displacement). Exact
  // equality would read that residue as motion and emit a duplicate move for a mere click.
  const camera_state_tolerance = 8 * Number.EPSILON
  const same_camera_value = (value_a?: number, value_b?: number): boolean =>
    value_a === value_b ||
    (value_a !== undefined &&
      value_b !== undefined &&
      Math.abs(value_a - value_b) <=
        camera_state_tolerance * Math.max(1, Math.abs(value_a), Math.abs(value_b)))
  const same_pose = (pose_a?: Vec3, pose_b?: Vec3): boolean =>
    pose_a === pose_b ||
    Boolean(pose_a?.every((coord, idx) => same_camera_value(coord, pose_b?.[idx])))
  $effect(() => {
    const pending = pending_recovery_zoom
    if (!pending || pending.remount_token !== canvas_remount_token) return
    if (!(camera instanceof OrthographicCamera)) return
    if (camera === pending.stale_camera) return
    camera.zoom = pending.zoom
    camera.updateProjectionMatrix()
    pending_recovery_zoom = undefined
  })

  const sync_camera = () => {
    const pos = read_camera_position()
    const target = read_orbit_target()
    const zoom = read_zoom()
    // Pans are a view offset on the camera (see scene/pan.ts), not a target move
    const pan = read_pan_offset(camera)
    // Interactions that end where they started (a click, or the effect cleanup below running
    // after the end listener already synced) would otherwise emit a second, identical move.
    const unmoved =
      same_pose(pos, self_written.position) &&
      same_pose(target, self_written.target) &&
      same_camera_value(zoom, self_written.zoom) &&
      pan.every((coord, idx) => coord === self_written.pan?.[idx])
    if (unmoved) return
    camera_position = pos
    camera_target = target
    self_written = { position: pos, target, zoom, pan }
    report_moved?.(true)
    on_camera_move?.(camera_event(true, pos, target, zoom))
  }

  let settle_sync_timeout: ReturnType<typeof setTimeout> | undefined
  const remember_current_view = () => {
    self_written = {
      position: read_camera_position(),
      target: read_orbit_target(),
      zoom: read_zoom(),
      pan: read_pan_offset(camera),
    }
  }
  // Mirror the live pose into the bindable props and take it as this pane's own
  const adopt_live_view = () => {
    camera_position = read_camera_position()
    camera_target = read_orbit_target()
    remember_current_view()
  }
  // Capture parent props while mounted: evaluating their derived getters during destruction
  // can disconnect the layout dependencies that are removing this pane.
  let save_view: (() => void) | undefined
  $effect(() => {
    const owner = view_state
    const live_camera = camera
    const controls = orbit_controls
    const context = {
      key: series_key,
      reset_token,
      direction: camera_direction && [...camera_direction],
      pose_key: owner?.get_pose_key(),
    }
    save_view = () => {
      if (!owner || !live_camera) return
      Object.assign(owner, {
        ...context,
        camera: live_camera.clone(),
        target: controls?.target.toArray(),
      })
    }
  })
  onDestroy(() => save_view?.())
  $effect(() => {
    const live_camera = camera
    const controls = orbit_controls
    if (!live_camera || !controls || !width || !height || initial_computed_zoom === undefined)
      return
    // Let the new scene finish applying its initial auto-fit before restoring user zoom.
    let cancelled = false
    void tick().then(() => {
      if (cancelled) return
      const saved = view_state?.camera
      if (!saved || !view_state) return
      delete view_state.camera
      if (
        view_state.key !== series_key ||
        view_state.reset_token !== reset_token ||
        view_state.pose_key !== view_state.get_pose_key() ||
        saved.type !== live_camera.type ||
        !same_pose(view_state.direction, camera_direction)
      )
        return
      const { target } = view_state
      const restore = () => {
        restore_camera_view(live_camera, saved, width, height)
        if (target) controls.target.set(...target)
        controls.update()
      }
      if (orbit_link) orbit_link.adopt(controls, restore)
      else restore()
      adopt_live_view()
    })
    return () => {
      cancelled = true
    }
  })
  // Only a fresh gesture may cancel a pending settle. Rebaselining alone must not: the push
  // effect below also rebaselines, and cancelling there drops the sync that reports a drag.
  // OrbitControls dispatches `end` on every pointer release, also for presses it never turned
  // into a gesture (a right click: its pan lives in scene/pan.ts, which starts on the first
  // motion). Without a `start` the baseline predates writes the controls never saw, e.g. the
  // auto-fit zoom, and syncing would report a mere click as a camera move.
  let gesture_active = false
  const start_camera_interaction = () => {
    gesture_active = true
    clearTimeout(settle_sync_timeout)
    settle_sync_timeout = undefined
    remember_current_view()
  }

  const schedule_settled_sync = () => {
    clearTimeout(settle_sync_timeout)
    settle_sync_timeout = setTimeout(() => {
      settle_sync_timeout = undefined
      sync_camera()
    }, 50)
  }
  const track_damped_change = () => {
    if (settle_sync_timeout !== undefined) schedule_settled_sync()
  }
  const end_camera_interaction = () => {
    if (!gesture_active) return
    gesture_active = false
    sync_camera()
    if (!in_grid && (scene_props.auto_rotate ?? 0) > 0) return
    schedule_settled_sync()
  }

  // Wheel start/end can share a tick, so sync on end and debounce any damped tail.
  $effect(() => {
    const controls = orbit_controls
    if (!controls || !camera) return
    remember_current_view()
    controls.addEventListener(`start`, start_camera_interaction)
    controls.addEventListener(`change`, track_damped_change)
    controls.addEventListener(`end`, end_camera_interaction)
    return () => {
      clearTimeout(settle_sync_timeout)
      settle_sync_timeout = undefined
      controls.removeEventListener(`start`, start_camera_interaction)
      controls.removeEventListener(`change`, track_damped_change)
      controls.removeEventListener(`end`, end_camera_interaction)
    }
  })

  // Track camera movement: keep camera_target in sync with the orbit controls and emit
  // on_camera_move (primary pane only) once per frame while the controls are active, so
  // viewers synced through it follow a drag instead of stepping behind it.
  $effect(() => {
    if (!camera_is_moving) return
    let frame = 0
    const sync_frame = () => {
      sync_camera()
      frame = requestAnimationFrame(sync_frame)
    }
    sync_frame()
    return () => {
      cancelAnimationFrame(frame)
      // Movement always stops between frames (mouse release, fly-to landing), so the final
      // pose needs one more sync. Skipped when the effect re-runs for any other reason —
      // e.g. a structure swap mid-drag, where the pose is about to be reset anyway.
      if (!camera_is_moving) sync_camera()
    }
  })

  // Push a caller-supplied pose onto the live camera and orbit target instead of leaving it
  // to the declarative <T.PerspectiveCamera position>: while the controls settle (damping,
  // auto-rotate) the move sync above writes the live pose back over the prop, losing the
  // caller's. Poses this pane wrote itself are skipped — re-applying them would fight the
  // controls that produced them.
  $effect(() => {
    const [next_position, next_target] = [camera_position, camera_target]
    untrack(() => {
      if (!camera || !orbit_controls?.target) return
      const move_camera =
        next_position !== undefined && !same_pose(next_position, self_written.position)
      const target =
        next_target && !same_pose(next_target, self_written.target) ? next_target : undefined
      if (!move_camera && !target) return
      if (move_camera) camera.position.set(...next_position)
      if (target) orbit_controls.target.set(...target)
      orbit_controls.update()
      remember_current_view()
    })
  })

  // Reset on parent request (reset-all button bumps reset_token for every pane)
  let last_reset_token: number | undefined
  $effect(() => {
    const token = reset_token
    if (last_reset_token !== undefined && token !== last_reset_token) untrack(reset_camera)
    last_reset_token = token
  })

  function handle_dblclick(event: MouseEvent) {
    const target = event.target
    if (
      target instanceof HTMLElement &&
      [`BUTTON`, `INPUT`, `SELECT`].includes(target.tagName)
    )
      return
    reset_camera()
  }

  $effect(() => () => {
    clearTimeout(remount_timer)
    clearTimeout(recovery_reset_timer)
  })
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class={['viewport-cell', { active, multi: in_grid }]}
  style:--canvas-cursor={cursor}
  bind:contentRect={null, (box: DOMRectReadOnly) => ({ width, height } = box)}
  onpointerenter={on_activate}
  ondblclick={handle_dblclick}
  {@attach (cell: HTMLElement) => {
    // the observer first reports after a frame, which would draw with an unfitted camera
    ;({ clientWidth: width, clientHeight: height } = cell)
  }}>
  {#if label}<span class="viewport-label">{label}</span>{/if}
  {#if recovery_failed}
    <div class="context-recovery-error">
      <StatusMessage
        message="Unable to restore the 3D view after repeated GPU device loss. Reload the page to retry."
        type="error" />
    </div>
  {/if}
  {#key canvas_remount_token}
    <Canvas createRenderer={create_viewport_renderer} shadows={false}>
      <!-- Props after the spread resolve without reading scene_props: the structure before it
        would re-run every structure-reading derived whenever a host replaces the settings -->
      <StructureScene
        {...scene_props}
        {...view_scene_props}
        {structure}
        base_structure={session.base_structure}
        to_base_site_idx={session.to_base_site_idx}
        {reference_structure}
        {series_key}
        tooltip={
          session.shows_input_frame || scene_input(`tooltip`) === false
            ? scene_input(`tooltip`)
            : undefined
        }
        atom_color_field={
          session.shows_input_frame ? scene_input(`atom_color_field`) : undefined
        }
        volume_color_field={
          session.shows_input_frame ? scene_input(`volume_color_field`) : undefined
        }
        volume_opacity={scene_input(`volume_opacity`)}
        atom_opacity={
          !session.shows_input_frame && scene_input(`volume_color_field`)
            ? 1
            : scene_input(`atom_opacity`)
        }
        cutaway={session.shows_input_frame ? scene_input(`cutaway`) : undefined}
        defer_expensive_geometry={scene_input(`defer_expensive_geometry`)}
        sphere_segments={scene_input(`sphere_segments`)}
        slice_polygon={scene_input(`slice_polygon`)}
        bonding_options={scene_input(`bonding_options`)}
        bonding_strategy={scene_input(`bonding_strategy`)}
        scene_children={scene_input(`scene_children`)}
        vector_max_magnitudes={scene_input(`vector_max_magnitudes`)}
        auto_rotate={in_grid ? 0 : scene_props.auto_rotate}
        symmetry_elements={session.shows_input_frame ? scene_props.symmetry_elements : []}
        lattice_planes={session.shows_input_frame ? scene_props.lattice_planes : []}
        render_token={frame_scene_props.render_token ?? scene_props.render_token}
        on_rendered={frame_scene_props.on_rendered ?? scene_props.on_rendered}
        show_cell_vectors={
          frame_scene_props.show_cell_vectors ?? scene_props.show_cell_vectors
        }
        trajectory_position_stream={
          `trajectory_position_stream` in frame_scene_props
            ? frame_scene_props.trajectory_position_stream
            : scene_props.trajectory_position_stream
        }
        show_trajectory_lines={
          frame_scene_props.show_trajectory_lines ?? scene_props.show_trajectory_lines
        }
        trajectory_lines_emphasis={
          frame_scene_props.trajectory_lines_emphasis ?? scene_props.trajectory_lines_emphasis
        }
        trajectory_line_frame_stride={
          frame_scene_props.trajectory_line_frame_stride ??
          scene_props.trajectory_line_frame_stride
        }
        trajectory_line_trail_frames={
          frame_scene_props.trajectory_line_trail_frames ??
          scene_props.trajectory_line_trail_frames
        }
        trajectory_line_end_frame={
          `trajectory_line_end_frame` in frame_scene_props
            ? frame_scene_props.trajectory_line_end_frame
            : scene_props.trajectory_line_end_frame
        }
        bind:camera_position
        bind:camera_target
        bind:fly_to_request
        bind:displacement_summary
        {camera_projection}
        {camera_direction}
        {camera_up}
        {interactive}
        gizmo={gizmo_prop}
        {volumetric_data}
        {volume_provider}
        {isosurface_settings}
        supercell_matrix={session.supercell_matrix}
        bind:camera_is_moving
        bind:selected_sites={() => session.selected_sites, session.inputs.set_selected_sites}
        {active_sites}
        bind:hovered_idx={() => session.hovered_site_idx, session.inputs.set_hovered_site_idx}
        bind:measured_sites={() => session.measured_sites, session.inputs.set_measured_sites}
        bind:scene
        bind:camera
        bind:orbit_controls
        bind:reset_view
        bind:initial_computed_zoom
        {hidden_elements}
        hidden_prop_vals={session.hidden_prop_vals}
        element_radius_overrides={session.element_radius_overrides}
        site_radius_overrides={session.site_radius_overrides}
        bind:added_bonds={() => session.added_bonds, (value) => (session.added_bonds = value)}
        bind:removed_bonds={
          () => session.removed_bonds, (value) => (session.removed_bonds = value)
        }
        bind:bond_order_overrides={
          () => session.bond_order_overrides, (value) => (session.bond_order_overrides = value)
        }
        bond_edits_enabled={session.bond_edits_enabled}
        bond_edit_mode={session.inputs.bond_edit_mode()}
        bond_edit_order={session.inputs.bond_edit_order()}
        measure_mode={session.inputs.measure_mode()}
        {width}
        {height}
        {property_colors}
        on_sites_moved={session.move_sites}
        on_operation_start={session.push_undo}
        on_bond_edit_start={session.push_bond_undo}
        on_add_atom={session.add_atom}
        add_atom_mode={session.add_atom_mode}
        add_element={session.add_element}
        bind:cursor
        bind:dragging_atoms={
          () => session.dragging_atoms, (value) => (session.dragging_atoms = value)
        }
        bind:polyhedra_rendered_elements
        bind:trajectory_lines_result />
    </Canvas>
  {/key}
</div>

<style>
  .viewport-cell {
    position: relative;
    box-sizing: border-box;
    height: 100%;
    width: 100%;
    min-width: 0;
    min-height: 0;
  }
  /* In multi-view, give each pane a subtle separator and highlight the active one */
  .viewport-cell.multi {
    outline: var(--struct-viewport-gap) solid
      var(--struct-viewport-border, rgba(128, 128, 128, 0.35));
  }
  /* Raise the active pane's portaled tooltip above sibling panes. */
  .viewport-cell.multi.active {
    outline-color: var(--struct-viewport-active-border, var(--accent-color, #4a9eff));
    z-index: 1;
  }
  .viewport-label {
    position: absolute;
    top: min(3px, var(--viewer-inset, 1ex));
    left: min(5px, var(--viewer-inset, 1ex));
    z-index: var(--z-index-viewer-label, 1);
    pointer-events: none;
    font-size: var(--struct-viewport-label-font-size, 0.75em);
    font-weight: 400;
    padding: 1px 5px;
    border-radius: var(--border-radius, 3pt);
    color: var(--struct-viewport-label-color, var(--text-color-muted, currentColor));
    background: var(--struct-viewport-label-bg);
  }
  .context-recovery-error {
    position: absolute;
    inset: 0;
    z-index: var(--z-index-viewer-tooltip, 1000);
    display: grid;
    place-items: center;
    padding: 1em;
    pointer-events: none;
    will-change: transform;
  }
  .viewport-cell :global(canvas) {
    cursor: var(--canvas-cursor, default);
  }
</style>
