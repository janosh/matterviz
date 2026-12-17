<script lang="ts">
  // Marching-cubes isosurface meshes for one or more volumes. Each layer picks a geometry
  // volume and optionally a color volume sampled at the vertices through a colormap (e.g.
  // density colored by ESP). Geometry and sampled scalars are cached, so colormap changes
  // only remap through the LUT and never rerun marching cubes.
  import { type Matrix3x3, IDENTITY_3X3 } from '../math.ts'
  import { plain_copy, to_error, value_key } from 'svelte-widgets/utils'
  import { resolve_value_range, to_color_scale_config } from '#lib/plot/core/scales.ts'
  import { draw_range_views, indexed_mesh_geometry } from '#lib/scene/geometry.svelte.ts'
  import { can_create_worker } from 'svelte-widgets/worker-client'
  import { T, useThrelte } from '@threlte/core'
  import { untrack } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { BackSide, type BufferGeometry, DoubleSide, FrontSide } from 'three/webgpu'
  import { compute_scalar_range, is_signed_range, set_vertex_colors } from './coloring.ts'
  import { compute_geometries_async } from './async-geometry.svelte.ts'
  import type { GeometryInput } from './geometry.ts'
  import { validate_surface } from './provider.ts'
  import { compute_isosurface_geometries } from './geometry.ts'
  import { get_isosurface_error_handler, type IsosurfaceErrorHandler } from './context.ts'
  import { record_stage, time_stage } from './profile.ts'
  import type { VolumeWindow } from './sampling.ts'
  import {
    prepare_geometry_grid,
    resolve_volume_window,
    sample_volume_at_positions,
  } from './sampling.ts'
  import type {
    IsosurfaceProvider,
    IsosurfaceResult,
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
    settings = DEFAULT_ISOSURFACE_SETTINGS,
    supercell = IDENTITY_3X3,
    on_error,
    building = $bindable(false),
  }: {
    // Volumetric fields (charge density, ESP, ...) that layers pick their geometry and color sources from, matched by volume id.
    volumes?: VolumeSource[]
    // Resolves remote geometry or remote color samples by ID. Local grids stay local.
    geometry_provider?: IsosurfaceProvider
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
  const report_error = (message: string): void => (on_error ?? context_on_error)?.(message)

  // In-place geometry/colour updates bypass the <T> props Threlte watches, so on-demand
  // rendering needs an explicit invalidate to repaint
  const threlte = useThrelte()

  type ResolvedLayer = IsosurfaceLayer & { volume: VolumeSource }
  const volume_by_id = $derived(index_volumes(volumes))
  // Missing geometry sources render nothing; they never borrow another volume's data.
  const resolved_layers = $derived(
    settings.layers.flatMap((layer): ResolvedLayer[] => {
      const volume = volume_by_id.get(layer.volume_id)
      return volume ? [{ ...layer, volume }] : []
    }),
  )

  // Stable identity tokens for volume objects so cache keys detect replacement
  let vol_id_counter = 0
  const vol_ids = new WeakMap<object, number>()
  const vol_id = (vol: object): number => {
    const identifier = vol_ids.get(vol) ?? ++vol_id_counter
    vol_ids.set(vol, identifier)
    return identifier
  }

  // Finite extraction window: always for periodic volumes (supercell + halo, or an explicit
  // display range), only an explicit crop for finite ones
  const effective_window = (vol: VolumeSource): VolumeWindow | null =>
    resolve_volume_window(vol, {
      display_range: settings.display_range,
      supercell,
      halo: settings.halo,
    })

  // === Prepared geometry grids ===
  // A volume's marching-cubes grid, cached across isovalue changes.
  type PreparedGrid = ReturnType<typeof prepare_geometry_grid> & { key: string }
  // Keyed by volume object so removed/replaced volumes release their grids to GC
  const prepared_cache = new WeakMap<VolumeSource, PreparedGrid>()

  const grid_key = (vol: VolumeSource): string =>
    JSON.stringify([effective_window(vol), settings.interpolation ?? `linear`])

  // Prepared on the main thread (~4 ms at 300³): posting the source volume to the worker
  // instead structured-cloned all of it (216 MB, ~70 ms) just to be resampled there
  const prepared_grid = (vol: VolumeSource, isovalue: number): PreparedGrid => {
    const start = performance.now()
    const key = grid_key(vol)
    if (!is_local_volume(vol)) throw new Error(`Missing geometry provider for ${vol.id}`)
    const window = effective_window(vol)
    const cubic = settings.interpolation === `cubic`
    // A requested window has coordinates in the original volume. Only a whole finite
    // field may use a smaller, surface-specific frame.
    const source = cubic ? cubic_surface_volume(vol, window ? 0 : Math.abs(isovalue)) : vol
    const cached = prepared_cache.get(source)
    if (cached?.key === key) return cached
    const prepared = {
      key,
      ...prepare_geometry_grid(source, window, cubic ? MAX_CUBIC_GRID_POINTS : undefined),
    }
    record_stage(`prepare_geometry`, performance.now() - start, {
      output_points: prepared.grid.values.length,
    })
    prepared_cache.set(source, prepared)
    return prepared
  }

  const geometry_buffer_bytes = (geometry: BufferGeometry): number =>
    [`position`, `normal`, `color`].reduce(
      (total, name) => total + (geometry.getAttribute(name)?.array.byteLength ?? 0),
      geometry.getIndex()?.array.byteLength ?? 0,
    )

  // Indexed BufferGeometry from marching-cubes output and its field-gradient normals (null
  // for empty surfaces)
  const build_geometry = (
    positions: Float32Array,
    indices: Uint32Array,
    normals: Float32Array,
  ): BufferGeometry | null =>
    time_stage(
      `build_geometry`,
      () => indexed_mesh_geometry(positions, indices, normals),
      (geometry) => ({ buffer_bytes: geometry ? geometry_buffer_bytes(geometry) : 0 }),
    )

  // === Mesh entry management ===
  // Each visible layer produces up to 2 entries (positive + optional negative lobe).
  type MeshEntry = {
    key: string // unique per (layer, sign) — template/each + colored_keys key
    geo_key: string // geometry signature — cache/reuse key
    layer_idx: number
    source: number // object identity of the field this surface belongs to
    borrowed_samples: boolean // only the provider may replace these samples
    sign: 1 | -1
    geometry: BufferGeometry
    // draw-range views of its disconnected lobes (empty for one lobe or too many)
    lobes: BufferGeometry[]
    render_order: number
    // Cached per-vertex scalars from the color-source volume, so colormap and
    // color-range changes only remap through the LUT without resampling
    scalars: Float32Array | null
    scalars_volume_id: number | null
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
  // A superseded build must never commit, even if a provider ignores its abort signal.
  let rebuild_generation = 0
  let rebuild_in_flight: Promise<void> | null = null
  // Aborting rejects this component's pending worker request; the shared client tears the
  // worker down once no caller awaits it, so an extraction nobody needs stops burning CPU
  let geometry_job: { abort: AbortController; volumes: Set<VolumeSource> } | undefined

  function cancel_geometry_worker(): void {
    geometry_job?.abort.abort(new Error(`Isosurface geometry job superseded`))
    geometry_job = undefined
  }

  // Share in-flight replies between duplicate layers and successive slider frames. Only
  // raw buffers are shared. Each layer owns its Three geometry, colors and disposal.
  const requests = new Map<
    string,
    { abort: AbortController; result: Promise<IsosurfaceResult> }
  >()
  function cancel_requests_except(keep?: Set<string>) {
    for (const [key, job] of requests) {
      if (keep?.has(key)) continue
      requests.delete(key)
      job.abort.abort()
    }
  }

  // Drop pending and in-flight rebuilds and dispose every geometry
  function reset_surfaces() {
    rebuild_generation++
    rebuild_in_flight = null
    cancelAnimationFrame(raf_id)
    raf_id = 0
    building = false
    cancel_geometry_worker()
    cancel_requests_except()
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
  const lobe_color = (layer: ResolvedLayer, sign: 1 | -1): string =>
    layer.show_negative && sign * layer.isovalue < 0 ? layer.negative_color : layer.color

  const color_vol_of = (layer: IsosurfaceLayer | undefined): VolumeSource | undefined =>
    layer?.color_volume_id != null ? volume_by_id.get(layer.color_volume_id) : undefined

  // A local color grid can be sampled on any mesh. Only remote inputs affect host work.
  const surfaces = $derived(
    resolved_layers.flatMap((layer, layer_idx) => {
      if (!layer.visible || !Number.isFinite(layer.isovalue)) return []
      const { volume } = layer
      const source = vol_id(volume)
      const color = color_vol_of(layer)
      const remote_color = color && !is_local_volume(color) ? color : undefined
      const remote = !is_local_volume(volume) || Boolean(remote_color)
      const host_key = remote && [
        geometry_provider && vol_id(geometry_provider),
        settings.quality ?? `fine`,
        remote_color && vol_id(remote_color),
      ]
      const grid = grid_key(volume)
      return mirror_signs(layer).map((sign) => {
        const isovalue = sign * layer.isovalue
        return {
          key: `${layer_idx}:${sign}`,
          layer_idx,
          sign,
          source,
          volume,
          isovalue,
          remote,
          remote_color,
          geo_key: value_key([volume.id, source, isovalue, grid, host_key]),
        }
      })
    }),
  )
  type PendingSurface = (typeof surfaces)[number]

  function request_surface({ geo_key, volume, isovalue, remote_color }: PendingSurface) {
    const existing = requests.get(geo_key)
    if (existing) return existing.result
    const provider = geometry_provider
    if (!provider)
      throw new Error(
        `Missing geometry provider for ${is_local_volume(volume) ? remote_color?.id : volume.id}`,
      )
    const abort = new AbortController()
    const result = provider({
      volume_id: volume.id,
      color_volume_id: remote_color?.id,
      isovalue,
      window: plain_copy(effective_window(volume)),
      interpolation: settings.interpolation ?? `linear`,
      quality: settings.quality ?? `fine`,
      signal: abort.signal,
    }).then((mesh) => {
      abort.signal.throwIfAborted()
      validate_surface(mesh, remote_color?.id)
      return mesh
    })
    requests.set(geo_key, { abort, result })
    return result
  }

  // Levels using the same field region share one worker input, including mirrored lobes.
  const geometry_jobs = (pending: PendingSurface[]): GeometryInput[`volumes`] =>
    [...Map.groupBy(pending, ({ volume, isovalue }) => prepared_grid(volume, isovalue))].map(
      ([prepared, levels]) => ({
        ...prepared,
        surfaces: levels.map(({ geo_key, isovalue }) => ({ token: geo_key, isovalue })),
      }),
    )

  // Large outputs go to the geometry worker; small ones are cheaper on the main thread than a
  // round trip. A periodic grid is one unit cell, tiled over its window's cells.
  const use_geometry_worker = (jobs: GeometryInput[`volumes`]): boolean =>
    typeof window !== `undefined` &&
    can_create_worker() &&
    jobs.some(({ grid, clip }) => grid.values.length * (clip?.cells.length ?? 1) >= 200_000)

  async function rebuild_geometries(
    layers: ResolvedLayer[],
    generation: number,
  ): Promise<void> {
    const profile_start = performance.now()
    const reusable = Map.groupBy(active_entries, ({ geo_key }) => geo_key)
    const pending = new Map<string, PendingSurface>()
    let cache_hits = 0
    const plans = surfaces.map((surface) => {
      const { key, geo_key, layer_idx, sign } = surface
      const cached = reusable.get(geo_key)?.pop()
      if (cached) {
        cache_hits++
        return { ...cached, key, layer_idx, sign }
      }
      pending.set(geo_key, surface)
      return surface
    })

    const results = new Map<string, IsosurfaceResult>()
    const { local = [], remote = [] } = Object.groupBy([...pending.values()], (surface) =>
      surface.remote ? `remote` : `local`,
    )
    const abort = new AbortController()
    try {
      const jobs = geometry_jobs(local)
      const worker = use_geometry_worker(jobs)
      if (worker) geometry_job = { abort, volumes: new Set(local.map(({ volume }) => volume)) }
      // Wait for the complete batch before allocating GPU resources. A rejected or obsolete
      // reply cannot partially replace the previous display.
      const extract_local = async () => {
        if (!jobs.length) return
        const input = { volumes: jobs }
        const response = worker
          ? await compute_geometries_async(input, {}, { signal: abort.signal })
          : compute_isosurface_geometries(input)
        for (const mesh of response.surfaces) {
          record_stage(`marching_cubes`, mesh.marching_cubes_ms, {
            worker,
            vertices: mesh.positions.length / 3,
          })
          results.set(mesh.token, mesh)
        }
      }
      await Promise.all([
        extract_local(),
        ...remote.map(async (surface) => {
          results.set(surface.geo_key, await request_surface(surface))
        }),
      ])
    } catch (error) {
      if (generation !== rebuild_generation || abort.signal.aborted) return
      abort.abort()
      cancel_requests_except()
      throw error
    } finally {
      if (geometry_job?.abort === abort) geometry_job = undefined
    }
    if (generation !== rebuild_generation || abort.signal.aborted) return
    requests.clear()

    // Render outer shells first so back/front passes interleave roughly back-to-front,
    // ranked by isovalue as a fraction of each volume's abs_max (comparable across volumes)
    const shell_fraction = ({ layer_idx }: MeshEntry): number => {
      const { isovalue, volume } = layers[layer_idx]
      return isovalue / Math.max(volume.data_range.abs_max, 1e-30)
    }
    const entries = plans
      .flatMap((plan): MeshEntry[] => {
        if (`geometry` in plan) return [plan]
        const { key, geo_key, layer_idx, sign, source, remote_color } = plan
        const mesh = results.get(geo_key)
        if (!mesh) return []
        const geometry = build_geometry(mesh.positions, mesh.indices, mesh.normals)
        if (!geometry) return []
        return [
          {
            key,
            geo_key,
            layer_idx,
            sign,
            source,
            geometry,
            lobes: mesh.lobes ? draw_range_views(geometry, mesh.lobes) : [],
            render_order: 0,
            borrowed_samples: Boolean(remote_color),
            scalars: remote_color ? (mesh.scalars ?? null) : null,
            scalars_volume_id: remote_color ? vol_id(remote_color) : null,
            color_key: null,
          },
        ]
      })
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
    threlte.invalidate()
  }

  // Geometry-relevant inputs as a string: a $derived string only notifies on change, so the
  // rebuild effect skips color-only updates (colors, opacity, colormap)
  const geo_sig = $derived(JSON.stringify(surfaces.map(({ key, geo_key }) => [key, geo_key])))

  // Start at most one rebuild per frame. Local-only worker jobs finish before a queued
  // rerun, so a slider drag still lands surfaces. Remote jobs are shared by signed level.
  function request_rebuild(): void {
    if (raf_id) return
    building = true
    raf_id = requestAnimationFrame(() => {
      raf_id = 0
      if (rebuild_in_flight) {
        // a reset (unmount, all volumes removed) drops the queued rerun too
        const generation = rebuild_generation
        void rebuild_in_flight.finally(() => {
          if (generation === rebuild_generation) request_rebuild()
        })
        return
      }
      const generation = rebuild_generation
      rebuild_in_flight = rebuild_geometries(resolved_layers, generation)
        // Worker or main-thread failure (e.g. a typed array too large to allocate)
        .catch((error) => {
          if (generation !== rebuild_generation) return
          console.error(`Isosurface geometry failed; keeping previous surfaces`, error)
          report_error(`Isosurface geometry failed: ${to_error(error).message}`)
        })
        .finally(() => {
          if (generation !== rebuild_generation) return
          rebuild_in_flight = null
          // a reset (unmount, all volumes removed) already cleared the flag; a rebuild
          // requested meanwhile has yet to run
          if (raf_id) return
          building = false
          // a frame after the swap (or a failed rebuild) lets a snapshot waiting on it finish
          threlte.invalidate()
        })
    })
  }

  $effect(() => {
    void geo_sig
    if (!untrack(() => volumes.length)) {
      untrack(reset_surfaces)
      return
    }
    if (requests.size) {
      // Only abort signed thresholds that have actually left the plan.
      rebuild_generation++
      rebuild_in_flight = null
      cancel_requests_except(new Set(untrack(() => surfaces.map(({ geo_key }) => geo_key))))
      cancel_geometry_worker()
    }
    // A worker job for a removed volume would only hold up the new surfaces.
    if (geometry_job) {
      const live = new Set(untrack(() => surfaces.map(({ volume }) => volume)))
      if ([...geometry_job.volumes].some((volume) => !live.has(volume)))
        cancel_geometry_worker()
    }
    request_rebuild()
  })

  // === Cross-volume vertex coloring ===

  // function schemes compare by source
  const to_key = (value: unknown): string =>
    JSON.stringify(value, (_, val) => (typeof val === `function` ? String(val) : val))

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
      vol_id(layer.volume) === entry.source &&
      mirror_signs(layer).includes(entry.sign)
      ? layer
      : undefined
  }

  function apply_vertex_colors(entries: MeshEntry[], layers: ResolvedLayer[]) {
    const profile_start = performance.now()
    const auto_scalars = new Map<number, Float32Array[]>()
    // First pass: (re)sample scalars for entries with a color source
    for (const entry of entries) {
      const layer = live_layer(entry, layers)
      if (!layer) continue
      const color_vol = color_vol_of(layer)
      // A pending change can fail or be reversed. Preserve the last remote samples and
      // their colors until the replacement mesh has been validated.
      if (
        entry.borrowed_samples &&
        (!color_vol || entry.scalars_volume_id !== vol_id(color_vol))
      )
        continue
      if (!color_vol) {
        if (entry.geometry.getAttribute(`color`)) entry.geometry.deleteAttribute(`color`)
        entry.scalars = null
        entry.scalars_volume_id = null
        entry.color_key = null
        colored_keys.delete(entry.key)
        continue
      }
      const color_vol_id = vol_id(color_vol)
      if (!entry.scalars || entry.scalars_volume_id !== color_vol_id) {
        if (!is_local_volume(color_vol)) continue
        entry.scalars = sample_entry_scalars(entry, color_vol)
        entry.scalars_volume_id = color_vol_id
      }
      const { value_range } = to_color_scale_config(layer.color_scale ?? {})
      if (value_range?.[0] == null || value_range[1] == null) {
        const scalars = auto_scalars.get(entry.layer_idx) ?? []
        scalars.push(entry.scalars)
        auto_scalars.set(entry.layer_idx, scalars)
      }
    }

    // Default value_range per layer: fit the scalars on its surfaces (both lobes), since
    // whole-volume ranges are dominated by extremes near nuclei. Signed sources stay
    // symmetric so diverging colormaps center on zero.
    const auto_ranges = new Map<number, [number, number]>()
    for (const [layer_idx, layer_scalars] of auto_scalars) {
      const layer = layers[layer_idx]
      const color_vol = color_vol_of(layer)
      auto_ranges.set(
        layer_idx,
        time_stage(`scalar_range`, () =>
          compute_scalar_range(layer_scalars, {
            symmetric: color_vol && is_signed_range(color_vol.data_range) ? true : `auto`,
          }),
        ),
      )
    }

    // Second pass: map scalars through the colormap LUT (the existing color attribute's
    // array is reused, so recolors cause no GPU buffer churn)
    for (const entry of entries) {
      const layer = live_layer(entry, layers)
      if (!layer) continue
      const color_vol = color_vol_of(layer)
      if (!color_vol || !entry.scalars || entry.scalars_volume_id !== vol_id(color_vol))
        continue
      const scalars = entry.scalars
      const color_scale = layer.color_scale ?? {}
      const options = {
        color_scale,
        value_range: resolve_value_range(
          color_scale,
          auto_ranges.get(entry.layer_idx) ?? [0, 1],
        ),
        fallback_color: lobe_color(layer, entry.sign),
      }
      // scalars are resampled in place only when the color volume changes, so its id stands in
      const color_key = to_key([entry.scalars_volume_id, options])
      if (color_key !== entry.color_key) {
        time_stage(`apply_colormap`, () => set_vertex_colors(entry.geometry, scalars, options))
        entry.color_key = color_key
      }
      colored_keys.add(entry.key)
    }
    record_stage(`recolor_total`, performance.now() - profile_start, {
      entries: entries.length,
    })
    threlte.invalidate()
  }

  // Color-relevant layer props incl. the color volume's identity (replacing it resamples) but
  // no geometry fields, so isovalue drags don't remap colors every tick
  let color_sig = $derived(
    resolved_layers
      .map((layer) => {
        const color_vol = color_vol_of(layer)
        return [
          layer.color_volume_id ?? ``,
          color_vol ? vol_id(color_vol) : ``,
          to_key(layer.color_scale ?? ``),
          layer.color,
          layer.negative_color,
        ].join(`.`)
      })
      .join(`|`),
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
    {@const color = vertex_colored ? `#ffffff` : lobe_color(layer, entry.sign)}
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
