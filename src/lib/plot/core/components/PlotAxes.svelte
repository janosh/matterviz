<script lang="ts">
  import type { CartesianFrame } from '#lib/plot/core/cartesian-frame.svelte.ts'
  import type { FacetAxis } from '#lib/plot/core/facets.ts'
  import PlotAxis from '#lib/plot/core/components/PlotAxis.svelte'
  import type { TicksOption } from '#lib/plot/core/scales.ts'
  import type { DisplayConfig } from '#lib/plot/core/types.ts'

  // The four Cartesian axes of a CartesianFrame, each gated on its data and on the
  // enclosing FacetGrid's visibility rules.
  let {
    frame,
    display,
    label_ticks = {},
    tick_color = {},
    show_baseline = display.axis_lines ?? true,
    unit_on_first_tick = false,
    axis_loading = null,
    on_axis_change,
  }: {
    frame: CartesianFrame
    display: DisplayConfig
    // Tick label source overriding `axis.ticks` (categorical axes label their slots)
    label_ticks?: Partial<Record<FacetAxis, TicksOption>>
    tick_color?: Partial<Record<FacetAxis, (tick: number) => string | undefined>>
    // Axis spine lines (ScatterPlot omits them unless display.axis_lines is set)
    show_baseline?: boolean
    // Append `axis.unit` to the first rendered y/y2 tick label (ScatterPlot)
    unit_on_first_tick?: boolean
    axis_loading?: FacetAxis | null
    on_axis_change?: (axis: FacetAxis, key: string) => void
  } = $props()
</script>

{#snippet plot_axis(side: FacetAxis)}
  {const axis = $derived(frame.axes[side])}
  {const { x: label_x, y: label_y } = $derived(frame.axis_title_points[side])}
  <PlotAxis
    {side}
    {axis}
    {label_x}
    {label_y}
    pad={frame.pad}
    ticks={frame.ticks[side]}
    minor_ticks={frame.minor_ticks[side]}
    place={frame.scales[side]}
    domain={frame.axis_domains[side]}
    width={frame.width}
    height={frame.height}
    show_grid={display[`${side}_grid`]}
    {show_baseline}
    unit_on_first_tick={unit_on_first_tick && (side === `y` || side === `y2`)}
    label_ticks={label_ticks[side]}
    tick_color={tick_color[side]}
    on_tick_font={side === `x` ? (font) => (frame.tick_font = font) : undefined}
    axis_loading={axis_loading === side}
    on_axis_change={on_axis_change && ((key) => on_axis_change(side, key))} />
{/snippet}

{#if frame.facet.axis_visible(`x`)}{@render plot_axis(`x`)}{/if}
{#if frame.has_x2 && frame.facet.axis_visible(`x2`)}{@render plot_axis(`x2`)}{/if}
{#if frame.facet.axis_visible(`y`)}{@render plot_axis(`y`)}{/if}
{#if frame.has_y2 && frame.facet.axis_visible(`y2`)}{@render plot_axis(`y2`)}{/if}
