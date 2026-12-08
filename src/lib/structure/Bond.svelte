<script lang="ts">
  import { grow_capacity } from '#lib/math.ts'
  import type { BondData } from '#lib/structure/bond-rendering.ts'
  import { prepare_bond_placements, BondFrame } from '#lib/structure/bond-rendering.ts'
  import { T, useThrelte } from '@threlte/core'
  import {
    attribute,
    dot,
    fwidth,
    mix,
    normalView,
    positionGeometry,
    uniform,
    vec3,
  } from 'three/tsl'
  import { BondMesh, set_bond_placement } from './bond-mesh.ts'
  import { CylinderGeometry, MeshBasicNodeMaterial } from 'three/webgpu'
  import { css_to_linear_rgb } from '#lib/scene/colors.ts'

  let {
    bonds,
    site_colors,
    bond_colors,
    split,
    thickness,
    ambient_light,
    directional_light,
    capped = true,
  }: {
    bonds: BondData
    site_colors: string[]
    // per-bond colors (index-aligned with bonds) replacing the site colors where defined
    bond_colors?: readonly (string | undefined)[]
    split: boolean // each half takes its end's color, rather than blending them along the bond
    thickness: number
    ambient_light: number
    directional_light: number
    capped?: boolean // end discs, needed only where no opaque atom covers a bond end
  } = $props()

  const { invalidate } = useThrelte()

  const cylinder_geometry = $derived(new CylinderGeometry(1, 1, 1, 8, 1, !capped))
  const uniform_color = $derived.by(() => {
    const color = site_colors[0]
    for (let idx = 1; idx < site_colors.length; idx++)
      if (site_colors[idx] !== color) return undefined
    return color
  })

  // Grow-only: three caches TSL materials by mesh uuid, so recreating on shrink is expensive.
  // Derived, not state+effect: an effect would first render at capacity 0 and build twice.
  const placements = $derived(
    bonds instanceof BondFrame && bonds.placements
      ? bonds.placements
      : prepare_bond_placements(bonds),
  )
  let instance_count = $derived(placements.instance_count)
  let peak_capacity = 0
  let capacity = $derived((peak_capacity = grow_capacity(peak_capacity, instance_count)))

  // Appearance knobs live in uniforms so tweaking them mutates the existing material rather
  // than rebuilding the node graph (a $derived would leak a material per lighting change).
  const ambient_intensity = uniform(0.7)
  const directional_intensity = uniform(0.3)
  const radius_scale = uniform(1)

  // Blend atom colors along pre-transform cylinder Y via varyings. Instancing mutates
  // positionLocal, while positionGeometry stays in the cylinder's local [-0.5, 0.5] range.
  // Fragment InstancedBufferAttribute reads mid-mix under WebGPU. Lambert is fixed-dir.
  const color_start = attribute(`instanceColorStart`, `vec3`).toVarying(`vBondColorStart`)
  const color_end = attribute(`instanceColorEnd`, `vec3`).toVarying(`vBondColorEnd`)
  const cylinder_t = positionGeometry.y.add(0.5).toVarying(`vBondCylinderT`)
  // Split bonds change color at their middle over one pixel, which keeps the edge smooth
  // (the floor avoids dividing by 0 on end caps, where t is constant).
  // A uniform, like the other appearance knobs: switching modes rebuilds no material.
  const split_amount = uniform(0)
  const split_t = cylinder_t.sub(0.5).div(fwidth(cylinder_t).max(1e-6)).add(0.5).clamp()
  const gradient = mix(color_start, color_end, mix(cylinder_t, split_t, split_amount))
  // Linear RGB per site, resolved once per palette rather than per cylinder and frame
  const site_rgb = $derived(
    Float32Array.from(site_colors.flatMap((css) => css_to_linear_rgb(css))),
  )
  const diffuse = dot(normalView, vec3(1, 1, 1).normalize()).max(0)
  const bond_color = gradient.mul(ambient_intensity.add(directional_intensity.mul(diffuse)))
  // Colors are uploaded in linear space; the renderer applies tone mapping and sRGB output.
  const bond_material = new MeshBasicNodeMaterial()
  bond_material.colorNode = bond_color
  set_bond_placement(bond_material, radius_scale)
  let mesh = $derived(new BondMesh(cylinder_geometry, bond_material, capacity))

  $effect(() => {
    mesh.update(placements)
    invalidate()
  })
  $effect(() => {
    mesh.thickness = thickness
    radius_scale.value = thickness
    invalidate()
  })

  $effect(() => {
    if (mesh.update_colors(bonds, placements, site_rgb, uniform_color, bond_colors))
      invalidate()
  })

  $effect(() => {
    ambient_intensity.value = ambient_light
    directional_intensity.value = directional_light
    split_amount.value = split ? 1 : 0
    invalidate()
  })

  $effect(() => {
    const current = mesh
    return () => current.dispose()
  })
  $effect(() => {
    const current = cylinder_geometry
    return () => current.dispose()
  })
  $effect(() => () => bond_material.dispose())
</script>

<T is={mesh} dispose={false} />
