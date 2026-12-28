<script lang="ts">
  // Everything the 3D chemical potential diagram draws inside its <Canvas>.
  import { format_num } from 'svelte-widgets/format'
  import type { FormulaLabelSegment } from '#lib/composition/formula-markup.ts'
  import { type Vec2, type Vec3, array_extent } from '#lib/math.ts'
  import type {
    AxisConfig3D,
    CameraProjection3D,
    DisplayConfig3D,
  } from '#lib/plot/core/types.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import type { ThreltePointerEvent } from '#lib/scene/index.ts'
  import {
    bind_renderer,
    build_orbit_props,
    dispose_on_change,
    faces_centroid,
    fat_lines,
    HoverHighlight,
    scene_interactivity,
    scene_key_walk,
    scene_pointer,
    line_geometry,
    positions_geometry,
    SceneCamera,
    SceneLabel,
    SceneLights,
  } from '#lib/scene/index.ts'
  import { T } from '@threlte/core'
  import { scaleLinear } from 'd3-scale'
  import { untrack } from 'svelte'
  import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
  import { type BufferGeometry, DoubleSide } from 'three/webgpu'
  import { swizzle_to_render, type VisibleDomainLabel } from './compute.ts'
  import type { ChemPotHoverInfo3D } from './types.ts'

  type OverlayGeometry = { geometry: BufferGeometry; color: string }
  type BacksideIndices = [0 | 1, 0 | 1, 0 | 1]
  type RenderDomain = { formula: string; points_3d: number[][] }
  type HoverMesh = { formula: string; info: ChemPotHoverInfo3D }
  type DomainLabel = VisibleDomainLabel & { segments: FormulaLabelSegment[] }
  const axis_indices = [0, 1, 2] as const

  let {
    render_domains,
    render_axis_scale,
    plot_elements,
    formal_chempots,
    x_axis,
    y_axis,
    z_axis,
    display,
    data_center,
    data_extent,
    camera_position,
    camera_target,
    camera_projection,
    orthographic_zoom,
    auto_rotate,
    orbit_controls = $bindable(undefined),
    hull_geometry,
    hull_opacity,
    edge_geometry,
    hover_meshes,
    face_owners,
    on_domain_hover,
    on_domain_press,
    on_domain_leave,
    on_camera_start,
    highlight,
    formula_meshes,
    formula_edges,
    domain_labels,
    label_scale,
  }: {
    render_domains: RenderDomain[]
    render_axis_scale: Vec3
    plot_elements: string[]
    formal_chempots: boolean
    x_axis: AxisConfig3D
    y_axis: AxisConfig3D
    z_axis: AxisConfig3D
    display: DisplayConfig3D
    // Mean of the domain points in RENDERED xyz, not data order: the parent averages
    // to_render_xyz output, so it is already swizzled and axis-scaled. Compare camera
    // coordinates against it directly (cam.z vs data_center[2]), never by data axis.
    data_center: Vec3
    data_extent: number
    camera_position: Vec3
    camera_target: Vec3
    camera_projection: CameraProjection3D
    orthographic_zoom: number
    auto_rotate: number
    orbit_controls?: OrbitControls
    hull_geometry: BufferGeometry | null
    hull_opacity: number
    edge_geometry: BufferGeometry
    // hoverable domains, and the owning domain of each hull triangle (by face index)
    hover_meshes: HoverMesh[]
    face_owners: string[]
    on_domain_hover: (mesh: HoverMesh, event: ThreltePointerEvent) => void
    on_domain_press: (mesh: HoverMesh, event: ThreltePointerEvent) => void
    on_domain_leave: (mesh: HoverMesh) => void
    // fires when OrbitControls starts a gesture (drag or wheel zoom)
    on_camera_start: () => void
    // The highlighted domain in its drawn colour: the hull triangles it owns, else (buried
    // inside a projected envelope) its crease edges
    highlight: {
      formula: string
      color: string
      faces?: number[]
      edges?: BufferGeometry
    } | null
    formula_meshes: OverlayGeometry[]
    formula_edges: OverlayGeometry[]
    domain_labels: DomainLabel[]
    label_scale: number
  } = $props()

  bind_renderer() // lets the PNG export re-render the frame

  // The tooltip names the domain in front, not the farthest one the pick ray passes through
  const { set_camera_is_moving } = scene_interactivity()
  const pointer_of = (event: unknown) => event as ThreltePointerEvent

  const swiz = $derived(swizzle_to_render(render_axis_scale))

  // Select the range endpoint farthest from the camera for each data axis.
  let backside_indices = $state<BacksideIndices>([0, 0, 0])

  // Axis range controls are in swizzled axis order:
  // x-axis control -> data axis 1, y-axis control -> data axis 2, z-axis control -> data axis 0
  const data_bbox = $derived.by(() => {
    const points = render_domains.flatMap((domain) => domain.points_3d)
    const extents = axis_indices.map((axis_idx): Vec2 => {
      const [lower, upper] = points.length
        ? array_extent(points.map((point) => point[axis_idx]))
        : [0, 1]
      const [range_min, range_max] = [z_axis, x_axis, y_axis][axis_idx].range ?? []
      return [range_min ?? lower, range_max ?? upper]
    })
    return { mins: extents.map(([lower]) => lower), maxs: extents.map(([, upper]) => upper) }
  })

  const gen_ticks = (min_val: number, max_val: number): number[] =>
    !isFinite(min_val) || !isFinite(max_val) || min_val === max_val
      ? [min_val]
      : scaleLinear().domain([min_val, max_val]).nice().ticks(5)

  const data_ticks = $derived(
    axis_indices.map((axis_idx) =>
      gen_ticks(data_bbox.mins[axis_idx], data_bbox.maxs[axis_idx]),
    ),
  )

  // Niced ranges (from ticks) padded so the grid extends beyond the diagram.
  // For horizontal axes (0,1): pad both sides.
  // For vertical axis (2): use actual data range and round min down to an integer.
  const niced_range = $derived(
    axis_indices.map((axis): Vec2 => {
      const ticks = data_ticks[axis]
      const lower = ticks[0]
      const upper = ticks.at(-1) ?? lower
      const step = ticks.length > 1 ? ticks[1] - ticks[0] : 1
      return axis === 2 ? [Math.floor(data_bbox.mins[2]), upper] : [lower - step, upper + step]
    }),
  )
  const back = $derived(
    niced_range.map((range, axis_idx) => range[backside_indices[axis_idx]]),
  )
  // Outward offset signs for tick/label placement (away from the bounding box).
  const out_x = $derived(backside_indices[1] === 0 ? -1 : 1)
  const out_y = $derived(backside_indices[2] === 0 ? -1 : 1)

  const axis_colors = [`#e74c3c`, `#2ecc71`, `#3498db`] as const
  const chem_axis_label = (data_axis: number): string =>
    `${formal_chempots ? `\u0394` : ``}\u03BC<sub>${plot_elements[data_axis]}</sub> <span class="axis-unit">(eV)</span>`

  const tick_size = $derived(data_extent * 0.015)
  const tick_label_dist = $derived(data_extent * 0.04)

  // Place axis label just past the outer end of the axis (the end closer to 0).
  // In isometric 3D, the end near 0 projects outward at the front edge of the
  // bounding box, while the negative end projects inward toward the center.
  const axis_label_value = (range: Vec2, distance: number): number => {
    const end = Math.abs(range[0]) <= Math.abs(range[1]) ? range[0] : range[1]
    return end + (end >= (range[0] + range[1]) / 2 ? distance : -distance)
  }

  // Axes, ticks, and labels are placed on the backside (far from camera)
  // matching ScatterPlot3DScene's dynamic backside tracking pattern.
  // Axis labels are indexed by data axis; the render axes they map to are z, x, y.
  const axis_labels = $derived([z_axis.label, x_axis.label, y_axis.label])

  const grid_config = $derived.by(() => {
    const show_axes = display.show_axes
    const show_grid = display.show_grid
    if (!show_axes && !show_grid && !display.show_axis_labels) return []
    // Offsets live in data-axis space and nudge the two axes that aren't being drawn:
    // depth and horizontal ticks stand off along d2, vertical ones along d1.
    const tick_mark_offsets: Vec3[] = [
      [0, 0, out_y * tick_size],
      [0, 0, out_y * tick_size],
      [0, out_x * tick_size, 0],
    ]
    const tick_label_offsets: Vec3[] = [
      [0, out_x * tick_label_dist * 0.5, out_y * tick_label_dist],
      [0, 0, out_y * tick_label_dist],
      [0, out_x * tick_label_dist, 0],
    ]
    // A point at the given values along their axes, the others parked (offset) on the backside
    const point = (values: Record<number, number>, offset: Vec3 = [0, 0, 0]): Vec3 => {
      const [coord_0, coord_1, coord_2] = back.map(
        (coord, idx) => values[idx] ?? coord + offset[idx],
      )
      return swiz(coord_0, coord_1, coord_2)
    }

    return axis_indices.map((axis) => {
      const ticks = data_ticks[axis]
      const range = niced_range[axis]
      const label_offset = tick_label_offsets[axis]
      const others = axis_indices.filter((other) => other !== axis)

      return {
        axis,
        color: axis_colors[axis],
        label: axis_labels[axis] || chem_axis_label(axis),
        line_geom: show_axes
          ? line_geometry(point({ [axis]: range[0] }), point({ [axis]: range[1] }))
          : null,
        // Axis label past the outer end of the axis (near 0, projects outward)
        // The vertical one's sits right above its end tick's label, so it needs more room
        label_pos: point(
          { [axis]: axis_label_value(range, data_extent * (axis === 2 ? 0.07 : 0.02)) },
          label_offset,
        ),
        tick_geoms: show_axes
          ? ticks.map((val) =>
              line_geometry(
                point({ [axis]: val }),
                point({ [axis]: val }, tick_mark_offsets[axis]),
              ),
            )
          : [],
        // One grid line per tick per other axis, sweeping that axis across its full range
        grid_geoms: show_grid
          ? ticks.flatMap((val) =>
              others.map((other) => {
                const [start, end] = niced_range[other].map((bound) =>
                  point({ [axis]: val, [other]: bound }),
                )
                return line_geometry(start, end)
              }),
            )
          : [],
        tick_labels: ticks.map((val) => ({
          pos: point({ [axis]: val }, label_offset),
          text: format_num(val, `.3~g`),
        })),
      }
    })
  })

  dispose_on_change(() =>
    grid_config.flatMap((grid_item) => [
      grid_item.line_geom,
      ...grid_item.tick_geoms,
      ...grid_item.grid_geoms,
    ]),
  )

  const projection_planes = $derived.by(() => {
    const projections = display.projections
    if (!projections) return []
    const [radius_0, radius_1, radius] = niced_range
    const projection_scale = display.projection_scale ?? 0.5
    const [slope_0, slope_1, slope_2] = niced_range.map(
      ([lower, upper]) => (upper - lower) * projection_scale,
    )
    const mid = ([lower, upper]: Vec2) => (lower + upper) / 2
    // Each plane sits at the backside of the one axis it is normal to, centered on the others
    const planes: { key: string; pos: Vec3; rot: Vec3; size: Vec2; color: string }[] = [
      {
        key: `xy`,
        pos: swiz(mid(radius_0), mid(radius_1), back[2]),
        rot: [-Math.PI / 2, 0, 0],
        size: [slope_1, slope_0],
        color: `#5dade2`,
      },
      {
        key: `xz`,
        pos: swiz(mid(radius_0), back[1], mid(radius)),
        rot: [0, Math.PI / 2, 0],
        size: [slope_0, slope_2],
        color: `#58d68d`,
      },
      {
        key: `yz`,
        pos: swiz(back[0], mid(radius_1), mid(radius)),
        rot: [0, 0, 0],
        size: [slope_1, slope_2],
        color: `#f5b041`,
      },
    ]
    return planes.filter((plane) => projections[plane.key as keyof typeof projections])
  })

  // The box's 12 edges join the corners differing in one axis (corner bit `axis` picks the
  // lower or upper end of that axis' range)
  const bounding_box_geometry = $derived.by(() => {
    if (!display.show_bounding_box) return null
    const corner = (bits: number): Vec3 =>
      swiz(...(niced_range.map((range, axis) => range[(bits >> axis) & 1]) as Vec3))
    return positions_geometry(
      [0, 1, 2, 3, 4, 5, 6, 7].flatMap((bits) =>
        axis_indices.flatMap((axis) =>
          bits & (1 << axis) ? [] : [...corner(bits), ...corner(bits | (1 << axis))],
        ),
      ),
    )
  })

  dispose_on_change(() => [bounding_box_geometry])

  // Update backside positions when camera crosses axis planes.
  // Only updates when sign changes to avoid triggering geometry recreation every frame.
  function update_backside_indices(center: Vec3): void {
    const cam = orbit_controls?.object?.position
    if (!cam) return
    // swiz: data[0]→Z, data[1]→X, data[2]→Y
    const next_indices: BacksideIndices = [
      cam.z > center[2] ? 0 : 1,
      cam.x > center[0] ? 0 : 1,
      cam.y > center[1] ? 0 : 1,
    ]
    if (backside_indices.some((endpoint, axis_idx) => endpoint !== next_indices[axis_idx])) {
      backside_indices = next_indices
    }
  }

  $effect(() => {
    const controls = orbit_controls
    const center = data_center
    if (!controls) return
    const update_from_camera = () => update_backside_indices(center)
    controls.addEventListener(`change`, update_from_camera)
    untrack(update_from_camera)
    return () => controls.removeEventListener(`change`, update_from_camera)
  })

  // OrbitControls' own default sensitivities in both projections: build_orbit_props doubles the
  // orthographic wheel speed for the structure-viewer family, whose zoom_speed setting defaults
  // to half of one; undo that here so the diagram keeps the feel it was tuned with.
  const orbit_props = $derived(
    build_orbit_props({
      camera_projection,
      target: camera_target,
      rotate_speed: 1,
      zoom_speed: camera_projection === `orthographic` ? 0.5 : 1,
      zoom_to_cursor: false,
      pan_speed: 1,
      min_zoom: 0,
      max_zoom: Number.POSITIVE_INFINITY,
      auto_rotate,
      rotation_damping: 0,
      // No domain hover while orbiting: the tooltip popping between domains under the cursor
      // reads as flicker. A wheel zoom moves no pointer (no pointerleave), so the parent drops an
      // unpinned tooltip itself. Flagged on the first camera change, so presses still pin
      set_camera_is_moving,
      on_start_extra: on_camera_start,
    }),
  )

  // The drawn hull is the pick target: the face under the pointer names its domain, so a hover
  // always reports exactly the face shown (front_hit already keeps only the nearest face)
  const meshes_by_formula = $derived(new Map(hover_meshes.map((mesh) => [mesh.formula, mesh])))
  const face_mesh = ({ faceIndex }: ThreltePointerEvent): HoverMesh | undefined =>
    faceIndex == null ? undefined : meshes_by_formula.get(face_owners[faceIndex])
  // every face has an owner, so a move only ever re-targets; leave tracks the last one
  let hovered_mesh: HoverMesh | undefined
  function hull_move(event: unknown): void {
    hovered_mesh = face_mesh(pointer_of(event))
    if (hovered_mesh) on_domain_hover(hovered_mesh, pointer_of(event))
  }
  function hull_leave(): void {
    if (hovered_mesh) on_domain_leave(hovered_mesh)
    hovered_mesh = undefined
  }

  // The viewer root walks the drawn domains in legend order, pointing at the centroid of the
  // hull faces each owns; Enter pins like a click
  const pointer_at = scene_pointer()
  const domain_event = ({ formula }: HoverMesh): ThreltePointerEvent | null => {
    if (!hull_geometry) return null
    const faces = face_owners.flatMap((owner, face_idx) =>
      owner === formula ? [face_idx] : [],
    )
    return pointer_at(faces_centroid(hull_geometry, faces))
  }
  scene_key_walk({
    targets: () => hover_meshes,
    hover: (mesh) => {
      const event = domain_event(mesh)
      if (event) on_domain_hover(mesh, event)
    },
    leave: (mesh) => on_domain_leave(mesh),
    click: (mesh) => {
      const event = domain_event(mesh)
      if (event) on_domain_press(mesh, event)
    },
    label: ({ formula }) => formula,
  })

  // Overlay outlines at a fixed screen width; the source geometries belong to the caller, only
  // the line copies made here are disposed
  const overlay_lines = $derived(
    formula_edges.map(({ geometry, color }) =>
      fat_lines(geometry.getAttribute(`position`).array, color),
    ),
  )
  dispose_on_change(() => overlay_lines.flatMap((line) => [line.geometry, line.material]))
</script>

<!-- Orthographic (pymatgen's projection style) by default; the near plane clips in front of the
     camera, unlike the shared default that sits behind it -->
<SceneCamera
  {camera_projection}
  position={camera_position}
  fov={50}
  zoom={orthographic_zoom}
  near={0.1}
  ortho_near={0.1}
  far={data_extent * 10}
  {orbit_props}
  bind:orbit_controls />

<SceneLights ambient={0.8} directional={0.5} key_position={[1, 1, 1]} />

<!-- A new geometry (entries or colors changed) swaps into the same mesh and material: threlte
assigns the prop and invalidates the frame, and the diagram disposes the old one. Remounting
them instead would rebuild the render pipeline on every update. -->
{#if hull_geometry}
  <T.Mesh
    geometry={hull_geometry}
    onpointermove={hull_move}
    onpointerdown={(event: unknown) => {
      const press = pointer_of(event)
      const mesh = press.nativeEvent.button === 0 ? face_mesh(press) : undefined
      if (mesh) on_domain_press(mesh, press)
    }}
    onpointerleave={hull_leave}>
    <T.MeshBasicMaterial
      vertexColors
      transparent
      opacity={hull_opacity}
      side={DoubleSide}
      polygonOffset
      polygonOffsetFactor={1}
      polygonOffsetUnits={1} />
  </T.Mesh>
{/if}

<T.LineSegments geometry={edge_geometry}>
  <T.LineBasicMaterial color={0x333333} linewidth={1} />
</T.LineSegments>

{#if highlight}
  <HoverHighlight
    geometry={highlight.faces ? hull_geometry : null}
    faces={highlight.faces}
    color={highlight.color}
    edges={highlight.edges} />
{/if}

{#each overlay_lines as line (line.id)}
  <T is={line} />
{/each}

{#each formula_meshes as { geometry, color }, mesh_idx (mesh_idx)}
  <T.Mesh {geometry}>
    <T.MeshBasicMaterial
      {color}
      transparent
      opacity={0.13}
      side={DoubleSide}
      depthWrite={false} />
  </T.Mesh>
{/each}

{#each projection_planes as plane (plane.key)}
  <T.Mesh position={plane.pos} rotation={plane.rot}>
    <T.PlaneGeometry args={plane.size} />
    <T.MeshBasicMaterial
      color={plane.color}
      opacity={display.projection_opacity ?? 0.15}
      transparent
      side={DoubleSide}
      depthWrite={false} />
  </T.Mesh>
{/each}

{#if bounding_box_geometry}
  <T.LineSegments geometry={bounding_box_geometry}>
    <T.LineBasicMaterial color="#666" opacity={0.6} transparent />
  </T.LineSegments>
{/if}

{#each grid_config as grid_item (grid_item.axis)}
  {#if grid_item.line_geom}
    <T.Line geometry={grid_item.line_geom}>
      <T.LineBasicMaterial color={grid_item.color} linewidth={2} />
    </T.Line>
    {#each grid_item.tick_geoms as tick_geom, tdx (tdx)}
      <T.Line geometry={tick_geom}>
        <T.LineBasicMaterial color={grid_item.color} />
      </T.Line>
    {/each}
  {/if}
  {#each grid_item.grid_geoms as grid_geom, gdx (gdx)}
    <T.Line geometry={grid_geom}>
      <T.LineBasicMaterial color="#888" opacity={0.3} transparent />
    </T.Line>
  {/each}
  {#if display.show_axis_labels}
    {#each grid_item.tick_labels as tick, tick_idx (tick_idx)}
      <SceneLabel position={tick.pos} center z_range={[1, 0]}>
        <span class="tick-label axis-tick-label">{tick.text}</span>
      </SceneLabel>
    {/each}
    <SceneLabel position={grid_item.label_pos} center z_range={[1, 0]}>
      <span class="axis-label" style:--axis-color={grid_item.color}>
        {@html sanitize_label(grid_item.label)}
      </span>
    </SceneLabel>
  {/if}
{/each}

{#each domain_labels as domain (domain.formula)}
  <SceneLabel position={domain.position} center z_range={[5, 5]}>
    <span
      class="domain-label"
      style:font-size="{(domain.label_font_size * label_scale).toFixed(1)}px">
      {#each domain.segments as segment}
        <span class={{ 'formula-subscript': segment.subscript }}>{segment.text}</span>
      {/each}
    </span>
  </SceneLabel>
{/each}

<style>
  :is(.axis-label, .tick-label) {
    user-select: none;
    white-space: nowrap;
  }
  .axis-label {
    font: bold 13px sans-serif;
    /* the axis line's hue, readable on light and dark */
    color: color-mix(in oklab, var(--axis-color) 30%, var(--text-color, #333));
  }
  .axis-label :global(.axis-unit) {
    font-weight: 300;
  }
  .tick-label {
    font-size: 10px;
    color: var(--text-color, #333);
  }
  .domain-label {
    font-family: sans-serif;
    color: var(--text-color, #333);
    opacity: 0.85;
    white-space: nowrap;
  }
  .formula-subscript {
    font-size: calc(11em / 12);
    vertical-align: -0.28em;
  }
</style>
