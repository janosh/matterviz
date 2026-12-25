<script lang="ts">
  // PlotTooltip pinned to a 3D `position` (local to its parent), flipped and clamped inside
  // the box that would clip it, clear of the hovered object's disk (`anchor_radius`)
  import type { Vec3 } from '#lib/math.ts'
  import PlotTooltip from '#lib/plot/core/components/PlotTooltip.svelte'
  import { clip_bounds, OVERLAY_LAYER_STYLE } from '#lib/plot/core/decorations/tooltip.ts'
  import type { Rect } from '#lib/plot/core/layout.ts'
  import { T, useTask, useThrelte } from '@threlte/core'
  import { type ComponentProps, type Snippet, untrack } from 'svelte'
  import { auto_update_position } from 'svelte-widgets/attachments'
  import { Group, Matrix4, Vector4 } from 'three/webgpu'

  let {
    position,
    anchor_radius = 0,
    avoid_spheres,
    portal,
    children,
    ...rest
  }: Omit<ComponentProps<typeof PlotTooltip>, `x` | `y` | `children`> & {
    position: Vec3
    anchor_radius?: number // scene-space radius of the hovered object, kept clear on screen
    // Visit other spheres in the same local coordinates without copying a whole scene.
    avoid_spheres?: (add: (center: Vec3, radius: number) => void) => void
    // Positioned element the tooltip is placed in, by default the Canvas host's parent
    // (threlte's Canvas clips its overflow), so the tooltip stays inside the box clipping
    // that parent
    portal?: HTMLElement
    children: Snippet
  } = $props()

  const { camera, size, dom, renderStage } = useThrelte()
  const host = $derived(portal ?? dom.parentElement)

  // The tooltip sits in a layer of the host, whose corner need not be the canvas's (a host
  // with a border or padding): the canvas's corner and the clip box in the layer's coordinates
  let layer: HTMLElement | undefined
  let canvas_origin = $state({ x: 0, y: 0 })
  let bounds = $state<Rect | undefined>()

  const frame = new Group()
  const transform = new Matrix4()
  let view = $state.raw<{ matrix: Matrix4; radius_scale: number }>()
  function update_view(): void {
    const cam = camera.current
    if (!cam || !host) return
    frame.updateWorldMatrix(true, false)
    transform
      .multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
      .multiply(frame.matrixWorld)
    const radius_scale =
      frame.matrixWorld.getMaxScaleOnAxis() * cam.projectionMatrix.elements[5]
    // A pulsing highlight can render every frame. Reproject only when the view changes.
    if (view?.radius_scale === radius_scale && view.matrix.equals(transform)) return
    view = { matrix: transform.clone(), radius_scale }
  }
  useTask(update_view, { stage: renderStage, autoInvalidate: false })
  $effect(() => {
    void [host, $size, $camera]
    untrack(update_view)
  })

  const screen = $derived.by(() => {
    if (!view || !host) return null
    const { matrix, radius_scale } = view
    const { width, height } = $size
    const exclusions: Rect[] = []
    const point = new Vector4()
    // Project the sphere's center and its extent along camera up. Perspective divides
    // both by clip w, while orthographic projection leaves w at one.
    function add(center: Vec3, radius: number) {
      point.set(...center, 1).applyMatrix4(matrix)
      if (point.w <= 0 || Math.abs(point.z) > point.w) return
      const extent = Math.abs((radius * radius_scale * height) / (2 * point.w))
      const left = canvas_origin.x + ((point.x / point.w + 1) * width) / 2 - extent
      const top = canvas_origin.y + ((1 - point.y / point.w) * height) / 2 - extent
      const diameter = 2 * extent
      // Ignore offscreen neighbours, including atoms far outside a zoomed-in supercell.
      if (
        exclusions.length &&
        (left + diameter < canvas_origin.x ||
          top + diameter < canvas_origin.y ||
          left > canvas_origin.x + width ||
          top > canvas_origin.y + height)
      )
        return
      exclusions.push({ x: left, y: top, width: diameter, height: diameter })
    }
    add(position, anchor_radius)
    const [anchor] = exclusions
    if (!anchor) return null
    avoid_spheres?.(add)
    const radius = anchor.width / 2
    return { x: anchor.x + radius, y: anchor.y + radius, radius, exclusions }
  })

  // Measured once shown (hosts may lift their clip only then), not per anchor move since it
  // forces layout; a scroll or resize moves the clip box, so it re-measures (once per frame).
  // portal_to_host measures again once the tooltip is in the host: a clip lifted by a CSS
  // :has([role='tooltip']) rule only applies then, and this effect may run first.
  const tooltip_shown = $derived(screen !== null)
  const measure = () => {
    if (!layer) return
    bounds = clip_bounds(layer)
    const [canvas, overlay] = [dom.getBoundingClientRect(), layer.getBoundingClientRect()]
    canvas_origin = { x: canvas.left - overlay.left, y: canvas.top - overlay.top }
  }
  $effect(() => {
    void $size
    if (!tooltip_shown || !host) return
    measure()
    return auto_update_position(null, dom, measure)
  })

  const portal_to_host = (node: HTMLElement) => {
    host?.append(node)
    layer = node
    measure()
    return () => {
      layer = undefined
      node.remove()
    }
  }
</script>

<T is={frame} />

{#if screen}
  {const { x, y, radius, exclusions } = $derived(screen)}
  <!-- PlotTooltip renders in place, which inside threlte's Canvas is the <canvas> element, so
  a layer carries it to the host -->
  <div {@attach portal_to_host} class="overlay-layer" style={OVERLAY_LAYER_STYLE}>
    <PlotTooltip
      {x}
      {y}
      role="tooltip"
      avoid_cursor={false}
      prefer_inside={
        avoid_spheres
          ? { ...canvas_origin, width: $size.width, height: $size.height }
          : undefined
      }
      offset={{ x: radius + 4, y: avoid_spheres ? radius + 4 : 4 }}
      exclusion_rects={exclusions}
      constrain_to={bounds}
      {...rest}>
      {@render children()}
    </PlotTooltip>
  </div>
{/if}
