<script lang="ts">
  // Marching-cubes isosurface meshes for one or more volumes. Each layer picks a geometry
  // volume and optionally a color volume sampled at the vertices through a colormap (e.g.
  // density colored by ESP). Geometry and sampled scalars are cached, so colormap changes
  // only remap through the LUT and never rerun marching cubes.
  import { type Matrix3x3, IDENTITY_3X3 } from '../math.ts'
  import { identity_token, plain_copy, to_error, value_key } from 'svelte-widgets/utils'
  import { resolve_value_range } from '#lib/plot/core/scales.ts'
  import { draw_range_views, indexed_mesh_geometry } from '#lib/scene/geometry.svelte.ts'
  import { can_create_worker } from 'svelte-widgets/worker-client'
  import { T, useThrelte } from '@threlte/core'
  import { untrack } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { BackSide, type BufferGeometry, DoubleSide, FrontSide } from 'three/webgpu'
  import { compute_scalar_range, is_signed_range, set_vertex_colors } from './coloring.ts'
  import { compute_geometries_async } from './async-geometry.svelte.ts'
  import { compute_isosurface_geometries, type GeometryResult } from './geometry.ts'
  import { create_surface_requests } from './requests.ts'
  import { validate_scalars, validate_surface } from './provider.ts'
  import { get_isosurface_error_handler, type IsosurfaceErrorHandler } from './context.ts'
  import { record_stage, time_stage } from './profile.ts'
  import {
    prepare_geometry_grid,
    resolve_volume_window,
    sample_volume_at_positions,
  } from './sampling.ts'
  import type {
    IsosurfaceProvider,
    ScalarProvider,
    VolumetricData,
    IsosurfaceLayer,
    IsosurfaceSettings,
    VolumeSource,
  } from './types.ts'
  import {
    DEFAULT_ISOSURFACE_SETTINGS,
    index_volumes,
    is_local_volume,
    MAX_CUBIC_GRID_POINTS,
  } from './types.ts'
  import { cubic_surface_volume } from './spline.ts'
  import SurfaceMaterial from './SurfaceMaterial.svelte'

  let {
    volumes = [],
    geometry_provider,
    scalar_provider,
    settings = DEFAULT_ISOSURFACE_SETTINGS,
    supercell = IDENTITY_3X3,
    on_error,
    building = $bindable(false),
  }: {
    // Volumetric fields (charge density, ESP, ...) that layers pick their geometry and color sources from, matched by volume id.
    volumes?: VolumeSource[]
    // Resolve remote meshes by ID, including any remote colors on those meshes.
    geometry_provider?: IsosurfaceProvider
    scalar_provider?: ScalarProvider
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

  // Both replacing a field and retargeting the same metadata object invalidate its samples.
  const provider_key = (provider?: object) => provider && identity_token(provider)
  const field_key = (volume: VolumeSource) => `${identity_token(volume)}:${volume.id}`
  type ResolvedLayer = IsosurfaceLayer & {
    volume: VolumeSource
    color_volume?: VolumeSource
    source: string
  }
  const volume_by_id = $derived(index_volumes(volumes))
  // Missing geometry sources render nothing; they never borrow another volume's data.
  const resolved_layers = $derived(
    settings.layers.flatMap((layer): ResolvedLayer[] => {
      const volume = volume_by_id.get(layer.volume_id)
      const color_volume = layer.color_volume_id
        ? volume_by_id.get(layer.color_volume_id)
        : undefined
      return volume ? [{ ...layer, volume, color_volume, source: field_key(volume) }] : []
    }),
  )

  const interpolation = $derived(settings.interpolation ?? `linear`)
  const quality = $derived(settings.quality ?? `fine`)

  // === Prepared geometry grids ===
  // A volume's marching-cubes grid, cached across isovalue changes.
  type PreparedGrid = ReturnType<typeof prepare_geometry_grid> & { key: string }
  // Keyed by volume object so removed/replaced volumes release their grids to GC
  const prepared_cache = new WeakMap<VolumeSource, PreparedGrid>()

  // Prepared on the main thread (~4 ms at 300³): posting the source volume to the worker
  // instead structured-cloned all of it (216 MB, ~70 ms) just to be resampled there
  const prepared_grid = ({
    volume: vol,
    isovalue,
    window,
    grid_key: key,
  }: PendingSurface): PreparedGrid => {
    if (!is_local_volume(vol)) throw new Error(`Missing geometry provider for ${vol.id}`)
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

  // === Mesh entry management ===
  // Each visible layer produces up to 2 entries (positive + optional negative lobe).
  type MeshEntry = {
    key: string // unique per (layer, sign) — template/each + colored_keys key
    geo_key: string // geometry signature — cache/reuse key
    layer_idx: number
    source: string // field the displayed mesh belongs to
    sign: 1 | -1
    isovalue: number // signed threshold of the displayed mesh, even during a failed edit
    geometry: BufferGeometry
    // draw-range views of its disconnected lobes (empty for one lobe or too many)
    lobes: BufferGeometry[]
    render_order: number
    // Cached per-vertex scalars from the color-source volume, so colormap and
    // color-range changes only remap through the LUT without resampling
    scalars: Float32Array | null
    scalar_source?: string
    borrowed: boolean
    // inputs of the current vertex colors, so a rebuild skips remapping unchanged entries
    color_key: string | null
  }
  // $state.raw: entries hold Three.js objects that must not be proxied; the array
  // is replaced wholesale on rebuild so the template stays reactive.
  let active_entries = $state.raw<MeshEntry[]>([])
  // keys of entries that currently carry a vertex-color attribute (drives
  // vertexColors on materials reactively without proxying entries)
  const colored_keys = new SvelteSet<string>()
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
    requests.retain(new Set(), [])
    completed_local.clear()
    for (const entry of active_entries) entry.geometry.dispose()
    active_entries = []
    colored_keys.clear()
  }

  // The shared worker ends once no isosurface is mounted or awaits it
  $effect(() => {
    const unmount = compute_geometries_async.mount()
    return () => {
      reset_surfaces()
      unmount()
    }
  })

  // Any finite isovalue draws: 0 is a signed field's nodal surface and a negative value its
  // negative lobe. show_negative mirrors the surface at -isovalue, which at 0 is the same one.
  const mirror_signs = (layer: ResolvedLayer): readonly (1 | -1)[] =>
    layer.show_negative && layer.isovalue !== 0 ? [1, -1] : [1]
  // A mirrored pair colours each lobe by the sign of the value it is drawn at (with a negative
  // isovalue the mirror is the positive lobe); a lone surface always takes `color`
  const lobe_color = (layer: ResolvedLayer, isovalue: number): string =>
    layer.show_negative && isovalue < 0 ? layer.negative_color : layer.color

  // A local color grid can be sampled on any mesh. Only remote inputs affect host work.
  const groups = $derived(
    resolved_layers.map((layer, layer_idx) => {
      if (!layer.visible || !Number.isFinite(layer.isovalue)) return []
      const { volume, color_volume: color, source } = layer
      const remote_color = color && !is_local_volume(color) ? color : undefined
      const remote = !is_local_volume(volume)
      // A remote mesh includes its remote colors. A local mesh can be recolored
      // independently, so only its sampling key depends on that provider.
      const window = resolve_volume_window(volume, {
        display_range: settings.display_range,
        supercell,
        halo: settings.halo,
      })
      const grid_key = JSON.stringify([window, interpolation])
      const shared = { layer_idx, source, volume, remote, remote_color, window, grid_key }
      const color_key = remote_color && field_key(remote_color)
      const host_key = remote && [provider_key(geometry_provider), quality, color_key]
      return mirror_signs(layer).map((sign) => {
        const isovalue = sign * layer.isovalue
        const base_key = JSON.stringify([source, isovalue, grid_key, host_key])
        const geo_key =
          !remote && remote_color
            ? JSON.stringify([base_key, color_key, provider_key(scalar_provider)])
            : base_key
        return { ...shared, key: `${layer_idx}:${sign}`, sign, isovalue, base_key, geo_key }
      })
    }),
  )
  const surfaces = $derived(groups.flat())
  type PendingSurface = (typeof surfaces)[number]

  // If either sign failed, the other has no consumer unless another layer needs it.
  function needed_keys() {
    const live = new Set<string>()
    const { results } = requests
    for (const group of groups) {
      const broken = group.find(
        ({ geo_key, base_key }) =>
          results.get(geo_key) === null || results.get(base_key) === null,
      )
      if (broken) {
        live.add(broken.base_key)
        if (results.get(broken.geo_key) === null) live.add(broken.geo_key)
        continue
      }
      for (const { source, geo_key, base_key, remote } of group) {
        live.add(geo_key)
        live.add(base_key)
        if (!remote && !results.has(base_key)) live.add(source)
      }
    }
    return live
  }

  async function remote_mesh(surface: PendingSurface, signal: AbortSignal) {
    const { volume, isovalue, remote_color, window } = surface
    if (!geometry_provider) throw new Error(`Missing geometry provider for ${volume.id}`)
    const mesh = await geometry_provider({
      volume_id: volume.id,
      color_volume_id: remote_color?.id,
      isovalue,
      window: plain_copy(window),
      interpolation,
      quality,
      signal,
    })
    signal.throwIfAborted()
    validate_surface(mesh, remote_color?.id)
    return [mesh]
  }

  // Post one grid per prepared region, including all its signed levels.
  const completed_local = new Map<number, PendingSurface[]>()
  function local_meshes(levels: PendingSurface[], signal: AbortSignal) {
    const jobs = [...Map.groupBy(levels, prepared_grid)].map(([prepared, batch]) => ({
      ...prepared,
      surfaces: batch.map(({ base_key: token, isovalue }) => ({ token, isovalue })),
    }))
    const worker =
      typeof window !== `undefined` &&
      can_create_worker() &&
      jobs.some(({ grid, clip }) => grid.values.length * (clip?.cells.length ?? 1) >= 200_000)
    const collect = ({ surfaces: meshes }: GeometryResult) => {
      signal.throwIfAborted()
      const by_token = new Map(meshes.map((mesh) => [mesh.token, mesh]))
      for (const mesh of meshes) {
        record_stage(`marching_cubes`, mesh.marching_cubes_ms, {
          worker,
          vertices: mesh.positions.length / 3,
        })
      }
      if (worker) {
        for (const [idx, group] of Map.groupBy(levels, (level) => level.layer_idx))
          completed_local.set(idx, group)
      }
      // Missing tokens fail the batch length check. Empty meshes still carry their token.
      return levels.flatMap(({ base_key }) => by_token.get(base_key) ?? [])
    }
    return worker
      ? compute_geometries_async({ volumes: jobs }, {}, { signal }).then(collect)
      : collect(compute_isosurface_geometries({ volumes: jobs }))
  }

  function start_requests(live: Set<string>) {
    const { results } = requests
    const local = new Map<string, PendingSurface>()
    for (const surface of surfaces) {
      const { remote, base_key } = surface
      if (!live.has(base_key) || results.has(base_key)) continue
      if (remote)
        void requests.run(base_key, [base_key], (signal) => remote_mesh(surface, signal))
      else local.set(base_key, surface)
    }
    // A worker or preparation failure belongs to its volume. Independent fields can paint.
    for (const [source, levels] of Map.groupBy(local.values(), (level) => level.source))
      void requests.run(
        source,
        levels.map((level) => level.base_key),
        (signal) => local_meshes(levels, signal),
      )

    for (const { base_key, geo_key, remote_color, remote } of surfaces) {
      if (remote || !remote_color || !live.has(geo_key) || results.has(geo_key)) continue
      const mesh = results.get(base_key)
      if (!mesh) continue
      void requests.run(geo_key, [geo_key], async (signal) => {
        if (!mesh.positions.length) return [mesh]
        if (!scalar_provider) throw new Error(`Missing scalar provider for ${remote_color.id}`)
        const scalars = await scalar_provider({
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

  function rebuild_geometries(live: Set<string>) {
    const profile_start = performance.now()
    start_requests(live)
    const { results } = requests
    const layers = resolved_layers
    // A mirrored pair is a single display unit. Keep it intact while either sign is
    // missing, without making other layers wait for this pair.
    const waiting = new Set<number>()
    const plans: PendingSurface[] = []
    for (const [idx, group] of groups.entries()) {
      if (group.every(({ geo_key }) => results.get(geo_key))) {
        plans.push(...group)
        continue
      }
      // A completed worker frame can paint while a drag queues its newest threshold.
      const completed = completed_local.get(idx)
      if (
        completed?.length === group.length &&
        completed.every(
          (surface, pos) =>
            surface.sign === group[pos].sign &&
            surface.source === group[pos].source &&
            !group[pos].remote_color &&
            surface.grid_key === group[pos].grid_key &&
            results.get(surface.geo_key),
        )
      )
        plans.push(...completed)
      else waiting.add(idx)
    }
    completed_local.clear()
    const kept_entries = active_entries.filter(
      (entry) => waiting.has(entry.layer_idx) && live_layer(entry, layers),
    )
    if (!plans.length && kept_entries.length === active_entries.length) return
    const reusable = Map.groupBy(
      active_entries.filter((entry) => !waiting.has(entry.layer_idx)),
      ({ geo_key }) => geo_key,
    )
    let cache_hits = 0
    // Render outer shells first so back/front passes interleave roughly back-to-front,
    // ranked by isovalue as a fraction of each volume's abs_max (comparable across volumes)
    const shell_fraction = ({ layer_idx }: MeshEntry): number => {
      const { isovalue, volume } = layers[layer_idx]
      return isovalue / Math.max(volume.data_range.abs_max, 1e-30)
    }
    const entries = plans
      .flatMap((plan): MeshEntry[] => {
        const { key, geo_key, layer_idx, sign, source, remote_color } = plan
        // Keep duplicate layers in display order so unrelated updates never swap their buffers.
        const cached = reusable.get(geo_key)?.shift()
        if (cached) {
          cache_hits++
          return [{ ...cached, key, layer_idx, sign }]
        }
        const mesh = results.get(geo_key)
        if (!mesh) return []
        const geometry = time_stage(
          `build_geometry`,
          () => indexed_mesh_geometry(mesh.positions, mesh.indices, mesh.normals),
          (built) => ({ buffer_bytes: built ? geometry_buffer_bytes(built) : 0 }),
        )
        if (!geometry) return []
        return [
          {
            key,
            geo_key,
            layer_idx,
            sign,
            source,
            isovalue: plan.isovalue,
            geometry,
            lobes: mesh.lobes ? draw_range_views(geometry, mesh.lobes) : [],
            render_order: 0,
            scalars: remote_color ? (mesh.scalars ?? null) : null,
            scalar_source: remote_color && field_key(remote_color),
            borrowed: Boolean(remote_color),
            color_key: null,
          },
        ]
      })
      .concat(kept_entries)
      .toSorted((entry_a, entry_b) => shell_fraction(entry_a) - shell_fraction(entry_b))
    entries.forEach((entry, rank) => (entry.render_order = rank * 2))

    // Dispose old geometries that were not reused, then swap in the new list
    const kept = new Set(entries.map((entry) => entry.geometry))
    for (const entry of active_entries) {
      if (!kept.has(entry.geometry)) entry.geometry.dispose()
    }
    // Reused geometries keep their color attribute; the color effect colors new ones
    colored_keys.clear()
    for (const entry of entries) {
      if (entry.geometry.getAttribute(`color`)) colored_keys.add(entry.key)
    }
    active_entries = entries
    let [vertices, triangles, buffer_bytes] = [0, 0, 0]
    for (const entry of entries) {
      vertices += entry.geometry.getAttribute(`position`).count
      triangles += (entry.geometry.getIndex()?.count ?? 0) / 3
      buffer_bytes += geometry_buffer_bytes(entry.geometry)
    }
    record_stage(`rebuild_total`, performance.now() - profile_start, {
      entries: entries.length,
      cache_hits,
      vertices,
      triangles,
      buffer_bytes,
    })
  }

  // Ignore style-only edits when scheduling geometry.
  const geo_sig = $derived(JSON.stringify(surfaces.map(({ key, geo_key }) => [key, geo_key])))

  function prune_requests(live: Set<string>) {
    requests.retain(
      live,
      active_entries.map((entry) => entry.geo_key),
    )
  }

  function refresh() {
    const live = needed_keys()
    try {
      rebuild_geometries(live)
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
        out: entry.scalars ?? undefined,
      })
    })

  // While a replacement is pending or failed, a layer index alone cannot identify its field.
  function live_layer(entry: MeshEntry, layers: ResolvedLayer[]) {
    const layer = layers[entry.layer_idx]
    return layer?.visible &&
      Number.isFinite(layer.isovalue) &&
      layer.source === entry.source &&
      mirror_signs(layer).includes(entry.sign)
      ? layer
      : undefined
  }

  function apply_vertex_colors(entries: MeshEntry[], layers: ResolvedLayer[]) {
    const profile_start = performance.now()
    const live = entries.filter((entry) => {
      const layer = live_layer(entry, layers)
      return layer && (layer.color_volume || entry.scalar_source)
    })
    for (const [layer_idx, group] of Map.groupBy(live, (entry) => entry.layer_idx)) {
      const layer = layers[layer_idx]
      const { color_volume, color_scale = {} } = layer
      const source = color_volume && field_key(color_volume)
      const samples: { entry: MeshEntry; scalars: Float32Array }[] = []
      for (const entry of group) {
        // Borrowed colors stay intact until the replacement mesh has been validated.
        if (entry.borrowed && entry.scalar_source !== source) continue
        if (!color_volume) {
          entry.geometry.deleteAttribute(`color`)
          entry.scalars = null
          entry.color_key = null
          entry.scalar_source = undefined
          colored_keys.delete(entry.key)
          continue
        }
        if (!entry.scalars || entry.scalar_source !== source) {
          if (!is_local_volume(color_volume)) continue
          entry.scalars = sample_entry_scalars(entry, color_volume)
          entry.scalar_source = source
        }
        samples.push({ entry, scalars: entry.scalars })
      }
      if (!color_volume || !samples.length) continue

      // Fit both lobes together, only when the scale needs an automatic endpoint.
      const value_range = resolve_value_range(color_scale, () =>
        time_stage(`scalar_range`, () =>
          compute_scalar_range(
            samples.map(({ scalars }) => scalars),
            { symmetric: is_signed_range(color_volume.data_range) ? true : `auto` },
          ),
        ),
      )
      for (const { entry, scalars } of samples) {
        const options = {
          color_scale,
          value_range,
          fallback_color: lobe_color(layer, entry.isovalue),
        }
        const color_key = value_key([source, options])
        if (color_key === entry.color_key) continue
        time_stage(`apply_colormap`, () => set_vertex_colors(entry.geometry, scalars, options))
        entry.color_key = color_key
        colored_keys.add(entry.key)
      }
    }
    record_stage(`recolor_total`, performance.now() - profile_start, {
      entries: entries.length,
    })
    threlte.invalidate()
  }

  // Color-relevant layer props incl. the color volume's identity (replacing it resamples) but
  // no geometry fields, so isovalue drags don't remap colors every tick
  const color_sig = $derived(
    value_key(
      resolved_layers.map(
        ({ color_volume, color_scale, color, negative_color }) =>
          color_volume && [field_key(color_volume), color_scale, color, negative_color],
      ),
    ),
  )

  // Apply/refresh vertex colors when entries are rebuilt or color props change
  $effect(() => {
    void color_sig
    const entries = active_entries
    untrack(() => apply_vertex_colors(entries, resolved_layers))
  })
</script>

<!-- Render each mesh entry; material props react to layer changes without geometry rebuilds -->
{#each active_entries as entry (entry.key)}
  {@const layer = live_layer(entry, resolved_layers)}
  {#if layer}
    {@const vertex_colored = colored_keys.has(entry.key)}
    {@const color = vertex_colored ? `#ffffff` : lobe_color(layer, entry.isovalue)}
    {@const opacity = layer.opacity}
    {@const transparent = opacity < 1}
    <!-- Recreate materials when vertexColors toggles (needs shader recompile) -->
    {#key vertex_colored}
      {#if settings.wireframe}
        <T.Mesh geometry={entry.geometry} frustumCulled={false}>
          <T.MeshBasicMaterial
            {color}
            vertexColors={vertex_colored}
            wireframe
            {transparent}
            {opacity}
          />
        </T.Mesh>
      {:else}
        <!-- Transparent surfaces render back then front faces in two passes for correct
          blending; opaque ones need a single double-sided pass. A mirrored transparent pair
          gives every lobe of both signs one sort priority, so Three orders them back to
          front by their own bounds for the current camera (back-face pass first at a tie, as
          its meshes are created first). Each pass's material is shared by its lobes. Every
          surface is pre-split into lobes, so opacity changes never re-mesh it. -->
        {@const sort_lobes = layer.opacity < 1 && layer.show_negative && layer.isovalue !== 0}
        {@const layer_order = Math.min(
          ...active_entries
            .filter((other) => other.layer_idx === entry.layer_idx)
            .map((other) => other.render_order),
        )}
        {#each transparent ? [BackSide, FrontSide] : [DoubleSide] as side, pass_idx (side)}
          <SurfaceMaterial
            finish={settings.surface_finish}
            {color}
            {opacity}
            {side}
            vertex_colors={vertex_colored}
          >
            {#snippet children(material)}
              {#each sort_lobes && entry.lobes.length ? entry.lobes : [entry.geometry] as geometry (geometry)}
                <T.Mesh
                  name="isosurface"
                  {geometry}
                  {material}
                  renderOrder={sort_lobes ? layer_order : entry.render_order + pass_idx}
                  frustumCulled={false}
                />
              {/each}
            {/snippet}
          </SurfaceMaterial>
        {/each}
      {/if}
    {/key}
  {/if}
{/each}
