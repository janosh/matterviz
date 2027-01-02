<script
  lang="ts"
  generics="
    Metadata extends Record<string, unknown> = Record<string, unknown>,
    PointData extends Record<string, unknown> = Record<string, unknown>
  ">
  // Dense scatter for 10^5-10^6 points: a canvas density heatmap that switches to canvas
  // markers once few enough are visible, with spatial-index picking, on the Cartesian frame
  import { value_key } from 'svelte-widgets/utils'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { series_text } from '#lib/plot/core/data-transform.ts'
  import { normalize_show_controls, shows_fullscreen_toggle } from '#lib/controls.ts'
  import type { ShowControlsProp } from '#lib/controls.ts'
  import { TooltipMetadata, type TooltipProp, TooltipValue } from '#lib/tooltip/index.ts'
  import { format_value } from '#lib/labels.ts'
  import type { Point2D, Vec2 } from '#lib/math.ts'
  import { create_pulse_animation } from 'svelte-widgets/effects'
  import ColorBarDecoration from '#lib/plot/core/components/ColorBarDecoration.svelte'
  import PlotAnnotationBadge from '#lib/plot/core/components/PlotAnnotationBadge.svelte'
  import { type ParityConfig, with_parity } from '#lib/plot/scatter/parity.ts'
  import PlotAxes from '#lib/plot/core/components/PlotAxes.svelte'
  import PlotTooltip from '#lib/plot/core/components/PlotTooltip.svelte'
  import CartesianFrame from '#lib/plot/core/components/CartesianFrame.svelte'
  import ReferenceLinesLayer from '#lib/plot/core/components/ReferenceLinesLayer.svelte'
  import { create_cartesian_frame } from '#lib/plot/core/cartesian-frame.svelte.ts'
  import {
    create_annotation_decoration,
    color_bar_size,
    create_colorbar_decoration,
  } from '#lib/plot/core/placed-decoration.svelte.ts'
  import type { ColorBarDecorationProps } from '#lib/plot/core/placed-decoration.svelte.ts'
  import type { FacetLayoutContext } from '#lib/plot/core/facets.ts'
  import {
    axis_transform,
    get_relative_coords,
    log_safe_range,
    orient_range,
    range_bounds,
    resolve_axis_range,
  } from '#lib/plot/core/interactions.ts'
  import { build_spatial_index, query_nearest } from '#lib/plot/core/spatial-index.ts'
  import { plot_color } from '#lib/colors/index.ts'
  import type { MarginalSeriesInput, MarginalsProp } from '#lib/plot/core/marginals.ts'
  import {
    add_sides,
    normalize_marginals,
    reserve_marginal_pad,
    tooltip_inherited,
  } from '#lib/plot/core/marginals.ts'
  import {
    bin_points,
    density_bin_at_point,
    density_bin_rows,
    density_screen_cell,
    first_point_in_bin,
    series_extents,
    series_x_order,
    should_render_points,
    visible_points,
    type DensityBin,
    type DenseInternalPoint,
    type DensePointSeries,
  } from '#lib/plot/scatter/adaptive-density.ts'
  import {
    collect_size_range,
    resolve_color_scale,
    create_size_scale,
    integer_valued,
  } from '#lib/plot/core/scales.ts'
  import type {
    AxisConfig,
    BasePlotProps,
    CartesianPlotProps,
    InternalPoint,
    PanConfig,
    PlotAnnotation,
    ScatterHandlerProps,
  } from '#lib/plot/core/types.ts'
  import { COLOR_BAR_DEFAULTS, SCALE_DEFAULTS } from '#lib/plot/core/types.ts'
  import type { Obstacle } from '#lib/plot/core/decorations/index.ts'
  import { attach_canvas, prepare_canvas } from '#lib/plot/core/utils.ts'
  import { set_export_painter } from 'svelte-widgets/figure-export'
  import { color_to_pixel, paint_cells } from '#lib/plot/scatter/heatmap.ts'
  import { table_sources } from '#lib/plot/core/utils/chart-export.ts'
  import type { ExportProps } from 'svelte-widgets/export'
  import {
    compute_label_positions,
    estimate_label_size,
    LABEL_PLACEMENT_DEFAULTS,
    label_leader_segment,
  } from '#lib/plot/core/utils/label-placement.ts'
  import type {
    LabelPositions,
    LabelSize,
    LabelWarmStart,
  } from '#lib/plot/core/utils/label-placement.ts'
  import { type Snippet, tick } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'
  import { SvelteMap } from 'svelte/reactivity'
  import type {
    BinnedDensityConfig,
    BinnedOverlaysConfig,
    BinnedPointDataFn,
    BinnedPointLabelsConfig,
    BinnedPointPayload,
    BinnedSizeScaleConfig,
  } from '#lib/plot/scatter/binned-scatter-types.ts'
  import { DEFAULT_BINNED_SIZE_SCALE } from '#lib/plot/scatter/binned-scatter-types.ts'

  type RenderMode = `density` | `points`
  type DensePointEvent = {
    point: DenseInternalPoint<Metadata>
    event: MouseEvent
    color?: string
    point_data?: PointData
  }
  type OverlayContext = { height: number; width: number; fullscreen: boolean }
  const default_density_auto_point_mode = { max_points: 25_000, max_points_per_px: 0.12 }
  const unit_range: Vec2 = [0, 1]
  const empty_axis: AxisConfig = {}

  let {
    series,
    x_axis = {},
    y_axis = {},
    size_scale = DEFAULT_BINNED_SIZE_SCALE,
    color_bar = {},
    density: density_config = {},
    overlays: overlays_config = {},
    padding = {},
    range_padding = 0.05,
    shared_xy_range = false,
    title,
    tooltip,
    point_data,
    point_labels = {},
    selected_point_id = null,
    on_point_click,
    on_density_zoom,
    render_mode = $bindable<RenderMode>(`density`),
    wrapper = $bindable(),
    hovered = $bindable(false),
    fullscreen = $bindable(false),
    show_controls,
    pan = {},
    children,
    annotation: annotation_in,
    parity,
    marginals = false,
    facet_layout,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `children` | `title`> &
    // `range_padding` defaults to 0.05 (a pad around the density bins), not ScatterPlot's 0
    Pick<BasePlotProps, `padding` | `hovered` | `fullscreen`> &
    Pick<CartesianPlotProps, `range_padding` | `title`> &
    ExportProps & {
      // One range for x and y, as ScatterPlot's shared_xy_range
      shared_xy_range?: boolean
      // Header chrome visibility; the fullscreen button is the only named control (no settings pane)
      show_controls?: ShowControlsProp<`fullscreen`>
      // Point series with x and y arrays (typed arrays welcome), binned into a density map
      series: DensePointSeries<Metadata>[]
      // X axis label, ticks, scale type and range
      x_axis?: AxisConfig
      // Y axis label, ticks, scale type and range
      y_axis?: AxisConfig
      // How per-point size values map to marker radius in points mode, plus the hit-test radius
      size_scale?: BinnedSizeScaleConfig
      // Color bar props for the density scale in density mode; null hides it
      color_bar?: ColorBarDecorationProps | null
      // Density bin size in px, color scale, the visible-point limits for switching to points, and what a bin click does
      density?: BinnedDensityConfig
      // Extra geometry drawn over the plot, e.g. reference lines (style only, no annotations or events)
      overlays?: BinnedOverlaysConfig
      // Snippet that replaces the hover tooltip content, or false to hide it
      tooltip?: TooltipProp<BinnedPointPayload<Metadata, PointData>>
      // Computes extra data per point, passed to the tooltip and label snippets as `point_data`
      point_data?: BinnedPointDataFn<Metadata, PointData>
      // Labels beside individual points in points mode, with a count limit, font and placement
      point_labels?: BinnedPointLabelsConfig<Metadata, PointData>
      // Id (from a series' `point_ids`) of the point to highlight in points mode
      selected_point_id?: string | number | null
      // Called when a point is clicked in points mode
      on_point_click?: (payload: ScatterHandlerProps<Metadata> & DensePointEvent) => void
      // Called when a density bin is clicked with `density.bin_click` set to `zoom`
      on_density_zoom?: (payload: { bin: DensityBin; event: MouseEvent }) => void
      // `density` bins or individual `points`; switches automatically per `density.auto_point_mode`
      render_mode?: RenderMode
      // The outer container element
      wrapper?: HTMLDivElement
      // Wheel, drag and touch panning/zooming options; `{ enabled: false }` turns it off
      pan?: PanConfig
      // Rendered over the plot, receives its measured size
      children?: Snippet<[OverlayContext]>
      // Extra header buttons rendered next to the fullscreen toggle
      header_controls?: Snippet<[OverlayContext]>
      // Badge (e.g. MAE/R² stats) auto-placed in the plot area where it overlaps the least data
      annotation?: PlotAnnotation
      // Parity-plot overlays from every series: y = x, a least-squares fit line and regression
      // metrics appended to a text `annotation` badge (with the fit's equation, as overlay lines
      // draw no labels here)
      parity?: ParityConfig
      // Marginal distribution plots along the plot edges: true, a type, or a per-side map
      marginals?: MarginalsProp
      // Layout context a FacetGrid passes to a child plot so panels share padding and axis ranges
      facet_layout?: FacetLayoutContext
    } = $props()
  const uid = $props.id()

  let tooltip_pos = $state<Point2D>({ x: 0, y: 0 })
  let label_measure_root = $state<HTMLDivElement>()
  const label_sizes = new SvelteMap<string, LabelSize>()

  const grid_display = { x_grid: true, y_grid: true }
  const x_scale_type = $derived(x_axis.scale_type ?? `linear`)
  const y_scale_type = $derived(y_axis.scale_type ?? `linear`)
  const { annotation, ref_lines } = $derived(
    with_parity(
      series,
      parity,
      { x: x_scale_type, y: y_scale_type },
      { annotation: annotation_in, ref_lines: overlays_config.ref_lines, fit_in_badge: true },
    ),
  )
  const resolved_marginals = $derived(
    normalize_marginals(marginals, { top: true, right: true }, tooltip_inherited(tooltip)),
  )
  const marginal_series = $derived<MarginalSeriesInput[]>(
    series.map((srs, idx) => ({
      x: srs.x,
      y: srs.y,
      color: series_color(idx),
      label: srs.label,
      visible: true,
    })),
  )
  const density_settings = $derived({
    bin_px: density_config.bin_px ?? 2.8,
    color_scale: density_config.color_scale ?? SCALE_DEFAULTS.color,
    auto_point_mode: density_config.auto_point_mode ?? default_density_auto_point_mode,
    bin_click: density_config.bin_click ?? `zoom`,
  })
  const point_labels_settings = $derived({
    font_size: point_labels.font_size ?? `11px`,
    max_count: point_labels.max_count ?? 50,
    gap_px: point_labels.gap_px ?? 3,
    placement: point_labels.placement ?? {},
    leaders: { min_length_px: point_labels.leaders?.min_length_px ?? 6 },
    render: point_labels.render,
    measure_text: point_labels.measure_text,
  })

  // Only scan the data when a range bound is auto. Explicit bounds merge per bound so facet
  // grids get the pinned range, not the [0, 1] no-scan sentinel.
  const needs_auto_range = $derived(
    [x_axis, y_axis].some((axis) => log_safe_range(axis).some((bound) => bound == null)),
  )
  const data_ranges = $derived(
    needs_auto_range
      ? series_extents(series, x_scale_type, y_scale_type, range_padding)
      : { x: unit_range, y: unit_range },
  )
  const auto_ranges = $derived({
    x: resolve_axis_range(x_axis, data_ranges.x),
    y: resolve_axis_range(y_axis, data_ranges.y),
  })

  // integer x or y (indices, counts) tick by whole units; the scan stops at the first fraction
  const integer_axes = $derived({
    x: integer_valued(series.map((srs) => srs.x)),
    x2: false,
    y: integer_valued(series.map((srs) => srs.y)),
    y2: false,
  })

  const frame = create_cartesian_frame({
    controls_row: () => shows_fullscreen_toggle(normalize_show_controls(show_controls)),
    // No default tick format: it would skip format_tick_values' duplicate avoidance
    axes: () => ({ x: x_axis, x2: empty_axis, y: y_axis, y2: empty_axis }),
    auto_ranges: () => ({ ...auto_ranges, x2: unit_range, y2: unit_range }),
    integer_axes: () => integer_axes,
    shared_xy_range: () => shared_xy_range,
    has_x2: () => false,
    has_y2: () => false,
    padding: () => padding,
    title: () => title,
    obstacles: () => bin_obstacles_norm,
    legend: () => null,
    legend_visible: () => false,
    legend_items: () => [],
    decorations: () => [...colorbar.items, ...annotation_deco.items],
    exclusion_rects: () => colorbar.pinned_rects,
    point_labels: () => point_label_positions,
    marginals: () => resolved_marginals,
    ref_lines: () => ref_lines,
    pan: () => pan,
    facet_layout: () => facet_layout,
    tick_counts: { x: 7, y: 5 },
    clip_path_id: `binned-scatter-plot-area-${uid}`,
  })
  const width = $derived(frame.width)
  const height = $derived(frame.height)
  const pad = $derived(frame.pad)
  const { facet, pan_zoom } = frame
  const x_scale_fn = $derived(frame.scales.x)
  const y_scale_fn = $derived(frame.scales.y)
  // Plain copies of the frame's $state ranges, as the density paths read them per bin
  const x_range = $derived<Vec2>([...frame.ranges.current.x])
  const y_range = $derived<Vec2>([...frame.ranges.current.y])
  const has_plot_size = $derived(width > 0 && height > 0)
  const plot_rect = $derived({
    x: pad.l,
    y: pad.t,
    width: frame.chart_width,
    height: frame.chart_height,
  })

  // Density bins use the base padding (plus marginal strips), not the solved pad: they are
  // the solver's obstacle field
  const density_bin_count = (total: number, start: number, end: number): number =>
    Math.max(8, Math.ceil(Math.max(1, total - start - end) / density_settings.bin_px))
  const density_bins = $derived.by(() => {
    const base = add_sides(frame.effective_base_pad, reserve_marginal_pad(resolved_marginals))
    return {
      x: density_bin_count(width, base.l, base.r),
      y: density_bin_count(height, base.t, base.b),
    }
  })
  // Bin in scale space so the heatmap, hover, and zoom stay aligned with log/arcsinh axes
  const bin_transforms = $derived({
    x: axis_transform(x_scale_type),
    y: axis_transform(y_scale_type),
  })
  // Binning waits for measured dimensions, skipping a pass at the placeholder size
  const x_order = $derived(series_x_order(series))
  const per_series_density = $derived(series.some((srs) => srs.density_color_scale != null))
  const density_result = $derived(
    bin_points(
      has_plot_size ? series : [],
      x_range,
      y_range,
      density_bins.x,
      density_bins.y,
      bin_transforms,
      has_plot_size ? x_order : [],
      per_series_density,
    ),
  )
  // The pooled grid drives occupancy and zoom; per-series strips keep overlapping models apart
  const density_grids = $derived(density_result.series_bins ?? [density_result])
  // `grids` lets hot loops pass a snapshot instead of reading density_grids per bin
  const occupied_series = (bin_idx: number, grids = density_grids): number[] =>
    grids.flatMap((result, idx) => (result.counts[bin_idx] ? [idx] : []))
  const screen_cell = (x_bin: number, y_bin: number) =>
    density_screen_cell(
      x_bin,
      y_bin,
      density_result.x_bins,
      density_result.y_bins,
      x_range,
      y_range,
    )
  function bin_at(coords: Point2D): DensityBin | null {
    const bin = density_bin_at_point(
      density_result,
      coords,
      plot_rect,
      x_range,
      y_range,
      bin_transforms,
    )
    if (!bin || !per_series_density) return bin
    const bin_idx = bin.y_bin * density_result.x_bins + bin.x_bin
    const occupied = occupied_series(bin_idx)
    const [col] = screen_cell(bin.x_bin, bin.y_bin)
    const fraction = (coords.x - plot_rect.x) / (plot_rect.width / density_result.x_bins) - col
    const series_idx =
      occupied[
        Math.min(occupied.length - 1, Math.max(0, Math.floor(fraction * occupied.length)))
      ]
    return { ...bin, series_idx, count: density_grids[series_idx].counts[bin_idx] }
  }
  // Data export: the non-empty density bins currently in view (per series when colored apart)
  const export_sources = table_sources(() => ({
    header: [`series`, `x_start`, `x_end`, `y_start`, `y_end`, `count`],
    rows: density_bin_rows(
      density_result,
      x_range,
      y_range,
      bin_transforms,
      series.map((srs, idx) => series_text(srs.label, idx)),
    ),
  }))
  const auto_color_range = $derived<Vec2>([
    1,
    Math.max(1, ...density_grids.map(({ max_count }) => max_count)),
  ])
  const color_scales = $derived(
    density_grids.map((_, idx) =>
      resolve_color_scale(
        (per_series_density ? series[idx].density_color_scale : undefined) ??
          density_settings.color_scale,
        auto_color_range,
      ),
    ),
  )
  const bin_color = (bin: DensityBin): string =>
    color_scales[bin.series_idx ?? 0].color_fn(bin.count)
  const color_bar_props = $derived.by((): ColorBarDecorationProps | null => {
    if (!color_bar || per_series_density) return null
    return {
      ...color_bar,
      // the bar spans the shared scale's domain: an explicit value_range, else the count range
      color_scale: color_scales[0].color_scale,
      title: `${color_bar.title ?? `Density`} (${density_result.visible_count.toLocaleString()} points)`,
      tick_format: color_bar.tick_format ?? `.2~s`,
      tick_labels: color_bar.tick_labels ?? 4,
      tick_side: color_bar.tick_side ?? `primary`,
      bar_style:
        color_bar.bar_style ??
        `${color_bar_size(color_bar.orientation, height, { thickness: COLOR_BAR_DEFAULTS.binned_bar_height })}; ${color_bar.style ?? ``}`,
    }
  })
  // Occupied bins in normalized plot coordinates (y down), each row's runs of adjacent occupied
  // bins merged into one rect: exact coverage at a fraction of the obstacle count
  const bin_obstacles_norm = $derived.by(() => {
    const { counts, x_bins, y_bins } = density_result
    // read once: reactive reads per run would dominate on a million-point cloud
    const [ranges_x, ranges_y] = [x_range, y_range]
    const to_screen = (x_bin: number, y_bin: number) =>
      density_screen_cell(x_bin, y_bin, x_bins, y_bins, ranges_x, ranges_y)
    const runs: Obstacle[] = []
    for (let y_bin = 0; y_bin < y_bins; y_bin++) {
      for (let x_bin = 0; x_bin < x_bins; x_bin++) {
        if (!counts[y_bin * x_bins + x_bin]) continue
        const start = x_bin
        while (x_bin + 1 < x_bins && counts[y_bin * x_bins + x_bin + 1]) x_bin++
        // canonical bins -> screen cells as in draw_density, or reversed ranges mirror the field
        const [[col_a, row], [col_b]] = [to_screen(start, y_bin), to_screen(x_bin, y_bin)]
        const [col, n_cols] = [Math.min(col_a, col_b), Math.abs(col_b - col_a) + 1]
        runs.push({
          x: col / x_bins,
          y: row / y_bins,
          width: n_cols / x_bins,
          height: 1 / y_bins,
        })
      }
    }
    return runs
  })

  const show_colorbar = $derived(
    has_plot_size &&
      color_bar_props !== null &&
      render_mode === `density` &&
      density_result.max_count > 0,
  )
  // The raw prop, not color_bar_props (whose title tracks the count), so data changes don't
  // trigger a layout read
  const colorbar = create_colorbar_decoration({
    id: `density-colorbar`,
    enabled: () => show_colorbar,
    config: () => color_bar,
    dims: () => ({ width, height }),
    decoration_solution: () => frame.decoration_solution,
  })
  const annotation_deco = create_annotation_decoration({
    enabled: () => Boolean(annotation) && has_plot_size,
    dims: () => ({ width, height }),
    decoration_solution: () => frame.decoration_solution,
  })

  // Switch to individual markers once few enough points are visible (unless disabled)
  $effect(() => {
    const { auto_point_mode } = density_settings
    if (!has_plot_size || auto_point_mode === false) return
    render_mode = should_render_points(
      density_result.visible_count,
      plot_rect.width * plot_rect.height,
      auto_point_mode.max_points ?? default_density_auto_point_mode.max_points,
      auto_point_mode.max_points_per_px ?? default_density_auto_point_mode.max_points_per_px,
    )
      ? `points`
      : `density`
  })
  // the type alone, so radius changes don't re-scan the size values
  const size_scale_type = $derived(size_scale.type)
  const auto_size_range = $derived(collect_size_range(series, size_scale_type))
  const size_scale_fn = $derived(create_size_scale(size_scale, auto_size_range))
  const min_point_radius = $derived(
    size_scale.radius_range?.[0] ?? SCALE_DEFAULTS.binned_radius[0],
  )
  const pick_radius_px = $derived(
    size_scale.pick_radius === `auto`
      ? (size_scale.radius_range?.[1] ?? SCALE_DEFAULTS.binned_radius[1])
      : (size_scale.pick_radius ?? SCALE_DEFAULTS.binned_radius[1]),
  )
  // Projected points shared by painting, picking, and labels
  const points_in_view = $derived(
    render_mode === `points`
      ? [...visible_points(series, x_range, y_range, x_scale_fn, y_scale_fn, x_order)]
      : [],
  )
  // A hover holds only while the bins or points it was resolved against do: a data swap, zoom,
  // pan or resize clears it until the next pointer move
  let hovered_bin = $derived.by<DensityBin | null>(() => (void density_result, null))
  let hovered_point = $derived.by<DenseInternalPoint<Metadata> | null>(
    () => (void points_in_view, null),
  )
  const pick_index = $derived(
    render_mode === `points` ? build_spatial_index(points_in_view, pick_radius_px) : null,
  )
  const actual_label_placement_config = $derived({
    ...LABEL_PLACEMENT_DEFAULTS,
    candidate_gap: 0,
    ...point_labels_settings.placement,
  })
  // See ScatterPlot: compared by value, the merged object being a fresh identity per update
  const label_config_key = $derived(value_key(actual_label_placement_config))

  const point_radius_for_value = (size_value: number | null | undefined): number =>
    size_value == null || !Number.isFinite(size_value)
      ? min_point_radius
      : size_scale_fn(size_value)

  // Located per selection change by index, independent of the (per-pan-frame) scales
  const selected_point = $derived.by(() => {
    if (selected_point_id == null) return null
    for (const [series_idx, srs] of series.entries()) {
      // scanned rather than indexOf: point_ids is ArrayLike, so it may be a typed array
      const ids = srs.point_ids ?? []
      for (let point_idx = 0; point_idx < ids.length; point_idx++) {
        if (ids[point_idx] === selected_point_id) return { series_idx, point_idx }
      }
    }
    return null
  })
  const selected_pulse = create_pulse_animation(
    () => selected_point !== null && render_mode === `points`,
    { step: 0.035, element: () => wrapper },
  )

  // Shared by both layers. `pulse` is the selected marker's animation phase, null otherwise.
  function draw_marker(
    ctx: CanvasRenderingContext2D,
    center_x: number,
    center_y: number,
    radius: number,
    color: string,
    alpha: number,
    pulse: number | null,
  ) {
    if (color === `none`) return
    ctx.fillStyle = color
    ctx.globalAlpha = alpha
    ctx.beginPath()
    ctx.arc(
      center_x,
      center_y,
      radius * (pulse == null ? 1 : 1.08 + 0.08 * pulse),
      0,
      2 * Math.PI,
    )
    ctx.fill()
    if (pulse == null) return
    ctx.globalAlpha = 0.35 + 0.25 * pulse
    ctx.strokeStyle = color
    ctx.lineWidth = 1.5 + pulse
    ctx.beginPath()
    ctx.arc(center_x, center_y, radius * (1.45 + 0.25 * pulse), 0, 2 * Math.PI)
    ctx.stroke()
  }

  function draw_density(ctx: CanvasRenderingContext2D, pixel_ratio: number) {
    const { counts, x_bins, y_bins, max_count } = density_result
    // Read reactive state once: per-bin reads dominate the paint on a dense grid
    const [grids, scales, ranges_x, ranges_y] = [density_grids, color_scales, x_range, y_range]
    const { l: pad_l, t: pad_t } = pad
    const bin_w = plot_rect.width / x_bins
    const bin_h = plot_rect.height / y_bins
    if (!per_series_density) {
      const pixels = new Map([[0, 0]]) // by count
      const pixel_of = (count: number): number => {
        let pixel = pixels.get(count)
        if (pixel === undefined) {
          const alpha = Math.min(0.95, 0.2 + Math.log1p(count) / Math.log1p(max_count))
          pixels.set(count, (pixel = color_to_pixel(scales[0].color_fn(count), alpha)))
        }
        return pixel
      }
      const edges = (start: number, size: number, n_bins: number, reversed: boolean) =>
        Array.from(
          { length: n_bins + 1 },
          (_, idx) => (start + (reversed ? n_bins - idx : idx) * size) * pixel_ratio,
        )
      paint_cells(
        ctx,
        Array.from({ length: y_bins }, (_, y_bin) =>
          counts.subarray(y_bin * x_bins, (y_bin + 1) * x_bins).map(pixel_of),
        ),
        edges(pad_l, bin_w, x_bins, ranges_x[0] > ranges_x[1]),
        edges(pad_t, bin_h, y_bins, ranges_y[0] <= ranges_y[1]), // values grow upward
      )
      return
    }
    const style_cache = scales.map(() => new Map<number, string>())
    for (let bin_idx = 0; bin_idx < counts.length; bin_idx++) {
      if (!counts[bin_idx]) continue
      const [col, row] = density_screen_cell(
        bin_idx % x_bins,
        Math.floor(bin_idx / x_bins),
        x_bins,
        y_bins,
        ranges_x,
        ranges_y,
      )
      const occupied = occupied_series(bin_idx, grids)
      for (const [strip_idx, series_idx] of occupied.entries()) {
        const count = grids[series_idx].counts[bin_idx]
        const cache = style_cache[series_idx]
        let fill = cache.get(count)
        if (!fill) cache.set(count, (fill = scales[series_idx].color_fn(count)))
        ctx.fillStyle = fill
        ctx.fillRect(
          pad_l + (col + strip_idx / occupied.length) * bin_w,
          pad_t + row * bin_h,
          bin_w / occupied.length,
          bin_h,
        )
      }
    }
  }

  // NaN fails every comparison, so this also rejects non-finite coords
  const in_view = $derived.by(() => {
    const [x_min, x_max] = range_bounds(x_range)
    const [y_min, y_max] = range_bounds(y_range)
    return (coord_x: number, coord_y: number) =>
      coord_x >= x_min && coord_x <= x_max && coord_y >= y_min && coord_y <= y_max
  })

  // Every point except the selected one (on the overlay), so this layer only repaints when
  // the data or view move
  function draw_points(ctx: CanvasRenderingContext2D) {
    for (const point of points_in_view) {
      const { series_idx, point_idx, cx: center_x, cy: center_y, size_value } = point
      if (selected_point?.series_idx === series_idx && selected_point.point_idx === point_idx)
        continue
      const radius = point_radius_for_value(size_value)
      draw_marker(ctx, center_x, center_y, radius, series_color(series_idx), 0.65, null)
    }
    ctx.globalAlpha = 1
  }

  // The two markers that change at interaction rate, on their own canvas
  function draw_marked_points(ctx: CanvasRenderingContext2D) {
    if (render_mode !== `points`) return // density mode has no per-point markers
    for (const [mark, pulse] of [
      [hovered_point, null],
      // selected last, its ring over the hover; no pulse subscription without a selected point
      [selected_point, selected_point ? selected_pulse.unit : null],
    ] as const) {
      if (!mark) continue
      const { series_idx, point_idx } = mark
      const srs = series[series_idx]
      const [coord_x, coord_y] = [srs.x[point_idx], srs.y[point_idx]]
      if (!in_view(coord_x, coord_y)) continue
      const radius = point_radius_for_value(srs.size_values?.[point_idx])
      const color = series_color(series_idx)
      draw_marker(ctx, x_scale_fn(coord_x), y_scale_fn(coord_y), radius, color, 1, pulse)
    }
    ctx.globalAlpha = 1
  }

  // Density bins clip to the plot area; range-filtered points keep whole glyphs at the edges.
  // Registered per canvas as its export painter, so exports redraw at the export pixel ratio;
  // returns the registration's cleanup for the effect that paints
  const paint = (
    node: HTMLCanvasElement | undefined,
    draw: (ctx: CanvasRenderingContext2D, pixel_ratio: number) => void,
    clip_to_plot = false,
  ) => {
    const paint_at = (target: HTMLCanvasElement | undefined, pixel_ratio?: number) => {
      const surface = prepare_canvas(target, width, height, pixel_ratio)
      if (!surface) return
      const { ctx } = surface
      ctx.setTransform(surface.pixel_ratio, 0, 0, surface.pixel_ratio, 0, 0)
      ctx.clearRect(0, 0, width, height)
      ctx.save()
      if (clip_to_plot) {
        ctx.beginPath()
        ctx.rect(plot_rect.x, plot_rect.y, plot_rect.width, plot_rect.height)
        ctx.clip()
      }
      draw(ctx, surface.pixel_ratio)
      ctx.restore()
    }
    paint_at(node)
    return node ? set_export_painter(node, paint_at) : undefined
  }

  // Canvases live in <foreignObject>s so they sit in SVG paint order (under the axes)
  let base_canvas = $state<HTMLCanvasElement>()
  let overlay_canvas = $state<HTMLCanvasElement>()
  // Base layer for the data, overlay for the hovered/selected markers (see draw_marked_points)
  const canvas_layers = [
    [`density-canvas`, (canvas?: HTMLCanvasElement) => (base_canvas = canvas)],
    [`marked-points`, (canvas?: HTMLCanvasElement) => (overlay_canvas = canvas)],
  ] as const
  $effect(() =>
    paint(
      base_canvas,
      render_mode === `points` ? draw_points : draw_density,
      render_mode === `density`,
    ),
  )
  $effect(() => paint(overlay_canvas, draw_marked_points))

  const pick_at = (coords: Point2D): DenseInternalPoint<Metadata> | null =>
    pick_index ? query_nearest(pick_index, coords) : null

  function clear_hover() {
    hovered_bin = null
    hovered_point = null
    hovered = false
  }

  const handler_props = (
    point: DenseInternalPoint<Metadata>,
  ): ScatterHandlerProps<Metadata> => ({
    x: point.x,
    y: point.y,
    cx: point.cx,
    cy: point.cy,
    metadata: point.metadata,
    label: series[point.series_idx]?.label ?? null,
    series_idx: point.series_idx,
    x_axis,
    y_axis,
    x_formatted: fmt_x(point.x),
    y_formatted: fmt_y(point.y),
  })

  const fmt_x = (val: number): string => format_value(val, x_axis.format ?? `.3~g`)
  const fmt_y = (val: number): string => format_value(val, y_axis.format ?? `.3~g`)

  const series_color = (series_idx: number): string =>
    series[series_idx]?.color ?? plot_color(series_idx)

  const point_label_key = (point: DenseInternalPoint<Metadata>): string =>
    `${point.series_idx}-${point.point_idx}`

  function point_payload(
    point: DenseInternalPoint<Metadata>,
    color = series_color(point.series_idx),
  ): BinnedPointPayload<Metadata, PointData> {
    const base_payload = { ...handler_props(point), point, color }
    return { ...base_payload, point_data: point_data?.(base_payload) ?? undefined }
  }

  const label_measure_text = (payload: BinnedPointPayload<Metadata, PointData>): string =>
    point_labels_settings.measure_text?.(payload) ??
    String(payload.point.point_id ?? point_label_key(payload.point))

  const point_label_payloads = $derived.by(() => {
    if (!point_labels_settings.render || render_mode !== `points`) return []
    const payloads: BinnedPointPayload<Metadata, PointData>[] = []
    for (const point of points_in_view) {
      payloads.push(point_payload(point))
      if (payloads.length > point_labels_settings.max_count) return []
    }
    return payloads
  })

  // See ScatterPlot: carried between solves so a pan/zoom frame polishes the previous layout
  const label_offsets: LabelWarmStart = new Map()
  let previous_label_series: typeof series | undefined
  let previous_label_config: string | undefined

  // An effect, not a lazy $derived skipped while no labels render, which would leave stale
  // `label_offsets` to warm-start the next solve
  let point_label_positions = $state.raw<LabelPositions>({})
  $effect(() => {
    // Warm keys are index-based, so a data swap must search cold, not polish the old layout
    if (series !== previous_label_series || label_config_key !== previous_label_config) {
      label_offsets.clear()
      previous_label_series = series
      previous_label_config = label_config_key
    }
    if (point_label_payloads.length === 0) {
      label_offsets.clear()
      point_label_positions = {}
      return
    }
    const filtered_data: InternalPoint<Metadata>[] = point_label_payloads.map((payload) => ({
      ...payload.point,
      point_label: {
        text: label_measure_text(payload),
        auto_placement: true,
        font_size: point_labels_settings.font_size,
        size: label_sizes.get(point_label_key(payload.point)),
      },
      point_style: {
        radius:
          point_radius_for_value(payload.point.size_value) + point_labels_settings.gap_px,
      },
    }))
    point_label_positions = compute_label_positions(
      [{ filtered_data }],
      actual_label_placement_config,
      frame.scales,
      { width, height, pad },
      { warm_start: label_offsets },
    )
  })

  // Measure the rendered label snippets (hidden copies) so placement uses real sizes
  async function measure_point_labels() {
    await tick()
    if (!label_measure_root) return
    const active_keys = new Set<string>()
    for (const element of label_measure_root.querySelectorAll<HTMLElement>(
      `[data-label-key]`,
    )) {
      const label_key = element.dataset.labelKey
      if (!label_key) continue
      const { width: label_width, height: label_height } = element.getBoundingClientRect()
      if (label_width <= 0 || label_height <= 0) continue
      active_keys.add(label_key)
      const current_size = label_sizes.get(label_key)
      if (current_size?.width === label_width && current_size.height === label_height) continue
      label_sizes.set(label_key, { width: label_width, height: label_height })
    }
    for (const label_key of label_sizes.keys()) {
      if (!active_keys.has(label_key)) label_sizes.delete(label_key)
    }
  }
  $effect(() => {
    if (!label_measure_root || point_label_payloads.length === 0) return
    void measure_point_labels()
  })

  function label_leader_line(
    payload: BinnedPointPayload<Metadata, PointData>,
    label_position: Point2D,
  ): { x1: number; y1: number; x2: number; y2: number } | null {
    const displacement = Math.hypot(
      label_position.x - payload.cx,
      label_position.y - payload.cy,
    )
    // `??`: an explicit `leader_line_threshold: undefined` in placement spreads over the default
    const threshold =
      actual_label_placement_config.leader_line_threshold ??
      LABEL_PLACEMENT_DEFAULTS.leader_line_threshold
    if (displacement <= threshold) return null
    return label_leader_segment({
      point: { x: payload.cx, y: payload.cy },
      point_radius: point_radius_for_value(payload.point.size_value),
      label_center: label_position,
      label_size:
        label_sizes.get(point_label_key(payload.point)) ??
        estimate_label_size(label_measure_text(payload), point_labels_settings.font_size),
      min_length: point_labels_settings.leaders.min_length_px,
    })
  }

  function on_pointer_move(event: MouseEvent) {
    if (pan_zoom.drag_start || pan_zoom.is_panning) return
    const coords = get_relative_coords(event)
    if (!coords) return clear_hover()
    // The raw cursor: PlotTooltip offsets and flips around the true anchor
    tooltip_pos = coords
    hovered = true
    if (render_mode === `density`) {
      hovered_point = null
      const bin = bin_at(coords)
      if (
        hovered_bin?.x_bin !== bin?.x_bin ||
        hovered_bin?.y_bin !== bin?.y_bin ||
        hovered_bin?.count !== bin?.count ||
        hovered_bin?.series_idx !== bin?.series_idx
      )
        hovered_bin = bin
      return
    }
    hovered_bin = null
    const point = pick_at(coords)
    if (
      hovered_point?.series_idx !== point?.series_idx ||
      hovered_point?.point_idx !== point?.point_idx
    )
      hovered_point = point
  }

  function on_click(event: MouseEvent) {
    const coords = get_relative_coords(event)
    if (!coords) return
    if (render_mode === `points`) {
      const point = pick_at(coords)
      if (point) on_point_click?.({ ...point_payload(point), event })
      return
    }
    const bin = bin_at(coords)
    if (!bin || density_settings.bin_click === `none`) return
    if (bin.count > 1 && density_settings.bin_click === `zoom`) {
      facet.update_range(`x`, orient_range(bin.x_range, x_range))
      facet.update_range(`y`, orient_range(bin.y_range, y_range))
      hovered_bin = null
      on_density_zoom?.({ bin, event })
      return
    }
    const point = first_point_in_bin(series, density_result, bin, x_scale_fn, y_scale_fn)
    if (point) on_point_click?.({ ...point_payload(point, bin_color(bin)), event })
  }
</script>

{#snippet xy_values(x_value: string, y_value: string)}
  <TooltipValue label={x_axis.label || `x`} unit={x_axis.unit} value={x_value} /><br />
  <TooltipValue label={y_axis.label || `y`} unit={y_axis.unit} value={y_value} />
{/snippet}

<CartesianFrame
  empty={!series.some((srs) => srs.x.length) && !children}
  {frame}
  plot_class="binned-scatter"
  css_prefix="binned-scatter"
  aria_label="Binned scatter plot"
  bind:fullscreen
  bind:wrapper
  {show_controls}
  marginals={resolved_marginals}
  {marginal_series}
  on_mouse_move={on_pointer_move}
  on_mouse_click={on_click}
  on_mouse_leave={clear_hover}
  {export_sources}
  {children}
  {...rest}
  data-render-mode={render_mode}
  style="--binned-scatter-label-font-size: {point_labels_settings.font_size}; {rest.style ??
  ``}">
  {#snippet layers()}
    {#each canvas_layers as [name, assign] (name)}
      <foreignObject
        x="0"
        y="0"
        {width}
        {height}
        pointer-events="none"
        {@attach attach_canvas(name, assign)}></foreignObject>
    {/each}

    <!-- Overlay ref lines ignore z-order: every level renders here, below the axes -->
    <g class="reference-lines">
      {#each
        [
          `below-grid`,
          `below-lines`,
          `below-points`,
          `above-all`,
        ] as const as coord_z (coord_z)
      }
        <ReferenceLinesLayer {frame} z={coord_z} />
      {/each}
    </g>
    <PlotAxes {frame} display={grid_display} />

    {#if point_label_payloads.length}
      <g class="point-label-leaders" clip-path="url(#{frame.clip_path_id})">
        {#each point_label_payloads as payload (point_label_key(payload.point))}
          {const label_position = $derived(
            point_label_positions[point_label_key(payload.point)],
          )}
          {const leader_line = $derived(
            label_position ? label_leader_line(payload, label_position) : null,
          )}
          {#if leader_line}
            <line
              x1={leader_line.x1}
              y1={leader_line.y1}
              x2={leader_line.x2}
              y2={leader_line.y2} />
          {/if}
        {/each}
      </g>
    {/if}
  {/snippet}

  {#snippet overlays()}
    {#if point_labels_settings.render && point_label_payloads.length}
      <div bind:this={label_measure_root} class="point-label-measurements" aria-hidden="true">
        {#each point_label_payloads as payload (point_label_key(payload.point))}
          <div
            class="point-label point-label-measure"
            data-label-key={point_label_key(payload.point)}>
            {@render point_labels_settings.render(payload)}
          </div>
        {/each}
      </div>
      <div class="point-labels">
        {#each point_label_payloads as payload (point_label_key(payload.point))}
          {const label_position = $derived(
            point_label_positions[point_label_key(payload.point)],
          )}
          {#if label_position}
            <div
              class="point-label"
              style="left: {label_position.x}px; top: {label_position.y}px">
              {@render point_labels_settings.render(payload)}
            </div>
          {/if}
        {/each}
      </div>
    {/if}

    {#if show_colorbar && color_bar_props}
      <ColorBarDecoration decoration={colorbar} color_bar={color_bar_props} />
    {/if}

    {#if has_plot_size && annotation}
      <PlotAnnotationBadge
        decoration={annotation_deco}
        {annotation}
        {height}
        {width}
        {fullscreen} />
    {/if}

    {#if tooltip !== false && (hovered_bin || hovered_point)}
      {const bin = $derived(hovered_bin)}
      {const props = $derived(!bin && hovered_point ? point_payload(hovered_point) : null)}
      <PlotTooltip
        x={tooltip_pos.x}
        y={tooltip_pos.y}
        offset={{ x: 12, y: 8 }}
        constrain_to={{ width, height }}
        exclusion_rects={frame.exclusion_rects}
        fallback_size={bin ? { width: 150, height: 64 } : { width: 120, height: 44 }}
        bg_color={bin ? bin_color(bin) : props?.color}>
        {#if bin}
          {#if bin.series_idx != null}
            {@html sanitize_label(
              series[bin.series_idx].label ?? `Series ${bin.series_idx + 1}`,
            )}<br />
          {/if}
          {bin.count.toLocaleString()} samples<br />
          {@render xy_values(
            `${fmt_x(bin.x_range[0])} - ${fmt_x(bin.x_range[1])}`,
            `${fmt_y(bin.y_range[0])} - ${fmt_y(bin.y_range[1])}`,
          )}
        {:else if props && tooltip}
          {@render tooltip(props)}
        {:else if props}
          {@render xy_values(props.x_formatted, props.y_formatted)}
          <TooltipMetadata metadata={props.metadata} />
        {/if}
      </PlotTooltip>
    {/if}
  {/snippet}
</CartesianFrame>

<style>
  :global(.binned-scatter) {
    touch-action: none;
    user-select: none;
  }
  :global(.binned-scatter .axis-label) {
    color: currentColor;
    font-size: 13px;
    font-weight: 600;
    height: 100%;
    line-height: 24px;
    text-align: center;
    white-space: nowrap;
    width: 100%;
  }
  :global(.binned-scatter .reference-lines line) {
    opacity: 0.75;
  }
  :global(.binned-scatter .point-label-leaders line) {
    stroke: var(
      --binned-scatter-label-leader-color,
      color-mix(in srgb, currentColor 60%, transparent)
    );
    stroke-dasharray: var(--binned-scatter-label-leader-dash, 2 2);
    stroke-width: var(--binned-scatter-label-leader-width, 0.8);
  }
  .point-labels {
    inset: 0;
    pointer-events: none;
    position: absolute;
    z-index: 1;
  }
  .point-label-measurements {
    contain: layout style;
    inset: 0;
    pointer-events: none;
    position: absolute;
    visibility: hidden;
    z-index: -1;
  }
  .point-label {
    background: var(--binned-scatter-label-bg, var(--chip-bg));
    border: 0 !important;
    border-radius: var(--binned-scatter-label-radius, 3px);
    box-shadow: none;
    color: var(--binned-scatter-label-color, currentColor);
    font-size: var(--binned-scatter-label-font-size, 11px);
    line-height: 1.2;
    outline: 0;
    padding: var(--binned-scatter-label-padding, 1px 3px);
    position: absolute;
    text-align: center;
    transform: translate(-50%, -50%);
    white-space: nowrap;
  }
  .point-label-measure {
    left: 0;
    top: 0;
    transform: none;
  }
</style>
