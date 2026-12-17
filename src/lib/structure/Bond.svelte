<script lang="ts">
  import { grow_capacity } from '#lib/math.ts'
  import { resolve_color_scale } from '#lib/plot/core/scales.ts'
  import type { ColorScale } from '#lib/plot/core/types.ts'
  import type { BondColorMode, BondData } from '#lib/structure/bond-rendering.ts'
  import {
    bond_length_range,
    prepare_bond_placements,
    BondFrame,
  } from '#lib/structure/bond-rendering.ts'
  import { T, useThrelte } from '@threlte/core'
  import {
    attribute,
    dot,
    fwidth,
    mix,
    normalView,
    positionGeometry,
    select,
    textureLoad,
    uint,
    uniform,
    uvec2,
    vec3,
  } from 'three/tsl'
  import { radial_segments } from '#lib/scene/geometry.svelte.ts'
  import { BondMesh, LENGTH_RAMP_SIZE, set_bond_placement } from './bond-mesh.ts'
  import {
    type Node,
    CylinderGeometry,
    DataTexture,
    FloatType,
    MeshBasicNodeMaterial,
    RGBAFormat,
  } from 'three/webgpu'
  import { css_to_linear_rgb } from '#lib/scene/colors.ts'
  import { value_key } from 'svelte-widgets/utils'

  let {
    bonds,
    site_colors,
    bond_colors,
    color_mode,
    color_scale,
    thickness,
    ambient_light,
    directional_light,
    capped = true,
  }: {
    bonds: BondData
    site_colors: string[]
    // per-bond colors (index-aligned with bonds) replacing the site colors where defined
    bond_colors?: readonly (string | undefined)[]
    // `split`: each half takes its end's color, rather than blending them along the bond.
    // `length`: color_scale over the bonds' lengths, `order`: BOND_ORDER_COLORS. Both replace
    // the site colors (bond_colors still win), `order` only on bonds that have an order.
    color_mode: BondColorMode
    color_scale: ColorScale // unset value_range ends fit the drawn bonds' lengths
    thickness: number
    ambient_light: number
    directional_light: number
    capped?: boolean // end discs, needed only where no opaque atom covers a bond end
  } = $props()

  const { invalidate } = useThrelte()

  // Picking and measurement tints use the same count so their faces coincide.
  const segments = $derived(radial_segments(bonds.length))
  const cylinder_geometry = $derived(new CylinderGeometry(1, 1, 1, segments, 1, !capped))
  const by_length = $derived(color_mode === `length`)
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
  // Linear RGB per site, resolved once per palette rather than per cylinder and frame. By
  // length, a negative color hands every bond without one of its own to the length ramp.
  const site_rgb = $derived(
    by_length
      ? new Float32Array(site_colors.length * 3).fill(-1)
      : Float32Array.from(site_colors.flatMap((css) => css_to_linear_rgb(css))),
  )
  const diffuse = dot(normalView, vec3(1, 1, 1).normalize()).max(0)
  // Colors are uploaded in linear space; the renderer applies tone mapping and sRGB output.
  const shaded = (color: Node<`vec3`>) => {
    const material = new MeshBasicNodeMaterial()
    material.colorNode = color.mul(ambient_intensity.add(directional_intensity.mul(diffuse)))
    set_bond_placement(material, radius_scale)
    return material
  }
  const bond_material = shaded(gradient)
  // Bonds colored by length read their color on the GPU, from the displacement every cylinder
  // already carries: playback rewrites no color buffer, however many bonds change length. In
  // a material of its own, built on first use, so the other modes' shader stays as it is.
  const length_min = uniform(0)
  const length_scale = uniform(0)
  let length_shading: ReturnType<typeof create_length_shading> | undefined
  const create_length_shading = () => {
    const ramp = new Float32Array(LENGTH_RAMP_SIZE * 4)
    const texture = new DataTexture(ramp, LENGTH_RAMP_SIZE, 1, RGBAFormat, FloatType)
    const step = attribute(`bondDelta`, `vec3`)
      .length()
      .sub(length_min)
      .mul(length_scale)
      .clamp()
      .mul(LENGTH_RAMP_SIZE - 1)
      .round()
    const ramp_color = textureLoad(texture, uvec2(uint(step), 0)).xyz.toVarying(
      `vBondLengthColor`,
    )
    const color = select(color_start.x.lessThan(0), ramp_color, gradient)
    return { ramp, texture, material: shaded(color) }
  }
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
    if (
      mesh.update_colors(bonds, placements, site_rgb, uniform_color, bond_colors, color_mode)
    )
      invalidate()
  })

  // The ramp spans the scale's value range in LENGTH_RAMP_SIZE even steps of length, so any
  // scale type maps on the GPU as a linear one. Rewritten only when the scale (by value, so an
  // in-place edit of a reactive config counts) or range changes.
  let ramp_source: [string, number, number] | undefined
  $effect(() => {
    if (!by_length) {
      mesh.material = bond_material
      mesh.length_colors = undefined
      invalidate()
      return
    }
    length_shading ??= create_length_shading()
    const scale = resolve_color_scale(color_scale, () => bond_length_range(bonds))
    const [min, max] = scale.color_scale.value_range
    const source: [string, number, number] = [value_key(color_scale), min, max]
    if (!ramp_source?.every((value, idx) => value === source[idx])) {
      ramp_source = source
      for (let step = 0; step < LENGTH_RAMP_SIZE; step++) {
        const length = min + (step / (LENGTH_RAMP_SIZE - 1)) * (max - min)
        length_shading.ramp.set(css_to_linear_rgb(scale.color_fn(length)), step * 4)
      }
      length_shading.texture.needsUpdate = true
      length_min.value = min
      length_scale.value = max > min ? 1 / (max - min) : 0
    }
    mesh.material = length_shading.material
    mesh.length_colors = { ramp: length_shading.ramp, min, scale: length_scale.value }
    invalidate()
  })

  $effect(() => {
    ambient_intensity.value = ambient_light
    directional_intensity.value = directional_light
    split_amount.value = color_mode === `split` ? 1 : 0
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
  $effect(() => () => {
    bond_material.dispose()
    length_shading?.material.dispose()
    length_shading?.texture.dispose()
  })
</script>

<T is={mesh} dispose={false} />
