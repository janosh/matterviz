<script lang="ts">
  import type { CartesianFrame } from '#lib/plot/core/cartesian-frame.svelte.ts'
  import PlotLegend from '#lib/plot/core/components/PlotLegend.svelte'
  import {
    decoration_data_attrs,
    has_explicit_position,
    LEGEND_STRIP_MAX_FRACTION,
    resolve_legend_layout_tracks,
  } from '#lib/plot/core/decorations/index.ts'
  import type { LegendConfig, LegendItem } from '#lib/plot/core/types.ts'
  import { chain_callbacks } from '#lib/plot/core/interactions.ts'
  import type { ComponentProps } from 'svelte'

  // Auto-placed legend of a CartesianFrame: solved position with tweened follow-up, drag to
  // pin (owned by the frame), filter query and hover wiring. Handlers passed here are the
  // state updates; callbacks on `legend` observe them. Remaining PlotLegend props
  // (fill toggles, active_fill_idx, ...) pass straight through.
  let {
    frame,
    legend,
    series_data,
    active_series_idx,
    on_toggle,
    on_group_toggle,
    on_double_click,
    on_item_hover,
    ...rest
  }: Omit<
    ComponentProps<typeof PlotLegend>,
    | `root_element`
    | `filter_query`
    | `layout_tracks`
    | `wrap`
    | `on_drag_start`
    | `on_drag`
    | `on_drag_end`
    | `on_pointer_inside`
    | `draggable`
    | `style`
  > & {
    frame: CartesianFrame
    legend: LegendConfig | null | undefined
    // Called after the frame's hovered series is updated (charts with fill entries)
    on_item_hover?: (item: LegendItem | null) => void
  } = $props()

  const outside_side = $derived(
    frame.legend_placement?.location === `outside` ? frame.legend_placement.side : undefined,
  )
  const is_strip = $derived(outside_side === `bottom` || outside_side === `top`)
  // A strip below/above the plot scrolls past half the frame height rather than leaving a
  // sliver of plot. The solver sizes it by its cells, never by this capped box, so the cap
  // cannot flip it back inside.
  // Inside the plot (where the solver keeps it once a strip would leave too little plot) it
  // may not outgrow the plot area either: it scrolls instead of spilling over the axes
  // A wrapped legend takes the width its cells wrap into (frame.legend_strip), so the browser
  // breaks the lines the solver sized and centred, also once dragged off the strip
  const strip_style = $derived(
    (frame.legend_wraps && frame.legend_strip
      ? `width: ${frame.legend_strip.width}px; `
      : ``) +
      (is_strip
        ? `max-height: min(var(--plot-legend-max-height, 80%), ${LEGEND_STRIP_MAX_FRACTION * 100}%); `
        : outside_side
          ? ``
          : `max-height: min(var(--plot-legend-max-height, 80%), ${frame.chart_height}px); `),
  )
  // The solver counts auto tracks as columns for a strip and rows beside the plot (solve.ts),
  // so the legend must render in that orientation or the count lands on the wrong axis
  const layout = $derived(
    legend?.layout_tracks === `auto` && outside_side
      ? is_strip
        ? `horizontal`
        : `vertical`
      : legend?.layout,
  )
</script>

{#if legend && frame.legend_visible}
  {const auto_pos = $derived(
    frame.legend_placement?.location !== `outside` && frame.legend_tween.placed()
      ? frame.legend_tween.coords.current
      : (frame.legend_placement ?? { x: frame.pad.l + 10, y: frame.pad.t + 10 }),
  )}
  {const pos = $derived(
    frame.legend_is_dragging && frame.legend_manual_position
      ? frame.legend_manual_position
      : auto_pos,
  )}
  {const placed_style = $derived(
    has_explicit_position(legend.style) ? `` : `left: ${pos.x}px; top: ${pos.y}px; `,
  )}
  <PlotLegend
    bind:root_element={frame.legend_element}
    {...decoration_data_attrs(frame.legend_placement)}
    {...rest}
    {...legend}
    bind:filter_query={frame.legend_filter_query}
    collapsed_groups={frame.legend_collapsed_groups}
    layout_tracks={resolve_legend_layout_tracks(legend.layout_tracks, frame.legend_placement)}
    {layout}
    wrap={frame.legend_wraps}
    {series_data}
    {active_series_idx}
    on_toggle={chain_callbacks(on_toggle, legend.on_toggle)}
    on_group_toggle={chain_callbacks(on_group_toggle, legend.on_group_toggle)}
    on_double_click={chain_callbacks(on_double_click, legend.on_double_click)}
    on_drag_start={frame.legend_drag_start}
    on_drag={frame.legend_drag}
    on_drag_end={frame.legend_drag_end}
    on_pointer_inside={frame.legend_tween.set_locked}
    on_item_hover={(item) => {
      frame.hovered_series_idx = item != null && item.series_idx >= 0 ? item.series_idx : null
      on_item_hover?.(item)
      legend.on_item_hover?.(item)
    }}
    style={`position: absolute; ${placed_style}${strip_style}pointer-events: auto; ${legend.style || ``}`}
  />
{/if}
