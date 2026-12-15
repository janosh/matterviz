<script lang="ts">
  import { plural } from '#lib/labels.ts'
  import ChemPotDiagram2D from './ChemPotDiagram2D.svelte'
  import ChemPotDiagram3D from './ChemPotDiagram3D.svelte'
  import ChemPotLegend from './ChemPotLegend.svelte'
  import { entry_elements, get_ternary_combinations } from './compute.ts'
  import type { ChemPotDiagramProps, ChemPotHoverInfo } from './types.ts'
  import { CHEMPOT_DEFAULTS } from './types.ts'
  import type { HTMLAttributes } from 'svelte/elements'

  // Sized like every viewer: by the caller's style or class on the root (rest props), else
  // --chempot-width (100%) and --chempot-height (600px)
  let {
    entries = [],
    config = {},
    temperature = $bindable(),
    hover_info = $bindable(null),
    highlighted_formula = null,
    tooltip,
    export_formats,
    export_filename,
    on_export,
    ...rest
  }: ChemPotDiagramProps & HTMLAttributes<HTMLDivElement> = $props()

  const all_elements = $derived(entry_elements(entries))

  // How many display axes (2 = binary/2D, 3+ = ternary/3D)
  const display_elements = $derived(config.elements?.length ? config.elements : all_elements)
  const n_display = $derived(display_elements.length)

  const projection_mode = $derived(config.projection_mode ?? CHEMPOT_DEFAULTS.projection_mode)
  // For quaternary+ in grid mode, generate all C(n,3) ternary projections
  // Uses display_elements (not all_elements) so config.elements scopes the grid
  const ternary_combos = $derived(
    n_display > 3 && projection_mode === `grid`
      ? get_ternary_combinations(display_elements)
      : [],
  )
  const show_grid = $derived(ternary_combos.length > 0 && ternary_combos.length <= 12)
  // one diagram fills the root; a grid of projections is as tall as its panes
  const projections = $derived(n_display > 3 && show_grid)

  // Per-pane hovers so only the hovered pane shows a tooltip; the grid's hover (latest pane's,
  // else one still pinned) highlights in all. Keyed by projections, so removed panes reset.
  const grid_key = $derived(ternary_combos.map((combo) => combo.join(`|`)).join(`,`))
  let pane_hovers = $derived(grid_key.split(`,`).map((): ChemPotHoverInfo | null => null))
  let last_hovered_pane = $state(0)
  const grid_hover = $derived(
    pane_hovers[last_hovered_pane] ?? pane_hovers.find(Boolean) ?? null,
  )
  const set_pane_hover = (pane_idx: number, info: ChemPotHoverInfo | null): void => {
    pane_hovers = pane_hovers.with(pane_idx, info)
    if (info) last_hovered_pane = pane_idx
    hover_info = grid_hover
  }
</script>

<div {...rest} class={[`chempot-diagram`, { projections }, rest.class]}>
  {#if n_display < 2}
    <div class="chempot-error" role="status">
      <h3>Unsupported Chemical System</h3>
      <p>
        Chemical potential diagrams require at least 2 elements. Found {plural(
          n_display,
          `element`,
        )}:
        {display_elements.join(`, `) || `none`}
      </p>
    </div>
  {:else if !projections}
    {@const Diagram = n_display === 2 ? ChemPotDiagram2D : ChemPotDiagram3D}
    <Diagram
      {entries}
      {config}
      {highlighted_formula}
      {tooltip}
      {export_formats}
      {export_filename}
      {on_export}
      bind:temperature
      bind:hover_info
    />
  {:else}
    <p class="projection-info">
      Showing all {ternary_combos.length} ternary projections of the
      {display_elements.length}-element system ({display_elements.join(`-`)})
    </p>
    <!-- One arity legend for every pane (they share its colours): one per small pane sat on its
    axis labels. Panes default to arity colours; numeric modes keep each pane's own bar. -->
    {#if (config.color_mode ?? `arity`) === `arity`}
      <ChemPotLegend
        color_mode="arity"
        color_bar={null}
        formulas={entries.map(({ composition }) => Object.keys(composition).join(``))}
        style="position: static; justify-content: center; max-width: none; margin-bottom: 0.4em"
      />
    {/if}
    <div class="projection-grid">
      {#each ternary_combos as combo, pane_idx (combo.join(`|`))}
        {@const projection = combo.join(`-`)}
        <div class="projection">
          <h4 class="projection-label">{projection} projection</h4>
          <ChemPotDiagram3D
            {entries}
            config={{ ...config, elements: combo }}
            highlighted_formula={grid_hover?.formula ?? highlighted_formula}
            {tooltip}
            {export_formats}
            export_filename={export_filename && `${export_filename}-${projection}`}
            {on_export}
            bind:temperature
            bind:hover_info={
              () => pane_hovers[pane_idx], (info) => set_pane_hover(pane_idx, info)
            }
          />
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .chempot-diagram {
    width: var(--chempot-width, 100%);
    height: var(--chempot-height, auto);
    /* the height when neither caller nor parent sets one (see Trajectory.svelte) */
    contain: size;
    contain-intrinsic-height: var(--chempot-intrinsic-height, 600px);
    min-height: 0;
    /* its one diagram fills it */
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    > :global(*) {
      --chempot-width: 100%;
      --chempot-height: 100%;
    }
  }
  /* as tall as its panes; in a box the caller sized, they scroll */
  .chempot-diagram.projections {
    display: block;
    contain: none;
    overflow: auto;
  }
  .projection {
    min-width: 0;
    --chempot-width: 100%;
    --chempot-height: var(--chempot-pane-height, 290px);
  }
  .projection-info {
    margin: 0 0 0.5em;
    font-size: 0.9em;
    color: var(--text-color-secondary, #666);
  }
  .projection-grid {
    display: grid;
    /* two 280px sub-diagrams per row when the component's own width allows (a 500px diagram
       inside a desktop layout stacks), never more: each track is at least half the row */
    grid-template-columns: repeat(auto-fit, minmax(max(min(280px, 100%), 50% - 0.2em), 1fr));
    gap: 0.4em;
  }
  .projection-grid :global(.arity-legend) {
    display: none;
  }
  .projection-label {
    margin: 0 0 0.3em;
    font-size: 0.85em;
    font-weight: 400;
    text-align: center;
  }
  .chempot-error {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    height: 100%;
    padding: 2em;
    text-align: center;
    color: var(--text-color, #666);
    border: 1px solid var(--border-color, #ccc);
    border-radius: var(--border-radius, 3pt);
    background: var(--bg-color, transparent);
  }
  .chempot-error h3 {
    margin: 0 0 1em;
  }
  .chempot-error p {
    margin: 0;
  }
</style>
