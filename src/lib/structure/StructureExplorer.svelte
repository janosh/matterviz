<script lang="ts">
  import type { ChemicalElement, ElementSymbol } from '#lib/element/index.ts'
  import PeriodicTable from '#lib/periodic-table/PeriodicTable.svelte'
  import type { ScatterHandlerEvent } from '#lib/plot/core/types.ts'
  import type { DataSeries } from '#lib/plot/index.ts'
  import ScatterPlot from '#lib/plot/scatter/ScatterPlot.svelte'
  import { toggle_item } from '#lib/utils.ts'
  import type { ComponentProps } from 'svelte'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import type { HTMLAttributes } from 'svelte/elements'
  import { get_element_counts } from './density.ts'
  import type { AnyStructure } from './index.ts'
  import Structure from './Structure.svelte'

  let {
    structures,
    series = [],
    titles,
    selected_idx = $bindable(0),
    show_elements = false,
    active_elements = $bindable([]),
    plot_props = {},
    structure_props = {},
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    // The structures the plot's points stand for
    structures: readonly AnyStructure[]
    // Scatter series with one point per structure: clicking a point shows its structure. A
    // point's `point_ids` entry is its structure's index; without point_ids the points of all
    // series run through `structures` in order. Points with any other id (e.g. a reference
    // curve) select nothing.
    series?: DataSeries[]
    // A title per structure, shown in the viewer's top left corner. HTML, so a formula or
    // defect can be typeset: `v<sub>Al</sub>`
    titles?: readonly string[]
    // Index of the structure shown
    selected_idx?: number
    // Periodic table under the plot, colored by how many structures hold each element. Clicking
    // elements dims the points of structures without them.
    show_elements?: boolean
    // Elements a structure must hold to keep its point from dimming
    active_elements?: ElementSymbol[]
    // Passed on to the scatter plot (the explorer sets the rest itself)
    plot_props?: Omit<
      ComponentProps<typeof ScatterPlot>,
      `series` | `selected_point` | `on_point_click`
    >
    // Passed on to the structure viewer
    structure_props?: Omit<ComponentProps<typeof Structure>, `structure` | `allow_file_drop`>
  } = $props()

  const select = (structure_idx: unknown): void => {
    if (typeof structure_idx === `number` && structure_idx in structures)
      selected_idx = structure_idx
  }

  // Every point with its structure's index as id, which clicks and highlights go by
  const linked_series = $derived.by(() => {
    let n_points = 0
    return series.map((srs) => {
      const start = n_points
      n_points += srs.x.length
      const point_ids =
        srs.point_ids ?? Array.from({ length: srs.x.length }, (_, idx) => start + idx)
      // no line by default: neighboring structures needn't have anything to do with each other
      return { markers: `points` as const, ...srs, point_ids }
    })
  })
  const selected_point = $derived.by(() => {
    for (const [series_idx, { point_ids }] of linked_series.entries()) {
      const point_idx = point_ids.indexOf(selected_idx)
      if (point_idx !== -1) return { series_idx, point_idx }
    }
    return null
  })

  const element_sets = $derived(
    structures.map(
      (structure) => new Set(Object.keys(get_element_counts(structure)) as ElementSymbol[]),
    ),
  )
  const structures_per_element = $derived.by(() => {
    const counts: Partial<Record<ElementSymbol, number>> = {}
    for (const elements of element_sets)
      for (const element of elements) counts[element] = (counts[element] ?? 0) + 1
    return counts
  })
  const matching = $derived(
    active_elements.length
      ? [...structures.keys()].filter((idx) =>
          active_elements.every((element) => element_sets[idx].has(element)),
        )
      : null,
  )

  const toggle_element = ({ symbol }: ChemicalElement): void => {
    if (structures_per_element[symbol]) active_elements = toggle_item(active_elements, symbol)
  }
</script>

<div {...rest} class={[`structure-explorer`, rest.class]}>
  <div class={[`panes`, { 'with-elements': show_elements }]}>
    <div class="pane" style="grid-area: plot">
      <ScatterPlot
        {...plot_props}
        series={linked_series}
        {selected_point}
        highlighted_ids={matching ?? plot_props.highlighted_ids}
        on_point_click={({ point }: ScatterHandlerEvent) =>
          select(linked_series[point.series_idx]?.point_ids[point.point_idx])}
      />
    </div>
    <div class="pane" style="grid-area: structure; position: relative">
      <Structure
        {...structure_props}
        structure={structures[selected_idx]}
        allow_file_drop={false}
      />
      {#if titles?.[selected_idx]}<h4>{@html sanitize_label(titles[selected_idx])}</h4>{/if}
    </div>
    {#if show_elements}
      <div class="elements">
        <p>
          {#if matching}
            {matching.length} of {structures.length} structures contain {active_elements.join(
              ` + `,
            )}
            <button type="button" onclick={() => (active_elements = [])}>Show all</button>
          {:else}
            Structures per element, click to filter
          {/if}
        </p>
        <PeriodicTable
          heatmap_values={structures_per_element}
          active_elements={matching
            ? active_elements
            : [...(element_sets[selected_idx] ?? [])]}
          on_activate={toggle_element}
          tile_props={{ show_name: false }}
          lanth_act_tiles={[]}
        />
      </div>
    {/if}
  </div>
</div>

<style>
  .structure-explorer {
    container-type: inline-size;
  }
  .structure-explorer,
  .pane {
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  }
  /* The viewer spans the height of plot and table; the plot takes what the table leaves */
  .panes {
    display: grid;
    gap: var(--structure-explorer-gap, 1em);
    grid-template: minmax(0, 1fr) / repeat(2, minmax(0, 1fr));
    grid-template-areas: 'plot structure';
    &.with-elements {
      grid-template-rows: minmax(0, 1fr) auto;
      grid-template-areas: 'plot structure' 'elements structure';
    }
    --struct-min-width: 0;
  }
  /* over the viewer's corner, without catching its pointer events */
  .pane h4 {
    position: absolute;
    inset: 0 auto auto 0;
    z-index: 1;
    margin: 0;
    padding: 4pt 8pt;
    pointer-events: none;
  }
  .elements {
    grid-area: elements;
    p {
      margin: 0 0 0.4em;
      text-align: center;
      font-size: 0.9em;
    }
  }
  @container (max-width: 700px) {
    .panes,
    .panes.with-elements {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, 2fr) minmax(0, 3fr) auto;
      grid-template-areas: 'plot' 'structure' 'elements';
    }
  }
</style>
