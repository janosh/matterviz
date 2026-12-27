<script lang="ts">
  // A nucleus as a ball of protons and neutrons, for any threlte scene whose host set up
  // pointer events (scene_interactivity), e.g. in Structure's scene_children snippet.
  import type { Vec3 } from '#lib/math.ts'
  import CanvasTooltip from '#lib/scene/CanvasTooltip.svelte'
  import { brighten_hex } from '#lib/scene/colors.ts'
  import { dispose_on_change } from '#lib/scene/geometry.svelte.ts'
  import type {
    HoverHandlers,
    ThreltePointerEvent,
    TouchHoverProps,
  } from '#lib/scene/index.ts'
  import { SphereInstances } from '#lib/scene/picking.ts'
  import { T, useThrelte } from '@threlte/core'
  import type { Snippet } from 'svelte'
  import { Color, Matrix4, MeshStandardMaterial, SphereGeometry } from 'three/webgpu'
  import {
    type Nucleon,
    NUCLEON_COLORS,
    NUCLEON_RADIUS,
    type NucleonKind,
    pack_nucleons,
  } from './nucleons.ts'

  let {
    protons,
    neutrons,
    position = [0, 0, 0],
    scale = 1,
    colors = {},
    see_through = false,
    hovered_idx = $bindable(null),
    on_click,
    touch_hover = (handlers) => ({ ...handlers, onpointermissed: () => {} }),
    tooltip,
  }: {
    protons: number
    neutrons: number
    position?: Vec3 // of the center
    scale?: number // scene units per femtometer
    colors?: Partial<Record<NucleonKind, string>>
    // draw over translucent surfaces around the nucleus, which would tint both colors alike
    see_through?: boolean
    hovered_idx?: number | null // of the brightened nucleon, into pack_nucleons' list
    on_click?: (nucleon: Nucleon) => void
    // the host scene's scene_interactivity().touch_hover, so a tap shows the tooltip
    touch_hover?: (handlers: HoverHandlers) => TouchHoverProps
    // shown beside the hovered nucleon
    tooltip?: Snippet<[Nucleon]>
  } = $props()

  const { invalidate } = useThrelte()
  const nucleons = $derived(pack_nucleons(protons, neutrons))
  const hovered = $derived(hovered_idx === null ? undefined : nucleons[hovered_idx])

  const geometry = new SphereGeometry(NUCLEON_RADIUS, 24, 24)
  const material = new MeshStandardMaterial({ roughness: 0.45 })
  const mesh = $derived.by(() => {
    const instances = new SphereInstances(geometry, material, nucleons.length)
    const transform = new Matrix4()
    for (const [idx, nucleon] of nucleons.entries())
      instances.setMatrixAt(idx, transform.setPosition(...nucleon.position))
    instances.nearest_only = true
    instances.userData.pick_rank = 1 // it sits inside surfaces that would take the hover
    return instances
  })
  $effect.pre(() => {
    // transparent objects are drawn last, in renderOrder
    material.transparent = see_through
    mesh.renderOrder = see_through ? 1000 : 0
    invalidate()
  })
  dispose_on_change(() => [mesh])
  $effect(() => () => {
    geometry.dispose()
    material.dispose()
  })

  const tint = new Color()
  $effect.pre(() => {
    const palette = { ...NUCLEON_COLORS, ...colors }
    for (const [idx, { kind }] of nucleons.entries()) {
      const color = palette[kind]
      mesh.setColorAt(idx, tint.set(idx === hovered_idx ? brighten_hex(color) : color))
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    invalidate()
  })

  // threlte drops a replaced mesh without a pointerleave
  $effect(() => {
    void nucleons
    return () => (hovered_idx = null)
  })
</script>

<T.Group {position} {scale}>
  <T
    is={mesh}
    dispose={false}
    {...touch_hover({
      onpointermove: ({ instanceId }: ThreltePointerEvent) =>
        (hovered_idx = instanceId ?? null),
      onpointerleave: () => (hovered_idx = null),
      onclick: ({ instanceId }: ThreltePointerEvent) => {
        if (instanceId !== undefined) on_click?.(nucleons[instanceId])
      },
    })} />
  {#if tooltip && hovered}
    <CanvasTooltip position={hovered.position} anchor_radius={NUCLEON_RADIUS}>
      {@render tooltip(hovered)}
    </CanvasTooltip>
  {/if}
</T.Group>
