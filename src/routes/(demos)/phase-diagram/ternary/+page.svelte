<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import type { PhaseData } from '#lib/convex-hull/types.ts'
  import FilePicker from '#lib/FilePicker.svelte'
  import type { TernaryPhaseDiagram } from '#lib/phase-diagram/index.ts'
  import { format_reaction, IsobaricTernaryPhaseDiagram } from '#lib/phase-diagram/index.ts'
  import { to_error } from 'svelte-widgets/utils'
  import { ternary_system_files } from '#site/phase-diagrams/ternary/index.ts'
  import { latest_load } from '#site/state.svelte.ts'
  import { url_state } from 'svelte-widgets/browser'
  import { onMount } from 'svelte'

  const DEFAULT_FILE = `Li-Mn-O.json.gz`

  // Raw: hundreds of entries and the computed diagram must not be wrapped in deep proxies
  let current_entries = $state.raw<PhaseData[] | null>(null)
  let current_file = $state(``)
  // The system a link reopens: none for the default one or a dropped file
  const params = $state({ file: `` })
  url_state(params)
  let loading = $state(false)
  let error_message = $state<string | null>(null)
  // Only the newest picker load (or a drop, which cancels them all) may write state
  const loads = latest_load()

  async function load_system(filename: string, update_url_param = true): Promise<void> {
    const file = ternary_system_files.find((info) => info.name === filename)
    if (!file) {
      error_message = `Unknown system: ${filename}`
      return
    }
    const is_current = loads.start()
    loading = true
    error_message = null
    try {
      const entries = await file.load()
      if (!is_current()) return
      current_entries = entries
      current_file = filename
      if (update_url_param) params.file = filename
    } catch (exc) {
      if (is_current()) error_message = `Failed to load ${filename}: ${to_error(exc).message}`
    } finally {
      if (is_current()) loading = false
    }
  }

  // FilePicker chips dropped anywhere on the viewer load their system; captured before the
  // viewer's own drop handler, which takes care of real files (.json / .json.gz)
  function handle_picker_drop(event: DragEvent): void {
    const url = event.dataTransfer?.getData(`text/plain`)
    const picked = url && ternary_system_files.find((info) => info.url === url)
    if (!picked) return
    event.preventDefault()
    event.stopPropagation()
    void load_system(picked.name)
  }

  // ?file= deep link, else the default system
  onMount(() => {
    const known = ternary_system_files.some((file) => file.name === params.file)
    void load_system(known ? params.file : DEFAULT_FILE, false)
  })

  let temperature = $state(300)
  let diagram = $state.raw<TernaryPhaseDiagram | null>(null)
  let selected_phase = $state<number | null>(null)

  const selected = $derived(
    diagram && selected_phase !== null ? diagram.phases[selected_phase] : null,
  )
  const selected_events = $derived(
    diagram && selected_phase !== null
      ? diagram.events.filter((event) =>
          event.reactions.some((rxn) =>
            [...rxn.reactants, ...rxn.products].some((item) => item.phase === selected_phase),
          ),
        )
      : [],
  )
  const system_title = $derived(current_file.replace(/\.json(?:\.gz)?$/, ``))
</script>

<svelte:head>
  <title>MatterViz Ternary T–x Phase Diagram</title>
  <meta
    name="description"
    content="Temperature-dependent ternary phase diagrams from convex-hull entries with G(T): isothermal sections, a composition-temperature prism, stability maps and transition reactions" />
</svelte:head>

<h1 id="ternary-composition-temperature-phase-diagrams">
  Ternary Composition–Temperature Phase Diagrams
</h1>

<p>
  The stability landscape of a ternary system as a function of temperature, computed from the
  same convex-hull entries that feed the <a href="/convex-hull">convex hull</a> viewers. Every
  phase gets a Gibbs energy of formation ΔG<sub>f</sub>(T) — from its own tabulated
  <code>free_energies</code>, or estimated with the Bartel et al. (2018) SISSO descriptor from
  volume per atom and reduced mass with experimental elemental references — and the lower hull
  is swept over temperature. Hull topology is piecewise constant, so the whole diagram is a
  sequence of isothermal sections separated by exactly located transitions: decompositions,
  polymorph changes and tie-line flips, each with its balanced reaction.
</p>

<p>
  Pick a system below, drag one onto the viewer, or drop your own <code>.json</code> /
  <code>.json.gz</code> array of convex-hull entries. The Alexandria sets hold every binary and
  ternary PBE entry within 0.3 eV/atom of the hull (<code>
    fetch_alexandria_ternaries.py
  </code>); the Materials Project sets are ternary slices of the quaternaries used on the
  convex-hull page.
</p>

<FilePicker
  files={ternary_system_files}
  active_files={current_file ? [current_file] : []}
  show_category_filters
  style="margin-bottom: 1em"
  on_click={(file) => load_system(file.name)} />

<div
  class={[`diagram-container`, `full-bleed`, { loading }]}
  ondropcapture={handle_picker_drop}
  ondragover={(event) => event.preventDefault()}
  role="region"
  aria-label="Ternary phase diagram viewer - drag and drop files here">
  {#if loading}
    <div class="demo-loading-overlay">Loading {system_title || `entries`}…</div>
  {/if}
  {#if error_message}
    <div class="demo-error-message" role="alert">{error_message}</div>
  {/if}
  {#if current_entries}
    <IsobaricTernaryPhaseDiagram
      entries={current_entries}
      bind:temperature
      bind:diagram
      bind:selected_phase
      title="{system_title} · {current_entries.length} entries"
      style="height: 780px"
      on_file_load={({ entries, filename }) => {
        loads.cancel()
        loading = false
        error_message = null
        current_entries = entries
        current_file = filename
        params.file = `` // a dropped user file has no picker entry to name
      }} />
  {/if}
</div>

{#if diagram}
  {const bound = $derived(diagram)}
  {const windows = $derived(selected ? bound.stability_windows[selected.idx] : [])}
  <section>
    <h2 id="bound-state">Bound state</h2>
    <p>
      T = <strong>{format_num(temperature, `.0f`)} K</strong> ·
      {bound.events.length} transitions between {format_num(bound.t_range[0], `.0f`)} and
      {format_num(bound.t_range[1], `.0f`)} K ·
      {bound.stability_windows.filter((list) => list.length > 0).length} phases stable
      somewhere in range · G(T) from {bound.sources.join(` + `)}.
      {#if selected}
        Selected <strong>{selected.label}</strong>
        {#if selected.entry.entry_id}<code>{selected.entry.entry_id}</code>{/if}
        — stable
        {windows
          .map(([lower, upper]) => `${format_num(lower, `.0f`)}–${format_num(upper, `.0f`)} K`)
          .join(`, `) || `nowhere`}{#each selected_events as event, idx (idx)}
          ; {format_num(event.temperature, `.0f`)} K:
          {event.reactions.map((rxn) => format_reaction(bound, rxn)).join(`; `)}
        {/each}.
      {:else}
        Click a phase (triangle, prism rod, map row or reaction formula) to inspect it.
      {/if}
    </p>
  </section>
{/if}

<section>
  <h2 id="how-to-read-it">How to read it</h2>
  <ul class="feature-list">
    <li>
      <strong>Isothermal section</strong>: tie-triangles are the three-phase regions at the
      current temperature; hovering any composition gives its equilibrium assemblage with atom
      fractions (the ternary lever rule). Unstable phases are colored by their energy above
      hull; orange rings mark the phases that change at the next transition on heating. Click a
      composition to pin it across temperatures and views (click again or Escape to unpin).
    </li>
    <li>
      <strong>3D prism</strong>: the same data as a composition–temperature prism. Stable
      phases are vertical rods over their stability windows, tie-lines sweep out the vertical
      sheets that bound the three-phase volumes, and the isothermal cutting plane can be
      dragged up and down (or driven by the slider) to slice the prism at any temperature;
      everything above the plane is ghosted so the slice reads like a cut-away. Hover the plane
      to probe a composition, click it to pin. Orbit with the mouse, toggle with the 2D/3D
      buttons.
    </li>
    <li>
      <strong>Stability map</strong>: one row per phase across temperature. Solid bars are the
      exact stability windows; the color ramp is the energy above hull elsewhere. Drag to scrub
      the temperature, click a formula to select the phase.
    </li>
    <li>
      <strong>Transitions</strong>: every change of hull topology, bisected to 0.5 K, with a
      balanced reaction in the heating direction. ▼ decomposition, ▲ new phase, ⇅ polymorph
      change, ⤭ tie-line flip (four-phase reaction).
    </li>
    <li>
      <strong>Gas atmosphere</strong>: for systems with O, N, H or F the controls pane can
      treat the element as a gas at a chosen partial pressure; lower p(O₂) drives reductions to
      lower temperatures. Keyboard: ←/→ step T, shift+←/→ jump between transitions, space plays
      a heating ramp.
    </li>
    <li>
      <strong>Caveats</strong>: the SISSO descriptor is a ~50 meV/atom estimate for solids and
      ignores melting, solid solutions and configurational entropy; PBE overbinds O₂, which is
      why oxygen-rich phases such as LiO₈ sit on the 0 K hull. Read transition temperatures as
      trends, not measurements.
    </li>
  </ul>
</section>

<style>
  .diagram-container {
    position: relative;
    margin-block: 1em 2em; /* not the shorthand: full-bleed owns margin-left */
    &.loading {
      opacity: 0.7;
    }
  }
  .feature-list li {
    margin: 0.4em 0;
  }
</style>
