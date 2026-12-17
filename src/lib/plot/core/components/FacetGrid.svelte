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
  import { vec2_equal } from '#lib/plot/core/interactions.ts'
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
  const by_key = $derived(new Map(layout.panels.map((panel) => [panel.key, panel])))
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
  const resolved_padding = $derived(reconcile_facet_padding(layout, layout_reports))
  const resolved_ranges = $derived(
    reconcile_facet_ranges(layout, layout_reports, axis_modes, range_overrides),
  )
  const has_resolved_padding = $derived(Object.keys(resolved_padding).length > 0)
  const visibility = $derived(
    resolve_facet_axis_visibility(layout, axis_modes, axis_visibility),
  )
  const panel_layouts = $derived(
    layout.panels.map((panel) => {
      const vis = visibility[panel.index]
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
  const resolved_geometry = $derived.by((): ResolvedFacetGridGeometry => {
    if (grid_width <= 0 || grid_height <= 0) {
      return {
        panel_grid: zero_rect(),
        panels: layout.panels.map(({ key }) => ({ key, rect: zero_rect() })),
        columns: Array<number>(layout.columns).fill(0),
        rows: Array<number>(layout.rows).fill(0),
        ...(title && { title: { band: `title`, rect: zero_rect() } }),
        ...(legend && { legend: { band: `legend`, rect: zero_rect() } }),
        ...(color_bar && { color_bar: { band: `color_bar`, rect: zero_rect() } }),
      }
    }
    return compute_facet_geometry(
      { ...layout, panels: panel_layouts },
      {
        width: grid_width,
        height: grid_height,
        row_gap,
        column_gap,
        shared_bands: active_shared_bands,
      },
    )
  })

  const ranges_equal = (left?: FacetAxisRanges, right?: FacetAxisRanges): boolean =>
    FACET_AXES.every(
      (axis) =>
        Object.is(left?.[axis]?.[0], right?.[axis]?.[0]) &&
        Object.is(left?.[axis]?.[1], right?.[axis]?.[1]),
    )

  const padding_sides = [`t`, `b`, `l`, `r`] as const
  const reports_equal = (
    left: FacetPanelLayoutReport | undefined,
    right: FacetPanelLayoutReport,
  ): boolean =>
    Boolean(left) &&
    padding_sides.every((side) => Object.is(left?.padding?.[side], right.padding?.[side])) &&
    ranges_equal(left?.ranges, right.ranges)

  // Keep the previous intrinsic values when a child echoes the grid's shared
  // padding or ranges. Copy incoming values so later caller mutations stay local.
  const create_panel_callbacks = (key: FacetKey): PanelCallbacks => ({
    report_layout: ({ padding, ranges }): void => {
      const panel = by_key.get(key)
      if (!panel) return
      const previous = layout_reports.get(key)
      const report: FacetPanelLayoutReport = {}
      if (padding) {
        report.padding = { ...padding }
        for (const side of padding_sides) {
          const prior = previous?.padding?.[side]
          if (
            prior !== undefined &&
            padding[side] !== undefined &&
            Object.is(padding[side], resolved_padding[side])
          )
            report.padding[side] = prior
        }
      }
      if (ranges) {
        report.ranges = {}
        for (const axis of FACET_AXES) {
          const range = ranges[axis]
          if (range === undefined) continue
          if (!is_valid_range(range)) {
            throw new TypeError(
              `Invalid ${axis} layout range from facet "${key}": ${String(range)}`,
            )
          }
          const prior = previous?.ranges?.[axis]
          const shared = prior && resolved_ranges[panel.index][axis]
          report.ranges[axis] =
            prior && shared && !vec2_equal(range, prior) && vec2_equal(range, shared)
              ? prior
              : [...range]
        }
      }
      if (!reports_equal(previous, report)) layout_reports.set(key, report)
    },
    update_range: (axis, range): void => {
      const source = by_key.get(key)
      if (source)
        propagate_facet_range(layout, range_overrides, source, axis, range, axis_modes)
    },
  })

  // Keep all per-panel state and callback identities bounded to the active panel keys.
  const sync_panel_keys = (): void => {
    for (const key of by_key.keys()) {
      if (!panel_callbacks.has(key)) panel_callbacks.set(key, create_panel_callbacks(key))
    }
    for (const state of [layout_reports, range_overrides, panel_callbacks, context_memo]) {
      for (const key of state.keys()) if (!by_key.has(key)) state.delete(key)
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
      // Geometry and ranges both follow layout order, even after a keyed reorder.
      const { rect } = resolved_geometry.panels[panel.index]
      const ranges = resolved_ranges[panel.index]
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
    style:grid-template-columns={resolved_geometry.columns
      .map((size) => `${size}px`)
      .join(` `)}
    style:grid-template-rows={resolved_geometry.rows.map((size) => `${size}px`).join(` `) ||
      `none`}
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
