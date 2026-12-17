<script lang="ts">
  import type { Vec3 } from '#lib/math.ts'
  import { DEFAULTS } from '#lib/settings.ts'
  import { SMOOTH_RADIAL_SEGMENTS } from '#lib/scene/geometry.svelte.ts'
  import { T } from '@threlte/core'
  import type { ComponentProps } from 'svelte'
  import { arrow_axis_geometry } from './geometry.ts'

  let {
    position,
    vector,
    scale = DEFAULTS.structure.vector_scale,
    color = DEFAULTS.structure.vector_color,
    shaft_radius = DEFAULTS.structure.vector_shaft_radius,
    arrow_head_radius = DEFAULTS.structure.vector_arrow_head_radius,
    arrow_head_length = DEFAULTS.structure.vector_arrow_head_length,
    ...rest
  }: ComponentProps<typeof T.Mesh> & {
    position: Vec3
    vector: Vec3
    scale?: number
    color?: string
    // as arrow_parts reads them: negative = a fraction of the shaft length (shaft radius) or of
    // the arrow length (head radius and length)
    shaft_radius?: number
    arrow_head_radius?: number
    arrow_head_length?: number
  } = $props()

  const geometry = $derived(
    arrow_axis_geometry(vector, scale, [shaft_radius, arrow_head_radius, arrow_head_length]),
  )
</script>

<T.Group {position} rotation={geometry.rotation}>
  {#if geometry.shaft_length > 0.01}
    <T.Mesh {...rest} position={[0, geometry.shaft_center, 0]}>
      <T.CylinderGeometry
        args={[
          geometry.shaft_radius,
          geometry.shaft_radius,
          geometry.shaft_length,
          SMOOTH_RADIAL_SEGMENTS,
        ]}
      />
      <T.MeshStandardMaterial {color} />
    </T.Mesh>
  {/if}
  {#if geometry.head_length > 0}
    <T.Mesh {...rest} position={[0, geometry.head_center, 0]}>
      <T.ConeGeometry
        args={[geometry.head_radius, geometry.head_length, SMOOTH_RADIAL_SEGMENTS]}
      />
      <T.MeshStandardMaterial {color} />
    </T.Mesh>
  {/if}
</T.Group>
