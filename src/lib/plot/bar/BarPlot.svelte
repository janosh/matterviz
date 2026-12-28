<script
  lang="ts"
  generics="Metadata extends Record<string, unknown> = Record<string, unknown>">
  import { clamp } from 'svelte-widgets/utils'
  import { plot_color } from '#lib/colors/index.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { TooltipMetadata, type TooltipProp, TooltipValue } from '#lib/tooltip/index.ts'
  import {
    type CsvSeries,
    error_columns,
    series_to_csv_rows,
    table_sources,
  } from '#lib/plot/core/utils/chart-export.ts'
  import { error_getter } from '#lib/plot/core/error-bars.ts'
  import { format_value_or_num } from '#lib/labels.ts'
  import type {
    BarHandlerProps,
    BarMode,
    BarSeries,
    BarStyle,
    BasePlotProps,
    CartesianPlotProps,
    ColorScale,
    InternalPoint,
    LegendItem,
    LineStyle,
    Orientation,
    PlotConfig,
    SelectedMark,
    SizeScaleConfig,
  } from '#lib/plot/index.ts'
  import BarPlotControls from '#lib/plot/bar/BarPlotControls.svelte'
  import ScatterPoint from '#lib/plot/scatter/ScatterPoint.svelte'
  import CartesianFrame from '#lib/plot/core/components/CartesianFrame.svelte'
  import PatternDefs from '#lib/plot/core/components/PatternDefs.svelte'
  import PlotAxes from '#lib/plot/core/components/PlotAxes.svelte'
  import PlotLegendLayer from '#lib/plot/core/components/PlotLegendLayer.svelte'
  import SharedHoverTooltip from '#lib/plot/core/components/SharedHoverTooltip.svelte'
  import ReferenceLinesLayer from '#lib/plot/core/components/ReferenceLinesLayer.svelte'
  import {
    type MarginalSeriesInput,
    normalize_marginals,
    tooltip_inherited,
  } from '#lib/plot/core/marginals.ts'
  import { category_tick_labels, merge_secondary_axes } from '#lib/plot/core/axis-utils.ts'
  import {
    create_cartesian_frame,
    create_pan_anchor,
    has_controls_row,
  } from '#lib/plot/core/cartesian-frame.svelte.ts'
  import { FACET_AXES, type FacetAxis } from '#lib/plot/core/facets.ts'
  import {
    create_legend_visibility,
    resolve_legend_visibility,
  } from '#lib/plot/core/utils/series-visibility.ts'
  import {
    get_relative_coords,
    is_activation_key,
    overlaps_rect,
  } from '#lib/plot/core/interactions.ts'
  import { mark_keys, roving_key } from '#lib/plot/core/utils/roving-focus.ts'
  import { create_roving_focus } from 'svelte-widgets/roving-focus'
  import { assign_axes } from '#lib/plot/core/axis-assignment.ts'
  import type { Obstacle, ObstacleSeries } from '#lib/plot/core/decorations/index.ts'
  import { bar_obstacles, with_obstacle_frame } from '#lib/plot/core/decorations/index.ts'
  import {
    collect_scale_ranges,
    create_axis_scales,
    resolve_color_scale,
    to_color_scale_config,
    create_size_scale,
    integer_valued,
  } from '#lib/plot/core/scales.ts'
  import { get_scale_type_name, has_marker, SCALE_DEFAULTS } from '#lib/plot/core/types.ts'
  import {
    build_legend_items,
    process_prop,
    shown_point_style,
    series_text,
  } from '#lib/plot/core/data-transform.ts'
  import { DEFAULTS } from '#lib/settings.ts'
  import { clamp01, is_finite_number } from '#lib/utils.ts'
  import type { Vec2 } from '#lib/math.ts'
  import {
    default_tick_label_anchor,
    measure_text_width,
    tick_label_aabb,
  } from '#lib/plot/core/tick-layout.ts'
  import { DEFAULT_FONT_SPEC } from '#lib/plot/core/text-metrics.ts'
  import type { Snippet } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'
  import { create_category_display } from '#lib/plot/core/display.svelte.ts'
  import { create_mark_hover } from '#lib/plot/core/hover.svelte.ts'
  import PlotTooltip from '#lib/plot/core/components/PlotTooltip.svelte'
  import { bar_path } from '#lib/plot/core/svg.ts'
  import { resolve_pattern } from '#lib/plot/core/patterns.ts'
  import ZeroLines from '#lib/plot/core/components/ZeroLines.svelte'
  import {
    bar_width_at,
    compute_bar_auto_ranges,
    compute_group_info,
    is_bar_series,
    compute_stacks,
    normalize_categorical,
  } from './data.ts'
  import {
    compute_bar_rect,
    bar_error_path,
    compute_line_points,
    is_drawn_bar,
    nearest_line_point,
    visible_bar_indices,
  } from './geometry.ts'
  import type { BarRect, LineSeriesPoint as BarLineSeriesPoint } from './geometry.ts'

  // Handler props for line marker events (extends BarHandlerProps with point-specific data)
  interface LineMarkerHandlerProps extends BarHandlerProps<Metadata> {
    point: InternalPoint<Metadata>
  }

  type LineSeriesPoint = BarLineSeriesPoint<Metadata>

  const BAR_LABEL_FONT = { ...DEFAULT_FONT_SPEC, font_size: 11 } // matches .bar-label

  let {
    series: series_in = [],
    hidden_series = $bindable(),
    on_hidden_series_change,
    orientation = $bindable(`vertical`),
    mode = $bindable(`overlay`),
    x_axis = $bindable({}),
    x2_axis: x2_axis_prop = $bindable({}),
    y_axis = $bindable({}),
    y2_axis: y2_axis_prop = $bindable({}),
    // Clone so controls / categorical sync never mutate shared DEFAULTS.
    display = $bindable({ ...DEFAULTS.plot.display }),
    range_padding = 0,
    padding = {},
    title,
    legend = {},
    show_legend,
    bar = {},
    line = {},
    tooltip,
    hover_config = {},
    hovered = $bindable(false),
    on_bar_click,
    on_bar_hover,
    selection = $bindable([]),
    on_select,
    view = $bindable(),
    // Line marker props (matching ScatterPlot)
    color_scale = SCALE_DEFAULTS.color,
    size_scale = SCALE_DEFAULTS.size,
    on_point_click,
    on_point_hover,
    ref_lines = [],
    on_ref_line_click,
    on_ref_line_hover,
    error_bar_cap = 4,
    show_controls,
    controls_open = $bindable(false),
    controls_pane_props,
    fullscreen = $bindable(false),
    controls_extra,
    axis_loading = null,
    on_axis_change,
    pan = {},
    marginals = false,
    facet_layout,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `title` | `children`> &
    BasePlotProps &
    CartesianPlotProps<BarHandlerProps<Metadata>> & {
      // Bar (or line) series with x categories or positions and y values
      series?: readonly BarSeries<Metadata>[]
      // `vertical` draws bars upward from the x axis, `horizontal` rightward from the y axis
      orientation?: Orientation
      // How series share a category: `overlay` on top of each other, `stacked` or `grouped` side by side
      mode?: BarMode
      // Bar fill, opacity, outline and corner radius overrides
      bar?: BarStyle
      // Line width, color and curve for series rendered as lines
      line?: LineStyle
      // Snippet that replaces the hover tooltip content, or false to hide it
      tooltip?: TooltipProp<BarHandlerProps<Metadata>>
      // `shared`: one tooltip lists every series' mark at the hovered category, which hover
      // and click handlers and custom tooltips get as `shared`
      hover_config?: { shared?: boolean }
      // Snippet rendered at the end of the settings pane, given the orientation, mode and axis configs
      controls_extra?: Snippet<
        [{ orientation: Orientation; mode: BarMode } & Required<PlotConfig>]
      >
      // Called when a bar is clicked or activated by keyboard
      on_bar_click?: (
        data: BarHandlerProps<Metadata> & { event: MouseEvent | KeyboardEvent },
      ) => void
      // Called with the hovered bar, or null when the pointer or focus leaves it
      on_bar_hover?: (
        data: (BarHandlerProps<Metadata> & { event: MouseEvent | FocusEvent }) | null,
      ) => void
      // Half-width of the T caps on series' y_error bars, in px (0 draws bare lines)
      error_bar_cap?: number
      // Line marker props (matching ScatterPlot)
      color_scale?: ColorScale
      // How series `size_values` map to marker radius in px (type, radius range, value range)
      size_scale?: SizeScaleConfig
      // Called when a line series marker is clicked or activated by keyboard
      on_point_click?: (
        data: LineMarkerHandlerProps & { event: MouseEvent | KeyboardEvent },
      ) => void
      // Called with the hovered line series marker, or null when the pointer or focus leaves it
      on_point_hover?: (
        data: (LineMarkerHandlerProps & { event: MouseEvent | FocusEvent }) | null,
      ) => void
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
    (srs) => (vertical ? srs.y_axis : srs.x_axis),
  )
  // Uncolored series cycle the plot palette like Histogram's; a lone one keeps the configured
  // bar or line color (see series_color). Applied here so bars and legend agree; hidden series
  // stay in the list, so palette indices don't shift when one is toggled.
  let series: BarSeries<Metadata>[] = $derived(
    resolve_visibility(series_in).map((srs, idx, all) =>
      srs.color || all.length < 2 ? srs : { ...srs, color: plot_color(idx) },
    ),
  )

  const vertical = $derived(orientation === `vertical`)
  let bar_state = $derived({ ...DEFAULTS.bar.bar, ...bar })
  let line_state = $derived({ ...DEFAULTS.bar.line, ...line })
  let { y2: y2_axis, x2: x2_axis } = $derived(merge_secondary_axes(y2_axis_prop, x2_axis_prop))

  const plot_axes = $derived({ x: x_axis, x2: x2_axis, y: y_axis, y2: y2_axis })

  const frame = create_cartesian_frame({
    controls_row: () => has_controls_row(show_controls),
    axes: () => plot_axes,
    auto_ranges: () => auto_ranges,
    // Categorical x2 shares x's category slots, pinned range included
    range_sources: () =>
      vertical && category_list.length > 0
        ? { ...plot_axes, x2: { ...plot_axes.x2, range: x_axis.range } }
        : plot_axes,
    has_x2: () => show_x2,
    has_y2: () => show_y2,
    padding: () => padding,
    title: () => title,
    obstacles: () => obstacles_norm,
    legend: () => legend,
    legend_visible: () => should_show_legend,
    legend_items: () => legend_data,
    marginals: () => resolved_marginals,
    ref_lines: () => ref_lines,
    on_ref_line_click: () => on_ref_line_click,
    on_ref_line_hover: () => on_ref_line_hover,
    pan: () => pan,
    facet_layout: () => facet_layout,
    integer_axes: () => integer_axes,
    // Categorical axes show one tick per category instead of generated numeric ticks
    tick_override: (axis) =>
      cat_tick_indices.length > 0 && cat_axes.includes(axis) ? cat_tick_indices : undefined,
    // Numeric x keeps its own ticks: measuring `undefined` would size the padding from the
    // numeric values instead of the user's custom labels
    measured_axes: () =>
      Object.fromEntries(
        cat_axes.map((axis) => [
          axis,
          { ...plot_axes[axis], ticks: effective_cat_ticks ?? plot_axes[axis].ticks },
        ]),
      ),
    // Alt+drag selects the drawn bars the rect touches (line series have none)
    on_rect_select: (rect) => {
      const marks: SelectedMark[] = []
      const bars: BarHandlerProps<Metadata>[] = []
      for (const [series_idx, srs] of internal_series.entries()) {
        if (!is_bar_series(srs)) continue
        const rect_at = bar_geometry(srs, series_idx)
        for (let bar_idx = 0; bar_idx < srs.x.length; bar_idx++) {
          const bounds = rect_at(bar_idx)
          const { rect_x, rect_y, rect_w, rect_h } = bounds
          if (
            !is_drawn_bar(bounds, vertical) ||
            !overlaps_rect(rect, [rect_x, rect_x + rect_w], [rect_y, rect_y + rect_h])
          )
            continue
          marks.push({ series_idx, point_idx: bar_idx })
          if (on_select) bars.push(mark_data(series_idx, bar_idx, series_color(srs), bounds))
        }
      }
      selection = marks
      on_select?.({ items: bars, rect })
    },
    view: { get: () => view, set: (next) => (view = next) },
    clip_path_id: `chart-clip-${uid}`,
  })
  const selected_keys = $derived(mark_keys(selection))

  // One tab stop for the whole mark group instead of one per bar/point: a 230-bar
  // spacegroup plot would otherwise take 230 presses to tab past.
  const roving = create_roving_focus({
    container: () => frame.svg_element,
    items: () => [internal_series, frame.ranges.current],
  })

  // Horizontal bars take their value axis from the x axis they were assigned
  const HORIZONTAL_VALUE_AXIS = { x: `y`, x2: `y2` } as const
  // Assign visible series without an explicit value axis (y/y2 vertical, x/x2 horizontal)
  // by unit/group, as a copy so legend toggles reassign axes without mutating input
  const axis_assigned_series = $derived.by<BarSeries<Metadata>[]>(() => {
    const assignment_inputs = series.map((srs) => ({
      ...srs,
      y_axis: vertical ? srs.y_axis : srs.x_axis && HORIZONTAL_VALUE_AXIS[srs.x_axis],
    }))
    const assignment = assign_axes(assignment_inputs)
    if (assignment.status === `overflow`) {
      const axis_prop = vertical ? `y_axis` : `x_axis`
      throw new Error(
        `BarPlot cannot automatically assign visible value series in ${orientation} orientation: ${assignment.error.message}. Set ${axis_prop} explicitly or hide an axis group.`,
        { cause: assignment.error },
      )
    }
    return series.map((srs, series_idx) => {
      const assigned_axis = srs.visible === false ? null : assignment.assignments[series_idx]
      if (!assigned_axis) return srs
      return vertical
        ? { ...srs, y_axis: assigned_axis }
        : { ...srs, x_axis: assigned_axis === `y` ? `x` : `x2` }
    })
  })

  // === Categorical Normalization (string x values -> integer indices, see ./data) ===
  let { category_list, internal_series } = $derived(
    normalize_categorical(axis_assigned_series, x_axis.categories),
  )
  const cat_axis = $derived(vertical ? `x` : `y`)

  let visible_series = $derived(internal_series.filter((srs) => srs.visible ?? true))
  // A zero line across the bar positions marks an origin only where positions run both sides
  // of it (signed x like energies); at the edge of 0, 1, 2 it only strikes the first bar
  let positions_straddle_zero = $derived.by(() => {
    let negative = false
    let positive = false
    for (const { x: positions } of visible_series) {
      for (const pos of positions) {
        negative ||= pos < 0
        positive ||= pos > 0
        if (negative && positive) return true
      }
    }
    return false
  })
  // Keeps category- and position-axis zeros off (and settings checkboxes in sync) across
  // orientation flips
  const category_display = create_category_display(
    () => display,
    () => (category_list.length > 0 || !positions_straddle_zero ? cat_axis : null),
  )

  // Every category goes to the shared adaptive resolver, which thins them by measured width
  let cat_tick_indices = $derived(category_list.map((_, idx) => idx))

  // Per-series hatch/texture tiles resolved against the bar color (null: plain fill); ids
  // are scoped to this instance so several bar plots on a page never share <pattern>s
  const pattern_uid = `bar-${uid}`
  let series_patterns = $derived(
    internal_series.map((srs) =>
      srs.pattern && srs.render_mode !== `line`
        ? resolve_pattern(srs.pattern, series_color(srs), pattern_uid)
        : null,
    ),
  )
  // A series' own color, else the line or bar style's
  const series_color = (srs: Pick<BarSeries, `color` | `render_mode`>): string =>
    srs.color ?? (srs.render_mode === `line` ? line_state.color : bar_state.color)
  const has_finite_point = ({ x: xs, y: ys }: BarSeries<Metadata>) => {
    for (let idx = 0; idx < xs.length; idx++)
      if (Number.isFinite(xs[idx]) && Number.isFinite(ys[idx])) return true
    return false
  }
  // Only show secondary axes for series with at least one drawable bar. Horizontal bars put
  // their secondary values on x2, so y2 is never shown in that orientation.
  let show_x2 = $derived(
    visible_series.some((srs) => srs.x_axis === `x2` && has_finite_point(srs)),
  )
  let show_y2 = $derived(
    vertical && visible_series.some((srs) => srs.y_axis === `y2` && has_finite_point(srs)),
  )
  // Vertical categorical series may sit on x2, which shares x's category slots and labels
  let cat_axes: FacetAxis[] = $derived(vertical ? [`x`, `x2`] : [`y`])

  let auto_ranges = $derived(
    compute_bar_auto_ranges({
      visible_series,
      mode,
      orientation,
      range_padding,
      category_count: category_list.length,
      axes: plot_axes,
    }),
  )

  const should_show_legend = $derived(
    resolve_legend_visibility(show_legend, legend, series.length),
  )

  // Value axis a series draws against: y/y2 for vertical bars, x/x2 for horizontal ones
  const value_axis_key = (
    srs: Pick<BarSeries, `x_axis` | `y_axis`>,
  ): `x` | `x2` | `y` | `y2` =>
    vertical ? (srs.y_axis === `y2` ? `y2` : `y`) : srs.x_axis === `x2` ? `x2` : `x`
  // Position (category) axis a series draws against: x/x2 for vertical bars, y for horizontal
  const position_axis_key = (srs: Pick<BarSeries, `x_axis`>): `x` | `x2` | `y` =>
    vertical ? (srs.x_axis === `x2` ? `x2` : `x`) : `y`
  // Axes whose shown positions or values are all integers (sample indices, years, counts),
  // which then tick by whole units instead of fractional steps between bars
  let integer_axes = $derived.by(() => {
    const columns: Record<FacetAxis, ArrayLike<number>[]> = { x: [], x2: [], y: [], y2: [] }
    for (const srs of visible_series) {
      columns[position_axis_key(srs)].push(srs.x)
      columns[value_axis_key(srs)].push(srs.y)
    }
    return Object.fromEntries(
      FACET_AXES.map((axis) => [axis, integer_valued(columns[axis])]),
    ) as Record<FacetAxis, boolean>
  })
  // Use the supplied projection for both axes, including the anchored scales during a pan.
  const series_scales = (
    srs: Pick<BarSeries, `x_axis` | `y_axis`>,
    scales: typeof frame.scales,
  ) => ({
    cat_scale: scales[position_axis_key(srs)],
    val_scale: frame.value_scale(value_axis_key(srs), scales),
  })

  // Rendering, clipping and decoration placement use the same series geometry.
  const bar_geometry = (
    srs: (typeof internal_series)[number],
    series_idx: number,
    scales: typeof frame.scales = frame.scales,
  ) => {
    const layout = {
      group_size: group_info.size,
      group_slot: group_info.get(series_idx),
      orientation,
      ...series_scales(srs, scales),
    }
    const bases = mode === `stacked` ? stacks.offsets[series_idx] : undefined
    return (bar_idx: number) =>
      compute_bar_rect({
        ...layout,
        cat_val: srs.x[bar_idx],
        val: srs.y[bar_idx],
        base: bases?.[bar_idx] ?? 0,
        bar_width_val: bar_width_at(srs, bar_idx),
      })
  }

  // The bars of `indices` that draw (finite, with a value-axis extent) and their paths in one
  // pass: per-bar derived values tracking the scales made each frame mark thousands of reactions
  const drawn_bars = (
    indices: readonly number[],
    rect_at: ReturnType<typeof bar_geometry>,
    covered: readonly boolean[] | undefined, // stacked bars with another bar on their tip
  ) => {
    const bar_radius = bar_state.border_radius ?? 0
    const drawn: { bar_idx: number; path: string; rect: BarRect }[] = []
    for (const bar_idx of indices) {
      const rect = rect_at(bar_idx)
      if (!is_drawn_bar(rect, vertical)) continue
      const { rect_x, rect_y, rect_w, rect_h, v0, v1 } = rect
      // round the bar's tip, which a negative value puts below (vertical) or left of the base,
      // unless another bar of its stack sits on it
      const flip = vertical ? v1 > v0 : v1 < v0
      const radius = covered?.[bar_idx] ? 0 : bar_radius
      const path = bar_path(rect_x, rect_y, rect_w, rect_h, radius, vertical, flip)
      drawn.push({ bar_idx, path, rect })
    }
    return drawn
  }

  // A series' y_error bars at bar tips (a stack's cumulative value) or line points
  const error_bars = (
    srs: (typeof internal_series)[number],
    series_idx: number,
    indices: Iterable<number>,
    scales: typeof frame.scales = frame.scales,
  ): string => {
    const { cat_scale, val_scale } = series_scales(srs, scales)
    const is_line = srs.render_mode === `line`
    const bases = mode === `stacked` && !is_line ? stacks.offsets[series_idx] : undefined
    const rect_at = is_line ? null : bar_geometry(srs, series_idx, scales)
    return bar_error_path({
      series: srs,
      indices,
      vertical,
      cap: error_bar_cap,
      val_scale,
      tip: (bar_idx) => (bases?.[bar_idx] ?? 0) + srs.y[bar_idx],
      cat_px: (bar_idx) => {
        if (!rect_at) return cat_scale(srs.x[bar_idx])
        const { c0, c1 } = rect_at(bar_idx)
        return (c0 + c1) / 2
      },
    })
  }

  // === Bars during a pan ===
  // Bars keep the projection of the view a pan started from and their series group is
  // translated instead (see create_pan_anchor): re-rendering thousands of bar paths was most of
  // such a frame. Not on log axes, whose value floor follows the view, nor for series with
  // labels, which are clamped into the live plot.
  const bars_anchorable = $derived(
    FACET_AXES.every((axis) => get_scale_type_name(plot_axes[axis].scale_type) !== `log`),
  )
  const bar_anchor = create_pan_anchor(frame, () => bars_anchorable, FACET_AXES)
  const anchors_bars = (srs: BarSeries<Metadata>): boolean =>
    bars_anchorable && !srs.labels?.some(Boolean)
  const bar_clip = $derived(`url(#${frame.clip_path_id})`)
  // Whether part of a bar lies along the shown category axis. Labels are clamped into the plot,
  // so those of other bars would pile up at its edges
  const on_category_axis = ({ c0, c1 }: BarRect): boolean => {
    const { pad } = frame
    const [start, end] = vertical
      ? [pad.l, frame.width - pad.r]
      : [pad.t, frame.height - pad.b]
    return Math.max(c0, c1) >= start && Math.min(c0, c1) <= end
  }

  // Small plots keep stable per-bar reactive geometry; virtualizing a few hundred
  // marks costs more reconciliation than it saves. Large zoomed plots skip hidden marks
  // (anchored ones those beyond the pan reach).
  const small_bar_indices = $derived(
    internal_series.map((srs) =>
      srs.render_mode !== `line` && srs.x.length < 1000
        ? Array.from({ length: srs.x.length }, (_, idx) => idx)
        : [],
    ),
  )
  const rendered_bars = $derived(
    internal_series.map((srs, series_idx) => {
      if (!is_bar_series(srs)) return []
      if (srs.x.length < 1000) return small_bar_indices[series_idx]
      const anchored = anchors_bars(srs)
      const reach = anchored ? bar_anchor.reach : { x: 0, y: 0 }
      return visible_bar_indices({
        series: srs,
        rect_at: bar_geometry(srs, series_idx, anchored ? bar_anchor.scales : frame.scales),
        orientation,
        clip: {
          x: frame.pad.l - reach.x,
          y: frame.pad.t - reach.y,
          width: frame.chart_width + 2 * reach.x,
          height: frame.chart_height + 2 * reach.y,
        },
        stroke_width: bar_state.stroke_width,
      })
    }),
  )

  // Obstacle field in normalized [0,1] plot coords (y=0 at top) against the base plot, so
  // outside padding can't feed back. Bars give their rects and labels, lines sampled polylines.
  const obstacles_norm = $derived.by(() =>
    with_obstacle_frame(frame, visible_series.length > 0, ({ base_w, base_h }) => {
      // Base-box pixel scales (not unit ones) keep compute_bar_rect's 1px floors
      const pad = { l: 0, r: 0, t: 0, b: 0 }
      const scales = create_axis_scales(plot_axes, frame.ranges.current, pad, base_w, base_h)
      const obstacle_series: (ObstacleSeries | Obstacle)[] = []
      internal_series.forEach((srs, series_idx) => {
        if (!(srs.visible ?? true)) return
        if (srs.render_mode === `line`) {
          const { cat_scale, val_scale } = series_scales(srs, scales)
          const points = Array.from(srs.x, (x_val, point_idx) => {
            const [cat_px, val_px] = [cat_scale(x_val), val_scale(srs.y[point_idx])]
            const [px_x, px_y] = vertical ? [cat_px, val_px] : [val_px, cat_px]
            return { x: clamp01(px_x / base_w), y: clamp01(px_y / base_h) }
          })
          obstacle_series.push({ points, draws_line: has_marker(srs, `line`) })
          return
        }

        const rect_at = bar_geometry(srs, series_idx, scales)
        for (let bar_idx = 0; bar_idx < srs.x.length; bar_idx++) {
          const x_val = srs.x[bar_idx]
          if (!Number.isFinite(x_val) || !Number.isFinite(srs.y[bar_idx])) continue
          const rect = rect_at(bar_idx)
          const { rect_x, rect_y, rect_w, rect_h } = rect
          const x_span: Vec2 = [rect_x / base_w, (rect_x + rect_w) / base_w]
          const y_span: Vec2 = [rect_y / base_h, (rect_y + rect_h) / base_h]
          const [cross, span] = vertical ? [x_span, y_span] : [y_span, x_span]
          obstacle_series.push(...bar_obstacles(vertical, cross, span))
          const label = srs.labels?.[bar_idx]
          const in_view = cross[1] >= 0 && cross[0] <= 1
          if (!label || !in_view || !is_drawn_bar(rect, vertical)) continue
          // bar labels sit like the tick labels of a top (x2) or right (y2) axis, kept inside
          // the plot as drawn below: horizontal ones only on the right
          const side = vertical ? `x2` : `y2`
          const rotation = bar_state.label_rotation ?? 0
          const [center_x, center_y] = [rect_x + rect_w / 2, rect_y + rect_h / 2]
          const box = tick_label_aabb({
            side,
            rotation,
            anchor: default_tick_label_anchor(side, rotation),
            position: vertical
              ? { axis: clamp(center_x, 0, base_w), cross_axis: rect_y - 6 }
              : { axis: center_y, cross_axis: Math.min(rect_x + rect_w + 4, base_w) },
            dimensions: {
              line_widths: [measure_text_width(label, BAR_LABEL_FONT)],
              line_height: BAR_LABEL_FONT.font_size,
            },
          })
          const left_edge = vertical ? 0 : -Infinity
          const label_x = rotation
            ? box.min_x
            : clamp(box.min_x, left_edge, base_w - box.width)
          obstacle_series.push({
            x: label_x / base_w,
            y: box.min_y / base_h,
            width: box.width / base_w,
            height: box.height / base_h,
          })
        }
      })
      return obstacle_series
    }),
  )

  // Resolve marginals before decoration placement so both share one final plot box.
  const resolved_marginals = $derived(
    normalize_marginals(
      marginals,
      vertical ? { top: { type: `cdf` } } : { right: { type: `cdf` } },
      tooltip_inherited(tooltip),
    ),
  )
  const marginal_series = $derived<MarginalSeriesInput[]>(
    internal_series.map((srs) => ({
      x: vertical ? srs.x : undefined,
      y: vertical ? undefined : srs.x,
      // magnitude weights so negative bars still yield a monotonic cumulative (CDF) marginal
      weight: Float64Array.from(srs.y, Math.abs),
      color: series_color(srs),
      label: srs.label,
      visible: srs.visible ?? true,
      x_axis: srs.x_axis,
      y_axis: srs.y_axis,
    })),
  )
  // Finite color/size bounds of the visible line series drive the shared color/size scales.
  // Reads only the scale types, so scheme/radius changes don't re-scan the values.
  const color_scale_type = $derived(to_color_scale_config(color_scale).type)
  const size_scale_type = $derived(size_scale.type)
  const scale_ranges = $derived(
    collect_scale_ranges(
      visible_series.filter((srs) => srs.render_mode === `line`),
      { color: color_scale_type, size: size_scale_type },
    ),
  )
  let color_scale_fn = $derived(
    resolve_color_scale(color_scale, scale_ranges.color_range).color_fn,
  )
  let size_scale_fn = $derived(create_size_scale(size_scale, scale_ranges.size_range))

  let effective_cat_ticks = $derived(
    category_tick_labels(category_list, plot_axes[cat_axis].ticks),
  )

  // Legend swatch: bars show a square, line series a line and/or their shown point's symbol
  const legend_swatch = (srs: BarSeries<Metadata>): LegendItem[`display_style`] => {
    const color = series_color(srs)
    if (srs.render_mode !== `line`) {
      return { symbol_type: `Square`, symbol_color: color, pattern: srs.pattern }
    }
    const point_style = shown_point_style(srs)
    const first_color_value = srs.color_values?.[0]
    return {
      ...(has_marker(srs, `line`)
        ? { line_color: color, line_dash: srs.line_style?.dash ?? line_state.dash }
        : {}),
      ...(has_marker(srs, `points`)
        ? {
            symbol_type: point_style?.symbol_type ?? DEFAULTS.scatter.symbol_type,
            symbol_color: is_finite_number(first_color_value)
              ? color_scale_fn(first_color_value)
              : (point_style?.fill ?? color),
          }
        : {}),
    }
  }
  let legend_data = $derived(build_legend_items(series, legend_swatch))

  // Hover state is indices only: the tooltip follows new data and closes once its mark is gone.
  // `line` marks a line-series point (hover callback: on_point_hover). A click pins the
  // tooltip unless on_bar_click/on_point_click takes it.
  type MarkKey = { series_idx: number; bar_idx: number; line?: boolean }
  const mark_info = (key: MarkKey) => {
    const { series_idx, bar_idx, line: is_line = false } = key
    const srs = internal_series[series_idx]
    if (!srs || srs.visible === false || is_line !== (srs.render_mode === `line`)) return null
    // A NaN value draws no mark and anchored the tooltip at NaN (an invalid geometry throw);
    // a 0 bar draws nothing either
    const [coord_x, coord_y] = [srs.x[bar_idx], srs.y[bar_idx]]
    if (!Number.isFinite(coord_x) || !Number.isFinite(coord_y) || (!is_line && coord_y === 0))
      return null
    // Colors follow the live series, including a hovered or pinned line point's own fill.
    const color = is_line
      ? line_point_fill(
          {
            color_value: srs.color_values?.[bar_idx],
            point_style: process_prop(srs.point_style, bar_idx),
          },
          series_color(srs),
        )
      : series_color(srs)
    return mark_data(series_idx, bar_idx, color)
  }
  const hover = create_mark_hover<MarkKey, BarHandlerProps<Metadata>>({
    key: (mark) => `${mark.series_idx}:${mark.bar_idx}:${mark.line}`,
    enabled: (mark) => tooltip !== false && !(mark.line ? on_point_click : on_bar_click),
    info: (mark) => {
      const info = mark_info(mark)
      return info && with_shared(info)
    },
    set_hovered: (next) => (hovered = next),
    on_clear: (mark) => (mark?.line ? on_point_hover : on_bar_hover)?.(null),
  })
  const hover_info = $derived(hover.info)

  // A mark's props on its own, without the other series of a shared hover
  function mark_data(
    series_idx: number,
    bar_idx: number,
    color: string,
    bounds?: BarRect,
  ): Omit<BarHandlerProps<Metadata>, `shared`> {
    const srs = internal_series[series_idx]
    const [coord_x, coord_y] = [srs.x[bar_idx], srs.y[bar_idx]]
    const [orient_x, orient_y] =
      orientation === `horizontal` ? [coord_y, coord_x] : [coord_x, coord_y]
    const active_y_axis = srs.y_axis ?? `y`
    const active_x_axis = srs.x_axis ?? `x`
    const axes = { x: plot_axes[active_x_axis], y: plot_axes[active_y_axis] }
    // the category by its label; the value with its y_error: ± σ, or +upper / −lower when
    // asymmetric (an error on a time axis is a span, not a date: a plain number)
    const formatted = (key: `x` | `y`, value: number): string => {
      const { format } = axes[key]
      const text = format_value_or_num(value, format)
      if (cat_axis === key) return category_list[coord_x] ?? text
      const [low, up] = error_getter(srs.y_error)?.(bar_idx) ?? [0, 0]
      const error = (num: number) =>
        format_value_or_num(num, format?.startsWith(`%`) ? undefined : format)
      if (low === up) return up ? `${text} ± ${error(up)}` : text
      return `${text} +${error(up)} / −${error(low)}`
    }
    // Line points are anchored where drawn, bars at their drawn tip (group slot, stack base,
    // log floor)
    let [cx, cy] = [NaN, NaN]
    if (srs.render_mode === `line`) {
      const x_key = srs.x_axis === `x2` ? `x2` : `x`
      const y_key = vertical && srs.y_axis === `y2` ? `y2` : `y`
      ;[cx, cy] = [frame.scales[x_key](orient_x), frame.scales[y_key](orient_y)]
    } else {
      const { c0, c1, v1 } = bounds ?? bar_geometry(srs, series_idx)(bar_idx)
      ;[cx, cy] = vertical ? [(c0 + c1) / 2, v1] : [v1, (c0 + c1) / 2]
    }
    return {
      x: coord_x,
      y: coord_y,
      orient_x,
      orient_y,
      x_formatted: formatted(`x`, orient_x),
      y_formatted: formatted(`y`, orient_y),
      cx,
      cy,
      x_axis: axes.x,
      x2_axis,
      y_axis: axes.y,
      y2_axis,
      metadata: Array.isArray(srs.metadata) ? srs.metadata[bar_idx] : srs.metadata,
      color,
      label: srs.labels?.[bar_idx] ?? null,
      series_idx,
      bar_idx,
      active_y_axis,
      active_x_axis,
      category_label: category_list[coord_x],
    }
  }

  // hover_config.shared: with every visible series' mark at the same category, in series
  // order. Named categories share their slots across x and x2; numeric positions match on
  // the same axis, within half a pixel (0.1 + 0.2 is at 0.3).
  const with_shared = (
    mark: Omit<BarHandlerProps<Metadata>, `shared`>,
  ): BarHandlerProps<Metadata> => {
    if (!hover_config.shared) return mark
    const cat_key = position_axis_key(internal_series[mark.series_idx])
    const cat_scale = frame.scales[cat_key]
    const mark_px = cat_scale(mark.x)
    const points = internal_series.flatMap((srs, series_idx) => {
      if (series_idx === mark.series_idx) return mark
      if (category_list.length === 0 && position_axis_key(srs) !== cat_key) return []
      let [bar_idx, gap] = [-1, 0.5]
      for (let idx = 0; idx < srs.x.length; idx++) {
        const idx_gap = Math.abs(cat_scale(srs.x[idx]) - mark_px)
        if (idx_gap < gap) [bar_idx, gap] = [idx, idx_gap]
      }
      if (bar_idx < 0) return []
      return mark_info({ series_idx, bar_idx, line: srs.render_mode === `line` }) ?? []
    })
    return { ...mark, shared: { axis: cat_axis, points } }
  }
  const get_bar_data = (series_idx: number, bar_idx: number, color: string) =>
    with_shared(mark_data(series_idx, bar_idx, color))

  // Resolve a cursor event over a polyline overlay to its nearest vertex.
  function find_closest_point(
    evt: MouseEvent,
    points: LineSeriesPoint[],
  ): LineSeriesPoint | null {
    const svg_el = evt.target instanceof Element ? evt.target.closest(`svg`) : null
    const pointer = get_relative_coords(evt, svg_el)
    return pointer && nearest_line_point(points, pointer)
  }

  const line_point_fill = (
    point: Pick<LineSeriesPoint, `color_value` | `point_style`>,
    line_color: string,
  ): string =>
    is_finite_number(point.color_value)
      ? color_scale_fn(point.color_value)
      : (point.point_style?.fill ?? line_color)

  // Accepts a FocusEvent too: keyboard focus is the keyboard's hover
  const handle_bar_hover =
    (series_idx: number, bar_idx: number, color: string) =>
    (event: MouseEvent | FocusEvent) => {
      hover.set({ series_idx, bar_idx })
      on_bar_hover?.({ ...get_bar_data(series_idx, bar_idx, color), event })
    }

  let stacks = $derived(compute_stacks(internal_series, mode, orientation))
  let group_info = $derived(compute_group_info(internal_series, mode))

  // === Export ===
  // Number unlabeled series before filtering and preserve the original category names.
  const export_sources = table_sources(() => {
    const visible: CsvSeries[] = []
    for (const [idx, srs] of series.entries()) {
      if (srs.visible === false) continue
      const { label, x, y, y_error } = srs
      visible.push({
        label: label ?? `Series ${idx + 1}`,
        x,
        y,
        extras: error_columns(`y`, y.length, error_getter(y_error)),
      })
    }
    return series_to_csv_rows(visible)
  })
</script>

<CartesianFrame
  empty={!series_in.some((srs) => srs.y.length)}
  {frame}
  {export_sources}
  plot_class="bar-plot"
  css_prefix="barplot"
  css_var_fallbacks={{
    'font-weight': `var(--scatter-font-weight)`,
    'font-size': `var(--scatter-font-size)`,
  }}
  aria_label="Bar chart"
  bind:fullscreen
  {show_controls}
  marginals={resolved_marginals}
  {marginal_series}
  marginal_tick_label={{ [cat_axis]: (pos: number) => category_list[Math.round(pos)] }}
  {...hover.frame_events}
  {...rest}>
  {#snippet layers()}
    {const pad = $derived(frame.pad)}
    <!-- Reference lines: below grid (rendered before axes which contain grid lines) -->
    <ReferenceLinesLayer {frame} z="below-grid" />

    <PlotAxes
      {frame}
      display={category_display.resolved}
      label_ticks={Object.fromEntries(cat_axes.map((axis) => [axis, effective_cat_ticks]))}
      {axis_loading}
      {on_axis_change} />

    <!-- Chart content is clipped in two groups so reference lines can interleave
         at their z positions while staying outside the chart clip: each line still
         self-clips to the plot area inside ReferenceLine, only its annotation text
         is allowed to overflow the plot edges. -->
    <g clip-path="url(#{frame.clip_path_id})">
      <ZeroLines {frame} display={category_display.resolved} />
    </g>

    <ReferenceLinesLayer {frame} z="below-lines" />

    <!-- Continuous line/bar geometry stays clipped to the plot. Discrete line markers are
         range-filtered by center and may extend into the padding without losing part of the icon. -->
    <g>
      <defs><PatternDefs patterns={series_patterns} /></defs>
      {#each internal_series as srs, series_idx (srs.id ?? series_idx)}
        {#if srs.visible ?? true}
          {const is_line = $derived(srs.render_mode === `line`)}
          <g
            class={is_line ? `line-series` : `bar-series`}
            data-series-idx={series_idx}
            opacity={frame.series_opacity(series_idx)}>
            {#if is_line}
              {const color = $derived(series_color(srs))}
              {const stroke_width = $derived(srs.line_style?.width ?? line_state.width)}
              {const line_dash = $derived(srs.line_style?.dash ?? line_state.dash ?? `none`)}
              {const y_scale = $derived(
                srs.y_axis === `y2` ? frame.scales.y2 : frame.scales.y,
              )}
              {const x_scale = $derived(
                srs.x_axis === `x2` ? frame.scales.x2 : frame.scales.x,
              )}
              {const show_line = $derived(has_marker(srs, `line`))}
              {const show_points = $derived(has_marker(srs, `points`))}
              {const points = $derived(
                compute_line_points({
                  series: srs,
                  series_idx,
                  orientation,
                  x_scale,
                  y_scale,
                  cat_y_scale: frame.scales.y,
                }),
              )}
              <!-- Use exact scale endpoints to avoid fractional-padding ULP gaps. -->
              {const points_in_view = $derived(
                points.filter((point) => frame.in_plot(point.x, point.y)),
              )}
              {const polyline_str = $derived(
                show_line && points.length > 1
                  ? points.map((point) => `${point.x},${point.y}`).join(` `)
                  : ``,
              )}
              {const set_hover = $derived(
                (point: LineSeriesPoint | null, evt: MouseEvent | FocusEvent) => {
                  if (!point) return hover.clear()
                  const fill = line_point_fill(point, color)
                  hover.set({ series_idx, bar_idx: point.idx, line: true })
                  const point_data = get_bar_data(series_idx, point.idx, fill)
                  on_point_hover?.({ ...point_data, event: evt, point })
                },
              )}
              {const do_click = $derived(
                (point: LineSeriesPoint, evt: MouseEvent | KeyboardEvent) => {
                  const fill = line_point_fill(point, color)
                  const point_data = get_bar_data(series_idx, point.idx, fill)
                  on_point_click?.({ ...point_data, event: evt, point })
                },
              )}
              {#if polyline_str}
                <polyline
                  points={polyline_str}
                  fill="none"
                  stroke={color}
                  stroke-width={stroke_width}
                  stroke-dasharray={line_dash}
                  stroke-linejoin="round"
                  stroke-linecap="round"
                  clip-path="url(#{frame.clip_path_id})" />
              {/if}
              {#if
                polyline_str &&
                points_in_view.length > 0 &&
                !show_points &&
                (on_point_hover || on_point_click || tooltip)
              }
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <!-- svelte-ignore a11y_click_events_have_key_events -->
                <polyline
                  points={polyline_str}
                  fill="none"
                  stroke="transparent"
                  stroke-width={Math.max(10, stroke_width * 3)}
                  stroke-linejoin="round"
                  stroke-linecap="round"
                  clip-path="url(#{frame.clip_path_id})"
                  style:cursor={on_point_click ? `pointer` : undefined}
                  onmousemove={(evt) =>
                    set_hover(find_closest_point(evt, points_in_view), evt)
                  }
                  onmouseleave={hover.clear}
                  onclick={(evt) => {
                    const point = find_closest_point(evt, points_in_view)
                    if (point) do_click(point, evt)
                  }} />
              {/if}
              {#if srs.y_error != null}
                <!-- under the markers, so a cap never hides the point it belongs to -->
                <path
                  class="error-bars"
                  d={error_bars(
                    srs,
                    series_idx,
                    Array.from(srs.x, (_, idx) => idx),
                  )}
                  clip-path="url(#{frame.clip_path_id})" />
              {/if}
              {#if show_points}
                {const clickable = $derived(Boolean(on_point_click))}
                {const get_pt = $derived((evt: Event) => {
                  const attr =
                    evt.target instanceof Element
                      ? evt.target.closest(`[data-bar-idx]`)?.getAttribute(`data-bar-idx`)
                      : null
                  return points_in_view.find((point) => point.idx === parseInt(attr ?? ``, 10))
                })}
                {const hover_target = $derived((evt: MouseEvent | FocusEvent) => {
                  const point = get_pt(evt)
                  if (point) set_hover(point, evt)
                })}
                {const leave = $derived((evt: MouseEvent | FocusEvent) => {
                  const next = evt.relatedTarget instanceof Element ? evt.relatedTarget : null
                  if (next?.closest(`.line-points`) !== evt.currentTarget) hover.clear()
                })}
                <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_mouse_events_have_key_events -->
                <g
                  class="line-points"
                  role="group"
                  onmouseover={hover_target}
                  onfocusin={(evt) => {
                    roving.focusin(evt)
                    hover_target(evt)
                  }}
                  onmouseout={leave}
                  onfocusout={leave}
                  onclick={(evt) => {
                    const point = get_pt(evt)
                    if (point && clickable) do_click(point, evt)
                  }}
                  onkeydown={(evt) => {
                    if (roving.handle_keydown(evt)) return
                    const point = get_pt(evt)
                    if (point && is_activation_key(evt)) {
                      evt.preventDefault()
                      if (clickable) do_click(point, evt)
                      hover.toggle_pin() // focus is the keyboard's hover
                    }
                  }}>
                  {#each points_in_view as point (point.idx)}
                    {const focus_key = $derived(roving_key(series_idx, point.idx))}
                    {const sty = $derived(point.point_style)}
                    {const fill = $derived(line_point_fill(point, color))}
                    {const rad = $derived(
                      point.size_value != null
                        ? size_scale_fn(point.size_value)
                        : (sty?.radius ?? 4),
                    )}
                    <ScatterPoint
                      x={point.x}
                      y={point.y}
                      is_hovered={hover.lit({ series_idx, bar_idx: point.idx, line: true })}
                      style={{
                        ...sty,
                        radius: rad,
                        fill,
                        stroke: sty?.stroke ?? `transparent`,
                        stroke_width: sty?.stroke_width ?? 1,
                        fill_opacity: sty?.fill_opacity ?? 1,
                        stroke_opacity: sty?.stroke_opacity ?? 1,
                        cursor: clickable ? `pointer` : undefined,
                      }}
                      hover={point.point_hover ?? {}}
                      label={point.point_label ?? {}}
                      offset={point.point_offset ?? { x: 0, y: 0 }}
                      data-bar-idx={point.idx}
                      role="button"
                      aria-label={`point ${point.idx + 1} of ${series_text(srs.label, series_idx)}: ${format_value_or_num(
                        srs.y[point.idx],
                        plot_axes[value_axis_key(srs)].format,
                      )}`}
                      data-roving-key={focus_key}
                      tabindex={roving.tabindex(focus_key)} />
                  {/each}
                </g>
              {/if}
            {:else}
              {const anchored = $derived(anchors_bars(srs))}
              {const color = $derived(series_color(srs))}
              {const rect_at = $derived(
                bar_geometry(srs, series_idx, anchored ? bar_anchor.scales : frame.scales),
              )}
              <!-- Anchored bars ride their group's pan translate, clipped outside it: a clip
                   path resolves in the referencing element's user space, which would include
                   the transform -->
              <g clip-path={anchored ? bar_clip : undefined}>
                <g
                  transform={
                    anchored
                      ? bar_anchor.transform(
                          srs.x_axis === `x2` ? `x2` : `x`,
                          srs.y_axis === `y2` ? `y2` : `y`,
                        )
                      : undefined
                  }>
                  {#each
                    drawn_bars(
                      rendered_bars[series_idx],
                      rect_at,
                      stacks.covered[series_idx],
                    ) as { bar_idx, path, rect } (bar_idx)
                  }
                    {const focus_key = $derived(roving_key(series_idx, bar_idx))}
                    {const click_bar = $derived((event: MouseEvent | KeyboardEvent) =>
                      on_bar_click?.({ ...get_bar_data(series_idx, bar_idx, color), event }),
                    )}
                    <path
                      d={path}
                      fill={series_patterns[series_idx]?.url ?? color}
                      opacity={mode === `overlay` ? bar_state.opacity : 1}
                      stroke={bar_state.stroke_color}
                      stroke-opacity={bar_state.stroke_opacity}
                      stroke-width={bar_state.stroke_width}
                      clip-path={anchored ? undefined : bar_clip}
                      class={{ 'selected-mark': selected_keys.has(focus_key) }}
                      role="button"
                      tabindex={roving.tabindex(focus_key)}
                      data-roving-key={focus_key}
                      aria-label={`bar ${bar_idx + 1} of ${series_text(srs.label, series_idx)}: ${format_value_or_num(
                        srs.y[bar_idx],
                        plot_axes[value_axis_key(srs)].format,
                      )}`}
                      onfocusin={(evt) => {
                        roving.focusin(evt)
                        // Focus is the keyboard's hover: without this the tooltip never
                        // opens and on_bar_hover never fires for a keyboard user
                        handle_bar_hover(series_idx, bar_idx, color)(evt)
                      }}
                      onfocusout={hover.clear_on_focus_exit}
                      style:cursor={on_bar_click ? `pointer` : undefined}
                      onmousemove={handle_bar_hover(series_idx, bar_idx, color)}
                      onmouseleave={hover.clear}
                      onclick={click_bar}
                      onkeydown={(evt) => {
                        if (roving.handle_keydown(evt)) return
                        if (is_activation_key(evt)) {
                          evt.preventDefault()
                          click_bar(evt)
                          hover.toggle_pin() // focus is the keyboard's hover
                        }
                      }} />
                    {#if srs.labels?.[bar_idx] && on_category_axis(rect)}
                      {const label_rotation = $derived(bar_state.label_rotation ?? 0)}
                      <!-- labels stay inside the plot: a centred one on an edge bar would spill onto
                    the axis tick labels, one past the longest horizontal bar off the right edge -->
                      {const label_width = $derived(
                        label_rotation
                          ? 0
                          : measure_text_width(srs.labels[bar_idx], BAR_LABEL_FONT),
                      )}
                      {const label_x = $derived(
                        vertical
                          ? clamp(
                              (rect.c0 + rect.c1) / 2,
                              pad.l + label_width / 2,
                              frame.width - pad.r - label_width / 2,
                            )
                          : Math.min(
                              Math.max(rect.v0, rect.v1) + 4,
                              frame.width - pad.r - label_width,
                            ),
                      )}
                      {const label_y = $derived(
                        vertical
                          ? Math.max(0, Math.min(rect.v0, rect.v1) - 6)
                          : (rect.c0 + rect.c1) / 2,
                      )}
                      <text
                        x={label_x}
                        y={label_y}
                        text-anchor={
                          vertical
                            ? default_tick_label_anchor(`x2`, label_rotation)
                            : undefined
                        }
                        dominant-baseline={vertical ? undefined : `central`}
                        transform={
                          label_rotation
                            ? `rotate(${label_rotation}, ${label_x}, ${label_y})`
                            : undefined
                        }
                        class="bar-label">
                        {srs.labels[bar_idx]}
                      </text>
                    {/if}
                  {/each}
                  {#if srs.y_error != null}
                    <path
                      class="error-bars"
                      d={error_bars(
                        srs,
                        series_idx,
                        rendered_bars[series_idx],
                        anchored ? bar_anchor.scales : frame.scales,
                      )}
                      clip-path={anchored ? undefined : bar_clip} />
                  {/if}
                </g>
              </g>
            {/if}
          </g>
        {/if}
      {/each}
    </g>

    <ReferenceLinesLayer {frame} z="below-points" />
    <ReferenceLinesLayer {frame} z="above-all" />
  {/snippet}

  {#snippet controls(toggle_props, show_controls)}
    <BarPlotControls
      {toggle_props}
      pane_props={controls_pane_props}
      {show_controls}
      bind:controls_open
      bind:orientation
      bind:mode
      bind:x_axis
      bind:x2_axis={x2_axis_prop}
      bind:y_axis
      bind:y2_axis={y2_axis_prop}
      bind:display
      auto_ranges={frame.controls_auto_ranges}
      children={controls_extra} />
  {/snippet}

  {#snippet overlays()}
    <PlotLegendLayer
      {frame}
      {legend}
      series_data={legend_data}
      active_series_idx={hover_info?.series_idx ?? frame.hovered_series_idx}
      {...legend_handlers} />

    {#if hover_info && (hovered || hover.pin.value) && tooltip !== false}
      <!-- avoid_cursor off: the anchor is the bar's drawn end, not the pointer -->
      <PlotTooltip
        x={hover_info.cx}
        y={hover_info.cy}
        avoid_cursor={false}
        offset={{ x: 10, y: 5 }}
        constrain_to={{ width: frame.width, height: frame.height }}
        exclusion_rects={frame.exclusion_rects}
        fallback_size={{ width: 140, height: 50 }}
        bg_color={hover_info.shared ? undefined : hover_info.color}
        pinned={hover.pin.value !== null}>
        {#if tooltip}
          {@render tooltip({ ...hover_info, fullscreen })}
        {:else if hover_info.shared}
          <!-- a bar's own label is its text, so rows go by their series' -->
          <SharedHoverTooltip props={hover_info}>
            {#snippet label(hit)}
              {@html sanitize_label(
                series[hit.series_idx]?.label || series_text(null, hit.series_idx),
              )}
            {/snippet}
          </SharedHoverTooltip>
        {:else}
          {const series_label = $derived(series[hover_info.series_idx]?.label)}
          {#if series.length > 1 && series_label}
            <div><strong>{@html sanitize_label(series_label)}</strong></div>
          {/if}
          {#each [`x`, `y`] as const as key (key)}
            {const axis = $derived(hover_info[`${key}_axis`])}
            <div>
              <TooltipValue
                label={axis.label || key}
                unit={axis.unit}
                value={hover_info[`${key}_formatted`]} />
            </div>
          {/each}
          <TooltipMetadata metadata={hover_info.metadata} />
        {/if}
      </PlotTooltip>
    {/if}
  {/snippet}
</CartesianFrame>

<style>
  .bar-label {
    font-size: 11px;
  }
  path.error-bars {
    fill: none;
    stroke: var(--bar-error-bar-color, currentColor);
    stroke-width: var(--bar-error-bar-width, 1.5);
    stroke-opacity: var(--bar-error-bar-opacity, 0.8);
  }
</style>
