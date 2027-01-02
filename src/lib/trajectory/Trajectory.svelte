<script lang="ts">
  import SettingsSection from 'svelte-widgets/SettingsSection.svelte'
  import { create_clipboard_feedback, create_shortcut_flash } from 'svelte-widgets/browser'
  import { format_num } from 'svelte-widgets/format'
  import { TooltipValue } from '#lib/tooltip/index.ts'
  import { webgpu_available } from '#lib/scene/index.ts'
  import { camera_flight_registry } from '#lib/scene/camera-flight.ts'
  import type { ExportProps } from 'svelte-widgets/export'
  import type { VideoFrameOptions } from '#lib/scene/video.ts'
  import { record_video, render_video_frames } from '#lib/scene/video.ts'
  import type { MoviePlan, MovieRenderOptions, TrajectoryViewerController } from './movie.ts'
  import { plan_movie, movie_frame } from './movie.ts'
  import type {
    ScatterPlotOptions,
    HistogramOptions,
    HistogramSeries,
    Orientation,
  } from '#lib/plot/index.ts'
  import { create_delayed_flag } from 'svelte-widgets/effects'
  import {
    hide_controls,
    normalize_show_controls,
    shows_fullscreen_toggle,
  } from '#lib/controls.ts'
  import type { ElementSymbol } from '#lib/element/index.ts'
  import FileInput from 'svelte-widgets/FileInput.svelte'
  import Icon from 'svelte-widgets/Icon.svelte'
  import Spinner from 'svelte-widgets/Spinner.svelte'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import ViewerNotices from '#lib/layout/ViewerNotices.svelte'
  import TaskStatus from 'svelte-widgets/TaskStatus.svelte'
  import {
    Atom,
    Auto,
    ScatterPlot as ScatterPlotIcon,
    ChartLine,
    Check,
    Histogram as HistogramIcon,
    TwoColumns,
    Database,
    Graph,
  } from 'svelte-widgets/icons'
  import { abortable, clamp, label_to_text, to_error, value_key } from 'svelte-widgets/utils'
  import {
    display_idx,
    from_display_idx,
    parse_axis_label,
    parse_warnings_notice,
    trajectory_property_config,
  } from '#lib/labels.ts'
  import type { TrajPropertyConfig } from '#lib/labels.ts'
  import { is_valid_index, same_values, type Vec2, type Vec3 } from '#lib/math.ts'
  import type TrajectoryRdfPane from '#lib/rdf/TrajectoryRdfPane.svelte'
  import { FullscreenButton, type Viewer3DProps } from '#lib/layout/index.ts'
  import { pick_pane_orientation } from '#lib/layout/pane-orientation.ts'
  import { SHORTCUTS } from '#lib/shortcuts.ts'
  import { shortcut_title } from 'svelte-widgets/shortcuts'
  import { ToolbarMenu } from '#lib/overlays/index.ts'
  import { create_viewer_panes } from '#lib/overlays/viewer-panes.svelte.ts'
  import PaneDivider from 'svelte-widgets/SplitPane.svelte'
  import SequenceControlBar from '#lib/layout/SequenceControlBar.svelte'
  import SequenceControls from 'svelte-widgets/SequenceControls.svelte'
  import { is_sequence_key_target } from 'svelte-widgets/sequence-player'
  import { highlight_site_union } from '#lib/plot/core/structure-input.ts'
  import { to_color_scale_config } from '#lib/plot/core/scales.ts'
  import type { ColorScaleConfig, ScatterHandlerProps } from '#lib/plot/core/types.ts'
  import { Histogram, ScatterPlot, SharedHoverTooltip } from '#lib/plot/index.ts'
  import type { Dims as PlotHeaderDims } from '#lib/plot/core/components/ChartHeaderControls.svelte'
  import { DEFAULTS } from '#lib/settings.ts'
  import type {
    Site,
    StructurePane,
    StructureOptions,
    StructureSettings,
  } from '#lib/structure/index.ts'
  import { get_orig_site_idx, site_stride } from '#lib/structure/site.ts'
  import { polyhedra_options_from } from '#lib/structure/polyhedra.ts'
  import { strategy_bonding_options } from '#lib/structure/bonding.ts'
  import { applies_to_structure } from '#lib/structure/settings.ts'
  import { DEFAULT_ATOM_COLOR_CONFIG } from '#lib/structure/atom-properties.ts'
  import type { AtomColorConfig } from '#lib/structure/atom-properties.ts'
  import { DEFAULT_CUTAWAY } from '#lib/structure/cutaway.ts'
  import { is_vector_key } from '#lib/structure/vectors.ts'
  import { has_usable_lattice } from '#lib/structure/validation.ts'
  import { rdf_bin_site_index } from '#lib/rdf/compute-rdf.ts'
  import {
    element_site_indices,
    scene_site_indices,
    site_source_atoms,
  } from './linked-sites.ts'
  import type { FrameChannels } from './frame.ts'
  import Structure from '#lib/structure/Structure.svelte'
  import type { HotspotResult, HotspotMetric, HotspotCoverage } from './hotspots.ts'
  import { hotspot_display_values } from './hotspots.ts'
  import type { HotspotScale } from './hotspot-colors.ts'
  import {
    hotspot_colors,
    hotspot_field_geometry,
    hotspot_cloud_colors,
    hotspot_probe,
    DEFAULT_HOTSPOT_CLOUD,
  } from './hotspot-colors.ts'
  import { collected_frame_idx } from '#lib/structure/trajectory-lines.ts'
  import { range } from 'd3-array'
  import { scaleLinear } from 'd3-scale'
  import type { ComponentProps, Snippet } from 'svelte'
  import { getAbortSignal, tick as flush_updates, untrack } from 'svelte'
  import { focus_within, tooltip, viewer_keydown } from 'svelte-widgets/attachments'
  import { SvelteSet } from 'svelte/reactivity'
  import type TrajectoryDataInspector from './TrajectoryDataInspector.svelte'
  import TrajectoryExportPane from './TrajectoryExportPane.svelte'
  import TrajectoryInfoPane from './TrajectoryInfoPane.svelte'
  import type {
    ParseProgress,
    TrajectoryPositionStream,
    TrajectoryXQuantity,
    TrajHandlerData,
  } from './index.ts'
  import {
    collect_trajectory_positions,
    no_full_pass_message,
    positive_int,
  } from './analysis.ts'
  import DisplacementOverlay from '#lib/structure-diff/DisplacementOverlay.svelte'
  import { format_drift } from '#lib/structure-diff/compute.ts'
  import {
    type DiffReference,
    trajectory_diffs,
    validate_adjacent_frames,
  } from '#lib/structure-diff/trajectory.ts'
  import {
    create_local_order_tracker,
    LOCAL_ORDER_COLORINGS,
    local_order_color_config,
    local_order_coloring_label,
    type LocalOrderColoring,
    solid_liquid_colors,
    SOLID_FRACTION_KEY,
  } from './local-order.svelte.ts'
  import SettingsGroup from 'svelte-widgets/SettingsGroup.svelte'
  import { suggest_trail_stride } from './runs/accumulate.ts'
  import {
    available_x_quantities,
    build_x_map,
    generate_axis_labels,
    generate_axis_ranges,
    generate_axis_scale_types,
    generate_plot_series,
    find_temperature,
    is_energy_property,
    plateau_estimate,
    property_config_for,
    with_visible_properties,
    get_frame_step_samples,
    get_frame_time_step,
    prepare_trajectory_scatter_series,
    should_hide_plot,
    X_QUANTITY_LABELS,
  } from './plotting.ts'
  import type { TrajectoryRun } from './run.ts'
  import {
    create_trajectory_session,
    type TrajectorySessionOptions,
  } from './session.svelte.ts'
  import EmptyState from 'svelte-widgets/EmptyState.svelte'
  import type {
    MaterialPayload,
    MaterialSource,
    OpenedMaterial,
  } from '#lib/file-viewer/open.ts'
  import { open_material, MaterialOpenError } from '#lib/file-viewer/open.ts'
  import * as file_io from '../io/index.ts'
  import { HDF5_EXT_REGEX } from '../constants.ts'
  import { get_unsupported_format_message } from './format-detect.ts'
  import type { OpenTrajectoryOptions } from './open.ts'
  import { Hdf5GroupSelectionRequiredError } from './parse/hdf5-errors.ts'
  import { trajectory_from_frames } from './runs/memory.ts'
  import TrajectoryError from './TrajectoryError.svelte'

  type PendingSource = { input: MaterialSource; payload?: MaterialPayload }

  export type TrajectoryPane =
    | `controls`
    | `info`
    | `msd`
    | `vacf`
    | `rdf`
    | `spectroscopy`
    | `hotspots`
    | `structure-id`
    | `export`
    | `flight`
  export type TrajectoryDisplayMode = `auto` | `structure+plot` | `structure` | `plot`
  export type TrajectoryPlotType = `time-series` | `distribution`
  export type TrajectoryControlName =
    | `filename`
    | `nav`
    | `step`
    | `fps`
    | `info-pane`
    | `export-pane`
    | `msd-pane`
    | `vacf-pane`
    | `rdf-pane`
    | `spectroscopy-pane`
    | `hotspots-pane`
    | `structure-id-pane`
    | `data-inspector-pane`
    | `x-axis`
    | `view-mode`
    | `fullscreen`
  type ControlsProps = {
    trajectory: TrajectoryRun
    current_step_idx: number
    total_frames: number
    on_step_change: (idx: number) => void
  }
  type EventHandler = (data: TrajHandlerData) => void

  const DISPLAY_MODES = [
    { mode: `auto`, icon: Auto, label: `Automatic` },
    { mode: `structure`, icon: Atom, label: `Structure-only` },
    { mode: `structure+plot`, icon: TwoColumns, label: `Structure + Plot` },
    { mode: `plot`, icon: ScatterPlotIcon, label: `Plot-only` },
  ] as const
  const pane_props = { style: `--pane-max-height: var(--traj-pane-max-height)` }
  // Trails get a 64 MB position budget; larger runs trade smoothness for frame stride
  const TRAIL_POSITION_MAX_BYTES = 64 * 1024 * 1024

  let {
    trajectory = $bindable(),
    source,
    loading_options = {},
    allow_file_drop = DEFAULTS.trajectory.allow_file_drop,
    session_options,
    spinner_props = {},
    on_file_load,
    on_error,
    structure_series_key = trajectory,
    current_step_idx = $bindable(0),
    fps = $bindable(DEFAULTS.trajectory.fps),
    fps_range = DEFAULTS.trajectory.fps_range,
    auto_play = DEFAULTS.trajectory.auto_play,
    display_mode = $bindable(DEFAULTS.trajectory.display_mode),
    plot_type = $bindable(DEFAULTS.trajectory.plot_type),
    distribution_property = $bindable(),
    pane_layout = DEFAULTS.trajectory.pane_layout,
    pane_ratio = $bindable(0.5),
    structure_props = {},
    live_scene_props = $bindable(),
    supercell_scaling = $bindable(structure_props.supercell_scaling ?? `1x1x1`),
    scatter_props = {},
    histogram_props = {},
    property_labels,
    x_quantity = $bindable(),
    visible_properties = $bindable(),
    diff_reference = $bindable(`off`),
    local_order = $bindable(`off`),
    relative_energy = $bindable(false),
    step_labels = DEFAULTS.trajectory.step_labels,
    plot_skimming = true,
    show_controls,
    fullscreen = $bindable(false),
    fullscreen_target,
    hovered = $bindable(false),
    wrapper = $bindable(),
    width = $bindable(0),
    height = $bindable(0),
    trajectory_controls,
    extra_controls,
    active_pane = $bindable(null),
    data_inspector_open = $bindable(false),
    on_step_change,
    on_play,
    on_pause,
    on_end,
    on_loop,
    on_frame_rate_change,
    on_display_mode_change,
    on_fullscreen_change,
    on_controller,
    export_formats,
    export_filename,
    on_export,
    ...rest
  }: Viewer3DProps<TrajectoryControlName, TrajHandlerData> & {
    // Caller-supplied runs are borrowed (dispose them yourself); runs opened from source or
    // drops are owned and disposed here. Build one with trajectory_from_frames() or open_trajectory().
    trajectory?: TrajectoryRun
    // URL, File or { data, filename }: parsed in a worker where available, with an HDF5 group
    // picker for multi-group files
    source?: MaterialSource
    // Parse options for `source` and dropped files: HDF5 group, atom type to element map, byte threshold for lazy frame indexing.
    loading_options?: Pick<
      OpenTrajectoryOptions,
      'hdf5_group_path' | 'atom_type_mapping' | 'index_above_bytes'
    >
    // Set false when the parent owns loading
    allow_file_drop?: boolean
    // Frame cache bounds (frames, site records, bytes) and scrub/prefetch delays, read once
    // at mount
    session_options?: TrajectorySessionOptions
    // Props for the spinner shown while a trajectory loads.
    spinner_props?: ComponentProps<typeof Spinner>
    // Called after a trajectory is loaded from `source` or a dropped file.
    on_file_load?: EventHandler
    // Called when loading a trajectory fails.
    on_error?: EventHandler
    // Stable identity when a host regenerates frames within the same displayed structure
    structure_series_key?: unknown
    // Frame on display
    current_step_idx?: number
    // Playback speed in frames per second.
    fps?: number
    // Allowed [min, max] of the playback speed.
    fps_range?: Readonly<Vec2>
    // Start playing when a trajectory is shown. Paused while the spectroscopy pane is open.
    auto_play?: boolean
    // Automatic prefers structure-only for missing or visually flat plot data.
    display_mode?: TrajectoryDisplayMode
    // Plot properties as a `time-series` over the run or as a `distribution` histogram.
    plot_type?: TrajectoryPlotType
    // Independent of time-series visibility; uses the highest-priority property if unset.
    distribution_property?: string | null
    // 'auto' adapts to the element size, 'horizontal'/'vertical' force a split direction
    pane_layout?: `auto` | Orientation
    // Fraction of the space given to the structure pane, the plot gets the rest.
    pane_ratio?: number
    // Props forwarded to the structure viewer.
    structure_props?: Omit<StructureOptions, `active_pane` | `hidden_elements`>
    // Bind-only: the structure viewer's live scene settings, structure_props.scene_props plus
    // the user's edits in its controls (edited in place, so reads of its fields stay reactive)
    live_scene_props?: StructureSettings
    // Supercell of the shown frame as repeats along a, b and c, e.g. `2x2x2`. Starts from `structure_props.supercell_scaling`.
    supercell_scaling?: string
    // Props forwarded to the time-series scatter plot. Axes and hidden series are managed here.
    scatter_props?: Omit<ScatterPlotOptions, `x_axis` | `y_axis` | `y2_axis` | `hidden_series`>
    // Props forwarded to the distribution histogram. Series, mode and secondary axes are managed here.
    histogram_props?: Omit<
      HistogramOptions,
      `series` | `hidden_series` | `mode` | `selected_series_idx` | `x2_axis` | `y2_axis`
    >
    // Display labels per property key, merged with trajectory_property_config
    property_labels?: Record<string, string>
    // What the plot's x axis counts: 'frame' (position in the run), 'step' (the MD step
    // recorded in the file) or 'time' (step x the file's timestep). Unset picks the most
    // informative one the data supports; the resolved choice is written back.
    x_quantity?: TrajectoryXQuantity
    // Bindable exact property keys (independent of display labels) of the time-series plot;
    // [] hides every series. Legend clicks and isolation edit it; histograms use
    // distribution_property instead.
    visible_properties?: string[]
    // Displacements of each frame against the first or the previous frame: reference ghosts,
    // arrows and atoms colored by |Δr|, plus an RMSD-vs-first-frame plot series (`rmsd`)
    diff_reference?: DiffReference
    // Color atoms by Steinhardt local order of each frame (Lechner-Dellago q̄4 or q̄6, by frame
    // 1's shell, or the ten Wolde-Frenkel solid/liquid label), computed lazily in a worker, and
    // add the per-frame
    // solid fraction (`solid_fraction`) to the plot, e.g. to watch a solid-liquid coexistence
    // interface move while the temperature settles
    local_order?: LocalOrderColoring
    // Plot each energy relative to its first finite recorded value; source data is unchanged.
    relative_energy?: boolean
    // Slider labels: n evenly spaced ticks (n > 0), every |n|th step (n < 0), or exact indices
    step_labels?: number | number[]
    // Clicking the plot moves the playhead
    plot_skimming?: boolean
    // element the fullscreen button and `f` key fullscreen, e.g. a host component wrapping this
    // viewer with its own panes (default: this viewer)
    fullscreen_target?: HTMLElement
    // Replaces the default playback controls. Receives the run, current frame, frame count and a step setter.
    trajectory_controls?: Snippet<[ControlsProps]>
    // Extra actions beside the default playback controls.
    extra_controls?: Snippet
    // The focused floating pane (controls, info, frames, analyses, export); pinned ones stay beside it
    active_pane?: TrajectoryPane | null
    // The data inspector, a resizable sidebar beside the structure and plot. Not a
    // floating pane, so it stays open beside whichever pane is active. Hiding its
    // `data-inspector-pane` control (or all controls) hides the sidebar too.
    data_inspector_open?: boolean
    // Called after every change of the shown frame (slider, keys, playback, plot click).
    on_step_change?: EventHandler
    // Called when playback starts.
    on_play?: EventHandler
    // Called when playback pauses.
    on_pause?: EventHandler
    // Called when playback reaches the last frame, before it wraps around.
    on_end?: EventHandler
    // Called when playback wraps from the last frame back to the first.
    on_loop?: EventHandler
    // Called when `fps` changes.
    on_frame_rate_change?: EventHandler
    // Called when the user picks a display mode from the view-mode menu.
    on_display_mode_change?: EventHandler
    // Scripted playback and movies (see TrajectoryViewerController); null on unmount.
    // Keep a display mode that shows the structure while driving it.
    on_controller?: (controller: TrajectoryViewerController | null) => void
  } & ExportProps = $props()
  // own element: an unbound `wrapper` prop resets whenever a parent's spread props re-evaluate
  let root = $state<HTMLDivElement>()

  let loading = $state(false)
  let progress = $state<ParseProgress | null>(null)
  let error_msg = $state<string | null>(null)
  // The run this component opened (vs one the caller passed in); disposed on replacement
  let owned = $state.raw<{ material: OpenedMaterial; run: TrajectoryRun }>()
  let load_controller: AbortController | undefined
  // HDF5 files holding several trajectories wait here for the user's pick
  let hdf5_selection = $state.raw<{ groups: string[]; input: PendingSource } | undefined>(
    undefined,
  )
  let hdf5_picker_open = $state(false)
  const compare_paths = (first: string, second: string): number =>
    first.localeCompare(second, undefined, { numeric: true })
  const hdf5_path_groups = $derived.by(() => {
    const groups = Map.groupBy(hdf5_selection?.groups ?? [], (path) => {
      const slash_idx = path.lastIndexOf(`/`)
      return slash_idx > 0 ? path.slice(0, slash_idx) : `/`
    })
    return [...groups]
      .toSorted(([first], [second]) => compare_paths(first, second))
      .map(([trunk, group_paths]) => ({ trunk, paths: group_paths.toSorted(compare_paths) }))
  })
  const hdf5_leaf = (path: string): string => path.slice(path.lastIndexOf(`/`) + 1)

  // Adopt `run` as the one on display; the previous owned run is disposed only now, so a
  // failed or superseded load never leaves the viewer empty
  const adopt = (opened: Extract<OpenedMaterial, { type: `trajectory` }>): void => {
    const previous = owned?.material
    trajectory = opened.data
    // Bindable writes may proxy the run; retain the bound identity for ownership checks.
    owned = { material: opened, run: trajectory }
    current_step_idx = 0
    if (previous !== opened) previous?.dispose()
  }

  // A caller can replace a run opened here through bind:trajectory. Release only the run
  // this component owns; caller-supplied runs remain the caller's responsibility.
  $effect(() => {
    const displayed_run = trajectory
    if (owned && displayed_run !== owned.run) {
      owned.material.dispose()
      owned = undefined
    }
  })

  // Every load supersedes the one before it: abort decompression/parsing and forget any
  // pending HDF5 pick
  const begin_load = (): AbortController => {
    load_controller?.abort(new DOMException(`Superseded by a newer load`, `AbortError`))
    load_controller = new AbortController()
    hdf5_selection = undefined
    hdf5_picker_open = false
    loading = true
    progress = null
    error_msg = null
    return load_controller
  }
  const end_load = (controller: AbortController): void => {
    if (load_controller !== controller) return
    loading = false
    progress = null
  }

  const report_error = (message: string, details: TrajHandlerData = {}): void => {
    error_msg = message
    on_error?.({ error_msg: message, ...details })
  }
  const source_name = ({ input }: PendingSource): string => {
    if (typeof input === `string` || input instanceof URL) {
      return file_io.basename_from_url(String(input))
    }
    if (typeof File !== `undefined` && input instanceof File) return input.name
    return `filename` in input ? input.filename : ``
  }

  async function open_source(
    pending: PendingSource,
    controller: AbortController,
    hdf5_group_path: string | undefined = loading_options.hdf5_group_path,
  ): Promise<void> {
    const { input } = pending
    const material_source = pending.payload ?? input
    const on_progress = (update: ParseProgress): void => {
      if (load_controller === controller) progress = update
    }
    // Inflating a gzipped HDF5 into browser-managed storage happens before any parse progress
    // arrives and can take a while, so say so instead of showing a bare spinner
    if (!pending.payload && file_io.hdf5_compression_format(source_name(pending)) === `gzip`) {
      progress = {
        current: 0,
        total: 100,
        stage: `Decompressing HDF5 into temporary browser-managed storage…`,
      }
    }
    try {
      let opened = await open_material(material_source, {
        ...loading_options,
        // a one-frame XYZ/XDATCAR/dump parses like the same file with more frames
        single_frame_trajectories: true,
        hdf5_group_path,
        signal: controller.signal,
        on_progress,
        on_acquired: (payload) => (pending.payload = payload),
      })
      if (load_controller !== controller || controller.signal.aborted) return opened.dispose()
      if (opened.type === `structure`) {
        const { data: structure, filename, warnings, provenance } = opened
        const run = trajectory_from_frames([{ structure, step: 0, metadata: {} }], {
          provenance: { filename, source_bytes: provenance.file_size },
          warnings,
        })
        opened = { ...opened, type: `trajectory`, data: run, dispose: () => run.dispose() }
      }
      if (opened.type !== `trajectory`) {
        opened.dispose()
        throw new Error(`${opened.filename} is ${opened.type}, not a trajectory`)
      }
      const run = opened.data
      adopt(opened)
      on_file_load?.({
        trajectory: run,
        frame_count: run.frame_count,
        total_atoms: run.atom_count,
        ...opened.provenance,
      })
    } catch (error) {
      if (load_controller !== controller || controller.signal.aborted) return
      if (error instanceof Hdf5GroupSelectionRequiredError) {
        hdf5_selection = { groups: error.groups, input: pending }
        hdf5_picker_open = true
        return
      }
      const name = source_name(pending)
      // Payload head for get_unsupported_format_message's binary sniff. Buffers transferred to
      // the parse worker are detached (byteLength 0); HDF5 Blobs are binary by design
      const { data: acquired = pending.input, filename = `` } = pending.payload ?? {}
      const head =
        acquired instanceof ArrayBuffer && acquired.byteLength
          ? new TextDecoder().decode(acquired.slice(0, 8192))
          : typeof acquired === `string`
            ? acquired
            : pending.payload && acquired instanceof Blob && !HDF5_EXT_REGEX.test(filename)
              ? // the sniff only refines the message: an unreadable Blob still reports `error`
                await acquired
                  .slice(0, 8192)
                  .text()
                  .catch(() => ``)
              : ``
      if (load_controller !== controller || controller.signal.aborted) return // newer load
      const unsupported = get_unsupported_format_message(name, head)
      const prefix =
        error instanceof MaterialOpenError && error.stage === `acquire`
          ? `Failed to load trajectory`
          : `Failed to parse trajectory`
      const message = `${prefix}: ${name ? `${name}: ` : ``}${to_error(error).message}`
      report_error(unsupported || message, {
        filename: name,
        ...(error instanceof MaterialOpenError && error.provenance),
      })
    } finally {
      end_load(controller)
    }
  }

  async function select_hdf5_group(path: string): Promise<void> {
    const selection = hdf5_selection
    if (!selection) return
    const controller = begin_load()
    hdf5_selection = selection
    await open_source(selection.input, controller, path)
    // A failed pick reopens the picker with the reason so another group can be tried
    if (load_controller === controller && error_msg) hdf5_picker_open = true
  }

  // === sources: prop, URL, drop ===
  // Reload on a changed option value, never on a parent passing a fresh but equal object
  // (that re-ran the effect, whose cleanup aborted the running load)
  const loading_key = $derived(value_key(loading_options))
  let loaded: { source: typeof source; key: string } | undefined
  $effect(() => {
    const [input, key] = [source, loading_key]
    if (input === loaded?.source && key === loaded?.key) return
    loaded = { source: input, key }
    // Hosts that clear a URL trait often send `` or null rather than undefined
    if (!input) return
    const controller = begin_load()
    // untracked: open_source reads loading_options itself, which loading_key already tracks
    untrack(() => void open_source({ input }, controller))
    return () => {
      if (load_controller === controller) {
        controller.abort(new DOMException(`Source changed`, `AbortError`))
        end_load(controller)
      }
    }
  })
  $effect(() => () => {
    load_controller?.abort(new DOMException(`Viewer unmounted`, `AbortError`))
    owned?.material.dispose()
    owned = undefined
  })

  // === session: frames, playback, scrub/commit, cache ===
  let frame_error = $state.raw<{ run: TrajectoryRun; idx: number; message: string } | null>(
    null,
  )
  const event_data = (): TrajHandlerData => ({
    step_idx: current_step_idx,
    frame_count: session.frame_count,
    frame: session.numeric_frame ?? undefined,
  })
  let structure_display_mode = $derived(structure_props.display_mode ?? `structure`)
  // Writable: the structure pane toggles it, a host-side change resets it (value-level like
  // configured_trajectory_lines). Off unless asked for.
  let configured_image_atoms = $derived(Boolean(structure_props.show_image_atoms))
  let image_atoms = $derived(configured_image_atoms)
  let atom_color_config = $derived(
    structure_props.atom_color_config ?? { ...DEFAULT_ATOM_COLOR_CONFIG },
  )
  const frame_channels = $derived.by((): FrameChannels | undefined => {
    // Inspectors, exports and arbitrary host snippets/callbacks need complete properties.
    // Ordinary atom hover uses only species, coordinates and bonds. Analyses read their
    // own channels from the source, independently of this display packet.
    if (
      inspector_shown ||
      ([`info`, `export`] as const).some(
        (pane) => structure_pane === pane || structure_pinned.has(pane),
      ) ||
      structure_props.children ||
      structure_props.on_camera_move ||
      structure_props.on_camera_reset ||
      on_step_change ||
      on_play ||
      on_pause ||
      on_end ||
      on_loop ||
      atom_color_config.mode === `custom`
    )
      return undefined
    const frame =
      session.scene_frame?.run === trajectory ? session.scene_frame?.frame : undefined
    if (!frame) return undefined
    const available = frame.available_vector_keys ?? frame.vector_keys
    const vectors = available.filter(
      (key) =>
        key === `selective_dynamics` ||
        (atom_color_config.mode === `property` && atom_color_config.property_key === key) ||
        (show_structure &&
          is_vector_key(key) &&
          trail_scene_props.vector_configs?.[key]?.visible !== false),
    )
    return vectors.length === available.length ? undefined : { vectors }
  })
  const frame_preparation = $derived.by(() => {
    if (!show_structure || !trajectory?.prepare_frame || trajectory.atom_count < 2000)
      return undefined
    const props = trail_scene_props
    const bonding_strategy = props.bonding_strategy ?? DEFAULTS.structure.bonding_strategy
    const crystal = `lattice` in trajectory.preview.structure
    const show_polyhedra = applies_to_structure(
      props.show_polyhedra ?? DEFAULTS.structure.show_polyhedra,
      crystal,
    )
    return {
      bonds:
        applies_to_structure(props.show_bonds ?? DEFAULTS.structure.show_bonds, crystal) ||
        show_polyhedra,
      bonding_strategy,
      // the options the scene bonds with, so its bond search hits the prepared frame's bonds
      bonding_options: $state.snapshot(
        strategy_bonding_options(props.bonding_options, bonding_strategy),
      ),
      auto_bond_order: props.auto_bond_order ?? DEFAULTS.structure.auto_bond_order,
      ...(show_polyhedra && { polyhedra: polyhedra_options_from(props) }),
      ...((props.vector_origin_gap ?? DEFAULTS.structure.vector_origin_gap) === 0 && {
        vector_geometry: {
          vector_configs: Object.fromEntries(
            Object.entries(props.vector_configs ?? {}).map(([key, { visible, scale }]) => [
              key,
              { visible, scale },
            ]),
          ),
          vector_normalize: props.vector_normalize ?? DEFAULTS.structure.vector_normalize,
          vector_scale: props.vector_scale ?? DEFAULTS.structure.vector_scale,
          // the run's per-key maxima, so arrows keep one scale across frames and shrink as a
          // relaxation converges (unset, scaling per frame, until its scan settles them)
          vector_max_magnitudes: session.vector_max_magnitudes,
          vector_scale_mode: props.vector_scale_mode,
          vector_uniform_thickness:
            props.vector_uniform_thickness ?? DEFAULTS.structure.vector_uniform_thickness,
          vector_shaft_radius:
            props.vector_shaft_radius ?? DEFAULTS.structure.vector_shaft_radius,
          vector_arrow_head_radius:
            props.vector_arrow_head_radius ?? DEFAULTS.structure.vector_arrow_head_radius,
          vector_arrow_head_length:
            props.vector_arrow_head_length ?? DEFAULTS.structure.vector_arrow_head_length,
        },
      }),
    }
  })
  const uses_structure_renderer = () =>
    webgpu_available() && show_structure && structure_display_mode !== `slice`
  const session = create_trajectory_session(
    {
      run: () => (loading || error_msg || hdf5_picker_open ? undefined : trajectory),
      preparation: () => frame_preparation,
      channels: () => frame_channels,
      wait_for_render: uses_structure_renderer,
      index: () => current_step_idx,
      set_index: (idx) => (current_step_idx = idx),
      fps: () => fps,
      set_fps: (value) => (fps = value),
      fps_range: () => fps_range,
      should_auto_play: () => auto_play && active_pane !== `spectroscopy`,
      on_play: () => on_play?.(event_data()),
      on_pause: () => on_pause?.(event_data()),
      on_end: () => on_end?.(event_data()),
      on_loop: () => on_loop?.(event_data()),
      on_step_change: () => on_step_change?.(event_data()),
      on_frame_error: (frame_idx, error) => {
        console.error(`Failed to load frame ${display_idx(frame_idx)}:`, error)
        const message = `Failed to load frame ${display_idx(frame_idx)}: ${error.message}`
        if (trajectory) frame_error = { run: trajectory, idx: frame_idx, message }
      },
    },
    untrack(() => session_options), // read once: the session sizes its caches at creation
  )
  // An async frame read (worker, remote host) shows the spinner once it runs long: every
  // playback or scrub step starts one, and an instant spinner flashed and shifted the bar
  const slow_read = create_delayed_flag(() => session.loading)
  const { player, controller } = session
  const select_frame = (idx: number) => {
    player.pause()
    session.commit(idx)
  }
  let movie_abort: AbortController | undefined
  let movie_generation = 0
  $effect(() => {
    void trajectory
    return () => {
      movie_generation++
      movie_abort?.abort(new DOMException(`Trajectory replaced or unmounted`, `AbortError`))
    }
  })
  let hotspot_result = $state.raw<HotspotResult>()
  let hotspot_coverage = $state<HotspotCoverage>()
  const hotspot_pattern_id = $props.id()
  async function prepare_structure_frame(
    idx: number,
    cancellation?: AbortSignal,
  ): Promise<void> {
    const timeout = AbortSignal.timeout(120_000)
    const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout
    await flush_updates()
    await session.wait_for_frame(idx, signal)
    // An already-rendered frame can acquire new overlays without changing its token.
    // Re-read after each wait: a retry or toggle can supersede the awaited request.
    for (const request of [positions, adjacent]) {
      for (let current = request.pending; current; current = request.pending) {
        await abortable(() => current, signal)
        await flush_updates()
      }
    }
    const error = positions.error ?? adjacent.error
    if (error) throw new Error(error)
  }
  const prepare_movie_frame = async (idx: number, cancellation?: AbortSignal) => {
    if (!trajectory || !is_valid_index(idx, trajectory.frame_count))
      throw new RangeError(`Movie source frame ${display_idx(idx)} is unavailable`)
    if (!uses_structure_renderer())
      throw new Error(`Select a view mode containing the structure before rendering a movie`)
    cancellation?.throwIfAborted()
    select_frame(idx)
    await prepare_structure_frame(idx, cancellation)
  }
  const movie_canvas = () => {
    const canvas = root?.querySelector<HTMLCanvasElement>(`.structure canvas`)
    if (!canvas) throw new Error(`Trajectory canvas is not ready`)
    return canvas
  }
  const inspect_movie = async () => {
    const was_playing = player.is_playing
    try {
      await prepare_movie_frame(current_step_idx)
      const camera = camera_flight_registry.get(movie_canvas())
      if (!camera || !trajectory) throw new Error(`Trajectory camera is not ready`)
      const min: Vec3 = [Infinity, Infinity, Infinity]
      const max: Vec3 = [-Infinity, -Infinity, -Infinity]
      const frame = session.numeric_frame
      if (!frame) throw new Error(`Trajectory display frame is not ready`)
      const stride = site_stride(frame.vector_keys)
      for (let atom_idx = 0; atom_idx < frame.sites.length; atom_idx++) {
        for (let axis = 0; axis < 3; axis++) {
          const value = frame.coordinates[atom_idx * stride + axis]
          min[axis] = Math.min(min[axis], value)
          max[axis] = Math.max(max[axis], value)
        }
      }
      return {
        frame_count: trajectory.frame_count,
        atom_count: trajectory.atom_count,
        filename: trajectory.provenance.filename,
        camera: camera.capture(),
        viewport_height: movie_canvas().clientHeight,
        bounds: { min, max },
        warnings: trajectory.warnings,
      }
    } finally {
      if (was_playing) player.play()
    }
  }
  const run_movie = async (
    plan: MoviePlan,
    options: MovieRenderOptions,
    render: (canvas: HTMLCanvasElement, options: VideoFrameOptions) => Promise<void>,
  ) => {
    if (movie_abort) throw new Error(`A movie is already rendering in this viewer`)
    const run = trajectory
    if (!run) throw new Error(`No trajectory loaded`)
    // Revalidate saved plans against this source before changing the viewer.
    const checked = plan_movie(plan, run.frame_count, plan.camera.keyframes[0])
    const original_idx = current_step_idx
    const was_playing = player.is_playing
    const generation = movie_generation
    const request = new AbortController()
    movie_abort = request
    const signal = options.signal
      ? AbortSignal.any([request.signal, options.signal])
      : request.signal
    try {
      await render(movie_canvas(), {
        ...checked.video,
        total_frames: checked.video.frame_count,
        camera_flight: checked.camera,
        camera_viewport_height: checked.camera_viewport_height,
        fit: checked.fit,
        signal,
        on_progress: options.on_progress,
        on_step: (idx) => prepare_movie_frame(movie_frame(checked, idx), signal),
      })
      signal.throwIfAborted()
      options.on_progress?.(100)
    } finally {
      try {
        if (trajectory === run && generation === movie_generation) {
          await prepare_movie_frame(original_idx)
          if (was_playing) player.play()
        }
      } finally {
        if (movie_abort === request) movie_abort = undefined
      }
    }
  }
  const viewer_controller: TrajectoryViewerController = {
    ...controller,
    async load(input, options = {}) {
      options.signal?.throwIfAborted()
      const request = begin_load()
      const abort = () => request.abort(options.signal?.reason)
      options.signal?.addEventListener(`abort`, abort, { once: true })
      try {
        await open_source({ input }, request, options.hdf5_group_path)
        request.signal.throwIfAborted()
        if (hdf5_selection) throw new Hdf5GroupSelectionRequiredError(hdf5_selection.groups)
        if (error_msg) throw new Error(error_msg)
        await prepare_movie_frame(0, options.signal)
      } finally {
        options.signal?.removeEventListener(`abort`, abort)
      }
    },
    prepare_frame: prepare_movie_frame,
    inspect: inspect_movie,
    async plan_movie(request) {
      const info = await inspect_movie()
      return plan_movie(
        {
          ...request,
          camera_viewport_height: request.camera_viewport_height ?? info.viewport_height,
        },
        info.frame_count,
        info.camera,
      )
    },
    render_movie: (plan, on_frame, options = {}) =>
      run_movie(plan, options, (canvas, settings) =>
        render_video_frames(canvas, settings, { frame: on_frame }),
      ),
    export_movie: (plan, options = {}) =>
      run_movie(plan, options, (canvas, settings) =>
        record_video(canvas, trajectory?.provenance.filename ?? `trajectory`, {
          ...options,
          ...settings,
          bitrate: plan.video.bitrate,
        }),
      ),
    cancel_movie: () => movie_abort?.abort(new DOMException(`Movie cancelled`, `AbortError`)),
  }
  let hotspot_metric = $state<HotspotMetric>(`energy`)
  let hotspot_min_atoms = $state(10)
  let hotspot_threshold = $state(1.25)
  let show_heatmap = $state(true)
  let hotspot_cloud = $state({ ...DEFAULT_HOTSPOT_CLOUD })
  let hotspot_numeric_scale = $state<HotspotScale>()
  const hotspot_scale = $derived(
    hotspot_numeric_scale?.metric === hotspot_metric ? hotspot_numeric_scale : undefined,
  )
  let hotspot_cutaway = $state({ ...DEFAULT_CUTAWAY })
  const hotspot_values = $derived(
    hotspot_result
      ? hotspot_display_values(hotspot_result, hotspot_metric, hotspot_min_atoms)
      : undefined,
  )
  const field_geometry = $derived(
    hotspot_result && session.scene_frame
      ? hotspot_field_geometry(hotspot_result, session.scene_frame.frame)
      : undefined,
  )
  const heatmap_colors = $derived(
    hotspot_values && hotspot_scale
      ? hotspot_colors(hotspot_values, hotspot_scale)
      : undefined,
  )
  const atom_color_field = $derived(
    show_heatmap && field_geometry && heatmap_colors
      ? { ...field_geometry, colors: heatmap_colors }
      : undefined,
  )
  const cloud_colors = $derived(
    hotspot_cloud.visible && hotspot_values && hotspot_scale
      ? hotspot_cloud_colors(
          hotspot_values,
          hotspot_scale,
          hotspot_cloud.base_color,
          hotspot_cloud.hot_color,
        )
      : undefined,
  )
  const volume_color_field = $derived(
    field_geometry && cloud_colors ? { ...field_geometry, colors: cloud_colors } : undefined,
  )
  const cutaway = $derived(
    field_geometry && hotspot_cutaway.mode !== `off`
      ? { ...hotspot_cutaway, cartesian_to_fractional: field_geometry.cartesian_to_fractional }
      : structure_props.cutaway,
  )
  let total_frames = $derived(session.frame_count)
  let current_frame = $derived(session.current_frame)
  let scrub_active = $derived(session.scrubbing)
  // Shown while the failed frame is still the one requested: a new run, another step or a
  // frame that did load clears it, and the banner's dismiss button overrides it. Derived
  // rather than cleared by an effect so a synchronous read failure (which nulls
  // current_frame in the same batch that reports it) is not wiped before it renders.
  let frame_error_msg = $derived(
    frame_error &&
      frame_error.run === trajectory &&
      frame_error.idx === current_step_idx &&
      !current_frame
      ? frame_error.message
      : undefined,
  )
  $effect(() => {
    on_controller?.(viewer_controller)
    return () => on_controller?.(null)
  })
  $effect(() => {
    if (active_pane === `spectroscopy`) player.pause()
  })
  // Only on a real change: the initial value is no change, but its normalisation onto the
  // fps grid (7.26 -> 7.3) is one the host should hear about
  let reported_fps = untrack(() => fps)
  $effect(() => {
    if (fps === reported_fps) return
    reported_fps = fps
    untrack(() => on_frame_rate_change?.(event_data()))
  })

  // === layout ===
  let controls_config = $derived(normalize_show_controls(show_controls, `always`))
  // A host that hides the inspector's menu entry could not close it, so it stays closed there
  let inspector_shown = $derived(
    data_inspector_open && controls_config.visible(`data-inspector-pane`),
  )
  // The inspector's Info tab replaces the info pane while it shows, so an `info` active_pane
  // opens that tab. Derived from the boolean, so switching between other panes keeps the tab
  // the user picked; a tab click writes it directly.
  const info_requested = $derived(active_pane === `info`)
  let inspector_tab = $derived<ComponentProps<typeof TrajectoryDataInspector>[`active_tab`]>(
    info_requested ? `info` : `global`,
  )
  const show_toggle = $derived(shows_fullscreen_toggle(controls_config))
  // Hiding the viewer's controls hides those of the structure and plot inside it too
  const nested_controls = <Prop>(prop: Prop): Prop | false =>
    controls_config.mode === `never` ? false : prop
  // The data inspector lists the sites, so the structure's own site table stays off and so
  // does its reopen button. Its fullscreen button would duplicate the trajectory's own.
  const structure_controls = $derived(
    hide_controls(nested_controls(structure_props.show_controls), `site-table`, `fullscreen`),
  )
  let controls_height = $state(0)
  let content_size = $state({ width: 0, height: 0 })
  // Measured on .content-area, not the wrapper: a mounted controls bar is ~32px of the
  // wrapper's height that no pane ever gets
  let actual_layout = $derived(
    pane_layout === `auto`
      ? pick_pane_orientation(content_size.width, content_size.height)
      : pane_layout,
  )
  // The check shows only once the write lands: a denied clipboard (insecure origin, no
  // permission) is logged instead of claiming a copy that never happened
  const filename_copy = create_clipboard_feedback(1000, console.error)
  let view_mode_dropdown_open = $state(false)
  let analysis_menu_open = $state(false)
  // Structure's own info/export panes; its controls pane is this viewer's `controls` pane
  let structure_pane = $state<Exclude<StructurePane, `controls`> | null>(null)
  const structure_pinned = new SvelteSet<StructurePane>()
  let scatter_controls_open = $derived(scatter_props.controls_open ?? false)
  let hidden_elements = $state(new SvelteSet<ElementSymbol>())
  // Lazy runs append warnings as later reads hit them
  let parse_warnings = $derived(trajectory?.warnings ?? [])
  $effect(() => trajectory?.subscribe_warnings?.((warnings) => (parse_warnings = warnings)))
  // A dismissal holds for the rest of this run: warnings its later reads add don't re-raise it
  let warnings_dismissed_for = $state.raw<TrajectoryRun>()
  let warning_msg = $derived(
    warnings_dismissed_for === trajectory
      ? undefined
      : parse_warnings_notice([...parse_warnings, ...session.skip_warnings]),
  )

  const pinned_panes = new SvelteSet<TrajectoryPane>()
  // Both are worked on beside the viewer (orbiting the camera, scrubbing), so open pinned
  const { is_pane_open, set_pane_open, pane_setter, pin_of } =
    create_viewer_panes<TrajectoryPane>(
      { get: () => active_pane, set: (pane) => (active_pane = pane) },
      () => pinned_panes,
      [`flight`, `hotspots`],
    )

  // === trails ===
  // Both position requests follow reactive inputs. Clear superseded data before rendering
  // and ignore late answers, including from readers that don't support cancellation.
  // `collect` returns nothing when the request is off, so nothing is pending.
  function position_request(
    collect: (signal: AbortSignal) => Promise<TrajectoryPositionStream> | undefined,
  ) {
    let stream = $state.raw<TrajectoryPositionStream | null>(null)
    let error = $state<string>()
    let pending = $state.raw<Promise<void>>()
    let attempt = $state(0)
    $effect.pre(() => {
      void attempt
      stream = null
      error = undefined
      const signal = getAbortSignal()
      let request: Promise<TrajectoryPositionStream> | undefined
      try {
        request = collect(signal)
      } catch (exc) {
        error = to_error(exc).message // e.g. a single frame over the memory budget
      }
      if (!request) return void (pending = undefined)
      const settled = request
        .then(
          (result) => {
            if (!signal.aborted) stream = result
          },
          (exc: unknown) => {
            if (!signal.aborted) error = to_error(exc).message
          },
        )
        .finally(() => {
          if (!signal.aborted) pending = undefined
        })
      // Also settle once a newer request replaces this one, so waiters move on even when
      // a reader ignores the abort.
      const superseded = new Promise<void>((resolve) =>
        signal.addEventListener(`abort`, () => resolve(), { once: true }),
      )
      pending = Promise.race([settled, superseded])
    })
    return {
      get pending() {
        return pending
      },
      get stream() {
        return stream
      },
      get error() {
        return error
      },
      retry: () => attempt++,
    }
  }
  // Writable: the structure controls toggle it, a host-side scene_props change resets it.
  // Goes through a value-level derived so a host rebuilding structure_props with the same
  // configured value does not discard the user's toggle.
  let configured_trajectory_lines = $derived(
    structure_props.scene_props?.show_trajectory_lines,
  )
  let show_trajectory_lines = $derived(
    configured_trajectory_lines ?? DEFAULTS.structure.show_trajectory_lines,
  )
  let trajectory_lines_available = $derived(
    total_frames >= 2 && trajectory?.collect_positions !== undefined,
  )
  const diff_enabled = $derived(diff_reference !== `off`)
  // Toggling trails while a diff is on keeps the collected stream.
  const positions_wanted = $derived(
    (show_trajectory_lines || diff_enabled) && trajectory_lines_available,
  )
  const positions = position_request((signal) => {
    if (!positions_wanted || !trajectory) return
    return collect_trajectory_positions(trajectory, {
      frame_stride: suggest_trail_stride(
        trajectory.frame_count,
        trajectory.atom_count,
        TRAIL_POSITION_MAX_BYTES,
      ),
      max_bytes: TRAIL_POSITION_MAX_BYTES,
      signal,
      analysis_name: `Trajectory trails`,
    })
  })
  const trail_stream = $derived(positions.stream)
  const sampled_stride = $derived(trail_stream?.frame_stride ?? 1)
  // Read just the displayed frame and its predecessor at full precision. Keep this out of
  // the analysis cache: scrubbing through a long run would leave a key per visited window.
  const scene_idx = $derived(session.scene_frame?.idx)
  const adjacent = position_request((signal) => {
    const owner = trajectory
    if (diff_reference !== `previous` || sampled_stride === 1 || !scene_idx) return
    if (!owner?.collect_positions) return
    return owner
      .collect_positions({ start_frame: scene_idx - 1, end_frame: scene_idx + 1, signal })
      .then((pair) => {
        validate_adjacent_frames(pair, owner.atom_count)
        return pair
      })
  })
  let position_error = $derived(positions.error ?? adjacent.error)
  // Source-frame playhead in collected frames; trails follow scrubs (a window move is O(atoms))
  let trajectory_line_end_frame = $derived(
    trail_stream ? collected_frame_idx(trail_stream, current_step_idx) : undefined,
  )
  let spectroscopy_open = $derived(active_pane === `spectroscopy`)

  // === displacements ===
  let diff_remove_drift = $state(true)
  const has_frame = $derived(session.current_structure !== undefined)
  // Built once per position stream and drift setting (see trajectory_diffs), or why there is none
  const stream_diff = $derived.by(() => {
    if (!diff_enabled || !trajectory || total_frames < 2 || !has_frame) return null
    if (!trajectory.collect_positions) return no_full_pass_message(trajectory, `Displacements`)
    if (!trail_stream) return positions.error ?? `Collecting frame positions…`
    const template = untrack(() => session.current_structure)
    if (!template) return null
    try {
      return trajectory_diffs(trail_stream, template, diff_remove_drift)
    } catch (exc) {
      return to_error(exc).message
    }
  })
  // The displayed frame against its reference, or why there is none; null when off
  const frame_diff = $derived.by(() => {
    if (!stream_diff || typeof stream_diff === `string`) return stream_diff
    if (diff_reference === `off`) return null
    const [target, frame_idx] = [session.current_structure, scene_idx]
    if (!target || frame_idx === undefined) return null
    try {
      return (
        adjacent.error ??
        stream_diff.frame(target, frame_idx, diff_reference, adjacent.stream ?? undefined)
      )
    } catch (exc) {
      return to_error(exc).message
    }
  })
  // === local order ===
  // compute_local_order options (empty: resolved on the most ordered probed frame),
  // solid-fraction sweep size and the share of the run the plateaus are averaged over
  let local_order_cutoff = $state<number | null>(null)
  let local_order_bond_threshold = $state<number | null>(0.7)
  let local_order_min_bonds = $state<number | null>(null)
  // A scheme the user picked in the color controls while local order colors the atoms
  let local_order_scheme = $state<ColorScaleConfig[`scheme`]>()
  let local_order_max_frames = $state<number | null>(100)
  let plateau_tail_percent = $state<number | null>(25)
  const local_order_colorings = Object.keys(LOCAL_ORDER_COLORINGS) as LocalOrderColoring[]
  // Value-level, so switching between q̄ and solid/liquid coloring keeps the sweep
  const local_order_enabled = $derived(local_order !== `off`)
  const local_order_sweep_frames = $derived(positive_int(local_order_max_frames, 100))
  const local_order_frame = $derived.by(() => {
    const [structure, idx] = [session.current_structure, scene_idx]
    return structure && idx !== undefined ? { idx, structure } : undefined
  })
  // Invalid entries (a negative cutoff, 2.5 bonds) surface as the tracker's error
  const local_order_tracker = create_local_order_tracker({
    run: () => (local_order_enabled ? trajectory : undefined),
    frame: () => local_order_frame,
    options: () => ({
      cutoff: local_order_cutoff ?? undefined,
      bond_threshold: local_order_bond_threshold ?? undefined,
      min_solid_bonds: local_order_min_bonds ?? undefined,
    }),
    max_frames: () => local_order_sweep_frames,
  })
  const local_order_shown = $derived(local_order_tracker.shown_for(session.current_structure))
  const local_order_colors = $derived(
    local_order !== `off` && local_order_shown
      ? local_order_color_config(local_order_shown.result, local_order, local_order_scheme)
      : null,
  )
  const plateau_fraction = $derived(Math.min(1, positive_int(plateau_tail_percent, 25) / 100))
  // Only over finished series: the tail of rows still streaming in (or of a sweep still
  // running) is the run's start, not its plateau
  const temperature_plateau = $derived.by(() => {
    if (!local_order_enabled || !session.properties_complete) return null
    const key = find_temperature(session.property_rows)?.[0]
    return key ? plateau_estimate(session.property_rows, key, plateau_fraction) : null
  })
  const solid_fraction_plateau = $derived(
    local_order_tracker.progress
      ? null
      : plateau_estimate(local_order_tracker.rows, SOLID_FRACTION_KEY, plateau_fraction),
  )
  // Once per enabling, show what a coexistence run is read by: T(t) beside the solid fraction.
  // Turning local order off restores the selection that replaced.
  let pre_reveal_properties: { keys: string[] | undefined } | undefined
  $effect(() => {
    if (!local_order_enabled) {
      if (pre_reveal_properties) visible_properties = pre_reveal_properties.keys
      pre_reveal_properties = undefined
      return
    }
    if (pre_reveal_properties || local_order_tracker.rows.length === 0) return
    pre_reveal_properties = { keys: untrack(() => visible_properties) }
    const temperature_key = untrack(() => find_temperature(session.property_rows)?.[0])
    visible_properties = [...(temperature_key ? [temperature_key] : []), SOLID_FRACTION_KEY]
  })

  const rmsd_rows = $derived(
    stream_diff && typeof stream_diff === `object` ? stream_diff.rows : [],
  )
  const overlays = $derived(
    rmsd_rows.length || local_order_tracker.rows.length
      ? [rmsd_rows, local_order_tracker.rows]
      : undefined,
  )
  const diff_color_config = $derived<AtomColorConfig | null>(
    frame_diff && typeof frame_diff === `object`
      ? {
          mode: `custom`,
          color_fn: (site: Site, idx: number) =>
            frame_diff.diff.displacements[get_orig_site_idx(site, idx)].magnitude,
          color_scale: `interpolateViridis`,
          scale_type: `continuous`,
        }
      : null,
  )
  let trail_scene_props = $derived({
    ...structure_props.scene_props,
    get show_trajectory_lines() {
      return spectroscopy_open ? false : show_trajectory_lines
    },
    set show_trajectory_lines(value: boolean) {
      show_trajectory_lines = value
    },
  })

  // === plot ===
  // 0-based frame indices whose 1-based labels read as round numbers: frame 1, then nice ticks
  // (n > 0) or every |n|th frame plus the last (n < 0). Explicit arrays are 0-based indices.
  let step_label_positions = $derived.by((): number[] => {
    if (!step_labels || total_frames <= 1) return []
    if (Array.isArray(step_labels)) {
      // once each (SequenceControls keys its ticks by index), sorted
      const in_range = step_labels.filter((idx) => idx >= 0 && idx < total_frames)
      return [...new Set(in_range)].toSorted((idx_a, idx_b) => idx_a - idx_b)
    }
    const display_ticks =
      step_labels > 0
        ? scaleLinear().domain([1, total_frames]).ticks(Math.min(step_labels, total_frames))
        : [...range(-step_labels, total_frames, -step_labels), total_frames]
    return [...new Set([1, ...display_ticks.map(Math.round)])].map(from_display_idx)
  })

  let extended_config = $derived.by(() => {
    if (!property_labels && sampled_stride === 1) return trajectory_property_config
    const custom_config: Record<string, TrajPropertyConfig> = {}
    for (const [key, label] of Object.entries(property_labels ?? {})) {
      const existing = property_config_for(key, trajectory_property_config)
      // Spread the existing config so fields like axis_group survive the label override
      custom_config[key] = { ...existing, label, unit: existing?.unit || `` }
    }
    if (rmsd_rows.length && sampled_stride > 1) {
      const rmsd = custom_config.rmsd ?? trajectory_property_config.rmsd
      custom_config.rmsd = { ...rmsd, label: `${rmsd.label} · stride ${sampled_stride}` }
    }
    return { ...trajectory_property_config, ...custom_config }
  })

  let frame_step_samples = $derived(get_frame_step_samples(session.property_rows))
  let x_quantity_options = $derived(
    available_x_quantities(
      frame_step_samples,
      trajectory?.time_step?.value,
      trajectory?.time_step?.unit,
    ),
  )
  // The host's (or the user's, via the x-axis title) standing request; only an x_quantity value
  // the component did not write back itself counts as one, and it survives runs that cannot
  // honour it so it is restored once one can.
  let requested_x_quantity: TrajectoryXQuantity | undefined = untrack(() => x_quantity)
  let written_x_quantity: TrajectoryXQuantity | undefined
  let chosen_x_quantity = $derived.by((): TrajectoryXQuantity => {
    if (x_quantity !== written_x_quantity) requested_x_quantity = x_quantity
    const preferred = requested_x_quantity
    if (preferred !== undefined && x_quantity_options.includes(preferred)) return preferred
    if (x_quantity_options.includes(`time`)) return `time`
    if (x_quantity_options.includes(`step`)) return `step`
    return `frame`
  })
  let x_map = $derived(
    build_x_map(frame_step_samples, chosen_x_quantity, {
      time_step: trajectory?.time_step?.value,
      time_unit: trajectory?.time_step?.unit,
    }),
  )
  // Report the axis actually in effect so hosts binding x_quantity see the resolved value.
  // Skip empty samples: writing `frame` before rows arrive would lock the prop.
  $effect(() => {
    if (frame_step_samples.frame_numbers.length === 0) return
    written_x_quantity = x_map.quantity
    if (x_quantity !== x_map.quantity) x_quantity = x_map.quantity
  })
  // Time between frames, so displacement analyses report D in real units
  let frame_time_step = $derived(
    get_frame_time_step(frame_step_samples, trajectory?.time_step?.value),
  )

  // Prepare arrays only when data/configuration changes, not on legend interactions.
  let base_plot_series = $derived(
    generate_plot_series(session.property_rows, {
      overlays,
      property_config: extended_config,
      relative_energy,
      x_map,
    }),
  )
  let plot_series = $derived(with_visible_properties(base_plot_series, visible_properties))
  // Publish defaults once property rows arrive; an explicit empty selection stays empty. Only
  // a host or legend selection persists: defaults written here are re-derived on a run swap
  // instead of hiding the new run's series behind the old run's names.
  let written_defaults: string | undefined
  $effect(() => {
    if (base_plot_series.length === 0) return
    const current = visible_properties?.join(`\0`)
    if (current !== undefined && current !== written_defaults) return
    const ids = with_visible_properties(base_plot_series, undefined)
      .filter((srs) => srs.visible)
      .map((srs) => srs.id)
    written_defaults = ids.join(`\0`)
    if (written_defaults !== current) visible_properties = ids
  })
  const hidden_plot_series = () =>
    plot_series.filter((srs) => !srs.visible).map((srs) => srs.id)
  const set_hidden_plot_series = (hidden: readonly (string | number)[] | undefined) => {
    // A legend interaction is an explicit request to keep working with the plot.
    if (display_mode === `auto`) display_mode = effective_display_mode
    const hidden_ids = new Set(hidden)
    const present_ids = new Set(plot_series.map((srs) => srs.id))
    visible_properties = [
      ...(visible_properties ?? []).filter((key) => !present_ids.has(key)),
      ...plot_series.filter((srs) => !hidden_ids.has(srs.id)).map((srs) => srs.id),
    ]
  }
  let scatter_point_limit = $derived(clamp(content_size.width / 2, 128, 1000))
  // Samples visible series only, cached per source array so legend toggles resample nothing
  let scatter_series = $derived(
    prepare_trajectory_scatter_series(plot_series, scatter_point_limit),
  )
  // A distribution has one value axis. Keep its selection separate from the time plot's
  // multi-property visibility so switching plots cannot mix units or discard that selection.
  const distribution_properties = $derived(
    generate_plot_series(session.property_rows, {
      overlays,
      property_config: extended_config,
      relative_energy,
      include_all_properties: true,
    }),
  )
  // Do not prepare distributions just to show the layout menu for an existing time plot.
  const has_plot_properties = $derived(
    base_plot_series.length > 0 || distribution_properties.length > 0,
  )
  const distribution_series = $derived(
    distribution_properties.find((srs) => srs.id === distribution_property) ??
      distribution_properties[0],
  )
  let histogram_series = $derived.by((): HistogramSeries[] => {
    if (!distribution_series) return []
    const { id, y: values, label, unit, line_style } = distribution_series
    return [{ id, values, label, unit, color: line_style?.color }]
  })
  const distribution_count = $derived.by(() => {
    let count = 0
    for (const value of distribution_series?.y ?? []) if (Number.isFinite(value)) count++
    return count
  })
  let distribution_axis = $derived({
    format: `.3~s`,
    ...histogram_props.x_axis,
    label: distribution_series?.unit
      ? `${distribution_series.label} (${distribution_series.unit})`
      : (distribution_series?.label ?? `Value`),
    unit: distribution_series?.unit,
    // the axis title picks which property the histogram shows, given a choice and controls
    ...(distribution_properties.length > 1 &&
      controls_config.mode !== `never` && {
        options: distribution_properties.map(({ id, label, unit }) => ({
          key: id,
          label: label_to_text(label ?? id),
          unit,
        })),
        selected_key: distribution_series?.id,
      }),
  })
  let distribution_count_axis = $derived({ format: `.3~g`, ...histogram_props.y_axis })
  let x_axis = $derived({
    label: x_map.unit ? `${x_map.label} (${x_map.unit})` : x_map.label,
    // step_label_positions are frame indices; the axis is drawn in x units
    ticks: step_label_positions.map(x_map.to_x),
    // the axis title picks frame, step or time when the run records more than one
    ...(x_quantity_options.length > 1 &&
      controls_config.visible(`x-axis`) && {
        options: x_quantity_options.map((key) => ({
          key,
          label: X_QUANTITY_LABELS[key],
          unit: key === `time` ? trajectory?.time_step?.unit : undefined,
        })),
        selected_key: x_map.quantity,
      }),
  })
  let { y: y_axis, y2: y2_axis } = $derived.by(() => {
    const labels = generate_axis_labels(plot_series)
    const scale_types = generate_axis_scale_types(plot_series)
    const ranges = generate_axis_ranges(plot_series)
    const axis = (key: `y` | `y2`) => ({
      label: labels[key],
      scale_type: scale_types[key],
      range: ranges[key],
    })
    return { y: axis(`y`), y2: axis(`y2`) }
  })
  let plot_loading = $derived(
    !session.properties_complete &&
      (plot_type === `time-series` ? plot_series.length === 0 : !distribution_series),
  )
  // Wait for scalar sampling before choosing the default; explicit modes always win.
  let effective_display_mode = $derived.by(() => {
    if (display_mode !== `auto`) return display_mode
    if (!session.properties_complete) return `structure+plot`
    const hide_plot =
      plot_type === `time-series`
        ? should_hide_plot(total_frames, plot_series)
        : !distribution_series
    return hide_plot ? `structure` : `structure+plot`
  })
  // Spectroscopy owns the plot region while open.
  let show_plot = $derived(spectroscopy_open || effective_display_mode !== `structure`)
  let show_structure = $derived(spectroscopy_open || effective_display_mode !== `plot`)
  // Keep plot configuration referentially stable while only the active frame changes:
  // recreating these objects would invalidate ScatterPlot's scales and hover index per frame.
  // Padding is the caller's or ScatterPlot's auto padding, which fits the axes shown (a y2
  // axis's ticks and title when a y2 series is visible) rather than fixed margins.
  let trajectory_hover_config = $derived({
    ...scatter_props.hover_config,
    mode: `x` as const,
    // every plotted property at the hovered frame under the tooltip below, unless turned off
    shared:
      (scatter_props.hover_config?.shared ?? scatter_props.tooltip === undefined) &&
      (`x` as const),
  })
  // Hold the plot's active-frame tick still during a pointer burst; snap it when settled
  let last_settled_step = untrack(() => current_step_idx)
  let settled_plot_step_idx = $derived.by(() => {
    if (!scrub_active) last_settled_step = current_step_idx
    return last_settled_step
  })

  let current_display_mode = $derived.by(() => {
    const option = DISPLAY_MODES.find((entry) => entry.mode === effective_display_mode)
    if (option) return option
    throw new Error(`Unexpected display mode: ${display_mode}`)
  })

  const shortcut_flash = create_shortcut_flash<`view`>()
  function select_display_mode(mode: TrajectoryDisplayMode): void {
    display_mode = mode
    on_display_mode_change?.(event_data())
    view_mode_dropdown_open = false
  }

  // === keyboard ===
  const keys = viewer_keydown((event) => {
    if (!is_sequence_key_target(event)) return false
    if (player.handle_keydown(event)) return true
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
    if (event.metaKey || event.ctrlKey) return false
    if (key === `v` && !event.altKey && !event.repeat && has_plot_properties) {
      const index = DISPLAY_MODES.findIndex(({ mode }) => mode === display_mode)
      const next =
        (index + (event.shiftKey ? -1 : 1) + DISPLAY_MODES.length) % DISPLAY_MODES.length
      select_display_mode(DISPLAY_MODES[next].mode)
      shortcut_flash.show(`view`)
      // A mode change may unmount the focused plot/structure; keep subsequent shortcuts here.
      if (root && focus_within(root)) root.focus({ preventScroll: true })
      return true
    }
    // `f` is owned by FullscreenButton; panes dismiss themselves via ViewerPane. Escape
    // leaves fullscreen to the browser, which exits on its own and lets the flag follow
    // fullscreenchange — exiting here would steal it from a host that owns it (a slide
    // deck embedding the viewer) and swallow the key.
    if (key !== `Escape`) return false
    if (view_mode_dropdown_open) view_mode_dropdown_open = false
    else if (analysis_menu_open) analysis_menu_open = false
    else return false
    return true
  })

  // === linked views: analyses point at atoms of the displayed frame ===
  // Inspector rows select atoms like a 3D click; hovering an analysis curve, bar or structure
  // type highlights its atoms. Structure resets both on topology change, the highlight per frame.
  let selected_sites = $state<number[]>([])
  let highlighted_sites = $state.raw<number[]>([])
  // Plots report a hover on every pointer move: only a changed set reaches Structure
  const highlight = (sites: number[]): void => {
    if (!same_values(sites, highlighted_sites)) highlighted_sites = sites
  }
  // One hover shared by the 3D view and the inspector's atom rows, so either points at the other
  let hovered_site_idx = $state<number | null>(null)
  // An RDF bin's pairs are found in the displayed frame, not the time average behind the curve.
  // One neighbour search indexes every bin of the frame and curve, so sweeping the pointer
  // along it reads bins back instead of searching per bin (non-reactive: hover-only cache).
  let shell_index: {
    structure: object
    key: string
    sites_of: ReturnType<typeof rdf_bin_site_index>
  } | null = null
  const on_shell_hover: ComponentProps<typeof TrajectoryRdfPane>[`on_shell_hover`] = (
    hover,
  ) => {
    const structure = session.current_structure
    if (!hover || !has_usable_lattice(structure)) return highlight([])
    const { bin_idx, ...options } = hover
    if (bin_idx === null)
      return highlight(element_site_indices(structure, options.element_pair))
    const key = JSON.stringify(options)
    if (shell_index?.structure !== structure || shell_index.key !== key) {
      shell_index = { structure, key, sites_of: rdf_bin_site_index(structure, options) }
    }
    highlight(highlight_site_union(shell_index.sites_of(bin_idx)))
  }

  // === analysis menu ===
  // Each floating pane keeps its ViewerPane toggle for layout anchoring but hides it, since
  // the analysis menu owns the clicks. Spectroscopy renders inline in the plot region.
  let analysis_pane_props = $derived({
    run: trajectory,
    pane_props,
    toggle_props: {
      class: `analysis-toggle-anchor`,
      tabindex: -1,
      'aria-hidden': true,
      title: ``,
    },
  })
  let correlation_pane_props = $derived({
    ...analysis_pane_props,
    default_dt: frame_time_step,
    default_time_unit: trajectory?.time_step?.unit,
    // MSD/VACF curves are labelled by element (or `Total`, which names none)
    on_curve_hover: (label: string | null) =>
      highlight(label ? element_site_indices(session.current_structure, [label]) : []),
  })
  // oxfmt-ignore
  const ANALYSES = (
    [
      [`msd`, `Mean squared displacement`, Graph],
      [`vacf`, `Velocity autocorrelation & VDOS`, Graph],
      [`rdf`, `Radial distribution function`, Graph],
      [`spectroscopy`, `Trajectory IR/Raman & VDOS`, Graph],
      [`hotspots`, `Thermal hotspots`, Graph],
      [`structure-id`, `Structure identification`, Atom],
      [`data-inspector`, `Data inspector`, Database],
    ] as const
  ).map(([pane, label, icon]) => ({
    pane,
    control_name: `${pane}-pane` as TrajectoryControlName,
    label,
    icon,
  }))
  let visible_analyses = $derived(
    ANALYSES.filter((entry) => controls_config.visible(entry.control_name)),
  )
  // The data inspector is a sidebar with its own open state, the other analyses floating panes
  const analysis_open = (pane: (typeof ANALYSES)[number][`pane`]): boolean =>
    pane === `data-inspector` ? data_inspector_open : is_pane_open(pane)
  // hidden analyses don't count: the data inspector can be open where its entry is hidden
  let any_analysis_open = $derived(visible_analyses.some((entry) => analysis_open(entry.pane)))

  // Imported once the menu or an analysis first opens, then kept, so closed panes keep their
  // results. A failed import closes what waits for it, and opening it again retries.
  let panes = $state.raw<typeof import('./analysis-panes.ts')>()
  let panes_error = $state<string>()
  const analysis_panes = $derived(
    panes &&
      ([
        [`msd`, panes.TrajectoryMsdPane, correlation_pane_props],
        [`vacf`, panes.TrajectoryVacfPane, correlation_pane_props],
        [`rdf`, panes.TrajectoryRdfPane, { ...analysis_pane_props, on_shell_hover }],
      ] as const),
  )
  const panes_needed = $derived(
    !panes && (analysis_menu_open || ANALYSES.some(({ pane }) => analysis_open(pane))),
  )
  $effect(() => {
    if (!panes_needed) return
    panes_error = undefined
    import('./analysis-panes.ts').then(
      (module) => (panes = module),
      (exc: unknown) => {
        panes_error = `Analysis panes failed to load: ${to_error(exc).message}`
        analysis_menu_open = false
        data_inspector_open = false
        for (const { pane } of ANALYSES)
          if (pane !== `data-inspector`) set_pane_open(pane, false)
      },
    )
  })
</script>

{#snippet energy_controls(has_energy: boolean)}
  {#if has_energy}
    <SettingsSection
      title="Energy"
      changed_keys={relative_energy ? [`relative_energy`] : []}
      on_reset={() => (relative_energy = false)}>
      <label
        {@attach tooltip({
          content: `Subtract each energy series' first finite recorded value. Δ marks the change; other quantities are unchanged.`,
        })}>
        <input type="checkbox" name="relative_energy" bind:checked={relative_energy} />
        Change from initial value
      </label>
    </SettingsSection>
  {/if}
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  bind:this={() => root, (node) => (wrapper = root = node)}
  bind:contentRect={null, (box: DOMRectReadOnly) => ({ width, height } = box)}
  data-export-backdrop
  style:--traj-pane-max-height={
    content_size.height > 0 ? `${content_size.height}px` : undefined
  }
  data-scrubbing={scrub_active}
  role="application"
  aria-keyshortcuts={has_plot_properties ? SHORTCUTS.view_mode.keys : undefined}
  aria-label={
    !trajectory && allow_file_drop ? `Drop trajectory file here to load` : `Trajectory viewer`
  }
  tabindex="0"
  onpointerenter={() => (hovered = true)}
  onpointerleave={() => (hovered = false)}
  {...rest}
  class={[
    [`trajectory`, actual_layout, rest.class],
    {
      active:
        player.is_playing ||
        structure_pane !== null ||
        scatter_controls_open ||
        active_pane !== null ||
        pinned_panes.size + structure_pinned.size > 0,
      'spectroscopy-mode': spectroscopy_open,
    },
  ]}
  {@attach file_io.raw_file_drop_zone({
    allow: () => allow_file_drop,
    max_files: 1,
    on_drop: (input) => {
      const controller = begin_load()
      return open_source({ input }, controller)
    },
    on_error: (message) => report_error(message),
  })}
  {@attach keys}>
  {#if hdf5_selection && hdf5_picker_open}
    <EmptyState
      class="hdf5-group-picker"
      role="dialog"
      aria-label="Choose HDF5 trajectory"
      style="justify-content: flex-start">
      <h3>Choose trajectory</h3>
      <p>
        <code>{source_name(hdf5_selection.input)}</code> contains multiple trajectories; choose
        one to load.
      </p>
      {#if error_msg}
        <StatusMessage bind:message={error_msg} type="error" dismissible />
      {/if}
      <div
        class={[`hdf5-group-options`, { flat: hdf5_path_groups.length === 1 }]}
        style="flex: initial"
        role="group"
        aria-label="HDF5 trajectory groups">
        {#each hdf5_path_groups as { trunk, paths }, group_idx (trunk)}
          <div
            class="hdf5-path-group"
            style="--hdf5-path-hue: {(200 + group_idx * 89) % 360}deg">
            {#if trunk !== `/`}
              <div class="hdf5-path-trunk" title={trunk}><code>{trunk}</code></div>
            {/if}
            <div class="hdf5-path-leaves">
              {#each paths as group_path (group_path)}
                <button
                  type="button"
                  class="hdf5-group-option"
                  data-hdf5-group={group_path}
                  title={group_path}
                  onclick={() => void select_hdf5_group(group_path)}>
                  <code>{hdf5_leaf(group_path)}</code>
                </button>
              {/each}
            </div>
          </div>
        {/each}
      </div>
      <button
        type="button"
        style="margin-top: 0.5rem"
        onclick={() => {
          hdf5_picker_open = false
          if (!trajectory) hdf5_selection = undefined
          error_msg = null
        }}>
        Cancel
      </button>
    </EmptyState>
  {:else if loading}
    <div class="trajectory-loading">
      <TaskStatus
        spinner
        {spinner_props}
        label={progress?.stage ?? `Loading trajectory...`}
        value={progress?.current || undefined}
        on_cancel={() => {
          const controller = load_controller
          if (!controller) return
          controller.abort(new DOMException(`Cancelled`, `AbortError`))
          end_load(controller)
        }}>
        <!-- outside the live region, which announces stages not percents; the bar exposes the
        value to assistive tech -->
        {#if progress && progress.current > 0}
          <span aria-hidden="true" style="font-variant-numeric: tabular-nums">
            {format_num(progress.current / progress.total, `.0%`)}
          </span>
        {/if}
      </TaskStatus>
    </div>
  {:else if error_msg}
    <TrajectoryError
      {error_msg}
      on_dismiss={() => (error_msg = null)}
      class="trajectory-error" />
  {:else if trajectory}
    {#if hdf5_selection}
      <button
        type="button"
        class="hdf5-group-picker-back"
        data-hdf5-group-picker-back
        title="Choose a different trajectory from this HDF5 file"
        aria-label="Choose a different trajectory from this HDF5 file"
        onclick={() => (hdf5_picker_open = true)}>
        ←
      </button>
    {/if}
    <!-- top-center, clear of the structure viewer's AtomLegend on the bottom edge -->
    <ViewerNotices>
      {#if warning_msg}
        <StatusMessage
          bind:message={() => warning_msg, () => (warnings_dismissed_for = trajectory)}
          type="warning"
          dismissible />
      {/if}
      {#if position_error}
        <div style="display:flex;align-items:center;gap:0.4em" data-export-exclude>
          <StatusMessage bind:message={position_error} type="error" dismissible />
          <button
            type="button"
            style="pointer-events:auto"
            onclick={positions.error ? positions.retry : adjacent.retry}>
            Retry
          </button>
        </div>
      {/if}
      {#if panes_error}
        <StatusMessage bind:message={panes_error} type="error" dismissible />
      {/if}
      {#if frame_error_msg}
        <StatusMessage bind:message={frame_error_msg} type="error" dismissible />
      {/if}
    </ViewerNotices>
    <SequenceControlBar
      class="trajectory-controls"
      {controls_config}
      {fullscreen}
      bind:height={controls_height}>
      {#if trajectory_controls}
        {@render trajectory_controls({
          trajectory,
          current_step_idx,
          total_frames,
          on_step_change: session.commit,
        })}
      {:else}
        {#if trajectory.provenance.filename && controls_config.visible(`filename`)}
          {const filename = $derived(trajectory.provenance.filename)}
          <button
            type="button"
            class="filename"
            title="Click to copy filename {filename}"
            {@attach tooltip()}
            onclick={() => void filename_copy.copy(filename)}>
            {filename}
            {#if filename_copy.copied.has(filename)}
              <Icon
                icon={Check}
                style="--icon-size: 16px; color: var(--success-color); position: absolute; right: 3pt; top: 50%; transform: translateY(-50%); animation: fade-in 0.1s; background: var(--surface-bg-hover); border-radius: 50%; padding: 2px; box-sizing: content-box" />
            {/if}
          </button>
        {/if}

        <SequenceControls
          visible={controls_config.visible}
          playback={player}
          {step_label_positions}
          item_name="step"
          on_index_input={session.scrub}>
          {#snippet slider_overlay()}
            {#snippet marker(frame: number, active = false)}
              <line
                class={{ active }}
                x1={frame}
                x2={frame}
                y1="0"
                y2="1"
                stroke="currentColor"
                stroke-width={active ? 4 : 2}
                vector-effect="non-scaling-stroke" />
            {/snippet}
            {#if hotspot_coverage}
              {const coverage = $derived(hotspot_coverage)}
              {const label = $derived(
                `Hotspot analysis: ${coverage.completed}/${coverage.total} sampled frames complete${coverage.busy ? ` · calculating` : ``}`,
              )}
              <svg
                class="hotspot-coverage"
                viewBox="0 0 {Math.max(total_frames - 1, 1)} 1"
                preserveAspectRatio="none"
                role="img"
                aria-label={label}>
                <title>{label}</title>
                <defs>
                  <pattern
                    id={hotspot_pattern_id}
                    width={coverage.stride}
                    height="1"
                    patternUnits="userSpaceOnUse"
                    x={coverage.start - 0.5}>
                    <rect width="1" height="1" fill="currentColor" />
                  </pattern>
                </defs>
                <rect
                  class="completed"
                  x={coverage.start - 0.5}
                  width={
                    coverage.completed ? (coverage.completed - 1) * coverage.stride + 1 : 0
                  }
                  height="1"
                  fill="url(#{hotspot_pattern_id})" />
                {#if coverage.preview_frame !== undefined}
                  {@render marker(coverage.preview_frame)}
                {/if}
                {#if coverage.busy && coverage.completed < coverage.total}
                  {@render marker(coverage.start + coverage.completed * coverage.stride, true)}
                {/if}
              </svg>
            {/if}
          {/snippet}
        </SequenceControls>

        <div class="info-section">
          {@render extra_controls?.()}
          {#if slow_read.current}
            <Spinner style="--spinner-size: 1em; margin: 0" />
          {/if}
          <!-- The inspector's Info tab shows the same cards -->
          {#if controls_config.visible(`info-pane`) && !inspector_shown}
            <TrajectoryInfoPane
              run={trajectory}
              {current_frame}
              {current_step_idx}
              property_rows={session.property_rows}
              properties_complete={session.properties_complete}
              bind:pane_open={() => is_pane_open(`info`), pane_setter(`info`)}
              pin={pin_of(`info`)}
              {pane_props}
              shortcut_scopes={[
                `viewer`,
                `sequence`,
                ...(has_plot_properties ? [`trajectory` as const] : []),
              ]} />
          {/if}
          {#if export_formats?.length !== 0 && controls_config.visible(`export-pane`)}
            <TrajectoryExportPane
              {export_formats}
              {on_export}
              bind:export_pane_open={() => is_pane_open(`export`), pane_setter(`export`)}
              bind:flight_pane_open={() => is_pane_open(`flight`), pane_setter(`flight`)}
              {pin_of}
              run={trajectory}
              wrapper={root}
              {current_step_idx}
              current_structure={session.current_structure}
              {export_filename}
              filename={trajectory.provenance.filename || `trajectory`}
              on_step_change={select_frame}
              resolve_frame={session.resolve_frame}
              prepare_display_frame={
                uses_structure_renderer() ? prepare_structure_frame : undefined
              }
              pause_playback={() => {
                const was_playing = player.is_playing
                player.pause()
                return () => {
                  if (was_playing) player.play()
                }
              }}
              {pane_props} />
          {/if}
          <!-- Analyses plot their own x axis (MSD plots lag time, not frame index) so they
          cannot share the trajectory's scalar plots -->
          {#if visible_analyses.length > 0}
            <ToolbarMenu
              bind:open={analysis_menu_open}
              label="Analysis"
              active={analysis_menu_open || any_analysis_open}
              button_class="analysis-button"
              menu_class="analysis-dropdown"
              class="analysis-dropdown-wrapper">
              {#snippet button()}
                <Icon icon={Graph} />
              {/snippet}
              {#each visible_analyses as entry (entry.pane)}
                <button
                  type="button"
                  class={['view-mode-option', { selected: analysis_open(entry.pane) }]}
                  title={entry.label}
                  aria-pressed={analysis_open(entry.pane)}
                  onclick={() => {
                    if (entry.pane === `data-inspector`)
                      data_inspector_open = !data_inspector_open
                    else set_pane_open(entry.pane, !is_pane_open(entry.pane))
                    analysis_menu_open = false
                  }}>
                  <Icon icon={entry.icon} />
                  <span>{entry.label}</span>
                </button>
              {/each}
              {#snippet trailing()}
                {#if panes}
                  {#each analysis_panes as [pane, AnalysisPane, props] (pane)}
                    <AnalysisPane
                      {...props}
                      bind:pane_open={() => is_pane_open(pane), pane_setter(pane)}
                      pin={pin_of(pane)} />
                  {/each}
                  <!-- Outside the loop: its playhead follows every frame, and a new props object
                  per frame would reset the panes' unbound results -->
                  <panes.TrajectoryStructureIdPane
                    {...analysis_pane_props}
                    current_frame_idx={current_step_idx}
                    on_frame_select={session.commit}
                    on_atoms_hover={(hover) =>
                      highlight(
                        hover ? scene_site_indices(hover.atom_indices, current_frame) : [],
                      )
                    }
                    bind:pane_open={
                      () => is_pane_open(`structure-id`), pane_setter(`structure-id`)
                    }
                    pin={pin_of(`structure-id`)} />
                  <panes.TrajectoryHotspotPane
                    bind:scale={hotspot_numeric_scale}
                    bind:cutaway={hotspot_cutaway}
                    bind:cloud={hotspot_cloud}
                    pin={pin_of(`hotspots`)}
                    max_width="42em"
                    run={trajectory}
                    current_frame_idx={current_step_idx}
                    bind:result={hotspot_result}
                    bind:coverage={hotspot_coverage}
                    bind:show_heatmap
                    bind:metric={hotspot_metric}
                    bind:min_atoms={hotspot_min_atoms}
                    bind:threshold={hotspot_threshold}
                    bind:pane_open={() => is_pane_open(`hotspots`), pane_setter(`hotspots`)}
                    pane_props={{
                      style: `--pane-max-height: var(--traj-pane-max-height); --pane-width: min(42em, calc(100vw - 3em))`,
                    }}
                    toggle_props={analysis_pane_props.toggle_props} />
                {/if}
              {/snippet}
            </ToolbarMenu>
          {/if}
          {#if has_plot_properties && controls_config.visible(`view-mode`)}
            <ToolbarMenu
              bind:open={view_mode_dropdown_open}
              label={shortcut_title(
                SHORTCUTS.view_mode,
                `${display_mode === `auto` ? `Automatic: ` : ``}${current_display_mode.label}`,
              )}
              class="view-mode-dropdown-wrapper"
              button_style={shortcut_flash.style(`view`)}>
              {#snippet button()}
                <Icon icon={current_display_mode.icon} />
              {/snippet}
              {#each DISPLAY_MODES as option (option.mode)}
                <button
                  type="button"
                  class={['view-mode-option', { selected: display_mode === option.mode }]}
                  aria-pressed={display_mode === option.mode}
                  onclick={() => select_display_mode(option.mode)}>
                  <Icon icon={option.icon} />
                  <span>{option.label}</span>
                </button>
              {/each}
            </ToolbarMenu>
          {/if}
          {#if fullscreen || show_toggle}
            <FullscreenButton
              bind:fullscreen
              hidden={!show_toggle}
              wrapper={fullscreen_target ?? root}
              on_change={(value) =>
                on_fullscreen_change?.({ ...event_data(), fullscreen: value })
              }
              class="fullscreen-button" />
          {/if}
        </div>
      {/if}
    </SequenceControlBar>

    <div class={[`viewer-row`, { 'docked-sidebar-row': inspector_shown }]}>
      <div
        class={[
          `content-area`,
          {
            'hide-plot': !show_plot,
            'hide-structure': !show_structure,
            'show-both': show_structure && show_plot,
            'show-structure-only': show_structure && !show_plot,
            'show-plot-only': !show_structure && show_plot,
          },
        ]}
        bind:contentRect={
          null,
          (box: DOMRectReadOnly) =>
            ({ width: content_size.width, height: content_size.height } = box)
        }
        style:--viewer-buttons-top={
          controls_config.mode === `hover`
            ? `calc(${controls_height}px + var(--viewer-inset, 1ex))`
            : undefined
        }>
        {#if show_structure}
          {#snippet site_tooltip({ site, site_idx }: { site: Site; site_idx: number })}
            {#if structure_props.tooltip}
              {@render structure_props.tooltip({ site, site_idx })}
            {/if}
            {#if
              hotspot_result &&
              hotspot_values &&
              field_geometry &&
              (show_heatmap || hotspot_cloud.visible)
            }
              {const probe = $derived(
                hotspot_probe(hotspot_result, hotspot_values, field_geometry, site.xyz),
              )}
              <div
                style="border-top: 1px solid currentColor; margin-top: 0.4em; padding-top: 0.4em">
                {#if probe}
                  <div>
                    Bin-average
                    {hotspot_metric === `energy` ? `kinetic energy` : `kinetic temperature`}:
                    {format_num(probe.value, `.4~g`)}
                    <small>{hotspot_metric === `energy` ? `eV/atom` : `K`}</small>
                  </div>
                  <div>
                    {Number.isFinite(probe.ratio)
                      ? `${format_num(probe.ratio, `.3~g`)}× mean`
                      : `Ratio to mean unavailable (zero mean)`}
                  </div>
                  <div>
                    {format_num(probe.average_atoms, `.3~g`)} average atoms/bin · occupied
                    {probe.occupied_frames}/{hotspot_result.frames}
                    frames
                  </div>
                {:else}
                  <div>
                    Bin-average heat unavailable (outside grid, missing or underpopulated bin)
                  </div>
                {/if}
                <div>
                  Analysis: {hotspot_result.frames} frames · steps
                  {hotspot_result.first_step}–{hotspot_result.last_step} ·
                  {hotspot_result.weighting} weighting
                </div>
                <div>
                  Viewing frame
                  {session.scene_frame ? display_idx(session.scene_frame.idx) : ``} ·
                  {hotspot_result.options.coordinates ?? `device`} grid
                </div>
              </div>
            {/if}
          {/snippet}

          <Structure
            allow_file_drop={false}
            vector_max_magnitudes={session.vector_max_magnitudes}
            vector_maxima_pending={session.vector_maxima_pending}
            style="height: 100%; min-height: 0"
            {...{
              // Coordinate playback is not a stream of new crystals to classify: symmetry
              // analysis on every slider event dominated small-molecule scrubbing
              analyze_symmetry: false,
              ...structure_props,
              // the next frame would overwrite an ordered supercell
              enable_order_disorder: false,
            }}
            // Off while worker-prepared frames play: a frame with image atoms is not the one
            // prepared, so its sites, bonds and atom records were rebuilt on the main thread
            // every frame (64 ms at 30k atoms). Back on pause.
            bind:show_image_atoms={
              () => image_atoms && !(player.is_playing && frame_preparation),
              (value) => (image_atoms = value)
            }
            show_controls={structure_controls}
            tooltip={structure_props.tooltip === false ? false : site_tooltip}
            bind:scene_props={
              () => trail_scene_props,
              (value) => (trail_scene_props = live_scene_props = value)
            }
            bind:atom_color_config={
              () => diff_color_config ?? local_order_colors ?? atom_color_config,
              (value) => {
                // While local order colors the atoms, a scheme pick restyles it and any other
                // pick (mode, property) hands coloring back by turning local order off
                if (local_order_colors && !diff_color_config) {
                  if (
                    value.mode === `custom` &&
                    value.color_fn === local_order_colors.color_fn
                  ) {
                    local_order_scheme =
                      value.color_scale && to_color_scale_config(value.color_scale).scheme
                    return
                  }
                  local_order = `off`
                }
                atom_color_config = value
              }
            }
            {atom_color_field}
            {volume_color_field}
            {cutaway}
            volume_opacity={hotspot_cloud.opacity}
            atom_opacity={
              volume_color_field && hotspot_cloud.opacity > 0 ? hotspot_cloud.atom_opacity : 1
            }
            structure={session.current_structure}
            bind:hovered_site_idx
            render_token={adjacent.pending ? undefined : session.scene_frame}
            on_rendered={session.mark_rendered}
            {structure_series_key}
            bind:display_mode={structure_display_mode}
            trajectory_position_stream={
              spectroscopy_open || !show_trajectory_lines ? undefined : trail_stream
            }
            trajectory_line_end_frame={
              spectroscopy_open ? undefined : trajectory_line_end_frame
            }
            defer_expensive_geometry={!spectroscopy_open && scrub_active}
            enable_exports={{ video: false }}
            bind:supercell_scaling
            bind:active_pane={
              () => (active_pane === `controls` ? `controls` : structure_pane),
              (pane) => {
                // Both export panes plan the same flight, synchronized to MD playback.
                if (pane === `flight`) {
                  set_pane_open(`flight`, true)
                  structure_pane = null
                  return
                }
                set_pane_open(`controls`, pane === `controls`)
                structure_pane = pane === `controls` ? null : pane
              }
            }
            bind:hidden_elements
            pinned_panes={structure_pinned}
            bind:selected_sites
            bind:highlighted_sites
            site_sidebar={false}>
            {#snippet scene_children({ site_radius })}
              {#if frame_diff && typeof frame_diff === `object` && session.current_structure}
                <DisplacementOverlay
                  diff={frame_diff.diff}
                  target={session.current_structure}
                  {site_radius} />
              {/if}
            {/snippet}
            {#snippet controls_extra()}
              <SettingsGroup title="Displacements" open={diff_reference !== `off`}>
                <label
                  title="Ghosts, arrows and |Δr| atom colors against a reference frame, plus an RMSD-vs-first-frame plot series">
                  Compare with
                  <select bind:value={diff_reference}>
                    <option value="off">nothing</option>
                    <option value="first">first frame</option>
                    <option value="previous">previous frame</option>
                  </select>
                </label>
                <label
                  title="Subtract the mean displacement (and for molecules the best-fit rotation) from every site">
                  <input type="checkbox" bind:checked={diff_remove_drift} /> Remove rigid drift
                </label>
                {#if typeof frame_diff === `string`}
                  <small>{frame_diff}</small>
                {:else if frame_diff}
                  {const { diff, reference_frame } = $derived(frame_diff)}
                  <small>
                    RMSD {format_num(diff.rmsd, `.3~f`)} Å vs frame
                    {display_idx(reference_frame)}{diff.drift
                      ? ` · ${format_drift(diff.drift)}`
                      : ``}
                  </small>
                {/if}
              </SettingsGroup>
              <SettingsGroup title="Local order" open={local_order !== `off`}>
                <label
                  title="Steinhardt q̄ (Lechner-Dellago; degree from the median shell of the most ordered sampled frame: 3 for tetrahedral shells of at most 4 neighbors as in diamond, 4 for at most 6 as in simple cubic and rock salt, else 6) or the ten Wolde-Frenkel solid/liquid label of every atom, computed per frame in a worker; also plots the solid fraction of sampled frames">
                  Color atoms by
                  <select bind:value={local_order}>
                    {#each local_order_colorings as value (value)}
                      <option {value}>
                        {local_order_coloring_label(
                          value,
                          local_order_tracker.resolved?.degree,
                        )}
                      </option>
                    {/each}
                  </select>
                </label>
                {#if local_order !== `off`}
                  {const { resolved, error, progress } = $derived(local_order_tracker)}
                  <label
                    title="Neighbor shell radius; empty: first minimum of g(r) in the most ordered sampled frame (of its unlike-species pairs where the order is ionic, as in rock salt)">
                    Cutoff (Å)
                    <input
                      type="number"
                      min="0"
                      step="0.05"
                      placeholder={resolved ? format_num(resolved.cutoff, `.3~f`) : `auto`}
                      bind:value={local_order_cutoff} />
                  </label>
                  <label
                    title="Evenly spaced frames sampled for the solid-fraction plot series">
                    Sweep frames
                    <input
                      type="number"
                      min="1"
                      step="1"
                      bind:value={local_order_max_frames} />
                  </label>
                  <label
                    title="ten Wolde-Frenkel solid-like bond: normalized q{resolved?.degree ??
                    `l`}(i)·q{resolved?.degree ?? `l`}(j) above this">
                    Bond threshold
                    <input
                      type="number"
                      min="-1"
                      max="1"
                      step="0.05"
                      bind:value={local_order_bond_threshold} />
                  </label>
                  <label
                    title="Solid-like bonds an atom needs to count as solid; empty: a strict majority of the most ordered sampled frame's median neighbor count (7 in fcc, 4 in rock salt, 3 in diamond)">
                    Min. solid bonds
                    <input
                      type="number"
                      min="1"
                      step="1"
                      placeholder={resolved ? `${resolved.min_solid_bonds}` : `auto`}
                      bind:value={local_order_min_bonds} />
                  </label>
                  <label title="Plateaus are averaged over this final share of the run">
                    Plateau tail (%)
                    <input
                      type="number"
                      min="1"
                      max="100"
                      step="1"
                      bind:value={plateau_tail_percent} />
                  </label>
                  {#if error}
                    <small role="alert">{error}</small>
                  {:else}
                    {#if local_order === `solid` && local_order_colors}
                      {const { solid, liquid } = $derived(
                        solid_liquid_colors(local_order_colors),
                      )}
                      <small>
                        <span style:color={solid}>●</span> solid
                        <span style:color={liquid}>●</span> liquid
                      </small>
                    {/if}
                    {#if local_order_shown && resolved}
                      <small>
                        Frame {display_idx(local_order_shown.frame_idx)}: solid fraction
                        {format_num(local_order_shown.result.solid_fraction, `.3~f`)} · cutoff
                        {format_num(resolved.cutoff, `.3~f`)} Å · q{
                          resolved.degree
                        }{resolved.neighbors === `unlike`
                          ? ` · unlike neighbors`
                          : ``}{resolved.from_frame === undefined
                          ? ``
                          : ` · resolved on frame ${display_idx(resolved.from_frame)}`}
                      </small>
                    {:else}
                      <small>
                        {resolved
                          ? `Classifying atoms…`
                          : `Resolving the neighbor shell on the most ordered sampled frame…`}
                      </small>
                    {/if}
                    {#if progress}
                      <small>Solid fraction: frame {progress.done} of {progress.total}…</small>
                    {/if}
                    {#each
                      [
                        [`T`, temperature_plateau, ` K`],
                        [`Solid fraction`, solid_fraction_plateau, ``],
                      ] as const as [name, plateau, unit] (name)
                    }
                      {#if plateau}
                        <small
                          title="Mean of {plateau.n_samples} samples from frame {display_idx(
                            plateau.first_frame,
                          )} on. ±SEM is the standard error of that mean from Flyvbjerg-Petersen block averaging (read at blocks of {plateau.sem_block_size}, a lower bound if those are still correlated): successive MD frames are correlated, so σ / √n would be too small. σ is the sample standard deviation, the spread of the plateau.">
                          {name} plateau: {format_num(plateau.mean, `.4~g`)} ±
                          {format_num(plateau.sem, `.2~g`)}{unit} (±SEM; σ
                          {format_num(plateau.std, `.2~g`)}{unit})
                        </small>
                      {/if}
                    {/each}
                    <!-- A plateau with no crystal-like atoms need not have melted: icosahedral and
                      decahedral clusters, glasses and quasicrystals read 0 too, periodic or not -->
                    {#if solid_fraction_plateau && solid_fraction_plateau.mean < 0.05}
                      <small role="alert">
                        No crystalline order detected (solid fraction
                        {format_num(solid_fraction_plateau.mean, `.2~f`)}): local order detects
                        crystal-like environments, not solidity, so the run melted or its solid
                        is not a crystal (a glass, an icosahedral cluster). Either way its T
                        plateau is not a crystal-liquid coexistence temperature.
                      </small>
                    {:else if solid_fraction_plateau && solid_fraction_plateau.mean > 0.95}
                      <small role="alert">
                        The run froze completely (solid fraction
                        {format_num(solid_fraction_plateau.mean, `.2~f`)}), so its T plateau is
                        not a coexistence (melting) temperature
                      </small>
                    {/if}
                  {/if}
                {/if}
              </SettingsGroup>
            {/snippet}
          </Structure>
        {/if}

        {#if show_structure && show_plot}
          <PaneDivider
            orientation={actual_layout}
            bind:ratio={pane_ratio}
            aria-label="Resize structure and plot panes" />
        {/if}

        {#if panes}
          <panes.TrajectorySpectroscopyPane
            inline
            run={trajectory}
            bind:pane_open={
              () => active_pane === `spectroscopy`, pane_setter(`spectroscopy`)
            } />
        {/if}

        {#if show_plot && !spectroscopy_open}
          <!-- In the plot's own header (not the sequence bar, which narrow viewers wrapped):
          switches between the time series and the distribution of one property -->
          {#snippet plot_type_toggle(dims: PlotHeaderDims)}
            {const to_distribution = $derived(plot_type === `time-series`)}
            {#if has_plot_properties}
              <button
                type="button"
                class="plot-type-toggle"
                aria-label={to_distribution ? `Show distribution` : `Show time series`}
                title={
                  to_distribution
                    ? `Histogram of one property over all frames`
                    : `Properties against ${x_map.label.toLowerCase()}`
                }
                onclick={() => (plot_type = to_distribution ? `distribution` : `time-series`)}>
                <Icon icon={to_distribution ? HistogramIcon : ChartLine} />
              </button>
            {/if}
            {@render (plot_type === `time-series`
              ? scatter_props.header_controls
              : histogram_props.header_controls)?.(dims)}
          {/snippet}
          {#if plot_loading}
            <Spinner
              text="Sampling trajectory plot data..."
              style="display: flex; justify-content: center; min-height: 0; margin: 0; color: var(--text-color-muted, currentColor); background: var(--surface-bg); --spinner-size: 1.4em" />
          {:else if plot_type === `time-series`}
            <!-- a series' value in its own unit, with the raw one where the line is smoothed -->
            {#snippet series_value(
              { y: coord_y, raw_y, metadata, label }: Omit<ScatterHandlerProps, `shared`>,
              named: boolean,
            )}
              {const value_label = $derived(
                String(metadata?.series_label || label || `Value`),
              )}
              {const { unit } = $derived(parse_axis_label(value_label))}
              <TooltipValue
                label={named ? value_label : ``}
                value={format_num(coord_y)}
                {unit} />
              {#if typeof raw_y === `number`}
                <span style="opacity: 0.65">
                  &nbsp;(<TooltipValue label="raw" value={format_num(raw_y)} {unit} />)
                </span>
              {/if}
            {/snippet}
            {#snippet series_tooltip(props: ScatterHandlerProps)}
              {#snippet header()}
                <TooltipValue label={x_axis.label} value={format_num(props.x, `~g`)} />
              {/snippet}
              {#if props.shared}
                <SharedHoverTooltip
                  {props}
                  {header}
                  at={({ x }) =>
                    `${format_num(x, `~g`)} ${parse_axis_label(x_axis.label ?? ``).unit ?? ``}`
                  }>
                  {#snippet value(hit)}{@render series_value(hit, false)}{/snippet}
                </SharedHoverTooltip>
              {:else}
                {@render header()}<br />
                {@render series_value(props, true)}
              {/if}
            {/snippet}

            <ScatterPlot
              {...scatter_props}
              tooltip={scatter_props.tooltip ?? series_tooltip}
              show_controls={nested_controls(scatter_props.show_controls)}
              series={scatter_series}
              bind:hidden_series={hidden_plot_series, set_hidden_plot_series}
              {x_axis}
              {y_axis}
              {y2_axis}
              bind:controls_open={scatter_controls_open}
              current_x_value={x_map.to_x(settled_plot_step_idx)}
              on_plot_click={(event) => {
                if (plot_skimming) session.commit(x_map.to_frame(event.x))
                scatter_props.on_plot_click?.(event)
              }}
              range_padding={0}
              style="height: 100%"
              hover_config={trajectory_hover_config}
              header_controls={plot_type_toggle}
              on_axis_change={(axis, key) => {
                if (axis === `x`) x_quantity = key as TrajectoryXQuantity
                scatter_props.on_axis_change?.(axis, key)
              }}>
              {#snippet controls_extra(config)}
                {@render energy_controls(
                  base_plot_series.some((srs) => is_energy_property(srs.id)),
                )}
                {@render scatter_props.controls_extra?.(config)}
              {/snippet}
            </ScatterPlot>
          {:else}
            <Histogram
              {...histogram_props}
              show_controls={nested_controls(histogram_props.show_controls)}
              series={histogram_series}
              x_axis={distribution_axis}
              y_axis={distribution_count_axis}
              mode="single"
              show_legend={histogram_props.show_legend ?? false}
              style="height: 100%"
              header_controls={plot_type_toggle}
              on_axis_change={(axis, key) => {
                if (axis === `x`) distribution_property = key
                histogram_props.on_axis_change?.(axis, key)
              }}>
              {#snippet controls_extra(config)}
                <small
                  class="distribution-coverage"
                  style="color: var(--text-color-muted, currentColor)"
                  title="Each sample counts one frame with a finite property value; counts are not time-weighted.">
                  Frames with values: {format_num(distribution_count, `,.0f`)} /
                  {format_num(total_frames, `,.0f`)}{!session.properties_complete
                    ? ` · loading…`
                    : session.property_rows.length < total_frames
                      ? ` · sampled`
                      : ``}
                </small>
                {@render energy_controls(
                  Boolean(distribution_series && is_energy_property(distribution_series.id)),
                )}
                {@render histogram_props.controls_extra?.(config)}
              {/snippet}
            </Histogram>
          {/if}
        {/if}
      </div>
      {#if inspector_shown && panes}
        <!-- Mirrored property rows, because a run is rune-free and its `properties.rows`
        cannot be tracked -->
        <panes.TrajectoryDataInspector
          bind:active_tab={inspector_tab}
          run={trajectory}
          property_rows={session.property_rows}
          properties_complete={session.properties_complete}
          {current_step_idx}
          {current_frame}
          on_step_change={select_frame}
          bind:selected_atoms={
            // the inspector names source atoms; a render sample shows only some of them as sites
            () => site_source_atoms(selected_sites, current_frame),
            (atoms) => (selected_sites = scene_site_indices(atoms, current_frame))
          }
          bind:hovered_atom={
            () =>
              hovered_site_idx === null
                ? null
                : (site_source_atoms([hovered_site_idx], current_frame)[0] ?? null),
            (atom) =>
              (hovered_site_idx =
                atom === null ? null : (scene_site_indices([atom], current_frame)[0] ?? null))
          } />
      {/if}
    </div>
  {:else}
    <EmptyState class="trajectory-empty-state">
      <h3>{allow_file_drop ? `Drop a trajectory file` : `No trajectory to display`}</h3>
      {#if allow_file_drop}
        <FileInput
          labels={{ choose: `Choose trajectory file` }}
          ondrop={(event) => event.stopPropagation()}
          on_files={(files) => {
            const input = files[0]
            if (input) void open_source({ input }, begin_load())
          }} />
        <p>
          Supports multi-frame (ext)XYZ, ASE .traj, pymatgen or structure-array JSON, VASP
          XDATCAR, OUTCAR and vasprun.xml, LAMMPS dumps (.lammpstrj) and HDF5 (.h5, .hdf5),
          each optionally gzipped
        </p>
      {/if}
    </EmptyState>
  {/if}
</div>

<style>
  .hotspot-coverage {
    position: absolute;
    top: calc(50% + 3px);
    left: calc(var(--range-thumb-size, 0.9rem) / 2);
    width: calc(100% - var(--range-thumb-size, 0.9rem));
    height: 3px;
    color: var(--hotspot-progress-color, #e8932f);
    z-index: 2;
    pointer-events: none;
    overflow: hidden;
    .completed {
      transition: width 0.15s linear;
    }
    .active {
      animation: hotspot-pulse 0.8s ease-in-out infinite alternate;
    }
    @media (prefers-reduced-motion: reduce) {
      .completed {
        transition: none;
      }
      .active {
        animation: none;
      }
    }
  }
  @keyframes hotspot-pulse {
    from {
      opacity: 0.3;
    }
    to {
      opacity: 1;
    }
  }
  .trajectory-loading {
    width: min(24em, calc(100% - 2em));
    margin: auto;
    padding-block: 1em;
    text-align: center;
    --task-status-justify: center;
    :global(button) {
      background: var(--btn-bg);
      padding: 2pt 8pt;
    }
  }
  .trajectory {
    /* control bar, then the content row taking the rest: unlike a flex column, grid tracks also
       fill the intrinsic height below */
    display: grid;
    grid-template: auto minmax(0, 1fr) / minmax(0, 1fr);
    > .viewer-row,
    > .trajectory-loading,
    > :global(.trajectory-error),
    > :global(.trajectory-empty-state),
    > :global(.hdf5-group-picker) {
      grid-row: 2;
    }
    /* overlays span both rows, so they count from the content box (see Structure.svelte) */
    > .hdf5-group-picker-back,
    > :global(.viewer-notices),
    > :global(.sequence-control-bar.hover-visible) {
      grid-area: 1 / 1 / -1 / -1;
    }
    height: var(--traj-height, 100%);
    position: relative;
    /* the height when neither caller nor parent sets one: unlike a min-height floor, an
       explicit height (or a shorter parent) wins */
    contain-intrinsic-height: var(--traj-intrinsic-height, 500px);
    /* structure and plot stack on phones: room for the plot's legend beside its curves */
    @media (max-width: 600px) {
      contain-intrinsic-height: var(--traj-intrinsic-height, 640px);
    }
    /* a flex item's auto minimum would turn that default back into a floor */
    min-height: 0;
    border-radius: var(--scene-border-radius);
    overflow: var(--traj-overflow, visible);
    /* one scene well around structure and plot: the scenes inside don't tint it again */
    background: var(--scene-bg);
    color: var(--traj-color, var(--text-color, CanvasText));
    box-sizing: border-box;
    /* no layout containment: it would make this the containing block of fixed descendants,
       pinning viewport-positioned tooltips (BZ inset, plots) to the viewer's corner */
    z-index: var(--traj-z-index, 1);
    container: trajectory / size; /* cqw/cqh for chrome and panes */
    > :global(*) {
      --scene-bg: transparent;
      --scene-border-radius: 0;
    }
    &:global(.dragover) {
      outline: var(--traj-dragover-border, var(--dragover-border));
      outline-offset: -1px;
      background-color: var(--traj-dragover-bg, var(--dragover-bg));
    }
    &.active {
      z-index: 2; /* info/control panes of an active viewer overlay those of the next one */
    }
    &:has(:global(.draggable-pane.pane-open)) {
      z-index: var(--z-index-viewer-pane-open, 12);
    }
    &:fullscreen {
      height: 100vh !important;
      width: 100vw !important;
      border-radius: 0 !important;
      overflow: hidden;
    }
    &:has(:global(.viewer-pane-open), :global(.view-mode-dropdown)) {
      overflow: visible;
    }
    &.horizontal .content-area {
      grid-template-columns: minmax(0, var(--split-pane-size, 50%)) minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr);
    }
    &.vertical .content-area {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, var(--split-pane-size, 50%)) minmax(0, 1fr);
    }
  }
  .viewer-row {
    flex: 1;
    min-height: 0;
    /* Else a tall inspector table grows the row past the viewer's clipped bottom, cutting
       off the plot's axis title and the atom legend */
    contain: size;
    /* the data inspector's width until dragged: a third left the structure and plot
       panes ~300px each in a 1000px window. Floored at the sidebar's 260px drag minimum, else
       a narrow viewer's quarter truncates the tabs and the value column */
    --docked-sidebar-max-share: max(25%, 260px);
    &:not(.docked-sidebar-row) {
      display: grid;
      position: relative;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr);
    }
  }
  .content-area {
    display: grid;
    position: relative;
    /* Nested viewer chrome stays below the sequence bar and its floating panes. */
    isolation: isolate;
    flex: 1;
    min-height: 0; /* important for tall structure viewers not to overflow */
    &:is(.hide-plot, .hide-structure) {
      grid-template-columns: minmax(0, 1fr) !important;
      grid-template-rows: minmax(0, 1fr) !important;
    }
  }
  /* Very narrow viewers: the FPS input (its +/- keys still work) gives its space to the
     slider, so the bar stays one row down to ~440px */
  @container trajectory (max-width: 520px) {
    .trajectory :global(.trajectory-controls .fps-section) {
      display: none;
    }
  }
  /* match the plot header's other icon buttons, not the global button chrome */
  .plot-type-toggle {
    display: flex;
    place-content: center;
    align-items: center;
    padding: 2pt;
    background: transparent;
  }
  button.filename {
    align-items: center;
    white-space: nowrap;
    padding: var(--traj-filename-padding, 3pt 4pt);
    border-radius: var(--traj-filename-border-radius, var(--border-radius, 3pt));
    max-width: min(250px, 20cqw);
    overflow: hidden;
    text-overflow: ellipsis;
    display: inline-block;
    position: relative;
    font-size: 0.9em;
    background: var(--code-bg, rgba(0, 0, 0, 0.1));
    @container trajectory (max-width: 1024px) {
      display: none;
    }
  }
  @keyframes fade-in {
    from {
      opacity: 0;
    }
  }
  .info-section {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    gap: clamp(3pt, 0.6cqw, 1ex);
    position: relative;
    --view-mode-button-padding: 0;
  }
  .info-section :global(:is(.trajectory-info-toggle, .trajectory-export-toggle)) {
    font-size: inherit;
    line-height: 1;
    padding: 0;
    background: transparent;
  }
  button,
  .trajectory-loading :global(button) {
    &:hover:not(:disabled) {
      background: var(--btn-bg-hover);
    }
    &:disabled {
      background: var(--btn-disabled-bg);
      color: var(--text-color-muted);
      cursor: not-allowed;
    }
  }
  /* Keep ViewerPane's toggle for layout anchoring; the analysis menu owns clicks. Fully
     global: the wrapper is ToolbarMenu's root (a child component), so a scoped selector
     would never match and the pane toggles would render as bare toolbar icons. */
  :global(.analysis-dropdown-wrapper .analysis-toggle-anchor) {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    opacity: 0;
    pointer-events: none;
    overflow: hidden;
  }
  .hdf5-group-picker-back {
    position: absolute;
    top: 4pt;
    left: 4pt;
    z-index: 3;
    padding: 1pt 5pt;
    line-height: 1;
    background: var(--btn-bg);
  }
  :global(.trajectory-empty-state) {
    flex: 1;
    padding: 2rem;
    border-radius: var(--border-radius, 3pt);
    background: var(--dropzone-bg);
    :where(p) {
      color: var(--text-color-muted);
      max-width: var(--traj-empty-state-max-width, 500px);
      margin-inline: auto;
    }
  }
  .trajectory :global(.hdf5-group-picker) {
    align-self: center;
    flex: 0 1 auto;
    width: min(calc(100% - 2rem), 72rem);
    height: auto;
    max-height: calc(100% - 2rem);
    min-height: 0;
    margin: auto;
    padding: clamp(1rem, 2cqi, 2rem);
    border-radius: var(--border-radius, 3pt);
    background: var(--dropzone-bg);
    overflow: hidden;
  }
  .hdf5-group-options {
    display: grid;
    align-content: start;
    min-height: 0;
    overflow-y: auto;
    gap: 0.5rem;
    width: 100%;
    &.flat {
      display: block;
      .hdf5-path-leaves {
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
        gap: 0.5rem;
      }
      .hdf5-group-option {
        text-align: left;
      }
    }
    &:not(.flat) {
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 23rem), 1fr));
      width: min(100%, 52rem);
      margin-inline: auto;
    }
  }
  .hdf5-path-group {
    --hdf5-path-color: hsl(var(--hdf5-path-hue) 55% 45%);
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    min-width: 0;
    padding: 0.25rem;
    background: color-mix(in srgb, var(--hdf5-path-color) 8%, transparent);
    border-inline-start: 3px solid var(--hdf5-path-color);
    border-radius: var(--border-radius, 3pt);
  }
  .hdf5-path-trunk {
    overflow: hidden;
    color: color-mix(in srgb, var(--hdf5-path-color) 72%, var(--text-color, CanvasText));
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hdf5-path-leaves {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(3rem, 1fr));
    gap: 0.25rem;
  }
  .hdf5-group-option {
    width: 100%;
    min-width: 0;
    overflow: hidden;
    text-align: center;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
