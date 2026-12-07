<script lang="ts" generics="Datum = unknown">
  import {
    type FacetAxisModes,
    type FacetAxisRanges,
    type FacetAxisVisibilityModes,
    type FacetKey,
    type FacetPanel,
    type FacetPanelContext,
    type FacetPanelLayoutReport,
    type FacetSharedBandContext,
    type FacetSharedBandSizes,
    type ResolvedFacetGridGeometry,
    FACET_AXES,
    assign_facet_panels,
    compute_facet_geometry,
    propagate_facet_range,
    reconcile_facet_padding,
    reconcile_facet_ranges,
    resolve_facet_axis_visibility,
  } from '#lib/plot/core/facets.ts'
  import { is_valid_range } from '#lib/plot/core/shared-axes.ts'
  import { observe_size } from '#lib/plot/core/utils.ts'
  import type { Rect } from '#lib/plot/core/layout.ts'
  import type { Snippet } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'
  import ChartHeaderControls, { EXPORT_ONLY } from './ChartHeaderControls.svelte'
  import type { ExportProps, ExportSources } from 'svelte-widgets/export'
  import { SvelteMap } from 'svelte/reactivity'

  let {
    panels,
    columns,
    rows,
    gap = 0,
    row_gap = gap,
    column_gap = gap,
    shared_bands = {},
    axis_modes = {},
    axis_visibility = {},
    children,
    title,
    legend,
    color_bar,
    export_formats,
    export_filename = `facet-grid`,
    on_export,
    export_sources,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `children` | `title`> & {
    // Panels to lay out, each with a unique key, its data and optional explicit row, column and spans
    panels: readonly FacetPanel<Datum>[]
    // Number of panel columns; panels without an explicit position fill rows left to right
    columns: number
    // Number of rows; unset uses as many as the panels need
    rows?: number
    // Space in px between neighboring panels, the default for `row_gap` and `column_gap`
    gap?: number
    // Vertical space in px between rows (defaults to `gap`)
    row_gap?: number
    // Horizontal space in px between columns (defaults to `gap`)
    column_gap?: number
    // Sizes in px of the title band above and the legend and color bar bands beside the panels
    shared_bands?: FacetSharedBandSizes
    // Per axis (x, x2, y, y2): `shared` range across all panels, `free` per panel, or shared per `row` or `col`
    axis_modes?: Partial<FacetAxisModes>
    // Per axis: which panels draw it, `outer` edge only, `inner`, `all` or `none` (default `auto` follows axis_modes)
    axis_visibility?: FacetAxisVisibilityModes
    // Snippet rendered once per panel, given its key, data, rect and `facet_layout` for a child plot
    children?: Snippet<[FacetPanelContext<Datum>]>
    // Snippet filling the shared title band, which needs `shared_bands.title_height` above 0
    title?: Snippet<[FacetSharedBandContext]>
    // Snippet filling the shared legend band beside the panels, which needs `shared_bands.legend_width` above 0
    legend?: Snippet<[FacetSharedBandContext]>
    // Snippet filling the shared color bar band beside the panels, which needs `shared_bands.color_bar_width` above 0
    color_bar?: Snippet<[FacetSharedBandContext]>
    // Serializers for the data behind all panels (CSV, JSON, ...), which the grid cannot read
    // off panels it only lays out: offered beside its images under "Export all panels"
    export_sources?: ExportSources
  } & ExportProps = $props()

  let [grid_width, grid_height] = $state([0, 0])
  const layout_reports = new SvelteMap<FacetKey, FacetPanelLayoutReport>()
  const range_overrides = new SvelteMap<FacetKey, FacetAxisRanges>()
  type PanelCallbacks = Pick<FacetPanelContext<Datum>, `report_layout` | `update_range`>
  const panel_callbacks = new SvelteMap<FacetKey, PanelCallbacks>()
  // Per key, the last context and the panel layout it was built from: one panel's pan
  // re-resolves every panel's ranges, but only panels whose ranges moved get a new context
  // (and re-lay themselves out against it)
  const context_memo = new Map<
    FacetKey,
    { panel: object; context: FacetPanelContext<Datum> }
  >()

  const layout = $derived(assign_facet_panels(panels, columns, rows))
  const active_shared_bands = $derived.by((): FacetSharedBandSizes => {
    const require_size = (
      slot: Snippet<[FacetSharedBandContext]> | undefined,
      name: `title_height` | `legend_width` | `color_bar_width`,
    ): number | undefined => {
      const value = shared_bands[name]
      if (!slot) return undefined
      if (!Number.isFinite(value) || (value ?? 0) <= 0) {
        throw new RangeError(
          `FacetGrid ${name} must be a finite positive number when its slot is present, got ${value}`,
        )
      }
      return value
    }
    return {
      title_height: require_size(title, `title_height`),
      legend_width: require_size(legend, `legend_width`),
      color_bar_width: require_size(color_bar, `color_bar_width`),
      gap: shared_bands.gap,
    }
  })
  const keyed_reports = $derived(
    [...layout_reports.entries()].map(([key, report]) => ({ key, ...report })),
  )
  const keyed_range_overrides = $derived(
    [...range_overrides.entries()].map(([key, ranges]) => ({ key, ranges })),
  )
  const resolved_padding = $derived(reconcile_facet_padding(layout, keyed_reports))
  const resolved_ranges = $derived(
    reconcile_facet_ranges(layout, keyed_reports, axis_modes, keyed_range_overrides),
  )
  const has_resolved_padding = $derived(Object.keys(resolved_padding).length > 0)
  const panel_layouts = $derived(
    layout.panels.map((panel) => {
      const vis = resolve_facet_axis_visibility(panel, layout, axis_modes, axis_visibility)
      return {
        ...panel,
        axis_visibility: vis,
        padding: has_resolved_padding
          ? {
              t: vis.x2 ? (resolved_padding.t ?? 0) : 0,
              b: vis.x ? (resolved_padding.b ?? 0) : 0,
              l: vis.y ? (resolved_padding.l ?? 0) : 0,
              r: vis.y2 ? (resolved_padding.r ?? 0) : 0,
            }
          : {},
      }
    }),
  )
  const zero_rect = () => ({ x: 0, y: 0, width: 0, height: 0 })
  const base_geometry = $derived.by((): ResolvedFacetGridGeometry => {
    if (grid_width <= 0 || grid_height <= 0) {
      return {
        panel_grid: zero_rect(),
        panels: layout.panels.map(({ key }) => ({ key, rect: zero_rect() })),
        ...(title && { title: { band: `title`, rect: zero_rect() } }),
        ...(legend && { legend: { band: `legend`, rect: zero_rect() } }),
        ...(color_bar && { color_bar: { band: `color_bar`, rect: zero_rect() } }),
      }
    }
    return compute_facet_geometry(layout, {
      width: grid_width,
      height: grid_height,
      row_gap,
      column_gap,
      shared_bands: active_shared_bands,
    })
  })
  const panel_tracks = $derived.by(() => {
    const { width, height } = base_geometry.panel_grid
    const track_sizes = (horizontal: boolean): number[] => {
      const count = horizontal ? layout.columns : layout.rows
      const extent = horizontal ? width : height
      const track_gap = horizontal ? column_gap : row_gap
      if (count === 0 || extent <= 0) return Array<number>(count).fill(0)
      const starts = Array<number>(count).fill(0)
      const ends = Array<number>(count).fill(0)
      for (const panel of panel_layouts) {
        const start_idx = horizontal ? panel.column : panel.row
        const end_idx = start_idx + (horizontal ? panel.column_span : panel.row_span) - 1
        const start_pad = (horizontal ? panel.padding.l : panel.padding.t) ?? 0
        const end_pad = (horizontal ? panel.padding.r : panel.padding.b) ?? 0
        starts[start_idx] = Math.max(starts[start_idx], start_pad)
        ends[end_idx] = Math.max(ends[end_idx], end_pad)
      }
      const fixed_sizes = starts.map((start, track_idx) => start + ends[track_idx])
      const fixed_total = fixed_sizes.reduce((total, size) => total + size, 0)
      const core_size = Math.max(0, (extent - track_gap * (count - 1) - fixed_total) / count)
      return fixed_sizes.map((fixed_size) => fixed_size + core_size)
    }
    return { columns: track_sizes(true), rows: track_sizes(false) }
  })
  const resolved_geometry = $derived.by((): ResolvedFacetGridGeometry => {
    if (grid_width <= 0 || grid_height <= 0) return base_geometry
    const { panel_grid } = base_geometry
    const sum = (sizes: number[]): number => sizes.reduce((total, size) => total + size, 0)
    const track_offset = (start: number, sizes: number[], idx: number, track_gap: number) =>
      start + sum(sizes.slice(0, idx)) + track_gap * idx
    const track_span = (sizes: number[], track_idx: number, span: number, track_gap: number) =>
      sum(sizes.slice(track_idx, track_idx + span)) + track_gap * (span - 1)
    return {
      ...base_geometry,
      panels: panel_layouts.map((panel) => ({
        key: panel.key,
        rect: {
          x: track_offset(panel_grid.x, panel_tracks.columns, panel.column, column_gap),
          y: track_offset(panel_grid.y, panel_tracks.rows, panel.row, row_gap),
          width: track_span(panel_tracks.columns, panel.column, panel.column_span, column_gap),
          height: track_span(panel_tracks.rows, panel.row, panel.row_span, row_gap),
        },
      })),
    }
  })

  const normalize_report = (
    key: FacetKey,
    report: FacetPanelLayoutReport,
  ): FacetPanelLayoutReport => {
    const ranges: FacetAxisRanges = {}
    for (const axis of FACET_AXES) {
      const range = report.ranges?.[axis]
      if (range === undefined) continue
      if (!is_valid_range(range)) {
        throw new TypeError(
          `Invalid ${axis} layout range from facet "${key}": ${String(range)}`,
        )
      }
      ranges[axis] = [range[0], range[1]]
    }
    return {
      ...(report.padding && { padding: { ...report.padding } }),
      ...(report.ranges && { ranges }),
    }
  }

  const ranges_equal = (left?: FacetAxisRanges, right?: FacetAxisRanges): boolean =>
    FACET_AXES.every(
      (axis) =>
        Object.is(left?.[axis]?.[0], right?.[axis]?.[0]) &&
        Object.is(left?.[axis]?.[1], right?.[axis]?.[1]),
    )

  const reports_equal = (
    left: FacetPanelLayoutReport | undefined,
    right: FacetPanelLayoutReport,
  ): boolean =>
    Boolean(left) &&
    ([`t`, `b`, `l`, `r`] as const).every((side) =>
      Object.is(left?.padding?.[side], right.padding?.[side]),
    ) &&
    ranges_equal(left?.ranges, right.ranges)

  const preserve_resolved_echoes = (
    key: FacetKey,
    report: FacetPanelLayoutReport,
  ): FacetPanelLayoutReport => {
    const previous = layout_reports.get(key)
    if (!previous) return report
    const padding = report.padding ? { ...report.padding } : undefined
    for (const side of [`t`, `b`, `l`, `r`] as const) {
      const incoming = padding?.[side]
      const previous_value = previous.padding?.[side]
      if (
        padding &&
        incoming !== undefined &&
        previous_value !== undefined &&
        !Object.is(incoming, previous_value) &&
        Object.is(incoming, resolved_padding[side])
      ) {
        padding[side] = previous_value
      }
    }

    const ranges = report.ranges ? { ...report.ranges } : undefined
    const panel_ranges = resolved_ranges.find((entry) => entry.key === key)?.ranges
    for (const axis of FACET_AXES) {
      const incoming = ranges?.[axis]
      const previous_range = previous.ranges?.[axis]
      const resolved_range = panel_ranges?.[axis]
      if (
        incoming &&
        previous_range &&
        resolved_range &&
        (incoming[0] !== previous_range[0] || incoming[1] !== previous_range[1]) &&
        incoming[0] === resolved_range[0] &&
        incoming[1] === resolved_range[1]
      ) {
        ranges[axis] = previous_range
      }
    }
    return { ...(padding && { padding }), ...(ranges && { ranges }) }
  }

  // Stable callback identities and value equality make repeated layout reports a no-op.
  // Resolved echoes retain intrinsic reports; range updates atomically update the linked group.
  const create_panel_callbacks = (key: FacetKey): PanelCallbacks => ({
    report_layout: (report): void => {
      if (!layout.panels.some((panel) => panel.key === key)) return
      const normalized = preserve_resolved_echoes(key, normalize_report(key, report))
      if (!reports_equal(layout_reports.get(key), normalized)) {
        layout_reports.set(key, normalized)
      }
    },
    update_range: (axis, range): void => {
      if (!layout.panels.some((panel) => panel.key === key)) return
      const next = propagate_facet_range(
        layout,
        keyed_range_overrides,
        key,
        axis,
        range,
        axis_modes,
      )
      for (const entry of next) {
        if (Object.keys(entry.ranges).length === 0) range_overrides.delete(entry.key)
        else if (!ranges_equal(range_overrides.get(entry.key), entry.ranges))
          range_overrides.set(entry.key, entry.ranges)
      }
    },
  })

  // Keep all per-panel state and callback identities bounded to the active panel keys.
  const sync_panel_keys = (): void => {
    const current_keys = new Set(layout.panels.map(({ key }) => key))
    for (const { key } of layout.panels) {
      if (!panel_callbacks.has(key)) panel_callbacks.set(key, create_panel_callbacks(key))
    }
    for (const state of [layout_reports, range_overrides, panel_callbacks, context_memo]) {
      for (const key of state.keys()) if (!current_keys.has(key)) state.delete(key)
    }
  }

  // Effects do not run during SSR, so seed callbacks synchronously for the initial panel set.
  sync_panel_keys()
  $effect.pre(sync_panel_keys)

  const same_rect = (left: Rect, right: Rect): boolean =>
    ([`x`, `y`, `width`, `height`] as const).every((side) => left[side] === right[side])
  const contexts = $derived(
    panel_layouts.map((panel): FacetPanelContext<Datum> => {
      const callbacks = panel_callbacks.get(panel.key)
      if (!callbacks) throw new Error(`Missing callback state for facet "${panel.key}"`)
      const rect =
        resolved_geometry.panels.find((entry) => entry.key === panel.key)?.rect ?? zero_rect()
      const ranges = resolved_ranges.find((entry) => entry.key === panel.key)?.ranges ?? {}
      const memo = context_memo.get(panel.key)
      if (
        memo?.panel === panel &&
        memo.context.update_range === callbacks.update_range &&
        same_rect(memo.context.rect, rect) &&
        ranges_equal(memo.context.ranges, ranges)
      )
        return memo.context
      const context = { ...panel, rect, ranges, ...callbacks }
      context_memo.set(panel.key, { panel, context })
      return context
    }),
  )

  let previous_linked_group_signature: string | undefined
  // Existing zoom overrides encode the groups active when the update occurred. Clear them
  // after panels move or modes change rather than applying an old row/column group incorrectly.
  $effect(() => {
    const next_signature = JSON.stringify({
      modes: FACET_AXES.map((axis) => axis_modes[axis] ?? `shared`),
      panels: layout.panels.map(({ key, row, column, row_span, column_span }) => [
        key,
        row,
        column,
        row_span,
        column_span,
      ]),
    })
    const prev = previous_linked_group_signature
    if (prev !== undefined && prev !== next_signature) range_overrides.clear()
    previous_linked_group_signature = next_signature
  })

  const root_columns = $derived(
    [
      `minmax(0, 1fr)`,
      ...(legend ? [`${active_shared_bands.legend_width}px`] : []),
      ...(color_bar ? [`${active_shared_bands.color_bar_width}px`] : []),
    ].join(` `),
  )
  const root_rows = $derived(
    title ? `${active_shared_bands.title_height}px minmax(0, 1fr)` : `minmax(0, 1fr)`,
  )
  const content_row = $derived(title ? 2 : 1)
  const color_bar_column = $derived(legend ? 3 : 2)
  const observe_grid_size = observe_size<HTMLDivElement>(({ width, height }) => {
    grid_width = width
    grid_height = height
  })
</script>

<div
  {@attach observe_grid_size}
  {...rest}
  class={[`facet-grid`, rest.class]}
  style:grid-template-columns={root_columns}
  style:grid-template-rows={root_rows}
  style:row-gap={title ? `${active_shared_bands.gap ?? 0}px` : `0`}
  style:column-gap={legend || color_bar ? `${active_shared_bands.gap ?? 0}px` : `0`}
>
  {#if title && resolved_geometry.title}
    <div
      class="facet-grid-title"
      data-facet-slot="title"
      style:grid-row="1"
      style:grid-column="1 / -1"
    >
      {@render title(resolved_geometry.title)}
    </div>
  {/if}
  <div
    class="facet-grid-panels"
    data-rows={layout.rows}
    data-columns={layout.columns}
    style:grid-row={content_row}
    style:grid-column="1"
    style:grid-template-columns={panel_tracks.columns.map((size) => `${size}px`).join(` `)}
    style:grid-template-rows={panel_tracks.rows.map((size) => `${size}px`).join(` `) || `none`}
    style:row-gap={`${row_gap}px`}
    style:column-gap={`${column_gap}px`}
  >
    {#each contexts as context (context.key)}
      <div
        class="facet-grid-panel"
        data-facet-key={context.key}
        data-row={context.row}
        data-column={context.column}
        style:grid-row={`${context.row + 1} / span ${context.row_span}`}
        style:grid-column={`${context.column + 1} / span ${context.column_span}`}
      >
        {@render children?.(context)}
      </div>
    {/each}
  </div>
  {#if legend && resolved_geometry.legend}
    <div
      class="facet-grid-legend"
      data-facet-slot="legend"
      style:grid-row={content_row}
      style:grid-column="2"
    >
      {@render legend(resolved_geometry.legend)}
    </div>
  {/if}
  {#if color_bar && resolved_geometry.color_bar}
    <div
      class="facet-grid-color-bar"
      data-facet-slot="color_bar"
      style:grid-row={content_row}
      style:grid-column={color_bar_column}
    >
      {@render color_bar(resolved_geometry.color_bar)}
    </div>
  {/if}
  <!-- each panel exports itself (top right); this exports the whole grid, top left -->
  <ChartHeaderControls
    show_controls={{ ...EXPORT_ONLY, style: `right: auto; left: 4px` }}
    export_pane={{
      filename: export_filename,
      export_formats,
      on_export,
      sources: export_sources,
      toggle_props: { title: `Export all panels` },
    }}
  />
</div>

<style>
  .facet-grid {
    position: relative;
    display: grid;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
  }
  .facet-grid-panels {
    display: grid;
    min-width: 0;
    min-height: 0;
  }
  .facet-grid-panel {
    position: relative;
    min-width: 0;
    min-height: 0;
  }
  .facet-grid-title,
  .facet-grid-legend,
  .facet-grid-color-bar {
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }
</style>
