<script lang="ts">
  // A band structure's k-path in a reciprocal-space scene (Brillouin zone, Fermi surface) with
  // symmetry-point labels, hovered k-point and tinted hovered/highlighted segments. Hovering the
  // path or a label reports the nearer q-point and the pointer position (on_kpath_hover), so a
  // band plot beside it can mark it.
  import { HIGHLIGHT } from '#lib/colors/index.ts'
  import type { Vec2, Vec3 } from '#lib/math.ts'
  import * as math from '#lib/math.ts'
  import { dispose_on_change, radial_segments } from '#lib/scene/geometry.svelte.ts'
  import { SceneLabel } from '#lib/scene/index.ts'
  import type {
    ThreltePointerEvent,
    TouchHoverProps,
    HoverHandlers,
  } from '#lib/scene/index.ts'
  import { write_bond_transform } from '#lib/structure/bond-rendering.ts'
  import { T, useThrelte } from '@threlte/core'
  import {
    Color,
    CylinderGeometry,
    InstancedMesh,
    Matrix4,
    MeshBasicMaterial,
    MeshStandardMaterial,
    SphereGeometry,
  } from 'three/webgpu'
  import type { KPathData, KPathHover } from './types.ts'
  import type { Attachment } from 'svelte/attachments'
  import { on } from 'svelte/events'
  import {
    bz_mark_sizes,
    k_path_segments,
    k_path_sym_points,
    KPATH_COLORS,
  } from './geometry.ts'

  let {
    path,
    hovered_k_point = null,
    highlighted_k_points = [],
    k_markers = [],
    hovered_qpoint_index = null,
    highlighted_qpoint_range = null,
    on_kpath_hover,
    on_kpath_click,
    touch_hover,
    size,
  }: {
    path: KPathData
    hovered_k_point?: Vec3 | null
    highlighted_k_points?: Vec3[]
    // small dots on the path, e.g. where it pierces a Fermi surface (ElectronicStructure)
    k_markers?: { position: Vec3; color: string }[]
    hovered_qpoint_index?: number | null
    highlighted_qpoint_range?: Vec2 | null
    on_kpath_hover?: (hover: KPathHover | null) => void // null on leave
    // a click on the path or a symmetry label, with the q-point it hit (e.g. to select it)
    on_kpath_click?: (qpoint_index: number) => void
    // the host scene's scene_interactivity().touch_hover, so a tap on the path shows its tooltip
    touch_hover: (handlers: HoverHandlers) => TouchHoverProps
    size: number // characteristic reciprocal-space size (k_space_size) the marks scale with
  } = $props()

  const { invalidate } = useThrelte()
  // A caller spreading a fresh props object per hover re-runs every prop read: this stops it
  // before the meshes rebuild (which clears that hover)
  const stable_path = $derived(path)
  const mark_sizes = $derived(bz_mark_sizes(size, 0)) // no zone edges here: their width never rebuilds the path
  // Same k-point, with a tolerance scaled to the zone: positions come from the same fold but
  // may be recomputed by the caller
  const same_point = (point_a: Vec3, point_b: Vec3) =>
    math.euclidean_dist(point_a, point_b) < 1e-6 * size
  const sym_points = $derived(k_path_sym_points(stable_path, 1e-6 * size))

  // One instanced mesh for all segments plus a wider invisible one for hover, instead of two
  // meshes per segment: band paths run to hundreds of segments.
  const k_path_segs = $derived(k_path_segments(stable_path))
  const segments = $derived(radial_segments(k_path_segs.length))
  const kpath_geometry = $derived(new CylinderGeometry(1, 1, 1, segments))
  dispose_on_change(() => [kpath_geometry])
  const kpath_material = new MeshStandardMaterial() // white, tinted per instance
  // Keep the wider, invisible hover target cheap to raycast regardless of drawing detail.
  const kpath_proxy_geometry = new CylinderGeometry(1, 1, 1, 8)
  const kpath_proxy_material = new MeshStandardMaterial({ visible: false })
  // k_markers: unlit dots drawn over everything (sheets they sit on included), one instance
  // each, so markers that change per hover never compile a material
  const marker_geometry = new SphereGeometry(1, 32, 32)
  const marker_material = new MeshBasicMaterial({ depthTest: false, transparent: true })
  const tint = new Color() // setColorAt copies it
  const transform = new Matrix4()
  $effect(() => () => {
    kpath_proxy_geometry.dispose()
    kpath_material.dispose()
    kpath_proxy_material.dispose()
    marker_geometry.dispose()
    marker_material.dispose()
  })
  // The instanced meshes outlive a new path or marker set (each frame of a sweep moves both):
  // three's WebGPU renderer names a mesh's instance buffer in its shaders, so every new mesh
  // compiled new ones. Each is replaced only to grow, and draws its first `count` instances.
  const grown = (sizes: { max: number }, count: number) =>
    (sizes.max = Math.max(sizes.max, count))
  const [kpath_sizes, marker_sizes] = [{ max: 0 }, { max: 0 }]
  const kpath_capacity = $derived(grown(kpath_sizes, k_path_segs.length))
  const marker_capacity = $derived(grown(marker_sizes, k_markers.length))
  const kpath_meshes = $derived.by(() => {
    const line = new InstancedMesh(kpath_proxy_geometry, kpath_material, kpath_capacity)
    const proxy = new InstancedMesh(kpath_proxy_geometry, kpath_proxy_material, kpath_capacity)
    line.raycast = () => undefined
    // path hovers win over the zone or Fermi sheets the path is drawn through (see front_hit)
    proxy.userData.pick_rank = 2 // above the IBZ wedge (1)
    for (const mesh of [line, proxy]) mesh.frustumCulled = false
    return { line, proxy }
  })
  $effect.pre(() => {
    const { line, proxy } = kpath_meshes
    // Swapping just the surface keeps the instance buffers when a shorter path gains detail.
    line.geometry = kpath_geometry
    const { kpath: radius, kpath_hover } = mark_sizes
    for (const [instance_idx, { from, to }] of k_path_segs.entries()) {
      write_bond_transform(line.instanceMatrix.array, instance_idx, from, to, radius)
      write_bond_transform(proxy.instanceMatrix.array, instance_idx, from, to, kpath_hover)
    }
    for (const mesh of [line, proxy]) {
      mesh.count = k_path_segs.length
      mesh.instanceMatrix.needsUpdate = true
      mesh.boundingSphere = null // raycasts refit it to the moved instances
    }
    invalidate()
  })
  const marker_mesh = $derived.by(() => {
    const mesh = new InstancedMesh(marker_geometry, marker_material, marker_capacity)
    Object.assign(mesh, { renderOrder: 1000, frustumCulled: false, raycast: () => undefined })
    return mesh
  })
  $effect.pre(() => {
    const mesh = marker_mesh
    const radius = 2 * mark_sizes.kpath
    for (const [idx, { position, color }] of k_markers.entries()) {
      mesh.setMatrixAt(
        idx,
        transform.makeScale(radius, radius, radius).setPosition(...position),
      )
      mesh.setColorAt(idx, tint.set(color))
    }
    mesh.count = k_markers.length
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    invalidate()
  })
  $effect(() => {
    const mesh = marker_mesh
    return () => mesh.dispose()
  })
  // Threlte drops a replaced or unmounted mesh without a pointerleave, so a rebuild or unmount
  // while hovered clears the hover here, or the parent keeps a stale q-point. Null, as the old
  // index may name another k-point on the new path; the next pointer move reports the new one.
  let reported_qpoint: number | null = null
  const report_hover = (qpoint_idx: number, { clientX: x, clientY: y }: PointerEvent) => {
    reported_qpoint = qpoint_idx
    on_kpath_hover?.({ qpoint_index: qpoint_idx, position: { x, y } })
  }
  const report_leave = () => {
    reported_qpoint = null
    on_kpath_hover?.(null)
  }
  $effect(() => {
    const { line, proxy } = kpath_meshes
    return () => {
      line.dispose()
      proxy.dispose()
    }
  })
  $effect(() => {
    void k_path_segs
    return () => {
      if (reported_qpoint !== null) report_leave()
    }
  })
  // tint the (up to two) segments touching the hovered q-point, then the highlighted stretch
  // (e.g. the hovered path branch Γ→X)
  $effect(() => {
    const { line } = kpath_meshes
    const [hovered, range] = [hovered_qpoint_index, highlighted_qpoint_range]
    for (const [instance_idx, { idx }] of k_path_segs.entries()) {
      const is_hovered = hovered !== null && (idx === hovered || idx === hovered - 1)
      const in_stretch = range !== null && idx >= range[0] && idx < range[1]
      const color = is_hovered ? `hover` : in_stretch ? `range` : `base`
      line.setColorAt(instance_idx, tint.set(KPATH_COLORS[color]))
    }
    if (line.instanceColor) line.instanceColor.needsUpdate = true
    invalidate()
  })

  // Label chips are portaled into the canvas wrapper, so their pointer events stop at the chip:
  // past it, orbit controls would retarget the click and threlte would raycast chip-relative
  // offsetX/Y. Direct listeners, since Svelte's delegated ones run only after the wrapper.
  const label_events =
    (qpoint_idx: number): Attachment<HTMLElement> =>
    (node) => {
      const stop = (event: Event) => event.stopPropagation()
      const offs = [
        on(node, `pointerdown`, stop),
        on(node, `pointermove`, stop),
        on(node, `click`, (event) => {
          stop(event)
          on_kpath_click?.(qpoint_idx)
        }),
      ]
      return () => offs.forEach((off) => off())
    }
  // the q-point index of the pointed-at segment's nearer endpoint
  const nearer_qpoint = ({ point, instanceId }: ThreltePointerEvent): number | null => {
    const segment = k_path_segs[instanceId ?? -1]
    if (!segment) return null
    const { idx, from, to } = segment
    const cursor: Vec3 = [point.x, point.y, point.z]
    return math.euclidean_dist(cursor, from) <= math.euclidean_dist(cursor, to) ? idx : idx + 1
  }
  function handle_kpath_hover(event: ThreltePointerEvent): void {
    const qpoint_idx = nearer_qpoint(event)
    if (qpoint_idx !== null) report_hover(qpoint_idx, event.nativeEvent)
  }
  function handle_kpath_click(event: ThreltePointerEvent): void {
    const qpoint_idx = nearer_qpoint(event)
    if (qpoint_idx !== null) on_kpath_click?.(qpoint_idx)
  }
</script>

{#if k_path_segs.length}
  <T is={kpath_meshes.line} dispose={false} />
  <T
    is={kpath_meshes.proxy}
    dispose={false}
    {...touch_hover({
      onpointermove: handle_kpath_hover,
      onpointerleave: report_leave,
      onclick: handle_kpath_click,
    })}
  />
{/if}

<!-- Symmetry point spheres + labels, one per distinct labeled k-point -->
{#each sym_points as { position, labels, qpoint_idx } (qpoint_idx)}
  <!-- Label chips are HTML over the canvas and cover their sphere, so a highlighted point
  tints its chip, and hovering one reports its q-point like hovering the path there; a click
  reports it to on_kpath_click. Otherwise light, so as not to blot out the surface behind,
  with a text shadow for legibility. -->
  {const highlighted = $derived(
    highlighted_k_points.some((point) => same_point(point, position)),
  )}
  <T.Mesh {position}>
    <T.SphereGeometry args={[mark_sizes.sym_point, 32, 32]} />
    <T.MeshStandardMaterial color={KPATH_COLORS.base} metalness={0.3} roughness={0.7} />
  </T.Mesh>
  <SceneLabel interactive center position={position.map((coord) => coord * 1.1) as Vec3}>
    <span
      role="presentation"
      class="sym-label"
      style:background={highlighted ? HIGHLIGHT.pin : `rgba(0, 0, 0, 0.15)`}
      style:font-weight={highlighted ? `bold` : null}
      style="padding: 0 3px; border-radius: 2px; color: white; text-shadow: 0 0 2px rgba(0, 0, 0, 0.8)"
      onpointerenter={(event) => report_hover(qpoint_idx, event)}
      onpointerleave={report_leave}
      {@attach label_events(qpoint_idx)}
    >
      {labels.join(` | `)}
    </span>
  </SceneLabel>
{/each}

{#if k_markers.length}<T is={marker_mesh} dispose={false} />{/if}

<!-- Hovered k-point highlight -->
{#if hovered_k_point}
  <T.Mesh position={hovered_k_point}>
    <T.SphereGeometry args={[mark_sizes.hovered_point, 32, 32]} />
    <T.MeshStandardMaterial
      color={HIGHLIGHT.pin}
      emissive={HIGHLIGHT.pin}
      emissiveIntensity={1.2}
    />
  </T.Mesh>
{/if}
