<script
  lang="ts"
  generics="Metadata extends Record<string, unknown> = Record<string, unknown>">
  import { json_source } from 'svelte-widgets/export'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { clamp, label_to_text } from 'svelte-widgets/utils'
  import { type TooltipProp, TooltipValue } from '#lib/tooltip/index.ts'
  import { csv_source } from '#lib/plot/core/utils/chart-export.ts'
  import { parse_axis_label, format_value_or_num } from '#lib/labels.ts'
  import { array_max, type Point2D, type Vec2 } from '#lib/math.ts'
  import type {
    AxisConfig,
    BandwidthOption,
    BasePlotProps,
    CartesianPlotProps,
    SelectedMark,
    BoxHandlerProps,
    BoxPlotSeries,
    BoxPointMode,
    Orientation,
    PlotConfig,
    ViolinKind,
    ViolinSide,
    WhiskerMode,
  } from '#lib/plot/index.ts'
  import BoxPlotControls from '#lib/plot/box/BoxPlotControls.svelte'
  import CartesianFrame from '#lib/plot/core/components/CartesianFrame.svelte'
  import PatternDefs from '#lib/plot/core/components/PatternDefs.svelte'
  import { type Rect, DEFAULT_PLOT_PADDING, filter_padding } from '#lib/plot/core/layout.ts'
  import {
    CANVAS_MARKER_THRESHOLD,
    canvas_safe_color,
    create_marker_batch,
    create_marker_canvas,
    type MarkerStyle,
    push_marker,
  } from '#lib/plot/core/canvas-markers.svelte.ts'
  import PlotAxes from '#lib/plot/core/components/PlotAxes.svelte'
  import PlotLegendLayer from '#lib/plot/core/components/PlotLegendLayer.svelte'
  import ReferenceLinesLayer from '#lib/plot/core/components/ReferenceLinesLayer.svelte'
  import {
    type MarginalSeriesInput,
    normalize_marginals,
    tooltip_inherited,
  } from '#lib/plot/core/marginals.ts'
  import { bar_obstacles, with_obstacle_frame } from '#lib/plot/core/decorations/index.ts'
  import { plot_color, resolve_computed_color } from '#lib/colors/index.ts'
  import { resolve_color_token } from 'svelte-widgets/theme-core'
  import { build_legend_items } from '#lib/plot/core/data-transform.ts'
  import {
    box_point_offsets,
    compute_box_whiskers,
    summarize_box_samples,
  } from '#lib/plot/box/box-plot.ts'
  import { gaussian_kde, type KdeResult, VIOLIN_KDE_OPTS } from '#lib/plot/box/kde.ts'
  import {
    create_cartesian_frame,
    has_controls_row,
  } from '#lib/plot/core/cartesian-frame.svelte.ts'
  import {
    create_legend_visibility,
    resolve_legend_visibility,
  } from '#lib/plot/core/utils/series-visibility.ts'
  import { category_tick_labels, merge_secondary_axes } from '#lib/plot/core/axis-utils.ts'
  import {
    axis_transform,
    is_activation_key,
    overlaps_rect,
    pointer_pos,
  } from '#lib/plot/core/interactions.ts'
  import { mark_keys, roving_key } from '#lib/plot/core/utils/roving-focus.ts'
  import { create_roving_focus } from 'svelte-widgets/roving-focus'
  import {
    accumulate_extent,
    create_axis_scales,
    edge_range_padding,
    empty_extent,
    integer_valued,
    nice_range_from_extent,
  } from '#lib/plot/core/scales.ts'
  import { get_scale_type_name } from '#lib/plot/core/types.ts'
  import { create_category_display } from '#lib/plot/core/display.svelte.ts'
  import { DEFAULTS } from '#lib/settings.ts'
  import type { Snippet } from 'svelte'
  import { create_mark_hover } from '#lib/plot/core/hover.svelte.ts'
  import type { HTMLAttributes } from 'svelte/elements'
  import PlotTooltip from '#lib/plot/core/components/PlotTooltip.svelte'
  import { violin_path } from '#lib/plot/core/svg.ts'
  import { resolve_pattern } from '#lib/plot/core/patterns.ts'
  import ZeroLines from '#lib/plot/core/components/ZeroLines.svelte'

  // Box style props
  interface BoxStyle {
    color?: string
    opacity?: number
    stroke_width?: number
    stroke_color?: string
    border_radius?: number
  }
  type WhiskerStyle = { width?: number; color?: string; cap_fraction?: number }
  type BoxLineStyle = { width?: number; color?: string }
  type SampleStyle = { radius?: number; opacity?: number; stroke_width?: number }
  type ViolinStyle = { opacity?: number; stroke_width?: number }

  // Hover state carries the box payload plus the pixel anchor for the tooltip
  type BoxHover = BoxHandlerProps<Metadata> & { cx: number; cy: number }

  let {
    series: series_in = [],
    hidden_series = $bindable(),
    on_hidden_series_change,
    orientation = $bindable(`vertical`),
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
    box = {},
    whisker = {},
    median_style = {},
    sample_style = {},
    whisker_mode = $bindable(DEFAULTS.box.whisker_mode),
    whisker_range = 1.5,
    whisker_percentiles = [5, 95],
    show_outliers = $bindable(DEFAULTS.box.show_outliers),
    show_mean = $bindable(DEFAULTS.box.show_mean),
    points = $bindable(DEFAULTS.box.points),
    show_value_labels = false,
    value_label_stat = `median`,
    value_label_format = ``,
    kind = $bindable(DEFAULTS.box.kind),
    side = $bindable(DEFAULTS.box.side),
    point_side,
    bandwidth = DEFAULTS.box.bandwidth,
    violin_width = DEFAULTS.box.violin_width,
    violin_style = {},
    kde_clip,
    tooltip,
    hovered = $bindable(false),
    on_box_click,
    on_box_hover,
    selection = $bindable([]),
    on_select,
    view = $bindable(),
    ref_lines = [],
    on_ref_line_click,
    on_ref_line_hover,
    show_controls,
    controls_open = $bindable(false),
    controls_pane_props,
    fullscreen = $bindable(false),
    controls_extra,
    pan = {},
    marginals = false,
    facet_layout,
    axis_loading = null,
    on_axis_change,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `title` | `children`> &
    BasePlotProps &
    CartesianPlotProps<BoxHandlerProps<Metadata>> & {
      // One box or violin per series, each summarizing the raw samples in its `y`
      series?: readonly BoxPlotSeries<Metadata>[]
      // `vertical` puts categories on x and values on y; `horizontal` swaps them
      orientation?: Orientation
      // Box fill and outline overrides (color, opacity, stroke, corner radius)
      box?: BoxStyle
      // Whisker line width, color and cap length (fraction of box width)
      whisker?: WhiskerStyle
      // Median line width and color
      median_style?: BoxLineStyle
      // Sample dots: the outliers, or every sample when `points` draws them
      sample_style?: SampleStyle
      // How whiskers are computed: `tukey` (IQR multiple), `minmax`, `percentile` or `std`; per-series `whisker_mode` wins
      whisker_mode?: WhiskerMode
      // Multiple of the IQR (`tukey`) or of the standard deviation (`std`) at which whiskers end (default 1.5)
      whisker_range?: number
      // Lower and upper percentile for `percentile` whiskers (default [5, 95])
      whisker_percentiles?: Vec2
      // Draws samples beyond the whiskers as dots
      show_outliers?: boolean
      // Draws a marker at each distribution's mean
      show_mean?: boolean
      // Every sample over its box/violin: jittered `strip` or non-overlapping `swarm`. Drawn
      // samples include the outliers, so the separate outlier markers are dropped.
      points?: BoxPointMode
      // Prints a statistic above each box (right of it when horizontal)
      show_value_labels?: boolean
      // Statistic printed by `show_value_labels`
      value_label_stat?: `median` | `mean`
      // d3-format specifier for those labels; empty uses adaptive number formatting
      value_label_format?: string
      // Glyph per series: `box`, `violin` (KDE density) or `violin+box`; per-series `kind` wins
      kind?: ViolinKind
      // Which half of its slot a violin fills: `both`, `positive` or `negative` (split violins)
      side?: ViolinSide
      // Which half of its slot the sample points fill; unset follows a half violin's `side`.
      // A raincloud puts the violin on `positive` and its points ("rain") on `negative`.
      point_side?: ViolinSide
      bandwidth?: BandwidthOption // violin KDE; a number is in decades on a log value axis
      // Violin width as a fraction of its category slot
      violin_width?: number
      // Violin fill opacity and outline width
      violin_style?: ViolinStyle
      kde_clip?: [number | null, number | null] // hard KDE bounds for every series (e.g. [0, null])
      // Snippet that replaces the hover tooltip content, or false to hide it
      tooltip?: TooltipProp<BoxHandlerProps<Metadata>>
      // Snippet rendered at the end of the settings pane, given the orientation and axis configs
      controls_extra?: Snippet<[{ orientation: Orientation } & Required<PlotConfig>]>
      // Called when a box is clicked or activated by keyboard
      on_box_click?: (
        data: BoxHandlerProps<Metadata> & { event: MouseEvent | KeyboardEvent },
      ) => void
      // Called with the hovered box, or null when the pointer or focus leaves it
      on_box_hover?: (
        data: (BoxHandlerProps<Metadata> & { event: MouseEvent | FocusEvent }) | null,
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
  )
  let series: BoxPlotSeries<Metadata>[] = $derived(resolve_visibility(series_in))

  let box_state = $derived({ ...DEFAULTS.box.box, ...box })
  let whisker_state = $derived({ ...DEFAULTS.box.whisker, ...whisker })
  let median_state = $derived({ ...DEFAULTS.box.median, ...median_style })
  let sample_state = $derived({ ...DEFAULTS.box.sample, ...sample_style })
  let violin_state = $derived({ ...DEFAULTS.box.violin, ...violin_style })
  const point_mode = (srs: BoxPlotSeries<Metadata>): BoxPointMode => srs.points ?? points

  let { y2: y2_axis, x2: x2_axis } = $derived(merge_secondary_axes(y2_axis_prop, x2_axis_prop))

  const vertical = $derived(orientation === `vertical`)
  const cat_axis = $derived(vertical ? `x` : `y`)
  // Category slots 0, 1, ... stay evenly spaced whatever scale_type is set, e.g. a log value
  // axis that becomes the category axis as the orientation flips
  const plot_axes = $derived.by(() => {
    const axes = { x: x_axis, x2: x2_axis, y: y_axis, y2: y2_axis }
    axes[cat_axis] = { ...axes[cat_axis], scale_type: `linear` }
    return axes
  })
  const primary_axis = $derived(vertical ? `y` : `x`)
  const secondary_axis = $derived(vertical ? `y2` : `x2`)
  const is_secondary = (srs: BoxPlotSeries<Metadata>) =>
    vertical ? srs.y_axis === `y2` : srs.x_axis === `x2`
  const val_axis_key = (srs: BoxPlotSeries<Metadata>) =>
    is_secondary(srs) ? secondary_axis : primary_axis
  const box_axes = (srs: BoxPlotSeries<Metadata>) =>
    ({
      x_axis: vertical ? `x` : (srs.x_axis ?? `x`),
      y_axis: vertical ? (srs.y_axis ?? `y`) : `y`,
    }) as const

  // value axes whose distributions are all integers (ratings, counts) tick by whole units
  const integer_axes = $derived.by(() => {
    const flags = { x: false, x2: false, y: false, y2: false }
    for (const axis of [`x`, `x2`, `y`, `y2`] as const) {
      const columns = series.filter((srs) => val_axis_key(srs) === axis).map((srs) => srs.y)
      flags[axis] = integer_valued(columns)
    }
    return flags
  })

  const frame = create_cartesian_frame({
    controls_row: () => has_controls_row(show_controls),
    axes: () => plot_axes,
    integer_axes: () => integer_axes,
    auto_ranges: () => auto_ranges,
    has_x2: () => show_x2,
    has_y2: () => show_y2,
    tick_counts: { x: 5, x2: 5 },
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
    // Categorical axes plot one tick per slot and label it with the category name
    tick_override: (axis) => (axis === cat_axis ? slot_indices : undefined),
    measured_axes: () => ({
      [cat_axis]: { ...plot_axes[cat_axis], ticks: effective_cat_ticks },
    }),
    // Alt+drag selects the boxes whose whisker span (at box width) the rect touches
    on_rect_select: (rect) => {
      const marks: SelectedMark[] = []
      const boxes: BoxHandlerProps<Metadata>[] = []
      for (const box_item of visible_boxes) {
        const { series: srs, idx, slot, stats } = box_item
        if (!Number.isFinite(stats.median)) continue
        const half_width = box_width_of(srs, idx) / 2
        const cat_span: Vec2 = [cat_scale(slot - half_width), cat_scale(slot + half_width)]
        const val_scale = box_val_scale(srs)
        const val_span: Vec2 = [val_scale(stats.whisker_low), val_scale(stats.whisker_high)]
        const [x_span, y_span] = vertical ? [cat_span, val_span] : [val_span, cat_span]
        if (!overlaps_rect(rect, x_span, y_span)) continue
        marks.push({ series_idx: idx, point_idx: 0 })
        if (on_select) boxes.push(get_box_data(box_item))
      }
      selection = marks
      on_select?.({ items: boxes, rect })
    },
    view: { get: () => view, set: (next) => (view = next) },
    clip_path_id: `box-clip-${uid}`,
  })
  const selected_keys = $derived(mark_keys(selection))

  // === Box stats + slot model ===
  const box_color = (idx: number): string => series[idx]?.color ?? plot_color(idx)
  // Unlabeled boxes are numbered from 1 alike in slot ticks, legend, aria-labels and export
  const default_box_label = (idx: number): string => `Box ${idx + 1}`
  // Per-series hatch/texture tiles over the box/violin fill (null: plain), ids per instance
  const pattern_uid = `box-${uid}`
  let series_patterns = $derived(
    series.map((srs, idx) =>
      srs.pattern ? resolve_pattern(srs.pattern, box_color(idx), pattern_uid) : null,
    ),
  )

  // Which glyph(s) a series draws (per-series kind overrides the component default)
  const effective_kind = (srs: BoxPlotSeries<Metadata>): ViolinKind => srs.kind ?? kind
  const draws_violin = (srs: BoxPlotSeries<Metadata>): boolean => effective_kind(srs) !== `box`
  const draws_box = (srs: BoxPlotSeries<Metadata>): boolean => effective_kind(srs) !== `violin`

  // Track only the log flags so unrelated axis edits don't invalidate summaries or KDEs.
  const primary_log = $derived(
    get_scale_type_name(plot_axes[primary_axis].scale_type) === `log`,
  )
  const secondary_log = $derived(
    get_scale_type_name(plot_axes[secondary_axis].scale_type) === `log`,
  )
  const log_value_axis = (srs: BoxPlotSeries<Metadata>) =>
    is_secondary(srs) ? secondary_log : primary_log
  // Legend visibility doesn't affect samples. Log axes summarize only drawable values.
  const box_summaries = $derived(
    series_in.map((srs) => summarize_box_samples(srs.y, log_value_axis(srs))),
  )
  let box_stats = $derived(
    series.map((srs, idx) =>
      compute_box_whiskers(box_summaries[idx], {
        whisker_mode: srs.whisker_mode ?? whisker_mode,
        whisker_range: srs.whisker_range ?? whisker_range,
        whisker_percentiles: srs.whisker_percentiles ?? whisker_percentiles,
        collect_outliers: show_outliers && draws_box(srs) && (srs.visible ?? true),
      }),
    ),
  )

  // Slots along the category axis: series sharing a `category` share one (split/grouped
  // violins), others get their own, labeled by `label` or index
  let { slot_list, slot_of } = $derived.by(() => {
    const labels: string[] = []
    const category_slots = new Map<string, number>()
    const slots = series.map(({ category, label }, idx) => {
      if (category == null) return labels.push(label ?? default_box_label(idx)) - 1
      const slot = category_slots.get(category) ?? labels.push(category) - 1
      category_slots.set(category, slot)
      return slot
    })
    return { slot_list: labels, slot_of: slots }
  })

  // Keeps category-axis zeros off (and settings checkboxes in sync) across orientation flips
  const category_display = create_category_display(
    () => display,
    () => (slot_list.length > 0 ? cat_axis : null),
  )

  let slot_indices = $derived(slot_list.map((_, idx) => idx))
  // A slot's tick label is colored only when a single series occupies it
  let slot_colors = $derived.by(() => {
    const colors = new Map<number, string | undefined>()
    for (const [idx, slot] of slot_of.entries()) {
      colors.set(slot, colors.has(slot) ? undefined : box_color(idx))
    }
    return colors
  })

  type Box = {
    series: BoxPlotSeries<Metadata>
    idx: number
    slot: number
    stats: (typeof box_stats)[number]
  }
  // One tab stop for the whole group; arrow keys move between boxes
  const roving = create_roving_focus({
    container: () => frame.svg_element,
    items: () => visible_boxes,
  })

  let visible_boxes = $derived<Box[]>(
    series
      .map((srs, idx) => ({ series: srs, idx, slot: slot_of[idx], stats: box_stats[idx] }))
      .filter((box_item) => box_item.series.visible ?? true),
  )

  type ViolinKde = KdeResult & { max_density: number }
  // KDEs read series_in so legend toggles don't recompute them. On log axes density is
  // estimated over log10 of the positive samples (bandwidth in decades), in input order.
  // Same sample set as the box summary (finite and > 0), kept in input order
  const log10_positive = (values: Iterable<number>): number[] => {
    const logs: number[] = []
    for (const val of values) if (val > 0 && Number.isFinite(val)) logs.push(Math.log10(val))
    return logs
  }
  const to_log = (bound: number | null) =>
    bound !== null && bound > 0 ? Math.log10(bound) : null
  // Which series draw a violin as one key, so `violin` <-> `violin+box` re-estimates no KDE
  const violin_flags = $derived(series_in.map((srs) => (draws_violin(srs) ? 1 : 0)).join(``))
  let violin_kdes = $derived.by(() => {
    const map = new Map<number, ViolinKde>()
    for (const [series_idx, srs] of series_in.entries()) {
      if (violin_flags[series_idx] !== `1`) continue
      const clip = srs.clip ?? kde_clip
      const log = log_value_axis(srs)
      const samples = log ? log10_positive(srs.y) : srs.y
      const kde = gaussian_kde(samples, {
        ...VIOLIN_KDE_OPTS,
        bandwidth: srs.bandwidth ?? bandwidth,
        clip: log && clip ? [to_log(clip[0]), to_log(clip[1])] : clip,
      })
      const grid = log ? kde.grid.map((pos) => 10 ** pos) : kde.grid
      map.set(series_idx, { ...kde, grid, max_density: Math.max(0, array_max(kde.density)) })
    }
    return map
  })

  // === Strip / swarm sample points ===
  // Marker centers are range-bounded; their full circles may reach into the plot padding
  const in_plot = ([px_x, px_y]: Vec2): boolean => frame.in_plot(px_x, px_y)
  // Each visible box's drawn samples (already positive-only on a log axis) and their
  // cross-axis offsets, packed in a px frame scaled like the plot's but not offset (pans reuse it)
  let box_offsets = $derived.by(() => {
    const map = new Map<number, { values: readonly number[]; offsets: Float64Array }>()
    for (const { series: srs, idx } of visible_boxes) {
      const mode = point_mode(srs)
      if (mode === `none`) continue
      const axis_key = val_axis_key(srs)
      const { scale_type } = plot_axes[axis_key]
      const { values } = box_summaries[idx]
      const { forward } = axis_transform(scale_type)
      const value_px = values.map((val) => frame.px_per_unit[axis_key] * forward(val))
      const body = violin_kdes.has(idx)
        ? (srs.violin_width ?? violin_width)
        : box_width_of(srs, idx)
      // Swarms may fill the body; strip jitter keeps to half of it
      const spread = mode === `strip` ? body / 2 : body
      const offsets = box_point_offsets(value_px, mode, {
        radius: sample_state.radius,
        half_width: Math.abs((frame.px_per_unit[vertical ? `x` : `y`] * spread) / 2),
        // Half violins keep their samples on their own half (split violins share a slot)
        // unless point_side places them, e.g. opposite the violin for a raincloud
        side: to_screen_side(
          srs.point_side ?? point_side ?? (draws_violin(srs) ? (srs.side ?? side) : `both`),
        ),
        seed: idx + 1,
      })
      map.set(idx, { values, offsets })
    }
    return map
  })
  // Screen positions of each visible box's samples, inside the plot area only
  let box_points = $derived.by(() => {
    const map = new Map<number, Vec2[]>()
    for (const { series: srs, idx, slot } of visible_boxes) {
      const layout = box_offsets.get(idx)
      if (!layout) continue
      const raw_scale = frame.scales[val_axis_key(srs)]
      const center = cat_scale(slot)
      const pts = layout.values.map((val, pt_idx): Vec2 => {
        const [val_px, cat_px] = [raw_scale(val), center + layout.offsets[pt_idx]]
        return vertical ? [cat_px, val_px] : [val_px, cat_px]
      })
      map.set(idx, pts.filter(in_plot))
    }
    return map
  })

  // Canvas can't paint var() tokens like the default theme-following stroke: resolve paints on
  // the chart (the page before it mounts, so the first render already picks canvas), re-read
  // when the theme's text color changes
  const live_text_color = resolve_computed_color(() => frame.svg_element, `color`, {
    fallback: `#000`,
  })
  const canvas_paint = (color: string): string => {
    void live_text_color.current // re-resolve tokens on theme changes
    return resolve_color_token(frame.svg_element ?? document.body, color)
  }
  // An unpainted outline needn't resolve a CSS token or disqualify the canvas path.
  const sample_stroke = $derived(
    sample_state.stroke_width > 0 ? canvas_paint(box_state.stroke_color) : `none`,
  )
  // Past CANVAS_MARKER_THRESHOLD drawn samples paint on one canvas like ScatterPlot's markers
  // (a raincloud of 100k samples was 100k SVG circles, ~4x slower to repaint), with each
  // series' legend dimming. Null keeps SVG circles: few samples or an unpaintable color.
  let sample_markers = $derived.by(() => {
    let total = 0
    for (const pts of box_points.values()) total += pts.length
    if (total <= CANVAS_MARKER_THRESHOLD) return null
    const batch = create_marker_batch(total)
    for (const [idx, pts] of box_points) {
      const style: MarkerStyle = {
        radius: sample_state.radius,
        fill: canvas_paint(box_color(idx)),
        fill_opacity: sample_state.opacity,
        stroke: sample_stroke,
        stroke_width: sample_state.stroke_width,
        stroke_opacity: 1,
      }
      if (!canvas_safe_color(style.fill) || !canvas_safe_color(style.stroke)) return null
      const opacity = frame.series_opacity(idx)
      for (const [cx, cy] of pts) push_marker(batch, cx, cy, opacity, style)
    }
    return batch
  })
  const no_markers = create_marker_batch(0)
  // Canvas samples aren't DOM nodes, so a box's hover target grows to cover them: outliers
  // and swarm points past the whisker box keep proxying hover and click like SVG circles did
  const hit_rect = (rect: Rect, samples: readonly Vec2[] | undefined): Rect => {
    if (!sample_markers || !samples?.length) return rect
    const pad = sample_state.radius
    let [x_lo, y_lo] = [rect.x, rect.y]
    let [x_hi, y_hi] = [rect.x + rect.width, rect.y + rect.height]
    for (const [px_x, px_y] of samples) {
      x_lo = Math.min(x_lo, px_x - pad)
      y_lo = Math.min(y_lo, px_y - pad)
      x_hi = Math.max(x_hi, px_x + pad)
      y_hi = Math.max(y_hi, px_y + pad)
    }
    return { x: x_lo, y: y_lo, width: x_hi - x_lo, height: y_hi - y_lo }
  }
  const sample_canvas = create_marker_canvas(() => ({
    markers: sample_markers ?? no_markers,
    width: frame.width,
    height: frame.height,
  }))

  // Category-axis pixel scale (x for vertical boxes, y for horizontal ones)
  const cat_scale = $derived(frame.scales[cat_axis])

  // Drawn box width (slot fraction); a box inside a violin defaults narrower
  const box_width_of = (srs: BoxPlotSeries<Metadata>, idx: number): number =>
    srs.box_width ??
    (violin_kdes.has(idx) ? DEFAULTS.box.violin_box_width : DEFAULTS.box.box_width)

  // The horizontal category pixel axis is inverted, so flip the half-violin side there
  const to_screen_side = (eff_side: ViolinSide): ViolinSide =>
    vertical || eff_side === `both`
      ? eff_side
      : eff_side === `positive`
        ? `negative`
        : `positive`

  let secondary_boxes = $derived(
    visible_boxes.filter((box_item) => is_secondary(box_item.series)),
  )
  let has_secondary = $derived(
    secondary_boxes.some(({ stats }) => Number.isFinite(stats.median)),
  )
  // Secondary value axis: x2 (top) when horizontal, y2 (right) when vertical
  let show_x2 = $derived(has_secondary && !vertical)
  let show_y2 = $derived(has_secondary && vertical)

  // Value-axis points for auto-range; log axes drop non-positive stats (they'd pin LOG_EPS)
  const range_values = (boxes: Box[], log_axis: boolean): number[] =>
    boxes.flatMap(({ series: srs, idx, stats }) => {
      const { outliers } = stats
      const vals = [stats.whisker_low, stats.whisker_high, stats.q1, stats.q3, stats.median]
      // keep the drawn mean line in range even when hidden outliers drag it past the whiskers
      if (show_mean) vals.push(stats.mean)
      // Drawn samples reach the data extremes, past whiskers and hidden outliers alike
      if (point_mode(srs) !== `none`) vals.push(stats.min, stats.max)
      // outliers are sorted ascending; auto-range only needs their extremes
      if (show_outliers && outliers.length > 0)
        vals.push(outliers[0], outliers[outliers.length - 1])
      const kde = violin_kdes.get(idx)
      if (kde && kde.grid.length > 0) vals.push(kde.grid[0], kde.grid[kde.grid.length - 1])
      return vals.filter((val) => Number.isFinite(val) && (!log_axis || val > 0))
    })

  let auto_ranges = $derived.by(() => {
    const cat_count = slot_list.length
    const cat_range: Vec2 = cat_count > 0 ? [-0.5, cat_count - 0.5] : [0, 1]
    const initial_pad = filter_padding(padding, DEFAULT_PLOT_PADDING)
    const value_axis_pixels = vertical
      ? frame.height - initial_pad.t - initial_pad.b
      : frame.width - initial_pad.l - initial_pad.r
    const marker_extent = sample_state.radius + sample_state.stroke_width / 2
    const marker_range_padding = edge_range_padding(marker_extent, value_axis_pixels)
    const primary_boxes = visible_boxes.filter((box_item) => !is_secondary(box_item.series))
    const calc_value_range = (boxes: Box[], axis: AxisConfig): Vec2 => {
      const scale_type = axis.scale_type ?? `linear`
      const values = range_values(boxes, get_scale_type_name(scale_type) === `log`)
      if (values.length === 0) return [0, 1]
      // Edge markers (outliers or drawn samples) need room for their radius
      const has_edge_markers = boxes.some(
        (box_item) =>
          point_mode(box_item.series) !== `none` ||
          (show_outliers && box_item.stats.outliers.length > 0),
      )
      const edge_padding = has_edge_markers ? marker_range_padding : 0
      return nice_range_from_extent(
        accumulate_extent(empty_extent(), values),
        axis.range ?? [null, null],
        scale_type,
        range_padding,
        // outliers or samples on the auto range ends (0 included) draw whole, as scatter markers do
        { edge_padding, nice: axis.nice },
      )
    }
    const value_primary = calc_value_range(primary_boxes, plot_axes[primary_axis])
    const value_secondary = calc_value_range(secondary_boxes, plot_axes[secondary_axis])

    return vertical
      ? { x: cat_range, x2: [0, 1] as Vec2, y: value_primary, y2: value_secondary }
      : { x: value_primary, x2: value_secondary, y: cat_range, y2: [0, 1] as Vec2 }
  })

  // Normalized obstacle field: each drawn body (IQR box or violin) plus its cap-wide whiskers
  const obstacles_norm = $derived.by(() =>
    with_obstacle_frame(frame, visible_boxes.length > 0, () => {
      const { current } = frame.ranges
      const norm = create_axis_scales(plot_axes, current, { l: 0, r: 0, t: 0, b: 0 }, 1, 1)
      const norm_cat = norm[cat_axis]
      return visible_boxes.flatMap(({ series: srs, idx, slot, stats }) => {
        if (!Number.isFinite(stats.median)) return []
        const val_scale = box_val_scale(srs, norm)
        const bar = (width: number, low: number, high: number) =>
          bar_obstacles(
            vertical,
            [norm_cat(slot - width / 2), norm_cat(slot + width / 2)],
            [val_scale(low), val_scale(high)],
          )
        const kde = violin_kdes.get(idx)
        const box_width = box_width_of(srs, idx)
        const body = kde
          ? bar(srs.violin_width ?? violin_width, kde.grid[0], kde.grid[kde.grid.length - 1])
          : bar(box_width, stats.q1, stats.q3)
        const cap_width = box_width * whisker_state.cap_fraction
        return [...body, ...bar(cap_width, stats.whisker_low, stats.whisker_high)]
      })
    }),
  )

  const should_show_legend = $derived(
    // Category labels identify each series; show_legend remains an explicit opt-in.
    resolve_legend_visibility(show_legend, legend, series.length, false),
  )
  // Marginals are opt-in and bind to the value axis.
  const resolved_marginals = $derived(
    normalize_marginals(
      marginals,
      vertical ? { right: true } : { top: true },
      tooltip_inherited(tooltip),
    ),
  )
  const marginal_series = $derived<MarginalSeriesInput[]>(
    visible_boxes.map(({ series: srs, idx }) => ({
      x: vertical ? undefined : srs.y,
      y: vertical ? srs.y : undefined,
      color: box_color(idx),
      label: srs.label,
      visible: true,
      ...box_axes(srs),
    })),
  )
  // Log-safe value scale for a box: stats <= 0 clamp to the range floor instead of NaN
  const box_val_scale = (srs: BoxPlotSeries<Metadata>, scales = frame.scales) =>
    frame.value_scale(val_axis_key(srs), scales)

  let effective_cat_ticks = $derived(
    category_tick_labels(slot_list, plot_axes[cat_axis].ticks),
  )

  // === Legend ===
  let legend_data = $derived(
    build_legend_items(
      series,
      (srs, idx) => ({
        symbol_type: `Square` as const,
        symbol_color: box_color(idx),
        pattern: srs.pattern,
      }),
      { default_label: default_box_label },
    ),
  )

  // === Tooltip / hover ===
  // Keyed by box index, so a resting tooltip follows new data and closes once its box is gone.
  // The pointer (null on keyboard focus: whisker-tip anchor) only moves the tooltip. A click
  // pins it unless on_box_click takes the click.
  type BoxKey = { idx: number }
  let hover_pointer = $state<Point2D | null>(null)
  const box_info = (key: BoxKey): BoxHover | null => {
    const box_item = visible_boxes.find((item) => item.idx === key.idx)
    if (!box_item || !Number.isFinite(box_item.stats.median)) return null
    return get_box_data(box_item)
  }
  const hover = create_mark_hover({
    key: ({ idx }: BoxKey) => idx,
    enabled: () => tooltip !== false && !on_box_click,
    info: box_info,
    set_hovered: (next) => (hovered = next),
    on_clear: () => on_box_hover?.(null),
  })
  const tip_pointer = hover.pin.anchored(() => hover_pointer)
  const hover_info = $derived(hover.info)

  // Anchored at the pointer when there is one, else at the whisker tip
  function get_box_data(box_item: Box, pointer: Point2D | null = null): BoxHover {
    const { series: srs, slot, stats, idx } = box_item
    const val_scale = box_val_scale(srs)
    const corner_c = cat_scale(slot)
    const v_hi = val_scale(stats.whisker_high)
    const v_lo = val_scale(stats.whisker_low)
    const [center_x, center_y] = vertical
      ? [corner_c, Math.min(v_hi, v_lo)]
      : [Math.max(v_hi, v_lo), corner_c]
    const { x_axis: active_x_axis, y_axis: active_y_axis } = box_axes(srs)
    return {
      x: vertical ? slot : stats.median,
      y: vertical ? stats.median : slot,
      stats,
      color: box_color(idx),
      label: srs.label ?? null,
      category_label: slot_list[slot],
      metadata: srs.metadata,
      series_idx: idx,
      active_x_axis,
      active_y_axis,
      x_axis: plot_axes[active_x_axis],
      x2_axis,
      y_axis: plot_axes[active_y_axis],
      y2_axis,
      cx: pointer?.x ?? center_x,
      cy: pointer?.y ?? center_y,
    }
  }

  // FocusEvents anchor at the whisker tip; pointer events follow the mouse
  const handle_box_hover = (box_item: Box) => (event: MouseEvent | FocusEvent) => {
    hover_pointer = pointer_pos(event, frame.svg_element)
    hover.set({ idx: box_item.idx })
    on_box_hover?.({ ...get_box_data(box_item, hover_pointer), event })
  }

  const value_label_for = (stats: Box[`stats`]): string =>
    format_value_or_num(
      value_label_stat === `mean` ? stats.mean : stats.median,
      value_label_format,
    )

  // === Export ===
  // Five-number summary columns: whisker_low/high as drawn, min/max the raw extremes
  type StatCol = Exclude<keyof Box[`stats`], `outliers`>
  const cols = [
    `n`,
    `min`,
    `whisker_low`,
    `q1`,
    `median`,
    `mean`,
    `q3`,
    `whisker_high`,
    `max`,
  ] as const satisfies readonly StatCol[]
  const export_sources = {
    csv: csv_source(() => ({
      header: [`series`, ...cols, `outliers`],
      rows: visible_boxes.map(({ series: srs, idx, stats }) => [
        srs.label ? label_to_text(srs.label) : default_box_label(idx),
        ...cols.map((col) => stats[col]),
        stats.outliers.join(` `),
      ]),
    })),
    // the same summary per box, its outliers as a list
    json: json_source(() =>
      visible_boxes.map(({ series: srs, idx, stats }) => ({
        series: srs.label ? label_to_text(srs.label) : default_box_label(idx),
        ...stats,
      })),
    ),
  }
</script>

{#snippet seg(point_1: Vec2, point: Vec2, stroke: string, stroke_width: number, dash?: string)}
  <line
    x1={point_1[0]}
    y1={point_1[1]}
    x2={point[0]}
    y2={point[1]}
    {stroke}
    stroke-width={stroke_width}
    stroke-dasharray={dash}
    clip-path="url(#{frame.clip_path_id})" />
{/snippet}

<CartesianFrame
  empty={!series_in.some((srs) => srs.y.length)}
  {frame}
  {export_sources}
  plot_class="box-plot"
  css_prefix="boxplot"
  css_var_fallbacks={{
    'font-weight': `var(--scatter-font-weight)`,
    'font-size': `var(--scatter-font-size)`,
  }}
  aria_label="Box plot"
  bind:fullscreen
  {show_controls}
  marginals={resolved_marginals}
  {marginal_series}
  {...hover.frame_events}
  {...rest}>
  {#snippet layers()}
    <ReferenceLinesLayer {frame} z="below-grid" />

    <PlotAxes
      {frame}
      display={category_display.resolved}
      label_ticks={{ [cat_axis]: effective_cat_ticks }}
      tick_color={{ [cat_axis]: (tick: number) => slot_colors.get(tick) }}
      {axis_loading}
      {on_axis_change} />

    <!-- Clipped in groups so reference lines interleave at their z positions outside the
         chart clip (they self-clip; only annotation text may overflow the plot edges) -->
    <g clip-path="url(#{frame.clip_path_id})">
      <ZeroLines {frame} display={category_display.resolved} />
    </g>

    <ReferenceLinesLayer {frame} z="below-lines" />

    <!-- Box/violin geometry clips to the chart; outlier circles may reach into the padding -->
    <g>
      <defs><PatternDefs patterns={series_patterns} /></defs>
      {#each visible_boxes as box_item (box_item.series.id ?? box_item.idx)}
        {const focus_key = $derived(roving_key(box_item.idx, 0))}
        {const stats = $derived(box_item.stats)}
        {#if Number.isFinite(stats.median)}
          {const val_scale = $derived(box_val_scale(box_item.series))}
          {const box_name = $derived(box_item.series.label ?? box_item.series.category)}
          {const color = $derived(box_color(box_item.idx))}
          {const fill = $derived(series_patterns[box_item.idx]?.url ?? color)}
          {const draw_box = $derived(draws_box(box_item.series))}
          {const kde = $derived(violin_kdes.get(box_item.idx))}
          {const eff_side = $derived(box_item.series.side ?? side)}
          {const box_width_value = $derived(box_width_of(box_item.series, box_item.idx))}
          {const c_lo = $derived(cat_scale(box_item.slot - box_width_value / 2))}
          {const c_hi = $derived(cat_scale(box_item.slot + box_width_value / 2))}
          {const c_center = $derived(cat_scale(box_item.slot))}
          {const cap = $derived((Math.abs(c_hi - c_lo) * whisker_state.cap_fraction) / 2)}
          {const cap_lo = $derived(c_center - cap)}
          {const cap_hi = $derived(c_center + cap)}
          {const v_q1 = $derived(val_scale(stats.q1))}
          {const v_q3 = $derived(val_scale(stats.q3))}
          {const v_med = $derived(val_scale(stats.median))}
          {const v_wl = $derived(val_scale(stats.whisker_low))}
          {const v_wh = $derived(val_scale(stats.whisker_high))}
          {const v_mean = $derived(val_scale(stats.mean))}
          {const point = $derived((cross: number, val: number): Vec2 =>
            vertical ? [cross, val] : [val, cross],
          )}
          {const [q1x, q1y] = $derived(point(c_lo, v_q1))}
          {const [q3x, q3y] = $derived(point(c_hi, v_q3))}
          {const [wlx, wly] = $derived(point(c_lo, v_wl))}
          {const [whx, why] = $derived(point(c_hi, v_wh))}
          {const box_x = $derived(Math.min(q1x, q3x))}
          {const box_y = $derived(Math.min(q1y, q3y))}
          {const box_w = $derived(Math.abs(q3x - q1x))}
          {const box_h = $derived(Math.abs(q3y - q1y))}
          {const hit_x = $derived(Math.min(wlx, whx))}
          {const hit_y = $derived(Math.min(wly, why))}
          {const hit_w = $derived(Math.abs(whx - wlx))}
          {const hit_h = $derived(Math.abs(why - wly))}
          {const [label_x, label_y] = $derived(
            vertical
              ? [c_center, Math.min(v_wh, v_wl) - 6]
              : // off the center line, where outliers and a violin's tail sit, but inside the slot
                [
                  Math.max(v_wh, v_wl) + 6,
                  c_center +
                    clamp(Math.abs(cat_scale(box_item.slot + 0.5) - c_center) - 6, 0, 11),
                ],
          )}
          {const violin_half = $derived(
            Math.abs(
              cat_scale(box_item.slot + (box_item.series.violin_width ?? violin_width) / 2) -
                c_center,
            ),
          )}
          <!-- Drawn samples (which include the outliers) or else the outliers alone -->
          {const samples = $derived(box_points.get(box_item.idx))}
          {const markers = $derived(
            samples
              ? sample_markers
                ? []
                : samples
              : draw_box && show_outliers
                ? stats.outliers
                    .map((outlier) => point(c_center, val_scale(outlier)))
                    .filter(in_plot)
                : [],
          )}
          {const hit = $derived(
            hit_rect(
              { x: hit_x, y: hit_y, width: Math.max(1, hit_w), height: Math.max(1, hit_h) },
              samples,
            ),
          )}
          <!-- svelte-ignore a11y_no_static_element_interactions a11y_click_events_have_key_events -->
          <g
            class={[`box-series`, { 'selected-mark': selected_keys.has(focus_key) }]}
            data-box-idx={box_item.idx}
            role="button"
            tabindex={roving.tabindex(focus_key)}
            data-roving-key={focus_key}
            aria-label={`${box_name ? `box ${box_item.idx + 1}: ${label_to_text(box_name)}` : default_box_label(box_item.idx)}, median ${format_value_or_num(
              stats.median,
              plot_axes[val_axis_key(box_item.series)].format,
            )}`}
            onfocusin={(evt) => {
              roving.focusin(evt)
              handle_box_hover(box_item)(evt)
            }}
            onfocusout={hover.clear_on_focus_exit}
            style:cursor={on_box_click ? `pointer` : undefined}
            opacity={frame.series_opacity(box_item.idx)}
            onmousemove={handle_box_hover(box_item)}
            onmouseleave={hover.clear}
            onclick={(evt) => on_box_click?.({ ...get_box_data(box_item), event: evt })}
            onkeydown={(evt) => {
              if (roving.handle_keydown(evt)) return
              if (is_activation_key(evt)) {
                evt.preventDefault()
                on_box_click?.({ ...get_box_data(box_item), event: evt })
                hover.toggle_pin() // focus is the keyboard's hover
              }
            }}>
            <!-- violin (KDE density) -->
            {#if kde && kde.max_density > 0}
              {const grid_px = $derived(kde.grid.map((g_val) => val_scale(g_val)))}
              {const offsets = $derived(
                kde.density.map((density) => (density / kde.max_density) * violin_half),
              )}
              {const screen_side = $derived(to_screen_side(eff_side))}
              <path
                class="violin-area"
                d={violin_path(grid_px, offsets, c_center, screen_side, point)}
                {fill}
                fill-opacity={violin_state.opacity}
                stroke={color}
                stroke-width={violin_state.stroke_width}
                clip-path="url(#{frame.clip_path_id})" />
            {/if}
            {#if draw_box}
              <!-- whiskers + caps -->
              {const whiskers = $derived([
                [point(c_center, v_q1), point(c_center, v_wl)],
                [point(c_center, v_q3), point(c_center, v_wh)],
                ...(cap > 0
                  ? [
                      [point(cap_lo, v_wl), point(cap_hi, v_wl)],
                      [point(cap_lo, v_wh), point(cap_hi, v_wh)],
                    ]
                  : []),
              ])}
              {#each whiskers as [from, to], whisker_idx (whisker_idx)}
                {@render seg(from, to, whisker_state.color, whisker_state.width)}
              {/each}
              <!-- IQR box -->
              <rect
                class="iqr-box"
                x={box_x}
                y={box_y}
                width={Math.max(1, box_w)}
                height={Math.max(1, box_h)}
                rx={box_state.border_radius}
                ry={box_state.border_radius}
                {fill}
                fill-opacity={box_state.opacity}
                stroke={box_state.stroke_color}
                stroke-width={box_state.stroke_width}
                clip-path="url(#{frame.clip_path_id})" />
              <!-- median (solid) and mean (dashed) -->
              {@render seg(
                point(c_lo, v_med),
                point(c_hi, v_med),
                median_state.color,
                median_state.width,
              )}
              {#if show_mean}
                {@render seg(
                  point(c_lo, v_mean),
                  point(c_hi, v_mean),
                  median_state.color,
                  median_state.width,
                  `3 2`,
                )}
              {/if}
            {/if}
            <!-- value label -->
            {#if show_value_labels}
              <text
                x={label_x}
                y={label_y}
                text-anchor={vertical ? `middle` : `start`}
                dominant-baseline={vertical ? `auto` : `central`}
                class="value-label"
                style="font-size: 11px"
                fill={color}
                clip-path="url(#{frame.clip_path_id})">
                {value_label_for(stats)}
              </text>
            {/if}
            <!-- transparent backing so the box/whisker region is hoverable (the violin
                path is a painted child and bubbles to the group's pointer handlers too) -->
            <rect
              class="hover-target"
              x={hit.x}
              y={hit.y}
              width={hit.width}
              height={hit.height}
              fill="transparent"
              clip-path="url(#{frame.clip_path_id})" />
            {#each markers as [marker_x, marker_y], marker_idx (marker_idx)}
              <circle
                class={{ 'sample-point': Boolean(samples) }}
                cx={marker_x}
                cy={marker_y}
                r={sample_state.radius}
                fill={color}
                fill-opacity={sample_state.opacity}
                stroke={box_state.stroke_color}
                stroke-width={sample_state.stroke_width} />
            {/each}
          </g>
        {/if}
      {/each}
      {#if sample_markers}
        <!-- above the boxes like per-box circles; pointer events stay on the box groups -->
        <foreignObject
          x="0"
          y="0"
          width={frame.width}
          height={frame.height}
          pointer-events="none"
          {@attach sample_canvas.attach}></foreignObject>
      {/if}
    </g>

    <ReferenceLinesLayer {frame} z="below-points" />
    <ReferenceLinesLayer {frame} z="above-all" />
  {/snippet}

  {#snippet controls(toggle_props, show_controls)}
    <BoxPlotControls
      {toggle_props}
      pane_props={controls_pane_props}
      {show_controls}
      bind:controls_open
      bind:orientation
      bind:whisker_mode
      bind:show_outliers
      bind:show_mean
      bind:points
      outliers_drawn={visible_boxes.some(
        ({ series: srs }) => draws_box(srs) && point_mode(srs) === `none`,
      )}
      bind:kind
      bind:side
      bind:x_axis
      bind:x2_axis={x2_axis_prop}
      bind:y_axis
      bind:y2_axis={y2_axis_prop}
      bind:display
      category_axes={[cat_axis]}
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
      <PlotTooltip
        x={tip_pointer.current?.x ?? hover_info.cx}
        y={tip_pointer.current?.y ?? hover_info.cy}
        offset={{ x: 10, y: 5 }}
        avoid_cursor={Boolean(tip_pointer.current)}
        constrain_to={{ width: frame.width, height: frame.height }}
        exclusion_rects={frame.exclusion_rects}
        fallback_size={{ width: 140, height: 50 }}
        bg_color={hover_info.color}
        pinned={hover.pin.value !== null}>
        {#if tooltip}
          {@render tooltip({ ...hover_info, fullscreen })}
        {:else}
          {const value_axis = $derived(
            orientation === `vertical` ? hover_info.y_axis : hover_info.x_axis,
          )}
          {const fmt = $derived(value_axis.format)}
          {const stat = $derived(hover_info.stats)}
          <!-- float noise (a mean of [0.1, 0.2, -0.3] is 1.85e-17) reads as 0, bounded by the
               summation error n·ε·max|x| so genuinely small statistics still show -->
          {const noise = $derived(
            Math.max(stat.n, 4) *
              Number.EPSILON *
              Math.max(Math.abs(stat.min), Math.abs(stat.max)),
          )}
          {const rows = $derived([
            [`whisker high`, stat.whisker_high],
            [`q3`, stat.q3],
            [`median`, stat.median],
            [`q1`, stat.q1],
            [`whisker low`, stat.whisker_low],
            ...(show_mean ? [[`mean`, stat.mean] as const] : []),
          ] as const)}
          {#if hover_info.category_label}
            <div><strong>{@html sanitize_label(hover_info.category_label)}</strong></div>
          {/if}
          {#each rows as [label, value] (label)}
            <div>
              <TooltipValue
                {label}
                value={format_value_or_num(Math.abs(value) <= noise ? 0 : value, fmt)}
                unit={value_axis.unit ?? parse_axis_label(value_axis.label ?? ``).unit} />
            </div>
          {/each}
          {#if show_outliers && stat.outliers.length > 0}
            <div>outliers: {stat.outliers.length}</div>
          {/if}
        {/if}
      </PlotTooltip>
    {/if}
  {/snippet}
</CartesianFrame>
