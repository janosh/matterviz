<script
  lang="ts"
  generics="Metadata extends Record<string, unknown> = Record<string, unknown>"
>
  import { type BasePlotProps, TreemapControls } from '#lib/plot/index.ts'
  import { format_value } from '#lib/labels.ts'
  import { format_metric } from '#lib/plot/core/utils/hierarchy-chart.ts'
  import ChartShell from '#lib/plot/core/components/ChartShell.svelte'
  import HierarchyShell from '#lib/plot/core/components/HierarchyShell.svelte'
  import type { Rect, Sides } from '#lib/plot/core/layout.ts'
  import { create_settling_tween } from '#lib/plot/core/settling-tween.svelte.ts'
  import { SCALE_DEFAULTS } from '#lib/plot/core/types.ts'
  import type { HierarchyChartProps } from '#lib/plot/core/utils/hierarchy-state.svelte.ts'
  import { HierarchyChartState } from '#lib/plot/core/utils/hierarchy-state.svelte.ts'
  import type { PositionedArc } from '#lib/plot/core/utils/hierarchy-layout.ts'
  import {
    corner_label_lines,
    label_details,
    measure_auto_details,
    measure_treemap_label_block,
    normalize_treemap_label_lines,
    place_treemap_label,
    safe_font_size,
    wrap_label_words,
    type TreemapLabelAlign,
    type TreemapLabelBlock,
    type TreemapLabelFit,
    type TreemapLabelFormatter,
    type TreemapLabelMode,
    type TreemapLabelPlacement,
  } from '#lib/plot/treemap/labels.ts'
  import type { Tiling } from '#lib/plot/treemap/treemap.ts'
  import {
    align_tiling,
    header_strip,
    lerp_rects,
    tile_rects,
    treemap_hover_veil,
  } from '#lib/plot/treemap/treemap.ts'
  import { DEFAULTS } from '#lib/settings.ts'
  import { type Snippet, untrack } from 'svelte'
  import { cubicInOut } from 'svelte/easing'
  import type { HTMLAttributes } from 'svelte/elements'
  import type { TweenOptions } from 'svelte/motion'

  // no outer inset by default: cells tile flush with the container
  const DEFAULT_PADDING: Required<Sides> = { t: 0, b: 0, l: 0, r: 0 }
  const LABEL_MARGIN = 3 // px clearance between label text and cell edges
  const CORNER_LABEL_SCALE = 0.12 // top-left label size per side length of its cell

  let {
    data = $bindable([]),
    value_mode = $bindable(DEFAULTS.treemap.value_mode),
    // descending (unlike Sunburst): squarified tiling reads best largest-first
    sort = `descending`,
    level_lighten = 0,
    min_fraction = $bindable(DEFAULTS.treemap.min_fraction),
    max_children = $bindable(DEFAULTS.treemap.max_children),
    other_label = `Other`,
    max_depth = $bindable(DEFAULTS.treemap.max_depth),
    top_level_gap = $bindable(DEFAULTS.treemap.top_level_gap),
    padding_inner = $bindable(DEFAULTS.treemap.padding_inner),
    padding_top = $bindable(DEFAULTS.treemap.padding_top),
    padding_outer = $bindable(DEFAULTS.treemap.padding_outer),
    show_labels = $bindable(DEFAULTS.treemap.show_labels),
    label_text = $bindable(DEFAULTS.treemap.label_text),
    metric_labels = `never`,
    value_labels = `never`,
    value_unit = ``,
    label_formatter,
    label_fit = `shrink`,
    label_align = `center`,
    label_min_font_size = 6,
    label_max_font_size,
    parent_label_font_size = 14,
    zoom_on_click = $bindable(DEFAULTS.treemap.zoom_on_click),
    zoom_root_id = $bindable(null),
    show_breadcrumbs = $bindable(DEFAULTS.treemap.show_breadcrumbs),
    color_values,
    color_scale = SCALE_DEFAULTS.scheme,
    color_bar = {},
    color_bar_side = `right`,
    tween,
    value_format = `,`,
    title,
    padding = DEFAULT_PADDING,
    legend = {},
    show_legend,
    tooltip,
    cell_content,
    hovered = $bindable(false),
    on_node_click,
    on_node_hover,
    on_zoom,
    controls_open = $bindable(false),
    controls_pane_props,
    fullscreen = $bindable(false),
    controls_extra,
    // show_controls, controls_toggle_props, header_controls and children
    // reach ChartShell through rest
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `children` | `title`> &
    BasePlotProps &
    // data/value semantics, coloring, legend, export and node handlers shared with Sunburst
    HierarchyChartProps<Metadata> & {
      top_level_gap?: number // px gap between the top-level cells of the current view
      padding_inner?: number // px gap between sibling cells below the top level
      padding_top?: number // px header strip on branch cells (0 = no headers)
      padding_outer?: number // px inset of children within their parent (plotly marker.pad)
      // Structured multiline labels; unlike cell_content keeps built-in hover/click/tooltip
      label_formatter?: TreemapLabelFormatter<Metadata>
      // Details below the built-in label. 'auto' preserves the name's size and
      // orientation. A positive integer shows details through that tree depth.
      metric_labels?: TreemapLabelMode // value used for the color scale
      value_labels?: TreemapLabelMode // value used for cell area
      value_unit?: string // suffix for the area value, e.g. LOC
      label_fit?: TreemapLabelFit // shrink and wrap (default), hide, or clip at max size
      // top-left: leaf labels at the cell corner, a label+... suffix on its own dimmer line,
      // names wrapping at word boundaries
      label_align?: TreemapLabelAlign
      label_min_font_size?: number // px floor used by shrink mode
      // px ceiling for leaf/cutoff labels: centered ones fill their cell up to it, top-left
      // ones grow with their cell's size
      label_max_font_size?: number
      parent_label_font_size?: number // px size/ceiling for branch header labels
      // Zoom transition timing (resizes/data swaps snap instantly). `interpolate` and
      // `duration`-as-function are the component's own: the tweened value is a tiling
      tween?: Omit<TweenOptions<Rect[]>, `interpolate` | `duration`> & { duration?: number }
      // Fully replace the default cell rect + labels, including the built-in
      // hover/focus/click + tooltip wiring (re-implement interactivity in the snippet)
      cell_content?: Snippet<[{ arc: PositionedArc<Metadata>; rect: Rect }]>
    } = $props()

  const uid = $props.id()

  // Tree semantics, zoom/hover/legend state and keyboard plumbing are shared with
  // Sunburst. Annotated because the geometry hooks below close over `chart_state` itself
  const chart_state: HierarchyChartState<Metadata> = new HierarchyChartState<Metadata>({
    chart: `treemap`,
    uid,
    default_padding: DEFAULT_PADDING,
    data: () => data,
    layout_options: () => ({
      value_mode,
      sort,
      level_lighten,
      min_fraction,
      max_children,
      other_label,
    }),
    label_text: () => (show_labels ? label_text : null),
    value_format: () => value_format,
    title: () => title,
    padding: () => padding,
    color_values: () => color_values,
    color_scale: () => color_scale,
    color_bar: () => color_bar,
    color_bar_side: () => color_bar_side,
    legend: () => legend,
    show_legend: () => show_legend,
    zoom_on_click: () => zoom_on_click,
    zoom_root_id: () => zoom_root_id,
    set_zoom_root_id: (value) => (zoom_root_id = value),
    set_hovered: (value) => (hovered = value),
    fullscreen: () => fullscreen,
    set_fullscreen: (value) => (fullscreen = value),
    on_node_click: (payload) => on_node_click?.(payload),
    on_node_hover: (payload) => on_node_hover?.(payload),
    on_zoom: (payload) => on_zoom?.(payload),
    visible: (idx) => cell_visible(idx),
    node_center: (idx) => (rects[idx] ? rect_center(rects[idx]) : null),
    legend_points: () => settled_idxs.map((idx) => rect_center(target_rects[idx])),
    // Keyboard zoom unmounts the focused cell (leaf zooms keep it, full-viewport)
    focus_after_zoom: () => chart_state.focus_zoom_child(roving_idx),
  })

  // Re-tile the zoom root's subtree to the full plot area (plotly behavior): projecting one
  // fixed tiling would distort aspect ratios and scale the fixed-px header strips
  let zoom_idx = $derived(chart_state.zoom_root?.node_idx ?? 0)
  let header_font_size = $derived(safe_font_size(parent_label_font_size, 14))
  let details = $derived.by(() => {
    if (
      !show_labels ||
      label_formatter ||
      cell_content ||
      (metric_labels === `never` && value_labels === `never`)
    )
      return null
    const values = metric_labels === `never` ? undefined : chart_state.metric?.values
    const show_value = value_labels !== `never` && !label_text.includes(`value`)
    const unit = value_unit ? ` ${value_unit}` : ``
    return chart_state.arcs.map(({ depth, value }, idx) => {
      const metric = values?.[idx]
      return label_details(
        depth,
        metric == null ? null : format_metric(metric, chart_state.color_field?.format),
        metric_labels,
        show_value ? format_value(value, value_format) + unit : ``,
        value_labels,
      )
    })
  })
  // Only requested detail rows reserve extra space above children. Auto labels
  // never change the tiling, and zero padding still disables the header.
  const header_top = (idx: number) =>
    padding_top > 0 && details?.[idx].required.length
      ? Math.max(padding_top, 2.3 * header_font_size + 4)
      : padding_top
  const header_height = (idx: number) => header_strip(header_top(idx), padding_outer)
  let target_rects = $derived(
    tile_rects(
      chart_state.arcs,
      zoom_idx,
      { width: chart_state.inner_width, height: chart_state.inner_height },
      { top_level_gap, padding_inner, padding_top: header_top, padding_outer },
    ),
  )
  // Rects travel with their arcs: a zoom can change the arc set (bucketing is relative
  // to the zoom root), so tilings must be matched by id rather than by position
  let tiling = $derived<Tiling>({
    rects: target_rects,
    arcs: chart_state.arcs,
    root_idx: zoom_idx,
  })
  // Animate only zoom transitions; resizes, data swaps and padding tweaks snap (a lerp
  // would chase a drag-resize). Keyed on the zoom root's id, not node_idx, which shifts
  // whenever bucketing changes the arc set. untrack reads the options once at init.
  let prev_zoom_id = untrack(() => chart_state.zoom_root?.id ?? null)
  let prev_data = untrack(() => data)
  const rects_tween = create_settling_tween<Tiling>(
    () => tiling,
    untrack(() => ({
      duration: 400,
      easing: cubicInOut,
      ...tween,
      interpolate: (from: Tiling, target: Tiling) => {
        // Realigned once per transition, not per frame
        const { start, end } = align_tiling(from, target)
        return (fraction: number) => ({
          // the camera's end rects are only waypoints: the tween settles on the tiling itself
          rects: fraction >= 1 ? target.rects : lerp_rects(start, end, fraction),
          arcs: target.arcs,
          root_idx: target.root_idx,
        })
      },
    })),
    {
      live: () =>
        (chart_state.zoom_root?.id ?? null) !== prev_zoom_id && data === prev_data
          ? undefined
          : { duration: 0 },
    },
  )
  // Bookkeeping lives outside `live`, which the tween skips while settling (stale prev_*
  // would snap the next zoom back). Created after the tween so `live` reads old values first.
  $effect.pre(() => {
    ;[prev_zoom_id, prev_data] = [chart_state.zoom_root?.id ?? null, data]
  })
  let rects = $derived(rects_tween.current.rects)
  let hover_veil = $derived(
    treemap_hover_veil(chart_state.arcs, rects, chart_state.hovered_idx),
  )

  // Deepest level rendered below the current zoom root (0 = unlimited)
  let depth_cutoff = $derived(
    max_depth > 0 ? (chart_state.zoom_root?.depth ?? 0) + max_depth : Infinity,
  )
  // Whether cell idx shows in a tiling (default: rendered). The zoom root is shown by the
  // breadcrumbs, not a cell, unless it's a leaf (rendered full-viewport instead of a blank
  // chart). Nodes outside the zoomed subtree hold zero rects.
  const cell_visible = (idx: number, cells: readonly Rect[] = rects): boolean => {
    const [arc, rect] = [chart_state.arcs[idx], cells[idx]]
    return (
      Boolean(arc && rect) &&
      arc.depth > 0 &&
      (arc.node_idx !== zoom_idx || arc.is_leaf) &&
      arc.depth <= depth_cutoff &&
      rect.width > 0.5 &&
      rect.height > 0.5
    )
  }
  // Indices of cells visible in a tiling: arcs/rects/node_infos are index-aligned, so no N
  // wrapper objects get rebuilt per tween frame
  const visible_in = (cells: readonly Rect[]): number[] =>
    chart_state.arcs.flatMap((_, idx) => (cell_visible(idx, cells) ? [idx] : []))
  let visible_idxs = $derived(visible_in(rects))

  // Every visible cell is focusable so arrow keys reach tooltips and leaf zooms keep focus
  let roving_idx = $derived(chart_state.roving_idx(visible_idxs[0] ?? null))

  // Rect center in container (pad-offset) pixel space, for tooltip + legend placement
  const rect_center = (rect: Rect): { x: number; y: number } => ({
    x: chart_state.plot_left + rect.x + rect.width / 2,
    y: chart_state.pad.t + rect.y + rect.height / 2,
  })

  // Any cell zooms (plotly semantics), not just branches, so clickability is uniform
  let cells_clickable = $derived(Boolean(on_node_click) || zoom_on_click)

  // Branches with visible children label only their header strip (children cover the rest)
  const is_header = (arc: PositionedArc<Metadata>): boolean =>
    !arc.is_leaf && arc.depth < depth_cutoff
  // Header labels render bold (600) and at their own size ceiling
  let header_font = $derived({ ...chart_state.label_font, font_weight: `600` })
  let leaf_font_size = $derived(
    safe_font_size(label_max_font_size ?? chart_state.label_font.font_size, 11),
  )

  // Per-node label candidates, richest first. A formatter owns its line breaks and runs
  // once per data/option change, never for the (possibly synthetic) depth-0 root.
  let label_lines = $derived(
    chart_state.arcs.map((arc, idx) => {
      if (arc.depth === 0) return []
      if (label_formatter) return [normalize_treemap_label_lines(label_formatter(arc))]
      const { variants } = chart_state.node_infos[idx]
      if (label_align === `top-left` && !is_header(arc)) return corner_label_lines(variants)
      if (label_fit === `clip`) return [normalize_treemap_label_lines(variants[0]?.text)]
      const candidates = variants.map(({ text }) => [{ text }])
      if (label_fit === `shrink` && variants.length) {
        const wrapped = wrap_label_words(variants[0].text)
        if (wrapped.length > 1) candidates.splice(1, 0, wrapped)
      }
      return candidates
    }),
  )
  // Top-left labels start at a size set by their cell: shrinking them all from the maximum, as
  // centered ones do, would turn many sideways just to fit a larger font
  const leaf_size = (idx: number): number => {
    if (label_align !== `top-left`) return leaf_font_size
    const { width, height } = target_rects[idx]
    // whole px, so that cells share cached text measurements
    const cell_size = Math.round(CORNER_LABEL_SCALE * Math.sqrt(width * height))
    return Math.min(leaf_font_size, Math.max(chart_state.label_font.font_size, cell_size))
  }
  // Measure wrap alternatives once per font/size change, never per tween frame.
  type LabelChoice = TreemapLabelBlock & {
    required?: TreemapLabelBlock[]
    optional?: TreemapLabelBlock[]
  }
  let label_blocks: LabelChoice[][] = $derived(
    label_lines.map((candidates, idx) => {
      const header = is_header(chart_state.arcs[idx])
      const font = header ? header_font : chart_state.label_font
      const font_size = header ? header_font_size : leaf_size(idx)
      const min_size = label_fit === `shrink` ? label_min_font_size : font_size
      const measure = (lines: TreemapLabelBlock[`lines`]) =>
        measure_treemap_label_block(lines, font_size, font, min_size)
      const extra = details?.[idx]
      if (!extra || !(extra.required.length || extra.optional.length))
        return candidates.map(measure)
      const optional = measure_auto_details(extra.optional, font)
      return candidates.map((lines) => ({
        ...measure(lines),
        required: extra.required.map((suffix) => measure([...lines, ...suffix])),
        optional,
      }))
    }),
  )

  // Label placement for a cell, null = hidden. Branch cells label their header strip;
  // leaves (and branches at the depth cutoff) center it, rotating 90° in thin tall cells.
  function place_label(idx: number): TreemapLabelPlacement | null {
    const header = is_header(chart_state.arcs[idx])
    const fit = (name: LabelChoice, block: TreemapLabelBlock = name) =>
      place_treemap_label({
        rect: rects[idx],
        block,
        name,
        optional: name.optional,
        header,
        fit: label_fit,
        min_font_size: label_min_font_size,
        header_height: header_height(idx),
        margin: LABEL_MARGIN,
        align: label_align,
      })
    let best: TreemapLabelPlacement | null = null
    let selected: LabelChoice | undefined
    for (const block of label_blocks[idx]) {
      // Compare the full label with its wrapped form before dropping to a shorter
      // variant. Top-left candidates are already ordered by preference.
      if (best && block.lines.length === 1) break
      const placement = fit(block)
      if (!placement || (best && placement.font_size <= best.font_size)) continue
      best = placement
      selected = block
      if (label_align === `top-left` || placement.font_size === block.font_size) break
    }
    if (!best || !selected) return null
    let required: TreemapLabelPlacement | null = null
    for (const block of selected.required ?? []) {
      const placement = fit(selected, block)
      if (placement && (!required || placement.font_size > required.font_size))
        required = placement
      if (required?.font_size === block.font_size) break
    }
    return required ?? best
  }

  // Even a fitted label's blurred halo can extend beyond its cell.
  const clip_label = (idx: number) =>
    label_fit === `clip` || chart_state.node_infos[idx].label_halo
  const label_clip_id = (idx: number) => `treemap-label-clip-${uid}-${idx}`
  const label_clip_rect = (idx: number, header: boolean): Rect => {
    const rect = rects[idx]
    const inset = 1
    const clip_height = header ? Math.min(rect.height, header_height(idx)) : rect.height
    return {
      x: rect.x + inset,
      y: rect.y + inset,
      width: Math.max(0, rect.width - 2 * inset),
      height: Math.max(0, clip_height - 2 * inset),
    }
  }
  // Defs and visible text share these placements to avoid duplicate fitting per frame
  let label_placements = $derived(new Map(visible_idxs.map((idx) => [idx, place_label(idx)])))

  // Cells visible in the settled tiling: stable during zoom tweens, with the same rule as
  // rendering so hidden cells neither repel the legend nor tint the chrome
  let settled_idxs = $derived(visible_in(target_rects))
  // The chrome floats over the cells, so its icons take the color of the top-most cell
  // (parents paint first, so the last hit) under the top-right corner. Probes the settled
  // tiling: tweened rects re-ran this ~24x per zoom and flickered the icons (a cell still
  // collapsed in the tween's start frame was skipped).
  let chrome_color = $derived.by(() => {
    if (chart_state.has_title) return undefined // the chrome sits beside the title
    const [probe_x, probe_y] = [chart_state.inner_width - 1, 1]
    const hit_idx = settled_idxs.findLast((idx) => {
      const { x, y, width, height } = target_rects[idx]
      return probe_x >= x && probe_x <= x + width && probe_y >= y && probe_y <= y + height
    })
    const label_fill =
      hit_idx === undefined ? undefined : chart_state.node_infos[hit_idx]?.label_fill
    // label_fill already accounts for pattern backdrops and translucent fills
    return label_fill === `currentColor` ? undefined : label_fill
  })
</script>

<ChartShell
  empty={Array.isArray(data) && !data.length}
  chart_class="treemap"
  css_prefix="treemap"
  {chrome_color}
  css_var_fallbacks={{ flex: `1 1 auto`, bg: `transparent` }}
  bind:wrapper={chart_state.wrapper}
  bind:width={chart_state.width}
  bind:height={chart_state.height}
  bind:fullscreen
  export_sources={chart_state.export_sources}
  {...rest}
>
  {#snippet controls(toggle_props, show_controls)}
    <TreemapControls
      chart="treemap"
      {toggle_props}
      pane_props={controls_pane_props}
      {show_controls}
      bind:controls_open
      bind:value_mode
      bind:max_depth
      bind:top_level_gap
      bind:padding_inner
      bind:padding_top
      bind:padding_outer
      bind:min_fraction
      bind:max_children
      bind:show_labels
      bind:label_text
      bind:zoom_on_click
      bind:show_breadcrumbs
    >
      {@render controls_extra?.({ zoom_root_id })}
    </TreemapControls>
  {/snippet}

  {#snippet body()}
    <HierarchyShell
      {chart_state}
      aria_label={rest[`aria-label`] ?? `Treemap chart`}
      chart_transform={`translate(${chart_state.plot_left}, ${chart_state.pad.t})`}
      {show_breadcrumbs}
      dblclick_target="svg"
      {tooltip}
    >
      {#snippet extra_defs()}
        {#if show_labels && !cell_content}
          {#each visible_idxs.filter(clip_label) as idx (idx)}
            {@const label = label_placements.get(idx)}
            {#if label}
              <clipPath id={label_clip_id(idx)}>
                <rect {...label_clip_rect(idx, label.header)} />
              </clipPath>
            {/if}
          {/each}
        {/if}
      {/snippet}

      {#snippet marks()}
        <!-- Cells: pre-order document order paints parents first, children on top -->
        <g class="cells">
          {#each visible_idxs as idx (idx)}
            {@const rect = rects[idx]}
            {#if cell_content}
              {@render cell_content({ arc: chart_state.arcs[idx], rect })}
            {:else}
              {@const info = chart_state.node_infos[idx]}
              {@const { fill, opacity } = chart_state.node_paint(idx)}
              <!-- a per-node boolean: a moved tab stop re-runs two nodes' attributes, not all -->
              {@const tab_stop = idx === roving_idx}
              <!-- svelte-ignore a11y_no_static_element_interactions, a11y_no_noninteractive_tabindex -->
              <rect
                x={rect.x}
                y={rect.y}
                width={rect.width}
                height={rect.height}
                data-treemap-node-idx={idx}
                {fill}
                fill-opacity={opacity}
                role={cells_clickable ? `button` : undefined}
                tabindex={tab_stop ? 0 : -1}
                aria-label={info.aria}
                style:cursor={cells_clickable ? `pointer` : `default`}
              />
            {/if}
          {/each}
        </g>

        {#if hover_veil && !cell_content}
          <path
            class="hover-veil"
            d={hover_veil}
            fill="var(--page-bg, white)"
            opacity="0.7"
            pointer-events="none"
          />
        {/if}

        <!-- Selectable cell labels; data-treemap-node-idx forwards hover/click to the cell -->
        {#if show_labels && !cell_content}
          <g>
            {#each visible_idxs as idx (idx)}
              {@const lbl = label_placements.get(idx)}
              {#if lbl}
                <!-- Clip this untransformed wrapper: clipping rotated text rotates the clip -->
                {@const { label_fill, label_halo } = chart_state.node_infos[idx]}
                {@const label_opacity = chart_state.node_dim(idx).label_opacity}
                {#snippet label_lines(halo: boolean)}
                  {#each lbl.lines as line}
                    <!-- On the tspan: WebKit doesn't inherit dominant-baseline from <text> -->
                    <tspan
                      class={line.class}
                      x={lbl.x}
                      y={line.y}
                      dominant-baseline="central"
                      font-size={lbl.font_size * line.font_scale}
                      font-weight={line.font_weight}
                      opacity={line.opacity}
                      fill={halo ? undefined : line.fill}
                    >
                      {line.text}
                    </tspan>
                  {/each}
                {/snippet}
                <g clip-path={clip_label(idx) ? `url(#${label_clip_id(idx)})` : undefined}>
                  {#if label_halo}
                    <!-- Blurred halo for legibility over patterns (style: may be a CSS var) -->
                    <text
                      class={['cell-label', 'halo', { header: lbl.header, start: lbl.start }]}
                      aria-hidden="true"
                      x={lbl.x}
                      y={lbl.lines[0].y}
                      transform={lbl.transform}
                      font-size={lbl.font_size}
                      style="fill: {label_halo}; stroke: {label_halo}"
                      style:opacity={label_opacity}
                    >
                      {@render label_lines(true)}
                    </text>
                  {/if}
                  <text
                    class={['cell-label', { header: lbl.header, start: lbl.start }]}
                    data-treemap-node-idx={idx}
                    x={lbl.x}
                    y={lbl.lines[0].y}
                    transform={lbl.transform}
                    style:fill="var(--treemap-label-color, {label_fill})"
                    fill-opacity={label_opacity}
                    font-size={lbl.font_size}
                    style:cursor={cells_clickable ? `pointer` : `text`}
                  >
                    {@render label_lines(false)}
                  </text>
                </g>
              {/if}
            {/each}
          </g>
        {/if}
      {/snippet}
    </HierarchyShell>
  {/snippet}
</ChartShell>

<style>
  /* fully :global: wrapper, breadcrumbs and svg belong to ChartShell/HierarchyShell.
  plotly-pathbar look: overlapping chevron segments. Opaque background since a
  translucent one would be illegible over dark cells */
  :global(.treemap .breadcrumb) {
    background: var(--treemap-btn-bg, light-dark(#e3e6ea, #33383f));
    color: inherit;
    border: none;
    padding: var(--treemap-breadcrumbs-padding, 0 14px 0 12px);
    cursor: pointer;
    font: inherit;
    clip-path: polygon(
      0 0,
      calc(100% - 7px) 0,
      100% 50%,
      calc(100% - 7px) 100%,
      0 100%,
      7px 50%
    );
  }
  :global(.treemap .breadcrumb:first-child) {
    border-radius: 3pt 0 0 3pt;
    padding-inline-start: 8px;
    clip-path: polygon(0 0, calc(100% - 7px) 0, 100% 50%, calc(100% - 7px) 100%, 0 100%);
  }
  :global(.treemap .breadcrumb:hover:not(:disabled)) {
    background: var(--treemap-btn-hover-bg, light-dark(#d0d5db, #454b54));
  }
  /* inset focus ring: native outlines get clipped by the chevron clip-path and
  hidden under the next overlapped segment */
  :global(.treemap .breadcrumb:focus-visible) {
    position: relative;
    z-index: 1;
    outline: none;
    box-shadow: inset 0 0 0 2px var(--accent-color, Highlight);
  }
  :global(.treemap .breadcrumbs) {
    position: absolute;
    top: var(--treemap-breadcrumbs-top, 5pt);
    left: var(--treemap-breadcrumbs-left, 8px);
    z-index: 9;
    display: flex;
    align-items: stretch;
    flex-wrap: wrap;
    max-width: 75%;
    font-size: var(--treemap-breadcrumbs-font-size, 0.85em);
  }
  /* negative gap: each chevron tip tucks into the next segment's left notch */
  :global(.treemap .breadcrumb + .breadcrumb) {
    margin-left: -6px;
  }
  :global(.treemap .breadcrumb:disabled) {
    cursor: default;
    font-weight: bold;
  }
  :global(.treemap svg[role='application']) {
    width: var(--treemap-svg-width, 100%);
    height: var(--treemap-svg-height, 100%);
    overflow: var(--treemap-svg-overflow, visible);
    font-size: var(--treemap-font-size, 11px);
  }
  .cells rect {
    /* stroke via CSS: var() in SVG presentation attributes is unreliable. Without
    dividers same-color siblings blend (gaps show the parent's identical fill). Not
    --plot-bg, which is often semi-transparent and near-invisible as a line */
    stroke: var(--treemap-cell-stroke, light-dark(white, #16181d));
    stroke-width: var(--treemap-cell-stroke-width, 1);
    rx: var(--treemap-cell-radius, 0);
    transition: fill-opacity 0.15s ease;
  }
  .cells rect:hover {
    filter: brightness(var(--treemap-hover-brightness, 1.08));
  }
  .cell-label {
    text-anchor: middle;
    /* Canvas measures proportional digits even when the page uses tabular numbers. */
    font-variant-numeric: normal;
    /* selectable so labels can be copied; clicks reach the cell via data-treemap-node-idx */
    -webkit-user-select: text;
    user-select: text;
  }
  .cell-label.start {
    text-anchor: start;
  }
  .cell-label.header {
    font-weight: 600;
  }
  .cell-label.halo {
    /* slightly see-through so the texture still reads as continuing under the label */
    opacity: 0.9;
    filter: blur(var(--treemap-label-halo-blur, 1px));
    stroke-width: 0.4em;
    stroke-linejoin: round;
    pointer-events: none;
    -webkit-user-select: none;
    user-select: none;
  }
</style>
