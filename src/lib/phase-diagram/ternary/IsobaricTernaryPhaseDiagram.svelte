<script lang="ts">
  // Isobaric ternary composition-temperature phase diagram: candidate phases with G(T) swept
  // over temperature. Linked views: the isothermal section (2D Gibbs triangle or 3D prism with a
  // draggable cutting plane), a phase × T stability map and the list of transitions with
  // balanced reactions. The 2D section and the prism share a pinned composition probe: click to
  // pin (its assemblage follows T), click the pin again or press Escape to drop it.
  import { format_num } from 'svelte-widgets/format'
  import { resolve_css_color } from '#lib/colors/index.ts'
  import { is_dark_mode, watch_dark_mode } from 'svelte-widgets/theme-core'
  import { get_electro_neg_formula } from '#lib/composition/index.ts'
  import { normalize_show_controls, type ShowControlsProp } from '#lib/controls.ts'
  import EmptyState from 'svelte-widgets/EmptyState.svelte'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { Pause, Play } from 'svelte-widgets/icons'
  import { canvas_text_color } from '#lib/canvas-surface.svelte.ts'
  import { relevant_gases as find_relevant_gases } from '#lib/convex-hull/gas-thermodynamics.ts'
  import type { GasSpecies, PhaseData, PhaseEntriesLoadData } from '#lib/convex-hull/types.ts'
  import Spinner from 'svelte-widgets/Spinner.svelte'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import { file_drop_zone } from '#lib/io/file-drop.ts'
  import { as_text } from '#lib/io/decompress.ts'
  import { figure_sources, filename_slug, type ExportProps } from 'svelte-widgets/export'
  import type { FileLoadCallback } from '#lib/io/types.ts'
  import { ViewerChrome } from '#lib/layout/index.ts'
  import LiveMessage from 'svelte-widgets/LiveMessage.svelte'
  import type { Vec2 } from '#lib/math.ts'
  import { PlotTooltip } from '#lib/plot/index.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import {
    create_renderer,
    key_walk_root,
    wheel_zoom_gate,
    webgpu_available,
  } from '#lib/scene/index.ts'
  import { is_modifier_chord } from 'svelte-widgets/shortcuts'
  import { clamp, to_error } from 'svelte-widgets/utils'
  import { Canvas } from '@threlte/core'
  import { type Snippet, getAbortSignal, onMount, untrack } from 'svelte'
  import type { TooltipProp } from '#lib/tooltip/index.ts'
  import type { HTMLAttributes } from 'svelte/elements'
  import { tooltip as attach_tooltip, viewer_keydown } from 'svelte-widgets/attachments'
  import ExportPane from '#lib/io/ExportPane.svelte'
  import { diagram_json } from '../utils.ts'
  import { compute_ternary_phase_diagram_async } from './async-compute.svelte.ts'
  import {
    compute_section,
    create_section_evaluator,
    decompose_phase,
    DEFAULT_N_SAMPLES,
    type DiagramModel,
    prepare_diagram,
  } from './compute.ts'
  import PhaseEventList from './PhaseEventList.svelte'
  import PhaseStabilityMap from './PhaseStabilityMap.svelte'
  import TernaryPhaseDiagramControls from './TernaryPhaseDiagramControls.svelte'
  import TernaryPrismScene from './TernaryPrismScene.svelte'
  import TernarySectionCanvas from './TernarySectionCanvas.svelte'
  import type {
    Decomposition,
    DiagramProgress,
    FreeEnergyMode,
    TernaryDisplay,
    TernaryPhaseDiagram,
    TernaryPhaseDiagramOptions,
    TernaryPhaseHover,
  } from './types.ts'
  import { TERNARY_COLORS, TERNARY_DISPLAY_DEFAULTS } from './types.ts'

  let {
    entries: entries_prop,
    options = {},
    temperature = $bindable(),
    selected_phase = $bindable(null),
    pinned_composition = $bindable(null),
    diagram = $bindable(null),
    display = $bindable({}),
    free_energy_mode = $bindable(`auto`),
    t_range = $bindable(),
    n_samples = $bindable(DEFAULT_N_SAMPLES),
    gas_enabled = $bindable(false),
    gas_pressures = $bindable({}),
    show_controls,
    controls_open = $bindable(false),
    export_pane_open = $bindable(false),
    export_filename,
    export_formats,
    on_export,
    on_phase_hover,
    fullscreen = $bindable(false),
    wrapper = $bindable(),
    allow_file_drop = true,
    on_file_drop,
    on_file_load,
    title,
    tooltip,
    children,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `children`> &
    ExportProps & {
      // Convex-hull entries (ternary compositions with energies) the diagram is computed from; replaced by dropped files.
      entries?: PhaseData[]
      // Extra compute options (corner order, event_tolerance, explicit temperatures, ...); the
      // bindable compute props below override matching fields
      options?: TernaryPhaseDiagramOptions
      temperature?: number // K; defaults to the start of the sweep
      selected_phase?: number | null // index into diagram.phases
      pinned_composition?: Vec2 | null // composition probe (Gibbs-triangle xy) shared by views
      diagram?: TernaryPhaseDiagram | null // computed result (read-only binding)
      display?: Partial<TernaryDisplay> // view settings, merged over TERNARY_DISPLAY_DEFAULTS
      // Free-energy source per entry: `tabulated`, `sisso`, `static` (0 K), or `auto` to pick the best available.
      free_energy_mode?: FreeEnergyMode
      // Temperature sweep [min, max] in K; defaults to the range the entries support.
      t_range?: Vec2
      // Number of evenly spaced temperatures sampled over t_range.
      n_samples?: number
      // Treat O/N/H/F as diatomic gases at gas_pressures (bar)
      gas_enabled?: boolean
      // Partial pressure in bar per gas species (O, N, H, F); used when gas_enabled.
      gas_pressures?: Partial<Record<GasSpecies, number>>
      // Toolbar visibility: hover, always or never, or an object choosing which buttons (controls, export, fullscreen) appear.
      show_controls?: ShowControlsProp<`controls` | `export-pane` | `fullscreen`>
      // Whether the controls pane is open.
      controls_open?: boolean
      // Whether the export pane is open (shortcut `e`).
      export_pane_open?: boolean
      // Called with what the tooltip describes, or null when the pointer leaves or the diagram unmounts.
      on_phase_hover?: (hover: TernaryPhaseHover | null) => void
      // Whether the diagram fills the screen.
      fullscreen?: boolean
      // The root element. Read-only.
      wrapper?: HTMLDivElement
      // Dropped JSON arrays of convex-hull entries replace `entries`
      allow_file_drop?: boolean
      // Takes each dropped file raw instead of the built-in entries parsing
      on_file_drop?: FileLoadCallback
      // Called with each dropped file's entries once they are shown
      on_file_load?: (data: PhaseEntriesLoadData) => void
      // Heading shown above the diagram; HTML is sanitized.
      title?: string
      // false hides the hover tooltip, a snippet replaces its content
      tooltip?: TooltipProp<TernaryPhaseHover>
      // Extra content rendered after the diagram, given the computed diagram and current temperature in K.
      children?: Snippet<[{ diagram: TernaryPhaseDiagram | null; temperature: number }]>
    } = $props()

  const settings = $derived<TernaryDisplay>({ ...TERNARY_DISPLAY_DEFAULTS, ...display })
  const set_display = (patch: Partial<TernaryDisplay>) => (display = { ...display, ...patch })
  const controls_config = $derived(normalize_show_controls(show_controls))
  let mounted = $state(false)
  onMount(() => (mounted = true))
  // Root guess before mount; once the wrapper is bound, read the scheme it inherits (a
  // widget's own color-scheme in a notebook) and follow changes to it
  let dark_mode = $state(is_dark_mode())
  $effect(() => {
    dark_mode = is_dark_mode(wrapper)
    return wrapper ? watch_dark_mode(wrapper, (dark) => (dark_mode = dark)) : undefined
  })
  // Theme-aware --ternary-pin resolved to a concrete colour for canvas and three.js materials
  const pin_color = resolve_css_color(() => wrapper, {
    css_var: `--ternary-pin`,
    require_opaque: true,
    fallback: TERNARY_COLORS.pin,
  })
  let dropped_entries = $state.raw<PhaseData[] | null>(null)
  let hover = $state.raw<TernaryPhaseHover | null>(null)
  const set_hover = (next: TernaryPhaseHover | null) => {
    if (next === hover) return // leaving twice (pointerleave, then a view change) reports once
    hover = next
    on_phase_hover?.(next)
  }
  // a host highlighting from on_phase_hover must not keep it after the diagram is removed
  $effect(() => () => set_hover(null))
  let hovered_phase = $state<number | null>(null)
  $effect(() => {
    if (entries_prop) dropped_entries = null
  })
  const entries = $derived(dropped_entries ?? entries_prop ?? [])
  // Phase indices and pin corners belong to one entry set: a new dataset clears both. Hover
  // also ends whenever the view changes, since an unmounting view fires no pointerleave.
  let last_entries: PhaseData[] | null = null
  $effect(() => {
    void [settings.view, settings.show_map, settings.show_events]
    hovered_phase = null
    untrack(() => set_hover(null))
    if (last_entries !== null && entries !== last_entries) {
      selected_phase = null
      pinned_composition = null
    }
    last_entries = entries
  })

  // === Model and sweep ===

  // Gases made of the elements present: elemental ones set their element's reference,
  // compound ones (CO2 in Ca-C-O) join the diagram as phases
  const present_elements = $derived(entries.flatMap((entry) => Object.keys(entry.composition)))
  const relevant_gases = $derived(find_relevant_gases(present_elements))
  const compute_options = $derived<TernaryPhaseDiagramOptions>({
    ...options,
    ...(t_range && { t_range }),
    n_samples,
    free_energy: {
      ...options.free_energy,
      mode: free_energy_mode,
      gas_config:
        gas_enabled && relevant_gases.length > 0
          ? { ...options.free_energy?.gas_config, enabled_gases: relevant_gases }
          : options.free_energy?.gas_config,
      gas_pressures: { ...options.free_energy?.gas_pressures, ...gas_pressures },
    },
  })
  // Main-thread model: cheap, and what the live section at any T is evaluated from
  const model_result = $derived.by(() => {
    if (entries.length === 0) return { model: null, error: null }
    try {
      return { model: prepare_diagram(entries, compute_options), error: null }
    } catch (error) {
      return { model: null, error: to_error(error).message }
    }
  })
  const model = $derived(model_result.model)

  let computing = $state(false)
  let progress = $state<DiagramProgress | null>(null)
  let compute_error = $state<string | null>(null)
  // Unproxied result tagged with its inputs and model: consumers binding `diagram` into deep
  // $state get proxies back, and a stale sweep's phase indices must be checked against the
  // current model before pairing them
  let sweep = $state.raw<{
    diagram: TernaryPhaseDiagram
    model: DiagramModel
    entries: PhaseData[]
    options: TernaryPhaseDiagramOptions
  } | null>(null)
  $effect(() => {
    const [current_entries, current_options, current_model] = [entries, compute_options, model]
    computing = Boolean(current_model) // an aborted sweep never clears its own flag
    progress = null
    compute_error = null
    if (!current_model) {
      diagram = null
      sweep = null
      return
    }
    const signal = getAbortSignal()
    compute_ternary_phase_diagram_async(current_entries, current_options, {
      signal,
      on_progress: (update) => {
        if (!signal.aborted) progress = update
      },
    })
      .then((result) => {
        if (signal.aborted) return
        diagram = result
        sweep = {
          diagram: result,
          model: current_model,
          entries: current_entries,
          options: current_options,
        }
      })
      .catch((error: unknown) => {
        if (!signal.aborted) compute_error = to_error(error).message
      })
      .finally(() => {
        if (!signal.aborted) computing = false
      })
  })
  // The module's worker outlives a finished sweep; terminate it once this diagram is gone
  $effect(() => compute_ternary_phase_diagram_async.mount())
  // The last sweep stays shown (dimmed) while its replacement runs, so streamed entries or
  // option changes (a notebook slider, a pressure drag) never unmount the prism or side panel
  const diagram_raw = $derived(sweep?.diagram ?? null)
  const fresh = $derived(sweep?.entries === entries && sweep.options === compute_options)
  // Whether the sweep's phase indices name the same phases in the current model. If not (a
  // phase added or removed), its views draw their own section and take no input, so no stale
  // index reaches the model, the selection or the tooltip.
  const phases_match = $derived.by(() => {
    if (!sweep || !model) return false
    const [old_phases, new_phases] = [sweep.model.phases, model.phases]
    return (
      sweep.model === model ||
      (old_phases.length === new_phases.length &&
        old_phases.every(
          ({ label, xy }, idx) =>
            label === new_phases[idx].label &&
            xy[0] === new_phases[idx].xy[0] &&
            xy[1] === new_phases[idx].xy[1],
        ))
    )
  })
  // an option change can add or drop phases (gases) without the entries effect clearing hover;
  // pre so no frame renders a stale hover
  $effect.pre(() => {
    if (phases_match) return
    hovered_phase = null
    untrack(() => set_hover(null))
  })

  // === Temperature ===

  const [t_min, t_max] = $derived<Vec2>(model?.t_range ?? [300, 1500])
  const current_t = $derived(
    Number.isFinite(temperature) ? clamp(temperature ?? t_min, t_min, t_max) : t_min,
  )
  $effect(() => {
    if (temperature !== current_t) temperature = current_t // keep the binding inside the sweep
  })
  // Pointer scrubbing (prism plane, stability map) outruns frames: apply once per frame; a
  // direct set (keyboard, buttons) cancels any scrub still queued
  let pending_t: number | null = null
  let scrub_frame = 0
  const set_temperature = (next: number) => {
    pending_t = null
    temperature = clamp(next, t_min, t_max)
  }
  const scrub_temperature = (next: number) => {
    if (pending_t === null) {
      scrub_frame = requestAnimationFrame(() => {
        if (pending_t !== null) set_temperature(pending_t)
      })
    }
    pending_t = next
  }
  $effect(() => () => cancelAnimationFrame(scrub_frame))

  // With the sweep in, a section at any T reuses the cached topology of its interval (no
  // hull recomputation); before that it is computed from scratch
  const evaluator = $derived(
    model && diagram_raw && fresh ? create_section_evaluator(model, diagram_raw) : null,
  )
  const section_at = (temp: number) =>
    evaluator ? evaluator.section_at(temp) : model ? compute_section(model, temp) : null
  const section = $derived(section_at(current_t))
  // The section the sweep's own views (prism) draw: the live one when phase indices agree,
  // else the stale sweep's own, from its model
  const stale_evaluator = $derived(
    sweep && !phases_match ? create_section_evaluator(sweep.model, sweep.diagram) : null,
  )
  const sweep_section = $derived(stale_evaluator?.section_at(current_t) ?? section)
  const events = $derived(diagram_raw?.events ?? [])
  const next_event = $derived(events.find((event) => event.temperature > current_t) ?? null)
  const prev_event = $derived(
    events.findLast((event) => event.temperature <= current_t) ?? null,
  )
  const emphasized_phases = $derived(
    settings.show_upcoming && next_event && phases_match
      ? [...next_event.vanished, ...next_event.appeared]
      : [],
  )

  let playing = $state(false)
  $effect(() => {
    if (!playing) return
    let last = performance.now()
    let frame = requestAnimationFrame(function step(now: number) {
      const next = untrack(() => current_t) + (settings.play_speed * (now - last)) / 1000
      last = now
      temperature = clamp(next, t_min, t_max)
      if (next >= t_max) playing = false
      else frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  })
  const toggle_play = () => {
    if (!playing && current_t >= t_max) temperature = t_min
    playing = !playing
  }

  // Focused or hovered, like the other viewers
  const keys = viewer_keydown((event) => {
    // Focused controls keep their own keys (space activates a button, arrows move a slider)
    if (
      event.target instanceof Element &&
      event.target.closest(`button, input, textarea, select`)
    )
      return false
    // Shift+arrow jumps between transitions; Cmd/Ctrl/Alt chords stay the browser's
    if (is_modifier_chord(event)) return false
    const dir = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
    if (dir) {
      const target = dir > 0 ? next_event : prev_event
      if (!event.shiftKey) set_temperature(current_t + dir * (t_max - t_min) * 0.01)
      else if (target) set_temperature(target.temperature + dir)
    } else if (event.key === ` `) toggle_play()
    else if (!event.shiftKey && event.key.toLowerCase() === `e`)
      export_pane_open = !export_pane_open
    // Escape clears the selection, then the pin; with neither the host keeps the key
    else if (event.key === `Escape` && selected_phase !== null) selected_phase = null
    else if (event.key === `Escape` && pinned_composition !== null) pinned_composition = null
    else return false
    return true
  })
  // The prism's rods by keyboard (see KeyWalk), with the keys the above leaves free
  const key_walk = key_walk_root()
  const wheel_gate = wheel_zoom_gate()

  // === Hover ===

  // The phase a tooltip is about (null for composition probes)
  const hover_phase = $derived(
    hover?.kind === `phase_t`
      ? hover.data.phase
      : hover?.data.kind === `phase`
        ? hover.data.phase.idx
        : null,
  )
  const formula_html = (phase: number) =>
    sanitize_label(get_electro_neg_formula(model?.phases[phase].label ?? ``, { delim: `` }))
  // The shown section view: the 2D section's canvas under its annotation layer (pinned probe,
  // selection rings), or the prism's GPU canvas under its HTML tick, axis and phase labels
  let section_panel = $state<HTMLElement>()

  // === File drop ===

  let drop_error = $state<string | null>(null)
  const drop_zone = file_drop_zone({
    allow: () => allow_file_drop,
    on_error: (message) => (drop_error = message),
    // A bad file throws, so a multi-file drop reports its failures once, with a count and
    // each filename, instead of each overwriting (or a later good file clearing) the last
    on_drop: (content, filename, metadata) => {
      if (on_file_drop) return on_file_drop(content, filename, metadata)
      const parsed: unknown = JSON.parse(as_text(content))
      if (!Array.isArray(parsed))
        throw new TypeError(`Expected a JSON array of convex-hull entries`)
      drop_error = null
      selected_phase = null
      dropped_entries = parsed as PhaseData[]
      on_file_load?.({ entries: dropped_entries, filename, ...metadata })
    },
  })
</script>

{#snippet fractions(decomposition: Decomposition, digits: string)}
  {#each decomposition.phases as phase, idx (phase)}
    {#if idx > 0}
      +
    {/if}{format_num(decomposition.fractions[idx] * 100, digits)} <small>%</small>
    {@html formula_html(phase)}
  {/each}
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_tabindex -- the diagram itself handles arrow/space keys -->
<div
  {...rest}
  bind:this={wrapper}
  data-export-backdrop
  class={[`ternary-phase-diagram`, rest.class, { fullscreen }]}
  aria-busy={computing}
  role="application"
  tabindex="0"
  aria-label="{model?.elements.join(`-`) ?? ``} ternary composition-temperature phase diagram"
  {@attach keys}
  {@attach drop_zone}
  {@attach key_walk.attach}
  {@attach wheel_gate}>
  <LiveMessage message={key_walk.message} />
  <ViewerChrome {controls_config} bind:fullscreen {wrapper}>
    {#if controls_config.visible(`export-pane`)}
      <ExportPane
        bind:export_pane_open
        sources={{
          ...figure_sources(() => section_panel),
          ...(diagram_raw && { json: () => diagram_json(diagram_raw) }),
        }}
        filename={
          export_filename ?? filename_slug(`ternary-phase-diagram`, ...(model?.elements ?? []))
        }
        {export_formats}
        {on_export}
        toggle_props={{ class: `pd-export-toggle`, title: `Export phase diagram` }} />
    {/if}
    {#if controls_config.visible(`controls`)}
      <TernaryPhaseDiagramControls
        bind:controls_open
        display={settings}
        {set_display}
        bind:free_energy_mode
        bind:t_range={() => t_range ?? [t_min, t_max], (value) => (t_range = value)}
        bind:n_samples
        {relevant_gases}
        bind:gas_enabled
        bind:gas_pressures
        sources={diagram_raw?.sources ?? []}
        n_phases={diagram_raw?.phases.length ?? 0}
        n_events={events.length}
        shortcut_scopes={[`viewer`, `ternary-phase-diagram`]} />
    {/if}
  </ViewerChrome>

  {#if title}<h3 class="diagram-title">{@html sanitize_label(title)}</h3>{/if}
  <StatusMessage
    message={drop_error ?? model_result.error ?? compute_error ?? undefined}
    type="error"
    style="margin: 0.5em" />

  {#if model && section}
    <div class={[`panels`, { 'with-side': settings.show_map || settings.show_events }]}>
      <div class="section-panel" bind:this={section_panel} data-export-backdrop>
        <div class="view-toggle" role="group" aria-label="View mode" data-export-exclude>
          {#each
            [
              [`section`, `2D section`],
              [`prism`, `3D prism`],
            ] as const as [mode, label] (mode)
          }
            <button
              type="button"
              class={{ active: settings.view === mode }}
              aria-pressed={settings.view === mode}
              onclick={() => set_display({ view: mode })}>
              {label}
            </button>
          {/each}
        </div>
        {#if settings.view === `section`}
          <TernarySectionCanvas
            {model}
            {section}
            {settings}
            bind:selected_phase
            bind:pinned_composition
            pin_color={pin_color.current}
            highlighted_phases={hovered_phase === null ? [] : [hovered_phase]}
            {emphasized_phases}
            on_section_hover={(data) => set_hover(data && { kind: `section`, data })} />
        {:else if !mounted || !webgpu_available()}
          <div class="prism-fallback">WebGPU is required for the 3D prism view.</div>
        {:else if diagram_raw && sweep_section}
          <div class={[`prism-canvas`, { stale: !fresh }]} inert={!phases_match}>
            <Canvas createRenderer={create_renderer} shadows={false}>
              <TernaryPrismScene
                diagram={diagram_raw}
                section={sweep_section}
                {settings}
                bind:temperature={() => current_t, scrub_temperature}
                bind:selected_phase
                bind:hovered_phase
                bind:pinned_composition
                pin_color={pin_color.current}
                text_color={canvas_text_color(wrapper, dark_mode)}
                on_phase_hover={(data) => set_hover(data && { kind: `phase_t`, data })}
                on_section_hover={(data) => set_hover(data && { kind: `section`, data })} />
            </Canvas>
          </div>
        {:else}
          <div class="prism-fallback"><Spinner text="Sweeping temperatures…" /></div>
        {/if}
        <div class="temperature-bar" data-export-exclude>
          <button
            type="button"
            class="play-btn"
            onclick={toggle_play}
            aria-label={playing ? `Pause heating` : `Play heating ramp`}
            {@attach attach_tooltip({
              content: `${playing ? `Pause` : `Heat`} at ${settings.play_speed} K/s (space)`,
            })}>
            <Icon icon={playing ? Pause : Play} />
          </button>
          <div class="slider-wrap">
            <div class="event-ticks" aria-hidden="true">
              {#each events as event, idx (idx)}
                <span
                  class={[`tick`, event.kind]}
                  style="left: {((event.temperature - t_min) / (t_max - t_min)) *
                  100}%"></span>
              {/each}
            </div>
            <input
              type="range"
              min={t_min}
              max={t_max}
              step={(t_max - t_min) / 2000}
              value={current_t}
              oninput={(evt) => set_temperature(evt.currentTarget.valueAsNumber)}
              aria-label="Temperature (K)" />
          </div>
          <label class="temp-input">
            <input
              type="number"
              min={t_min}
              max={t_max}
              step="1"
              value={Math.round(current_t)}
              onchange={(evt) => {
                const typed = evt.currentTarget.valueAsNumber
                if (Number.isFinite(typed)) set_temperature(typed) // blank: keep T
                // Svelte skips rewriting an unchanged value: re-sync rejected or clamped text
                evt.currentTarget.value = String(Math.round(current_t))
              }}
              aria-label="Temperature (K)" />
            <span>K</span>
          </label>
          <span class="stable-count">{section.stable.length} stable</span>
          {#if computing}
            <span class="progress">
              <Spinner
                text={progress ? `${progress.done}/${progress.total}` : `sweeping`}
                style="--spinner-size: 0.9em; --spinner-border-width: 2px; margin: 0" />
            </span>
          {/if}
        </div>
        <div class="bracket" data-export-exclude>
          {#each
            [
              [prev_event, -1],
              [next_event, 1],
            ] as const as [event, dir] (dir)
          }
            <button
              type="button"
              disabled={!event}
              onclick={() => event && set_temperature(event.temperature + dir)}
              {@attach attach_tooltip({
                content: `${dir > 0 ? `Next` : `Previous`} transition (shift+${dir > 0 ? `→` : `←`})`,
              })}>
              {#if event}
                {dir < 0 ? `← ` : ``}{format_num(event.temperature, `.0f`)} K{dir > 0
                  ? ` →`
                  : ``}
              {/if}
            </button>
          {/each}
        </div>
      </div>

      {#if (settings.show_map || settings.show_events) && diagram_raw}
        <div class={[`side-panel`, { stale: !fresh }]} inert={!phases_match}>
          {#if settings.show_map}
            <PhaseStabilityMap
              diagram={diagram_raw}
              {settings}
              bind:temperature={() => current_t, scrub_temperature}
              bind:selected_phase
              bind:hovered_phase
              on_phase_hover={(data) => set_hover(data && { kind: `phase_t`, data })} />
          {/if}
          {#if settings.show_events}
            <PhaseEventList
              diagram={diagram_raw}
              bind:temperature={() => current_t, set_temperature}
              bind:selected_phase
              bind:hovered_phase />
          {/if}
        </div>
      {:else if (settings.show_map || settings.show_events) && computing}
        <div class="side-panel computing"><Spinner text="Sweeping temperatures…" /></div>
      {/if}
    </div>
  {:else if entries.length === 0}
    {#if allow_file_drop}
      <EmptyState>
        <h3>Drop a convex hull entries file</h3>
        <p>Supports JSON entries spanning 3 elements, computed into a ternary T–x diagram</p>
      </EmptyState>
    {:else}
      <EmptyState message="No convex hull entries to display" />
    {/if}
  {/if}

  {#if hover && model && section && tooltip !== false}
    <PlotTooltip
      x={hover.data.position[0]}
      y={hover.data.position[1]}
      fixed
      offset={{ x: 14, y: 10 }}
      class="ternary-tooltip"
      bg_color={
        hover.kind === `section` && hover.data.kind === `phase` ? hover.data.color : undefined
      }>
      {#if typeof tooltip === `function`}
        {@render tooltip(hover)}
      {:else if hover.kind === `section` && hover.data.kind === `composition`}
        {const { barycentric, decomposition } = $derived(hover.data)}
        <div>
          {#each model.elements as element, idx (element)}
            {#if idx > 0}
              ·
            {/if}{element} = {format_num(barycentric[idx] * 100, `.1f`)} <small>%</small>
          {/each}
        </div>
        {#if decomposition}
          <div class="muted">{decomposition.phases.length}-phase region (atom fractions)</div>
          <div>{@render fractions(decomposition, `.1f`)}</div>
        {/if}
      {:else if hover_phase !== null}
        {const phase = $derived(hover_phase)}
        {const at_t = $derived(hover.kind === `phase_t` ? hover.data.temperature : current_t)}
        {const e_hull = $derived(
          (hover.kind === `phase_t` ? (section_at(at_t) ?? section) : section).e_above_hull[
            phase
          ],
        )}
        {const decomposition = $derived(
          hover.kind === `section` ? decompose_phase(model, section, phase) : null,
        )}
        {const entry_id = $derived(model.phases[phase].entry.entry_id)}
        <strong>{@html formula_html(phase)}</strong>
        {#if hover.kind === `phase_t`}
          at {format_num(at_t, `.0f`)} <small>K</small>
        {:else if entry_id && !entry_id.startsWith(`synthetic`)}
          <span class="muted">
            {entry_id}
          </span>
        {/if}
        <div>
          E<sub>above hull</sub>:
          {#if Number.isFinite(e_hull)}
            {format_num(e_hull * 1000, `.1f`)} <small>meV/atom</small>
          {:else}
            no data at this T
          {/if}
          {#if hover.kind === `section`}
            · ΔG<sub>f</sub>: {format_num(section.dg_form[phase], `.3f`)}
            <small>eV/atom</small>
          {/if}
        </div>
        {#if phases_match && diagram_raw}
          <div class="muted">
            Stable:
            {#each diagram_raw.stability_windows[phase] as [lower, upper], idx (idx)}
              {#if idx > 0}
                ,
              {/if}{format_num(lower, `.0f`)}–{format_num(upper, `.0f`)} <small>K</small>
            {:else}
              never stable in range
            {/each}
          </div>
        {/if}
        {#if decomposition && decomposition.phases[0] !== phase}
          <div>Decomposes to {@render fractions(decomposition, `.0f`)}</div>
        {/if}
        {#if hover.kind === `section`}
          <div class="muted">G(T): {model.phases[phase].source}</div>
        {/if}
      {/if}
    </PlotTooltip>
  {/if}

  {@render children?.({ diagram, temperature: current_t })}
</div>

<style>
  .ternary-phase-diagram {
    position: relative;
    /* a row each for the title and the error message, the panels (or the empty state) take
       the rest */
    display: grid;
    grid-template: auto auto minmax(0, 1fr) / minmax(0, 1fr);
    width: 100%;
    height: 100%;
    min-height: 480px;
    container-type: inline-size;
    background: var(--scene-bg);
    border-radius: var(--scene-border-radius);
    --ternary-pin: var(--ternary-pin-color, light-dark(#c2185b, #ff4fa8));
    > .diagram-title {
      grid-area: 1 / 1;
    }
    > :global([role='alert']) > :global(.status-message) {
      grid-area: 2 / 1;
    }
    > .panels,
    > :global(.empty-state) {
      grid-area: 3 / 1;
    }
    /* overlays span the three rows, so they count from the content box (see Structure.svelte) */
    > :global(:is(.sr-only, .control-buttons, .wheel-zoom-hint)) {
      grid-area: 1 / 1 / -1 / -1;
    }
    /* a caller's children follow the diagram in rows of their own: an empty box holds the
       three rows, of which they would otherwise take the first one left free */
    &::before {
      content: '';
      grid-area: 1 / 1 / -1 / -1;
    }
    &.dragover {
      outline: var(--pd-dragover-border, var(--dragover-border));
      outline-offset: -1px;
      background-color: var(--pd-dragover-bg, var(--dragover-bg));
    }
  }
  .diagram-title {
    margin: 0 0 0.3em;
    text-align: center;
    font-size: var(--viewer-title-font-size);
    font-weight: 600;
    /* clear of the buttons in the corner */
    @container (max-width: 500px) {
      margin-inline-start: 1ex;
      text-align: start;
      :global(.control-buttons:has(> *)) ~ & {
        margin-inline-end: 90px;
      }
    }
  }
  .panels {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
    min-height: 0;
    &.with-side {
      grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
    }
  }
  @container (max-width: 760px) {
    .panels.with-side {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .section-panel,
  .side-panel {
    position: relative;
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
  }
  .section-panel :is(:global(.ternary-section), .prism-canvas, .prism-fallback) {
    flex: 1;
    min-height: 280px;
  }
  .prism-canvas,
  .side-panel {
    transition: opacity 0.2s ease;
    &.stale {
      opacity: 0.45;
    }
  }
  .prism-canvas {
    position: relative;
    :global(canvas) {
      display: block;
      width: 100%;
      height: 100%;
    }
  }
  .prism-fallback,
  .side-panel.computing {
    display: flex;
    align-items: center;
    justify-content: center;
    opacity: 0.7;
  }
  .side-panel {
    gap: 6px;
    :global(.phase-stability-map) {
      flex: 0 1 auto;
      max-height: 60%;
    }
    :global(.phase-event-list) {
      flex: 1 1 0;
      min-height: 6em;
      border-top: 1px solid var(--border-color, rgba(128, 128, 128, 0.3));
    }
  }
  .view-toggle {
    position: absolute;
    top: 4px;
    left: 4px;
    z-index: 3;
    display: flex;
    gap: 2px;
    font-size: 0.75em;
    button {
      padding: 2px 7px;
      border: 1px solid var(--border-color, rgba(128, 128, 128, 0.4));
      background: var(--btn-bg, transparent);
      color: inherit;
      cursor: pointer;
      border-radius: 3px;
      opacity: 0.9;
      &.active {
        opacity: 1;
        background: var(--accent-color, #1976d2);
        color: var(--accent-text-color, white);
      }
    }
  }
  .temperature-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 6px 0;
    font-size: 0.85em;
  }
  .play-btn {
    width: 2em;
    height: 2em;
    padding: 0;
    border: 1px solid var(--border-color, rgba(128, 128, 128, 0.4));
    border-radius: 50%;
    background: transparent;
    color: inherit;
    cursor: pointer;
    display: grid;
    place-items: center;
  }
  .slider-wrap {
    position: relative;
    flex: 1;
    min-width: 80px;
    input {
      width: 100%;
      margin: 0;
    }
  }
  .event-ticks {
    position: absolute;
    inset: -4px 8px auto;
    height: 4px;
    pointer-events: none;
    .tick {
      position: absolute;
      width: 2px;
      height: 4px;
      transform: translateX(-1px);
      background: #ef6c00;
      &.appear {
        background: #2e7d32;
      }
      &.vanish {
        background: #c62828;
      }
      &.polymorph {
        background: #6a1b9a;
      }
    }
  }
  .temp-input {
    display: flex;
    align-items: center;
    gap: 2px;
    input {
      width: 4.5em;
      font: inherit;
      @media (pointer: coarse) {
        font-size: max(16px, 1em); /* iOS Safari zooms to smaller focused fields */
      }
      text-align: right;
    }
  }
  .stable-count,
  .progress {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
    opacity: 0.8;
  }
  .bracket {
    display: flex;
    justify-content: space-between;
    padding: 2px 6px;
    font-size: 0.8em;
    button {
      background: none;
      border: none;
      color: inherit;
      cursor: pointer;
      opacity: 0.9;
      padding: 0 4px;
      &:hover:enabled {
        opacity: 1;
        text-decoration: underline;
      }
    }
  }
  .muted {
    opacity: 0.7;
    font-size: 0.9em;
  }
</style>
