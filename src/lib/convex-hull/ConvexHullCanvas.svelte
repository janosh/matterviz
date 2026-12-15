<script lang="ts">
  // Ternary (dim 3, triangle prism with an energy axis and orientation gizmo) and quaternary
  // (dim 4, tetrahedron) convex hulls on a 2D canvas. Everything dimension-specific comes
  // from the HullCanvasStrategy picked by `dim`; the component never reads camera angles.
  import { add_alpha, default_element_colors } from '#lib/colors/index.ts'
  import { ColorBar } from '#lib/plot/index.ts'
  import { resolve_color_scale } from '#lib/plot/core/scales.ts'
  import type { ColorScaleConfig } from '#lib/plot/core/types.ts'
  import {
    create_renderer,
    Gizmo,
    webgpu_available,
    wheel_zoom_gate,
    wheel_zoom_surface,
  } from '#lib/scene/index.ts'
  import { Canvas, T } from '@threlte/core'
  import * as extras from '@threlte/extras'
  import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
  import { PerspectiveCamera } from 'three/webgpu'
  import type { EnergyRange, Projected, ProjectPoint } from './canvas-draw.ts'
  import {
    build_hull_faces,
    draw_corner_labels,
    draw_dashed_edges,
    draw_hull_faces,
    draw_overlay_rings,
    draw_overlay_segments,
    face_color_scale,
    HULL_CANVAS_STRATEGIES,
    hull_face_sets,
  } from './canvas-draw.ts'
  import { array_extent, mean_point } from '#lib/math.ts'
  import { create_canvas_interactions } from './canvas-interactions.svelte.ts'
  import { hull_distance_range, hull_style_css, overlay_coords } from './helpers.ts'
  import type { create_hull_data_pipeline } from './hull-state.svelte.ts'
  import type { BaseConvexHullProps, ConvexHullGizmoOptions, Hull3DProps } from './index.ts'
  import { merge_hull_config } from './index.ts'
  import { html_to_text } from 'svelte-widgets/utils'
  import type { Snippet } from 'svelte'
  import type { ShowControlsState } from '#lib/controls.ts'
  import type { HullSelection } from './canvas-interactions.svelte.ts'
  import type { ConvexHullControlsType, HullOverlay } from './types.ts'

  let {
    dim,
    hull_data,
    selection,
    chrome,
    merged_controls,
    controls_config,
    config = {},
    wrapper = $bindable(),
    show_hull_faces,
    hull_face_color,
    hull_face_opacity,
    hull_face_color_mode,
    color_mode,
    color_scale,
    max_hull_dist_show_labels,
    show_stable_labels = true,
    show_unstable_labels = false,
    highlighted_entries,
    highlight_style = {},
    selected_entry,
    overlay = { segments: [], rings: [] },
    gizmo = true,
    children,
    ...rest
  }: Pick<
    BaseConvexHullProps,
    | `config`
    | `wrapper`
    | `show_stable_labels`
    | `show_unstable_labels`
    | `highlight_style`
    | `children`
    | keyof import('svelte/elements').HTMLAttributes<HTMLDivElement>
  > &
    Required<
      Pick<
        BaseConvexHullProps,
        | `color_mode`
        | `color_scale`
        | `max_hull_dist_show_labels`
        | `highlighted_entries`
        | `selected_entry`
      >
    > &
    Pick<Hull3DProps, `gizmo`> &
    Required<Pick<Hull3DProps, `show_hull_faces` | `hull_face_color_mode`>> & {
      dim: 3 | 4
      hull_data: ReturnType<typeof create_hull_data_pipeline>
      selection: HullSelection
      chrome: Snippet<[ReturnType<typeof create_canvas_interactions> | null]>
      merged_controls: ConvexHullControlsType
      controls_config: ShowControlsState
      overlay?: HullOverlay
      hull_face_color: string
      hull_face_opacity: number
    } = $props()

  // The strategy (and the data pipeline's arity) is fixed for the component's lifetime;
  // ConvexHull.svelte keys on the element count so a 3 ↔ 4 switch remounts
  // svelte-ignore state_referenced_locally
  const strategy = HULL_CANVAS_STRATEGIES[dim]

  const merged_config = $derived(merge_hull_config(config))

  const elements = $derived(hull_data.elements)
  const plot_entries = $derived(hull_data.plot_entries)
  const visible_entries = $derived(hull_data.visible_entries)
  // Lower hull facets (triangles in 3D, tetrahedra in 4D) as vertex entries
  const hull_facets = $derived(hull_data.hull.facet_entries)
  // Their faces, deduped once per hull rather than per frame
  const hull_faces = $derived(hull_face_sets(hull_facets))
  // Formation energy range drives the 3D depth scaling (funnel depth), the energy axis and
  // the uniform-mode face opacity. 0 included: the elemental references the funnel descends from
  const [entry_e_min, entry_e_max] = $derived(
    array_extent([0, ...hull_data.model.entries.map((entry) => entry.e_form_per_atom ?? 0)]),
  )
  // Ternary overlay z is E_form too, so a lower annotated hull stays inside the funnel
  // (quaternary z is a tetrahedron coordinate). Primitive bounds: an overlay inside the span
  // (e.g. hover tie lines) leaves energy_range and every projected point untouched.
  const [e_min, e_max] = $derived(
    array_extent([
      entry_e_min,
      entry_e_max,
      ...(dim === 3 ? overlay_coords(overlay, `z`) : []),
    ]),
  )
  const energy_range = $derived<EnergyRange>({
    min: e_min,
    max: e_max,
    center: (e_min + e_max) / 2,
    z_scale: 0.75 / Math.max(e_max - e_min, 0.001), // flat spans floored at 1 meV/atom
  })

  let canvas = $state<HTMLCanvasElement>()
  let overlay_canvas = $state<HTMLCanvasElement>()

  // canvas_handlers' wheel zoom only sees the wheels this gate lets through
  const wheel_gate = wheel_zoom_gate()
  wheel_zoom_surface(() => canvas)

  // the simplex corners' mean (triangle or tetrahedron): the rotation centre of the view
  const centroid = mean_point(strategy.corners)
  // Data coords → canvas position, rebuilt per camera/size change rather than per point
  const project_point = $derived.by((): ProjectPoint => {
    const rotate = strategy.rotation(camera, energy_range)
    const { origin_x, origin_y, view_scale } = interactions.screen
    return (coord_x, coord_y, coord_z): Projected => {
      const [view_x, view_y, depth] = rotate(coord_x, coord_y, coord_z)
      return { x: origin_x + view_x * view_scale, y: origin_y - view_y * view_scale, depth }
    }
  })

  // Shared canvas scaffold (camera zoom/pan, mouse/keyboard handlers, hover/drag/popup
  // state, point styling, canvas sizing, render scheduler)
  const interactions = create_canvas_interactions({
    strategy,
    selection: () => selection,
    canvas: () => canvas,
    overlay_canvas: () => overlay_canvas,
    wrapper: () => wrapper,
    elements: () => elements,
    visible_entries: () => visible_entries,
    plot_entries: () => plot_entries,
    selected_entry: () => selected_entry,
    highlighted_entries: () => highlighted_entries,
    highlight_style: () => highlight_style,
    color_mode: () => color_mode,
    color_scale: () => color_scale,
    colors: () => merged_config.colors,
    labels: () => ({
      show_labels: merged_config.show_labels,
      show_stable_labels,
      show_unstable_labels,
      max_hull_dist_show_labels,
    }),
    project_point: () => project_point,
    render_frame,
    // oxfmt-ignore
    repaint_deps: () => [show_hull_faces, hull_facets, hull_face_color, hull_face_opacity, hull_face_color_mode, color_scale, energy_range, merged_config, overlay],
  })
  export const get_actions = (): Record<string, () => void> => ({
    r: interactions.reset_camera,
    ...strategy.actions?.(camera, interactions.view_scale),
  })
  const { camera } = interactions
  // Current camera as data attributes (data-zoom, data-rotation-x, ...) for tests and styling.
  // Machine-readable, so an ASCII minus (format_num emits U+2212, which Number() rejects)
  const camera_attrs = $derived(
    Object.fromEntries(
      Object.entries(camera).map(([key, value]) => [
        `data-${key.replaceAll(`_`, `-`)}`,
        value.toFixed(4),
      ]),
    ),
  )

  // === Drawing ===

  function render_frame(ctx: CanvasRenderingContext2D): void {
    draw_dashed_edges(ctx, strategy.outline_edges(energy_range), project_point)
    if (show_hull_faces && hull_facets.length > 0) {
      draw_hull_faces(ctx, build_hull_faces(hull_faces, project_point), {
        mode: hull_face_color_mode,
        uniform_color: hull_face_color,
        color_scale,
        element_colors: default_element_colors,
        elements,
        opacity: hull_face_opacity,
        e_form_min: energy_range.min,
        gradient: strategy.face_gradient,
        stroke_alpha: strategy.face_stroke_alpha,
      })
    }
    // After the faces so the axis stays legible at high face opacity
    strategy.draw_axes?.(ctx, camera, {
      project: project_point,
      energy_range,
      text_color: interactions.text_color,
      font_size: merged_config.font_size ?? 12,
      scale: interactions.canvas_dims.scale,
    })
    draw_overlay_segments(ctx, overlay.segments, project_point)
    interactions.draw_points(ctx)
    draw_overlay_rings(ctx, overlay.rings, project_point, interactions.canvas_dims.scale)
    interactions.draw_labels(ctx)
    draw_corner_labels(ctx, strategy.corners, centroid, {
      project: project_point,
      elements,
      text_color: interactions.text_color,
      width: interactions.canvas_dims.width,
      height: interactions.canvas_dims.height,
      ...strategy.corner_labels,
    })
  }

  // === Gizmo: Three.js camera ↔ strategy camera angles (3D only) ===
  let gizmo_cam_ref = $state<PerspectiveCamera>()
  let gizmo_orbit_ref = $state<OrbitControls | undefined>(undefined)
  let gizmo_active = $state(false)
  const gizmo_cam_state = $derived(strategy.gizmo?.to_three(camera))

  // Sync: main canvas drag → Three.js gizmo camera
  $effect(() => {
    if (gizmo_active || !gizmo_cam_ref || !gizmo_cam_state) return
    const { position, up: up_vector } = gizmo_cam_state
    gizmo_cam_ref.position.set(...position)
    gizmo_cam_ref.up.set(...up_vector)
    gizmo_cam_ref.lookAt(0, 0, 0)
    gizmo_orbit_ref?.update()
  })

  // Sync: gizmo → hull camera (during and after gizmo animation)
  function sync_gizmo_to_camera(): void {
    if (!gizmo_cam_ref || !strategy.gizmo) return
    const { x: coord_x, y: coord_y, z: coord_z } = gizmo_cam_ref.position
    strategy.gizmo.from_three(camera, [coord_x, coord_y, coord_z], interactions.view_scale)
  }

  // `placement` positions the wrapper div, not the gizmo inside its canvas, so it is split
  // off from the appearance options forwarded to <Gizmo> (which fills its own canvas here)
  const { placement: gizmo_placement = `top-right`, ...gizmo_props } =
    $derived<ConvexHullGizmoOptions>(typeof gizmo === `object` ? gizmo : {})

  // Formation energy colour bar for the face shading: formation_energy mode draws the faces'
  // color_scale over their range, uniform mode its alpha ramp (0 at 0 eV, up to
  // hull_face_opacity at the most negative energy)
  const face_e_forms = $derived(hull_faces.map((face) => face.e_form))
  const e_form_color_scale = $derived<ColorScaleConfig>(
    hull_face_color_mode === `formation_energy`
      ? face_color_scale(color_scale, face_e_forms).color_scale
      : {
          scheme: (frac) => add_alpha(hull_face_color, (1 - frac) * hull_face_opacity),
          value_range: [plot_entries.length > 0 ? energy_range.min : -1, 0],
        },
  )

  const style = $derived(`${hull_style_css(merged_config.colors)}; ${rest.style ?? ``}`)
</script>

<svelte:document
  onmousemove={interactions.handle_mouse_move}
  onmouseup={interactions.handle_mouse_up}
/>

<div
  {...rest}
  data-export-backdrop
  class={[`convex-hull-canvas`, `convex-hull-${dim}d`, rest.class]}
  {style}
  data-has-selection={selected_entry !== null}
  data-has-hover={selection.hover_data !== null}
  data-is-dragging={interactions.is_dragging}
  {...camera_attrs}
  bind:this={wrapper}
  role="application"
  tabindex="-1"
  {...selection.root_attachments}
  {@attach wheel_gate}
  aria-label="{dim === 3 ? `Ternary` : `Quaternary`} convex hull visualization"
>
  {@render children?.({ model: hull_data.model, highlighted_entries, selected_entry })}
  <canvas
    bind:this={canvas}
    tabindex="0"
    aria-label={html_to_text(merged_controls.title ?? ``) ||
      hull_data.phase_stats?.chemical_system ||
      `${dim}D Convex Hull`}
    {...interactions.canvas_handlers}
  ></canvas>
  <canvas bind:this={overlay_canvas} class="pulse-overlay" aria-hidden="true"></canvas>

  {#snippet color_bar(title: string, bar_scale: ColorScaleConfig, side: `left` | `right`)}
    <ColorBar
      {title}
      color_scale={bar_scale}
      wrapper_style="position: absolute; bottom: 1em; {side}: 1em; width: min(200px, 50cqw - 2.5em);"
      bar_style="height: 12px;"
      title_style="margin-bottom: 4px;"
    />
  {/snippet}
  {#if color_mode === `energy` && plot_entries.some((entry) => !entry.color)}
    {@const { color_scale: hull_dist_scale } = resolve_color_scale(
      color_scale,
      hull_distance_range(plot_entries),
    )}
    {@render color_bar(`Energy above hull (eV/atom)`, hull_dist_scale, `left`)}
  {/if}
  {#if plot_entries.length > 0 && show_hull_faces && hull_facets.length > 0 && (hull_face_color_mode === `uniform` || hull_face_color_mode === `formation_energy`)}
    {@render color_bar(`Formation energy (eV/atom)`, e_form_color_scale, `right`)}
  {/if}

  {@render chrome(interactions)}

  <!-- Orientation gizmo (configurable placement, default top-right) -->
  {#if gizmo && gizmo_cam_state && webgpu_available()}
    <div
      class={[`gizmo-wrapper`, controls_config.class]}
      data-placement={gizmo_placement}
      data-export-exclude
    >
      <Canvas createRenderer={create_renderer} shadows={false}>
        <T.PerspectiveCamera
          makeDefault
          bind:ref={gizmo_cam_ref}
          position={gizmo_cam_state.position}
          up={gizmo_cam_state.up}
          fov={50}
        >
          <extras.OrbitControls
            bind:ref={gizmo_orbit_ref}
            enableRotate={false}
            enableZoom={false}
            enablePan={false}
          >
            <!-- the wrapper's hover-visible class already hides it off hover -->
            <Gizmo
              {...gizmo_props}
              visible={gizmo_props.visible !== false}
              placement="fill"
              on_start={() => (gizmo_active = true)}
              on_change={sync_gizmo_to_camera}
              on_end={() => {
                sync_gizmo_to_camera()
                gizmo_active = false
              }}
            />
          </extras.OrbitControls>
        </T.PerspectiveCamera>
      </Canvas>
    </div>
  {/if}
</div>

<style>
  .convex-hull-canvas {
    position: relative;
    container-type: size; /* enable cqh/cqw for responsive sizing */
    width: 100%;
    height: var(--hull-height, auto);
    /* the height when neither caller nor parent sets one (see Trajectory.svelte) */
    contain-intrinsic-height: var(--hull-intrinsic-height, 500px);
    min-height: 0;
    background: var(--scene-bg);
    border-radius: var(--scene-border-radius);
    /* one cell for every child: overlays count from the content box (see Structure.svelte) */
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    > :global(*) {
      grid-area: 1 / 1 / 2 / 2;
    }
  }
  .convex-hull-canvas:fullscreen {
    border-radius: 0;
    overflow: hidden;
  }
  .convex-hull-canvas:global(.dragover) {
    outline: var(--hull-dragover-border, var(--dragover-border));
    outline-offset: -1px;
    background-color: var(--hull-dragover-bg, var(--dragover-bg));
  }
  canvas {
    width: 100%;
    height: 100%;
    cursor: grab;
  }
  canvas:active {
    cursor: grabbing;
  }
  canvas.pulse-overlay {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .gizmo-wrapper {
    position: absolute;
    width: clamp(80px, 18cqmin, 110px);
    height: clamp(80px, 18cqmin, 110px);
    pointer-events: auto;
    transition: opacity 0.2s ease-in-out;
  }
  .gizmo-wrapper[data-placement^='top'] {
    top: 1.8em;
  }
  .gizmo-wrapper[data-placement^='bottom'] {
    bottom: 2.5em;
  }
  .gizmo-wrapper[data-placement$='right'] {
    right: 1ex;
  }
  .gizmo-wrapper[data-placement$='left'] {
    left: 1ex;
  }
  @media (hover: hover) {
    .convex-hull-canvas:not(:hover, :focus-within) > .gizmo-wrapper.hover-visible {
      opacity: 0;
      pointer-events: none;
    }
  }
</style>
