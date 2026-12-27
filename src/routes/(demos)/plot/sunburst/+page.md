# Sunburst

`Sunburst` renders partition rings from nested node trees.

<div class="bleed-1400 demo-pairs" style="--pair-rows: 4">
<section>

## Basic Sunburst

Leaves carry `value`; branch angles sum their leaves by default. Top-level categories receive default colors unless set explicitly.

```svelte example
<script lang="ts">
  import { Sunburst, type SunburstNode } from 'matterviz'

  const data: SunburstNode[] = [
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

<Sunburst {data} style="height: 420px" />
```

</section>
<section>

## Pattern fills

Nodes accept a `pattern` (shape name, plotly-style shorthand like `/`, `x`, `.`, or a `PatternOptions` object) that hatches the arc over its color. Patterns apply per node without inheriting, so a hatched branch can hold plain children and vice versa. Here estimated and simulated entries are marked so the eye can separate them from measured ones at any zoom level; the legend swatches repeat the texture.

```svelte example
<script lang="ts">
  import { Sunburst, type SunburstNode } from 'matterviz'

  const data: SunburstNode[] = [
    {
      label: `Oxides`,
      children: [
        { label: `Measured`, value: 32 },
        { label: `Estimated`, value: 14, pattern: `/` },
        { label: `Simulated`, value: 21, pattern: { shape: `dots`, size: 6 } },
      ],
    },
    {
      label: `Sulfides`,
      pattern: { shape: `cross-diagonal`, solidity: 0.15 },
      children: [
        { label: `Measured`, value: 18 },
        {
          label: `Estimated`,
          value: 9,
          pattern: { shape: `diagonal`, dash: `dotted`, size: 6 },
        },
      ],
    },
    { label: `Halides`, value: 16, pattern: { shape: `zigzag`, mode: `replace`, size: 10 } },
  ]
</script>

<Sunburst {data} style="height: 420px" />
```

</section>
</div>

## Crystal-structure taxonomy (5 levels)

`sunburst_from_paths` builds deep trees from path rows. Bind `zoom_root_id` to track drill-down state and use `max_depth` to limit rings below it. Arrow keys move focus between siblings (left/right), children (down) and parents (up); the breadcrumb trail and <kbd>Escape</kbd> zoom back out.

```svelte example
<script lang="ts">
  import { CRYSTAL_SYSTEM_COLORS, Sunburst, sunburst_from_paths } from 'matterviz'

  let zoom_root_id = $state<string | number | null>(null)
  let max_depth = $state(0)

  // [crystal system, point group, space group, structure prototype, compound, count]
  const compounds: [string, string, string, string, string, number][] = [
    [`cubic`, `m-3m`, `Fm-3m`, `rock salt`, `NaCl`, 65],
    [`cubic`, `m-3m`, `Fm-3m`, `rock salt`, `MgO`, 48],
    [`cubic`, `m-3m`, `Fm-3m`, `rock salt`, `TiC`, 35],
    [`cubic`, `m-3m`, `Fm-3m`, `fluorite`, `CaF₂`, 32],
    [`cubic`, `m-3m`, `Fm-3m`, `fluorite`, `UO₂`, 24],
    [`cubic`, `m-3m`, `Fm-3m`, `fluorite`, `CeO₂`, 18],
    [`cubic`, `m-3m`, `Fm-3m`, `full Heusler`, `Cu₂MnAl`, 22],
    [`cubic`, `m-3m`, `Fm-3m`, `full Heusler`, `Co₂MnSi`, 19],
    [`cubic`, `m-3m`, `Pm-3m`, `perovskite`, `SrTiO₃`, 42],
    [`cubic`, `m-3m`, `Pm-3m`, `perovskite`, `BaTiO₃`, 35],
    [`cubic`, `m-3m`, `Pm-3m`, `perovskite`, `KNbO₃`, 12],
    [`cubic`, `m-3m`, `Pm-3m`, `CsCl-type`, `CsCl`, 15],
    [`cubic`, `m-3m`, `Pm-3m`, `CsCl-type`, `NiAl`, 11],
    [`cubic`, `m-3m`, `Fd-3m`, `spinel`, `MgAl₂O₄`, 38],
    [`cubic`, `m-3m`, `Fd-3m`, `spinel`, `Fe₃O₄`, 30],
    [`cubic`, `m-3m`, `Fd-3m`, `spinel`, `LiMn₂O₄`, 21],
    [`cubic`, `m-3m`, `Fd-3m`, `diamond`, `Si`, 14],
    [`cubic`, `m-3m`, `Fd-3m`, `diamond`, `C`, 9],
    [`cubic`, `-43m`, `F-43m`, `zinc blende`, `GaAs`, 28],
    [`cubic`, `-43m`, `F-43m`, `zinc blende`, `ZnS`, 24],
    [`cubic`, `-43m`, `F-43m`, `zinc blende`, `InP`, 16],
    [`cubic`, `-43m`, `F-43m`, `half-Heusler`, `TiNiSn`, 13],
    [`cubic`, `-43m`, `F-43m`, `half-Heusler`, `ZrNiSn`, 9],
    [`hexagonal`, `6/mmm`, `P6₃/mmc`, `hcp`, `Ti`, 16],
    [`hexagonal`, `6/mmm`, `P6₃/mmc`, `hcp`, `Mg`, 12],
    [`hexagonal`, `6/mmm`, `P6₃/mmc`, `hcp`, `Zn`, 8],
    [`hexagonal`, `6/mmm`, `P6₃/mmc`, `graphite`, `C`, 11],
    [`hexagonal`, `6mm`, `P6₃mc`, `wurtzite`, `GaN`, 33],
    [`hexagonal`, `6mm`, `P6₃mc`, `wurtzite`, `ZnO`, 29],
    [`hexagonal`, `6mm`, `P6₃mc`, `wurtzite`, `AlN`, 18],
    [`tetragonal`, `4/mmm`, `P4₂/mnm`, `rutile`, `TiO₂`, 27],
    [`tetragonal`, `4/mmm`, `P4₂/mnm`, `rutile`, `SnO₂`, 17],
    [`tetragonal`, `4/mmm`, `I4/mmm`, `ThCr₂Si₂-type`, `BaFe₂As₂`, 19],
    [`tetragonal`, `4/mmm`, `I4/mmm`, `ThCr₂Si₂-type`, `SrFe₂As₂`, 12],
    [`trigonal`, `-3m`, `R-3m`, `layered rock salt`, `LiCoO₂`, 31],
    [`trigonal`, `-3m`, `R-3m`, `layered rock salt`, `NaCoO₂`, 9],
    [`trigonal`, `-3m`, `R-3m`, `tetradymite`, `Bi₂Te₃`, 23],
    [`trigonal`, `-3m`, `R-3m`, `tetradymite`, `Sb₂Te₃`, 13],
    [`orthorhombic`, `mmm`, `Pnma`, `olivine`, `LiFePO₄`, 26],
    [`orthorhombic`, `mmm`, `Pnma`, `olivine`, `Mg₂SiO₄`, 14],
    [`orthorhombic`, `mmm`, `Pnma`, `GdFeO₃-type`, `CaTiO₃`, 17],
    [`orthorhombic`, `mmm`, `Pnma`, `GdFeO₃-type`, `LaMnO₃`, 15],
  ]
  const data = sunburst_from_paths(
    compounds.map(([system, point_group, spacegroup, prototype, compound, count]) => ({
      path: [system, point_group, spacegroup, prototype, compound],
      value: count,
    })),
  )
  // color depth-1 arcs by crystal system (descendants inherit, lightened per ring)
  for (const node of data) {
    node.color = CRYSTAL_SYSTEM_COLORS[node.label as keyof typeof CRYSTAL_SYSTEM_COLORS]
  }
</script>

<div style="display: flex; gap: 1em; align-items: center; flex-wrap: wrap">
  {#if zoom_root_id !== null}
    <button onclick={() => (zoom_root_id = null)}>Reset zoom</button>
  {/if}
  <span>current root: <code>{zoom_root_id ?? `all`}</code></span>
  <label>
    Rings:
    <select bind:value={max_depth}>
      <option value={0}>all</option>
      <option value={3}>3</option>
      <option value={2}>2</option>
    </select>
  </label>
</div>

<Sunburst
  {data}
  bind:zoom_root_id
  {max_depth}
  level_lighten={0.3}
  inner_radius={0.08}
  style="height: 750px">
  {#snippet tooltip(info)}
    <strong>{info.label_path.join(` › `)}</strong>: {info.value} entries
    {#if info.depth > 1}({(info.parent_fraction * 100).toFixed(0)}% of parent){/if}
  {/snippet}
</Sunburst>
```

## Plotly-trace input and value modes

`sunburst_from_labels_parents` consumes plotly trace arrays (`labels`/`parents`/`values` plus optional `ids`), the format produced by pymatviz sunburst exports. Toggle `value_mode` to see gaps appear and disappear.

<details>
<summary>What each value mode means</summary>

`value_mode` mirrors plotly's `branchvalues`; under `total`, children summing to less than their parent leave a visible gap. Clicking a legend entry mutes that subtree.

</details>

```svelte example
<script lang="ts">
  import { Sunburst, sunburst_from_labels_parents, type SunburstValueMode } from 'matterviz'

  let value_mode = $state<SunburstValueMode>(`total`)

  // parents are worth more than their children sum to (unassigned remainder)
  const data = sunburst_from_labels_parents(
    [`metals`, `Fe`, `Cu`, `Al`, `ceramics`, `SiC`, `Al₂O₃`],
    [``, `metals`, `metals`, `metals`, ``, `ceramics`, `ceramics`],
    [120, 45, 30, 25, 70, 35, 20],
  )
</script>

<label>
  Value mode:
  <select bind:value={value_mode}>
    <option value="total">total</option>
    <option value="leaf-sum">leaf-sum</option>
    <option value="remainder">remainder</option>
  </select>
</label>

<Sunburst {data} {value_mode} sort="descending" show_legend style="height: 420px" />
```

## Icicle charts with value gaps

`shape="icicle"` renders the same partition as stacked horizontal rows, which suits deep hierarchies where outer sunburst rings get too thin to label. With `value_mode="total"`, a parent whose children don't add up to its own value leaves a gap, so every level here is a ragged staircase rather than a solid block.

<details>
<summary>Interactions shared with the sunburst</summary>

Click a row to zoom in, use breadcrumbs or <kbd>Escape</kbd> to zoom out, hover for tooltips, and open the controls pane for more options.

</details>

```svelte example
<script lang="ts">
  import { Sunburst, sunburst_from_paths } from 'matterviz'

  // "path,value" rows (CSV-style). value_mode="total" makes each value authoritative,
  // so a parent whose children don't sum to it leaves a gap (uncatalogued remainder).
  const csv = `
Oxides,520
Oxides/Perovskites,180
Oxides/Perovskites/Titanates,70
Oxides/Perovskites/Titanates/SrTiO₃,28
Oxides/Perovskites/Titanates/BaTiO₃,22
Oxides/Perovskites/Niobates,45
Oxides/Perovskites/Niobates/KNbO₃,18
Oxides/Perovskites/Niobates/NaNbO₃,12
Oxides/Spinels,120
Oxides/Spinels/MgAl₂O₄,40
Oxides/Spinels/Fe₃O₄,35
Oxides/Spinels/Co₃O₄,20
Oxides/Rock salt,90
Oxides/Rock salt/MgO,38
Oxides/Rock salt/NiO,22
Intermetallics,300
Intermetallics/Heuslers,140
Intermetallics/Heuslers/full,60
Intermetallics/Heuslers/full/Cu₂MnAl,24
Intermetallics/Heuslers/full/Co₂MnSi,20
Intermetallics/Heuslers/half,50
Intermetallics/Heuslers/half/TiNiSn,18
Intermetallics/Heuslers/half/ZrNiSn,14
Intermetallics/Laves,80
Intermetallics/Laves/MgCu₂,30
Intermetallics/Laves/MgZn₂,22
Chalcogenides,160
Chalcogenides/Sulfides,90
Chalcogenides/Sulfides/MoS₂,32
Chalcogenides/Sulfides/FeS₂,24
Chalcogenides/Tellurides,50
Chalcogenides/Tellurides/Bi₂Te₃,26
Chalcogenides/Tellurides/Sb₂Te₃,14
`
  const data = sunburst_from_paths(
    csv
      .trim()
      .split(`\n`)
      .map((row) => {
        const [path, value] = row.split(`,`)
        return { path: path.split(`/`), value: Number(value) }
      }),
  )
</script>

<Sunburst shape="icicle" {data} value_mode="total" style="height: 460px" />
```

## Metric coloring

Use `color_values={{ key: 'energy' }}` to color arcs by `metadata.energy`. Set `format` for tooltip numbers and `missing_color` for arcs without a measurement. You can also pass a function to compute the value. Pass `color_bar={null}` to hide the scale or `color_scale={{ scheme, value_range }}` to fix the domain.

For rates, store `[numerator, denominator]` pairs on leaves, such as `metadata: { coverage: [8, 10] }`. With `color_values={{ key: 'coverage', format: '.2%', ratio: { unit: 'statements', items: 'files' } }}`, branches and “Other” sum the two counts separately before dividing. Hatching marks partially measured groups. To compare rates, add `baseline_key` and change `format` to `'+.2f'`. The [treemap example](/plot/treemap#compare-coverage) shows how to display the difference in percentage points.

```svelte example
<script lang="ts">
  import { Sunburst, sunburst_from_paths } from 'matterviz'

  // [structure prototype, compound, count, energy above hull (eV/atom)]
  const compounds: [string, string, number, number][] = [
    [`rock salt`, `NaCl`, 65, 0],
    [`rock salt`, `MgO`, 48, 0],
    [`rock salt`, `FeO`, 35, 0.021],
    [`perovskite`, `SrTiO₃`, 42, 0],
    [`perovskite`, `BaTiO₃`, 35, 0.004],
    [`perovskite`, `MgSiO₃`, 12, 0.062],
    [`spinel`, `MgAl₂O₄`, 38, 0],
    [`spinel`, `LiMn₂O₄`, 21, 0.011],
    [`wurtzite`, `ZnO`, 29, 0.034],
    [`wurtzite`, `GaN`, 33, 0],
    [`olivine`, `LiFePO₄`, 26, 0.008],
    [`olivine`, `Mg₂SiO₄`, 14, 0.045],
  ]
  const data = sunburst_from_paths(
    compounds.map(([prototype, compound, count, e_above_hull]) => ({
      path: [prototype, compound],
      value: count,
      metadata: { e_above_hull },
    })),
  )
</script>

<Sunburst
  {data}
  color_values={{ key: `e_above_hull` }}
  color_bar={{ title: `E<sub>above hull</sub> (eV/atom)` }}
  style="height: 450px" />
```

## Spacegroup sunburst

`spacegroup_sunburst_data` builds the crystal-system &rarr; spacegroup hierarchy from spacegroup numbers or Hermann-Mauguin symbols (one entry per structure), the plot behind the Python package's `mv.spacegroup_sunburst` (as seen in [matbench-discovery's symmetry statistics](https://matbench-discovery.materialsproject.org/data#symmetry-statistics)). Real distributions have long tails, so try the grouping controls below. The `SpacegroupSunburst` component wraps it: pass `data` (numbers, symbols or `{ space_group: count }`) and/or `structures`, whose space groups moyo finds off-thread, and it names unparsable entries in a notice and keeps crystal systems out of the `Other` bucket.

<details>
<summary>How grouping into "Other" works</summary>

Ids follow the `"system/number"` pattern. Hovering a grouped slice reports how many siblings it folded in, which its own label has no room to say.

- **`min_fraction`**: an arc's angular width _is_ its fraction of the view, so this reads directly as "hide slices thinner than this". The share is measured against whatever the view is currently rooted at, so zooming into a parent re-measures its children against it — which is how a bucket dissolves into the nodes it stood for. Clicking an "Other" slice zooms to its parent and does exactly that. Rings outside the zoomed subtree keep measuring against the root, so drilling in never adds empty levels.
- **`max_children`**: a threshold cannot promise that anything survives it — a parent whose children split evenly fails it all at once, leaving a ring of nothing but "Other". Ranking siblings against each other instead of measuring each alone is what guarantees a populated ring. Combine the two and a child has to clear both.
- **`keep: true`** on a `SunburstNode` exempts that one node from both rules: it never folds into its parent's bucket, takes no `max_children` slot and ignores `min_fraction`, while its siblings rank and bucket as before (the two-sibling minimum for a bucket then counts only them). If its parent folds, it moves into that bucket along with it and stays exempt there. Use it for a branch the chart exists to show however small, e.g. a cluster's idle capacity next to many large users. `expanded_parents` does the same for every child of a parent.
- **`other_label`** as a function receives `{ count, value, depth, parent_label }` once per bucket. The generated text is display-only — the bucket's id stays `"Other"` so `zoom_root_id` and legend muting survive a data update.

</details>

```svelte example
<script lang="ts">
  import { spacegroup_sunburst_data, Sunburst } from 'matterviz'
  import type { Vec2 } from 'matterviz/math'

  let min_fraction = $state(0.02)
  let max_children = $state(0)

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

<label>
  Group spacegroups below
  <select bind:value={min_fraction}>
    <option value={0}>0% (show all)</option>
    <option value={0.01}>1%</option>
    <option value={0.02}>2%</option>
    <option value={0.04}>4%</option>
  </select>
  of all structures into 'Other'
</label>
<label>
  Keep at most
  <select bind:value={max_children}>
    <option value={0}>all</option>
    <option value={3}>3</option>
    <option value={5}>5</option>
  </select>
  spacegroups per crystal system
</label>

<Sunburst
  data={spacegroup_sunburst_data(spacegroups)}
  {min_fraction}
  {max_children}
  other_label={(bucket) => `${bucket.count} rarer`}
  label_text="label+percent"
  show_legend
  style="height: 500px" />
```

## Chemical system sunburst

`chem_sys_sunburst_data` builds the arity &rarr; chemical-system hierarchy from a list of formulas and/or chemical systems (one entry per occurrence), which the Python package's `mv.chem_sys_hierarchy` draws with. Entries are normalized to alphabetical element order, so `Li2O`, `LiO` and `O-Li` all count toward `Li-O`.

```svelte example
<script lang="ts">
  import { chem_sys_sunburst_data, Sunburst } from 'matterviz'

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

<Sunburst
  data={chem_sys_sunburst_data(entries)}
  label_text="label+value"
  style="height: 450px" />
```
