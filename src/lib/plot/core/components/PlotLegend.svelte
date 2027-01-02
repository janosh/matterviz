<script lang="ts">
  import { add_alpha } from '#lib/colors/index.ts'
  import { color_interpolator } from '#lib/plot/core/scales.ts'
  import { symbol_map } from '#lib/plot/core/symbols.ts'
  import type { LegendItem, Orientation } from '#lib/plot/core/types.ts'
  import { fill_gradient_def } from '#lib/plot/core/components/FillArea.svelte'
  import PatternDefs from '#lib/plot/core/components/PatternDefs.svelte'
  import type { LegendItemExtent } from '#lib/plot/core/decorations/tracks.ts'
  import {
    get_legend_grid_cells,
    LEGEND_FILTER_THRESHOLD,
    legend_cell_extents,
    suggest_legend_tracks,
  } from '#lib/plot/core/decorations/tracks.ts'
  import { add_legend_source } from '#lib/plot/core/shared-legends.ts'
  import { type FillPattern, resolve_pattern } from '#lib/plot/core/patterns.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { label_to_text } from 'svelte-widgets/utils'
  import {
    symbol as d3_symbol,
    symbolAsterisk,
    symbolCircle,
    symbolPlus,
    symbolTimes,
  } from 'd3-shape'
  import { onDestroy } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'
  import { SvelteSet } from 'svelte/reactivity'

  // Unique instance ID to prevent gradient ID collisions when multiple legends render on the same page
  const instance_id = $props.id()
  // d3 symbols with no interior: the plot paints them by stroke, a fill would be invisible
  const open_symbols = new Set([symbolPlus, symbolTimes, symbolAsterisk])
  // Swatch-sized copy of a series' hatch/texture (half the plot's tile so a 12px box shows
  // a few repeats); ids are scoped per legend instance and item
  const swatch_pattern = (pattern: FillPattern | undefined, color: string, key: string) =>
    pattern ? resolve_pattern(pattern, color, `legend-${instance_id}-${key}`, 0.5) : undefined

  let {
    series_data = [],
    layout = `vertical`,
    layout_tracks = 1,
    wrap = false,
    available_edge_length = Number.POSITIVE_INFINITY,
    item_extents,
    style = ``,
    item_style = ``,
    collapsed_groups = new SvelteSet<string>(),
    group_click = `visibility`,
    on_toggle = () => {},
    on_double_click = () => {},
    on_fill_toggle,
    on_fill_double_click,
    on_group_toggle,
    on_group_double_click,
    on_drag_start = () => {},
    on_drag = () => {},
    on_drag_end = () => {},
    on_pointer_inside,
    on_item_hover,
    active_series_idx = null,
    active_fill_idx = null,
    filterable = true,
    filter_threshold = LEGEND_FILTER_THRESHOLD,
    filter_query = $bindable(``),
    collapse_hidden = true,
    draggable = true,
    shared,
    root_element = $bindable<HTMLDivElement | undefined>(undefined),
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `style`> & {
    series_data: LegendItem[]
    layout?: Orientation
    layout_tracks?: number | `auto` // Number of columns for horizontal, rows for vertical
    // A centred row that wraps at the legend's max-width, each cell at its own width (overrides
    // layout and layout_tracks). Set by the frame for a strip below the plot.
    wrap?: boolean
    // Length available along the layout edge. Infinity keeps all auto tracks on one edge.
    available_edge_length?: number
    // Optional measured grid-cell extents in rendered child order (including group/filter cells).
    item_extents?: readonly (LegendItemExtent | undefined)[]
    style?: string // Inline styles forwarded to wrapper div
    item_style?: string
    // Collapsed group names, toggled in place by the chevrons (seed it to start collapsed)
    collapsed_groups?: SvelteSet<string>
    // Group label click: `visibility` toggles all its series (on_group_toggle), `collapse`
    // expands/collapses it like the chevron (never touching visibility)
    group_click?: `visibility` | `collapse`
    on_toggle?: (series_idx: number) => void
    on_double_click?: (series_idx: number) => void
    on_fill_toggle?: (source_type: `fill_region` | `error_band`, source_idx: number) => void
    on_fill_double_click?: (
      source_type: `fill_region` | `error_band`,
      source_idx: number,
    ) => void
    on_group_toggle?: (group_name: string, series_indices: number[]) => void
    on_group_double_click?: (group_name: string, series_indices: number[]) => void
    on_drag_start?: (event: MouseEvent) => void
    on_drag?: (event: MouseEvent) => void
    // usually the mouseup, but a mousemove with no button held when the mouseup was lost
    on_drag_end?: (event: MouseEvent) => void
    // Whether the pointer is inside the legend (e.g. to hold its placement still)
    on_pointer_inside?: (inside: boolean) => void
    on_item_hover?: (item: LegendItem | null) => void
    active_series_idx?: number | null
    active_fill_idx?: number | null // highlight the fill legend item with this fill_idx
    filterable?: boolean
    filter_threshold?: number
    filter_query?: string
    // Fold hidden series past the first away until the legend is hovered or focused
    collapse_hidden?: boolean
    draggable?: boolean
    // Name of a legend shared with other plots: while a SharedLegend of that name on the page
    // lists this one's entries, this one is not drawn
    shared?: string
    // Bindable reference to the root DOM element for size measurements
    root_element?: HTMLDivElement
  } = $props()

  let is_dragging = $state(false)

  let has_groups = $derived(series_data.some(({ legend_group }) => legend_group != null))
  let show_filter = $derived(filterable && series_data.length >= filter_threshold)

  let legend_grid_cells = $derived(
    get_legend_grid_cells({
      items: series_data.map((item) => ({
        label: label_to_text(item.label),
        legend_group: item.legend_group,
      })),
      collapsed_groups,
      filter_query,
      show_filter,
    }),
  )

  // Model direct grid children in render order without feeding layout through a DOM observer.
  let auto_item_extents = $derived(
    layout_tracks === `auto`
      ? legend_cell_extents(legend_grid_cells, series_data, item_extents)
      : [],
  )

  let resolved_layout_tracks = $derived(
    layout_tracks === `auto`
      ? Math.max(
          1,
          suggest_legend_tracks({
            item_count: auto_item_extents.length,
            orientation: layout,
            available_edge_length,
            item_extents: auto_item_extents,
          }),
        )
      : layout_tracks,
  )

  // Hidden series past the first fold away, so a few shown series out of many keep the legend
  // small; the first hidden one hints at the rest. A single column or wrapped row only: in a
  // grid they would reflow, under a group or filter they have their own controls.
  const tucked_items = $derived.by(() => {
    if (
      !collapse_hidden ||
      has_groups ||
      show_filter ||
      (!wrap && resolved_layout_tracks !== 1)
    )
      return new Set<number>()
    const hidden = series_data.flatMap((item, idx) => (item.visible ? [] : [idx]))
    return new Set(hidden.slice(1))
  })

  // Group header cells look up their members here instead of re-filtering series_data per cell
  // (ungrouped items land under an undefined key no header looks up)
  const items_by_group = $derived(Map.groupBy(series_data, (item) => item.legend_group))

  const group_indices = (items: readonly LegendItem[]): number[] =>
    items.map(({ series_idx }) => series_idx)
  const handle_group_click = (group_name: string, items: readonly LegendItem[]) =>
    on_group_toggle?.(group_name, group_indices(items))

  // Window listeners live only for the duration of a drag
  let drag_controller: AbortController | undefined
  const end_drag = () => {
    drag_controller?.abort()
    drag_controller = undefined
    is_dragging = false
  }
  const finish_drag = (event: MouseEvent) => {
    end_drag()
    on_drag_end(event)
  }
  // Whether the parent holds a hover from this legend: teardown clears only that one, as reading
  // the callback prop while unmounting re-runs callers' stale deriveds
  let hover_reported = false
  const report_item_hover = (item: LegendItem | null): void => {
    hover_reported = item !== null
    on_item_hover?.(item)
  }
  onDestroy(() => {
    end_drag()
    if (hover_reported) on_item_hover?.(null)
  })

  function handle_legend_mouse_down(event: MouseEvent) {
    // Primary button only: a right-click's mouseup can vanish into the context menu
    if (!draggable || event.button !== 0) return
    // Only start drag from non-interactive legend areas
    const target = event.target
    if (target instanceof Element && target.closest(`.legend-item, .legend-group-header`))
      return
    event.preventDefault()
    event.stopPropagation()
    end_drag()
    is_dragging = true
    on_drag_start(event)
    drag_controller = new AbortController()
    const { signal } = drag_controller
    window.addEventListener(
      `mousemove`,
      (move_event) => {
        // A mouseup lost outside the window ends the drag at the next bare move
        if (!(move_event.buttons & 1)) return finish_drag(move_event)
        move_event.preventDefault()
        on_drag(move_event)
      },
      { signal },
    )
    window.addEventListener(`mouseup`, finish_drag, { signal })
  }

  let div_style = $derived(
    (wrap
      ? `display: flex; flex-wrap: wrap;`
      : {
          horizontal: `grid-template-columns: repeat(${resolved_layout_tracks}, auto);`,
          vertical: `grid-template-rows: repeat(${resolved_layout_tracks}, auto); grid-template-columns: auto;${
            resolved_layout_tracks > 1 ? ` grid-auto-flow: column;` : ``
          }`,
        }[layout]) + style,
  )

  const run_item_action = (
    item: LegendItem,
    fill_action: typeof on_fill_toggle,
    series_action: (series_idx: number) => void,
  ): void => {
    report_item_hover(null)
    if (
      item.item_type === `fill` &&
      fill_action &&
      item.fill_source_type &&
      item.fill_source_idx !== undefined
    ) {
      fill_action(item.fill_source_type, item.fill_source_idx)
    } else series_action(item.series_idx)
  }
  const toggle_item = (item: LegendItem): void =>
    run_item_action(item, on_fill_toggle, on_toggle)
  const double_click_item = (item: LegendItem): void =>
    run_item_action(item, on_fill_double_click, on_double_click)

  let anchor = $state<HTMLSpanElement>()
  let listed = $state(true) // a shared legend's entries, till it turns out nothing lists them
  $effect(() => {
    if (!shared) return
    return add_legend_source(shared, {
      anchor,
      items: series_data,
      toggle: toggle_item,
      hover: report_item_hover,
      on_listed: (next) => (listed = next),
    })
  })

  const stop_and_run = (event: Event, action: () => void): void => {
    event.preventDefault()
    event.stopPropagation()
    action()
  }

  const keyboard_activate = (event: KeyboardEvent, action: () => void): void => {
    if (event.key !== `Enter` && event.key !== ` `) return
    event.preventDefault()
    action()
  }

  // Expand/collapse button props: the chevron's, or in `collapse` mode the whole header's
  const collapse_toggle = (group_name: string): HTMLAttributes<HTMLElement> => {
    const is_collapsed = collapsed_groups.has(group_name)
    const toggle = () => {
      if (!collapsed_groups.delete(group_name)) collapsed_groups.add(group_name)
    }
    return {
      onclick: (event) => stop_and_run(event, toggle),
      onkeydown: (event) => keyboard_activate(event, toggle),
      role: `button`,
      tabindex: 0,
      'aria-expanded': !is_collapsed,
      'aria-label': `${is_collapsed ? `Expand` : `Collapse`} group ${label_to_text(group_name)}`,
    }
  }
</script>

{#snippet legend_item(series: LegendItem, indent: boolean = false, tucked = false)}
  {const is_fill_item = $derived(series.item_type === `fill`)}
  {const is_active = $derived(
    is_fill_item
      ? active_fill_idx === series.fill_idx
      : active_series_idx === series.series_idx,
  )}
  <div
    class={[
      `legend-item`,
      {
        // not `hidden`, which Tailwind, Bootstrap 3 and Read the Docs pages don't display
        'is-hidden': !series.visible,
        tucked,
        active: is_active,
        indented: indent,
        'fill-item': is_fill_item,
      },
    ]}
    style={item_style}
    onclick={(event) => stop_and_run(event, () => toggle_item(series))}
    ondblclick={(event) => stop_and_run(event, () => double_click_item(series))}
    onkeydown={(event) => keyboard_activate(event, () => toggle_item(series))}
    onmouseenter={() => report_item_hover(series)}
    onmouseleave={() => report_item_hover(null)}
    onfocus={() => report_item_hover(series)}
    onblur={() => report_item_hover(null)}
    role="button"
    tabindex="0"
    aria-pressed={series.visible}
    aria-label="Toggle visibility for {label_to_text(series.label)}">
    <span
      class="legend-marker"
      style:width={series.display_style.color_scale ? `44px` : undefined}>
      <!-- Color scale gradient swatch -->
      {#if series.display_style.color_scale}
        {const interpolate = $derived(color_interpolator(series.display_style.color_scale))}
        {const gradient_id = $derived(`legend-scale-${instance_id}-${series.series_idx}`)}
        <svg
          width="40"
          height="12"
          viewBox="0 0 40 12"
          class="color-scale-swatch"
          aria-hidden="true">
          <defs>
            <linearGradient id={gradient_id}>
              {#each Array.from({ length: 11 }, (_, idx) => idx / 10) as fraction}
                <stop offset={`${fraction * 100}%`} stop-color={interpolate(fraction)} />
              {/each}
            </linearGradient>
          </defs>
          <rect x="1" y="1" width="38" height="10" rx="2" fill={`url(#${gradient_id})`} />
        </svg>
      {:else if
        is_fill_item && (series.display_style.fill_color || series.display_style.fill_gradient)
      }
        {const gradient = $derived(series.display_style.fill_gradient)}
        {const gradient_id = $derived(`legend-grad-${instance_id}-${series.fill_idx}`)}
        {const fill_color = $derived(
          add_alpha(series.display_style.fill_color ?? `steelblue`, 1),
        )}
        <!-- as in FillArea, the swatch tint goes into the tile so the texture stays legible -->
        {const pattern = $derived(
          gradient
            ? undefined
            : swatch_pattern(
                series.display_style.pattern,
                add_alpha(fill_color, 0.7),
                `fill-${series.fill_idx}`,
              ),
        )}
        <svg width="16" height="12" viewBox="0 0 16 12" class="fill-swatch">
          {#if pattern}
            <defs><PatternDefs patterns={[pattern]} /></defs>
          {/if}
          {#if gradient}
            <defs>{@render fill_gradient_def(gradient_id, gradient)}</defs>
          {/if}
          <rect
            x="1"
            y="1"
            width="14"
            height="10"
            rx="2"
            fill={gradient ? `url(#${gradient_id})` : (pattern?.url ?? fill_color)}
            fill-opacity={pattern ? 1 : 0.7}
            stroke={series.display_style.edge_color ?? `none`}
            stroke-width="1" />
        </svg>
      {:else}
        <!-- Line segment -->
        {#if series.display_style.line_color}
          <svg width="20" height="10" viewBox="0 0 20 10">
            <line
              x1="0"
              y1="5"
              x2="20"
              y2="5"
              stroke={series.display_style.line_color}
              stroke-opacity={series.display_style.line_opacity}
              stroke-width="2"
              stroke-dasharray={series.display_style.line_dash ?? `none`} />
          </svg>
        {/if}

        <!-- Marker symbol: the same d3 outline the plot draws, filled unless the shape is
             a bare set of strokes -->
        {#if series.display_style.symbol_type}
          {const color = $derived(series.display_style.symbol_color ?? `currentColor`)}
          {const shape = $derived(
            symbol_map[series.display_style.symbol_type] ?? symbolCircle,
          )}
          {const stroke_only = $derived(open_symbols.has(shape))}
          {const pattern = $derived(
            stroke_only
              ? undefined
              : swatch_pattern(series.display_style.pattern, color, `${series.series_idx}`),
          )}
          <!-- size(50) reaches +-6.7 for the star and diamond, so the box is 14 wide -->
          <svg width="12" height="12" viewBox="-7 -7 14 14">
            {#if pattern}
              <defs><PatternDefs patterns={[pattern]} /></defs>
            {/if}
            <path
              d={d3_symbol().type(shape).size(50)() ?? ``}
              fill={stroke_only ? `none` : (pattern?.url ?? color)}
              opacity={series.display_style.symbol_opacity}
              stroke={stroke_only ? color : (series.display_style.symbol_stroke ?? `none`)}
              stroke-width="1.5" />
          </svg>
        {/if}
      {/if}
    </span>
    <span class="legend-label">{@html sanitize_label(series.label)}</span>
  </div>
{/snippet}

{#if shared}
  <span bind:this={anchor} style="position: absolute"></span>
{/if}
<!-- a lone entry is for the shared legend only -->
{#if !shared || (!listed && series_data.length > 1)}
  <div
    bind:this={root_element}
    data-export-overlay
    onmousedown={handle_legend_mouse_down}
    onmouseenter={() => on_pointer_inside?.(true)}
    onmouseleave={() => on_pointer_inside?.(false)}
    {...rest}
    style={div_style}
    class={[
      [`legend`, rest.class],
      { draggable, wrap, 'is-dragging': is_dragging, grouped: has_groups },
    ]}>
    {#each legend_grid_cells as cell}
      {#if cell.starts_line}<span class="line-break"></span>{/if}
      {#if cell.kind === `filter`}
        <!-- size=1: its min-width is its natural width, as a column and wrapped alike -->
        <input
          class="legend-filter"
          size="1"
          type="search"
          bind:value={filter_query}
          placeholder="Filter legend"
          aria-label="Filter legend items"
          onclick={(event) => event.stopPropagation()}
          onmousedown={(event) => event.stopPropagation()} />
      {:else if cell.kind === `empty`}
        <span style="padding: var(--plot-legend-item-padding, 1px 8px 1px 3px); opacity: 0.7">
          No legend items
        </span>
      {:else if cell.kind === `group`}
        {const group_items = $derived(items_by_group.get(cell.group) ?? [])}
        {const is_collapsed = $derived(collapsed_groups.has(cell.group))}
        {const group_visible = $derived(group_items.some((item) => item.visible))}
        {const header_toggles = $derived(group_click === `collapse`)}
        <!-- Sibling controls, never nested: in visibility mode the chevron expands and the
           label toggles visibility; in collapse mode the whole header is one expand toggle -->
        <div
          class={[`legend-group-header`, { 'is-hidden': !group_visible }]}
          {...header_toggles ? collapse_toggle(cell.group) : {}}>
          <span
            class={[`group-chevron`, { collapsed: is_collapsed }]}
            {...header_toggles ? { 'aria-hidden': true } : collapse_toggle(cell.group)}>
            ▶
          </span>
          {#if header_toggles}
            <span class="group-label">{@html sanitize_label(cell.group)}</span>
          {:else}
            <span
              class="group-label"
              onclick={(event) =>
                stop_and_run(event, () => handle_group_click(cell.group, group_items))
              }
              ondblclick={(event) =>
                stop_and_run(event, () =>
                  on_group_double_click?.(cell.group, group_indices(group_items)),
                )
              }
              onkeydown={(event) =>
                keyboard_activate(event, () => handle_group_click(cell.group, group_items))
              }
              role="button"
              tabindex="0"
              aria-pressed={group_visible}
              aria-label="Toggle group {label_to_text(cell.group)}">
              {@html sanitize_label(cell.group)}
            </span>
          {/if}
        </div>
      {:else}
        {const series = $derived(series_data[cell.item_idx])}
        {#if series}
          {@render legend_item(
            series,
            series.legend_group != null,
            tucked_items.has(cell.item_idx),
          )}
        {/if}
      {/if}
    {/each}
  </div>
{/if}

<style>
  .legend {
    display: grid;
    gap: 1px 6px; /* row-gap column-gap */
    background-color: var(
      --plot-legend-bg-color,
      light-dark(rgba(255, 255, 255, 0.75), rgba(40, 40, 40, 0.75))
    );
    border: var(--plot-legend-border);
    border-radius: var(--plot-legend-border-radius, var(--border-radius, 3pt));
    font-size: var(--plot-legend-font-size, min(0.8em, 0.59em + 0.42vw));
    max-width: var(--plot-legend-max-width);
    width: fit-content;
    /* cap height so legends with many series don't overflow the plot; scroll the rest.
    % resolves against the (position: relative) plot wrapper's height. */
    max-height: var(--plot-legend-max-height, 80%);
    overflow-y: auto;
    z-index: var(--plot-legend-z-index, 2);
    box-sizing: border-box;
  }
  .legend.draggable {
    cursor: grab;
  }
  .legend.draggable:active {
    cursor: grabbing;
  }
  .legend.is-dragging {
    cursor: move;
    user-select: none;
  }
  .legend-item {
    display: flex;
    align-items: center;
    cursor: pointer;
    white-space: var(--plot-legend-item-white-space, nowrap);
    padding: var(--plot-legend-item-padding, 1px 8px 1px 3px);
    opacity: var(--plot-legend-item-opacity, 1);
    transition: var(
      --plot-legend-item-transition,
      opacity 0.3s ease,
      max-height 0.3s ease,
      max-width 0.3s ease,
      margin 0.3s ease
    );
    color: var(--plot-legend-item-color);
  }
  .legend-filter {
    box-sizing: border-box;
    width: calc(100% - 6px);
    min-width: 10em;
    margin: 3px;
    padding: 1px 5px;
    border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
    border-radius: var(--border-radius, 3pt);
    background: color-mix(in srgb, var(--plot-legend-bg-color, Canvas) 88%, currentColor);
    color: inherit;
    font: inherit;
    line-height: 1.3; /* the page's suits paragraphs */
  }
  /* cells keep their own height in a row (legend_cell_sizes reads them in either layout) */
  .legend.wrap {
    align-items: flex-start;
  }
  .legend.wrap > .legend-filter {
    width: 10em;
  }
  /* an entry wider than the frame ends in an ellipsis: a scrollbar would add height unknown to
     legend_wrap_size. Clipped sideways only, or superscripts lose their tops */
  .legend.wrap > :is(.legend-item, .legend-group-header) {
    box-sizing: border-box;
    max-width: 100%;
  }
  /* :where, so group labels keep their minimum tap width below */
  :where(.legend.wrap) :is(.legend-label, .group-label) {
    min-width: 0;
    overflow-x: clip;
    text-overflow: ellipsis;
  }
  /* a wrapped row starts a line at each group, headed by its label */
  .line-break {
    display: none;
    .legend.wrap > & {
      display: block;
      flex-basis: 100%;
      margin-top: -1px; /* cancels the row gap it adds (see legend_wrap_size) */
    }
  }
  .legend-item.indented {
    padding: var(--plot-legend-item-padding, 0 8px 1px 3px);
    padding-left: var(--plot-legend-group-indent, clamp(3px, 3vw - 6px, 16px));
  }
  .legend-item.is-hidden {
    opacity: var(--plot-legend-item-hidden-opacity, 0.5);
  }
  /* folded away (tucked_items), its row gap cancelled, until the legend is hovered or focused */
  .legend-item.tucked {
    box-sizing: border-box;
    max-height: 0;
    margin-top: -1px;
    overflow: hidden;
    opacity: 0;
    pointer-events: none;
    .legend:not(:hover, :focus-within) > & {
      padding: 0;
    }
  }
  /* a grid would floor that negative margin at 0 and keep a gap per folded row */
  .legend:not(.wrap):has(> .legend-item.tucked) {
    display: flex;
    flex-direction: column;
    > :global(*) {
      flex-shrink: 0;
    }
  }
  /* in a wrapped row it folds sideways too, its column gap cancelled */
  .legend.wrap > .legend-item.tucked {
    max-width: 0;
    margin-top: 0;
    margin-inline-start: -6px;
  }
  .legend:is(:hover, :focus-within) > .legend-item.tucked {
    max-height: 3em;
    max-width: 20em;
    margin: 0;
    opacity: var(--plot-legend-item-hidden-opacity, 0.5);
    pointer-events: auto;
  }
  @media (max-width: 600px) {
    .legend-item {
      padding: var(--plot-legend-item-padding, 1px 5px 1px 2px);
    }
  }
  /* ~21px rows are hard to tap; taller rows cost legend height, which the solver measures */
  @media (pointer: coarse) {
    .legend-item,
    .legend-item.indented,
    .legend-group-header {
      padding-block: 4px;
    }
    :is(.group-label, .group-chevron) {
      min-width: 24px;
      margin-block: -4px;
      padding-block: 4px;
    }
    .group-chevron {
      min-height: 24px;
      box-sizing: border-box;
    }
  }
  .legend-item:hover,
  .legend-item:focus {
    background-color: var(--plot-legend-item-hover-bg-color);
  }
  .legend-item.active {
    box-shadow: inset 2px 0 0 var(--accent-color, currentColor);
  }
  .legend-marker {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    /* same for all items to align the labels; slim enough to sit beside a phone-width plot */
    width: var(--plot-legend-marker-width, min(25px, 7px + 3vw));
    margin: var(--plot-legend-marker-margin, 0 3px 0 0);
    /* Prevent extra space from svg */
    line-height: var(--plot-legend-marker-line-height, 0);
  }
  .legend-marker svg.fill-swatch {
    margin-left: 2px;
  }
  .legend-item.fill-item .legend-marker {
    width: var(--plot-legend-fill-marker-width, 20px);
  }
  /* Group header styles */
  .legend-group-header {
    display: flex;
    align-items: center;
    cursor: pointer;
    white-space: var(--plot-legend-item-white-space, nowrap);
    padding: var(--plot-legend-group-padding, 2px 8px 0 3px);
    font-weight: var(--plot-legend-group-font-weight, 600);
    color: var(--plot-legend-group-color, inherit);
    opacity: var(--plot-legend-group-opacity, 1);
    transition: var(--plot-legend-item-transition, opacity 0.3s ease);
  }
  .legend-group-header.is-hidden {
    opacity: var(--plot-legend-item-hidden-opacity, 0.5);
  }
  .legend-group-header:hover,
  .legend-group-header:focus-within {
    background-color: var(--plot-legend-item-hover-bg-color);
  }
  .group-label {
    flex: 1;
  }
  .group-chevron {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    margin-right: 4px;
    font-size: max(0.6em, 9px);
    transition: transform 0.15s ease;
    transform: rotate(90deg);
  }
  .group-chevron.collapsed {
    transform: rotate(0deg);
  }
  .group-chevron:hover {
    color: var(--accent-color, #4a90d9);
  }
</style>
