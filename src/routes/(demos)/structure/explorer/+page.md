# StructureExplorer

A plot of many structures beside a viewer of one: click a point to see its structure. `show_elements` adds a periodic table that counts structures per element and dims the points of structures without the elements you click.

```svelte example
<script lang="ts">
  import { get_density, type ElementSymbol, StructureExplorer } from 'matterviz'
  import { structures } from '#site/structures.ts'

  let selected_idx = $state(0)
  let active_elements = $state<ElementSymbol[]>([])

  const series = [
    {
      x: structures.map(({ lattice, sites }) => lattice.volume / sites.length),
      y: structures.map(get_density),
      metadata: structures.map(({ id }) => ({ id })),
    },
  ]
</script>

<StructureExplorer
  {structures}
  {series}
  bind:selected_idx
  bind:active_elements
  show_elements
  plot_props={{
    x_axis: { label: `Volume per atom (Å³)` },
    y_axis: { label: `Density (g/cm³)` },
  }}
/>
<p>Selected: {structures[selected_idx].id}</p>
```

## Any other figure

The `plot` snippet replaces the scatter plot. From the figure's click handler, call the function it gets with a structure's index. Its second argument lists the structures that hold the clicked elements.

```svelte example
<script lang="ts">
  import { BarPlot, StructureExplorer } from 'matterviz'
  import { structures } from '#site/structures.ts'

  const shown = structures.slice(0, 12)
  const series = [{ x: shown.map((_, idx) => idx), y: shown.map(({ sites }) => sites.length) }]
</script>

<StructureExplorer structures={shown}>
  {#snippet plot(select)}
    <BarPlot
      {series}
      x_axis={{ label: `Structure` }}
      y_axis={{ label: `Sites` }}
      on_bar_click={({ bar_idx }) => select(bar_idx)}
    />
  {/snippet}
</StructureExplorer>
```
