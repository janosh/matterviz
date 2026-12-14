<script lang="ts">
  // PlotTooltip pinned to a 3D `position` (local to its parent), flipped and clamped inside
  // the box that would clip it, clear of the hovered object's disk (`anchor_radius`)
  import type { Vec3 } from '#lib/math.ts'
  import PlotTooltip from '#lib/plot/core/components/PlotTooltip.svelte'
  import { clip_bounds, OVERLAY_LAYER_STYLE } from '#lib/plot/core/decorations/tooltip.ts'
  import type { Rect } from '#lib/plot/core/layout.ts'
  import { T, useTask, useThrelte } from '@threlte/core'
  import { type ComponentProps, type Snippet, untrack } from 'svelte'
  import { Group, Vector3 } from 'three/webgpu'

  let {
    position,
    anchor_radius = 0,
    portal,
    children,
    ...rest
  }: Omit<ComponentProps<typeof PlotTooltip>, `x` | `y` | `children`> & {
    position: Vec3
    anchor_radius?: number // scene-space radius of the hovered object, kept clear on screen
    // Positioned element the tooltip is placed in, by default the Canvas host's parent
    // (threlte's Canvas clips its overflow), so the tooltip stays inside the box clipping
    // that parent
    portal?: HTMLElement
    children: Snippet
  } = $props()

  const { camera, size, dom, renderStage } = useThrelte()
  const host = $derived(portal ?? dom.parentElement)

  type Screen = { x: number; y: number; radius: number } // in the canvas's coordinates
  let screen = $state<Screen | null>(null)
  // The tooltip sits in a layer of the host, whose corner need not be the canvas's (a host
  // with a border or padding): the canvas's corner and the clip box in the layer's coordinates
  let layer: HTMLElement | undefined
  let canvas_origin = $state({ x: 0, y: 0 })
  let bounds = $state<Rect | undefined>()

  const anchor = new Group()
  const [center, edge] = [new Vector3(), new Vector3()]
  function project(): void {
    const cam = camera.current
    if (!cam || !host) return
    anchor.updateWorldMatrix(true, false)
    center.setFromMatrixPosition(anchor.matrixWorld)
    // a point anchor_radius along the camera's up axis gives the disk's on-screen radius
    const radius = anchor_radius * anchor.matrixWorld.getMaxScaleOnAxis()
    edge.setFromMatrixColumn(cam.matrixWorld, 1).normalize().multiplyScalar(radius).add(center)
    center.project(cam)
    edge.project(cam)
    // outside the clip volume, including behind the camera
    if (Math.abs(center.z) > 1) {
      screen = null
      return
    }
    const { width, height } = size.current
    const next = {
      x: ((center.x + 1) * width) / 2,
      y: ((1 - center.y) * height) / 2,
      radius: Math.hypot(
        ((edge.x - center.x) * width) / 2,
        ((edge.y - center.y) * height) / 2,
      ),
    }
    // skip sub-pixel changes: each write re-places the tooltip
    const same = (key: keyof Screen) => screen && Math.abs(next[key] - screen[key]) < 0.5
    if (same(`x`) && same(`y`) && same(`radius`)) return
    screen = next
  }
  // follow camera motion on rendered frames, like threlte's <HTML>
  useTask(project, { stage: renderStage, autoInvalidate: false })
  // and place at once when the anchor or viewport changes without a frame
  $effect(() => {
    anchor.position.set(...position)
    void [anchor_radius, host, $size]
    untrack(project)
  })

  // Measured once shown (hosts may lift their clip only then), not per anchor move since it
  // forces layout; a scroll or window resize moves the clip box, so it re-measures then.
  // portal_to_host measures again once the tooltip is in the host: a clip lifted by a CSS
  // :has([role='tooltip']) rule only applies then, and this effect may run first.
  const tooltip_shown = $derived(screen !== null)
  const measure = () => {
    if (!layer) return
    bounds = clip_bounds(layer)
    const [canvas, frame] = [dom.getBoundingClientRect(), layer.getBoundingClientRect()]
    canvas_origin = { x: canvas.left - frame.left, y: canvas.top - frame.top }
  }
  $effect(() => {
    void $size
    if (!tooltip_shown || !host) return
    measure()
    const options = { capture: true, passive: true }
    globalThis.addEventListener(`scroll`, measure, options)
    globalThis.addEventListener(`resize`, measure, options)
    return () => {
      globalThis.removeEventListener(`scroll`, measure, options)
      globalThis.removeEventListener(`resize`, measure, options)
    }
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

<T is={anchor} />

{#if screen}
  {@const { radius } = screen}
  {@const [x, y] = [screen.x + canvas_origin.x, screen.y + canvas_origin.y]}
  <!-- PlotTooltip renders in place, which inside threlte's Canvas is the <canvas> element, so
  a layer carries it to the host -->
  <div {@attach portal_to_host} class="overlay-layer" style={OVERLAY_LAYER_STYLE}>
    <PlotTooltip
      {x}
      {y}
      role="tooltip"
      avoid_cursor={false}
      offset={{ x: radius + 4, y: 4 }}
      exclusion_rects={[
        { x: x - radius, y: y - radius, width: 2 * radius, height: 2 * radius },
      ]}
      constrain_to={bounds}
      {...rest}
    >
      {@render children()}
    </PlotTooltip>
  </div>
{/if}
