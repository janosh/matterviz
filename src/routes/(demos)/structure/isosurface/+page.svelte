<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import DragOverlay from 'svelte-widgets/DragOverlay.svelte'
  import { open_material, type OpenedMaterial } from '#lib/file-viewer/open.ts'
  import FilePicker from '#lib/FilePicker.svelte'
  import { humanize } from '#lib/labels.ts'
  import { volumetric_files } from '#site/isosurfaces.ts'
  import { latest_load, loaded_fixture } from '#site/state.svelte.ts'
  import { url_state } from 'svelte-widgets/browser'
  import {
    type AnyStructure,
    type IsosurfaceSettings,
    type StructureDisplayMode,
    type StructureView,
    type VolumetricData,
    auto_isosurface_settings,
    auto_volume_layer,
    DEFAULT_ISOSURFACE_SETTINGS,
    format_data_value,
    Structure,
  } from 'matterviz'
  import { getAbortSignal, onMount } from 'svelte'
  import LazyMount from 'svelte-widgets/LazyMount.svelte'
  import { to_error } from 'svelte-widgets/utils'
  import { connect_volume } from '#site/remote-volume/client.ts'

  // Only an explicit opt-in on the local dev site contacts the loopback example.
  let show_remote = $state(false)
  const remote = $derived(
    import.meta.env.DEV && show_remote
      ? connect_volume(`http://127.0.0.1:8787`, getAbortSignal())
      : undefined,
  )

  let structure = $state<AnyStructure | undefined>()
  let volumetric_data = $state.raw<VolumetricData[] | undefined>()
  const demo_settings: IsosurfaceSettings = {
    ...DEFAULT_ISOSURFACE_SETTINGS,
    interpolation: `cubic`,
  }
  let isosurface_settings = $state<IsosurfaceSettings>({ ...demo_settings })
  let active_volume_id = $state<string>()
  let display_mode = $state<StructureDisplayMode>(`structure`)
  let active_file = $state<string | undefined>()
  // The fixture `?file=` can reload, null for a dropped local file
  let active_fixture = $state<string | null>(null)
  let loading = $state(false)
  let error_msg = $state<string | undefined>()
  let parse_time_ms = $state<number | undefined>()
  let dragover_hint = $state(false)

  let active_volume = $derived(
    volumetric_data?.find(({ id: identifier }) => identifier === active_volume_id),
  )

  function apply_material(opened: OpenedMaterial) {
    if (opened.type === `structure`) {
      structure = opened.data
      volumetric_data = undefined
      return
    }
    if (opened.type !== `isosurface`)
      throw new Error(`Expected structure data, got ${opened.type}`)
    const parsed = opened.data
    structure = parsed.structure as AnyStructure
    volumetric_data = parsed.volumes
    active_volume_id = undefined
    const volume = parsed.volumes[0]
    if (volume) isosurface_settings = auto_isosurface_settings(volume, demo_settings)
  }

  // The first layer's isovalue/negative lobe are the URL-shareable knobs, written only when
  // they differ from what a fresh load of the file would pick anyway
  const layer_param = (key: `isovalue` | `show_negative`): string => {
    const [[layer], first_volume] = [isosurface_settings.layers, volumetric_data?.[0]]
    if (!active_fixture || !layer || !first_volume) return ``
    if (layer[key] === auto_volume_layer(first_volume)[key]) return ``
    return key === `isovalue` ? layer.isovalue.toPrecision(4) : String(layer.show_negative)
  }
  // What the link asks of its file, applied once that has loaded
  const requested = { file: ``, isovalue: ``, show_negative: `` }
  url_state(
    {
      file: { get: () => active_fixture ?? ``, set: (name) => (requested.file = name) },
      view: { get: () => display_mode, set: (mode) => (display_mode = mode) },
      isovalue: {
        get: () => layer_param(`isovalue`),
        set: (text) => (requested.isovalue = text),
      },
      show_negative: {
        get: () => layer_param(`show_negative`),
        set: (text) => (requested.show_negative = text),
      },
    },
    { view: { structure: 1, slice: 1, split: 1 } },
  )

  // A large file still parsing must not land on top of the one picked after it. Resolves to
  // whether this load is still current.
  const loads = latest_load()
  async function load_file(name: string, url: string): Promise<boolean> {
    const is_current = loads.start()
    active_file = name
    active_fixture = name
    loading = true
    error_msg = undefined
    parse_time_ms = undefined
    structure = undefined
    volumetric_data = undefined
    active_volume_id = undefined

    try {
      const parse_start = performance.now()
      const opened = await open_material(url)
      try {
        if (!is_current()) return false
        apply_material(opened)
      } finally {
        opened.dispose()
      }
      parse_time_ms = Math.round(performance.now() - parse_start)
    } catch (error) {
      if (is_current()) error_msg = to_error(error).message
    } finally {
      if (is_current()) loading = false
    }
    return is_current()
  }

  // All panes share the caffeine volume and camera direction. Only their rendering differs.
  const gallery_source = `/isosurfaces/caffeine-LUMO.cube.gz`
  let gallery_error = $state<string>()
  const gallery_finishes = [`satin`, `translucent_shell`, `chalk`] as const
  let gallery_settings = $state<IsosurfaceSettings>({ ...demo_settings })
  const render_mode_views: StructureView[] = $derived(
    [0, 0.65].flatMap((depth_cue) =>
      gallery_finishes.map((surface_finish) => ({
        label: `${humanize(surface_finish)} · depth cue ${depth_cue || `off`}`,
        scene_props: { depth_cue },
        isosurface_settings: {
          surface_finish,
          layers: gallery_settings.layers.map((layer) => ({
            ...layer,
            opacity: surface_finish === `translucent_shell` ? 0.5 : 1,
          })),
        },
      })),
    ),
  )

  // Load the link's file, else the default
  onMount(() => {
    // an unknown ?file= (e.g. a stale link) falls back to the first fixture, not a blank page
    const target =
      volumetric_files.find((file) => file.name === requested.file) ?? volumetric_files[0]
    if (!target) return
    void load_file(target.name, target.url).then((is_current) => {
      const [layer] = isosurface_settings.layers
      // a stale link's isovalue belongs to its missing file, not the fallback fixture
      if (!is_current || !layer || target.name !== requested.file) return
      const isovalue = Number(requested.isovalue)
      if (requested.isovalue && !isNaN(isovalue)) layer.isovalue = isovalue
      if (requested.show_negative) layer.show_negative = requested.show_negative === `true`
    })
  })
</script>

<svelte:head>
  <title>Isosurface Visualization | Matterviz</title>
</svelte:head>

<h1 id="isosurface-visualization">Isosurface Visualization</h1>

<p>
  Render isosurfaces from volumetric data overlaid on atomic structures. Supports VASP
  <code>CHGCAR</code>/<code>AECCAR</code>/<code>ELFCAR</code>/<code>LOCPOT</code>/
  <code>PARCHG</code> and Gaussian <code>.cube</code> file formats. Drag and drop your own
  files onto the viewer. Spin-polarized VASP files load one volume per block (charge and
  magnetization, or ELF and local potential spin up and down) and a surface's
  <em>Surface of</em> menu switches it between them; the cross-section view slices along HKL or
  arbitrary Cartesian planes, and the <em>3D + 2D cross-section</em> layout shows the slice
  next to the 3D view with its plane marked in the scene. To render several volumes at once and
  color one surface by another volume's values (e.g. density by ESP), see the
  <a href="/structure/multi-volume">multi-volume demo</a>.
</p>

<FilePicker
  files={volumetric_files}
  active_files={active_file ? [active_file] : []}
  on_click={(file) => load_file(file.name, file.url)}
  style="margin-bottom: 0.5em" />

<Structure
  bind:structure
  bind:volumetric_data
  bind:isosurface_settings
  bind:active_volume_id
  bind:display_mode
  bind:loading
  bind:error_msg
  bind:dragover={dragover_hint}
  show_controls="always"
  on_file_load={(data) => {
    loads.cancel() // a dropped file supersedes any pick still loading
    active_file = data.source_filename
    active_fixture = loaded_fixture(data)
    parse_time_ms = undefined
  }}
  class="bleed-1400"
  style="height: 600px; {display_mode === `slice`
    ? `--volume-slice-colorbar-top: 2.5rem`
    : ``}">
  <DragOverlay
    visible={dragover_hint}
    message="Drop CHGCAR, AECCAR, ELFCAR, LOCPOT, PARCHG, or .cube" />
  {#if active_file}
    <p class="demo-overlay-label" data-export-exclude data-overlay-parts="">
      {active_file.replace(/\.gz$/, ``)}
    </p>
  {/if}
</Structure>

{#if active_volume}
  {const { dims, values, data_range } = $derived(active_volume)}
  <div class="demo-stats-bar">
    <span title="Grid dimensions">Grid: {dims.join(` × `)}</span>
    <span title="Data minimum">Min: {format_data_value(data_range.min, data_range)}</span>
    <span title="Data maximum">Max: {format_data_value(data_range.max, data_range)}</span>
    <span title="Data mean">Mean: {format_data_value(data_range.mean, data_range)}</span>
    <span title="Total grid points">Points: {format_num(values.length)}</span>
    {#if parse_time_ms !== undefined}
      <span title="Parse + decompress time">Parse: {parse_time_ms} ms</span>
    {/if}
  </div>
{/if}

<h2>Render modes</h2>
<p>
  Compare each finish with and without depth cueing. The cue fades the more distant lobes and
  atoms toward the background.
</p>
<div class="render-modes bleed-1400">
  <LazyMount label="Caffeine LUMO render modes" height="var(--struct-height)">
    {#if gallery_error}
      <p class="demo-error-message" role="alert">
        {gallery_error}
        <button onclick={() => (gallery_error = undefined)}>Retry</button>
      </p>
    {:else}
      <Structure
        source={gallery_source}
        on_error={({ error_msg, source_url }) => {
          if (source_url === gallery_source) gallery_error = error_msg
        }}
        bind:isosurface_settings={gallery_settings}
        multi_view
        views={render_mode_views}
        show_controls={{
          mode: `always`,
          hidden: [
            `multi-view`,
            `view-mode`,
            `measure-mode`,
            `controls`,
            `info-pane`,
            `export-pane`,
            `site-table`,
          ],
        }} />
    {/if}
  </LazyMount>
</div>

<h2>Remote volumes</h2>
<p>
  To keep large grids on a server or in a worker, pass <code>RemoteVolume</code> metadata in
  <code>volumetric_data</code> and callbacks in <code>volume_provider</code>:
  <code>geometry</code> for 3D surfaces, <code>slice</code> for cross-sections, or both. To
  color a surface with a remote field, <code>scalars</code> receives the field ID and vertex
  positions and returns one Float32 value per vertex, NaN outside the field.
</p>
<p>
  Hosts answer slice requests with <code>sample_remote_slice</code> from
  <code>matterviz/isosurface/compute</code>, passing <code>upsample_volume(field)</code> cached
  once per field. <code>src/site/remote-volume</code> does this over HTTP.
</p>
{#if import.meta.env.DEV}
  <details bind:open={show_remote}>
    <summary>Connect to the local Node server</summary>
    <p>
      Before connecting, run <code>vp run package:dist</code>, then
      <code>vpx src/site/remote-volume/server.ts src/site/isosurfaces/Fe-spin-CHGCAR.gz</code>
      to serve that file's two fields on port 8787. Closing this section cancels pending
      fetches.
    </p>
    {#await remote}
      <p>Loading field metadata…</p>
    {:then props}
      {#if props}
        {const [field, color] = $derived(props.volumetric_data)}
        <Structure
          {...props}
          display_mode="split"
          isosurface_settings={{
            layers: [{ ...auto_volume_layer(field), color_volume_id: color?.id }],
          }}
          show_controls="always"
          style="height: 500px" />
      {/if}
    {:catch error}
      <p role="alert">{to_error(error).message}</p>
    {/await}
  </details>
{/if}

<style>
  .render-modes {
    container-type: inline-size;
    --struct-height: 600px;
  }
  /* Give every row space when the six panes wrap to two or one per row. */
  @container (width < 904px) {
    .render-modes > :global(.lazy-mount) {
      --struct-height: 780px;
    }
  }
  @container (width < 603px) {
    .render-modes > :global(.lazy-mount) {
      --struct-height: 1560px;
    }
  }
  h1 {
    margin-bottom: 0.5em;
  }
  p {
    margin-bottom: 1em;
    max-width: 60em;
  }
</style>
