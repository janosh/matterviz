# Pressure–Temperature Phase Diagram

`PressureTemperaturePhaseDiagram` shows which phase is stable at each pressure and temperature: filled stability fields, coexistence lines, triple and critical points, and per-point standard errors on the boundaries. It is the fixed-composition counterpart of the [binary](/phase-diagram) and [ternary](/phase-diagram/ternary) diagrams and shares the Cartesian frame of the other [plots](/plot).

<details>
<summary>Interaction and controls</summary>

Axes, log scales, pan/zoom, legend placement, export and fullscreen all behave as in the other plots. Hover anywhere for the phase, P and T. Within a few pixels of a coexistence line the tooltip adds the line's standard errors at that point. Click to pin a point (click the same field, line or marker again or press Escape to release). Scroll or drag to zoom, double-click to reset. The gear icon opens the controls: units, a log pressure axis (the scale select of whichever axis carries pressure), swapped axes, the uncertainty style and its width in standard errors.

</details>

## Single-Component System with Uncertainty

An iron-like system with four solids, the liquid and three triple points. No regions are passed: the component traces them from the coexistence lines, whose standard errors are drawn as 2σ bands.

<details>
<summary>How the uncertainty bands work</summary>

Every boundary carries propagated standard errors, as a free-energy pipeline produces them: `sigma_t` (temperature at fixed pressure) on the shallow lines and `sigma_p` (pressure at fixed temperature) on the near-vertical α–ε line. Along the line's normal the band spans the larger of the two errors' projections, so each kind widens the band where it matters. Where a line has both, they are two views of one free-energy error (σ_T / σ_P = |dT/dP|), so they aren't added. Here bands span 2σ; the controls switch to error bars or another width.

</details>

```svelte example
<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import { PressureTemperaturePhaseDiagram } from 'matterviz'
  import { iron_pt_diagram } from '#site/phase-diagrams/pressure-temperature.ts'

  let pinned = $state(``)
</script>

<p>{pinned}</p>
<PressureTemperaturePhaseDiagram
  data={iron_pt_diagram}
  n_sigma={2}
  on_pin={(info) =>
    (pinned = info
      ? `Pinned ${info.phase?.name ?? `point`} at ${format_num(info.point[0], `.1f`)} GPa, ${Math.round(info.point[1])} K`
      : ``)}
  style="height: 500px"
/>
```

<details>
<summary>Linear versus log pressure axis</summary>

On a linear axis the low-pressure fields (α, δ) are squeezed against the left edge (the δ label is hidden where it doesn't fit); switch the pressure axis to _Log_ in the controls to spread them out. A log axis starts at the lowest positive pressure (the `pressure_range` minimum if positive, else the smallest positive pressure in the data); points at 0 GPa have no place on it, so lines from them enter at the left edge.

</details>

## Critical Point, Explicit Regions and Swapped Axes

A water-like system with temperature on x (`swap_axes`), pressure on a log y axis in bar and temperatures in °C. Liquid and vapor share one region around the critical point, where their coexistence line just ends, so this diagram passes explicit `regions`.

```svelte example
<script lang="ts">
  import { PressureTemperaturePhaseDiagram } from 'matterviz'
  import { water_pt_diagram } from '#site/phase-diagrams/pressure-temperature.ts'

  let pressure_axis = $state({ scale_type: `log`, format: `.0e` })
</script>

<PressureTemperaturePhaseDiagram
  data={water_pt_diagram}
  swap_axes
  bind:pressure_axis
  display_pressure_unit="bar"
  display_temp_unit="°C"
  style="height: 450px"
/>
```

## Comparing Two Datasets

`compare_data` ghosts a second diagram's boundaries, bands and special points (dotted, faded) over the first, e.g. a model's melting curves over experiment. It is converted to the first dataset's units and drawn in its window; the legend names both by their `title` (else `system`) and toggles each. The "model" here is the illustrative iron diagram shifted 4% colder, clearly synthetic.

```svelte example
<script lang="ts">
  import { PressureTemperaturePhaseDiagram } from 'matterviz'
  import { iron_pt_diagram } from '#site/phase-diagrams/pressure-temperature.ts'
  import { iron_pt_model } from '#site/phase-diagrams/phase-ladder.ts'
</script>

<PressureTemperaturePhaseDiagram
  data={iron_pt_diagram}
  compare_data={iron_pt_model}
  style="height: 450px"
/>
```

## Phase Ladder: Models vs Experiment at 1 atm

`PhaseLadder` takes the 1-atm cut of a unary system: one temperature axis, one row per dataset (experiment first, then models). Bands are each phase's stability range, ticks the transitions with ±σ error bars, and dashed guides mark the experimental transitions across all rows. Hover or focus a tick for its temperature and Δ = T − T_experiment (negative: too low; matched by the phase it enters and, where a row enters one phase several times, to the reference entry nearest in temperature with pairs kept in order, so a model that melts from the wrong solid still gets a melting-point Δ and a note, and a model flipping bcc ⇄ fcc is compared through its flip closest to the measured one). Hatched ranges are unknown: below a first transition without a `from` phase, and above a lower-bound (≥) transition. The ticks are a single tab stop: arrow keys move along a row (←/→) or to the nearest-in-temperature tick of the next row (↑/↓), Home/End jump to a row's ends (with Ctrl/⌘ the ladder's), Escape hides the tooltip. With many rows (tick _Fe with 21 models_), the temperature axis sticks to the bottom of the viewport while the rows scroll past. Experimental values are real; every "model" row is synthetic.

```svelte example
<script lang="ts">
  import { PhaseLadder } from 'matterviz'
  import { element_ladders, fe_many_models } from '#site/phase-diagrams/phase-ladder.ts'

  let element = $state(`Ti`)
  let many = $state(false)
  const ladder = $derived(
    many ? fe_many_models : element_ladders.find((entry) => entry.element === element),
  )
  // every model of a newly picked element starts shown
  let shown = $derived(ladder?.rows.map(({ label }) => label) ?? [])
  const rows = $derived(
    ladder?.rows.filter((row, idx) => idx === 0 || shown.includes(row.label)) ?? [],
  )
</script>

<p>
  {#each element_ladders as entry (entry.element)}
    <label
      ><input type="radio" bind:group={element} value={entry.element} disabled={many} />
      {entry.element}</label
    >
  {/each}
  <label><input type="checkbox" bind:checked={many} /> Fe with 21 models</label>
</p>
{#if !many}
  <p>
    {#each ladder?.rows.slice(1) ?? [] as row (row.label)}
      <label><input type="checkbox" bind:group={shown} value={row.label} /> {row.label}</label>
    {/each}
  </p>
{/if}
{#if ladder}<PhaseLadder {rows} phases={ladder.phases} />{/if}
```

<details>
<summary>Row format and the cut of a P–T diagram</summary>

```ts
interface LadderRow {
  label: string // unique across rows
  transitions: {
    from?: string // phase below; omit on the first transition when it's unknown
    to: string // phase above
    temperature: number
    uncertainty?: number // standard error, same unit
    lower_bound?: boolean // T is only a lower bound (≥), last transition only
  }[] // ascending temperature, each `from` the previous `to`; phases may recur
  flag?: string // annotation, e.g. `melts from wrong solid`
}
```

</details>

Optional `phases` (the P–T diagram's `{ id, name, color, description }`) name and color the phases; one color map spans all rows, so a phase looks the same everywhere and the liquid is always the palette's liquid blue. `pt_ladder_row(data, pressure, { label, temperature_unit })` cuts a P–T diagram at one pressure (in its own unit) into a row in `temperature_unit` (default K): each stable boundary crossing becomes a transition whose σ is the larger of the line's σ_T and the T shift its σ_P causes along the line (σ_P·|dT/dP| on a straight stretch, at most the distance to the line's end on a near-vertical one), so the error bar spans the diagram's uncertainty band where the isobar cuts it; crossings at a triple point merge into one, and the phases come from the diagram's regions. Below, the illustrative iron diagram's 0 GPa cut sits under the experimental row.

```svelte example
<script lang="ts">
  import { PhaseLadder, pt_ladder_row } from 'matterviz'
  import { iron_pt_diagram } from '#site/phase-diagrams/pressure-temperature.ts'

  const experiment = {
    label: `Experiment`,
    transitions: [
      { from: `alpha`, to: `gamma`, temperature: 1185 },
      { from: `gamma`, to: `delta`, temperature: 1667 },
      { from: `delta`, to: `liquid`, temperature: 1811 },
    ],
  }
  const cut = pt_ladder_row(iron_pt_diagram, 0, { label: `Illustrative P–T diagram at 0 GPa` })
</script>

<PhaseLadder rows={[experiment, cut]} phases={iron_pt_diagram.phases} n_sigma={2} />
```

## Data Format

The `data` prop is plain JSON (strings, numbers and arrays only), so it can come straight from Python.

<details>
<summary>Schema and validation</summary>

Every coordinate is a `[pressure, temperature]` pair in the data's units (`pressure_unit` defaults to `GPa`, `temperature_unit` to `K`); standard errors use the same units.

```ts
interface PtPhaseDiagramData {
  phases: { id: string; name?: string; color?: string; description?: string }[]
  boundaries: {
    id: string
    phases: [string, string] // the two coexisting phase ids
    points: [number, number][] // [P, T] polyline
    sigma_t?: number[] // per-point standard error of T at fixed P
    sigma_p?: number[] // per-point standard error of P at fixed T
    label?: string
    style?: { color?: string; width?: number; dash?: string }
    metastable?: boolean // dashed, ignored when tracing regions
  }[]
  regions?: {
    phase: string
    vertices: [number, number][]
    label_position?: [number, number]
  }[]
  special_points?: {
    id: string
    type: `triple` | `critical` | `custom`
    position: [number, number]
    phases?: string[] // required for `critical`: the pair of the one line ending there
    sigma_t?: number
    sigma_p?: number
    label?: string
  }[]
  pressure_range?: [number, number]
  temperature_range?: [number, number]
  pressure_unit?: `Pa` | `kPa` | `MPa` | `GPa` | `bar` | `kbar` | `atm`
  temperature_unit?: `K` | `°C` | `°F`
  system?: string // names the diagram in labels and export filenames
  title?: string
}
```

`parse_pt_data(data).errors` lists every problem (unknown keys, unknown phase ids, duplicate ids, sigma arrays that don't match their points, non-finite coordinates, inverted ranges, mistyped fields). The component shows the first one and draws nothing rather than a half-valid diagram. `null` values in `data` (Python's `None`) count as omitted.

</details>

A minimal two-phase diagram. A single line doesn't say which side is which phase, so it passes `regions` (the polygons share the boundary's points):

```svelte example
<script lang="ts">
  import { PressureTemperaturePhaseDiagram } from 'matterviz'

  const line = [
    [0, 800],
    [5, 950],
    [10, 1150],
  ]
  const data = {
    phases: [
      { id: `low`, name: `α` },
      { id: `high`, name: `β` },
    ],
    boundaries: [
      {
        id: `transition`,
        phases: [`low`, `high`],
        points: line,
        sigma_t: [10, 25, 50],
      },
    ],
    regions: [
      { phase: `low`, vertices: [[0, 300], ...line, [10, 300]] },
      { phase: `high`, vertices: [[0, 1500], ...line, [10, 1500]] },
    ],
    pressure_range: [0, 10],
    temperature_range: [300, 1500],
  }
</script>

<PressureTemperaturePhaseDiagram {data} style="height: 300px" />
```

<details>
<summary>How regions are traced</summary>

Without `regions`, `derive_regions(data)` joins the coexistence lines and the plotted window into a planar map. Separately computed boundaries rarely meet at exactly the same triple point or reach exactly the window edge, so their ends are joined without any distance tolerance: a line's end at its `critical` special point stays. Any other end is cut back past every crossing with another line on its half of the line (an overshoot, and the tangle where noisy lines cross repeatedly near a triple point); an end not on the window edge then joins the ends of the two other lines of its phase triangle (a|b, a|c and b|c meet at the one a-b-c triple point, all three moving to their mean), else runs on along its last segment to the first line or window edge it hits, so a window wider than the data still splits into fields. None of this depends on the order of the boundaries. When joining moves an end by more than 5% of the plot, the component warns that the boundaries don't meet. Each face takes the phase shared by every boundary around it, or failing that the phase across a boundary from an already named neighbor. On a log pressure axis the tracing runs in log P, so lines run on straight as drawn. Naming needs at least one face whose boundaries share a single phase, as around a triple point: a lone two-phase line leaves both sides unnamed.

Every boundary must then separate exactly its two phases, so a face named against that (when a missing or `metastable` line merges two fields) loses its name. A face that a coexistence line ends inside, or that holds a line or closed loop touching nothing (liquid and vapor joined around a critical point, an island phase), contains two phases and stays unfilled too. The component then shows a notice. Pass explicit regions for diagrams like that, as in the water example.

</details>

## Styling

Theme it through CSS variables on the component or an ancestor: `--pt-region-opacity`, `--pt-region-lit-opacity`, `--pt-boundary-color`, `--pt-band-opacity`, `--pt-special-point-color`, `--pt-label-font-size`, `--pt-label-halo`, `--pt-pin-color` and `--pt-compare-opacity` (for `compare_data`), plus the frame's `--pt-phase-diagram-bg`, `--pt-phase-diagram-height` and other shared chart variables.

`PhaseLadder` reads `--phase-ladder-band-opacity`, `--phase-ladder-unknown-opacity`, `--phase-ladder-hatch-color`, `--phase-ladder-tick-color`, `--phase-ladder-reference-color`, `--phase-ladder-flag-color` (defaults to `--warning-color`), `--phase-ladder-grid-color`, `--phase-ladder-band-border`, `--phase-ladder-label-halo` and `--phase-ladder-axis-bg` (the sticky axis's background, defaults to `--page-bg`). Below 480 px wide, row labels move above their bands.
