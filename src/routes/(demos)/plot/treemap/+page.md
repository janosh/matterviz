# Treemap

`Treemap` renders the same node trees, builders, and value semantics as [Sunburst](/plot/sunburst) as squarified rectangles.

<div class="bleed-1400 demo-pairs" style="--pair-rows: 4">
<section>

## Basic Treemap

Leaves carry `value`; cell areas are proportional to it and parents sum their leaves by default. Set `sort="none"` to preserve input order. Click a cell to zoom into it; the breadcrumb pathbar, <kbd>Escape</kbd> (one level) or a double-click on empty background (back to the root) zoom out, and arrow keys move focus between siblings (left/right), children (down) and parents (up).

```svelte example
<script lang="ts">
  import { Treemap, type TreemapNode } from 'matterviz'

  const data: TreemapNode[] = [
    {
      label: `Renewable`,
      children: [
        {
          label: `Solar`,
          children: [
            { label: `PV`, value: 24 },
            { label: `CSP`, value: 4 },
          ],
        },
        { label: `Wind`, value: 30 },
        { label: `Hydro`, value: 17 },
      ],
    },
    {
      label: `Fossil`,
      children: [
        { label: `Coal`, value: 22 },
        { label: `Gas`, value: 28 },
      ],
    },
    { label: `Nuclear`, value: 18 },
  ]
</script>

<Treemap {data} style="height: 420px" />
```

</section>
<section>

## Pattern fills

Any node can carry a `pattern` to hatch or texture its cell on top of its color, e.g. to flag estimated, predicted or otherwise special entries. Patterns are per node and not inherited by children. Pass a shape name (`diagonal`, `dots`, `cross`, `waves`, `bricks`, `hexagons`, …), a plotly-style shorthand (`/`, `\`, `x`, `-`, `|`, `+`, `.`, `o`) or a full options object with `size`, `solidity`, `angle`, `dash` (`solid`, `dashed` or `dotted`), `fg`/`bg` colors and `mode: 'replace'` to draw the texture in the node's color on a transparent background. The legend swatch picks up the same pattern.

```svelte example
<script lang="ts">
  import { Treemap, type TreemapNode } from 'matterviz'

  const data: TreemapNode[] = [
    {
      label: `Measured`,
      children: [
        { label: `XRD`, value: 24 },
        { label: `Neutron`, value: 9 },
        { label: `Estimated`, value: 12, pattern: `/` },
      ],
    },
    {
      label: `Simulated`,
      pattern: { shape: `dots`, size: 7, solidity: 0.15 },
      children: [
        { label: `Relaxed`, value: 28, pattern: `x` },
        { label: `Unrelaxed`, value: 11, pattern: { shape: `diagonal`, dash: `dashed` } },
        { label: `Extrapolated`, value: 6, pattern: { shape: `waves`, mode: `replace` } },
      ],
    },
    { label: `Literature`, value: 18, pattern: { shape: `hexagons`, size: 12, fg: `white` } },
  ]
</script>

<Treemap {data} style="height: 420px" />
```

</section>
</div>

## Title, gaps and label text

`title` draws a line of text above the cells (or pass a config with `subtitle`, `align` and `font`). `top_level_gap` (4 px by default) separates the top-level cells of the current view, `padding_inner` the cells below them. `label_text="label+value+percent"` shows each node's value and share of the total.

## Multiline labels and fitting

The default `label_fit="shrink"` compares a single line with a version wrapped at spaces, underscores or hyphens. It uses the larger font that fits, down to `label_min_font_size` (6 px by default). If no complete label fits, hover or zoom in to read the name. Use `"hide"` to require full size or `"clip"` to keep full size and clip overflow.

Parent headers use `parent_label_font_size` (14 px) as their ceiling. Leaf labels use `label_max_font_size` or `--treemap-font-size` (11 px). With `label_align="top-left"`, labels grow with their cell up to the ceiling. Use `label_formatter` to supply your own line breaks and styles while preserving hover, focus, click, zoom and tooltips. Each line's `font_scale` multiplies the fitted base size.

```svelte example
<script lang="ts">
  import { Treemap, sunburst_from_paths } from 'matterviz'

  const data = sunburst_from_paths([
    { path: [`src`, `App.svelte`], value: 320 },
    { path: [`src`, `plot`, `Treemap.svelte`], value: 180 },
    { path: [`src`, `plot`, `labels.ts`], value: 70 },
    { path: [`README.md`], value: 90 },
  ])
</script>

<Treemap
  {data}
  padding_top={30}
  label_min_font_size={3}
  label_max_font_size={28}
  label_formatter={(arc) => [
    {
      text: arc.label_path.slice(0, -1).join(`/`) || `.`,
      font_scale: 0.58,
      font_weight: 300,
      opacity: 0.72,
    },
    { text: arc.label ?? `${arc.id}`, font_weight: 650 },
  ]}
  style="height: 420px" />
```

<div class="bleed-1400 demo-pairs" style="--pair-rows: 4">
<section>

## Chemical system treemap

`chem_sys_sunburst_data` builds the arity &rarr; chemical-system hierarchy from formulas and/or chemical systems (one entry per occurrence). It shares its data builder with the sunburst version, and the Python package's `mv.chem_sys_hierarchy` draws with it. Entries are normalized to alphabetical element order, so `Li2O`, `LiO` and `O-Li` all count toward `Li-O`. Zoom into an arity group to compare its systems at full size.

```svelte example
<script lang="ts">
  import { chem_sys_sunburst_data, Treemap } from 'matterviz'

  // synthetic dataset: [formula or chemical system, occurrence count]
  const distribution: [string, number][] = [
    [`Si`, 18],
    [`Fe`, 12],
    [`C`, 8], // unary
    [`Fe2O3`, 45],
    [`Li2O`, 30],
    [`GaN`, 25],
    [`Mo-S`, 20],
    [`Bi-Te`, 14], // binary
    [`LiCoO2`, 32],
    [`BaTiO3`, 28],
    [`MgAl2O4`, 22],
    [`Li-Mn-O`, 16],
    [`CsPbBr3`, 12], // ternary
    [`LiFePO4`, 38],
    [`Cu2ZnSnS4`, 9], // quaternary
  ]
  const entries = distribution.flatMap(([sys, count]) => Array(count).fill(sys))
</script>

<Treemap
  data={chem_sys_sunburst_data(entries)}
  label_text="label+value"
  style="height: 500px" />
```

</section>
<section>

## Spacegroup treemap

`spacegroup_sunburst_data` builds the crystal-system &rarr; spacegroup hierarchy from spacegroup numbers or Hermann-Mauguin symbols (one entry per structure). Real spacegroup distributions have long tails. `min_fraction` groups every spacegroup below that share of the current view's total into one "Other" cell per crystal system (zoom into a crystal system, or click its "Other" cell, and the threshold re-measures against it, dissolving the bucket); `max_children={n}` instead keeps the largest n per parent, which is what guarantees a populated level however the values are spread. See [the sunburst docs](/plot/sunburst#spacegroup-sunburst) for how the two interact. Header strips label each crystal system, so no legend is needed.

```svelte example
<script lang="ts">
  import { spacegroup_sunburst_data, Treemap } from 'matterviz'
  import type { Vec2 } from 'matterviz/math'

  let min_fraction = $state(0.02)

  // synthetic MP-like spacegroup distribution: [spacegroup, structure count]
  const distribution: Vec2[] = [
    [225, 380], // Fm-3m
    [221, 160], // Pm-3m
    [227, 140], // Fd-3m
    [194, 200], // P6₃/mmc
    [191, 90], // P6/mmm
    [166, 170], // R-3m
    [139, 190], // I4/mmm
    [123, 80], // P4/mmm
    [62, 240], // Pnma
    [63, 110], // Cmcm
    [12, 150], // C2/m
    [14, 130], // P2₁/c
    [2, 95], // P-1
    [1, 25], // P1
    // long tail of rare spacegroups
    [19, 18],
    [33, 15],
    [61, 12],
    [88, 10],
    [122, 9],
    [148, 14],
    [161, 8],
    [176, 11],
    [198, 7],
    [205, 13],
    [215, 6],
    [230, 9],
  ]
  const spacegroups = distribution.flatMap(([spg, count]) => Array(count).fill(spg))
</script>

<label style="display: block; margin-block: 0 1em">
  Group spacegroups below
  <select bind:value={min_fraction}>
    <option value={0}>0% (show all)</option>
    <option value={0.01}>1%</option>
    <option value={0.02}>2%</option>
    <option value={0.04}>4%</option>
  </select>
  of all structures into 'Other'
</label>

<Treemap
  data={spacegroup_sunburst_data(spacegroups)}
  {min_fraction}
  label_text="label+percent"
  style="height: 500px" />
```

</section>
</div>

## Compare coverage

Area shows source lines in this example. Green means a gain in test coverage and red a loss. A move from 70% to 80% adds 10 percentage points (pp). Set `baseline_key` to compare two rates. Only files with measurable counts in both runs contribute. Each run sums its own counts before division, including in groups folded into “Other”. Hover or focus a cell for the counts.

Treemap and Sunburst CSV and JSON downloads include the raw `metric` (0–1 for coverage), counts and units when available, and `baseline` and `change_pp` for comparisons. Missing measurements export as empty CSV cells or JSON `null`. In Python, `pkg_hierarchy` lists files missing coverage in the chart controls even when `size_by="missed"` gives them zero area. Pass `color_values.gaps` to supply your own lists of paths grouped by reason.

```svelte example
<script lang="ts">
  import { Treemap } from 'matterviz'

  const data = [
    {
      label: `io`,
      children: [
        {
          label: `read_crystal_structure_file`,
          value: 300,
          metadata: { base: [70, 100], now: [96, 120] },
        },
        { label: `write_structure`, value: 200, metadata: { base: [45, 50], now: [40, 50] } },
      ],
    },
    { label: `configuration`, value: 80, metadata: { base: [17, 20], now: [18, 20] } },
  ]
</script>

<Treemap
  id="coverage-change"
  {data}
  color_values={{
    key: `now`,
    baseline_key: `base`,
    format: `+.2f`,
    ratio: { unit: `statements`, items: `files` },
  }}
  color_scale={{ scheme: `interpolateRdYlGn`, symmetric: true }}
  color_bar={{ title: `Coverage change (pp)` }}
  metric_labels="auto"
  value_labels="auto"
  value_unit="LOC"
  label_max_font_size={20}
  style="height: 280px; max-width: 720px" />
```

## Metric coloring and deep zoom

Use `color_values={{ key: 'energy' }}` to color cells by `metadata.energy`. Set `format` for tooltip numbers and `missing_color` for cells without a measurement. You can also pass a function to compute the value. For deep trees, `max_depth` limits how many levels appear below the current root. Click a group to reveal its children.

For rates, store `[numerator, denominator]` pairs on leaves, such as `metadata: { coverage: [8, 10] }`. With `color_values={{ key: 'coverage', format: '.2%', ratio: { unit: 'statements', items: 'files' } }}`, branches and “Other” sum the two counts separately before dividing. Hatching marks partially measured groups. The tooltip shows the counts and how many files contributed. For comparisons with `baseline_key`, use numeric formats such as `'+.2f'` for labels and ticks because the values are already in percentage points.

Use `metric_labels="auto"` for the color metric (such as coverage) and `value_labels={2} value_unit="LOC"` for the area value (such as lines of code) below the name. Each mode accepts `"never"` (default), `"auto"` (spare space only), `"always"` (shrink to fit), or a positive integer limiting details to that many levels from the original root. Level 1 is the first visible level before zooming. The percentage in `label_text="label+percent"` measures the cell's share of the total area.

```svelte example
<script lang="ts">
  import { Treemap, type TreemapNode, sunburst_from_paths } from 'matterviz'

  let zoom_root_id = $state<string | number | null>(null)

  // [crystal system, structure prototype, compound, count, energy above hull (eV/atom)]
  const compounds: [string, string, string, number, number][] = [
    [`cubic`, `rock salt`, `NaCl`, 65, 0],
    [`cubic`, `rock salt`, `MgO`, 48, 0],
    [`cubic`, `rock salt`, `FeO`, 35, 0.021],
    [`cubic`, `perovskite`, `SrTiO₃`, 42, 0],
    [`cubic`, `perovskite`, `BaTiO₃`, 35, 0.004],
    [`cubic`, `perovskite`, `MgSiO₃`, 12, 0.062],
    [`cubic`, `spinel`, `MgAl₂O₄`, 38, 0],
    [`cubic`, `spinel`, `LiMn₂O₄`, 21, 0.011],
    [`hexagonal`, `wurtzite`, `ZnO`, 29, 0.034],
    [`hexagonal`, `wurtzite`, `GaN`, 33, 0],
    [`orthorhombic`, `olivine`, `LiFePO₄`, 26, 0.008],
    [`orthorhombic`, `olivine`, `Mg₂SiO₄`, 14, 0.045],
  ]
  const data = sunburst_from_paths(
    compounds.map(([system, prototype, compound, count, e_above_hull]) => ({
      path: [system, prototype, compound],
      value: count,
      metadata: { e_above_hull },
    })),
  )
  // Only compound leaves carry e_above_hull, but max_depth=2 hides them at root
  // zoom - attach the count-weighted mean to branch nodes so prototype/system
  // cells are metric-colored at every zoom level.
  const attach_mean_e_hull = (node: TreemapNode): [number, number] => {
    if (!node.children?.length) {
      const e_hull = (node.metadata?.e_above_hull as number) ?? 0
      return [e_hull * (node.value ?? 0), node.value ?? 0]
    }
    let [sum, weight] = [0, 0]
    for (const child of node.children) {
      const [child_sum, child_weight] = attach_mean_e_hull(child)
      sum += child_sum
      weight += child_weight
    }
    node.metadata = { e_above_hull: weight > 0 ? sum / weight : 0 }
    return [sum, weight]
  }
  data.forEach(attach_mean_e_hull)
</script>

<div style="display: flex; gap: 1em; align-items: center; margin-block: 0 1em">
  {#if zoom_root_id !== null}
    <button onclick={() => (zoom_root_id = null)}>Reset zoom</button>
  {/if}
  <span>current root: <code>{zoom_root_id ?? `all`}</code></span>
</div>

<Treemap
  {data}
  bind:zoom_root_id
  max_depth={2}
  color_values={{ key: `e_above_hull` }}
  color_bar={{ title: `E<sub>above hull</sub> (eV/atom)` }}
  style="height: 500px">
  {#snippet tooltip(info)}
    <strong>{info.label_path.join(` › `)}</strong>: {info.value} entries
    {#if info.depth > 1}({(info.parent_fraction * 100).toFixed(0)}% of parent){/if}
  {/snippet}
</Treemap>
```
