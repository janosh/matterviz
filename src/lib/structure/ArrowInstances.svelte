<script lang="ts">
  import { grow_capacity } from '#lib/math.ts'
  import { radial_segments } from '#lib/scene/geometry.svelte.ts'
  // Instanced arrows (shaft cylinders + head cones) for per-site vector layers
  // (forces, magnetic moments, ...). Replaces one <Arrow> component per site
  // (2 meshes + 2 geometries + 2 materials each) with 2 draw calls per layer.
  // Shaft and head sizes follow arrow_parts in vectors.ts.
  import type { ArrowColumns } from './arrow-instances.ts'
  import { ArrowMesh, arrow_material } from './arrow-mesh.ts'
  import { T, useThrelte } from '@threlte/core'
  import { untrack } from 'svelte'
  import { ConeGeometry, CylinderGeometry } from 'three/webgpu'

  // on_top draws over the atoms (no depth test): arrows shorter than an atom stay visible
  let { arrows, on_top = false }: { arrows: ArrowColumns; on_top?: boolean } = $props()
  const placements = $derived(arrows.placements)

  const { invalidate } = useThrelte()

  // Keep at least 12 sides even on dense layers: the cone's base is wider than a shaft.
  let segments = 0
  const materials = [arrow_material(0), arrow_material(1)]

  // Grow geometrically (three caches TSL by mesh uuid); shrink via mesh.count.
  let meshes = $state.raw<ArrowMesh[]>([])
  // Materials outlive retired meshes.
  $effect(() => () => {
    for (const mesh of meshes) mesh.dispose()
    for (const { material } of materials) material.dispose()
  })

  $effect(() => {
    const { count, dimensions } = placements
    let current = untrack(() => meshes)
    const capacity = current[0]?.origins.count ?? 0
    const detail = Math.max(12, radial_segments(count))
    if (count > capacity || (count > 0 && detail !== segments)) {
      segments = detail
      for (const mesh of current) mesh.dispose()
      const next_capacity = grow_capacity(capacity, count)
      const shafts = new ArrowMesh(
        new CylinderGeometry(1, 1, 1, segments),
        materials[0].material,
        next_capacity,
      )
      current = [
        shafts,
        new ArrowMesh(
          new ConeGeometry(1, 1, segments),
          materials[1].material,
          next_capacity,
          shafts,
        ),
      ]
      meshes = current
    }
    if (!current.length) return
    current[0].upload(placements)
    for (const [part, mesh] of current.entries()) {
      mesh.part = part
      mesh.dimensions = [...dimensions]
      mesh.count = count
      mesh.geometry.instanceCount = count
      materials[part].dimensions.value.set(...dimensions)
    }
    invalidate()
  })

  $effect(() => {
    for (const { material } of materials) {
      material.depthTest = !on_top
      material.depthWrite = !on_top
    }
    // after the opaque atoms, which they would otherwise be sorted among by depth
    for (const mesh of meshes) mesh.renderOrder = on_top ? 1 : 0
    invalidate()
  })

  $effect(() => {
    const [mesh] = meshes
    if (mesh?.update_colors(arrows.colors)) invalidate()
  })
</script>

{#each meshes as mesh, idx (idx)}
  <T is={mesh} dispose={false} />
{/each}
