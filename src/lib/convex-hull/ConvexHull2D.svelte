<script lang="ts">
  import { array_extent, type Vec2 } from '#lib/math.ts'
  import type {
    AxisConfig,
    PointStyle,
    ScatterHandlerEvent,
    ScatterHandlerProps,
    UserContentProps,
  } from '#lib/plot/index.ts'
  import { ScatterPlot } from '#lib/plot/index.ts'
  import { resolve_color_scale } from '#lib/plot/core/scales.ts'
  import { marker_d3_name, point_radius } from './canvas-draw.ts'
  import ConvexHullTooltip from './ConvexHullTooltip.svelte'
  import {
    entry_is_stable,
    hull_distance_range,
    hull_style_css,
    highlight_matcher,
    merge_highlight_style,
    overlay_coords,
    overlay_rects,
    same_entry,
  } from './helpers.ts'
  import type { HullDataPipeline } from './hull-state.svelte.ts'
  import type { BaseConvexHullProps } from './index.ts'
  import type { Snippet } from 'svelte'
  import { on } from 'svelte/events'
  import type {
    HullSelection,
    create_canvas_interactions,
  } from './canvas-interactions.svelte.ts'
  import type { ConvexHullEntry, HullOverlay } from './types.ts'
  import { CONVEX_HULL_STYLE, merge_hull_config } from './types.ts'

  // Binary convex hull rendered as energy vs composition (x in [0, 1])
  let {
    hull_data,
    selection,
    chrome,
    title_height,
    config = {},
    fullscreen = $bindable(false),
    wrapper = $bindable(),
    entry_category,
    color_mode,
    color_scale,
    display = $bindable({ x_grid: false, y_grid: false }),
    highlighted_entries,
    highlight_style = {},
    x_axis = {},
    y_axis = {},
    selected_entry,
    overlay = { segments: [], rings: [] },
    children,
    tooltip: custom_tooltip,
    title,
    ...rest
  }: Pick<
    BaseConvexHullProps,
    | `config`
    | `fullscreen`
    | `wrapper`
    | `entry_category`
    | `display`
    | `highlight_style`
    | `children`
    | `tooltip`
    | keyof import('svelte/elements').HTMLAttributes<HTMLDivElement>
  > &
    Required<
      Pick<
        BaseConvexHullProps,
        `color_mode` | `color_scale` | `highlighted_entries` | `selected_entry`
      >
    > & {
      hull_data: HullDataPipeline
      selection: HullSelection
      chrome: Snippet<[ReturnType<typeof create_canvas_interactions> | null]>
      title_height: number
      overlay?: HullOverlay
      x_axis?: AxisConfig
      y_axis?: AxisConfig
    } = $props()

  const merged_config = $derived(merge_hull_config(config))
  // Narrow deriveds to primitive fields so heavy downstream deriveds (scatter series,
  // hull segments) don't recompute whenever the broad merged_config object is recreated.
  const stable_color = $derived(merged_config.colors?.stable)
  const unstable_color = $derived(merged_config.colors?.unstable)
  const show_hull_line = $derived(merged_config.show_hull)

  const merged_highlight_style = $derived(merge_highlight_style(highlight_style))
  // one matcher per highlight list, not one per entry check (its Sets cost O(list))
  const is_highlighted = $derived(highlight_matcher(highlighted_entries))

  const elements = $derived(hull_data.elements)
  const plot_entries = $derived(hull_data.plot_entries)
  const visible_entries = $derived(hull_data.visible_entries)

  // Lower hull polyline: the vertices of the lower facets (edges), left to right. Without
  // facets every hull point is at E_form = 0 and the hull is the segment between the elements.
  const hull_points = $derived.by(() => {
    const { entries: hull_entries, facet_entries } = hull_data.hull
    const vertices =
      facet_entries.length === 0
        ? hull_entries.filter((entry) => entry.is_element)
        : [...new Set(facet_entries.flat())]
    return vertices.toSorted((left, right) => left.x - right.x)
  })

  // Spans the overlay too, so annotations (e.g. a lower predicted hull) aren't clipped. The
  // entry extent is its own derived so a hover overlay doesn't rescan the entries, and
  // primitive bounds keep overlays inside the entries' span from re-ranging the axis.
  const [entry_min_y, entry_max_y] = $derived(array_extent(plot_entries.map(({ y }) => y)))
  const [min_y, max_y] = $derived(
    array_extent([entry_min_y, entry_max_y, ...overlay_coords(overlay, `y`)]),
  )
  const y_domain = $derived.by((): Vec2 => {
    if (plot_entries.length === 0) return [-1, 0]
    const pad = 0.05 * Math.max(1e-9, max_y - min_y)
    return [min_y - pad, max_y + pad]
  })

  const scatter_points_series = $derived.by(() => {
    const is_energy_mode = color_mode === `energy`
    // NaN draws a point in its own fill: highlight and entry colors beat the energy scale
    const color_values: number[] = []
    const point_style = visible_entries.map((entry): PointStyle => {
      const is_stable = entry_is_stable(entry)
      const base_radius = point_radius(entry)
      const highlight = is_highlighted(entry) ? merged_highlight_style : null
      const colored = highlight?.effect === `color` || highlight?.effect === `both`
      const sized = highlight?.effect === `size` || highlight?.effect === `both`
      const stability_color = is_stable ? stable_color : unstable_color
      color_values.push(colored || entry.color ? NaN : (entry.e_above_hull ?? 0))
      return {
        fill: colored
          ? highlight?.color
          : (entry.color ?? (is_energy_mode ? undefined : stability_color)),
        stroke: is_stable ? `#ffffff` : `#000000`,
        radius: sized ? base_radius * (highlight?.size_multiplier ?? 1) : base_radius,
        symbol_type: entry.marker && marker_d3_name(entry.marker),
        is_highlighted: Boolean(highlight),
        // size/colour effects are already applied above via radius/fill
        highlight_effect:
          highlight?.effect === `pulse` || highlight?.effect === `glow`
            ? highlight.effect
            : undefined,
        highlight_color: highlight?.color,
      }
    })
    return {
      x: visible_entries.map((entry) => entry.x),
      y: visible_entries.map((entry) => entry.y),
      // ConvexHullEntry is an interface (no implicit index signature), so cast for
      // ScatterPlot's Metadata extends Record<string, unknown> constraint
      metadata: visible_entries as (ConvexHullEntry & Record<string, unknown>)[],
      markers: `points` as const,
      point_style,
      ...(is_energy_mode && { color_values }),
    }
  })

  const hull_line_series = $derived.by(() => {
    if (!show_hull_line || hull_points.length < 2) return []
    const { color, line_width, dash } = CONVEX_HULL_STYLE.structure_line
    return [
      {
        x: hull_points.map((point) => point.x),
        y: hull_points.map((point) => point.y),
        markers: `line` as const,
        // Hull facets are straight segments between stable entries: never spline them
        line_style: {
          color,
          width: line_width,
          dash: dash.join(`,`),
          curve: `linear` as const,
        },
      },
    ]
  })

  const scatter_series = $derived([scatter_points_series, ...hull_line_series])

  // Map selected_entry to ScatterPlot point index (series_idx: 0 = points series), matching
  // by same_entry since selected_entry may be a proxied copy of the visible entry
  const selected_scatter_point = $derived.by(() => {
    if (!selected_entry) return null
    const idx = visible_entries.findIndex((entry) => same_entry(entry, selected_entry))
    return idx === -1 ? null : { series_idx: 0, point_idx: idx }
  })

  let first_entry: ConvexHullEntry | undefined
  const start_click = (event: MouseEvent) => {
    // An independent click starts a new gesture even if it misses every entry.
    if (event.detail !== 2) first_entry = undefined
  }
  $effect(() => wrapper && on(wrapper, `click`, start_click, { capture: true }))
  function handle_point_click({
    metadata: entry,
    event,
  }: ScatterHandlerEvent<ConvexHullEntry>) {
    if (!entry) return
    if (event.detail === 2 && same_entry(first_entry, entry)) {
      void selection.copy_entry_data(entry, { x: event.clientX, y: event.clientY })
      return
    }
    if (event.detail === 1) first_entry = entry
    selection.select_entry(entry)
    if (selection.modal_open) event.stopPropagation()
  }

  const style = $derived(`${hull_style_css(merged_config.colors)}; ${rest.style ?? ``}`)
</script>

<!-- Hover tooltip matching 3D/4D style (content only; container handled by ScatterPlot) -->
{#snippet tooltip(point: ScatterHandlerProps<ConvexHullEntry>)}
  {const entry = $derived(point.metadata)}
  {#if entry}
    <ConvexHullTooltip
      {entry}
      polymorph_stats_map={hull_data.polymorph_stats_map}
      highlight_style={is_highlighted(entry) ? merged_highlight_style : undefined}
      {entry_category}
      tooltip={custom_tooltip} />
  {/if}
{/snippet}

<!-- Dashed guides at x = 0, x = 1 and the y-range bottom, then the linked-view overlay -->
{#snippet user_content({
  x_scale_fn,
  pad,
  height,
  y_scale_fn,
  y_range,
  width,
}: UserContentProps)}
  {const [coord_x_0, coord_x_1, coord_y_0] = $derived([
    x_scale_fn(0),
    x_scale_fn(1),
    y_scale_fn(y_range[0]),
  ])}
  {const stroke = $derived({
    stroke: `var(--scatter-grid-stroke, gray)`,
    'stroke-width': `var(--scatter-grid-width, 0.4)`,
    'stroke-dasharray': `var(--scatter-grid-dash, 4)`,
  })}
  <line y1={pad.t} y2={height - pad.b} x1={coord_x_0} x2={coord_x_0} {...stroke} />
  <line y1={pad.t} y2={height - pad.b} x1={coord_x_1} x2={coord_x_1} {...stroke} />
  <line x1={pad.l} x2={width - pad.r} y1={coord_y_0} y2={coord_y_0} {...stroke} />
  <g class="hull-overlay" pointer-events="none">
    {#each overlay.segments as { from, to, color, dashed }, idx (idx)}
      <line
        x1={x_scale_fn(from.x)}
        y1={y_scale_fn(from.y)}
        x2={x_scale_fn(to.x)}
        y2={y_scale_fn(to.y)}
        stroke={color}
        stroke-width="2"
        stroke-dasharray={dashed ? `6 4` : undefined} />
    {/each}
    {#each overlay.rings as { at, color, label }, idx (idx)}
      {const [ring_x, ring_y] = $derived([x_scale_fn(at.x), y_scale_fn(at.y)])}
      <circle cx={ring_x} cy={ring_y} r="10" fill="none" stroke={color} stroke-width="2" />
      <text
        x={ring_x + 13}
        y={ring_y}
        fill={color}
        dominant-baseline="middle"
        font-size="12"
        font-weight="bold">
        {label ?? ``}
      </text>
    {/each}
  </g>
{/snippet}

<!-- top padding clears the hull title and corner controls; bottom and left stay auto so they
fit the axes' tick labels and titles -->
<ScatterPlot
  {...rest}
  class={[`convex-hull-2d`, rest.class]}
  {style}
  title={title ?? undefined}
  data-has-selection={selected_entry !== null}
  bind:wrapper
  bind:fullscreen
  role="application"
  tabindex={-1}
  {...selection.root_attachments}
  aria-label="Binary convex hull visualization"
  series={scatter_series}
  bind:display
  show_controls={false}
  x_axis={{
    label: elements.length === 2 ? `x in ${elements[0]}₁₋ₓ ${elements[1]}ₓ` : `x`,
    range: [0, 1],
    ticks: 4,
    ...x_axis,
  }}
  y_axis={{ label: `E<sub>form</sub> (eV/atom)`, range: y_domain, ticks: 4, ...y_axis }}
  legend={null}
  color_scale={resolve_color_scale(color_scale, hull_distance_range(plot_entries)).color_scale}
  color_bar={{
    title: `E<sub>above hull</sub> (eV/atom)`,
    bar_style: `width: 220px; height: 16px;`,
    // below the title and buttons where the centered bar doesn't fit between them
    style: `padding-top: clamp(0px, (570px - 100cqw) * 999, ${Math.max(34, title_height) - 8}px)`,
  }}
  tooltip={custom_tooltip === false ? false : tooltip}
  tooltip_exclusions={({ x_scale_fn, y_scale_fn }) => {
    const project = (point: { x: number; y: number }) => ({
      x: x_scale_fn(point.x),
      y: y_scale_fn(point.y),
    })
    // the hull line shows what each entry decomposes into, so it stays readable too
    const facets = show_hull_line
      ? hull_points.slice(1).map((to, idx) => ({ from: hull_points[idx], to }))
      : []
    return [
      ...overlay_rects(overlay, project),
      ...overlay_rects({ segments: facets, rings: [] }, project),
    ]
  }}
  {user_content}
  selected_point={selected_scatter_point}
  on_point_click={handle_point_click}
  on_empty_click={({ x: fraction, event }) => {
    if (fraction >= 0 && fraction <= 1) selection.set_probe([1 - fraction, fraction], event)
  }}
  on_point_hover={(data: ScatterHandlerEvent<ConvexHullEntry> | null) =>
    selection.set_hover(
      data?.metadata
        ? { entry: data.metadata, position: { x: data.event.clientX, y: data.event.clientY } }
        : null,
    )
  }
  padding={{ t: 30 + title_height, r: 30 }}>
  {@render children?.({ model: hull_data.model, highlighted_entries, selected_entry })}
  {@render chrome(null)}
</ScatterPlot>
