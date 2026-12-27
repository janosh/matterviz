<script lang="ts" module>
  import type { Site } from '#lib/structure/index.ts'

  export type HighlightTarget = {
    kind: `hover` | `selected` | `active`
    site: Site
    site_idx: number
    color: string
    radius: number
  }
</script>

<script lang="ts">
  // Translucent shells around the hovered, selected and active sites. A tint alone is hard to
  // see on many element colors, so the last two also get a solid rim. The target list is a
  // pulse-independent input; only the opacity reads the per-frame pulse value, so the list
  // isn't rebuilt every animation frame in every multi-view pane.
  import { HOVER_SHELL_SCALE } from '#lib/scene/index.ts'
  import { T } from '@threlte/core'
  import { BackSide, SphereGeometry } from 'three/webgpu'
  import { disable_raycast } from './scene-picking.svelte.ts'
  import { dispose_on_change } from '#lib/scene/geometry.svelte.ts'
  import { default_sphere_segments } from './settings.ts'

  let { targets, pulse_opacity }: { targets: HighlightTarget[]; pulse_opacity: number } =
    $props()

  // radius 0.5: scaled by the site radius, so a shell's radius is HOVER_SHELL_SCALE * radius / 2
  const segments = $derived(Math.max(22, default_sphere_segments(targets.length)))
  const geometry = $derived(new SphereGeometry(0.5, segments, segments))
  dispose_on_change(() => [geometry])
</script>

{#each targets as entry (`${entry.kind}-${entry.site_idx}`)}
  {const is_pulsing = $derived(entry.kind !== `hover`)}
  <T.Mesh
    {geometry}
    position={entry.site.xyz}
    scale={HOVER_SHELL_SCALE * entry.radius}
    oncreate={disable_raycast}>
    <T.MeshStandardMaterial
      color={entry.color}
      transparent
      opacity={is_pulsing ? pulse_opacity : 0.42}
      emissive={entry.color}
      emissiveIntensity={is_pulsing ? 0.3 : 0.55}
      depthWrite={false} />
  </T.Mesh>
  {#if is_pulsing}
    <!-- only the inside of its far half is drawn, which shows as a ring around the atom -->
    <T.Mesh
      {geometry}
      position={entry.site.xyz}
      scale={1.2 * entry.radius}
      oncreate={disable_raycast}>
      <T.MeshBasicMaterial color={entry.color} side={BackSide} />
    </T.Mesh>
  {/if}
{/each}
