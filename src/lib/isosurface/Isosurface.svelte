<script lang="ts">
  // Marching-cubes isosurface meshes for one or more volumes. Each layer picks a geometry
  // volume and optionally a color volume sampled at the vertices through a colormap (e.g.
  // density colored by ESP). Geometry and sampled scalars are cached, so colormap changes
  // only remap through the LUT and never rerun marching cubes.
  import { type Matrix3x3, type Vec2, IDENTITY_3X3 } from '../math.ts'
  import { identity_token, plain_copy, to_error, value_key } from 'svelte-widgets/utils'
  import { resolve_value_range } from '#lib/plot/core/scales.ts'
  import { draw_range_views, indexed_mesh_geometry } from '#lib/scene/geometry.svelte.ts'
  import { can_create_worker } from 'svelte-widgets/worker-client'
  import { T, useThrelte } from '@threlte/core'
  import { untrack } from 'svelte'
  import { SvelteMap } from 'svelte/reactivity'
  import { BackSide, type BufferGeometry, DoubleSide, FrontSide } from 'three/webgpu'
  import {
    compute_scalar_range,
    is_signed_range,
    scalar_extrema,
    set_vertex_colors,
  } from './coloring.ts'
  import { compute_geometries_async } from './async-geometry.svelte.ts'
  import { compute_isosurface_geometries } from './geometry.ts'
  import { create_surface_requests } from './requests.ts'
  import { field_key, validate_scalars, validate_surface } from './provider.ts'
  import { get_isosurface_error_handler, type IsosurfaceErrorHandler } from './context.ts'
  import { record_stage, time_stage } from './profile.ts'
  import {
    prepare_geometry_grid,
    resolve_volume_window,
    sample_volume_at_positions,
  } from './sampling.ts'
  import {
    type VolumeProvider,
    type VolumetricData,
    type IsosurfaceSettings,
    type VolumeSource,
    DEFAULT_ISOSURFACE_SETTINGS,
    index_volumes,
    is_local_volume,
    MAX_CUBIC_GRID_POINTS,
  } from './types.ts'
  import { cubic_surface_volume } from './spline.ts'
  import SurfaceMaterial from './SurfaceMaterial.svelte'

  let {
    volumes = [],
    volume_provider,
    settings = DEFAULT_ISOSURFACE_SETTINGS,
    supercell = IDENTITY_3X3,
    on_error,
    building = $bindable(false),
  }: {
    // Volumetric fields (charge density, ESP, ...) that layers pick their geometry and color sources from, matched by volume id.
    volumes?: VolumeSource[]
    // Host callbacks for remote fields
    volume_provider?: VolumeProvider
    // Layers (isovalue, color, opacity, source volumes), wireframe toggle, halo and display range; defaults to DEFAULT_ISOSURFACE_SETTINGS.
    settings?: IsosurfaceSettings
    // Integer supercell matrix periodic surfaces span (color sampling wraps the original volume)
    supercell?: Matrix3x3
    // Geometry worker failures; defaults to the host's set_isosurface_error_handler
    on_error?: IsosurfaceErrorHandler
    // (output) true from a geometry rebuild's request until its surfaces are swapped in,
    // so a scene snapshot can wait for them (large grids mesh in a worker)
    building?: boolean
  } = $props()

  // Context is read once at init: Structure registers its handler before the scene mounts
  const context_on_error = get_isosurface_error_handler()

  // In-place geometry/colour updates bypass the <T> props Threlte watches, so on-demand
  // rendering needs an explicit invalidate to repaint
  const threlte = useThrelte()

  const provider_key = (provider?: object) => provider && identity_token(provider)
  const volume_by_id = $derived(index_volumes(volumes))
  // Missing geometry sources render nothing; they never borrow another volume's data.
  const resolved_layers = $derived(
    settings.layers.flatMap((layer) => {
      const volume = volume_by_id.get(layer.volume_id)
      const color_volume = layer.color_volume_id
        ? volume_by_id.get(layer.color_volume_id)
        : undefined
      return volume ? [{ ...layer, volume, color_volume, source: field_key(volume) }] : []
    }),
  )

  type ResolvedLayer = (typeof resolved_layers)[number]
  const interpolation = $derived(settings.interpolation ?? `linear`)
  // Its own derived: every threshold step replaces `settings`, which would rebuild the materials
  const surface_finish = $derived(settings.surface_finish)

  // === Prepared geometry grids ===
  // A volume's marching-cubes grid, cached across isovalue changes.
  type PreparedGrid = ReturnType<typeof prepare_geometry_grid> & { key: string }
  // Keyed by volume object so removed/replaced volumes release their grids to GC
  const prepared_cache = new WeakMap<VolumetricData, PreparedGrid>()

  // Prepared on the main thread (~4 ms at 300³): posting the source volume to the worker
  // instead structured-cloned all of it (216 MB, ~70 ms) just to be resampled there
  const prepared_grid = ({
    volume_id,
    isovalue,
    window,
    grid_key: key,
  }: SurfaceLevel): PreparedGrid => {
    const vol = volume_by_id.get(volume_id)
    if (!vol || !is_local_volume(vol)) throw new Error(`Missing local grid for ${volume_id}`)
    const cubic = interpolation === `cubic`
    // A requested window has coordinates in the original volume. Only a whole finite
    // field may use a smaller, surface-specific frame.
    const source = cubic ? cubic_surface_volume(vol, window ? 0 : Math.abs(isovalue)) : vol
    const cached = prepared_cache.get(source)
    if (cached?.key === key) return cached
    const prepared = time_stage(
      `prepare_geometry`,
      () => ({
        key,
        ...prepare_geometry_grid(source, window, cubic ? MAX_CUBIC_GRID_POINTS : undefined),
      }),
      ({ grid }) => ({ output_points: grid.values.length }),
    )
    prepared_cache.set(source, prepared)
    return prepared
  }

  const geometry_buffer_bytes = (geometry: BufferGeometry): number =>
    [`position`, `normal`, `color`].reduce(
      (total, name) => total + (geometry.getAttribute(name)?.array.byteLength ?? 0),
      geometry.getIndex()?.array.byteLength ?? 0,
    )

  // Keep the signed level that produced each mesh, even while a replacement is pending.
  type MeshEntry = {
    level: SurfaceLevel
    geometry: BufferGeometry
    lobes: BufferGeometry[]
    scalars?: Float32Array
    scalar_source?: string
    extrema?: Vec2
  }
  let active_entries = $state.raw<MeshEntry[]>([])
  // The key describes the colors already uploaded to this geometry. Only presence
  // affects the material, so moving a layer never requires rebuilding this map.
  const color_keys = new SvelteMap<BufferGeometry, string>()
  const by_layer = $derived(Map.groupBy(active_entries, ({ level }) => level.layer_idx))
  let raf_id = 0
  function report_failure(error: unknown) {
    console.error(`Isosurface geometry failed`, error)
    const report = on_error ?? context_on_error
    report?.(`Isosurface geometry failed: ${to_error(error).message}`)
  }
  const requests = create_surface_requests(() => {
    if (!raf_id) refresh()
  }, report_failure)

  function reset_surfaces() {
    cancelAnimationFrame(raf_id)
    raf_id = 0
    building = false
    requests.retain(new Set())
    completed_local.clear()
    for (const entry of active_entries) entry.geometry.dispose()
    active_entries = []
    color_keys.clear()
  }

  // The shared worker ends once no isosurface is mounted or awaits it
  $effect(() => {
    const unmount = compute_geometries_async.mount()
    return () => {
      reset_surfaces()
      unmount()
    }
  })

  // Only mirrored surfaces use the negative color. A zero level has no mirror.
  const lobe_color = (layer: ResolvedLayer, isovalue: number): string =>
    (layer.show_negative && isovalue < 0 && layer.negative_color) || layer.color

  // A local color grid can be sampled on any mesh. Only remote inputs affect host work.
  const groups = $derived(
    resolved_layers.map((layer, layer_idx) => {
      if (!layer.visible || !Number.isFinite(layer.isovalue)) return []
      const { volume, volume_id, color_volume: color, source } = layer
      const remote_color = color && !is_local_volume(color) ? color : undefined
      const remote = !is_local_volume(volume)
      const window = resolve_volume_window(volume, {
        display_range: settings.display_range,
        supercell,
        halo: settings.halo,
      })
      const grid_key = JSON.stringify([window, interpolation])
      const shared = { layer_idx, source, volume_id, remote, remote_color, window, grid_key }
      const host_key = remote && provider_key(volume_provider?.geometry)
      const signs = layer.show_negative && layer.isovalue !== 0 ? [1, -1] : [1]
      return signs.map((sign) => {
        const isovalue = sign * layer.isovalue
        const base_key = JSON.stringify([source, isovalue, grid_key, host_key])
        // Recoloring samples the same mesh again, so only this key has the remote color.
        const geo_key = remote_color
          ? JSON.stringify([
              base_key,
              field_key(remote_color),
              provider_key(volume_provider?.scalars),
            ])
          : base_key
        return { ...shared, key: `${layer_idx}:${sign}`, isovalue, base_key, geo_key }
      })
    }),
  )
  const surfaces = $derived(groups.flat())
  type SurfaceLevel = (typeof surfaces)[number]

  // Only a matching field and sign can remain visible during a replacement.
  function live_layer({ level }: MeshEntry) {
    const { layer_idx, source, key } = level
    return groups[layer_idx]?.some((item) => item.key === key && item.source === source)
      ? resolved_layers[layer_idx]
      : undefined
  }

  function needed_keys() {
    const live = new Set<string>()
    for (const { source, geo_key, base_key, remote } of surfaces) {
      live.add(geo_key).add(base_key)
      if (!remote && !requests.results.has(base_key)) live.add(source)
    }
    return live
  }

  async function remote_mesh(surface: SurfaceLevel, signal: AbortSignal) {
    const { volume_id, isovalue, remote_color, window, geo_key } = surface
    const geometry = volume_provider?.geometry
    if (!geometry) throw new Error(`Missing geometry provider for ${volume_id}`)
    const mesh = await geometry({
      volume_id,
      color_volume_id: remote_color?.id,
      isovalue,
      window: plain_copy(window),
      interpolation,
      signal,
    })
    signal.throwIfAborted()
    validate_surface(mesh)
    // The color field can change or be renamed while the mesh loads.
    return [{ ...mesh, scalars_key: remote_color && mesh.scalars && geo_key }]
  }

  // Post one grid per prepared region, including all its signed levels.
  const completed_local = new Map<number, SurfaceLevel[]>()
  async function local_meshes(levels: SurfaceLevel[], signal: AbortSignal) {
    const jobs = [...Map.groupBy(levels, prepared_grid)].map(([prepared, batch]) => ({
      ...prepared,
      surfaces: batch.map(({ base_key: token, isovalue }) => ({ token, isovalue })),
    }))
    const worker =
      can_create_worker() &&
      jobs.some(({ grid, clip }) => grid.values.length * (clip?.cells.length ?? 1) >= 200_000)
    const { surfaces: meshes } = worker
      ? await compute_geometries_async({ volumes: jobs }, {}, { signal })
      : compute_isosurface_geometries({ volumes: jobs })
    signal.throwIfAborted()
    for (const { marching_cubes_ms, positions } of meshes)
      record_stage(`marching_cubes`, marching_cubes_ms, {
        worker,
        vertices: positions.length / 3,
      })
    for (const [idx, group] of Map.groupBy(levels, (level) => level.layer_idx))
      completed_local.set(idx, group)
    const by_token = new Map(meshes.map((mesh) => [mesh.token, mesh]))
    // Missing tokens fail the batch length check. Empty meshes still carry their token.
    return levels.flatMap(({ base_key }) => by_token.get(base_key) ?? [])
  }

  function start_requests(live: Set<string>) {
    const { results } = requests
    const local = new Map<string, SurfaceLevel>()
    for (const surface of surfaces) {
      const { remote, base_key } = surface
      if (!live.has(base_key) || results.has(base_key)) continue
      if (remote) void requests.run(base_key, (signal) => remote_mesh(surface, signal))
      else local.set(base_key, surface)
    }
    // A worker or preparation failure belongs to its volume. Independent fields can paint.
    for (const [source, levels] of Map.groupBy(local.values(), (level) => level.source))
      void requests.run(
        source,
        (signal) => local_meshes(levels, signal),
        levels.map((level) => level.base_key),
      )

    for (const { base_key, geo_key, remote_color } of surfaces) {
      if (!remote_color || !live.has(geo_key) || results.has(geo_key)) continue
      const mesh = results.get(base_key)
      if (!mesh) continue
      void requests.run(geo_key, async (signal) => {
        if (!mesh.positions.length) return [mesh]
        const sample = volume_provider?.scalars
        if (!sample) throw new Error(`Missing scalar provider for ${remote_color.id}`)
        const scalars =
          mesh.scalars_key === geo_key
            ? mesh.scalars
            : await sample({
                volume_id: remote_color.id,
                positions: mesh.positions.slice(),
                signal,
              })
        signal.throwIfAborted()
        validate_scalars(scalars, mesh.positions.length / 3, remote_color.id)
        return [{ ...mesh, scalars }]
      })
    }
  }

  // A mirrored pair changes together. During a drag, a worker's intermediate threshold or
  // window of the same field shows until the latest one lands.
  function display_levels(group: SurfaceLevel[], idx: number) {
    const { results } = requests
    if (group.every(({ geo_key }) => results.get(geo_key))) return group
    const completed = completed_local.get(idx)
    if (
      completed?.length === group.length &&
      completed.every(
        ({ key, source, geo_key }, pos) =>
          key === group[pos].key && source === group[pos].source && results.get(geo_key),
      )
    )
      return completed
    return (
      by_layer
        .get(idx)
        ?.filter(live_layer)
        .map(({ level }) => level) ?? []
    )
  }

  function rebuild_geometries(live: Set<string>) {
    start_requests(live)
    const levels = groups.flatMap(display_levels)
    completed_local.clear()
    // Reserve each slot before reusing spare geometries. Duplicates may still be
    // showing different colors while their next samples load.
    const slots = new Map(levels.map((level) => [level.key, level]))
    if (
      levels.length === active_entries.length &&
      active_entries.every(({ level }) => slots.get(level.key)?.geo_key === level.geo_key)
    )
      return levels.length
    const reusable = Map.groupBy(active_entries, ({ level }) =>
      slots.get(level.key)?.base_key === level.base_key ? level.key : level.base_key,
    )
    const entries: MeshEntry[] = []
    let cache_hits = 0
    for (const level of levels) {
      const { geo_key, remote_color } = level
      const cached = (reusable.get(level.key) ?? reusable.get(level.base_key))?.shift()
      if (cached) cache_hits++
      if (cached?.level.geo_key === geo_key) {
        entries.push({ ...cached, level })
        continue
      }
      const mesh = requests.results.get(geo_key)
      if (!mesh?.positions.length) continue
      const geometry =
        cached?.geometry ??
        time_stage(
          `build_geometry`,
          () => indexed_mesh_geometry(mesh.positions, mesh.indices, mesh.normals),
          (built) => ({ buffer_bytes: built ? geometry_buffer_bytes(built) : 0 }),
        )
      if (!geometry) continue
      entries.push({
        level,
        geometry,
        lobes: cached?.lobes ?? (mesh.lobes ? draw_range_views(geometry, mesh.lobes) : []),
        scalars: remote_color && mesh.scalars,
        scalar_source: remote_color && field_key(remote_color),
      })
    }
    for (const unused of reusable.values()) {
      for (const { geometry } of unused) {
        color_keys.delete(geometry)
        geometry.dispose()
      }
    }
    // Outer shells first. The stable sort keeps both signs of a layer together.
    const fraction = ({ level }: MeshEntry) => {
      const { isovalue, volume } = resolved_layers[level.layer_idx]
      return isovalue / Math.max(volume.data_range.abs_max, 1e-30)
    }
    active_entries = entries.toSorted((left, right) => fraction(left) - fraction(right))
    return cache_hits
  }

  // Only walk the GPU buffers when profiling is enabled.
  function mesh_stats(cache_hits: number) {
    let [vertices, triangles, buffer_bytes] = [0, 0, 0]
    for (const { geometry } of active_entries) {
      vertices += geometry.getAttribute(`position`).count
      triangles += (geometry.getIndex()?.count ?? 0) / 3
      buffer_bytes += geometry_buffer_bytes(geometry)
    }
    return { entries: active_entries.length, cache_hits, vertices, triangles, buffer_bytes }
  }

  // Ignore style-only edits when scheduling geometry.
  const geo_sig = $derived(JSON.stringify(surfaces.map(({ key, geo_key }) => [key, geo_key])))

  function prune_requests(live: Set<string>) {
    for (const { level } of active_entries) live.add(level.base_key).add(level.geo_key)
    requests.retain(live)
  }

  function refresh() {
    const live = needed_keys()
    try {
      time_stage(`rebuild_total`, () => rebuild_geometries(live), mesh_stats)
    } catch (error) {
      report_failure(error)
    } finally {
      prune_requests(live)
      building = requests.busy || Boolean(raf_id)
      threlte.invalidate()
    }
  }

  $effect(() => {
    void geo_sig
    if (!untrack(() => volumes.length)) return untrack(reset_surfaces)
    untrack(() => prune_requests(needed_keys()))
    if (raf_id) return
    building = true
    raf_id = requestAnimationFrame(() => {
      raf_id = 0
      refresh()
    })
  })

  // === Cross-volume vertex coloring ===

  // Vertices and volumes share the structure coordinate frame
  const sample_entry_scalars = (entry: MeshEntry, color_vol: VolumetricData): Float32Array =>
    time_stage(`sample_scalars`, () => {
      const positions = entry.geometry.getAttribute(`position`).array as Float32Array
      return sample_volume_at_positions(color_vol, positions, {
        out_of_bounds: color_vol.periodic ? `clamp` : `fallback`,
        out: entry.scalars,
      })
    })

  function apply_vertex_colors() {
    for (const [layer_idx, entries] of by_layer) {
      const layer = resolved_layers[layer_idx]
      if (!layer) continue
      const { color_volume, color_scale = {} } = layer
      const source = color_volume && field_key(color_volume)
      const samples: { entry: MeshEntry; scalars: Float32Array }[] = []
      for (const entry of entries) {
        if (!live_layer(entry)) continue
        // Provider buffers stay read-only until their replacement is validated.
        if (entry.level.remote_color && entry.scalar_source !== source) continue
        if (!color_volume) {
          if (color_keys.delete(entry.geometry)) entry.geometry.deleteAttribute(`color`)
          entry.scalars = undefined
          entry.scalar_source = undefined
          continue
        }
        if (!entry.scalars || entry.scalar_source !== source) {
          if (!is_local_volume(color_volume)) continue
          entry.scalars = sample_entry_scalars(entry, color_volume)
          entry.scalar_source = source
          entry.extrema = undefined
        }
        samples.push({ entry, scalars: entry.scalars })
      }
      if (!color_volume || !samples.length) continue

      // Fit both lobes together, only when the scale needs an automatic endpoint.
      const value_range = resolve_value_range(color_scale, () =>
        compute_scalar_range(
          samples.map(
            ({ entry, scalars }) =>
              (entry.extrema ??= time_stage(`scalar_range`, () => scalar_extrema([scalars]))),
          ),
          { symmetric: is_signed_range(color_volume.data_range) ? true : `auto` },
        ),
      )
      for (const { entry, scalars } of samples) {
        const options = {
          color_scale,
          value_range,
          fallback_color: lobe_color(layer, entry.level.isovalue),
        }
        const color_key = value_key([
          entry.level.remote_color ? entry.level.geo_key : source,
          options,
        ])
        if (color_key === color_keys.get(entry.geometry)) continue
        time_stage(`apply_colormap`, () => set_vertex_colors(entry.geometry, scalars, options))
        color_keys.set(entry.geometry, color_key)
      }
    }
    threlte.invalidate()
  }

  // Ignore threshold drags until a new mesh is ready to color.
  const color_sig = $derived(
    value_key(
      resolved_layers.map(
        ({ color_volume, color_scale, color, negative_color }) =>
          color_volume && [field_key(color_volume), color_scale, color, negative_color],
      ),
    ),
  )

  $effect(() => {
    void color_sig
    const entries = active_entries.length
    untrack(() => time_stage(`recolor_total`, apply_vertex_colors, { entries }))
  })
</script>

<!-- Render each mesh entry; material props react to layer changes without geometry rebuilds -->
{#each active_entries as entry, rank (entry.level.key)}
  {const layer = $derived(live_layer(entry))}
  {#if layer}
    {const vertex_colored = $derived(color_keys.has(entry.geometry))}
    {const color = $derived(
      vertex_colored ? `#ffffff` : lobe_color(layer, entry.level.isovalue),
    )}
    {const opacity = $derived(layer.opacity)}
    {const transparent = $derived(opacity < 1)}
    <!-- Recreate materials when vertexColors toggles (needs shader recompile) -->
    {#key vertex_colored}
      {#if settings.wireframe}
        <T.Mesh geometry={entry.geometry} frustumCulled={false}>
          <T.MeshBasicMaterial
            {color}
            vertexColors={vertex_colored}
            wireframe
            {transparent}
            {opacity} />
        </T.Mesh>
      {:else}
        <!-- Transparent surfaces render back then front faces in two passes for correct
          blending; opaque ones need a single double-sided pass. A mirrored transparent pair
          gives every lobe of both signs one sort priority, so Three orders them back to
          front by their own bounds for the current camera (back-face pass first at a tie, as
          its meshes are created first). Each pass's material is shared by its lobes. Every
          surface is pre-split into lobes, so opacity changes never re-mesh it. -->
        {const sort_lobes = $derived(
          layer.opacity < 1 && layer.show_negative && layer.isovalue !== 0,
        )}
        {const pair = $derived(by_layer.get(entry.level.layer_idx))}
        {const layer_order = $derived(pair?.[1] === entry ? rank - 1 : rank)}
        {#each transparent ? [BackSide, FrontSide] : [DoubleSide] as side, pass_idx (side)}
          <SurfaceMaterial
            finish={surface_finish}
            {color}
            {opacity}
            {side}
            vertex_colors={vertex_colored}>
            {#snippet children(material)}
              <!-- Keyed by index: three drops a shader with the last mesh that uses it, so new
                meshes for each geometry would recompile it at every step of a drag -->
              {#each
                sort_lobes && entry.lobes.length
                  ? entry.lobes
                  : [entry.geometry] as geometry, lobe_idx (lobe_idx)
              }
                <T.Mesh
                  name="isosurface"
                  {geometry}
                  {material}
                  renderOrder={sort_lobes ? 2 * layer_order : 2 * rank + pass_idx}
                  frustumCulled={false} />
              {/each}
            {/snippet}
          </SurfaceMaterial>
        {/each}
      {/if}
    {/key}
  {/if}
{/each}
