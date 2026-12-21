<script lang="ts">
  // The structure's bulk geometry in a handful of draw calls regardless of site count:
  // instanced spheres for full-occupancy atoms (base and PBC images, which ghost in edit-atoms
  // mode), instanced wedges for partial occupancy, instanced bond cylinders, and coordination
  // polyhedra merged into one face mesh plus one edge LineSegments2. Owns the GPU resources
  // and their per-frame color/buffer updates; picking resolves hits through instanceId.
  import { element_from_atomic_number } from '#lib/element/helpers.ts'
  import type { ElementSymbol } from '#lib/element/index.ts'
  import type { ColorScale } from '#lib/plot/core/types.ts'
  import type { HoverHandlers } from '#lib/scene/index.ts'
  import type { AnyStructure } from '#lib/structure/index.ts'
  import { T, useThrelte } from '@threlte/core'
  import { untrack } from 'svelte'
  import { type BufferGeometry, DoubleSide } from 'three/webgpu'
  import type { AtomColorField } from './atom-color-field.ts'
  import type { AtomGroups, RenderAtom } from './atom-groups.ts'
  import type { AtomPropertyColors } from './atom-properties.ts'
  import Bond from './Bond.svelte'
  import type { TensorLayer } from './site-tensors.ts'
  import { EllipsoidAtoms } from './ellipsoid-atoms.ts'
  import type { BondColorMode, BondData } from './bond-rendering.ts'
  import { get_majority_element } from './bonding.ts'
  import InstancedAtoms from './InstancedAtoms.svelte'
  import { PartialAtoms } from './partial-atoms.ts'
  import { disable_raycast } from './scene-picking.svelte.ts'
  import type { PolyhedraColorMode, Polyhedron } from './polyhedra.ts'
  import {
    create_fat_segments,
    merge_polyhedra_buffers,
    update_fat_segments,
    update_polyhedra_faces,
  } from './polyhedra-render.ts'
  import { numeric_sites, site_count, snapshot_topologies } from './site.ts'

  let {
    structure,
    palette,
    property_colors,
    atom_groups,
    atom_opacity,
    tensor_settings,
    atom_color_field,
    sphere_segments,
    ghost_images,
    atom_events,
    bonds,
    bond_color,
    bond_colors,
    bond_color_mode,
    bond_color_scale,
    bond_thickness,
    bonds_capped,
    ambient_light,
    directional_light,
    polyhedra,
    polyhedra_color_mode,
    polyhedra_color,
    polyhedra_opacity,
    polyhedra_show_edges,
  }: {
    structure: AnyStructure | undefined
    palette: Record<string, string> // element colors
    property_colors: AtomPropertyColors | null // per-site colors overriding the palette
    atom_groups: AtomGroups
    atom_opacity: number
    tensor_settings: TensorLayer[]
    atom_color_field?: AtomColorField
    sphere_segments: number
    ghost_images: boolean // edit-atoms mode: image atoms ghost and take no pointer events
    atom_events: (atoms: RenderAtom[]) => HoverHandlers // pointer handlers for one mesh's records
    bonds: BondData
    // every bond's color in `custom` bond_color_mode, that of bonds without an order in `order`
    // mode, else of sites without an element color
    bond_color: string
    // per-bond color for both ends (e.g. by a bond property); undefined keeps the site colors
    bond_colors?: (bonds: BondData, structure: AnyStructure) => readonly (string | undefined)[]
    bond_color_mode: BondColorMode
    bond_color_scale: ColorScale // colors of `length` bond_color_mode
    bond_thickness: number
    bonds_capped: boolean
    ambient_light: number
    directional_light: number
    polyhedra: Polyhedron[]
    polyhedra_color_mode: PolyhedraColorMode
    polyhedra_color: string // used when polyhedra_color_mode is 'custom'
    polyhedra_opacity: number
    polyhedra_show_edges: boolean
  } = $props()

  const { invalidate } = useThrelte()

  // Majority element per site index, read from numeric columns (when present) without
  // decoding Site records. Looks the columns up once, not per site.
  const site_elements = (
    source: AnyStructure,
  ): ((site_idx: number) => ElementSymbol | null | undefined) => {
    const columns = numeric_sites.get(source)
    if (columns) return (site_idx) => element_from_atomic_number(columns.numbers[site_idx])
    const { sites } = source // once: on a $state proxy every read is a signal read
    return (site_idx) => get_majority_element(sites[site_idx])
  }

  // Partial-occupancy wedges: a few instanced meshes regardless of site count, picked per site
  const partial_atoms = new PartialAtoms()
  $effect(() => {
    partial_atoms.update(atom_groups.partial, ghost_images, sphere_segments, atom_color_field)
    invalidate()
  })
  $effect(() => {
    partial_atoms.set_opacity(atom_opacity)
    invalidate()
  })
  $effect(() => () => partial_atoms.dispose())

  // Two draw groups per layer, one for regular sites and one for ghost images.
  // Keep the meshes alive across opacity edits, property switches and thermal mode.
  const layer_count = $derived(Math.max(1, tensor_settings.length))
  const meshes = $derived(
    Array.from({ length: layer_count }, () => ({
      regular: new EllipsoidAtoms(false),
      ghost: new EllipsoidAtoms(true),
    })),
  )
  const ellipsoid_groups = $derived.by(() => {
    const groups = meshes.map((): Record<'regular' | 'ghost', AtomGroups['ellipsoid']> => ({
      regular: [],
      ghost: [],
    }))
    for (const atom of atom_groups.ellipsoid) {
      const group = groups[atom.layer_idx ?? 0]
      const kind = ghost_images && atom.is_image_atom ? `ghost` : `regular`
      group[kind].push(atom)
    }
    return groups
  })
  $effect(() => {
    const layers = meshes
    for (const [idx, pair] of layers.entries()) {
      const layer = $derived(tensor_settings[idx])
      const mode = $derived(layer?.show_axes ? (layer.axis_color ?? `rgb`) : undefined)
      for (const kind of [`regular`, `ghost`] as const) {
        const mesh = pair[kind]
        const atoms = $derived(ellipsoid_groups[idx][kind])
        $effect(() => {
          mesh.update_axes(atoms, mode)
          invalidate()
        })
        $effect(() => {
          mesh.update(atoms, sphere_segments, atom_color_field)
          invalidate()
        })
        $effect(() => {
          mesh.set_opacity(atom_opacity, layer?.opacity, layer?.show_shell, layer?.show_rings)
          invalidate()
        })
      }
    }
    return () =>
      layers.forEach(({ regular, ghost }) => {
        regular.dispose()
        ghost.dispose()
      })
  })

  // What the colors were resolved from: a snapshot's topology identity, else each site's species
  // array (site records are never materialized from columns), which coordinate-only edits such
  // as drag moves carry over and a species edit replaces, in place or not; the palette and
  // bond_color; and the sites' property colors
  let previous_bond_colors:
    | { topology: object; appearance: string; site_colors?: string[]; colors: string[] }
    | undefined
  const same_topology = (topology: object, previous: object): boolean =>
    topology === previous ||
    (Array.isArray(topology) &&
      Array.isArray(previous) &&
      topology.length === previous.length &&
      topology.every((species, idx) => species === previous[idx]))
  // By entry, not identity: a reactive colors array may be edited in place. `previous` is a
  // dense copy, so every index is compared even where `colors` has holes.
  const same_colors = (colors?: string[], previous?: string[]): boolean =>
    colors?.length === previous?.length &&
    (previous ?? []).every((color, idx) => color === colors?.[idx])
  // Bond ends take the color their atom shows (its property color, else its element's), or
  // all take bond_color in the modes that color a bond whatever its atoms
  const custom_bond_color = $derived(![`gradient`, `split`].includes(bond_color_mode))
  const bond_appearance = $derived(JSON.stringify([custom_bond_color || palette, bond_color]))
  let bond_site_colors = $derived.by(() => {
    if (!structure || bonds.length === 0) return []

    const topology =
      snapshot_topologies.get(structure) ??
      (numeric_sites.has(structure) ? undefined : structure.sites.map((site) => site.species))
    const appearance = bond_appearance
    const site_colors = custom_bond_color ? undefined : property_colors?.colors
    const previous = previous_bond_colors
    if (
      topology &&
      previous?.appearance === appearance &&
      same_colors(site_colors, previous.site_colors) &&
      same_topology(topology, previous.topology)
    )
      return previous.colors

    // Resolve once per site, not once per bond endpoint. Bond writes these values directly
    // into its persistent instance-color buffers without allocating per-cylinder objects.
    const [element_colors, fallback_color] = [palette, bond_color]
    const element_of = custom_bond_color ? undefined : site_elements(structure)
    const resolved_colors = Array.from(
      { length: site_count(structure) },
      (_unused, site_idx) => {
        const element = element_of?.(site_idx)
        return (
          site_colors?.[site_idx] || (element && element_colors[element]) || fallback_color
        )
      },
    )
    previous_bond_colors = topology && {
      topology,
      appearance,
      site_colors: site_colors && [...site_colors],
      colors: resolved_colors,
    }
    return resolved_colors
  })

  const bond_override_colors = $derived(structure && bond_colors?.(bonds, structure))

  // Face opacity and edge visibility don't rebuild buffers; recoloring doesn't rebuild hulls.
  let polyhedra_buffers = $derived.by(() => {
    if (polyhedra.length === 0) return null
    const element_of = structure && site_elements(structure)
    const prop_colors = property_colors?.colors
    const element_colors = palette
    const mode = polyhedra_color_mode
    const site_color = (site_idx: number) => {
      const element = element_of?.(site_idx)
      return prop_colors?.[site_idx] ?? (element && element_colors?.[element]) ?? `#808080`
    }
    return merge_polyhedra_buffers(
      polyhedra,
      mode === `custom` ? { mode, color: polyhedra_color } : { mode, site_color },
    )
  })

  // One face geometry rewritten in place across frames, replaced only when a frame outgrows it
  let polyhedra_faces: BufferGeometry | null = $state.raw(null)
  $effect(() => {
    if (!polyhedra_buffers?.triangle_count) return
    polyhedra_faces = update_polyhedra_faces(
      untrack(() => polyhedra_faces),
      polyhedra_buffers,
    )
    invalidate()
  })
  $effect(() => () => polyhedra_faces?.dispose())

  let polyhedra_edges: ReturnType<typeof create_fat_segments> | null = $state.raw(null)
  $effect(() => {
    if (!polyhedra_show_edges || !polyhedra_buffers?.edge_count) return
    const current = untrack(() => polyhedra_edges)
    const { edge_positions, edge_colors } = polyhedra_buffers
    if (current) update_fat_segments(current, edge_positions, edge_colors)
    else polyhedra_edges = create_fat_segments(edge_positions, edge_colors)
    invalidate()
  })
  $effect(() => () => {
    polyhedra_edges?.geometry.dispose()
    polyhedra_edges?.material.dispose()
  })
</script>

<!-- One InstancedMesh for base atoms and one for PBC image atoms (which ghost + lose
  interaction in edit-atoms mode). Pointer events are resolved via raycast instanceId. -->
{#each [`base`, `image`] as const as group (group)}
  {const atoms = $derived(atom_groups[group])}
  {const ghost = $derived(group === `image` && ghost_images)}
  {#if atoms.length > 0}
    <InstancedAtoms
      {atoms}
      opacity={atom_opacity}
      color_field={atom_color_field}
      {sphere_segments}
      {ghost}
      {...ghost ? {} : atom_events(atoms)}
    />
  {/if}
{/each}

<!-- Partial-occupancy wedges and vacancy caps; instanceId is a site's first wedge -->
{#if atom_groups.partial.length > 0}
  <T is={partial_atoms} {...atom_events(atom_groups.partial)} dispose={false} />
{/if}

{#each ellipsoid_groups as { regular, ghost }, idx (idx)}
  {#if regular.length}
    {const layer = $derived(tensor_settings[idx])}
    {const translucent = $derived(
      layer && (layer.opacity !== 1 || layer.show_shell === false || atom_opacity < 1),
    )}
    <!-- A visible atom inside another site's translucent shell must still be clickable. -->
    <T
      is={meshes[idx].regular}
      userData={{ pick_rank: translucent ? -1 : 0 }}
      {...atom_events(regular)}
      dispose={false}
    />
  {/if}
  {#if ghost.length}
    <T is={meshes[idx].ghost} dispose={false} />
  {/if}
{/each}

{#if bonds.length > 0}
  <Bond
    {bonds}
    site_colors={bond_site_colors}
    bond_colors={bond_override_colors}
    color_mode={bond_color_mode}
    color_scale={bond_color_scale}
    thickness={bond_thickness}
    capped={bonds_capped}
    {ambient_light}
    {directional_light}
  />
{/if}

<!-- Coordination polyhedra: all faces in one merged mesh, edges in one
  LineSegments2 (1-2 draw calls regardless of supercell size) -->
{#if polyhedra_faces && polyhedra_buffers?.triangle_count}
  <T.Mesh geometry={polyhedra_faces} frustumCulled={false} oncreate={disable_raycast}>
    <!-- depthWrite when mostly opaque: VESTA-like occlusion between polyhedra;
      fully translucent settings fall back to see-through blending -->
    <T.MeshStandardMaterial
      vertexColors
      transparent={polyhedra_opacity < 1}
      opacity={polyhedra_opacity}
      side={DoubleSide}
      depthWrite={polyhedra_opacity >= 0.65}
      flatShading
    />
  </T.Mesh>
  {#if polyhedra_edges}
    <T
      is={polyhedra_edges}
      visible={polyhedra_show_edges && Boolean(polyhedra_buffers?.edge_count)}
      dispose={false}
    />
  {/if}
{/if}
