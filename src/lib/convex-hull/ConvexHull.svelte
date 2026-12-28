<script lang="ts">
  import { type AxisConfig, PlotTooltip } from '#lib/plot/index.ts'
  import { get_convex_hull_defaults } from '#lib/settings.ts'
  import { untrack } from 'svelte'
  import { normalize_show_controls } from '#lib/controls.ts'
  import { SHORTCUTS } from '#lib/shortcuts.ts'
  import { shortcut_attrs } from 'svelte-widgets/shortcuts'
  import type { create_canvas_interactions } from './canvas-interactions.svelte.ts'
  import { HullSelection } from './canvas-interactions.svelte.ts'
  import DragOverlay from 'svelte-widgets/DragOverlay.svelte'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { Reset } from 'svelte-widgets/icons'
  import { ViewerChrome } from '#lib/layout/index.ts'
  import ExportPane from '#lib/io/ExportPane.svelte'
  import {
    figure_sources,
    filename_slug,
    json_source,
    type ExportSources,
  } from 'svelte-widgets/export'
  import { csv_source } from '#lib/plot/core/utils/chart-export.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { join_hover_link } from '#lib/tooltip/index.ts'
  import { first_duplicate } from '#lib/utils.ts'
  import ConvexHullControls from './ConvexHullControls.svelte'
  import ConvexHullInfoPane from './ConvexHullInfoPane.svelte'
  import ConvexHullTooltip from './ConvexHullTooltip.svelte'
  import GasPressureControls from './GasPressureControls.svelte'
  import StructurePopup from './StructurePopup.svelte'
  import TemperatureSlider from './TemperatureSlider.svelte'
  import type { HullFaceColorMode } from './types.ts'
  import { default_controls, DEFAULT_GAS_TEMP, MAGNETIC_ORDERING_CATEGORY } from './types.ts'
  import type { BaseConvexHullProps, Hull3DProps } from './index.ts'
  import { probe_from_text, to_model_composition } from './model.ts'
  import type { HullModel, ProbeSubmission } from './model.ts'
  import ConvexHull2D from './ConvexHull2D.svelte'
  import ConvexHullCanvas from './ConvexHullCanvas.svelte'
  import MissingConvexHullData from './MissingConvexHullData.svelte'
  import { HullDataPipeline } from './hull-state.svelte.ts'
  import { build_hull_overlay, current_entry, HULL_STABILITY_TOL } from './helpers.ts'
  import type { HullProbe } from './helpers.ts'
  import {
    decompose_hull_composition,
    normalize_hull_composition_keys,
  } from './thermodynamics.ts'
  import type { CompositionType } from '#lib/composition/index.ts'
  import type { ElementSymbol } from '#lib/element/index.ts'

  // One public viewer infers dimensionality; renderers only handle their plot geometry.
  type ConvexHullProps = BaseConvexHullProps &
    Hull3DProps & { x_axis?: AxisConfig; y_axis?: AxisConfig }

  let {
    entries: entries_prop,
    components,
    open_elements,
    label_threshold = 50,
    interpolate_temperature = true,
    max_interpolation_gap = 500,
    gas_config,
    entry_category = MAGNETIC_ORDERING_CATEGORY,
    // bindable props not part of rest because Svelte 5 doesn't support spreading bindable props.
    fullscreen = $bindable(false),
    wrapper = $bindable(),
    show_stable = $bindable(true),
    show_unstable = $bindable(true),
    hidden_categories = $bindable([]),
    show_hull_faces = $bindable(true),
    hull_face_opacity: hull_face_opacity_prop = $bindable(undefined as number | undefined),
    color_mode = $bindable(`energy`),
    color_scale = $bindable(`interpolateViridis`),
    info_pane_open = $bindable(false),
    controls_open = $bindable(false),
    max_hull_dist_show_phases: max_hull_dist_show_phases_prop = $bindable(
      undefined as number | undefined,
    ),
    max_hull_dist_show_labels = $bindable(0.1),
    // undefined = not passed: large datasets then start with labels hidden (label_threshold)
    show_stable_labels = $bindable(undefined as boolean | undefined),
    show_unstable_labels = $bindable(undefined as boolean | undefined),
    energy_source_mode = $bindable(`precomputed`),
    display = $bindable({ x_grid: false, y_grid: false }),
    highlighted_entries = $bindable([]),
    link_hover,
    selected_entry = $bindable(null),
    probe_composition = $bindable(null),
    temperature = $bindable(),
    gas_pressures = $bindable({}),
    controls = {},
    show_controls,
    on_point_click,
    on_point_hover,
    allow_file_drop = true,
    on_file_load,
    enable_click_selection = true,
    enable_structure_preview = true,
    hull_face_color_mode: hull_face_color_mode_prop,
    annotations,
    tooltip,
    children,
    export_formats,
    export_filename,
    on_export,
    ...rest
  }: ConvexHullProps = $props()
  // own element: an unbound `wrapper` prop resets whenever a parent's spread props re-evaluate
  let root = $state<HTMLDivElement>()

  const entries = $derived(entries_prop ?? [])
  // entry_id keys selection, highlighting and structure previews: a repeat resolves to the first
  $effect(() => {
    const repeat = first_duplicate(entries.map(({ entry_id }) => entry_id).filter(Boolean))
    if (repeat) console.warn(`ConvexHull: duplicate entry_id "${repeat}"`)
  })

  // Passed values are the caller's choice: data-dependent defaults only fill unset ones
  const { max_hull_dist_explicit, labels_explicit } = untrack(() => ({
    max_hull_dist_explicit: max_hull_dist_show_phases_prop !== undefined,
    labels_explicit: show_stable_labels !== undefined || show_unstable_labels !== undefined,
  }))
  untrack(() => {
    show_stable_labels ??= true
    show_unstable_labels ??= false
  })

  // Shared reactive data pipeline (temperature → gas → energies → coordinates → hull)
  const hull_data = new HullDataPipeline({
    entries: () => entries,
    components: () => components,
    open_elements: () => open_elements,
    temperature: () => temperature,
    interpolate_temperature: () => interpolate_temperature,
    max_interpolation_gap: () => max_interpolation_gap,
    gas_config: () => gas_config,
    gas_pressures: () => gas_pressures,
    energy_source_mode: () => energy_source_mode,
    max_hull_dist_show_phases: () => max_hull_dist_show_phases,
    show_stable: () => show_stable,
    show_unstable: () => show_unstable,
    entry_category: () => entry_category,
    hidden_categories: () => hidden_categories,
    label_threshold: () => label_threshold,
    set_temperature: (next_temp) => (temperature = next_temp),
    set_max_hull_dist_show_phases: (value) => {
      if (!max_hull_dist_explicit) max_hull_dist_show_phases = value
    },
    hide_labels: () => {
      if (labels_explicit) return
      show_stable_labels = false
      show_unstable_labels = false
    },
  })
  // Numerical hull snapshot (undefined on error), e.g. for <ConvexHullStats {model} />;
  // compute_hull_model builds the same one headlessly from entries that already carry any
  // temperature or gas corrections (it applies neither)
  export const get_model = (): HullModel | undefined =>
    hull_data.error ? undefined : hull_data.model
  const element_count = $derived(hull_data.elements.length)

  const hull_defaults = $derived(get_convex_hull_defaults(hull_data.dim))
  let hull_face_opacity = $derived(
    hull_face_opacity_prop ??
      (`hull_face_opacity` in hull_defaults ? hull_defaults.hull_face_opacity : 1),
  )
  let max_hull_dist_show_phases = $derived(
    max_hull_dist_show_phases_prop ?? hull_defaults.max_hull_dist_show_phases,
  )
  $effect(() => {
    if (element_count < 2 || element_count > 4) return
    if (hull_face_opacity_prop !== hull_face_opacity)
      hull_face_opacity_prop = hull_face_opacity
    if (max_hull_dist_show_phases_prop !== max_hull_dist_show_phases)
      max_hull_dist_show_phases_prop = max_hull_dist_show_phases
  })

  $effect(() => {
    if (!entries.length || hull_data.error) selected_entry = null
  })

  const dim = $derived(hull_data.dim)
  const merged_controls = $derived({ ...default_controls, ...controls })
  const controls_config = $derived(normalize_show_controls(show_controls))
  let hull_face_color = $derived(
    `hull_face_color` in hull_defaults ? hull_defaults.hull_face_color : ``,
  )
  let hull_face_color_mode = $derived(
    hull_face_color_mode_prop ??
      (`hull_face_color_mode` in hull_defaults
        ? hull_defaults.hull_face_color_mode
        : `uniform`),
  )
  let renderer = $state<ReturnType<typeof ConvexHullCanvas>>()
  let title_height = $state(0)
  const selection = new HullSelection({
    entries: () => entries,
    plot_entries: () => hull_data.plot_entries,
    selected_entry: () => selected_entry,
    set_selected_entry: (entry) => (selected_entry = entry),
    enable_click_selection: () => enable_click_selection,
    enable_structure_preview: () => enable_structure_preview,
    allow_file_drop: () => allow_file_drop,
    on_point_click: () => on_point_click,
    set_probe: (fractions, event) => {
      if (event.detail === 2) return
      const previous = probe_composition
      const { elements } = hull_data.model
      probe_composition = Object.fromEntries(
        elements.map((element, idx) => [element, fractions[idx]]),
      )
      const clicked = probe_composition
      // Only the very next click can complete this double-click. Capture it even if it
      // hits a marker and never reaches set_probe. Preserve any intervening host edit.
      root?.addEventListener(
        `click`,
        (next) => {
          if (
            next.detail === 2 &&
            probe_composition === clicked &&
            Object.keys(clicked).length === elements.length &&
            elements.every((element, idx) => clicked[element] === fractions[idx])
          )
            probe_composition = previous
        },
        { capture: true, once: true },
      )
    },
    on_point_hover: () => on_point_hover,
    on_file_load: () => on_file_load,
    entry_category: () => entry_category,
    wrapper: () => root,
    actions: () => ({
      b: () => (color_mode = color_mode === `stability` ? `energy` : `stability`),
      s: () => (show_stable = !show_stable),
      u: () => (show_unstable = !show_unstable),
      l: () => (show_stable_labels = !show_stable_labels),
      r: () => reset_all(),
      ...(dim === 2 ? {} : { h: () => (show_hull_faces = !show_hull_faces) }),
      ...renderer?.get_actions(),
    }),
  })
  // Match renderer remounts: keep the bound selection but dismiss transient overlays.
  const renderer_key = $derived(entries.length && !hull_data.error ? dim : 0)
  $effect(() => {
    void renderer_key
    untrack(selection.reset)
  })
  // Linked-view overlay: products of the hovered (else selected) above-hull entry, annotations
  const decomposition_focus = $derived(
    [
      selection.hover_data?.entry,
      selected_entry && current_entry(selected_entry, hull_data.plot_entries),
    ].find((entry) => entry && (entry.e_above_hull ?? 0) > HULL_STABILITY_TOL) ?? null,
  )
  // raw: a deep proxy would wrap the probe and break the identity check below
  let probe_submission = $state.raw<ProbeSubmission | null>(null)
  // A new component basis or set of open elements gives the submitted formula other model
  // coordinates: project it again (here, so it holds with the info pane closed). A probe the
  // host has set since (even at equal coordinates) stays as given, and so does every probe
  // when only a chemical potential changes.
  const probe_basis = $derived(JSON.stringify([components, Object.keys(open_elements ?? {})]))
  $effect(() => {
    void probe_basis
    untrack(() => {
      const submission = probe_submission
      if (!submission || probe_composition !== submission.probe) return
      const { elements } = hull_data.model
      const projected = probe_from_text(submission.text, components, open_elements, elements)
      if (projected.probe !== undefined) probe_composition = projected.probe
      probe_submission = { ...submission, probe: probe_composition, error: projected.error }
    })
  })
  // A host probe keyed like the entries ("Fe3+" included) is normalized
  const host_probe = (composition: CompositionType): CompositionType | null => {
    try {
      const keys = normalize_hull_composition_keys(composition)
      return to_model_composition(keys, components, open_elements)
    } catch {
      return null // unreadable keys: the info pane says it is outside the system
    }
  }
  // Composition probe: equilibrium products of any composition (null outside the system). A
  // probe keyed like the input entries goes through the open elements and components as typed
  // formulas do; one already in model coordinates (component keys) stays as given.
  const probe = $derived.by((): HullProbe | null => {
    if (!probe_composition || hull_data.error) return null
    const { entries: model_entries, elements } = hull_data.model
    const in_model = Object.keys(probe_composition).every((key) =>
      elements.includes(key as ElementSymbol),
    )
    const composition = in_model ? probe_composition : host_probe(probe_composition)
    const mixture =
      composition && decompose_hull_composition(composition, model_entries, elements)
    return mixture && { composition, ...mixture }
  })
  // Annotations resolve per change, not per hover (a predicted hull can be many lines), and
  // draw over the hover/probe tie lines
  const annotation_overlay = $derived(
    annotations && build_hull_overlay(hull_data.model, null, annotations),
  )
  const overlay = $derived.by(() => {
    const transient =
      decomposition_focus || probe
        ? build_hull_overlay(hull_data.model, decomposition_focus, undefined, probe)
        : undefined
    if (!transient || !annotation_overlay) return transient ?? annotation_overlay
    const { segments, rings } = annotation_overlay
    return {
      segments: [...transient.segments, ...segments],
      rings: [...transient.rings, ...rings],
    }
  })
  // Hovered entries link by entry_id; one hovered in another view highlights here
  const entry_link = join_hover_link(() => link_hover, `string`)
  $effect(() => entry_link.publish(selection.hover_data?.entry.entry_id ?? null))
  const shown_highlights = $derived(
    entry_link.linked === null
      ? highlighted_entries
      : [...highlighted_entries, entry_link.linked],
  )
  const { config, highlight_style, gizmo, x_axis, y_axis, ...dom_attrs } = $derived(rest)
  // Hover-driven props (overlay, linked highlights, selection) stay out of this spread: there
  // each hover re-ran every renderer derived (50k points: re-projection, re-sort, pick index)
  const plot_props = $derived({
    ...dom_attrs,
    hull_data,
    selection,
    chrome: chrome_content,
    config,
    color_mode,
    highlight_style,
    children,
  })
  // === Export ===
  // The plotted entries (one row each, element amounts as columns) as CSV/JSON; the figure is
  // the 2D plot's SVG, or the 3D/4D view (its canvases redrawn at export resolution under
  // their color bars)
  const entry_records = () =>
    [...hull_data.stable_entries, ...hull_data.unstable_entries].map((entry) => ({
      entry_id: entry.entry_id ?? null,
      formula: entry.reduced_formula ?? entry.name ?? null,
      composition: entry.composition,
      energy_per_atom: entry.energy_per_atom ?? null,
      e_form_per_atom: entry.e_form_per_atom ?? null,
      e_above_hull: entry.e_above_hull ?? null,
      is_stable: entry.is_stable ?? null,
    }))
  const export_sources = $derived<ExportSources>({
    ...figure_sources(() =>
      dim === 2 ? root?.querySelector<SVGSVGElement>(`:scope > svg`) : root,
    ),
    csv: csv_source(() => {
      const { elements } = hull_data
      const values = [`energy_per_atom`, `e_form_per_atom`, `e_above_hull`] as const
      return {
        header: [`entry_id`, `formula`, ...elements, ...values, `is_stable`],
        rows: entry_records().map((rec) => [
          rec.entry_id,
          rec.formula,
          ...elements.map((el) => (rec.composition as Record<string, number>)[el] ?? 0),
          ...values.map((key) => rec[key]),
          rec.is_stable == null ? null : String(rec.is_stable),
        ]),
      }
    }),
    json: json_source(entry_records),
  })

  function reset_all(reset_camera?: () => void) {
    const defaults = hull_defaults
    fullscreen = defaults.fullscreen
    info_pane_open = defaults.info_pane_open
    controls_open = defaults.legend_pane_open
    color_mode = defaults.color_mode
    color_scale = defaults.color_scale
    show_stable = defaults.show_stable
    show_unstable = defaults.show_unstable
    hidden_categories = []
    show_stable_labels = defaults.show_stable_labels
    show_unstable_labels = defaults.show_unstable_labels
    max_hull_dist_show_labels = defaults.max_hull_dist_show_labels
    // Auto-computed threshold based on entry count instead of the static default
    max_hull_dist_show_phases = hull_data.auto_default_threshold
    if (`show_hull_faces` in defaults) {
      show_hull_faces = defaults.show_hull_faces
      hull_face_color = defaults.hull_face_color
      hull_face_opacity = defaults.hull_face_opacity
      hull_face_color_mode = defaults.hull_face_color_mode as HullFaceColorMode
    }
    reset_camera?.()
  }
</script>

{#snippet temperature_slider()}
  {#if hull_data.has_temp_data && temperature !== undefined}
    <TemperatureSlider
      available_temperatures={hull_data.available_temperatures}
      {interpolate_temperature}
      bind:temperature />
  {/if}
{/snippet}

{#snippet chrome_content(context: ReturnType<typeof create_canvas_interactions> | null)}
  {const { phase_stats, stable_entries, unstable_entries } = $derived(hull_data)}
  {const title = $derived(merged_controls.title || phase_stats?.chemical_system || ``)}
  <!-- HTML over the 2D hull's SVG: marked so its figure export keeps the title -->
  <h3 class="hull-title" data-export-overlay bind:clientHeight={title_height}>
    {@html sanitize_label(title)}
  </h3>

  <!-- Control buttons (top-right corner) -->
  <ViewerChrome
    {controls_config}
    bind:fullscreen
    wrapper={root}
    on_fullscreen_change={context?.recenter_camera}
    class="convex-hull-toolbar"
    style="--viewer-buttons-gap: 0">
    {#if controls_config.visible(`reset`)}
      <button
        type="button"
        onclick={() => reset_all(context?.reset_camera)}
        {...
          dim === 2
            ? shortcut_attrs(SHORTCUTS.hull_reset)
            : { title: SHORTCUTS.hull_reset.description }
        }>
        <Icon icon={Reset} />
      </button>
    {/if}

    {#if phase_stats && controls_config.visible(`info-pane`)}
      <ConvexHullInfoPane
        bind:pane_open={info_pane_open}
        bind:probe_composition
        bind:probe_submission
        {probe}
        {components}
        {open_elements}
        elements={hull_data.model.elements}
        {phase_stats}
        {stable_entries}
        {unstable_entries}
        {show_stable}
        {show_unstable}
        {entry_category}
        {hidden_categories}
        {max_hull_dist_show_phases}
        {max_hull_dist_show_labels}
        {label_threshold}
        toggle_props={{ class: `info-btn` }}
        shortcut_scopes={[
          `viewer`,
          `convex-hull`,
          ...(dim === 2
            ? [`convex-hull-2d` as const]
            : [`convex-hull-3d` as const, `camera` as const]),
          ...(dim === 3 ? [`convex-hull-ternary` as const] : []),
        ]} />
    {/if}

    {#if controls_config.visible(`export-pane`)}
      <ExportPane
        filename={export_filename ?? (filename_slug(title) || `convex-hull`)}
        sources={export_sources}
        {export_formats}
        {on_export}
        toggle_props={{ class: `hull-export-toggle`, title: `Export convex hull` }} />
    {/if}

    {#if controls_config.visible(`controls`)}
      <ConvexHullControls
        bind:controls_open
        bind:color_mode
        bind:color_scale
        bind:show_stable
        bind:show_unstable
        {entry_category}
        bind:hidden_categories
        bind:show_stable_labels
        bind:show_unstable_labels
        bind:max_hull_dist_show_phases
        bind:max_hull_dist_show_labels
        max_hull_dist_in_data={hull_data.max_hull_dist_in_data}
        {stable_entries}
        {unstable_entries}
        bind:camera={
          () => context?.camera,
          (value) => {
            if (context && value) context.camera = value
          }
        }
        {merged_controls}
        toggle_props={{ class: `legend-controls-btn` }}
        bind:show_hull_faces={
          () => (dim === 2 ? undefined : show_hull_faces),
          (value) => {
            if (value !== undefined) show_hull_faces = value
          }
        }
        bind:hull_face_color
        bind:hull_face_opacity
        bind:hull_face_color_mode
        bind:energy_source_mode
        energy_info={hull_data.energy_info} />
    {/if}
  </ViewerChrome>

  {#if context && selection.hover_data && tooltip !== false}
    {const { entry, position } = $derived(selection.hover_data)}
    <!-- one above the control buttons so a tooltip near the top-right corner covers them -->
    <PlotTooltip
      x={position.x}
      y={position.y}
      offset={{ x: 10, y: -10 }}
      bg_color={context.get_point_color(entry)}
      fixed
      style="z-index: calc(var(--z-index-overlay-controls, 100000000) + 1)">
      <ConvexHullTooltip
        {entry}
        polymorph_stats_map={hull_data.polymorph_stats_map}
        highlight_style={context.is_highlighted(entry) ? context.highlight_style : undefined}
        {entry_category}
        {tooltip} />
    </PlotTooltip>
  {/if}

  <!-- z-index 1: above auto-stacked siblings after the chrome (3D gizmo, gas controls), below z-2 sliders -->
  <DragOverlay
    visible={selection.dragover}
    message="Drop JSON file to load phase diagram data"
    style="z-index: 1" />

  <!-- One popup for pinned and previewed entries, so pinning a preview doesn't remount it -->
  {const pinned = $derived(selection.modal_open ? selection.selected_structure : null)}
  {const popup = $derived(
    pinned ? { structure: pinned, entry: selected_entry } : selection.preview,
  )}
  {#if popup}
    <StructurePopup
      structure={popup.structure}
      place_right={selection.modal_place_right}
      stats={{
        id: popup.entry?.entry_id,
        e_above_hull: popup.entry?.e_above_hull,
        e_form: popup.entry?.e_form_per_atom,
      }}
      on_close={pinned ? selection.close_structure_popup : selection.clear_preview}
      show_drag_handle={Boolean(pinned)}
      style={pinned ? undefined : `pointer-events: none`} />
  {/if}

  {#if (hull_data.has_temp_data && temperature !== undefined) || hull_data.gas_config}
    <div
      class="right-controls"
      style:--title-overhang="{Math.max(0, title_height - 34)}px"
      data-export-exclude>
      {@render temperature_slider()}
      {#if hull_data.gas_config}
        <GasPressureControls
          config={hull_data.gas_config}
          bind:pressures={gas_pressures}
          temperature={temperature ?? DEFAULT_GAS_TEMP} />
      {/if}
    </div>
  {/if}
{/snippet}

<!-- keyed so a dimension switch remounts the renderer with its new geometry -->
{#if entries.length && !hull_data.error}
  {#key dim}
    {#if dim === 2}
      <ConvexHull2D
        {...plot_props}
        highlighted_entries={shown_highlights}
        {selected_entry}
        {overlay}
        {entry_category}
        {color_scale}
        {tooltip}
        {title_height}
        {x_axis}
        {y_axis}
        bind:fullscreen
        bind:wrapper={() => root, (node) => (wrapper = root = node)}
        bind:display />
    {:else}
      <ConvexHullCanvas
        {...plot_props}
        highlighted_entries={shown_highlights}
        {selected_entry}
        {overlay}
        bind:this={renderer}
        bind:wrapper={() => root, (node) => (wrapper = root = node)}
        {dim}
        {merged_controls}
        {controls_config}
        {gizmo}
        {show_hull_faces}
        {hull_face_color}
        {hull_face_opacity}
        {hull_face_color_mode}
        {color_scale}
        {max_hull_dist_show_labels}
        {show_stable_labels}
        {show_unstable_labels} />
    {/if}
  {/key}
{:else}
  <MissingConvexHullData
    {...dom_attrs}
    error={hull_data.error}
    style="{rest.style ?? ``}; height: var(--hull-height, 500px)">
    <!-- a T whose data lacks an open-system reference must stay changeable -->
    {@render temperature_slider()}
  </MissingConvexHullData>
{/if}

<style>
  .hull-title {
    position: absolute;
    left: calc(2 * var(--viewer-inset, 1ex));
    /* first line centered on the buttons */
    top: var(--hull-title-top, calc(var(--viewer-inset, 1ex) + 12px - 0.5lh));
    margin: 0;
    max-width: calc(100% - 2em);
    text-align: start;
    font-size: var(--viewer-title-font-size);
    font-weight: 500;
    /* wraps left of the buttons */
    &:has(+ :global(.convex-hull-toolbar > *)) {
      max-width: calc(100% - 165px);
    }
  }
  .right-controls {
    position: absolute;
    top: calc(var(--viewer-inset, 1ex) + 50px);
    right: var(--viewer-inset, 1ex);
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 6px;
  }
  /* below the 2D hull's color bar where that drops under the buttons (see ConvexHull2D) */
  :global(.convex-hull-2d) .right-controls {
    top: calc(
      var(--viewer-inset, 1ex) + 50px +
        clamp(0px, (570px - 100cqw) * 999, 46px + var(--title-overhang))
    );
  }
</style>
