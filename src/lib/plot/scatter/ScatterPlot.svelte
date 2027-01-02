<script
  lang="ts"
  generics="Metadata extends Record<string, unknown> = Record<string, unknown>">
  import { is_finite_number } from '#lib/utils.ts'
  import { TooltipMetadata, type TooltipProp, TooltipValue } from '#lib/tooltip/index.ts'
  import { TooltipPin } from '#lib/tooltip/pin.svelte.ts'
  import type { ExportSources } from 'svelte-widgets/export'
  import { accumulate_error_extent, error_bar_path } from '#lib/plot/core/error-bars.ts'
  import {
    error_columns,
    series_to_csv_rows,
    table_sources,
    type CsvSeries,
  } from '#lib/plot/core/utils/chart-export.ts'
  import {
    contour_path,
    heatmap_cell_at,
    heatmap_pixels,
    heatmap_csv_series,
    heatmap_runs,
    type PlotHeatmap,
    paint_cells,
    resolve_heatmap,
    trace_contour,
  } from '#lib/plot/scatter/heatmap.ts'
  import { set_export_painter } from 'svelte-widgets/figure-export'
  import {
    opaque_contrast_color,
    plot_color,
    resolve_computed_color,
  } from '#lib/colors/index.ts'
  import { format_value, format_value_or_num } from '#lib/labels.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { partition_point, type Point2D, type Vec2 } from '#lib/math.ts'
  import {
    type BasePlotProps,
    type CartesianPlotProps,
    type ColorScale,
    type DataSeries,
    type DensityContourConfig,
    type ErrorBand,
    type FillHandlerEvent,
    type FillRegion,
    type HoverConfig,
    type InternalPoint,
    type LabelPlacementConfig,
    type LabelStyle,
    type LayerZIndex,
    type NumericColumn,
    type PlotAnnotation,
    type PlotConfig,
    type PointStyle,
    type RefLineEvent,
    type ScaleType,
    type ScatterHandlerEvent,
    type ScatterHandlerProps,
    type SelectedMark,
    type SizeLegendConfig,
    type SizeScaleConfig,
    type StyleOverrides,
    type UserContentProps,
    has_marker,
    get_scale_type_name,
    REF_LINE_STYLE_DEFAULTS,
    SCALE_DEFAULTS,
  } from '#lib/plot/core/types.ts'
  import { FillArea, Line, PlotTooltip, ZeroLines } from '#lib/plot/core/components/index.ts'
  import ScatterPlotControls from './ScatterPlotControls.svelte'
  import ScatterPoint from './ScatterPoint.svelte'
  import SharedHoverTooltip from '#lib/plot/core/components/SharedHoverTooltip.svelte'
  import type { RunningExtent } from '#lib/plot/core/scales.ts'
  import {
    accumulate_extent,
    collect_scale_ranges,
    resolve_color_scale,
    to_color_scale_config,
    create_scale,
    create_size_scale,
    edge_range_padding,
    empty_extent,
    integer_valued,
    log_floor_scale,
    nice_range_from_extent,
  } from '#lib/plot/core/scales.ts'
  import ReferenceLinesLayer from '#lib/plot/core/components/ReferenceLinesLayer.svelte'
  import CartesianFrame from '#lib/plot/core/components/CartesianFrame.svelte'
  import ColorBarDecoration from '#lib/plot/core/components/ColorBarDecoration.svelte'
  import PlotAnnotationBadge from '#lib/plot/core/components/PlotAnnotationBadge.svelte'
  import { type ParityConfig, with_parity } from '#lib/plot/scatter/parity.ts'
  import PlotAxes from '#lib/plot/core/components/PlotAxes.svelte'
  import PlotLegendLayer from '#lib/plot/core/components/PlotLegendLayer.svelte'
  import {
    create_annotation_decoration,
    color_bar_size,
    create_colorbar_decoration,
    create_placed_decoration,
  } from '#lib/plot/core/placed-decoration.svelte.ts'
  import type { ColorBarDecorationProps } from '#lib/plot/core/placed-decoration.svelte.ts'
  import {
    type MarginalSeriesInput,
    normalize_marginals,
    tooltip_inherited,
  } from '#lib/plot/core/marginals.ts'
  import {
    assign_axes,
    axis_labels,
    axis_scale_types,
  } from '#lib/plot/core/axis-assignment.ts'
  import { AXIS_DEFAULTS, X2_AXIS_DEFAULTS } from '#lib/plot/core/axis-utils.ts'
  import {
    extract_series_color,
    shown_fill,
    get_series_symbol,
    series_text,
  } from '#lib/plot/core/data-transform.ts'
  import {
    density_contours as compute_density_contours,
    density_level_fractions,
    level_densities,
    point_densities,
  } from '#lib/plot/core/density-contours.ts'
  import { FACET_AXES, type FacetAxis } from '#lib/plot/core/facets.ts'
  import type { ObstacleSeries } from '#lib/plot/core/decorations/index.ts'
  import { with_obstacle_frame } from '#lib/plot/core/decorations/index.ts'
  import SizeLegend from '#lib/plot/core/components/SizeLegend.svelte'
  import { size_legend_entries } from '#lib/plot/core/size-legend.ts'
  import { resolve_font_spec } from '#lib/plot/core/text-metrics.ts'
  import {
    type LabelPositions,
    compute_label_positions,
    LABEL_PLACEMENT_DEFAULTS,
    type LabelWarmStart,
  } from '#lib/plot/core/utils/label-placement.ts'
  import { mark_keys, roving_key } from '#lib/plot/core/utils/roving-focus.ts'
  import { create_roving_focus, ROVING_ATTR } from 'svelte-widgets/roving-focus'
  import {
    create_legend_visibility,
    legend_mode_to_prop,
    resolve_legend_visibility,
    same_legend_item,
  } from '#lib/plot/core/utils/series-visibility.ts'
  import { DEFAULTS } from '#lib/settings.ts'
  import { type Snippet, onDestroy, untrack } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'
  import type { TweenOptions } from 'svelte/motion'
  import { devicePixelRatio } from 'svelte/reactivity/window'
  import { is_local_curve, line_crossing } from '#lib/plot/core/curves.ts'
  import {
    compute_fill_segments,
    fill_paths,
    type FillPaths,
    convert_error_band_to_fill_region,
    polygon_paths,
    resolve_fill_binding,
    resolve_series_ref,
  } from '#lib/plot/core/fill-utils.ts'
  import {
    axis_transform,
    get_relative_coords,
    is_activation_key,
    step_point_cursor,
  } from '#lib/plot/core/interactions.ts'
  import {
    create_cartesian_frame,
    create_pan_anchor,
    has_controls_row,
  } from '#lib/plot/core/cartesian-frame.svelte.ts'
  import { resolve_plot_display } from '#lib/plot/core/display.svelte.ts'
  import { DEFAULT_PLOT_PADDING, filter_padding, sides_equal } from '#lib/plot/core/layout.ts'
  import type { Rect, Sides } from '#lib/plot/core/layout.ts'
  import {
    CANVAS_MARKER_THRESHOLD,
    canvas_safe_color,
    create_marker_batch,
    create_marker_canvas,
    type MarkerBatch,
    marker_reach,
    type MarkerStyle,
    push_marker,
  } from '#lib/plot/core/canvas-markers.svelte.ts'
  import { build_spatial_index_at, query_nearest_id } from '#lib/plot/core/spatial-index.ts'
  import { attach_canvas, prepare_canvas, resolve_line_tween } from '#lib/plot/core/utils.ts'
  import type { ShortcutScope } from '#lib/shortcuts.ts'
  import {
    build_fill_legend_items,
    build_series_legend_items,
    drawn_xy,
    lookalike_legend_label,
    filter_series_to_ranges,
    line_reaches_view,
    legend_row_dedupe,
    densest_last,
    materialize_series_points,
    type MaterializedSeries,
    project_line_points,
    strict_x_direction,
    pick_tooltip_bg,
    scatter_legend_rows,
    scatter_series_label,
    line_fallback_color,
  } from './scatter-data.ts'

  // Marker-density threshold
  const DENSE_MARKER_COUNT = 100
  const ZERO_OFFSET = { x: 0, y: 0 }

  let {
    series: series_in = [],
    hidden_series = $bindable(),
    on_hidden_series_change,
    x_axis = $bindable({}),
    x2_axis = $bindable({}),
    y_axis = $bindable({}),
    y2_axis = $bindable({}),
    // Clone so the controls' checkbox writes never mutate the shared DEFAULTS
    display = $bindable({ ...DEFAULTS.plot.display }),
    styles = $bindable({}),
    show_controls,
    controls_open = $bindable(false),
    controls_pane_props,
    padding = {},
    title,
    range_padding = 0,
    shared_xy_range = false,
    current_x_value = null,
    tooltip_point = $bindable(null),
    selected_point = null,
    selection = $bindable([]),
    on_select,
    highlighted_ids = null,
    hovered = $bindable(false),
    tooltip,
    tooltip_exclusions,
    user_content,
    color_scale = SCALE_DEFAULTS.color,
    color_bar = {},
    size_scale = SCALE_DEFAULTS.size,
    size_legend = {},
    label_placement_config = {},
    hover_config = {},
    legend = {},
    show_legend = legend_mode_to_prop(DEFAULTS.scatter.show_legend),
    point_tween,
    line_tween,
    point_events,
    on_point_click,
    on_point_hover,
    on_plot_click,
    on_empty_click,
    fill_regions = $bindable([]),
    error_bands = [],
    heatmap = null,
    on_fill_click,
    on_fill_hover,
    ref_lines: ref_lines_in = [],
    on_ref_line_click,
    on_ref_line_hover,
    selected_series_idx = $bindable(0),
    wrapper = $bindable(),
    resolved_padding = $bindable(),
    view = $bindable(),
    fullscreen = $bindable(false),
    children,
    annotation: annotation_in,
    parity,
    export_sources: extra_export_sources = {},
    controls_extra,
    shortcut_scopes,
    axis_loading = null,
    on_axis_change,
    pan = {},
    marginals = false,
    density_contours = false,
    point_density = false,
    facet_layout,
    marker_renderer = `auto`,
    error_bar_cap = 4,
    point_hit_padding = 0,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `title` | `children`> &
    Omit<BasePlotProps, `children`> &
    CartesianPlotProps<InternalPoint<Metadata>> & {
      // x and y show one range (parity plots: y = x runs corner to corner): the union of their
      // auto ranges, with a bound pinned on either axis's `range` pinning it on both (pins on both
      // must agree). Sets the initial and reset range; pan/zoom still move each axis on its own.
      // Facets union these ranges across linked axes. Pin every panel for fixed bounds.
      // Scale types must match.
      shared_xy_range?: boolean
      // Data series with x and y arrays plus per-series style, labels, error bars and axis assignment
      series?: readonly DataSeries<Metadata>[]
      // HTML overlays after the SVG, with the frame's scales so they can anchor to data coords
      children?: Snippet<[UserContentProps]>
      // Badge (e.g. MAE/R² stats) auto-placed in the plot area where it overlaps the least data
      annotation?: PlotAnnotation
      // Parity-plot overlays from the visible primary-axis series: y = x, a least-squares fit
      // line and regression metrics appended to a text `annotation` badge
      parity?: ParityConfig
      // Bindable settings-pane overrides: show_points/show_lines and point.symbol_type (fallback
      // symbol) for every series, other point and line styles for the selected series only
      styles?: StyleOverrides
      // Draws a dashed vertical guide at this x value (e.g. the current frame), null hides it
      current_x_value?: number | null
      // The point currently hovered or focused, null when none
      tooltip_point?: InternalPoint<Metadata> | null
      // Point drawn with the selection treatment, e.g. the current trajectory frame
      selected_point?: SelectedMark | null
      // Linked highlighting by key: dims points whose series `point_ids` entry is not in this
      // collection. null turns it off; points without a point_id never dim.
      highlighted_ids?: ReadonlySet<string | number> | readonly (string | number)[] | null
      // false still calls hover handlers but skips all tooltip state and DOM work
      tooltip?: TooltipProp<ScatterHandlerProps<Metadata>>
      // Pixel boxes of caller-drawn marks (e.g. user_content annotations) the tooltip keeps
      // clear of, beside the legend and color bar. Given the scales user_content receives.
      tooltip_exclusions?: (
        scales: Pick<UserContentProps, `x_scale_fn` | `y_scale_fn`>,
      ) => readonly Rect[]
      // Serializers added to (or replacing) the built-in PNG/SVG/CSV export
      export_sources?: ExportSources
      // Snippet rendered at the end of the settings pane, given the style overrides, selected series and axis configs
      controls_extra?: Snippet<
        [{ styles: StyleOverrides; selected_series_idx: number } & Required<PlotConfig>]
      >
      // A host viewer's keyboard shortcuts (NebViewer), listed at the controls pane's bottom
      shortcut_scopes?: readonly ShortcutScope[]
      // Colormap, scale type and value range for series `color_values`
      color_scale?: ColorScale
      // How series `size_values` map to marker radius in px (type, radius range, value range)
      size_scale?: SizeScaleConfig
      // Reference circles for size_values when 2+ legend values get distinct radii (null hides)
      size_legend?: SizeLegendConfig | null
      // Color bar props for the color_values scale; null hides it
      color_bar?: ColorBarDecorationProps | null
      // Tuning for the simulated-annealing placement of point labels (iterations, weights, label cap)
      label_placement_config?: Partial<LabelPlacementConfig>
      // Hover reach in px and mode: `nearest` point, or match only along `x` or `y`
      hover_config?: Partial<HoverConfig>
      // Transition of point positions when data changes; `{ duration: 0 }` snaps
      point_tween?: TweenOptions<Point2D>
      // Transition of line paths when data changes; `{ duration: 0 }` snaps
      line_tween?: TweenOptions<string>
      // Per-point DOM event handlers keyed by name (`onclick`, `onmouseenter`, ...), called with the point and event
      point_events?: Record<
        string,
        (payload: { point: InternalPoint<Metadata>; event: Event }) => void
      >
      // Called when a point is clicked or activated by keyboard
      on_point_click?: (data: ScatterHandlerEvent<Metadata>) => void
      // Called with the hovered point, or null when the pointer or focus leaves it
      on_point_hover?: (data: ScatterHandlerEvent<Metadata> | null) => void
      // Called when the plot surface is clicked, with the nearest point within the hover reach
      on_plot_click?: (data: ScatterHandlerEvent<Metadata>) => void
      // Called when a plot-surface click (not a drag) lands on no point, with the x/y data
      // coordinates under the cursor
      on_empty_click?: (data: { x: number; y: number; event: MouseEvent }) => void
      fill_regions?: FillRegion[] // Bindable for legend toggle support
      // Grid of values drawn as colored cells over the fill regions and under lines and points,
      // on the primary axes. Shares `color_scale` and the color bar with series `color_values`.
      heatmap?: PlotHeatmap | null
      // Shaded bands of a series' error magnitude around its line
      error_bands?: ErrorBand[]
      // Called when a fill region or error band is clicked
      on_fill_click?: (event: FillHandlerEvent) => void
      // Called with the hovered fill region or error band, or null when the pointer leaves it
      on_fill_hover?: (event: FillHandlerEvent | null) => void
      // Bindable index of the series the settings pane edits
      selected_series_idx?: number
      // The outer container element
      wrapper?: HTMLDivElement
      // Read-only: the padding the plot needs (an explicit top/bottom below the axes' need
      // reports that need), so hosts aligning several plots can share the maximum as `padding`
      resolved_padding?: Required<Sides>
      // Iso-proportion KDE contours under each series' markers (true for the defaults)
      density_contours?: boolean | DensityContourConfig
      // Color points by their relative Gaussian KDE density (1 = densest) in display space,
      // densest drawn last. Each series is its own KDE, so each has a point at 1. `bandwidth`:
      // kernel std as a fraction of each axis' data span (default Scott's rule). Replaces
      // series `color_values`.
      point_density?: boolean | { bandwidth?: number }
      // `auto` switches to canvas past CANVAS_MARKER_THRESHOLD visible markers (labelled,
      // hovered and selected points stay SVG); point_events other than onclick force SVG
      marker_renderer?: `auto` | `svg` | `canvas`
      // Half-width of the T caps on error bars, in px (0 draws bare lines)
      error_bar_cap?: number
      // Extra invisible SVG radius around interactive markers, in screen pixels.
      point_hit_padding?: number
    } = $props()
  const uid = $props.id()

  // Legend choices are separate from immutable series data.
  const { resolve: resolve_visibility, ...legend_handlers } = create_legend_visibility(
    () => series,
    () => hidden_series,
    (next) => {
      hidden_series = next
      on_hidden_series_change?.(next)
    },
  )
  let series: DataSeries<Metadata>[] = $derived(resolve_visibility(series_in))

  const wrapper_text_color = resolve_computed_color(() => wrapper, `color`, {
    fallback: `#000`,
  })

  // A value in its axis' display space (log/arcsinh transformed), NaN where it can't plot
  const to_display = (scale_type?: ScaleType) => {
    const { forward } = axis_transform(scale_type)
    const is_log = get_scale_type_name(scale_type) === `log`
    return (val: number) =>
      Number.isFinite(val) && !(is_log && val <= 0) ? forward(val) : NaN
  }

  // Assign visible series by unit/axis_group, preserving explicit y_axis. Null entries pass.
  const axis_series = $derived.by(() => {
    const assignment = assign_axes(series, {
      is_visible: (srs) => Boolean(srs && typeof srs === `object` && srs.visible !== false),
      priority: (group_key) => (group_key === `dimensionless` ? -1 : 0),
    })
    if (assignment.status === `overflow`) {
      throw new Error(
        `ScatterPlot cannot automatically assign visible value series: ${assignment.error.message}. Set y_axis explicitly or hide an axis group.`,
        { cause: assignment.error },
      )
    }
    return series.map((srs, series_idx) => {
      if (!srs || typeof srs !== `object`) return srs
      const assigned_y = srs.y_axis ?? assignment.assignments[series_idx]
      return { ...srs, ...(assigned_y && { y_axis: assigned_y }) }
    })
  })

  const inferred_y_axes = $derived.by(() => {
    const valid_series = axis_series.filter((srs) => Boolean(srs && typeof srs === `object`))
    const labels = axis_labels(valid_series)
    const scale_types = axis_scale_types(valid_series, {
      // axis_group signals unit-compatible data needing its own scale (e.g. SCF residuals)
      can_use_log_scale: (srs) => srs.axis_group != null,
    })
    const inferred = (axis: `y` | `y2`) => {
      const has_metadata = valid_series.some(
        (srs) =>
          srs.visible !== false &&
          (srs.y_axis ?? `y`) === axis &&
          (srs.unit !== undefined || srs.axis_group !== undefined),
      )
      return has_metadata ? { label: labels[axis], scale_type: scale_types[axis] } : {}
    }
    return { y: inferred(`y`), y2: inferred(`y2`) }
  })

  // Merged axis/display values with defaults (use $derived to avoid breaking $bindable)
  const final_x_axis = $derived({ ...AXIS_DEFAULTS, ...x_axis })
  const final_y_axis = $derived({ ...AXIS_DEFAULTS, ...inferred_y_axes.y, ...y_axis })
  const final_x2_axis = $derived({ ...X2_AXIS_DEFAULTS, ...x2_axis })
  const final_y2_axis = $derived({ ...AXIS_DEFAULTS, ...inferred_y_axes.y2, ...y2_axis })
  // one derived per scale, not an object: a fresh object on every axis edit (a label, a
  // range) would rerun the parity overlays and rebuild every point below
  const x_scale_type = $derived(final_x_axis.scale_type)
  const x2_scale_type = $derived(final_x2_axis.scale_type)
  const y_scale_type = $derived(final_y_axis.scale_type)
  const y2_scale_type = $derived(final_y2_axis.scale_type)
  const { annotation, ref_lines } = $derived(
    with_parity(
      axis_series,
      parity,
      { x: x_scale_type, y: y_scale_type },
      { annotation: annotation_in, ref_lines: ref_lines_in },
    ),
  )
  // Parity lines follow the caller's: hovering one reports none of theirs, clicks are dropped
  const own_line = (event: RefLineEvent) => event.line_idx < ref_lines_in.length

  // point_density's KDE runs in display space on the final (inferred) scales. Kept per series
  // slot with the display coordinates it ran on, so axis label/range edits and legend toggles
  // reuse it while in-place edits of a $state coordinate array (same identity, new values)
  // rerun it. The check reads every coordinate (~5 ms per 1M points, the KDE ~100 ms), which
  // also subscribes this derived to those edits.
  type DensityRun = { bandwidth?: number; x: Float64Array; y: Float64Array; values: number[] }
  const density_runs: (DensityRun | undefined)[] = []
  // A column's display coordinates: `ran` itself (no allocation) when it already holds them
  const display_column = (
    column: NumericColumn,
    scale_type: ScaleType | undefined,
    ran: Float64Array | undefined,
  ): Float64Array => {
    const shown = to_display(scale_type)
    if (ran?.length === column.length) {
      let idx = 0
      while (idx < column.length && Object.is(shown(column[idx]), ran[idx])) idx++
      if (idx === column.length) return ran
    }
    const out = new Float64Array(column.length)
    for (let idx = 0; idx < column.length; idx++) out[idx] = shown(column[idx])
    return out
  }
  const assigned_series = $derived.by(() => {
    if (!point_density) return axis_series
    const { bandwidth } = point_density === true ? {} : point_density
    return axis_series.map((srs, series_idx) => {
      if (!srs || typeof srs !== `object` || srs.visible === false) return srs
      let run = density_runs[series_idx]
      const x_scale = srs.x_axis === `x2` ? x2_scale_type : x_scale_type
      const y_scale = srs.y_axis === `y2` ? y2_scale_type : y_scale_type
      const x = display_column(srs.x, x_scale, run?.x)
      const y = display_column(srs.y, y_scale, run?.y)
      if (run?.x !== x || run.y !== y || run.bandwidth !== bandwidth) {
        run = { bandwidth, x, y, values: Array.from(point_densities(x, y, bandwidth)) }
        density_runs[series_idx] = run
      }
      return { ...srs, color_values: run.values }
    })
  })
  const final_display = $derived(resolve_plot_display(display, DEFAULTS.plot.display))
  const show_points = $derived(styles.show_points ?? DEFAULTS.scatter.show_points)
  const show_lines = $derived(styles.show_lines ?? DEFAULTS.scatter.show_lines)

  let hovered_fill_key = $state<string | null>(null)
  // Solver-placed label positions by `series_idx-point_idx`, reset to one shared empty record
  const no_label_positions: LabelPositions = {}
  let label_positions = $state.raw(no_label_positions)

  // Hovering a legend entry fades every other series
  const is_legend_dimmed = (series_idx: number | undefined): boolean =>
    frame.hovered_series_idx !== null &&
    Boolean(series[frame.hovered_series_idx]) &&
    !same_legend_item(
      series[frame.hovered_series_idx],
      series[series_idx ?? -1],
      frame.hovered_series_idx,
      series_idx ?? -1,
    )

  const heatmap_grid = $derived(
    heatmap && resolve_heatmap(heatmap, { x: x_scale_type, y: y_scale_type }),
  )

  // Finite extents of the visible series per axis, without materializing point objects
  let extents_by_axis = $derived.by(() => {
    const extents = {
      x: empty_extent(),
      x2: empty_extent(),
      y: empty_extent(),
      y2: empty_extent(),
    }
    accumulate_extent(extents.x, heatmap_grid?.x_edges ?? [])
    accumulate_extent(extents.y, heatmap_grid?.y_edges ?? [])
    let has_x2_points = false
    let has_y2_points = false
    // drawn columns per axis, for integer_axes (error bars widen ranges, not the data)
    const columns: Record<FacetAxis, ArrayLike<number>[]> = { x: [], x2: [], y: [], y2: [] }
    // each visible series' drawn y, which its error bands widen below
    const drawn_y = new Map<unknown, ArrayLike<number>>()

    for (const srs of assigned_series) {
      if (!srs || srs.visible === false) continue
      // anything but x2/y2 (incl. a null from JSON) is the primary axis
      const x_ax = srs.x_axis === `x2` ? `x2` : `x`
      const series_y_axis = srs.y_axis === `y2` ? `y2` : `y`
      const [x_extent, y_extent] = [extents[x_ax], extents[series_y_axis]]
      for (const layer of [srs, ...(srs.line_underlays ?? [])]) {
        const drawn = drawn_xy(layer.x, layer.y)
        accumulate_extent(x_extent, drawn.x)
        accumulate_extent(y_extent, drawn.y)
        columns[x_ax].push(drawn.x)
        columns[series_y_axis].push(drawn.y)
        // Error bars must fit in the axis range or caps get clipped (underlays have none)
        if (layer === srs) {
          drawn_y.set(srs, drawn.y)
          accumulate_error_extent(x_extent, drawn.x, srs.x_error)
          accumulate_error_extent(y_extent, drawn.y, srs.y_error)
        }
        has_x2_points ||= x_ax === `x2` && drawn.n_drawn > 0
        has_y2_points ||= series_y_axis === `y2` && drawn.n_drawn > 0
      }
    }
    // Error bands must fit as error bars do: each widens the y axis of its (visible) series
    for (const band of error_bands) {
      const srs = resolve_series_ref(band.series, assigned_series)
      const series_y = drawn_y.get(srs)
      if (!srs || !series_y) continue
      accumulate_error_extent(extents[srs.y_axis === `y2` ? `y2` : `y`], series_y, band.error)
    }
    // Axes whose drawn data are all integers (indices, epochs, counts) tick by whole units
    const integer_axes = Object.fromEntries(
      FACET_AXES.map((axis) => [axis, integer_valued(columns[axis])]),
    ) as Record<FacetAxis, boolean>
    return { ...extents, has_x2_points, has_y2_points, integer_axes }
  })

  let { has_x2_points, has_y2_points } = $derived(extents_by_axis)

  // How far markers and error-bar caps reach past their data point in px (as style_builder
  // sizes them), which auto ranges leave room for so edge marks aren't clipped
  let edge_px = $derived.by(() => {
    let max_px = 0
    const size_radius = Math.max(...(size_scale.radius_range ?? SCALE_DEFAULTS.radius))
    for (const [series_idx, srs] of assigned_series.entries()) {
      if (!srs || srs.visible === false) continue
      // caps reach error_bar_cap along the bar's normal, plus half the 1px bar stroke
      if (srs.x_error != null || srs.y_error != null) {
        max_px = Math.max(max_px, error_bar_cap + 0.5)
      }
      if (!show_points || !has_marker(srs, `points`)) continue
      const point_ctrl = series_idx === active_series_idx ? styles.point : undefined
      // Scale-sized and style-sized points: a series mixing them reaches as far as the larger
      const by_size = [srs.size_values?.some(is_finite_number) ?? false]
      if (by_size[0] && !srs.size_values?.every(is_finite_number)) by_size.push(false)
      const measure_marker = (style: PointStyle) => {
        for (const sized of by_size) {
          const radius = sized ? size_radius : (point_ctrl?.size ?? style.radius ?? 3)
          const symbol_size = sized ? undefined : style.symbol_size
          const symbol_type =
            style.symbol_type ?? styles.point?.symbol_type ?? get_series_symbol(series_idx)
          const reach = marker_reach({ radius, symbol_size, symbol_type })
          const stroke_width =
            point_ctrl?.stroke_width ??
            style.stroke_width ??
            DEFAULTS.scatter.point.stroke_width
          max_px = Math.max(max_px, reach + stroke_width / 2)
        }
      }
      if (Array.isArray(srs.point_style)) srs.point_style.forEach(measure_marker)
      else measure_marker(srs.point_style ?? {})
    }
    return max_px
  })
  // Plot-area size before tick-label measurement, which itself depends on the ranges
  let base_pad = $derived(filter_padding(padding, DEFAULT_PLOT_PADDING))

  const auto_range = (
    data_extent: RunningExtent,
    axis: typeof final_x2_axis,
    axis_px: number,
    grid_edges: readonly number[] = [],
  ): Vec2 => {
    // a heatmap reaching as far as the data fills the plot area to its edges
    const { min, max } = data_extent
    const fills =
      grid_edges.length > 0 && [min, max].every((end) => grid_edges.includes(end ?? NaN))
    // edge padding widens the niced ends (a zero end past 0 too) just enough for the marks
    return nice_range_from_extent(
      data_extent,
      axis.range ?? [null, null],
      axis.scale_type ?? `linear`,
      fills ? 0 : range_padding,
      {
        edge_padding: fills ? 0 : edge_range_padding(edge_px, axis_px),
        nice: axis.nice ?? !fills,
      },
    )
  }

  // Data-driven ranges before user overrides and pan/zoom; also the controls' reset targets
  const intrinsic_ranges = $derived.by(() => {
    const x_px = frame.width - base_pad.l - base_pad.r
    const y_px = frame.height - base_pad.t - base_pad.b
    return {
      x: auto_range(extents_by_axis.x, final_x_axis, x_px, heatmap_grid?.x_edges),
      x2: auto_range(extents_by_axis.x2, final_x2_axis, x_px),
      y: auto_range(extents_by_axis.y, final_y_axis, y_px, heatmap_grid?.y_edges),
      y2: auto_range(extents_by_axis.y2, final_y2_axis, y_px),
    }
  })
  const frame = create_cartesian_frame({
    controls_row: () => has_controls_row(show_controls),
    axes: () => ({ x: final_x_axis, x2: final_x2_axis, y: final_y_axis, y2: final_y2_axis }),
    auto_ranges: () => intrinsic_ranges,
    shared_xy_range: () => shared_xy_range,
    // Keep the view on an axis whose series are all hidden instead of jumping
    range_sync: `expand`,
    has_data: () => ({
      x: extents_by_axis.x.n_finite > 0,
      x2: extents_by_axis.x2.n_finite > 0,
      y: extents_by_axis.y.n_finite > 0,
      y2: extents_by_axis.y2.n_finite > 0,
    }),
    integer_axes: () => extents_by_axis.integer_axes,
    has_x2: () => has_x2_points,
    has_y2: () => has_y2_points,
    padding: () => padding,
    title: () => title,
    obstacles: () => obstacles_norm,
    legend: () => legend,
    legend_visible: () => should_show_legend,
    legend_items: () => legend_track_items,
    legend_footprint_fallback: { width: 120, height: 80 },
    decorations: () => [
      ...colorbar.items,
      ...size_legend_deco.items,
      ...annotation_deco.items,
    ],
    exclusion_rects: () => [...colorbar.pinned_rects, ...size_legend_deco.pinned_rects],
    point_labels: () => label_positions,
    marginals: () => resolved_marginals,
    ref_lines: () => ref_lines,
    on_ref_line_click: () =>
      on_ref_line_click && ((event) => own_line(event) && on_ref_line_click(event)),
    on_ref_line_hover: () =>
      on_ref_line_hover &&
      ((event) => on_ref_line_hover(event && own_line(event) ? event : null)),
    pan: () => pan,
    facet_layout: () => facet_layout,
    // Alt+drag selects instead of zooming, hit-tested in screen space (offsets included)
    on_rect_select: (rect) => {
      const [[x_lo, x_hi], [y_lo, y_hi]] = [rect.x, rect.y]
      const marks: SelectedMark[] = []
      const picked: InternalPoint<Metadata>[] = []
      for (const series_data of filtered_series) {
        if (!has_marker(series_data, `points`)) continue
        const project = series_projector(series_data)
        for (const point of series_data.filtered_data) {
          const [center_x, center_y] = project.point(point)
          if (center_x >= x_lo && center_x <= x_hi && center_y >= y_lo && center_y <= y_hi) {
            marks.push({ series_idx: point.series_idx, point_idx: point.point_idx })
            if (on_select) picked.push(point)
          }
        }
      }
      selection = marks
      on_select?.({ items: picked, rect })
    },
    view: { get: () => view, set: (next) => (view = next) },
    // Live tooltip while rect-dragging, cleared when the cursor leaves the svg
    on_drag_move: (coords, inside_svg) => {
      if (inside_svg) update_tooltip_point(coords.x, coords.y)
      else tooltip_point = null
    },
    clip_path_id: `plot-area-clip-${uid}`,
  })

  // Short aliases for the frame values the marks, axes and overlays read most
  const width = $derived(frame.width)
  const height = $derived(frame.height)
  const pad = $derived(frame.pad)
  const clip_path_id = frame.clip_path_id
  const { pan_zoom } = frame
  const x_scale_fn = $derived(frame.scales.x)
  const x2_scale_fn = $derived(frame.scales.x2)
  const y_scale_fn = $derived(frame.scales.y)
  const y2_scale_fn = $derived(frame.scales.y2)
  let [x_min, x_max] = $derived(frame.ranges.current.x)
  let [x2_min, x2_max] = $derived(frame.ranges.current.x2)
  let [y_min, y_max] = $derived(frame.ranges.current.y)
  let [y2_min, y2_max] = $derived(frame.ranges.current.y2)

  $effect(() => {
    // A pad reserving the legend's estimated size is given back once it's measured, but hosts
    // only ever raise the padding they share (synced-axes), so they would keep it
    if (!frame.legend_measured) return
    const { t, b } = frame.fit_pad
    const next = { ...pad, t: Math.max(pad.t, t), b: Math.max(pad.b, b) }
    // A fresh object per run would loop through a host that feeds it back into the plot
    if (!untrack(() => resolved_padding && sides_equal(resolved_padding, next))) {
      resolved_padding = next
    }
  })

  // === Colorbar: the frame owns the legend item, the colorbar is ScatterPlot's own decoration ===
  const colorbar = create_colorbar_decoration({
    id: `colorbar`,
    enabled: () => show_colorbar,
    config: () => color_bar,
    dims: () => ({ width, height }),
    decoration_solution: () => frame.decoration_solution,
  })

  // Each series' obstacle mark by its x and y arrays, reused while its inputs hold so a legend
  // toggle walks only what changed (20 lines x 20k points: 97 -> 3 ms). Dropped on in-place
  // value edits (see line_values_read); series with point offsets are built afresh.
  type ObstacleEntry = { params: unknown[]; mark: ObstacleSeries }
  const obstacle_marks = $derived.by(() => {
    void line_values_read
    return new WeakMap<object, WeakMap<object, ObstacleEntry>>()
  })
  // The heatmap's cells in the same coords
  const heatmap_obstacles = $derived.by(() => {
    if (!heatmap_grid) return []
    const at_x = create_scale(final_x_axis.scale_type ?? `linear`, [x_min, x_max], [0, 1])
    const at_y = create_scale(final_y_axis.scale_type ?? `linear`, [y_min, y_max], [1, 0])
    return heatmap_runs(heatmap_grid, at_x, at_y)
  })
  // Obstacle field: visible points and line flags in normalized coords (y=0 at top)
  const obstacles_norm = $derived.by(() => {
    const has_marks = filtered_series.length > 0 || heatmap_obstacles.length > 0
    return with_obstacle_frame(frame, has_marks, ({ base_w, base_h }) => [
      ...heatmap_obstacles,
      ...filtered_series.map((srs) => {
        const uses_x2 = srs.x_axis === `x2`
        const uses_y2 = srs.y_axis === `y2`
        const x_config = uses_x2 ? final_x2_axis : final_x_axis
        const y_config = uses_y2 ? final_y2_axis : final_y_axis
        const x_range = uses_x2 ? ([x2_min, x2_max] as Vec2) : ([x_min, x_max] as Vec2)
        const y_range = uses_y2 ? ([y2_min, y2_max] as Vec2) : ([y_min, y_max] as Vec2)
        const draws_line = show_lines && has_marker(srs, `line`)
        // oxfmt-ignore
        const params = [uses_x2, uses_y2, ...x_range, ...y_range, x_config.scale_type, y_config.scale_type, base_w, base_h, draws_line]
        let by_y = obstacle_marks.get(srs.x)
        if (!by_y) obstacle_marks.set(srs.x, (by_y = new WeakMap()))
        const hit = srs.point_offset == null ? by_y.get(srs.y) : undefined
        if (hit?.params.every((param, idx) => param === params[idx])) return hit.mark
        const norm_x = create_scale(x_config.scale_type ?? `linear`, x_range, [0, 1])
        const norm_y = create_scale(y_config.scale_type ?? `linear`, y_range, [0, 1])
        const mark = {
          points: srs.filtered_data.map((point) => ({
            x: norm_x(point.x) + (point.point_offset?.x ?? 0) / base_w,
            y: 1 - norm_y(point.y) + (point.point_offset?.y ?? 0) / base_h,
          })),
          draws_line,
        }
        by_y.set(srs.y, { params, mark })
        return mark
      }),
    ])
  })

  // The rows PlotLegend draws (as legend_data), without depending on frame geometry
  const legend_track_items = $derived.by(() => {
    const first_seen = legend_row_dedupe()
    return [
      ...scatter_legend_rows(assigned_series),
      ...fill_regions.flatMap((fill) =>
        fill.show_in_legend !== false && fill.label
          ? [{ label: fill.label, legend_group: fill.legend_group }]
          : [],
      ),
      ...error_bands.flatMap((band) =>
        band.show_in_legend !== false && band.label ? [{ label: band.label }] : [],
      ),
    ].filter(first_seen)
  })

  const resolved_marginals = $derived(
    normalize_marginals(marginals, { top: true, right: true }, tooltip_inherited(tooltip)),
  )
  // A series' color (palette fallback) for marginals and density contours
  const series_color = (srs: DataSeries<Metadata> | undefined, idx: number): string =>
    extract_series_color(srs, plot_color(idx))
  // Generic marginal input, skipped while no strip is enabled
  const marginal_series = $derived<MarginalSeriesInput[]>(
    Object.values(resolved_marginals).some(Boolean)
      ? assigned_series.map((srs, idx) => ({
          x: srs?.x ?? [],
          y: srs?.y ?? [],
          color: series_color(srs, idx),
          label: srs?.label,
          visible: srs?.visible ?? true,
          x_axis: srs?.x_axis,
          y_axis: srs?.y_axis,
        }))
      : [],
  )
  const color_scale_config = $derived(to_color_scale_config(color_scale))
  // Finite color and size bounds across all series, reading only the scale types so
  // scheme/radius changes don't re-scan the values
  const color_scale_type = $derived(color_scale_config.type)
  const size_scale_type = $derived(size_scale.type)
  const scale_ranges = $derived(
    collect_scale_ranges(
      [
        ...assigned_series,
        ...(heatmap_grid?.values ?? []).map((row) => ({ color_values: row })),
      ],
      { color: color_scale_type, size: size_scale_type },
    ),
  )
  const has_color_scale = $derived(
    scale_ranges.color_extent.n_finite > 0 ||
      Object.keys(color_bar?.categories ?? {}).length > 0,
  )
  const show_colorbar = $derived(
    Boolean(
      width > 0 &&
      height > 0 &&
      color_bar &&
      (has_color_scale || color_bar.property_options?.length),
    ),
  )
  const auto_color_range = $derived(scale_ranges.color_range)
  let size_scale_fn = $derived(create_size_scale(size_scale, scale_ranges.size_range))
  const resolved_color_scale = $derived(
    resolve_color_scale(color_scale_config, auto_color_range),
  )
  const color_scale_fn = $derived(resolved_color_scale.color_fn)

  // === Size legend: solver-placed clear of the data, after the legend and colorbar ===
  // Only for drawn markers, and only when the scale gives 2+ legend values distinct radii
  const has_sized_markers = $derived(
    show_points &&
      assigned_series.some(
        (srs) =>
          srs &&
          srs.visible !== false &&
          has_marker(srs, `points`) &&
          srs.size_values?.some(Number.isFinite),
      ),
  )
  const size_legend_items = $derived(
    size_legend && has_sized_markers ? size_legend_entries(size_scale_fn, size_legend) : [],
  )
  const show_size_legend = $derived(
    width > 0 &&
      height > 0 &&
      (size_legend_items.length >= 2 || Boolean(size_legend?.property_options?.length)),
  )
  const size_legend_deco = create_placed_decoration({
    id: `size-legend`,
    kind: () => ({ kind: `free-annotation` }),
    enabled: () => show_size_legend,
    config: () => size_legend,
    fallback_footprint: () => ({ width: 120, height: 40 }),
    clearance: 12,
    dims: () => ({ width, height }),
    decoration_solution: () => frame.decoration_solution,
  })
  const annotation_deco = create_annotation_decoration({
    enabled: () => Boolean(annotation) && width > 0 && height > 0,
    dims: () => ({ width, height }),
    decoration_solution: () => frame.decoration_solution,
  })

  // InternalPoints built once per data change, picked by range on each pan/zoom frame
  const materialized_series = $derived(materialize_series_points(assigned_series))
  // Marker paint order: densest last under point_density. Only drawing reorders, so lookups,
  // keyboard order and exports keep data order
  const draw_order = (points: InternalPoint<Metadata>[]) =>
    point_density ? densest_last(points) : points
  // culled against the displayed domains: a derived x2's (forward of x's range, not the pixel-
  // sampled scale domain, which depends on the padding these points feed), not its own range
  const shown_ranges = $derived.by((): Record<FacetAxis, Vec2> => {
    const { derive } = final_x2_axis
    return {
      x: [x_min, x_max],
      x2: derive ? [derive.forward(x_min), derive.forward(x_max)] : [x2_min, x2_max],
      y: [y_min, y_max],
      y2: [y2_min, y2_max],
    }
  })
  let filtered_series = $derived(filter_series_to_ranges(materialized_series, shown_ranges))
  const hoverable_series = $derived(filtered_series.filter((srs) => srs.hoverable !== false))
  const underlay_directions = $derived(
    new Map(
      assigned_series.flatMap((srs) =>
        (srs?.line_underlays ?? []).map(
          (layer) => [layer.x, strict_x_direction(layer.x)] as const,
        ),
      ),
    ),
  )
  // The series each draw loop walks, so a plot of many lines (a band structure's) reconciles
  // only those in view (log y axes hold lines below them at their floor)
  const log_y_axes = $derived.by(() => {
    const axes = { y: final_y_axis, y2: final_y2_axis }
    const is_log = (key: keyof typeof axes) =>
      get_scale_type_name(axes[key].scale_type) === `log`
    return new Set(([`y`, `y2`] as const).filter(is_log))
  })
  const line_series = $derived(
    filtered_series.filter(
      (srs) => has_marker(srs, `line`) && line_reaches_view(srs, shown_ranges, log_y_axes),
    ),
  )
  // Share one native SVG clip per stroke radius so peaks at axis limits survive export.
  // Keep stroke styles off the pan loop so moving the view never rescans a line's colors.
  const line_strokes = $derived.by(() => {
    const radii = new Set<number>()
    const lines = []
    for (const srs of materialized_series) {
      if (!has_marker(srs, `line`)) continue
      const series_idx = srs.orig_series_idx
      const override = series_idx === active_series_idx ? styles.line : undefined
      const line_width = override?.width ?? srs.line_style?.width ?? 2
      let widest = line_width
      for (const layer of srs.line_underlays ?? [])
        widest = Math.max(widest, layer.line_style?.width ?? 1)
      const radius = Math.ceil(widest / 2)
      radii.add(radius)
      lines[series_idx] = { override, line_width, radius }
    }
    return { lines, radii }
  })
  const marker_series = $derived(
    filtered_series.flatMap((series_data, series_pos) =>
      has_marker(series_data, `points`) ? [{ series_data, series_pos }] : [],
    ),
  )

  // === Density contours ===
  // One KDE per series in its own px frame, levels from a grid over the whole series
  const density_config = $derived(density_contours === true ? {} : density_contours || null)
  // Computed in a frame scaled like the plot's but not offset, so pans reuse them
  const density_levels = $derived.by(() => {
    if (!density_config) return []
    const fractions = density_level_fractions(density_config.levels)
    // Non-finite values and log-invalid ones become NaN pixels, which the grid skips
    const to_px = (axis: FacetAxis): ((val: number) => number) => {
      const { derive } = final_x2_axis
      // a derived x2 sits where x puts its inverse: densities in that rendered metric
      if (axis === `x2` && derive) {
        const x_px = to_px(`x`)
        return (val) => x_px(derive.inverse(val))
      }
      const { scale_type } = {
        x: final_x_axis,
        x2: final_x2_axis,
        y: final_y_axis,
        y2: final_y2_axis,
      }[axis]
      const [display_val, slope] = [to_display(scale_type), frame.px_per_unit[axis]]
      return (val: number) => slope * display_val(val)
    }
    return assigned_series.map((srs) => {
      if (!srs || srs.visible === false) return null
      const x_px = to_px(srs.x_axis === `x2` ? `x2` : `x`)
      const y_px = to_px(srs.y_axis === `y2` ? `y2` : `y`)
      const xs = Float64Array.from({ length: srs.x.length }, (_, idx) => x_px(srs.x[idx]))
      const ys = Float64Array.from({ length: srs.x.length }, (_, idx) => y_px(srs.y[idx]))
      return level_densities(xs, ys, fractions, { bandwidth: density_config.bandwidth })
    })
  })
  const density_layers = $derived.by(() => {
    if (!density_config) return []
    const [plot_width, plot_height] = [width - pad.l - pad.r, height - pad.t - pad.b]
    if (plot_width <= 0 || plot_height <= 0) return []
    const { levels, bandwidth } = density_config
    return assigned_series.flatMap((srs, series_idx) => {
      if (!srs || srs.visible === false) return []
      const x_scale = srs.x_axis === `x2` ? x2_scale_fn : x_scale_fn
      const y_scale = srs.y_axis === `y2` ? y2_scale_fn : y_scale_fn
      // x drives the point count. Non-finite values (arcsinh reads a JSON null as 0) become
      // NaN pixels, which the density grid skips.
      const [xs, ys] = [new Float64Array(srs.x.length), new Float64Array(srs.x.length)]
      for (let idx = 0; idx < xs.length; idx++) {
        const [x_val, y_val] = [srs.x[idx], srs.y[idx]]
        const finite = Number.isFinite(x_val) && Number.isFinite(y_val)
        xs[idx] = finite ? x_scale(x_val) - pad.l : NaN
        ys[idx] = finite ? y_scale(y_val) - pad.t : NaN
      }
      const contours = compute_density_contours(xs, ys, {
        width: plot_width,
        height: plot_height,
        levels,
        bandwidth,
        densities: density_levels[series_idx],
      })
      return contours.length
        ? [{ series_idx, color: series_color(srs, series_idx), contours }]
        : []
    })
  })

  // Tally line series/points to budget path-morph tweens (see resolve_line_tween)
  let line_tween_load = $derived.by(() => {
    if (!show_lines) return { series: 0, points: 0 }
    let [n_series, n_points] = [0, 0]
    for (const srs of filtered_series) {
      if (!has_marker(srs, `line`)) continue
      const line_layers = [srs, ...(srs.line_underlays ?? [])]
      n_series += line_layers.length
      n_points += line_layers.reduce((sum, layer) => sum + layer.x.length, 0)
    }
    return { series: n_series, points: n_points }
  })

  let visible_marker_count = $derived.by(() => {
    if (!show_points) return 0
    let count = 0
    for (const series_data of filtered_series) {
      if (has_marker(series_data, `points`)) count += series_data.filtered_data.length
    }
    return count
  })

  // One effective selection drives drawing, legends, and controls after data replacement.
  const active_series_idx = $derived(
    assigned_series[selected_series_idx]
      ? selected_series_idx
      : assigned_series.findIndex(Boolean),
  )

  // Marker styles shared by the canvas and SVG paths; per-series constants are read once
  const dense_markers = $derived(visible_marker_count >= DENSE_MARKER_COUNT)
  const style_builder = (series_data: MaterializedSeries<Metadata>) => {
    const series_idx = series_data.orig_series_idx
    const point_ctrl = series_idx === active_series_idx ? styles.point : undefined
    const [sparse_radius, dense_radius] = has_marker(series_data, `line`) ? [2.5, 2] : [3, 2.5]
    const default_radius = dense_markers ? dense_radius : sparse_radius
    const default_fill = plot_color(series_idx)
    // A global symbol replaces the series cycle; authored point symbols still win.
    const default_symbol = styles.point?.symbol_type ?? get_series_symbol(series_idx)
    const fallback_stroke = wrapper_text_color.current
    const { stroke_width: default_stroke_width, stroke_opacity: default_stroke_opacity } =
      DEFAULTS.scatter.point
    const [size_fn, color_fn] = [size_scale_fn, color_scale_fn]
    return (point: InternalPoint<Metadata>): MarkerStyle => {
      const pt = point.point_style
      const stroke = point_ctrl?.stroke_color ?? pt?.stroke
      return {
        radius: is_finite_number(point.size_value)
          ? size_fn(point.size_value)
          : (point_ctrl?.size ?? pt?.radius ?? default_radius),
        // A size_value overrides any static symbol area, so the size legend reads true
        symbol_size: is_finite_number(point.size_value)
          ? undefined
          : (pt?.symbol_size ?? undefined),
        symbol_type: pt?.symbol_type ?? default_symbol,
        fill: is_finite_number(point.color_value)
          ? color_fn(point.color_value)
          : (point_ctrl?.color ?? pt?.fill ?? default_fill),
        fill_opacity: point_ctrl?.opacity ?? pt?.fill_opacity ?? 1,
        stroke: stroke ?? fallback_stroke,
        stroke_width: point_ctrl?.stroke_width ?? pt?.stroke_width ?? default_stroke_width,
        stroke_opacity:
          point_ctrl?.stroke_opacity ??
          pt?.stroke_opacity ??
          (stroke == null ? default_stroke_opacity : 1),
      }
    }
  }
  // Each series' styles by point_idx, per data or style change. Points drawn alike share one
  // object (batched by identity on canvas). `unsafe` holds authored paint a canvas can't parse.
  const marker_styles = $derived.by(() => {
    const by_series = new Map<number, { by_idx: MarkerStyle[]; unsafe: Set<MarkerStyle> }>()
    for (const series_data of materialized_series) {
      // line-only series draw no markers (their error bars restyle through style_of)
      if (!has_marker(series_data, `points`)) continue
      const style_for = style_builder(series_data)
      const shared = new Map<PointStyle | undefined, MarkerStyle>()
      const by_idx: MarkerStyle[] = []
      const unsafe = new Set<MarkerStyle>()
      for (const point of series_data.points) {
        const by_value =
          is_finite_number(point.size_value) || is_finite_number(point.color_value)
        let style = by_value ? undefined : shared.get(point.point_style)
        if (!style) {
          style = style_for(point)
          if (!by_value) shared.set(point.point_style, style)
          const fill_safe =
            is_finite_number(point.color_value) || canvas_safe_color(style.fill)
          if (!fill_safe || !canvas_safe_color(style.stroke)) unsafe.add(style)
        }
        by_idx[point.point_idx] = style
      }
      by_series.set(series_data.orig_series_idx, { by_idx, unsafe })
    }
    return by_series
  })
  // A point's style; a point outliving its data (a pinned one, say) is styled afresh
  const style_of = (point: InternalPoint<Metadata>): MarkerStyle => {
    const cached = marker_styles.get(point.series_idx)?.by_idx[point.point_idx]
    if (cached) return cached
    const series_data = materialized_series.find(
      (srs) => srs.orig_series_idx === point.series_idx,
    )
    if (!series_data) throw new Error(`ScatterPlot: no series ${point.series_idx} to style`)
    return style_builder(series_data)(point)
  }

  // Per-series data->pixel projection: `point` places a marker (with point_offset), `line`
  // holds non-positive log-y values at the domain floor. `scales`/`reach` serve anchored lines.
  const series_projector = (
    series_data: Pick<DataSeries, `x_axis` | `y_axis`>,
    scales: typeof frame.scales = frame.scales,
    reach = 0,
  ) => {
    const [x_ax, y_ax] = series_axes(series_data)
    const [x_scale, y_scale] = [scales[x_ax], scales[y_ax]]
    const y_line_scale = frame.value_scale(y_ax, scales)
    // x needs the same floor for error bars, whose ends at or below zero have no log pixel
    const x_line_scale = frame.value_scale(x_ax, scales)
    const x_px = (point: InternalPoint<Metadata>): number =>
      x_scale(point.x) + (point.point_offset?.x ?? 0)
    const y_px = (point: InternalPoint<Metadata>): number =>
      y_scale(point.y) + (point.point_offset?.y ?? 0)
    return {
      x_scale,
      y_scale,
      y_line_scale,
      // a marker's centre, also per coordinate for loops that shouldn't allocate a pair
      point: (point: InternalPoint<Metadata>): Vec2 => [x_px(point), y_px(point)],
      x_px,
      y_px,
      // Error-bar ends in the point's offset frame, held at the log domain floor (not NaN)
      error_span: (point: InternalPoint<Metadata>, axis: `x` | `y`): Vec2 | null => {
        const error = axis === `x` ? point.x_error : point.y_error
        if (!error || (error[0] === 0 && error[1] === 0)) return null
        const [value, offset] =
          axis === `x`
            ? [point.x, point.point_offset?.x ?? 0]
            : [point.y, point.point_offset?.y ?? 0]
        const scale = axis === `x` ? x_line_scale : y_line_scale
        const [lo, hi] = [scale(value - error[0]) + offset, scale(value + error[1]) + offset]
        return Number.isFinite(lo) && Number.isFinite(hi) ? [lo, hi] : null
      },
      line: (
        line: Pick<DataSeries, `x` | `y` | `line_style`>,
        direction: -1 | 0 | 1,
      ): ReturnType<typeof project_line_points> => {
        const margin = 2 * Math.max(line.line_style?.width ?? 2, styles.line?.width ?? 2)
        // Dashes and morph tweens need stable vertices, so they never crop or decimate
        const dashed = [line.line_style?.dash, styles.line?.dash].some(
          (dash) => dash && dash !== `none` && dash !== `solid`,
        )
        const crop = !dashed && lines_snap
        const stroke = Math.min(line.line_style?.width ?? 1, styles.line?.width ?? Infinity)
        return project_line_points(
          line,
          x_scale,
          y_line_scale,
          [
            Number(x_scale.invert(pad.l - margin - reach)),
            Number(x_scale.invert(width - pad.r + margin + reach)),
          ],
          crop ? direction : 0,
          line.line_style?.curve,
          // a device pixel, or half the stroke (underlays default to 1) to cover what's dropped
          crop ? Math.min(1 / (devicePixelRatio.current ?? 1), stroke / 2) : 0,
        )
      },
    }
  }

  // === Lines during a pan ===
  // Mid-pan, lines keep the start view's paths, shifted (see create_pan_anchor). Only while
  // lines snap (a morph would glide on release) and on linear axes (log floors move).
  const lines_snap = $derived.by(() => {
    const duration = resolved_line_tween?.duration
    return typeof duration === `number` && duration <= 0
  })
  const lines_anchorable = $derived(
    lines_snap &&
      [final_x_axis, final_x2_axis, final_y_axis, final_y2_axis].every(
        ({ scale_type }) => get_scale_type_name(scale_type) !== `log`,
      ),
  )
  const line_anchor = create_pan_anchor(frame, () => lines_anchorable, [`x`, `x2`])
  // The axis pair a series plots on
  const series_axes = (srs: Pick<DataSeries, `x_axis` | `y_axis`>) =>
    [srs.x_axis === `x2` ? `x2` : `x`, srs.y_axis === `y2` ? `y2` : `y`] as const
  // The shift of a series' line paths (none unless anchored mid-pan)
  const line_transform = (series_data: Pick<DataSeries, `x_axis` | `y_axis`>) =>
    line_anchor.transform(...series_axes(series_data))
  // Projected vertices by layer's x and y arrays, kept while the projection holds so an
  // unmoved Line keeps its path string. Reading every value tracks in-place $state edits.
  // A line its last crop left whole stays whole under a wider pan reach.
  type LineEntry = { params: unknown[]; reach: number; cropped: boolean; points: Vec2[] }
  const line_values_read = $derived.by(() => {
    for (const srs of series_in) {
      const layers = [srs, ...(srs?.line_underlays ?? [])]
      for (const layer of layers) {
        if (!layer) continue
        for (const values of [layer.x, layer.y]) for (const value of values) void value
      }
    }
    return {}
  })
  const line_points_cache = $derived.by(() => {
    void [line_values_read, line_anchor.scales, pad, width, styles.line, lines_snap]
    void devicePixelRatio.current // the decimation columns
    return new WeakMap<object, WeakMap<object, LineEntry>>()
  })
  const line_points = (
    series_data: Pick<DataSeries, `x_axis` | `y_axis`>,
    layer: Pick<DataSeries, `x` | `y` | `line_style` | `line_breaks`>,
    direction: -1 | 0 | 1,
  ): Vec2[] => {
    let by_y = line_points_cache.get(layer.x)
    if (!by_y) line_points_cache.set(layer.x, (by_y = new WeakMap()))
    const style = layer.line_style
    const params = [
      series_data.x_axis,
      series_data.y_axis,
      direction,
      style?.curve,
      style?.width,
      style?.dash,
      layer.line_breaks,
    ]
    const hit = by_y.get(layer.y)
    const reach = line_anchor.reach.x
    if (
      hit?.params.every((param, idx) => param === params[idx]) &&
      (hit.reach === reach || (!hit.cropped && reach > hit.reach))
    )
      return hit.points
    const { points, cropped } = series_projector(series_data, line_anchor.scales, reach).line(
      layer,
      direction,
    )
    by_y.set(layer.y, { params, reach, cropped, points })
    return points
  }

  const highlight_set = $derived(highlighted_ids == null ? null : new Set(highlighted_ids))
  const is_link_dimmed = ({ point_id }: InternalPoint<Metadata>): boolean =>
    point_id !== undefined && highlight_set?.has(point_id) === false

  // Points needing labels or effects remain in an SVG overlay
  const same_logical_point = (
    point: InternalPoint<Metadata>,
    other: { series_idx: number; point_idx: number } | null,
  ): boolean => other?.series_idx === point.series_idx && other.point_idx === point.point_idx
  const needs_static_svg_overlay = (
    point: InternalPoint<Metadata>,
    selected: typeof selected_point,
    keys: typeof selected_keys,
  ): boolean =>
    point.point_label?.text != null ||
    same_logical_point(point, selected) ||
    // Rect-selected points must be lifted out of the canvas bitmap like `selected_point`
    (keys.size > 0 && keys.has(roving_key(point.series_idx, point.point_idx))) ||
    Boolean(point.point_style?.is_highlighted && point.point_style.highlight_effect)

  // === Canvas markers during a pan or zoom ===
  // A canvas slower than a frame keeps the bitmap of the view a gesture started from, moved
  // (scaled mid-zoom) and clipped to the plot, and repaints on release, a wheel's idle, or once
  // the gesture uncovers more than its reach: REACH_PX_PER_PAINT_MS per ms a repaint costs
  // (building the batch plus painting it), so a drag of ~1 px/ms spends a quarter of its time
  // repainting. Other changes mid-gesture show then too. Needs the one axis pair all marker
  // series plot on, which the bitmap moves with. Such a slow canvas also paints the points up
  // to that reach past the plot (overscan), so the gesture uncovers markers, not blank strips.
  const SLOW_PAINT_MS = 16
  const REACH_PX_PER_PAINT_MS = 4
  const marker_axes = $derived.by(() => {
    const pairs = materialized_series
      .filter((srs) => has_marker(srs, `points`))
      .map(series_axes)
    const [first, ...others] = pairs
    if (!first) return null
    return others.every((pair) => pair[0] === first[0] && pair[1] === first[1]) ? first : null
  })
  // a canvas a paint finds slow repaints once with overscan, ready for a gesture. That rebuild
  // gets a task of its own: run inside the paint's, it doubled the cost of mounting the chart
  let slow_seen = $state(false)
  let slow_timer: ReturnType<typeof setTimeout> | undefined
  const marker_canvas = create_marker_canvas(
    () => ({
      markers: canvas_markers ?? no_markers,
      width: width + 2 * canvas_layer.overscan[0],
      height: height + 2 * canvas_layer.overscan[1],
    }),
    () => {
      if (slow_seen || slow_timer !== undefined || !is_slow()) return
      slow_timer = setTimeout(() => (slow_seen = true), 0)
    },
  )
  onDestroy(() => clearTimeout(slow_timer))
  let build_ms = 0 // the last batch build's, not reactive like paint_ms
  const repaint_ms = () => build_ms + marker_canvas.paint_ms
  const is_slow = () => repaint_ms() > SLOW_PAINT_MS && marker_axes !== null
  // the reach the held bitmap was painted with: holding it further would uncover blanks
  let painted_reach = 0
  const marker_anchor = create_pan_anchor(frame, is_slow, FACET_AXES, {
    scalable: true,
    max_reach: () => painted_reach,
  })
  const no_markers = create_marker_batch(0)
  const marker_shift = $derived(marker_axes && marker_anchor.transform(...marker_axes))
  type CanvasLayer = { markers: MarkerBatch | null; overscan: Vec2 }
  // The layer painted for the anchor's view, returned as is while the anchor holds
  let anchored_layer: (CanvasLayer & { scales: typeof frame.scales }) | null = null

  // Canvas markers for every plain point (null when markers must be SVG) and the px the
  // canvas extends past the plot on each side in x and y
  const canvas_layer = $derived.by((): CanvasLayer => {
    const { held, scales } = marker_anchor
    if (held && anchored_layer?.scales === scales) return anchored_layer
    const reach = slow_seen && is_slow() ? REACH_PX_PER_PAINT_MS * repaint_ms() : 0
    const overscan: Vec2 = [
      Math.min(frame.chart_width, reach),
      Math.min(frame.chart_height, reach),
    ]
    const start = performance.now()
    const markers = build_canvas_markers(scales, overscan)
    build_ms = performance.now() - start
    painted_reach = reach
    anchored_layer = { scales, markers, overscan }
    return anchored_layer
  })
  const canvas_markers = $derived(canvas_layer.markers)
  // Series filtered to the overscan band around the view, for the points only it holds
  const overscan_series = (scales: typeof frame.scales, [over_x, over_y]: Vec2) => {
    if (!marker_axes || (!over_x && !over_y)) return []
    const widened = (axis: FacetAxis, over: number): Vec2 => {
      const [lo, hi] = scales[axis].range().toSorted((px_a, px_b) => px_a - px_b)
      const ends = [lo - over, hi + over].map((px) => Number(scales[axis].invert(px)))
      return [Math.min(...ends), Math.max(...ends)]
    }
    const [marker_x, marker_y] = marker_axes
    return filter_series_to_ranges(materialized_series, {
      ...shown_ranges,
      [marker_x]: widened(marker_x, over_x),
      [marker_y]: widened(marker_y, over_y),
    })
  }
  const build_canvas_markers = (
    scales: typeof frame.scales,
    overscan: Vec2,
  ): MarkerBatch | null => {
    const canvas_requested =
      marker_renderer === `canvas` ||
      (marker_renderer === `auto` && visible_marker_count > CANVAS_MARKER_THRESHOLD)
    const needs_svg_events = Object.entries(point_events ?? {}).some(
      ([name, handler]) => name !== `onclick` && Boolean(handler),
    )
    if (!canvas_requested || !show_points || needs_svg_events) return null
    // unmeasured, the frame renders no SVG, yet use_canvas_markers is read outside it: skip a
    // batch the measured size replaces (a fifth of mounting 100k points)
    if (!width || !height) return no_markers
    const selected = selected_point
    const keys = selected_keys
    const [over_x, over_y] = overscan
    // the plot area grown by the markers' edge reach: points in it are the view's own (an
    // out-of-range point peeking in stays unpainted, as in SVG), past it only overscan
    const [left, right] = [pad.l - edge_px, width - pad.r + edge_px]
    const [top, bottom] = [pad.t - edge_px, height - pad.b + edge_px]
    const passes = [filtered_series, overscan_series(scales, overscan)]
    const overscan_count = passes[1].reduce((sum, srs) => sum + srs.filtered_data.length, 0)
    const markers = create_marker_batch(visible_marker_count + overscan_count)
    // Link-dimmed markers paint in a first pass, so the highlighted ones sit on top of them
    for (const dimmed_pass of highlight_set ? [true, false] : [false]) {
      for (const [pass_idx, series_list] of passes.entries()) {
        for (const series_data of series_list) {
          if (!has_marker(series_data, `points`)) continue
          const series_styles = marker_styles.get(series_data.orig_series_idx)
          if (!series_styles) continue
          const { by_idx, unsafe } = series_styles
          const project = series_projector(series_data, scales)
          const legend_opacity = is_legend_dimmed(series_data.orig_series_idx) ? 0.25 : 1
          for (const point of draw_order(series_data.filtered_data)) {
            const style = by_idx[point.point_idx]
            if (unsafe.has(style)) return null
            if (is_link_dimmed(point) !== dimmed_pass) continue
            if (pass_idx === 0 && needs_static_svg_overlay(point, selected, keys)) continue
            const [x_px, y_px] = [project.x_px(point), project.y_px(point)]
            const in_view = x_px >= left && x_px <= right && y_px >= top && y_px <= bottom
            if (pass_idx === 1 && in_view) continue
            const opacity = dimmed_pass ? 0.25 : legend_opacity
            push_marker(markers, x_px + over_x, y_px + over_y, opacity, style)
          }
        }
      }
    }
    return markers
  }
  const use_canvas_markers = $derived(canvas_markers !== null)
  // In canvas mode only labelled/selected/highlighted points get SVG nodes (apart from the
  // hover, so a pointer move doesn't rescan every point)
  const static_overlay_points_by_series = $derived.by(() => {
    if (!use_canvas_markers) return []
    const selected = selected_point
    const keys = selected_keys
    return filtered_series.map((series_data) =>
      series_data.filtered_data.filter((point) =>
        needs_static_svg_overlay(point, selected, keys),
      ),
    )
  })
  // Plus the hovered and pinned points, matched by logical key rather than identity
  const svg_overlay_points_by_series = $derived.by(() => {
    const lit_points = [tooltip_point, pin.is(tooltip_point) ? null : pin.value]
    return static_overlay_points_by_series.map((points, series_pos) => {
      const extra = lit_points.filter(
        (lit_pt): lit_pt is InternalPoint<Metadata> =>
          lit_pt != null &&
          lit_pt.point_label?.text == null &&
          lit_pt.series_idx === filtered_series[series_pos].orig_series_idx &&
          !points.some((point) => same_logical_point(point, lit_pt)),
      )
      return extra.length ? [...points, ...extra] : points
    })
  })

  // Computed fill regions: merge fill_regions and converted error_bands, resolve boundaries
  type FillSource = `fill_region` | `error_band`
  type ComputedFill = FillRegion & {
    idx: number
    source_type: FillSource
    source_idx: number
    hover_key: string
    path_segments: FillPaths[]
  }
  type TaggedRegion = Pick<ComputedFill, `source_type` | `source_idx` | `hover_key`> & {
    region: FillRegion | null
  }
  // Hover and {#each} key: a fill's id while unique (as text) within its source, else its index
  const tag_regions = <Item extends { id?: string | number }>(
    items: readonly Item[],
    source_type: FillSource,
    to_region: (item: Item) => FillRegion | null,
  ): TaggedRegion[] =>
    items.map((item, source_idx) => ({
      region: to_region(item),
      source_type,
      source_idx,
      hover_key:
        item.id != null && items.filter(({ id }) => `${id}` === `${item.id}`).length === 1
          ? `${source_type}:id:${item.id}`
          : `${source_type}:idx:${source_idx}`,
    }))
  // Series refs matching no series, as a string so the same broken refs warn once
  const missing_fill_refs = $derived(
    assigned_series.length === 0
      ? ``
      : [
          ...fill_regions.flatMap(({ upper, lower }) => [upper, lower]),
          ...error_bands.map(({ series: ref }) => ref),
        ]
          .filter(
            (ref) =>
              typeof ref === `object` &&
              ref.type === `series` &&
              !resolve_series_ref(ref, assigned_series),
          )
          .map((ref) => JSON.stringify(ref))
          .join(`, `),
  )
  $effect(() => {
    if (missing_fill_refs)
      console.warn(`ScatterPlot: fill references no series: ${missing_fill_refs}`)
  })
  let computed_fills = $derived.by((): ComputedFill[] => {
    if (fill_regions.length === 0 && error_bands.length === 0) return []
    const all_regions = [
      ...tag_regions(fill_regions, `fill_region`, (region) => region),
      ...tag_regions(error_bands, `error_band`, (band) =>
        convert_error_band_to_fill_region(band, assigned_series),
      ),
    ]

    const axis_scales = {
      x: { scale: x_scale_fn, config: final_x_axis, domain: [x_min, x_max] as Vec2 },
      x2: { scale: x2_scale_fn, config: final_x2_axis, domain: [x2_min, x2_max] as Vec2 },
      y: { scale: y_scale_fn, config: final_y_axis, domain: [y_min, y_max] as Vec2 },
      y2: { scale: y2_scale_fn, config: final_y2_axis, domain: [y2_min, y2_max] as Vec2 },
    }

    return all_regions
      .filter((entry): entry is TaggedRegion & { region: FillRegion } => entry.region !== null)
      .map(({ region, source_type, source_idx, hover_key }, idx) => {
        // A region draws against its (series-implied) axes, and hides with its series
        const { series_hidden, ...axes } = resolve_fill_binding(region, assigned_series)
        const [x_ax, y_ax] = [axis_scales[axes.x_axis], axis_scales[axes.y_axis]]
        // On log axes, non-positive coords are held at the domain floor before scaling
        const x_px = log_floor_scale(x_ax.scale, x_ax.config.scale_type, x_ax.domain)
        const y_px = log_floor_scale(y_ax.scale, y_ax.config.scale_type, y_ax.domain)
        // x_domain anchors flat boundaries
        const domains = {
          x_domain: x_ax.domain,
          x_scale_type: x_ax.config.scale_type,
          y_domain: y_ax.domain,
          y_scale_type: y_ax.config.scale_type,
          y2_domain: axis_scales.y2.domain,
        }
        // Hidden fills keep an entry without paths so their legend item persists greyed-out
        const hidden = region.visible === false || series_hidden
        const path_segments = hidden
          ? []
          : (region.polygon
              ? [polygon_paths(region.polygon, x_px, y_px)]
              : compute_fill_segments(region, assigned_series, domains).map((seg) =>
                  fill_paths(seg, x_px, y_px),
                )
            ).filter((paths) => paths !== null)

        // Drop only visible fills with no geometry; keep hidden ones for the legend
        if (!hidden && path_segments.length === 0) return null

        return {
          ...region,
          ...(hidden && { visible: false }),
          ...axes,
          idx,
          source_type,
          source_idx,
          hover_key,
          path_segments,
        }
      })
      .filter((fill) => fill !== null)
  })

  // Series rows don't depend on the fills, which every pan rebuilds
  const series_legend_items = $derived(
    build_series_legend_items(assigned_series, color_scale_fn, styles, active_series_idx),
  )
  let legend_data = $derived([
    ...series_legend_items,
    ...build_fill_legend_items(computed_fills),
  ])
  // A string, so data updates that keep the lookalike rows don't warn again
  const lookalike_label = $derived(lookalike_legend_label(series_legend_items))
  $effect(() => {
    if (lookalike_label)
      console.warn(
        `ScatterPlot: identical legend rows "${lookalike_label}", give them a shared legend_id`,
      )
  })
  const active_legend_idx = $derived.by(() => {
    const idx = pin.shown(tooltip_point)?.series_idx ?? frame.hovered_series_idx
    if (idx == null || !series[idx]) return null
    return (
      legend_data.find((item) =>
        same_legend_item(series[idx], series[item.series_idx], idx, item.series_idx),
      )?.series_idx ?? idx
    )
  })
  // legend_track_items avoids a frame -> visibility -> computed fills -> frame cycle
  const should_show_legend = $derived(
    resolve_legend_visibility(show_legend, legend, legend_track_items.length),
  )

  // Group fills by z-index for ordered rendering; no z_index lands in below-lines
  let fills_by_z = $derived.by(() => {
    const groups: Record<LayerZIndex, typeof computed_fills> = {
      [`below-grid`]: [],
      [`below-lines`]: [],
      [`below-points`]: [],
      [`above-all`]: [],
    }
    for (const fill of computed_fills) groups[fill.z_index ?? `below-lines`].push(fill)
    return groups
  })

  // Marks tween in px, so a resize would glide them in from where the old size put them: they
  // snap until the frame after a resize, as while panning
  const size_key = $derived(`${width} ${height}`)
  let tweened_size = $state(``)
  $effect(() => {
    const key = size_key
    const frame_id = requestAnimationFrame(() => (tweened_size = key))
    return () => cancelAnimationFrame(frame_id)
  })
  // Snap marks while panning: animating leaves them trailing the axes while hover
  // hit-testing already uses live scales
  const snap_marks = $derived(pan_zoom.is_panning || size_key !== tweened_size)
  const effective_point_tween = $derived(
    use_canvas_markers || snap_marks ? { duration: 0 } : point_tween,
  )
  const resolved_line_tween = $derived(resolve_line_tween(line_tween, line_tween_load))
  const effective_line_tween = $derived(snap_marks ? { duration: 0 } : resolved_line_tween)

  const hover_radius = $derived(hover_config.threshold_px ?? 20)

  // Lazy screen-space grid over every visible marker so a pointer move probes nearby cells only
  const hover_index = $derived.by(() => {
    if (hover_config.mode === `x` || hover_config.mode === `y`) return null
    let n_points = 0
    for (const series_data of hoverable_series) n_points += series_data.filtered_data.length
    const points: InternalPoint<Metadata>[] = []
    const [cx, cy] = [new Float64Array(n_points), new Float64Array(n_points)]
    for (const series_data of hoverable_series) {
      const project = series_projector(series_data)
      for (const point of series_data.filtered_data) {
        cx[points.length] = project.x_px(point)
        cy[points.length] = project.y_px(point)
        points.push(point)
      }
    }
    return build_spatial_index_at(points, cx, cy, hover_radius)
  })
  // Series drawing markers, which clicks on canvas markers are limited to
  const marker_series_idxs = $derived(
    new Set(marker_series.map(({ series_data }) => series_data.orig_series_idx)),
  )

  type AxisHit = {
    point: InternalPoint<Metadata>
    axis_distance: number
    cross_distance: number
  }
  // A series' point within the hover radius of a pixel along one screen axis if it beats `best`
  // (nearer on that axis, on a tie nearer on the other), else `best`. Only x-monotonic series
  // are binary-searched (to the target's neighbours and their x ties); `y` scans every point.
  const nearer_on_axis = (
    best: AxisHit | null,
    series_data: (typeof filtered_series)[number],
    axis: `x` | `y`,
    axis_rel: number,
    cross_rel: number,
  ): AxisHit | null => {
    const { filtered_data: points, x_direction: direction } = series_data
    if (points.length === 0) return best
    const project = series_projector(series_data)
    let start = 0
    let end = points.length
    if (axis === `x` && direction !== 0) {
      const target_x = Number(project.x_scale.invert(axis_rel))
      const lower_idx = partition_point(points, (point) =>
        direction > 0 ? point.x < target_x : point.x > target_x,
      )
      start = Math.max(0, lower_idx - 1)
      end = Math.min(points.length, lower_idx + 1)
      while (start > 0 && points[start - 1].x === points[start].x) start--
      while (end < points.length && points[end].x === points[end - 1].x) end++
    }
    // Hot in `y` mode: no pair per point, cross coordinate only for points tying the best
    const [axis_px, cross_px] =
      axis === `x` ? [project.x_px, project.y_px] : [project.y_px, project.x_px]
    let nearer: InternalPoint<Metadata> | null = null
    let axis_distance = best?.axis_distance ?? Number.POSITIVE_INFINITY
    let cross_distance = best?.cross_distance ?? Number.POSITIVE_INFINITY
    for (let point_idx = start; point_idx < end; point_idx++) {
      const point = points[point_idx]
      const point_axis = Math.abs(axis_px(point) - axis_rel)
      if (!(point_axis <= axis_distance)) continue
      const point_cross = Math.abs(cross_px(point) - cross_rel)
      if (point_axis < axis_distance || point_cross < cross_distance) {
        nearer = point
        axis_distance = point_axis
        cross_distance = point_cross
      }
    }
    return nearer && axis_distance <= hover_radius
      ? { point: nearer, axis_distance, cross_distance }
      : best
  }

  // A line passes through every finite point of its series, also those out of view
  const line_vertices = $derived(
    new Map(materialized_series.map((srs) => [srs.orig_series_idx, srs.points])),
  )
  // Where a series' line is drawn at a pixel along one screen axis, between two of its
  // samples and inside the plot (of several such places the one nearest `cross_rel`, by its
  // chord): a point there carrying the nearer sample's index and metadata. Null where the
  // series draws no line across it, or one whose curve takes the whole line to place (natural,
  // basis, cardinal, Catmull–Rom). Series in x order are binary-searched along x; anything else scans
  // every segment.
  const line_point_at = (
    series_data: (typeof filtered_series)[number],
    axis: `x` | `y`,
    axis_rel: number,
    cross_rel: number,
  ): InternalPoint<Metadata> | null => {
    const points = line_vertices.get(series_data.orig_series_idx) ?? []
    const curve = series_data.line_style?.curve ?? `monotone`
    if (
      !show_lines ||
      !has_marker(series_data, `line`) ||
      points.length < 2 ||
      !is_local_curve(curve)
    )
      return null
    const { x_scale, y_scale, y_line_scale } = series_projector(series_data)
    const [along_key, cross_key] = axis === `x` ? ([0, 1] as const) : ([1, 0] as const)
    // as the line is drawn: at the floor of a log y axis, not at all without a pixel
    const pixel = (idx: number): Vec2 => [x_scale(points[idx].x), y_line_scale(points[idx].y)]
    // whether the pen lifts between a vertex and a later one
    const breaks = series_data.line_breaks ?? []
    const lifted = (from: number, to: number) =>
      breaks[partition_point(breaks, (at) => at <= points[from].point_idx)] <=
      points[to].point_idx
    let [start, end] = [0, points.length]
    const { x_direction: direction } = series_data
    if (axis === `x` && direction !== 0) {
      const target_x = Number(x_scale.invert(axis_rel))
      end = partition_point(points, (point) =>
        direction > 0 ? point.x < target_x : point.x > target_x,
      )
      ;[start, end] = [Math.max(0, end - 1), Math.min(points.length, end + 1)]
    }
    let best: { from: number; to: number; cross: number } | null = null
    let [from, from_px]: [number, Vec2] = [-1, [NaN, NaN]] // the vertex the pen last reached
    for (let to = start; to < end; to++) {
      if (to > start && lifted(to - 1, to)) from = -1
      const to_px = pixel(to)
      if (!to_px.every(Number.isFinite)) continue
      // strictly between the two: a sample on the guide stands for itself
      const [gap_from, gap_to] = [from_px[along_key] - axis_rel, to_px[along_key] - axis_rel]
      if (from >= 0 && gap_from * gap_to < 0) {
        const cross =
          from_px[cross_key] +
          (gap_from / (gap_from - gap_to)) * (to_px[cross_key] - from_px[cross_key])
        if (!best || Math.abs(cross - cross_rel) < Math.abs(best.cross - cross_rel))
          best = { from, to, cross }
      }
      ;[from, from_px] = [to, to_px]
    }
    if (!best) return null
    // with the neighbours a monotone line's tangents take: the next vertex drawn on the same
    // pen stroke that doesn't repeat this one (d3 drops those)
    const neighbour = (idx: number, step: -1 | 1): Vec2[] => {
      const [here_x, here_y] = pixel(idx)
      for (let at = idx + step; at >= 0 && at < points.length; at += step) {
        if (lifted(Math.min(at, at - step), Math.max(at, at - step))) break
        const [at_x, at_y] = pixel(at)
        if (Number.isFinite(at_x + at_y) && (at_x !== here_x || at_y !== here_y))
          return [[at_x, at_y]]
      }
      return []
    }
    const before = neighbour(best.from, -1)
    const stroke = [...before, pixel(best.from), pixel(best.to), ...neighbour(best.to, 1)]
    const cross = line_crossing(stroke, before.length + 1, axis, axis_rel, curve)
    const [cx, cy] = axis === `x` ? [axis_rel, cross] : [cross, axis_rel]
    const cross_range = (axis === `x` ? y_scale : x_scale).range()
    if (cross < Math.min(...cross_range) || cross > Math.max(...cross_range)) return null
    const [gap_from, gap_to] = [best.from, best.to].map((idx) =>
      Math.abs(pixel(idx)[along_key] - axis_rel),
    )
    const { point_offset: _offset, ...nearer } =
      points[gap_from <= gap_to ? best.from : best.to]
    return { ...nearer, x: Number(x_scale.invert(cx)), y: Number(y_scale.invert(cy)) }
  }

  // Nearest point of any series along one screen axis (`x` or `y` hover mode)
  const axis_hover_candidate = (
    axis: `x` | `y`,
    x_rel: number,
    y_rel: number,
    markers_only: boolean,
  ) => {
    const [axis_rel, cross_rel] = axis === `x` ? [x_rel, y_rel] : [y_rel, x_rel]
    let best: AxisHit | null = null
    for (const series_data of hoverable_series) {
      if (markers_only && !has_marker(series_data, `points`)) continue
      best = nearer_on_axis(best, series_data, axis, axis_rel, cross_rel)
    }
    return best && { point: best.point, distance: best.axis_distance }
  }

  // Nearest point within the hover radius and its screen distance (along one axis in x/y modes).
  // markers_only skips line-only series, e.g. for clicks on canvas markers.
  const closest_hit_at = (x_rel: number, y_rel: number, markers_only = false) => {
    const { mode } = hover_config
    if (mode === `x` || mode === `y`)
      return axis_hover_candidate(mode, x_rel, y_rel, markers_only)
    if (!hover_index) return null
    const accept = markers_only
      ? (point: InternalPoint<Metadata>) => marker_series_idxs.has(point.series_idx)
      : undefined
    const id = query_nearest_id(hover_index, { x: x_rel, y: y_rel }, accept)
    if (id < 0) return null
    const { items, cx, cy } = hover_index
    return { point: items[id], distance: Math.hypot(cx[id] - x_rel, cy[id] - y_rel) }
  }
  // Point an on_plot_click at these coords would reach: the tooltip's candidate, but only
  // within the (usually tighter) click radius
  const plot_click_target = (hit: ReturnType<typeof closest_hit_at>) =>
    hit && hit.distance <= (hover_config.click_threshold_px ?? hover_radius) ? hit.point : null
  // Whether a plot-surface click now would land (same lookup as handle_plot_click), for the cursor
  let plot_click_armed = $state(false)
  // The pointer event on_point_hover last reported, re-sent when a data change re-resolves it
  let hover_event: MouseEvent | null = null
  function update_tooltip_point(x_rel: number, y_rel: number, evt?: MouseEvent) {
    if (!width || !height) return
    const hit = closest_hit_at(x_rel, y_rel)
    const closest_point = hit?.point ?? null
    heatmap_pointer = heatmap_grid && !hit ? { x: x_rel, y: y_rel } : null
    // canvas marker clicks reach only series that draw markers; hover still sees every point
    const click_hit = canvas_points_clickable ? closest_hit_at(x_rel, y_rel, true) : hit
    plot_click_armed = Boolean(
      (on_plot_click || canvas_points_clickable) && plot_click_target(click_hit),
    )

    if (!closest_point) {
      tooltip_point = null
      hover_event = null
      on_point_hover?.(null)
      return
    }
    // Construct handler props synchronously to avoid stale derived reads
    const props = on_point_hover && construct_handler_props(closest_point)
    // a written bindable prop is proxied anew, so skip rewriting the same point
    const next = tooltip === false ? null : closest_point
    if (!next || !same_logical_point(next, tooltip_point)) tooltip_point = next
    hover_event = evt && props ? evt : null
    if (evt && props) on_point_hover({ ...props, event: evt, point: closest_point })
  }

  // === Heatmap ===
  let heatmap_canvas = $state<HTMLCanvasElement>()
  // kept apart from painting and placing, which panning repeats
  const cell_pixels = $derived(heatmap_grid && heatmap_pixels(heatmap_grid, color_scale_fn))
  $effect(() => {
    if (!heatmap_grid || !cell_pixels || !heatmap_canvas) return
    const paint_at = (canvas: HTMLCanvasElement | undefined, pixel_ratio?: number) => {
      const surface = prepare_canvas(canvas, width, height, pixel_ratio)
      if (!surface) return
      const { ctx, pixel_ratio: ratio } = surface
      ctx.clearRect(0, 0, width * ratio, height * ratio)
      const x_edges = heatmap_grid.x_edges.map((edge) => x_scale_fn(edge) * ratio)
      const y_edges = heatmap_grid.y_edges.map((edge) => y_scale_fn(edge) * ratio)
      paint_cells(ctx, cell_pixels, x_edges, y_edges)
    }
    paint_at(heatmap_canvas)
    return set_export_painter(heatmap_canvas, paint_at)
  })
  const heatmap_contours = $derived(
    ((heatmap_grid && heatmap?.contours) || []).map(({ level, ...style }) => ({
      ...REF_LINE_STYLE_DEFAULTS,
      ...style,
      color: style.color ?? opaque_contrast_color(color_scale_fn(level)),
      lines: heatmap_grid ? trace_contour(heatmap_grid, level) : [],
    })),
  )
  const heatmap_cell_at_px = (x: number, y: number) => {
    const inside = x >= pad.l && x <= width - pad.r && y >= pad.t && y <= height - pad.b
    if (!heatmap_grid || !inside) return null
    const at = [Number(x_scale_fn.invert(x)), Number(y_scale_fn.invert(y))] as Vec2
    return heatmap_cell_at(heatmap_grid, at)
  }
  const fill_at = $derived(
    heatmap_grid &&
      ((x: number, y: number): string | null => {
        const cell = heatmap_cell_at_px(x, y)
        return cell && color_scale_fn(cell.value)
      }),
  )
  // Pointer position in px while it is near no point, and the heatmap cell there
  let heatmap_pointer = $state<Point2D | null>(null)
  const hovered_cell = $derived(
    heatmap_pointer && tooltip !== false
      ? heatmap_cell_at_px(heatmap_pointer.x, heatmap_pointer.y)
      : null,
  )

  let hover_animation_frame: number | undefined
  let pending_hover: { x_rel: number; y_rel: number; event: MouseEvent } | undefined

  function flush_pending_hover() {
    const next_hover = pending_hover
    pending_hover = undefined
    if (next_hover) update_tooltip_point(next_hover.x_rel, next_hover.y_rel, next_hover.event)
  }

  function queue_mouse_move(evt: MouseEvent) {
    hovered = true
    const coords = get_relative_coords(evt)
    if (!coords) return
    pending_hover = { x_rel: coords.x, y_rel: coords.y, event: evt }
    if (hover_animation_frame !== undefined) return
    hover_animation_frame = requestAnimationFrame(() => {
      hover_animation_frame = undefined
      flush_pending_hover()
    })
  }

  // Canvas markers have no DOM node to click, so a plot-surface click activates the nearest
  // point within the click radius instead of reaching on_plot_click
  function handle_plot_click(evt: MouseEvent) {
    const coords = get_relative_coords(evt)
    // only clicks on the plot area (the scales' pixel ranges), not its tick labels, axis
    // titles or padding
    const { x: x_scale, y: y_scale } = frame.scales
    const in_range = (value: number, [start, end]: number[]) =>
      value >= Math.min(start, end) && value <= Math.max(start, end)
    const in_plot_area =
      coords && in_range(coords.x, x_scale.range()) && in_range(coords.y, y_scale.range())
    if (
      on_empty_click &&
      in_plot_area &&
      !plot_click_target(closest_hit_at(coords.x, coords.y))
    ) {
      const [data_x, data_y] = [x_scale.invert(coords.x), y_scale.invert(coords.y)]
      on_empty_click({ x: Number(data_x), y: Number(data_y), event: evt })
    }
    if (!(on_plot_click || canvas_points_clickable)) return pin.toggle(tooltip_point)
    if (!coords) return
    const point = plot_click_target(
      closest_hit_at(coords.x, coords.y, canvas_points_clickable),
    )
    if (!point) return
    if (canvas_points_clickable) return activate_point(point, evt)
    const props = on_plot_click && construct_handler_props(point)
    if (props) on_plot_click?.({ ...props, event: evt, point })
  }

  function end_queued_mouse_move(apply_pending: boolean) {
    if (hover_animation_frame !== undefined) cancelAnimationFrame(hover_animation_frame)
    hover_animation_frame = undefined
    if (apply_pending) flush_pending_hover()
    else pending_hover = undefined
  }
  onDestroy(() => end_queued_mouse_move(false))

  // Merge user config with defaults before the effect that uses it
  let actual_label_config = $derived({
    ...LABEL_PLACEMENT_DEFAULTS,
    ...label_placement_config,
  })

  // Skip the label solver without auto-placed labels (scans assigned_series, off the frame loop)
  const is_auto_placed = (label: LabelStyle | null | undefined) =>
    Boolean(label?.auto_placement && label.text)
  let has_auto_placed_labels = $derived(
    assigned_series.some((series_data) => {
      const label = series_data?.point_label
      return Array.isArray(label) ? label.some(is_auto_placed) : is_auto_placed(label)
    }),
  )

  // Solver-placed labels carry their offset from the marker; an auto-placed label the solver
  // dropped (max_neighbors budget) renders nothing
  // Positions key on series ids: by index, a reorder (e.g. raising a selection to paint last)
  // handed each point another's label until the next solve, tweening labels away and back
  const resolve_point_label = (
    point: InternalPoint<Metadata>,
    series_id: string | number,
    cx: number,
    cy: number,
  ) => {
    const placed = label_positions[`${series_id}-${point.point_idx}`]
    const label = point.point_label ?? {}
    const style =
      label.auto_placement && actual_label_config.max_neighbors && !placed ? {} : label
    return placed ? { ...style, offset: { x: placed.x - cx, y: placed.y - cy } } : style
  }

  // Font size the svg's text inherits, which em and % label sizes scale when drawn. Re-read on
  // fullscreen and resize: the fullscreen svg takes --scatter-fullscreen-font-size
  const label_inherited_font_size = $derived.by(() => {
    void [fullscreen, width, height]
    return resolve_font_spec(frame.svg_element).font_size
  })

  // Last solve's label offsets warm-start the frames of a pan/zoom gesture (plain: tracking
  // would loop). All other solves, including the one as a gesture ends, start cold, so labels
  // at rest never depend on how the plot got there (mount settling, resizes, restyles)
  const label_offsets: LabelWarmStart = new Map()

  $effect(() => {
    if (!pan_zoom.is_panning) label_offsets.clear()
    if (!width || !height || !has_auto_placed_labels) {
      label_positions = no_label_positions
      label_offsets.clear()
      return
    }
    label_positions = compute_label_positions(
      filtered_series,
      actual_label_config,
      frame.scales,
      { width, height, pad },
      {
        warm_start: label_offsets,
        marker_reach: (point, series_data) =>
          show_points && has_marker(series_data, `points`) ? marker_reach(style_of(point)) : 0,
        inherited_font_size: label_inherited_font_size,
      },
    )
  })

  // A point's props on its own, without the other series of a shared hover
  const point_props = (
    point: InternalPoint<Metadata>,
  ): ScatterHandlerProps<Metadata> | null => {
    const hovered_series = assigned_series[point.series_idx]
    if (!hovered_series) return null
    const { x, y, color_value, metadata, series_idx } = point
    const finite_color_value = is_finite_number(color_value) ? color_value : null
    const [cx, cy] = series_projector(hovered_series).point(point)
    const active_x_config = hovered_series.x_axis === `x2` ? final_x2_axis : final_x_axis
    const active_y_config = hovered_series.y_axis === `y2` ? final_y2_axis : final_y_axis
    return {
      x,
      y,
      cx,
      cy,
      x_axis: active_x_config,
      x2_axis: final_x2_axis,
      y_axis: active_y_config,
      y2_axis: final_y2_axis,
      fullscreen,
      metadata,
      label: hovered_series.label ?? null,
      series_idx,
      x_formatted: format_value_or_num(x, active_x_config.format),
      y_formatted: format_value_or_num(y, active_y_config.format),
      raw_y: hovered_series.raw_y?.[point.point_idx],
      color_value: finite_color_value, // NaN/null draw in the series color
      color_bar: {
        value: finite_color_value,
        title: color_bar?.title ?? null,
        color_scale,
        tick_format: color_bar?.tick_format ?? null,
      },
    }
  }

  function construct_handler_props(
    point: InternalPoint<Metadata>,
  ): ScatterHandlerProps<Metadata> | null {
    const props = point_props(point)
    const { shared, mode } = hover_config
    if (!props || !shared) return props
    // `true` matches series along the hover mode's axis: x unless the mode is `y`
    const axis = shared === true ? (mode === `y` ? `y` : `x`) : shared
    const [axis_rel, cross_rel] = axis === `x` ? [props.cx, props.cy] : [props.cy, props.cx]
    const along_axis = assigned_series[point.series_idx]?.[`${axis}_axis`] ?? axis
    // The point itself stands for its series, whichever of its points tie along the axis.
    // Another series is read at a sample on the guide (within half a pixel), else off its
    // line where the guide meets it, else at its nearest sample within the hover radius.
    const others = hoverable_series.flatMap((series_data) => {
      if (series_data.orig_series_idx === point.series_idx) return []
      const sample = nearer_on_axis(null, series_data, axis, axis_rel, cross_rel)
      if (sample && sample.axis_distance < 0.5) return { hit: sample.point }
      const reading = line_point_at(series_data, axis, axis_rel, cross_rel)
      if (!reading) return sample ? { hit: sample.point } : []
      // on the hovered point's own axis the guide is at its very value, unless offset from it
      if ((series_data[`${axis}_axis`] ?? axis) === along_axis && !point.point_offset?.[axis])
        reading[axis] = point[axis]
      return { hit: reading, interpolated: true }
    })
    const points = [{ hit: point }, ...others]
      .toSorted((hit_a, hit_b) => hit_a.hit.series_idx - hit_b.hit.series_idx)
      .flatMap(({ hit, interpolated = false }) => {
        const hit_props = hit === point ? props : point_props(hit)
        if (!hit_props) return []
        const color =
          pick_tooltip_bg(hit, assigned_series[hit.series_idx], color_scale_fn) ??
          plot_color(hit.series_idx)
        // a sample's raw value is not the line's in between
        const raw_y = interpolated ? undefined : hit_props.raw_y
        return [{ ...hit_props, raw_y, point: hit, color, interpolated }]
      })
    return { ...props, shared: { axis, points } }
  }

  function point_accessible_label(point: InternalPoint<Metadata>): string {
    const metadata_label = point.metadata?.[`aria_label`]
    if (typeof metadata_label === `string`) return metadata_label
    const series_label = assigned_series[point.series_idx]?.label
    return `Select ${series_text(series_label, point.series_idx)} point ${point.point_idx + 1}`
  }

  function activate_point(point: InternalPoint<Metadata>, event: MouseEvent): void {
    if (points_interactive) event.stopPropagation()
    point_events?.onclick?.({ point, event })
    const props = construct_handler_props(point)
    tooltip_point = point
    if (props) on_point_click?.({ ...props, event, point })
  }

  let has_multiple_series = $derived(assigned_series.filter(Boolean).length > 1)

  // Non-click point_events names, computed once instead of per rendered point
  let point_event_names = $derived(
    point_events
      ? Object.keys(point_events).filter((name) => name !== `onclick` && name !== `onkeydown`)
      : [],
  )
  let points_interactive = $derived(Boolean(on_point_click || point_events?.onclick))
  // A click pins the hovered point's tooltip (see TooltipPin) unless on_plot_click or
  // clickable points take the click
  const pin_free = $derived(tooltip !== false && !on_plot_click && !points_interactive)
  const pin = new TooltipPin<
    InternalPoint<Metadata>,
    Pick<InternalPoint<Metadata>, `series_idx` | `point_idx`>
  >({
    key: ({ series_idx, point_idx }) => roving_key(series_idx, point_idx),
    enabled: () => pin_free,
  })
  // A host names a point by (series_idx, point_idx): the tooltip shows the plotted point's own
  // label and metadata, which a tooltip_point set from outside need not carry
  const tip_point = $derived.by(() => {
    const shown = pin.shown(hovered ? tooltip_point : null)
    return shown && (plotted_point(shown) ?? shown)
  })
  let handler_props = $derived(tip_point ? construct_handler_props(tip_point) : null)
  const canvas_points_clickable = $derived(use_canvas_markers && points_interactive)

  const selected_keys = $derived(mark_keys(selection))

  // One path per series (in the series' color), so dense error bars don't undo canvas markers
  let error_bar_paths = $derived.by(() =>
    filtered_series.flatMap((series_data, series_pos) => {
      if (series_data.x_error == null && series_data.y_error == null) return []
      const project = series_projector(series_data)
      const segments: string[] = []
      for (const point of series_data.filtered_data) {
        const [cx, cy] = project.point(point)
        const x_span = project.error_span(point, `x`)
        if (x_span) segments.push(error_bar_path(x_span, cy, false, error_bar_cap))
        const y_span = project.error_span(point, `y`)
        if (y_span) segments.push(error_bar_path(y_span, cx, true, error_bar_cap))
      }
      if (segments.length === 0) return []
      // segments imply at least one point, so the first one sets the series' bar color
      const stroke =
        series_data.error_color ?? shown_fill(style_of(series_data.filtered_data[0]))
      return [{ series_pos, d: segments.join(``), stroke }]
    }),
  )

  // === Canvas-mode keyboard cursor ===
  // Canvas points have no tabindex, so arrow keys drive a cursor whose point becomes hovered
  // and is redrawn in the SVG overlay. Named by identity, so it never retargets.
  let kbd_cursor = $state<{ series_idx: number; point_idx: number } | null>(null)

  // Index of `point_idx` in a list ascending in point_idx, or -1 when absent
  const index_of_point = (points: readonly InternalPoint<Metadata>[], point_idx: number) => {
    const idx = partition_point(points, (pt) => pt.point_idx < point_idx)
    return points[idx]?.point_idx === point_idx ? idx : -1
  }
  // The currently plotted point with the same (series_idx, point_idx), else null
  const plotted_point = ({ series_idx, point_idx }: InternalPoint<Metadata>) => {
    const points =
      materialized_series.find((srs) => srs.orig_series_idx === series_idx)?.points ?? []
    return points[index_of_point(points, point_idx)] ?? null
  }

  // Per-series point lists plus offsets flattening them into one index space
  let kbd_nav = $derived.by(() => {
    const lists = hoverable_series.map((series_data) => series_data.filtered_data)
    const offsets: number[] = []
    let total = 0
    for (const list of lists) {
      offsets.push(total)
      total += list.length
    }
    return { lists, offsets, total }
  })

  // Offsets ascend, so the first series whose run ends past the index owns it
  const kbd_point = (global_idx: number): InternalPoint<Metadata> | null => {
    const { lists, offsets } = kbd_nav
    for (const [series_pos, list] of lists.entries()) {
      const start = offsets[series_pos]
      if (global_idx < start + list.length) return list[global_idx - start] ?? null
    }
    return null
  }

  // The cursor's point and flat index, or null while it is out of view or no longer plotted
  let kbd_cursor_at = $derived.by(() => {
    if (!kbd_cursor) return null
    const { series_idx, point_idx } = kbd_cursor
    const series_pos = hoverable_series.findIndex((srs) => srs.orig_series_idx === series_idx)
    const list = kbd_nav.lists[series_pos] ?? []
    const list_idx = index_of_point(list, point_idx)
    if (list_idx < 0) return null
    return { point: list[list_idx], nav_idx: kbd_nav.offsets[series_pos] + list_idx }
  })

  // Data swaps fire no pointer event, so re-resolve the hovered and pinned points on every data
  // change: the host hears the hovered point's new values, or null once it is gone
  $effect.pre(() => {
    void materialized_series
    untrack(() => {
      const pinned = pin.value && plotted_point(pin.value)
      if (pinned) pin.value = pinned
      else pin.unpin()
      if (!tooltip_point) return
      const next = plotted_point(tooltip_point)
      if (next === tooltip_point) return
      tooltip_point = next
      const props = next && hover_event && construct_handler_props(next)
      if (next && hover_event && props) {
        on_point_hover?.({ ...props, event: hover_event, point: next })
      } else if (!next) {
        hover_event = null
        on_point_hover?.(null)
      }
    })
  })

  // Shift+arrow stays the frame's keyboard pan
  function move_kbd_cursor(event: KeyboardEvent): boolean {
    if (event.shiftKey) return false
    const next = step_point_cursor(event.key, kbd_cursor_at?.nav_idx ?? null, kbd_nav.total)
    if (next === null) return false
    event.preventDefault()
    const point = kbd_point(next)
    kbd_cursor = point && { series_idx: point.series_idx, point_idx: point.point_idx }
    if (!point) return true
    hovered = true
    tooltip_point = point
    return true
  }

  // Runs before pan/zoom's own key handling, which claims Enter/Space for reset
  function handle_plot_key_down(event: KeyboardEvent): boolean {
    if (!use_canvas_markers || event.metaKey || event.ctrlKey || event.altKey) return false
    if (event.key === `Escape` && kbd_cursor != null) {
      kbd_cursor = null
      tooltip_point = null
      hovered = false
      return true
    }
    if (kbd_cursor_at && (points_interactive || pin_free) && is_activation_key(event)) {
      event.preventDefault()
      if (points_interactive) activate_point(kbd_cursor_at.point, new MouseEvent(`click`))
      else pin.toggle(kbd_cursor_at.point)
      return true
    }
    return move_kbd_cursor(event)
  }

  // The cursor's own point, not every point the mouse sweeps over
  let live_message = $derived(kbd_cursor_at ? point_accessible_label(kbd_cursor_at.point) : ``)

  // One tab stop for the whole point cloud (interactive points only); arrow keys walk the marks
  const roving = create_roving_focus({
    container: () => (points_interactive ? frame.svg_element : null),
    items: () => [
      filtered_series,
      use_canvas_markers,
      use_canvas_markers ? svg_overlay_points_by_series : null,
      frame.ranges.current,
    ],
  })

  // === Export ===
  // Series are named as in the legend (unlabelled ones numbered by input position)
  const csv_series = (): CsvSeries[] => [
    ...filtered_series.map((srs) => {
      const { filtered_data: points, orig_series_idx } = srs
      const errors = (axis: 'x' | 'y') => {
        const key = `${axis}_error` as const
        return srs[key] == null
          ? {}
          : error_columns(axis, points.length, (idx) => points[idx][key])
      }
      return {
        label: scatter_series_label(srs, orig_series_idx),
        x: points.map((point) => point.x),
        y: points.map((point) => point.y),
        extras: {
          color_value: points.map((point) => point.color_value ?? null),
          size_value: points.map((point) => point.size_value ?? null),
          ...errors(`x`),
          ...errors(`y`),
        },
      }
    }),
    ...(heatmap_grid ? [heatmap_csv_series(heatmap_grid)] : []),
  ]
  const export_sources = $derived({
    ...table_sources(() => series_to_csv_rows(csv_series())),
    ...extra_export_sources,
  })
</script>

{#snippet fill_regions_layer(fills: typeof computed_fills)}
  {#each fills as fill (fill.hover_key)}
    {#each fill.path_segments as paths, segment_idx (`${fill.id ?? fill.idx}-${segment_idx}`)}
      <FillArea
        region={fill}
        region_idx={fill.idx}
        is_first_segment={segment_idx === 0}
        defs_id="{clip_path_id}-fill-{fill.idx}"
        {paths}
        {clip_path_id}
        x_scale_fn={fill.x_axis === `x2` ? x2_scale_fn : x_scale_fn}
        y_scale_fn={fill.y_axis === `y2` ? y2_scale_fn : y_scale_fn}
        tween_options={effective_line_tween}
        is_hovered={hovered_fill_key === fill.hover_key}
        on_click={on_fill_click}
        on_hover={(event: FillHandlerEvent | null) => {
          hovered_fill_key = event ? fill.hover_key : null
          on_fill_hover?.(event)
        }} />
    {/each}
  {/each}
{/snippet}

{#snippet padded_clip(suffix: string, reach: number)}
  <clipPath id="{clip_path_id}-{suffix}">
    <rect
      x={pad.l - reach}
      y={pad.t - reach}
      width={frame.chart_width + 2 * reach}
      height={frame.chart_height + 2 * reach} />
  </clipPath>
{/snippet}

<CartesianFrame
  empty={
    !series_in.some((srs) => srs?.x.length) &&
    !fill_regions.length &&
    !heatmap_grid &&
    !ref_lines.length &&
    !user_content &&
    !children
  }
  {frame}
  {export_sources}
  plot_class="scatter"
  css_prefix="scatter"
  css_var_fallbacks={{ 'intrinsic-height': `350px` }}
  aria_label="Scatter plot"
  bind:fullscreen
  bind:wrapper
  {show_controls}
  marginals={resolved_marginals}
  {marginal_series}
  on_mouse_enter={() => (hovered = true)}
  idle_cursor={plot_click_armed ? `pointer` : `crosshair`}
  on_mouse_move={
    tooltip !== false || on_point_hover || on_plot_click || canvas_points_clickable
      ? (evt) => {
          // Only find the closest point when not actively dragging
          if (!pan_zoom.drag_start && !pan_zoom.is_panning) queue_mouse_move(evt)
        }
      : undefined
  }
  on_mouse_click={handle_plot_click}
  on_key_down={handle_plot_key_down}
  unpin={pin.unpin}
  {live_message}
  on_mouse_leave={() => {
    end_queued_mouse_move(false)
    hovered = false
    plot_click_armed = false
    tooltip_point = null
    heatmap_pointer = null
    hover_event = null
    on_point_hover?.(null)
  }}
  {user_content}
  {children}
  {...rest}>
  {#snippet layers()}
    {@render fill_regions_layer(fills_by_z[`below-grid`])}
    <ReferenceLinesLayer {frame} z="below-grid" />

    <!-- The unit rides on the first y tick label -->
    <PlotAxes
      {frame}
      display={final_display}
      show_baseline={final_display.axis_lines ?? false}
      unit_on_first_tick
      {axis_loading}
      {on_axis_change} />

    {#if current_x_value != null}
      {const current_pos = $derived(x_scale_fn(current_x_value))}
      {#if isFinite(current_pos) && current_pos >= pad.l && current_pos <= width - pad.r}
        {const active_tick_height = $derived(7)}
        <line
          class="current-frame-guide"
          x1={current_pos}
          x2={current_pos}
          y1={pad.t}
          y2={height - pad.b}
          stroke="var(--scatter-current-frame-color, #e8401c)"
          stroke-opacity="0.45"
          stroke-dasharray="8 4"
          pointer-events="none" />
        <rect
          class="current-frame-indicator"
          x={current_pos - 1.5}
          y={height - pad.b - active_tick_height / 2}
          width="3"
          height={active_tick_height}
          fill="var(--scatter-current-frame-color, #e8401c)"
          stroke="white"
          stroke-width="1" />
      {/if}
    {/if}

    <ZeroLines {frame} display={final_display} />

    {@render fill_regions_layer(fills_by_z[`below-lines`])}
    {#if heatmap_grid}
      <foreignObject
        x="0"
        y="0"
        {width}
        {height}
        clip-path="url(#{clip_path_id})"
        pointer-events="none"
        {@attach attach_canvas(
          `heatmap`,
          (canvas) => (heatmap_canvas = canvas),
        )}></foreignObject>
      <g
        class="heatmap-contours"
        clip-path="url(#{clip_path_id})"
        fill="none"
        pointer-events="none">
        {#each
          heatmap_contours as { lines, color, width, dash, opacity }, contour_idx (contour_idx)
        }
          <path
            d={contour_path(lines, heatmap_grid, x_scale_fn, y_scale_fn)}
            stroke={color}
            stroke-width={width}
            stroke-dasharray={dash || null}
            stroke-opacity={opacity} />
        {/each}
      </g>
    {/if}
    <ReferenceLinesLayer {frame} z="below-lines" {fill_at} />

    <!-- Density contours sit under lines and markers alike -->
    {#if density_config}
      {const { filled = false, fill_opacity = 0.15 } = $derived(density_config)}
      {const stroke_width = $derived(density_config.stroke_width ?? (filled ? 0 : 1))}
      {#each density_layers as { series_idx, color, contours } (series_idx)}
        <!-- Clip outside the translate, or the clip path would include the transform -->
        <g
          class="density-contours"
          data-series-idx={series_idx}
          clip-path="url(#{clip_path_id})"
          opacity={is_legend_dimmed(series_idx) ? 0.25 : 1}
          pointer-events="none">
          <g transform="translate({pad.l} {pad.t})">
            {#each contours as { fraction, path } (fraction)}
              <path
                d={path}
                data-fraction={fraction}
                fill={filled ? color : `none`}
                fill-opacity={filled ? fill_opacity : undefined}
                stroke={stroke_width > 0 ? color : `none`}
                stroke-width={stroke_width} />
            {/each}
          </g>
        </g>
      {/each}
    {/if}

    {#if show_lines && line_series.length}
      {#each line_strokes.radii as radius (radius)}
        {@render padded_clip(`line-${radius}`, radius)}
      {/each}
      {#each line_series as series_data (series_data._id)}
        {const series_idx = $derived(series_data.orig_series_idx)}
        {const authored = $derived(assigned_series[series_idx])}
        {const { override, line_width, radius } = $derived(line_strokes.lines[series_idx])}
        {const transform = $derived(line_transform(series_data))}
        {const series_default_color = $derived(plot_color(series_idx))}
        <g
          data-series-id={series_data._id}
          clip-path="url(#{clip_path_id}-line-{radius})"
          stroke-linejoin="round"
          opacity={is_legend_dimmed(series_idx) ? 0.25 : 1}>
          <!-- the guard spares a series without underlays an each block to reconcile -->
          {#if series_data.line_underlays?.length}
            {#each series_data.line_underlays as underlay}
              <Line
                points={line_points(
                  series_data,
                  underlay,
                  underlay_directions.get(underlay.x) ?? 0,
                )}
                {transform}
                line_color={underlay.line_style?.color ?? series_default_color}
                line_width={underlay.line_style?.width ?? 1}
                line_dash={underlay.line_style?.dash}
                curve={underlay.line_style?.curve}
                line_tween={effective_line_tween} />
            {/each}
          {/if}
          <Line
            points={line_points(series_data, series_data, series_data.line_direction)}
            {transform}
            line_color={
              override?.color ??
              authored.line_style?.color ??
              line_fallback_color(authored, series_idx, color_scale_fn)
            }
            {line_width}
            line_dash={override?.dash ?? authored.line_style?.dash}
            stroke-opacity={override?.opacity}
            curve={series_data.line_style?.curve}
            line_tween={effective_line_tween} />
        </g>
      {/each}
    {/if}

    <!-- Error bars sit under the markers so a cap never hides the point it belongs to -->
    {#each error_bar_paths as { series_pos, d: datum, stroke } (series_pos)}
      <path
        class="error-bars"
        clip-path="url(#{clip_path_id})"
        opacity={is_legend_dimmed(filtered_series[series_pos]?.orig_series_idx) ? 0.25 : 1}
        d={datum}
        {stroke} />
    {/each}

    {@render fill_regions_layer(fills_by_z[`below-points`])}
    <ReferenceLinesLayer {frame} z="below-points" {fill_at} />

    {#if use_canvas_markers}
      <!-- Keep the canvas in SVG paint order: above lines, below SVG marker overlays and
             explicit above-all layers. Pointer events remain on the parent SVG. -->
      {const [over_x, over_y] = $derived(canvas_layer.overscan)}
      <!-- at rest, an overscanned canvas shows the plot area and its edge markers' reach -->
      {#if over_x || over_y}
        {@render padded_clip(`overscan`, edge_px)}
      {/if}
      <g
        clip-path={
          marker_shift
            ? `url(#${clip_path_id})`
            : over_x || over_y
              ? `url(#${clip_path_id}-overscan)`
              : undefined
        }>
        <foreignObject
          x={-over_x}
          y={-over_y}
          width={width + 2 * over_x}
          height={height + 2 * over_y}
          transform={marker_shift}
          pointer-events="none"
          {@attach marker_canvas.attach}></foreignObject>
      </g>
    {/if}

    <!-- Canvas mode retains only labelled/hovered/selected points here, drawn in full over
         their canvas marker. Point centers are range-filtered, but marker geometry may extend
         beyond the plot edge: keep complete icons visible, only lines and area are clipped. -->
    {#if show_points}
      {#each marker_series as { series_data, series_pos } (series_data._id)}
        {const rendered_points = $derived(
          use_canvas_markers
            ? (svg_overlay_points_by_series[series_pos] ?? [])
            : draw_order(series_data.filtered_data),
        )}
        {const project = $derived(series_projector(series_data))}
        {const hoverable = $derived(series_data.hoverable !== false)}
        {const interactive = $derived(points_interactive && hoverable)}
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <g
          data-series-id={series_data._id}
          pointer-events={hoverable ? undefined : `none`}
          role="group"
          onfocusin={roving.focusin}
          onkeydown={roving.handle_keydown}>
          {#each rendered_points as point (point.point_idx)}
            {const [center_x, center_y] = $derived(project.point(point))}
            {const focus_key = $derived(roving_key(point.series_idx, point.point_idx))}
            {const offset = $derived(point.point_offset ?? ZERO_OFFSET)}
            {const appearance = $derived(style_of(point))}
            <ScatterPoint
              x={center_x - offset.x}
              y={center_y - offset.y}
              is_dimmed={is_legend_dimmed(point.series_idx) || is_link_dimmed(point)}
              is_hovered={pin.lit(point, tooltip_point)}
              is_selected={
                same_logical_point(point, selected_point) || selected_keys.has(focus_key)
              }
              leader_line_threshold={actual_label_config.leader_line_threshold}
              inherited_font_size={label_inherited_font_size}
              style={{
                symbol_type: appearance.symbol_type,
                ...point.point_style,
                radius: appearance.radius,
                symbol_size: appearance.symbol_size,
                fill: appearance.fill,
                stroke_width: appearance.stroke_width,
                stroke: appearance.stroke,
                stroke_opacity: appearance.stroke_opacity,
                fill_opacity: appearance.fill_opacity,
                cursor: interactive ? `pointer` : undefined,
              }}
              hover={point.point_hover ?? {}}
              label={resolve_point_label(point, series_data._id, center_x, center_y)}
              {offset}
              point_tween={effective_point_tween}
              hit_padding={interactive ? point_hit_padding : 0}
              role={interactive ? `button` : undefined}
              tabindex={interactive ? roving.tabindex(focus_key) : undefined}
              {...interactive ? { [ROVING_ATTR]: focus_key } : {}}
              aria-label={interactive ? point_accessible_label(point) : undefined}
              {...
                point_events &&
                Object.fromEntries(
                  point_event_names.map((name) => [
                    name,
                    (event: Event) => point_events?.[name]?.({ point, event }),
                  ]),
                )
              }
              onkeydown={(event: KeyboardEvent) => {
                point_events?.onkeydown?.({ point, event })
                if (!interactive || !is_activation_key(event)) return
                event.preventDefault()
                event.currentTarget?.dispatchEvent(new MouseEvent(`click`, { bubbles: true }))
              }}
              onclick={(event: MouseEvent) => activate_point(point, event)} />
          {/each}
        </g>
      {/each}
    {/if}

    {#if handler_props?.shared}
      <!-- the property itself: destructuring through $derived<T> drops the #if's narrowing -->
      {const { cx, cy } = $derived(handler_props)}
      {const shared = $derived(handler_props.shared)}
      {const [x1, x2, y1, y2] = $derived(
        shared.axis === `x` ? [cx, cx, pad.t, height - pad.b] : [pad.l, width - pad.r, cy, cy],
      )}
      <!-- a pinned point panned out of view keeps its tooltip, not a ring in the margin -->
      {@render padded_clip(`shared-hover`, 6)}
      <g
        class="shared-hover"
        pointer-events="none"
        clip-path="url(#{clip_path_id}-shared-hover)">
        <line {x1} {x2} {y1} {y2} />
        {#each shared.points as { series_idx, cx, cy, color } (series_idx)}
          <circle {cx} {cy} r="4.5" stroke={color} />
        {/each}
      </g>
    {/if}

    {@render fill_regions_layer(fills_by_z[`above-all`])}
    <ReferenceLinesLayer {frame} z="above-all" {fill_at} />
  {/snippet}

  {#snippet controls(toggle_props, show_controls)}
    <ScatterPlotControls
      {toggle_props}
      pane_props={controls_pane_props}
      {show_controls}
      bind:controls_open
      bind:x_axis
      bind:x2_axis
      bind:y_axis
      bind:y2_axis
      bind:display
      bind:styles
      auto_ranges={frame.controls_auto_ranges}
      bind:selected_series_idx={
        () => active_series_idx, (value) => (selected_series_idx = value)
      }
      series={assigned_series}
      {shortcut_scopes}
      children={controls_extra} />
  {/snippet}

  {#snippet overlays()}
    <!-- Tooltip overlay above all plot overlays (legend, colorbar) -->
    {#if handler_props && tip_point && tooltip !== false}
      {const { point_label, series_idx } = $derived(tip_point)}
      {const tooltip_bg_color = $derived(
        handler_props.shared
          ? undefined
          : pick_tooltip_bg(tip_point, assigned_series[series_idx], color_scale_fn),
      )}
      <!-- avoid_cursor off: the anchor is the projected point, not the pointer -->
      <PlotTooltip
        x={handler_props.cx}
        y={handler_props.cy}
        avoid_cursor={false}
        offset={{ x: 10, y: 5 }}
        constrain_to={{ width, height }}
        fallback_size={{ width: 120, height: 50 }}
        exclusion_rects={
          tooltip_exclusions
            ? [
                ...frame.exclusion_rects,
                ...tooltip_exclusions({
                  x_scale_fn: frame.scales.x,
                  y_scale_fn: frame.scales.y,
                }),
              ]
            : frame.exclusion_rects
        }
        bg_color={tooltip_bg_color}
        pinned={pin.value !== null}>
        {#if tooltip}
          {@render tooltip(handler_props)}
        {:else if handler_props.shared}
          <SharedHoverTooltip props={handler_props} />
        {:else}
          {#if has_multiple_series && handler_props.label}
            <strong>
              {@html sanitize_label(handler_props.label)}
            </strong><br />
          {/if}
          {@html sanitize_label(point_label?.text ? `${point_label.text}<br />` : ``)}
          <TooltipValue
            label={handler_props.x_axis.label || `x`}
            value={handler_props.x_formatted}
            unit={handler_props.x_axis.unit} /><br />
          <TooltipValue
            label={handler_props.y_axis.label || `y`}
            value={handler_props.y_formatted}
            unit={handler_props.y_axis.unit} />
          {#if handler_props.color_bar?.value != null}
            <br /><TooltipValue
              label={handler_props.color_bar.title || `Color`}
              value={format_value(
                handler_props.color_bar.value,
                handler_props.color_bar.tick_format || `.3~g`,
              )} />
          {/if}
          <TooltipMetadata metadata={handler_props.metadata} />
        {/if}
      </PlotTooltip>
    {:else if hovered_cell && heatmap_pointer}
      <PlotTooltip
        x={heatmap_pointer.x}
        y={heatmap_pointer.y}
        offset={{ x: 10, y: 5 }}
        constrain_to={{ width, height }}
        fallback_size={{ width: 120, height: 50 }}
        exclusion_rects={frame.exclusion_rects}
        bg_color={color_scale_fn(hovered_cell.value)}>
        <TooltipValue
          label={final_x_axis.label || `x`}
          value={format_value_or_num(hovered_cell.x, final_x_axis.format)}
          unit={final_x_axis.unit} /><br />
        <TooltipValue
          label={final_y_axis.label || `y`}
          value={format_value_or_num(hovered_cell.y, final_y_axis.format)}
          unit={final_y_axis.unit} /><br />
        <TooltipValue
          label={color_bar?.title || `Value`}
          value={format_value(hovered_cell.value, color_bar?.tick_format || `.3~g`)} />
      </PlotTooltip>
    {/if}

    {#if color_bar && show_colorbar}
      <ColorBarDecoration
        decoration={colorbar}
        color_bar={{
          show_scale: has_color_scale,
          tick_labels: 4,
          tick_side: `primary`,
          color_scale: resolved_color_scale.color_scale,
          bar_style: `${color_bar_size(color_bar.orientation, height)}; ${color_bar.style ?? ``}`,
          ...(point_density && { title: `Relative point density` }),
          ...color_bar,
        }} />
    {/if}

    {#if size_legend && show_size_legend}
      <div
        bind:this={size_legend_deco.element}
        class="size-legend-wrapper"
        data-export-overlay
        onmouseenter={() => size_legend_deco.tween.set_locked(true)}
        onmouseleave={() => size_legend_deco.tween.set_locked(false)}
        {...size_legend_deco.data_attrs}
        style={size_legend_deco.style}>
        <SizeLegend
          {...size_legend}
          entries={size_legend_items.length >= 2 ? size_legend_items : []} />
      </div>
    {/if}

    {#if annotation && width > 0 && height > 0}
      <PlotAnnotationBadge
        decoration={annotation_deco}
        {annotation}
        {height}
        {width}
        {fullscreen} />
    {/if}

    <PlotLegendLayer
      {frame}
      {legend}
      series_data={legend_data}
      active_series_idx={active_legend_idx}
      active_fill_idx={
        computed_fills.find((fill) => fill.hover_key === hovered_fill_key)?.idx ?? null
      }
      {...legend_handlers}
      on_item_hover={(item) => {
        // highlight the matching fill in the plot (same state plot fill-hover uses), but skip
        // hidden fills since they render nothing and would mark the legend item active for naught
        const fill =
          item?.item_type === `fill`
            ? computed_fills.find((entry) => entry.idx === item.fill_idx)
            : undefined
        hovered_fill_key = fill && fill.visible !== false ? fill.hover_key : null
      }}
      on_fill_toggle={(source_type: FillSource, source_idx: number) => {
        // Only fill_regions can be toggled (error_bands are not bindable)
        if (source_type !== `fill_region`) return
        fill_regions = fill_regions.map((region, idx) =>
          idx === source_idx ? { ...region, visible: region.visible === false } : region,
        )
      }}
      on_fill_double_click={(source_type: FillSource, source_idx: number) => {
        if (source_type !== `fill_region`) return
        // Isolate this fill, or show all when it is already the only visible one
        const visible = fill_regions.filter((region) => region.visible !== false)
        const show_all = visible.length === 1 && fill_regions[source_idx]?.visible !== false
        fill_regions = fill_regions.map((region, idx) => ({
          ...region,
          visible: show_all || idx === source_idx,
        }))
      }} />
  {/snippet}
</CartesianFrame>

<style>
  path.error-bars {
    fill: none;
    stroke-width: var(--scatter-error-bar-width, 1);
    stroke-opacity: var(--scatter-error-bar-opacity, 0.7);
  }
  :global(.scatter.fullscreen svg) {
    font-size: var(--scatter-fullscreen-font-size, var(--scatter-font-size, inherit));
  }
  :global(.scatter .axis-label) {
    text-align: center;
    width: 100%;
    height: 100%;
    font-weight: var(--scatter-font-weight, normal);
    color: var(--text-color);
    white-space: nowrap;
  }
  .size-legend-wrapper {
    position: absolute;
    display: grid;
    justify-items: center;
    pointer-events: auto;
  }
  .current-frame-indicator {
    filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.2));
    transition: opacity 0.2s ease;
  }
  .current-frame-indicator:hover {
    opacity: 0.8;
  }
  .shared-hover {
    line {
      stroke: var(--scatter-hover-guide-color, light-dark(#999, #777));
      stroke-dasharray: 4 3;
    }
    circle {
      fill: var(--scatter-hover-ring-fill, var(--page-bg, light-dark(white, #222)));
      stroke-width: 2;
    }
  }
</style>
