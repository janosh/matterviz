<script lang="ts">
  import LazyMount from 'svelte-widgets/LazyMount.svelte'
  import { type ChemicalElement, type ElementSymbol, element_data, PeriodicTable } from '#lib'
  import { array_max, array_min, type Vec2 } from '#lib/math.ts'
  import { TableInset, type TilePlotData } from '#lib/periodic-table/index.ts'
  import type { TileBadge } from '#lib/element/index.ts'
  import { ColorBar } from '#lib/plot/index.ts'
  import MultiValueHeatmapDemo from '#site/MultiValueHeatmapDemo.svelte'
  import { open_element_page } from '#site/state.svelte.ts'

  // Quadrant heatmap: one color bar per quadrant, ranged over the elements that have a value.
  // Unknown values are NaN, which the table draws as a missing (gray) segment rather than
  // coloring them like a real 0.
  const four_fold_quadrants = [
    [`Atomic Radius (Å)`, (element: ChemicalElement) => element.atomic_radius ?? NaN],
    [
      `Electronegativity × 100`,
      (element: ChemicalElement) => (element.electronegativity ?? NaN) * 100,
    ],
    [`Covalent Radius (Å)`, (element: ChemicalElement) => element.covalent_radius ?? NaN],
    [
      `|Electron Affinity| (kJ/mol)`,
      (element: ChemicalElement) => Math.abs(element.electron_affinity ?? NaN),
    ],
  ] as const
  const four_fold_data = element_data.map((element) =>
    four_fold_quadrants.map(([, value_of]) => value_of(element)),
  )
  const four_fold_ranges = four_fold_quadrants.map(([title], quadrant_idx): [string, Vec2] => {
    const values = four_fold_data
      .map((quadrants) => quadrants[quadrant_idx])
      .filter(Number.isFinite)
    return [title, [array_min(values), array_max(values)]]
  })

  let window_width: number = $state(0)

  // Tile plots: a histogram per element of noisy samples around its electronegativity
  // (deterministic LCG noise so the page renders the same every time), and a line per element
  // of its successive ionization energies on a log scale, colored by energy. Elements list
  // up to 101 ionizations (Lr), so x is the fraction of listed ionizations to span every tile;
  // H's single one is drawn as a dot, and Mt onward have none.
  let seed = 1
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 1.2
  const hist_tile_plots = Object.fromEntries(
    element_data
      .filter(({ electronegativity }) => electronegativity)
      .map(({ symbol, electronegativity }) => [
        symbol,
        {
          values: Array.from(
            { length: 300 },
            () => (electronegativity ?? 0) + noise() + noise(),
          ),
        },
      ]),
  )
  const line_tile_plots = Object.fromEntries(
    element_data
      .filter(({ ionization_energies }) => ionization_energies.length > 0)
      .map(({ symbol, ionization_energies }) => [
        symbol,
        {
          x: ionization_energies.map(
            (_, idx) => idx / Math.max(1, ionization_energies.length - 1),
          ),
          y: ionization_energies.map(Math.log10),
          color_values: ionization_energies.map(Math.log10),
        },
      ]),
  )

  // Model errors: three made-up models' melting point predictions (deterministic noise),
  // signed errors as split tiles on a symmetric diverging scale and as dumbbells from the
  // experimental value. Actinides get no predictions, so their placeholder tile reads missing.
  const model_names = [`Model A`, `Model B`, `Model C`] as const
  const model_colors = [`#e6550d`, `#3182bd`, `#31a354`]
  let err_seed = 7
  const err_noise = () => (err_seed = (err_seed * 16807) % 2147483647) / 2147483647 - 0.5
  const model_preds = element_data
    .filter(({ melting_point, category }) => melting_point && category !== `actinide`)
    .map(({ symbol, melting_point }) => {
      const t_exp = melting_point ?? 0
      // model idx: growing spread and bias, so the models differ visibly
      const preds = model_names.map(
        (_, idx) =>
          t_exp * (1 + 0.1 * idx * err_noise()) +
          150 * (idx + 1) * err_noise() +
          40 * (idx - 1),
      )
      return { symbol, t_exp, preds }
    })
  const model_errors = Object.fromEntries(
    model_preds.map(({ symbol, t_exp, preds }) => [
      symbol,
      preds.map((pred) => Math.round(pred - t_exp)),
    ]),
  )
  const model_dumbbells: Partial<Record<ElementSymbol, TilePlotData>> = Object.fromEntries(
    model_preds.map(({ symbol, t_exp, preds }) => [symbol, { anchor: t_exp, values: preds }]),
  )
  const melting_badges: Partial<Record<ElementSymbol, TileBadge>> = {
    He: { text: `P`, title: `no solid at 1 atm: melting point under pressure` },
    C: { text: `S`, title: `sublimes at 1 atm: no 1 atm melting point` },
    As: { text: `TP`, title: `triple point, not 1 atm`, color: `#7b3294` },
  }

  // Missing color demo periodic table
  let missing_color: string = $state(`#666666`)
  let missing_use_category: boolean = $state(false)
  let missing_label: string = $state(``)
  let missing_opacity: number = $state(1)

  let missing_config = $derived({
    color: missing_use_category ? `element-category` : missing_color,
    label: missing_label || undefined,
    // dim missing tiles via the `style` escape hatch (opacity fades the whole tile)
    style: missing_opacity < 1 ? `opacity: ${missing_opacity}` : undefined,
  })
  // only every 3rd element gets an atomic mass so the rest demo the missing fallback
  // (null = missing, distinct from a real 0)
  const missing_heatmap_values = element_data.map((element, idx) =>
    idx % 3 === 0 ? element.atomic_mass : null,
  )

  // One heatmap per property, for the auto color bar and 2×2 grids
  type Property = `atomic_mass` | `density` | `melting_point` | `boiling_point`
  const heatmap = (property: Property) => element_data.map((element) => element[property] || 0)
  const auto_color_bar_tables = [
    [`Atomic Mass`, `atomic_mass`, `interpolatePlasma`],
    [`Density`, `density`, `interpolateCividis`],
    [`Boiling Point`, `boiling_point`, `interpolateTurbo`],
  ] as const
  const grid_tables = [
    [`Atomic Mass`, `atomic_mass`, `interpolateBlues`],
    [`Density`, `density`, `interpolateReds`],
    [`Melting Point`, `melting_point`, `interpolateOranges`],
    [`Boiling Point`, `boiling_point`, `interpolateGreens`],
  ] as const

  // Active elements border demo
  let active_elements: ElementSymbol[] = $state([`H`, `C`, `N`, `O`, `Fe`, `Cu`, `Au`, `Ag`])
  let active_tile_border = $state({ width: `2px`, style: `solid`, color: `#ff0000` })
</script>

<svelte:window bind:innerWidth={window_width} />

<h1 id="periodic-table">Periodic Table</h1>

<LazyMount
  label="Periodic table"
  load={() => import('#site/PeriodicTableDemo.svelte')}
  props={{}} />

<MultiValueHeatmapDemo />

<h2 id="4-fold-split">4-fold Split</h2>
<p>
  Each element shows four values as quadrants: <strong>top-left = atomic radius</strong>,
  <strong>top-right = electronegativity * 100</strong>,
  <strong>bottom-left = covalent radius</strong>,
  <strong>bottom-right = |electron affinity|</strong>.
</p>
<LazyMount label="4-fold Split" height="400px">
  <PeriodicTable
    tile_props={{ show_name: false, show_number: false }}
    heatmap_values={four_fold_data}
    color_scale="interpolateViridis"
    split_layout="quadrant"
    on_activate={open_element_page}>
    {#snippet inset()}
      <!-- two bars a row sharing the inset's width, in a font scaling with the table (cqw)
           so the four fit the three rows it spans -->
      <TableInset
        style="grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.2em 2em; padding: 0 1em 0.6em; align-content: center; --cbar-font-size: min(3cqw, 9pt)">
        {#each four_fold_ranges as [title, range] (title)}
          <ColorBar
            {title}
            color_scale={{ scheme: `interpolateViridis`, value_range: range }}
            orientation="horizontal"
            bar_style="height: 10px"
            tick_labels={3}
            title_side="top" />
        {/each}
      </TableInset>
    {/snippet}
  </PeriodicTable>
</LazyMount>

<h2 id="missing-color-demo">Missing Color Demo</h2>
<p>
  The <code>missing</code> prop (<code>{`{ color, label, style }`}</code>) styles tiles with no
  heatmap value. <code>color</code> takes any CSS color or
  <code>'element-category'</code> (default: category colors for a plain table, gray for a
  heatmap); <code>label</code> and <code>style</code> further decorate missing tiles (e.g.
  <code>style="opacity: 0.4"</code> to dim them). Note <code>0</code> is a real value mapped
  through the color scale. Only absent / <code>null</code> entries count as missing.
</p>

{#snippet missing_controls()}
  <label>
    <input type="checkbox" bind:checked={missing_use_category} />
    Category colors
  </label>

  <label>
    Missing color:
    <input type="color" bind:value={missing_color} disabled={missing_use_category} />
  </label>

  <label>
    Missing label:
    <input type="text" placeholder="e.g. N/A" bind:value={missing_label} style="width: 5em" />
  </label>

  <label>
    Missing opacity: {missing_opacity}
    <input
      type="range"
      min="0.1"
      max="1"
      step="0.1"
      bind:value={missing_opacity}
      style="width: 4em" />
  </label>
{/snippet}
<LazyMount label="Missing Color Demo">
  <!-- on phones the table's inset is too small for them -->
  {const in_table = $derived(window_width > 640)}
  {#if !in_table}
    <div class="demo-controls">{@render missing_controls()}</div>
  {/if}
  <PeriodicTable
    tile_props={{ show_name: window_width > 800 }}
    heatmap_values={missing_heatmap_values}
    missing={missing_config}
    links="name"
    style="margin: 1em auto; max-width: 1000px">
    {#snippet inset()}
      <!-- 2x2 in a font scaling with the table (cqw), so the controls fit the three rows the
           inset spans instead of wrapping into the tiles -->
      {#if in_table}
        <TableInset
          style="grid-template-columns: repeat(2, max-content); gap: 0.4em 1em; place-content: center; align-items: center; font-size: min(1.9cqw, 1em)">
          {@render missing_controls()}
        </TableInset>
      {/if}
    {/snippet}
  </PeriodicTable>
</LazyMount>

<h2 id="active-elements-border-styling">Active Elements Border Styling</h2>
<p>
  Customize active element borders with CSS custom property
  <code>--elem-tile-active-border</code>.
</p>

<LazyMount label="Active Elements Border Styling">
  <PeriodicTable
    tile_props={{ show_name: window_width > 800 }}
    {active_elements}
    style={`--elem-tile-active-border: ${active_tile_border.width} ${active_tile_border.style} ${active_tile_border.color}`}
    on_activate={open_element_page}>
    {#snippet inset()}
      <TableInset
        style="display: flex; gap: 1em; place-content: center; flex-wrap: wrap; align-items: center">
        <select bind:value={active_tile_border.width}>
          <option>1px</option>
          <option>2px</option>
          <option>3px</option>
        </select>
        <select bind:value={active_tile_border.style}>
          <option>solid</option>
          <option>dashed</option>
          <option>dotted</option>
        </select>
        <input type="color" bind:value={active_tile_border.color} style="height: 1.5em" />
        <code style="padding: 4px 8px; border-radius: 4px">
          {active_tile_border.width}
          {active_tile_border.style}
          {active_tile_border.color}
        </code>
      </TableInset>
    {/snippet}
  </PeriodicTable>
</LazyMount>

<h2 id="auto-scaling-color-bar">Auto-Scaling Color Bar</h2>
<p>
  Unless <code>color_bar</code> is <code>null</code> or a custom inset is provided, the
  periodic table automatically displays a color bar that scales with the table size. The color
  bar font and bar width adapt to container width using container queries.
</p>

<!-- the color bar names each table, so no heading above it -->
<div class="table-grid bleed-1400">
  {#each auto_color_bar_tables as [title, property, color_scale] (title)}
    <LazyMount label="{title} with auto color bar" height="220px">
      <PeriodicTable
        tile_props={{ show_name: false, show_number: false, show_symbol: false }}
        heatmap_values={heatmap(property)}
        {color_scale}
        color_bar={{ title }}
        gap="1px"
        style="--ptable-inner-transition-offset: 0.3" />
    </LazyMount>
  {/each}
</div>

<h2 id="tile-plots">Tile Plots</h2>

<p>
  <code>tile_plots</code> draws a mini histogram (<code>{`{ values }`}</code>) or scatter/line
  plot (<code>{`{ x, y }`}</code>) inside each element's tile. Histograms fill the tile behind
  its labels, other plots sit below them. All tiles share their axes, so tiles compare at a
  glance; <code>tile_plot_config</code> sets bins, mode, color and fixed ranges.
</p>

<div style="display: grid; gap: 3em">
  <LazyMount label="Electronegativity sample histograms" height="500px">
    <PeriodicTable
      tile_plots={hist_tile_plots}
      tile_plot_config={{ bins: 16, color_scale: `interpolateViridis` }}
      color_bar={{ title: `Electronegativity (Pauling)` }} />
  </LazyMount>
  <LazyMount label="Log ionization energies" height="500px">
    <PeriodicTable
      tile_plots={line_tile_plots}
      tile_plot_config={{ mode: `line`, color_scale: `interpolateWarm` }}
      color_bar={{ title: `log₁₀ IE (eV)` }} />
  </LazyMount>
</div>

<h2 id="model-errors">Model Errors: Diverging Scale, Split Legend, Badges, Dumbbells</h2>

<p>
  Signed melting point errors (model − experiment, K) of three made-up models.
  <code>{`color_scale: { symmetric: true }`}</code> centers the diverging palette on 0 with
  equal reach both ways and <code>palette_range: [1, 0]</code> flips RdBu so overestimates are
  red. <code>split_labels</code> name the tile segments in a legend and
  <code>tile_badges</code> flag values with a caveat (hover them).
</p>

<LazyMount label="Model errors heatmap" height="500px">
  <PeriodicTable
    tile_props={{ show_name: false, split_lines: true }}
    heatmap_values={model_errors}
    split_labels={model_names}
    split_layout="horizontal"
    color_scale={{ scheme: `interpolateRdBu`, symmetric: true, palette_range: [1, 0] }}
    color_bar={{ title: `T<sub>m</sub> error (K)` }}
    tile_badges={melting_badges} />
</LazyMount>

<p>
  Dumbbell tile plots (<code>{`{ anchor, values }`}</code>) draw the experimental melting point
  as a tick and each model's prediction as a dot, one lane per model.
  <code>relative: true</code> plots prediction − experiment on one shared ±300 K axis; errors
  past <code>x_range</code> end in a chevron at the tile edge. Hover a tile for its values.
</p>

<LazyMount label="Model prediction dumbbells" height="500px">
  <PeriodicTable
    tile_plots={model_dumbbells}
    tile_plot_config={{ relative: true, x_range: [-300, 300], lane_colors: model_colors }}
    split_labels={model_names}
    tile_badges={melting_badges} />
</LazyMount>

<h2 id="2-2-grid-layout">2×2 Grid Layout</h2>

<div class="table-grid two-by-two bleed-1400">
  {#each grid_tables as [title, property, color_scale] (title)}
    <LazyMount label="{title} in 2×2 grid" height="220px">
      <PeriodicTable
        tile_props={{ show_name: false, show_number: false }}
        heatmap_values={heatmap(property)}
        {color_scale}
        color_bar={null}>
        {#snippet inset()}
          <TableInset style="display: grid; place-content: center">
            <h3 style="margin: 0">{title}</h3>
          </TableInset>
        {/snippet}
      </PeriodicTable>
    </LazyMount>
  {/each}
</div>

<style>
  /* tables at least 300px wide, as many per row as the page margins allow */
  .table-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
    gap: 2em;
    /* stays a 2×2 square at any width the page margins allow, one column on phones */
    &.two-by-two {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      @media (max-width: 700px) {
        grid-template-columns: 1fr;
      }
    }
  }
</style>
