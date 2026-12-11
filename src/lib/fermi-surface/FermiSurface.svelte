<script lang="ts">
  import ExportPane from '#lib/io/ExportPane.svelte'
  import { figure_sources, json_source } from 'svelte-widgets/export'
  import type { MaterialSource } from '#lib/file-viewer/open.ts'
  import type { BrillouinZoneData } from '#lib/brillouin/index.ts'
  import BrillouinZoneTooltip from '#lib/brillouin/BrillouinZoneTooltip.svelte'
  import { compute_brillouin_zone, KPATH_COLORS } from '#lib/brillouin/index.ts'
  import { reciprocal_lattice, type Vec2, type Vec3 } from '#lib/math.ts'
  import { normalize_show_controls } from '#lib/controls.ts'
  import EmptyState from 'svelte-widgets/EmptyState.svelte'
  import type { Spinner } from 'svelte-widgets'
  import ViewerError from '#lib/layout/ViewerError.svelte'
  import { derived_error_notice } from '#lib/layout/error-notice.svelte.ts'
  import LiveMessage from 'svelte-widgets/LiveMessage.svelte'
  import TaskStatus from 'svelte-widgets/TaskStatus.svelte'
  import { create_material_loader } from '#lib/file-viewer/material-loader.svelte.ts'
  import type { FileLoadCallback } from '#lib/io/index.ts'
  import { ViewerChrome, type SceneViewerProps } from '#lib/layout/index.ts'
  import { PlotTooltip } from '#lib/plot/index.ts'
  import {
    create_renderer,
    key_walk_root,
    wheel_zoom_gate,
    model_export_items,
    webgpu_available,
  } from '#lib/scene/index.ts'
  import { DEFAULTS } from '#lib/settings.ts'
  import ColorBar from '#lib/plot/core/components/ColorBar.svelte'
  import { resolve_color_scale } from '#lib/plot/core/scales.ts'
  import type { Crystal } from '#lib/structure/index.ts'
  import { Canvas } from '@threlte/core'
  import { type ComponentProps, type Snippet, untrack } from 'svelte'
  import type { Camera, Scene } from 'three/webgpu'
  import { detect_irreducible_bz, preview_interpolation_factor } from './compute.ts'
  import * as extraction from './extract-async.ts'
  import FermiSurfaceControls from './FermiSurfaceControls.svelte'
  import FermiSurfaceScene from './FermiSurfaceScene.svelte'
  import FermiSurfaceTooltip from './FermiSurfaceTooltip.svelte'
  import { property_label, resolve_color_property } from './constants.ts'
  import {
    available_property_names,
    property_value_range,
    visible_isosurfaces,
  } from './geometry.ts'
  import {
    fermi_surface_to_json,
    normalize_band_grid,
    normalize_fermi_surface,
  } from './parse.ts'
  import type { BandGridJson, FermiSurfaceJson } from './parse.ts'
  import { chain_handlers, to_error } from 'svelte-widgets/utils'
  import { can_create_worker } from 'svelte-widgets/worker-client'
  import { viewer_keys } from 'svelte-widgets/attachments'
  import { mark_pin } from '#lib/tooltip/pin.svelte.ts'
  import { reset_scene_cameras } from '#lib/scene/camera-reset.ts'
  import type {
    BandGridData,
    FermiControlName,
    FermiErrorData,
    FermiFileLoadData,
    FermiHover,
    FermiHoverData,
    FermiSurfaceData,
    FermiSurfaceSettings,
    FermiTooltipProp,
    SpinChannel,
  } from './types.ts'
  import { is_fermi_surface_data } from './types.ts'

  let {
    fermi_data = $bindable(),
    band_data = $bindable(),
    structure,
    bz_data = $bindable(),
    // Chemical potential offset from the Fermi level in eV; changing it re-extracts the surface from `band_data`.
    mu: mean = $bindable(DEFAULTS.fermi.mu),
    controls_open = $bindable(false),
    color_property = $bindable(), // a choice; unset follows the data (see resolve_color_property)
    // Color scale for colored properties: a d3 scheme name (e.g. interpolatePlasma) or a { type, scheme, value_range, palette_range } config.
    color_scale = $bindable(DEFAULTS.fermi.color_scale),
    property_name = $bindable(),
    color_bar = {},
    slice_plane,
    k_marker = null,
    k_path,
    wigner_seitz = false,
    previewing = false,
    custom_property_label,
    // Surface rendering: `solid`, `wireframe` or `transparent`.
    representation = $bindable(DEFAULTS.fermi.representation),
    // Opacity of the Fermi surface sheets (0 to 1).
    surface_opacity = $bindable(DEFAULTS.fermi.surface_opacity),
    selected_bands = $bindable(),
    isolated_band = $bindable(null),
    selected_spins,
    // Draw the Brillouin zone around the surface.
    show_bz = $bindable(DEFAULTS.fermi.show_bz),
    // Opacity of the Brillouin zone faces (0 to 1).
    bz_opacity = $bindable(DEFAULTS.fermi.bz_opacity),
    // Draw the reciprocal lattice vectors.
    show_vectors = $bindable(DEFAULTS.fermi.show_vectors),
    // Tile an irreducible surface across the full Brillouin zone (skipped for very dense meshes). Switched on automatically for irreducible data.
    tile_bz = $bindable(DEFAULTS.fermi.tile_bz),
    // Cut the surface with a plane to reveal its interior.
    clip_enabled = $bindable(DEFAULTS.fermi.clip_enabled),
    // Axis (`x`, `y` or `z`) the clipping plane is normal to.
    clip_axis = $bindable(DEFAULTS.fermi.clip_axis),
    // Clipping plane offset along `clip_axis`, from -1 to 1 as a fraction of the zone extent.
    clip_position = $bindable(DEFAULTS.fermi.clip_position),
    // Keep the other side of the clipping plane.
    clip_flip = $bindable(DEFAULTS.fermi.clip_flip),
    // Band-grid upsampling factor (0 to 5): higher is smoother but slower, 0 refines coarse k-meshes automatically to about 48 points per axis.
    interpolation_factor = $bindable(DEFAULTS.fermi.interpolation_factor),
    // Camera projection: `perspective` or `orthographic`.
    camera_projection = $bindable(DEFAULTS.fermi.camera_projection),
    show_controls,
    fullscreen = $bindable(false),
    wrapper = $bindable(),
    width = $bindable(0),
    height = $bindable(0),
    hovered = $bindable(false),
    dragover = $bindable(false),
    allow_file_drop = true,
    source,
    spinner_props = {},
    loading = $bindable(false),
    error_msg = $bindable(),
    children,
    tooltip,
    on_file_drop,
    on_file_load,
    on_error,
    on_fullscreen_change,
    on_point_hover,
    export_formats,
    export_filename,
    on_export,
    scene_controls = {},
    ...rest
  }: Partial<FermiSurfaceSettings> &
    SceneViewerProps<
      FermiControlName,
      { fermi_data?: FermiSurfaceData; bz_data?: BrillouinZoneData }
    > & {
      // Both accept the typed-array form `parse_fermi_file` returns and the JSON form (plain
      // `vertices`/`faces` rows, nested energies) that Python widget traits can carry
      fermi_data?: FermiSurfaceData | FermiSurfaceJson
      // Band energies on a k-mesh. The surface is extracted from it at `mu` and `interpolation_factor` (in a worker) and written to `fermi_data`.
      band_data?: BandGridData | BandGridJson
      // Crystal whose reciprocal lattice defines the Brillouin zone when neither `fermi_data` nor `band_data` carries one.
      structure?: Crystal
      // Brillouin zone drawn around the surface, computed from the available reciprocal lattice (output).
      bz_data?: BrillouinZoneData
      property_name?: string // coloured by in `property` mode (default: the first present)
      // property color bar, shown in `property` mode; null hides it
      color_bar?: Partial<ComponentProps<typeof ColorBar>> | null
      slice_plane?: { miller_indices: Vec3; distance: number } // e.g. a FermiSlice's, drawn in 3D
      k_marker?: Vec3 | null // k-point (Cartesian Å⁻¹) to mark, e.g. a FermiSlice's cursor
      k_path?: ComponentProps<typeof FermiSurfaceScene>[`k_path`] // e.g. a band plot's path
      wigner_seitz?: boolean // fold band-grid surfaces into the zone, e.g. to match a k-path
      // pointer-driven preview (e.g. band plot hover): extract at most at the auto resolution
      previewing?: boolean
      // Label of the unnamed per-vertex property, e.g. "Fermi velocity", "λ(k)", "DOS"
      custom_property_label?: string
      // Indices of the bands whose sheets are shown. Unset shows all (and resets when a new file loads).
      selected_bands?: number[]
      // shown alone over selected_bands (e.g. a clicked band line) until a controls band edit
      isolated_band?: number | null
      selected_spins?: SpinChannel[] // spin channels whose sheets are shown (all when unset)
      // Output: true while a file is dragged over the viewer.
      dragover?: boolean
      allow_file_drop?: boolean // false when a parent owns loading
      // Fermi-surface or band-grid file (e.g. BXSF, FRMSF): a URL, File or { data, filename }
      source?: MaterialSource
      // Props for the spinner shown while loading or extracting.
      spinner_props?: ComponentProps<typeof Spinner>
      // True while a file is being loaded; shows a spinner overlay.
      loading?: boolean
      // Error text of the last failed load, parse or extraction, shown in a dismissible notice.
      error_msg?: string
      // Content rendered inside the viewer, receiving the shown surface and the Brillouin zone.
      children?: Snippet<[{ fermi_data?: FermiSurfaceData; bz_data?: BrillouinZoneData }]>
      // Takes over loading: receives the raw content of every drop and `source` load instead of
      // the viewer parsing it
      on_file_drop?: FileLoadCallback
      // Called with the loaded surface or band grid after a dropped or `source` file is parsed.
      on_file_load?: (data: FermiFileLoadData) => void
      // Called with `error_msg` when loading or extracting fails.
      on_error?: (data: FermiErrorData) => void
      // Hover tooltip: a snippet replaces its content, a { prefix, suffix } config customizes it, false hides it.
      tooltip?: FermiTooltipProp
      // Called with the hovered band, spin and k-point position (or null when the pointer leaves).
      on_point_hover?: (data: FermiHoverData | null) => void
    } = $props()
  // own element: an unbound `wrapper` prop resets whenever a parent's spread props re-evaluate
  let root = $state<HTMLDivElement>()

  let scene = $state<Scene | undefined>(undefined)
  let camera = $state<Camera | undefined>(undefined)
  let current_filename = $state<string | undefined>(undefined)
  // A click pins the hovered sheet tile's or k-path point's tooltip where it was (see TooltipPin)
  const pin = mark_pin<FermiHover>()
  let hovered_mark = $state.raw<FermiHover | null>(null)
  const shown = $derived(pin.shown(hovered_mark))
  const hover_data = $derived(shown && `band_index` in shown.data ? shown.data : null)

  $effect(() => on_point_hover?.(hover_data))

  let controls_config = $derived(normalize_show_controls(show_controls))

  const attempt = <T>(prefix: string, compute: () => T): { value?: T; error?: string } => {
    try {
      return { value: compute() }
    } catch (err) {
      return { error: `${prefix}: ${to_error(err).message}` }
    }
  }
  // Normalise the data props once at the boundary: the Python package's `fermi_data`/`band_data` traits
  // can only travel as JSON (plain vertex/face rows, nested energies), while everything below
  // consumes typed arrays. Typed input passes through by identity. A malformed payload is
  // reported through error_msg/on_error instead of throwing mid-render. Separate deriveds, so
  // committing an extracted fermi_data does not re-normalise a JSON band_data into a new grid
  // (which re-ran the extraction every frame).
  const invalid = `Invalid Fermi surface data`
  const surface_result = $derived(
    attempt(invalid, () => fermi_data && normalize_fermi_surface(fermi_data)),
  )
  const grid_result = $derived(
    attempt(invalid, () => band_data && normalize_band_grid(band_data)),
  )
  const surface_data = $derived(surface_result.value)
  // What the scene draws: while a band grid's surface extracts and none is given yet (a sweep's
  // next frame), the last one stays up, so the scene neither blanks for a frame nor remounts
  // every sheet and decoration it draws. A failed extraction clears it, also when the last
  // committed fermi_data (a surface for an earlier mu or grid) is still set.
  let held_surface: FermiSurfaceData | undefined
  const shown_surface = $derived.by(() => {
    if (grid_data && extraction_failed) return (held_surface = undefined)
    if (surface_data) return (held_surface = surface_data)
    if (!grid_data) return (held_surface = undefined)
    return held_surface
  })
  const grid_data = $derived(grid_result.value)

  // BZ of whichever reciprocal lattice is available (priority order), the shown surface's
  // first so a held surface stays inside its own zone while a new grid's extracts
  const k_lattice = $derived(
    shown_surface?.k_lattice ??
      grid_data?.k_lattice ??
      (structure?.lattice?.matrix
        ? reciprocal_lattice(structure.lattice.matrix, { two_pi: true })
        : null),
  )
  const bz_result = $derived(
    attempt(`BZ computation failed`, () => k_lattice && compute_brillouin_zone(k_lattice, 1)),
  )
  $effect(() => {
    bz_data = bz_result.value ?? undefined
  })

  // Only a structure's (user input) zone failure is reported
  derived_error_notice(
    () =>
      surface_result.error ??
      grid_result.error ??
      (structure?.lattice?.matrix ? bz_result.error : undefined),
    { get: () => error_msg, set: (message) => (error_msg = message) },
    (error) => on_error?.({ error_msg: error }),
  )

  const drop_zone = create_material_loader<FermiSurfaceData | BandGridData>({
    source: () => source,
    current_value: () => surface_data ?? grid_data,
    allow_file_drop: () => allow_file_drop,
    on_file_drop: () => on_file_drop,
    set_loading: (value) => (loading = value),
    set_error: (message) => (error_msg = message),
    set_dragover: (over) => (dragover = over),
    commit: (opened) => {
      if (opened.type !== `fermi_surface`) {
        throw new Error(`${opened.filename} is ${opened.type}, not Fermi surface data`)
      }
      const parsed = opened.data
      current_filename = opened.filename
      // A band grid leaves fermi_data unset; the extraction effect below derives it
      const loaded = is_fermi_surface_data(parsed)
        ? { fermi_data: parsed, band_data: undefined }
        : { fermi_data: undefined, band_data: parsed }
      // a new file's bands start shown: the controls remount after loading and would take the
      // previous file's selection for the host's
      selected_bands = undefined
      isolated_band = null
      fermi_data = loaded.fermi_data
      band_data = loaded.band_data
      on_file_load?.({ ...loaded, ...opened.provenance })
    },
    report_error: (message, metadata) => {
      error_msg = message
      on_error?.({ error_msg: message, ...metadata })
    },
  })

  // Re-extract whenever the band grid or an extraction parameter changes — also on first
  // mount with only `band_data` supplied — latest-wins in a worker (create_latest_extractor).
  // Results commit in job order and only for the current grid; only the newest job reports
  // errors and clears `extracting`, a spinner while a grid or factor upsamples first.
  const extract_latest = extraction.create_latest_extractor()
  let extraction_job_id = 0
  let committed_job_id = 0
  let extracting = $state(false)
  // A cold extraction of a new grid behind a drawn surface (streamed band_data) shows its
  // spinner only once it runs long; with nothing drawn, or the drawn grid re-upsampling, at once.
  let extracting_behind_surface = $state(false)
  let drawn_grid: BandGridData | undefined
  // set once an extraction has run this long; unlike create_delayed_flag it clears at once
  // when extraction stops, so quick frames after a slow one do not inherit its spinner
  let slow_extraction = $state(false)
  $effect(() => {
    slow_extraction = false
    if (!extracting) return
    const timer = setTimeout(() => (slow_extraction = true), 300)
    return () => clearTimeout(timer)
  })
  const show_extracting = $derived(
    extracting && (!extracting_behind_surface || slow_extraction),
  )
  // any extraction in flight, warm ones included: aria-busy, so a static export waits for it
  let busy = $state(false)
  // the newest extraction failed: nothing stands in for its surface
  let extraction_failed = $state(false)
  // nothing commits, reports or clears the spinner after unmount
  $effect(() => {
    const unregister = extraction.register_fermi_viewer()
    return () => {
      committed_job_id = Infinity
      extraction_job_id = Infinity
      extract_latest.cancel()
      unregister()
    }
  })
  $effect(() => {
    const job_id = ++extraction_job_id
    extraction_failed = false
    if (!grid_data) {
      extracting = false
      busy = false
      return
    }
    const grid = grid_data
    const factor = previewing
      ? preview_interpolation_factor(grid, interpolation_factor)
      : interpolation_factor
    const options = { mu: mean, interpolation_factor: factor, wigner_seitz }
    const cold = !extraction.fermi_extraction_warm(grid, factor)
    extracting = cold
    // also without workers (anywidget), where a blocking extraction keeps the drawn surface
    // up: a spinner painted first would flash over every streamed frame
    extracting_behind_surface =
      grid !== drawn_grid && untrack(() => shown_surface) !== undefined
    busy = true
    const extract = () =>
      extract_latest(grid, options)
        .then(
          (result) => {
            if (!result || job_id < committed_job_id || grid !== grid_data) return
            committed_job_id = job_id
            drawn_grid = grid
            fermi_data = result
            error_msg = undefined
          },
          (err: unknown) => {
            if (job_id !== extraction_job_id) return
            extraction_failed = true
            error_msg = `Fermi surface extraction failed: ${to_error(err).message}`
            on_error?.({ error_msg })
          },
        )
        .finally(() => {
          if (job_id !== extraction_job_id) return
          extracting = false
          busy = false
        })
    if (can_create_worker()) {
      extract()
      return
    }
    // On the main thread (no workers, e.g. a page refusing blob: workers) extraction blocks: mu
    // changes batch per frame, and a grid or factor still to upsample first gives the spinner a
    // painted frame
    let frame = requestAnimationFrame(() => {
      if (cold) frame = requestAnimationFrame(extract)
      else extract()
    })
    return () => cancelAnimationFrame(frame)
  })

  // Besides images of the view: the shown surface (every sheet) as JSON the viewer loads back
  const export_sources = $derived({
    ...figure_sources(() => root),
    ...(shown_surface && { json: json_source(() => fermi_surface_to_json(shown_surface)) }),
  })
  // and the visible sheets as 3D models (OBJ also writes its .mtl)
  const export_sections = $derived([
    {
      title: `3D model`,
      tooltip: `Visible Fermi surfaces`,
      items: model_export_items(() => scene, [`stl`, `obj`, `glb`], Boolean(scene)),
    },
  ])

  const shown_bands = $derived(isolated_band === null ? selected_bands : [isolated_band])
  // The requested property when present, else the first; the fitted range spans visible sheets
  // and fills the ends color_scale.value_range leaves unset
  const available_properties = $derived(available_property_names(shown_surface, grid_data))
  const shown_color_property = $derived(
    resolve_color_property(color_property, available_properties),
  )
  const active_property = $derived(
    property_name !== undefined && available_properties.includes(property_name)
      ? property_name
      : available_properties[0],
  )
  const fitted_value_range = $derived<Vec2>(
    shown_color_property === `property`
      ? property_value_range(
          visible_isosurfaces(shown_surface?.isosurfaces, shown_bands, selected_spins),
          active_property,
        )
      : [0, 1],
  )
  // Shared by the surface and its ColorBar so both draw the same colors
  const resolved_color_scale = $derived(
    resolve_color_scale(color_scale, fitted_value_range).color_scale,
  )

  // Auto-enable BZ tiling when irreducible data is detected
  $effect(() => {
    if (shown_surface && detect_irreducible_bz(shown_surface)) tile_bz = true
  })

  // `f` is owned by FullscreenButton, Escape by the open pane, else it unpins the tooltip
  const keys = viewer_keys(() => ({
    r: () => reset_scene_cameras(root),
    Escape: pin.unpin,
  }))
  const key_walk = key_walk_root() // the sheets, by keyboard (see KeyWalk)
  const wheel_gate = wheel_zoom_gate()
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  role="application"
  tabindex="0"
  aria-label="Fermi surface viewer"
  bind:this={() => root, (node) => (wrapper = root = node)}
  bind:contentRect={null, (box: DOMRectReadOnly) => ({ width, height } = box)}
  data-export-backdrop
  {...rest}
  onpointerenter={chain_handlers(() => (hovered = true), rest.onpointerenter)}
  onpointerleave={chain_handlers(() => (hovered = false), rest.onpointerleave)}
  class={[`fermi-surface`, rest.class, { active: controls_open }]}
  aria-busy={busy}
  {@attach drop_zone}
  {@attach keys}
  {@attach key_walk.attach}
  {@attach wheel_gate}
>
  <LiveMessage message={key_walk.message} />
  {@render children?.({ fermi_data: shown_surface, bz_data })}
  {#if loading}
    <TaskStatus overlay spinner label="Loading Fermi surface..." {spinner_props} />
  {:else if error_msg}
    <ViewerError bind:message={error_msg} dismissible />
  {:else if surface_data || grid_data}
    {#if show_extracting}
      <TaskStatus overlay spinner label="Extracting Fermi surface..." {spinner_props} />
    {/if}
    <ViewerChrome
      {controls_config}
      filename={current_filename}
      bind:fullscreen
      wrapper={root}
      on_fullscreen_change={(value) =>
        on_fullscreen_change?.({ fermi_data: surface_data, bz_data, fullscreen: value })}
    >
      {#if controls_config.visible(`export-pane`)}
        <ExportPane
          filename={export_filename ?? (current_filename || `fermi-surface`)}
          sources={export_sources}
          sections={export_sections}
          {export_formats}
          {on_export}
          toggle_props={{ class: `fermi-export-toggle`, title: `Export Fermi surface` }}
        />
      {/if}
      {#if controls_config.visible(`controls`)}
        <FermiSurfaceControls
          bind:controls_open
          fermi_data={shown_surface}
          band_data={grid_data}
          bind:mu={mean}
          bind:color_property
          bind:color_scale
          bind:property_name
          {fitted_value_range}
          {custom_property_label}
          bind:representation
          bind:surface_opacity
          bind:selected_bands
          bind:isolated_band
          bind:show_bz
          bind:bz_opacity
          bind:show_vectors
          bind:tile_bz
          bind:clip_enabled
          bind:clip_axis
          bind:clip_position
          bind:clip_flip
          bind:interpolation_factor
          bind:camera_projection
          shortcut_scopes={[`viewer`, `camera`]}
        />
      {/if}
    </ViewerChrome>

    {#if webgpu_available()}
      <Canvas
        createRenderer={create_renderer}
        renderMode="on-demand"
        shadows={false}
        dpr={Math.min(2, window.devicePixelRatio)}
      >
        <FermiSurfaceScene
          {...scene_controls}
          fermi_data={shown_surface}
          {bz_data}
          color_property={shown_color_property}
          color_scale={resolved_color_scale}
          property_name={active_property}
          property_label={custom_property_label}
          {slice_plane}
          {k_marker}
          {k_path}
          {representation}
          {surface_opacity}
          selected_bands={shown_bands}
          {selected_spins}
          {show_bz}
          {bz_opacity}
          {show_vectors}
          {tile_bz}
          {clip_enabled}
          {clip_axis}
          {clip_position}
          {clip_flip}
          {camera_projection}
          {width}
          {height}
          bind:scene
          bind:camera
          bind:hovered={hovered_mark}
          {pin}
        />
      </Canvas>

      {#if color_bar && shown_color_property === `property`}
        <ColorBar
          title={property_label(active_property, custom_property_label)}
          color_scale={resolved_color_scale}
          snap_ticks={false}
          tick_labels={3}
          orientation="horizontal"
          {...color_bar}
          class={[`property-colorbar`, color_bar.class]}
          --cbar-font-size="0.75em"
          --cbar-tick-label-font-weight="normal"
        />
      {/if}

      <!-- Hover tooltip; a k-path point reads like a Brillouin zone hover, in its tint -->
      {#if shown && tooltip !== false}
        {@const { data } = shown}
        <PlotTooltip
          {...data.screen_position}
          offset={{ x: 12, y: -12 }}
          bg_color={`band_index` in data ? data.surface_color : KPATH_COLORS.hover}
          pinned={pin.value !== null}
          fixed
          style="z-index: var(--z-index-overlay-nav, 100000001)"
        >
          {#if `band_index` in data}
            <FermiSurfaceTooltip hover_data={data} {tooltip} />
          {:else}
            <BrillouinZoneTooltip hover_data={data} />
          {/if}
        </PlotTooltip>
      {/if}
    {/if}
  {:else if !error_msg}
    <!-- an error card stands in for the empty state, whose label would show through it -->
    <EmptyState>
      <h3>Drop a Fermi surface file</h3>
      <p>Supports BXSF, FRMSF and JSON, each optionally gzipped</p>
    </EmptyState>
  {/if}
</div>

<style>
  .fermi-surface {
    position: relative;
    container-type: size;
    height: var(--fermi-height, 500px);
    width: var(--fermi-width, 100%);
    max-width: var(--fermi-max-width, 100%);
    min-width: var(--fermi-min-width, 300px);
    border-radius: var(--scene-border-radius);
    background: var(--scene-bg);
    color: var(--fermi-text-color, var(--text-color));
    /* one cell the canvas fills, shared by every child: that makes it the containing block of
       the overlays (controls, color bar, zoom hint, a caller's children), which then count
       from the content box like the canvas and stay on it when the caller's style pads the
       root. Unplaced, they would count from the padding box */
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    > :global(*) {
      grid-area: 1 / 1 / 2 / 2;
    }
    :global(.control-buttons) {
      left: 1ex;
      justify-content: flex-end;
    }
    :global(.filename) {
      margin-right: auto;
      padding: 2px 4px;
    }
  }
  .fermi-surface.active {
    z-index: var(--fermi-active-z-index, 2);
  }
  .fermi-surface:has(:global(.draggable-pane.pane-open)) {
    z-index: var(--z-index-viewer-pane-open, 12);
  }
  .fermi-surface:fullscreen {
    overflow: hidden;
  }
  .fermi-surface:fullscreen :global(canvas) {
    height: 100vh !important;
    width: 100vw !important;
  }
  .fermi-surface.dragover {
    outline: var(--fermi-dragover-border, var(--dragover-border));
    outline-offset: -1px;
    background-color: var(--fermi-dragover-bg, var(--dragover-bg));
  }
  .fermi-surface :global(canvas) {
    user-select: none;
  }
  /* bottom-right corner, placed like the structure viewer's atom legend */
  .fermi-surface :global(.property-colorbar) {
    position: absolute;
    /* placed itself: the wrapper carrying its custom properties has no box */
    grid-area: 1 / 1 / 2 / 2;
    bottom: var(--fermi-colorbar-bottom, clamp(4pt, 3cqmin, 8pt));
    right: var(--fermi-colorbar-right, clamp(4pt, 3cqmin, 8pt));
    --cbar-width: var(--fermi-colorbar-width, 140px);
    /* tick labels centre on their ticks: room for the half of the last one past the bar */
    padding-right: 1em;
    z-index: 1;
    pointer-events: none;
  }
</style>
