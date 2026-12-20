<script lang="ts">
  // Scene overlay of coordination shells or rings (see shell_overlay and ring_overlay): their
  // atoms, bonds and filled ring faces at their true positions, also beyond the drawn cell,
  // and a pulsing halo on the atom they belong to. Render inside Structure's scene_children
  // snippet.
  import { HIGHLIGHT } from '#lib/colors/index.ts'
  import { site_element } from '#lib/coordination/compute-coordination.ts'
  import { dispose_on_change } from '#lib/scene/geometry.svelte.ts'
  import type { Vec3 } from '#lib/math.ts'
  import { colors } from '#lib/state.svelte.ts'
  import { write_bond_transform } from '#lib/structure/bond-rendering.ts'
  import type { AnyStructure, Site } from '#lib/structure/index.ts'
  import InstancedAtoms from '#lib/structure/InstancedAtoms.svelte'
  import { disable_raycast } from '#lib/structure/scene-picking.svelte.ts'
  import { T, useThrelte } from '@threlte/core'
  import { create_pulse_animation } from 'svelte-widgets/effects'
  import {
    BufferGeometry,
    Color,
    CylinderGeometry,
    DoubleSide,
    Float32BufferAttribute,
    InstancedMesh,
    MeshStandardMaterial,
  } from 'three/webgpu'
  import type { TopologyOverlayData } from './overlay.ts'

  let {
    data,
    structure,
    site_radius,
    n_atoms = data.site_idxs.length,
  }: {
    data: TopologyOverlayData
    structure: AnyStructure // the structure `data` was computed from
    site_radius: (site: Site, site_idx: number) => number // from scene_children
    // Draw only the first `n_atoms` atoms and the bonds between them: shell_overlay orders
    // atoms by shell, so its shells.offsets[num + 1] shows the shells up to `num`
    n_atoms?: number
  } = $props()

  // Atom size relative to the structure's own, so an overlay atom covers the atom it sits on
  const ATOM_SCALE = 1.08
  const BOND_RADIUS = 0.09 // Å

  const { invalidate, renderer } = useThrelte()
  const n_shown = $derived(Math.max(0, Math.min(n_atoms, data.site_idxs.length)))
  const atoms = $derived(
    Array.from({ length: n_shown }, (_unused, atom) => {
      const site_idx = data.site_idxs[atom]
      return {
        position: [...data.positions.subarray(3 * atom, 3 * atom + 3)] as Vec3,
        radius: ATOM_SCALE * site_radius(structure.sites[site_idx], site_idx),
        color:
          data.atom_colors?.[atom] ?? colors.element[site_element(structure.sites[site_idx])],
      }
    }),
  )

  // Marks the first atom, the center of the shells or rings. Paused while the canvas is
  // off screen, still under reduced motion.
  const pulse = create_pulse_animation(() => n_shown > 0, {
    element: () => renderer?.domElement,
  })

  const bond_geometry = new CylinderGeometry(1, 1, 1, 16)
  const bond_material = new MeshStandardMaterial()
  const face_material = new MeshStandardMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.3,
    side: DoubleSide,
    depthWrite: false,
  })
  dispose_on_change(() => [bond_geometry, bond_material, face_material])

  // Replaced only to grow (three's WebGPU renderer compiles shaders per instanced mesh), and
  // drawing its first `count` instances
  let largest = 0
  const bond_capacity = $derived((largest = Math.max(largest, data.bonds.length / 2)))
  const bond_mesh = $derived.by(() => {
    const mesh = new InstancedMesh(bond_geometry, bond_material, bond_capacity)
    // allocates instanceColor before the first render, which fixes the shader (also while no
    // bond shows: later ones drew white)
    mesh.setColorAt(0, new Color())
    mesh.frustumCulled = false
    disable_raycast(mesh)
    return mesh
  })
  dispose_on_change(() => [bond_mesh])
  $effect.pre(() => {
    const mesh = bond_mesh
    const { bonds, positions, bond_colors } = data
    const tint = new Color()
    let count = 0
    for (let idx = 0; idx < bonds.length / 2; idx++) {
      const [atom_1, atom_2] = [bonds[2 * idx], bonds[2 * idx + 1]]
      if (atom_1 >= n_shown || atom_2 >= n_shown) continue
      write_bond_transform(
        mesh.instanceMatrix.array,
        count,
        [positions[3 * atom_1], positions[3 * atom_1 + 1], positions[3 * atom_1 + 2]],
        [positions[3 * atom_2], positions[3 * atom_2 + 1], positions[3 * atom_2 + 2]],
        BOND_RADIUS,
      )
      mesh.setColorAt(count, tint.set(bond_colors[idx]))
      count++
    }
    mesh.count = count
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    invalidate()
  })

  // Each face as a triangle fan around its centroid, so a puckered ring still fills
  const face_geometry = $derived.by(() => {
    const { faces, positions } = data
    const vertices: number[] = []
    const face_colors: number[] = []
    const tint = new Color()
    for (const { atoms: corners, color } of faces) {
      if (corners.some((atom) => atom >= n_shown)) continue
      const centroid = [0, 0, 0]
      for (const atom of corners)
        for (let axis = 0; axis < 3; axis++)
          centroid[axis] += positions[3 * atom + axis] / corners.length
      const { r: red, g: green, b: blue } = tint.set(color)
      for (const [idx, atom] of corners.entries()) {
        const next = corners[(idx + 1) % corners.length]
        vertices.push(
          ...centroid,
          ...positions.subarray(3 * atom, 3 * atom + 3),
          ...positions.subarray(3 * next, 3 * next + 3),
        )
        for (let corner = 0; corner < 3; corner++) face_colors.push(red, green, blue)
      }
    }
    if (vertices.length === 0) return null
    const geometry = new BufferGeometry()
    geometry.setAttribute(`position`, new Float32BufferAttribute(vertices, 3))
    geometry.setAttribute(`color`, new Float32BufferAttribute(face_colors, 3))
    geometry.computeVertexNormals()
    return geometry
  })
  dispose_on_change(() => [face_geometry])
</script>

<InstancedAtoms {atoms} />
{#if atoms[0]}
  <T.Mesh
    position={atoms[0].position}
    scale={atoms[0].radius * (1.35 + 0.65 * pulse.unit)}
    oncreate={disable_raycast}
  >
    <T.SphereGeometry args={[0.5, 24, 24]} />
    <T.MeshStandardMaterial
      color={HIGHLIGHT.select}
      emissive={HIGHLIGHT.select}
      emissiveIntensity={1}
      transparent
      opacity={0.6 - 0.45 * pulse.unit}
      depthWrite={false}
    />
  </T.Mesh>
{/if}
<T is={bond_mesh} dispose={false} />
{#if face_geometry}
  <T.Mesh
    geometry={face_geometry}
    material={face_material}
    oncreate={disable_raycast}
    dispose={false}
  />
{/if}
