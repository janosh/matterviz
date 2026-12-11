<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import type { ScatterPlotOptions } from '#lib/plot/index.ts'
  import { type StructureOptions, Structure } from '#lib/structure/index.ts'
  import { compute_vector_magnitudes } from '#lib/structure/vectors.ts'
  // Reaction-path viewer: energy profile on the left, the structure of the hovered or
  // selected image on the right, with barrier numbers and playback along the path.
  import { DEFAULT_FPS_RANGE } from '#lib/constants.ts'
  import { normalize_show_controls, shows_fullscreen_toggle } from '#lib/controls.ts'
  import type { ShowControlsProp } from '#lib/controls.ts'
  import StatGrid from 'svelte-widgets/StatGrid.svelte'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import EmptyState from 'svelte-widgets/EmptyState.svelte'
  import ViewerError from '#lib/layout/ViewerError.svelte'
  import ViewerNotices from '#lib/layout/ViewerNotices.svelte'
  import { as_text, file_drop_zone } from '#lib/io/index.ts'
  import ExportPane from '#lib/io/ExportPane.svelte'
  import { figure_sources, json_source, type ExportProps } from 'svelte-widgets/export'
  import { csv_source } from '#lib/plot/core/utils/chart-export.ts'
  import { display_idx, parse_warnings_notice } from '#lib/labels.ts'
  import { FullscreenButton } from '#lib/layout/index.ts'
  import PaneDivider from 'svelte-widgets/SplitPane.svelte'
  import {
    create_sequence_player,
    is_sequence_key_target,
  } from 'svelte-widgets/sequence-player'
  import SequenceControlBar from '#lib/layout/SequenceControlBar.svelte'
  import SequenceControls from 'svelte-widgets/SequenceControls.svelte'
  import { collect_parse_warnings } from '#lib/trajectory/parse/shared.ts'
  import { clamp, to_error } from 'svelte-widgets/utils'
  import { viewer_keydown } from 'svelte-widgets/attachments'
  import type { HTMLAttributes } from 'svelte/elements'
  import { SvelteMap } from 'svelte/reactivity'
  import type {
    EnergyReference,
    NebControlName,
    PathProfile,
    ReactionCoordMode,
    ReactionPath,
    ReactionPathInput,
  } from './index.ts'
  import NebPlot from './NebPlot.svelte'
  import { parse_dropped_paths, REACTION_PATH_FORMAT } from './parse.ts'
  import type { PathSplineOptions } from './reaction-path.ts'
  import { normalize_paths, path_energy_unit, path_profile } from './reaction-path.ts'

  let {
    paths,
    coord_mode = $bindable(`arc_length`),
    energy_reference = $bindable(`initial`),
    coord_options = {},
    show_spline = $bindable(true),
    active_path_key = $bindable(``),
    active_image_idx = $bindable(0),
    allow_file_drop = true,
    fps = $bindable(4),
    fps_range = DEFAULT_FPS_RANGE,
    auto_play = false,
    show_controls,
    pane_ratio = $bindable(0.6),
    fullscreen = $bindable(false),
    wrapper = $bindable(),
    error_msg = $bindable(undefined),
    plot_props = { style: `height: 460px` },
    structure_props = { style: `height: 460px` },
    on_fullscreen_change,
    export_formats,
    export_filename = `reaction-path`,
    on_export,
    ...rest
  }: HTMLAttributes<HTMLDivElement> &
    ExportProps & {
      // Reaction path(s) to show: an image array, a single path or a record of named paths. Files dropped on the viewer are added to these.
      paths?: ReactionPathInput
      // Reaction coordinate on the x axis: cumulative displacement in Å (`arc_length`) or image number (`image_index`).
      coord_mode?: ReactionCoordMode
      // Plot energies relative to each path's first image (`initial`) or as stored (`absolute`).
      energy_reference?: EnergyReference
      // Path metric, pbc, spline sampling and force usage; the x-axis mode is `coord_mode`
      coord_options?: Omit<PathSplineOptions, `mode`>
      // Draw the interpolated energy curve through the images. When off, the images are joined by straight lines.
      show_spline?: boolean
      // Key of the selected path. Falls back to the first path when it matches none.
      active_path_key?: string
      // Index of the shown image along the active path. Clamped to the path's length.
      active_image_idx?: number
      // Accept reaction-path JSON or multi-frame XYZ files dropped on the viewer.
      allow_file_drop?: boolean
      // Playback speed in images per second.
      fps?: number
      // Allowed [min, max] of the playback speed slider.
      fps_range?: readonly [number, number]
      // Start playing along the path as soon as a path is shown.
      auto_play?: boolean
      // 'always' | 'hover' | 'never' | { mode, hidden: NebControlName[], style }
      show_controls?: ShowControlsProp<NebControlName>
      // Fraction of the width given to the energy plot, the structure gets the rest.
      pane_ratio?: number
      // Whether the viewer fills the screen.
      fullscreen?: boolean
      // The viewer's root element.
      wrapper?: HTMLDivElement
      // Error from the latest failed file drop, shown dismissibly. Set it to undefined to clear.
      error_msg?: string
      // Extra props for the energy plot (NebPlot), e.g. axis settings or style.
      plot_props?: Omit<
        ScatterPlotOptions,
        `controls_extra` | `on_point_hover` | `on_point_click`
      >
      // Extra props for the structure viewer showing the selected image.
      structure_props?: StructureOptions
      // Called with the new state when fullscreen is toggled.
      on_fullscreen_change?: (fullscreen: boolean) => void
    } = $props()
  // own element: an unbound `wrapper` prop resets whenever a parent's spread props re-evaluate
  let root = $state<HTMLDivElement>()

  const dropped_paths = new SvelteMap<string, ReactionPath>()
  let controls_height = $state(0)
  const controls_config = $derived(normalize_show_controls(show_controls, `always`))
  const show_toggle = $derived(shows_fullscreen_toggle(controls_config))

  const merged: ReactionPathInput = $derived({
    ...(paths
      ? Object.fromEntries(normalize_paths(paths).map(({ key, path }) => [key, path]))
      : {}),
    ...Object.fromEntries(dropped_paths),
  })
  const named_paths = $derived(Object.keys(merged).length > 0 ? normalize_paths(merged) : [])
  // The one options object both the summary table below and the plot's own annotation
  // measure the path with, so the two cannot report different barriers. Profiles are
  // computed once here and handed to the plot. A path that cannot be profiled (identical
  // consecutive images give no arc length, mismatched site counts no displacement) or plotted
  // (a third energy unit, with y and y2 taken) is reported and left out instead of throwing
  // through the render.
  const profile_options = $derived({ ...coord_options, mode: coord_mode })
  const { profiled, failures: profile_failures } = $derived.by(() => {
    const entries: { key: string; path: ReactionPath; profile: PathProfile }[] = []
    const failures: string[] = []
    const units = new Set<string>()
    for (const { key, path } of named_paths) {
      const unit = path_energy_unit(path)
      if (units.size === 2 && !units.has(unit)) {
        failures.push(
          `${key}: no y axis left for ${unit} (${[...units].join(` and `)} plotted)`,
        )
        continue
      }
      try {
        entries.push({ key, path, profile: path_profile(path, profile_options) })
        units.add(unit)
      } catch (exc) {
        failures.push(`${key}: ${to_error(exc).message}`)
      }
    }
    return { profiled: entries, failures }
  })
  const profiles = $derived(
    Object.fromEntries(profiled.map(({ key, profile }) => [key, profile])),
  )
  const plotted_paths = $derived(
    Object.fromEntries(profiled.map(({ key, path }) => [key, path])),
  )
  const active = $derived(
    profiled.find((entry) => entry.key === active_path_key) ?? profiled[0],
  )
  const profile = $derived(active?.profile ?? null)
  const n_images = $derived(active?.path.images.length ?? 0)
  const image_idx = $derived(clamp(active_image_idx, 0, Math.max(n_images - 1, 0)))
  const current_image = $derived(active?.path.images[image_idx])
  // A file's own image label leads the 1-based position unless it just restates this image's
  // 0- or 1-based index (`image 0`); a different number (a sub-path's `image 3`) is real info
  const image_caption = $derived.by(() => {
    const { label = `` } = current_image ?? {}
    const position = `image ${display_idx(image_idx)} of ${n_images}`
    const restated = [image_idx, display_idx(image_idx)].some(
      (num) => label.toLowerCase() === `image ${num}`,
    )
    return label && !restated ? `${label}: ${position}` : position
  })
  const energy_unit = $derived(active ? path_energy_unit(active.path) : `eV`)
  // Path-wide max per vector key, so arrows keep one scale while stepping through images
  const path_vector_max_magnitudes = $derived.by(() => {
    const maxima: Record<string, number> = {}
    for (const { structure } of active?.path.images ?? [])
      for (const [key, { max }] of Object.entries(compute_vector_magnitudes(structure)))
        maxima[key] = Math.max(maxima[key] ?? 0, max)
    return maxima
  })

  const playback = create_sequence_player({
    get count() {
      return n_images
    },
    // clamped, as the controls show it; the effect below writes the clamp back
    get index() {
      return image_idx
    },
    set index(index) {
      active_image_idx = index
    },
    get fps() {
      return fps
    },
    set fps(value) {
      fps = value
    },
    get fps_range() {
      return fps_range
    },
    get auto_play() {
      return auto_play && Boolean(active)
    },
  })

  // Playback keys work while the viewer is focused or hovered, as in Trajectory, not only
  // while its slider has focus
  const keys = viewer_keydown(
    (event) => is_sequence_key_target(event) && playback.handle_keydown(event),
  )

  // Keep the public binding aligned with the clamped image shown after changing paths. With
  // no path yet there is nothing to clamp against, so a bound index waits for its paths.
  $effect(() => {
    if (n_images > 0 && active_image_idx !== image_idx) active_image_idx = image_idx
  })

  // The latest drop's recoverable parse warnings, one dismissible notice
  let parse_warning_msg = $state<string>()
  // Loose structure files only form a path TOGETHER, so a drop is parsed as one batch
  const drop_zone = file_drop_zone({
    allow: () => allow_file_drop,
    on_batch: (dropped) => {
      ;[error_msg, parse_warning_msg] = [undefined, undefined]
      const files = dropped.map(({ content, filename }) => ({
        content: as_text(content),
        filename,
      }))
      try {
        const { value: parsed, warnings } = collect_parse_warnings(() =>
          parse_dropped_paths(files),
        )
        // Profile before accepting, so an unplottable path is refused with its reason
        for (const path of Object.values(parsed)) path_profile(path, profile_options)
        for (const [key, path] of Object.entries(parsed)) {
          dropped_paths.set(key, path)
          active_path_key = key
        }
        active_image_idx = 0
        parse_warning_msg = parse_warnings_notice(warnings)
      } catch (exc) {
        const names = files.map(({ filename }) => filename).join(`, `)
        error_msg = `${names}: ${to_error(exc).message}`
      }
    },
    on_error: (msg) => (error_msg = msg),
  })

  // Energy of the shown image on the same reference as the plot's y axis
  const shown_energy = $derived(
    (current_image?.energy ?? 0) -
      (profile && energy_reference === `initial` ? profile.analysis.initial_energy : 0),
  )

  // === Export ===
  // Images of the whole viewer (the shown image's structure beside the energy profile); CSV
  // of every profiled path's energy profile on the current reaction coordinate; JSON in the
  // native (re-loadable) reaction-path format
  const export_sources = {
    ...figure_sources(() => root),
    csv: csv_source(() => ({
      header: [`path`, `image`, `reaction_coordinate`, `energy`, `energy_rel_initial`],
      rows: profiled.flatMap(({ key, profile: { coords, energies, analysis } }) =>
        energies.map((energy, idx) => [
          key,
          display_idx(idx),
          coords[idx],
          energy,
          energy - analysis.initial_energy,
        ]),
      ),
    })),
    json: json_source(() => ({ format: REACTION_PATH_FORMAT, paths: plotted_paths })),
  }

  const barrier_stats = $derived.by(() => {
    if (!profile) return []
    const { analysis, spline } = profile
    const ts_image = `#${display_idx(analysis.ts_image_idx)}`
    const with_unit = (value: number) => `${format_num(value, `.4~`)} ${energy_unit}`
    const excess = format_num(spline.fitted_max.energy - analysis.ts_energy, `.3~`)
    // on the image-number axis the coordinate is the image number itself
    const ts_at =
      coord_mode === `arc_length`
        ? `${ts_image} at ${format_num(analysis.ts_coordinate, `.4~`)} Å`
        : ts_image
    return [
      { label: `Forward barrier`, value: with_unit(analysis.forward_barrier) },
      { label: `Reverse barrier`, value: with_unit(analysis.reverse_barrier) },
      { label: `Reaction energy`, value: with_unit(analysis.reaction_energy) },
      { label: `Highest image`, value: ts_at },
      {
        label: `Fitted saddle (${spline.method})`,
        value: `+${excess} ${energy_unit} above image ${ts_image}`,
      },
    ]
  })
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  role="application"
  aria-label="Reaction path viewer"
  tabindex="0"
  {...rest}
  bind:this={() => root, (node) => (wrapper = root = node)}
  data-export-backdrop
  class={[`neb-viewer`, rest.class]}
  {@attach drop_zone}
  {@attach keys}
>
  {#if !active || !profile}
    <!-- an error card stands in for the empty state, whose label would show through it -->
    {#if !error_msg}
      {#if allow_file_drop}
        <EmptyState>
          <h3>Drop a reaction path file</h3>
          <p>Supports matterviz-reaction-path JSON and multi-frame extended XYZ</p>
        </EmptyState>
      {:else}
        <EmptyState message="No reaction path to display" />
      {/if}
    {/if}
  {:else}
    <SequenceControlBar
      class="neb-controls"
      {controls_config}
      {fullscreen}
      bind:height={controls_height}
    >
      {#if profiled.length > 1 && controls_config.visible(`path`)}
        <label class="path-control">
          Path
          <select
            value={active.key}
            onchange={(event) => {
              active_path_key = event.currentTarget.value
              active_image_idx = 0
            }}
          >
            {#each profiled as { key } (key)}<option value={key}>{key}</option>{/each}
          </select>
        </label>
      {/if}

      <SequenceControls
        visible={controls_config.visible}
        {playback}
        item_name="image"
        labels={{ play: `Play along the path` }}
        aria_label="NEB image"
        aria_valuetext={image_caption}
        disable_step_while_playing={false}
      />
      {#if controls_config.visible(`energy`)}
        <span class="image-status">
          {image_caption}
          <strong>{format_num(shown_energy, `.4~`)} {energy_unit}</strong>
        </span>
      {/if}

      {#if fullscreen || show_toggle}
        <FullscreenButton
          bind:fullscreen
          hidden={!show_toggle}
          wrapper={root}
          on_change={on_fullscreen_change}
          class="fullscreen-button"
        />
      {/if}
      {#if controls_config.visible(`export-pane`)}
        <ExportPane
          filename={export_filename}
          sources={export_sources}
          {export_formats}
          {on_export}
          toggle_props={{
            class: `neb-export-toggle`,
            title: `Export reaction path`,
            style: `position: static`,
          }}
        />
      {/if}
    </SequenceControlBar>

    <div
      class="panes"
      style:--viewer-buttons-top={controls_config.mode === `hover`
        ? `calc(${controls_height}px + 1ex)`
        : undefined}
    >
      <NebPlot
        {...plot_props}
        paths={plotted_paths}
        {profiles}
        {coord_options}
        bind:coord_mode
        bind:energy_reference
        bind:show_spline
        bind:active_path_key
        bind:active_image_idx
        shortcut_scopes={[`viewer`, `sequence`]}
        show_controls={controls_config.mode === `never` ? false : plot_props.show_controls}
      />
      <PaneDivider
        orientation="horizontal"
        bind:ratio={pane_ratio}
        aria-label="Resize reaction plot and structure panes"
      />
      <div class="structure-pane">
        {#if current_image}
          <Structure
            {...structure_props}
            vector_max_magnitudes={path_vector_max_magnitudes}
            allow_file_drop={false}
            structure={current_image.structure}
            structure_series_key={active?.path}
            show_controls={controls_config.mode === `never`
              ? false
              : structure_props.show_controls}
          />
        {/if}
      </div>
    </div>

    <StatGrid items={barrier_stats} class="barrier-summary" aria-label="Reaction barriers" />
  {/if}
  {#if profile_failures.length > 0}
    <StatusMessage message={profile_failures.join(`; `)} type="error" />
  {/if}
  <ViewerNotices>
    <StatusMessage bind:message={parse_warning_msg} type="warning" dismissible />
  </ViewerNotices>
  <ViewerError bind:message={error_msg} dismissible />
</div>

<style>
  .neb-viewer {
    position: relative;
    /* a row each for the control bar, the panes (or the empty state), the barrier tiles and
       the failed profiles, and a last one taking the height a taller viewer leaves, so the
       rows always span the box. Margins space them: a gap would also space a row left empty */
    display: grid;
    grid-template: repeat(4, auto) minmax(0, 1fr) / minmax(0, 1fr);
    container-type: inline-size;
    --sequence-controls-wrap: wrap;
    --sequence-slider-min-width: 80pt;
    > :global(.sequence-control-bar.always-visible) {
      margin-bottom: 8pt;
    }
    > .panes,
    > :global(.empty-state) {
      grid-row: 2;
    }
    > :global(.barrier-summary) {
      grid-row: 3;
      margin-top: 8pt;
    }
    > :global([role='alert']) > :global(.status-message) {
      grid-row: 4;
      margin-top: 8pt;
    }
    /* overlays span every row: placed, they count from the content box like the rows and stay
       on them when the caller's style pads the root. Unplaced, they would count from the
       padding box */
    > :global(:is(.viewer-notices, .viewer-error, .sequence-control-bar.hover-visible)) {
      grid-area: 1 / 1 / -1 / -1;
    }
  }
  /* the panes in fullscreen and the empty state take the leftover height themselves */
  .neb-viewer:is(:fullscreen, :has(> :global(.empty-state))) {
    grid-template-rows: auto minmax(0, 1fr) auto auto;
  }
  /* push the chrome buttons (fullscreen, export) to the bar's end */
  .neb-viewer :global(.neb-controls > :is(.fullscreen-button, .neb-export-toggle)) {
    margin-inline-start: auto;
  }
  .neb-viewer :global(.neb-controls > .fullscreen-button ~ .neb-export-toggle) {
    margin-inline-start: 0;
  }
  .neb-viewer:fullscreen {
    width: 100vw;
    height: 100vh;
    padding: 8pt;
    box-sizing: border-box;
    overflow: auto;
  }
  .neb-viewer:fullscreen .panes {
    min-height: 0;
    grid-auto-rows: minmax(0, 1fr);
  }
  .neb-viewer:fullscreen .panes > :global(.scatter),
  .neb-viewer:fullscreen .structure-pane,
  .neb-viewer:fullscreen .structure-pane :global(.structure) {
    height: 100% !important;
    min-height: 0 !important;
  }
  .neb-viewer.dragover {
    outline: var(--neb-dragover-border, var(--dragover-border));
    outline-offset: -1px;
    background-color: var(--neb-dragover-bg, var(--dragover-bg));
  }
  .path-control {
    display: flex;
    align-items: center;
    gap: 4pt;
    white-space: nowrap;
  }
  .image-status {
    display: inline-flex;
    align-items: baseline;
    gap: 4pt;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .image-status strong {
    color: var(--accent-color, currentColor);
  }
  .panes {
    display: grid;
    position: relative;
    /* Keep embedded viewer controls below the sequence bar. */
    isolation: isolate;
    /* one scene well around structure and plot: the scenes inside don't tint it again */
    background: var(--scene-bg);
    border-radius: var(--scene-border-radius);
    > :global(*) {
      --scene-bg: transparent;
      --scene-border-radius: 0;
    }
    grid-template-columns: minmax(0, var(--split-pane-size, 60%)) minmax(0, 1fr);
    /* stacked: the structure under the plot, a rule in place of the hidden divider */
    @container (max-width: 900px) {
      grid-template-columns: 1fr;
      gap: 8pt;
      > :global(.pane-divider) {
        display: none;
      }
      > .structure-pane {
        border-top: var(--pane-rule);
      }
    }
  }
  .structure-pane {
    min-width: 0;
  }
  .neb-viewer :global(.stat-label) {
    white-space: normal;
  }
</style>
