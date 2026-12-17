<script lang="ts">
  import { sanitize_html } from 'svelte-widgets/sanitize'
  import { clamp, html_to_text } from 'svelte-widgets/utils'
  import { type TooltipProp, TooltipValue } from '#lib/tooltip/index.ts'
  import { table_sources } from '#lib/plot/core/utils/chart-export.ts'
  import { format_value_or_num, zero_if_negligible } from '#lib/labels.ts'
  import type { BarStyle, HistogramHandlerProps } from '#lib/plot/index.ts'
  import { HistogramControls } from '#lib/plot/index.ts'
  import CartesianFrame from '#lib/plot/core/components/CartesianFrame.svelte'
  import PatternDefs from '#lib/plot/core/components/PatternDefs.svelte'
  import PlotAxes from '#lib/plot/core/components/PlotAxes.svelte'
  import PlotLegendLayer from '#lib/plot/core/components/PlotLegendLayer.svelte'
  import ReferenceLinesLayer from '#lib/plot/core/components/ReferenceLinesLayer.svelte'
  import {
    type MarginalSeriesInput,
    normalize_marginals,
    tooltip_inherited,
  } from '#lib/plot/core/marginals.ts'
  import { AXIS_DEFAULTS, X2_AXIS_DEFAULTS } from '#lib/plot/core/axis-utils.ts'
  import {
    create_cartesian_frame,
    has_controls_row,
  } from '#lib/plot/core/cartesian-frame.svelte.ts'
  import { resolve_plot_display } from '#lib/plot/core/display.svelte.ts'
  import { build_legend_items } from '#lib/plot/core/data-transform.ts'
  import {
    create_legend_visibility,
    legend_mode_to_prop,
    resolve_legend_visibility,
  } from '#lib/plot/core/utils/series-visibility.ts'
  import { bar_obstacles, with_obstacle_frame } from '#lib/plot/core/decorations/index.ts'
  import {
    accumulate_extent,
    create_axis_scales,
    empty_extent,
    integer_valued,
    nice_range_from_extent,
  } from '#lib/plot/core/scales.ts'
  import {
    type AxisConfig,
    type BasePlotProps,
    type CartesianPlotProps,
    type SelectedMark,
    type PlotConfig,
    get_scale_type_name,
  } from '#lib/plot/core/types.ts'
  import {
    type BinnedSeries,
    type HistogramBin,
    type HistogramBins,
    type HistogramNormalize,
    type HistogramSeries,
    type SampledHistogramSeries,
    bin_transform,
    coarsen_edges,
    compute_count_range,
    compute_histogram_bins,
    compute_histogram_counts,
    auto_bin_count,
    integer_bin_edges,
    divisors,
    sample_prebinned,
    histogram_series_color,
    log_safe_range,
  } from '#lib/plot/histogram/histogram.ts'
  import ZeroLines from '#lib/plot/core/components/ZeroLines.svelte'
  import { DEFAULTS } from '#lib/settings.ts'
  import { untrack, type Snippet } from 'svelte'
  import { create_mark_hover } from '#lib/plot/core/hover.svelte.ts'
  import type { HTMLAttributes } from 'svelte/elements'
  import type { Vec2 } from '#lib/math.ts'
  import { is_activation_key, overlaps_rect, vec2_equal } from '#lib/plot/core/interactions.ts'
  import { mark_keys, roving_key } from '#lib/plot/core/utils/roving-focus.ts'
  import { create_roving_focus } from 'svelte-widgets/roving-focus'
  import PlotTooltip from '#lib/plot/core/components/PlotTooltip.svelte'
  import { bar_path } from '#lib/plot/core/svg.ts'
  import { resolve_pattern } from '#lib/plot/core/patterns.ts'

  let {
    series: series_in = [],
    hidden_series = $bindable(),
    on_hidden_series_change,
    x_axis = $bindable({}),
    x2_axis = $bindable({}),
    y_axis = $bindable({}),
    y2_axis = $bindable({}),
    display = $bindable({ ...DEFAULTS.plot.display }),
    range_padding = 0,
    padding = {},
    title,
    bins = $bindable(),
    normalize = $bindable(DEFAULTS.histogram.normalize),
    // explicit type arg keeps `undefined` (auto) in the prop type - a bare fallback
    // would collapse it to plain boolean
    show_legend = $bindable<boolean | undefined>(
      legend_mode_to_prop(DEFAULTS.histogram.show_legend),
    ),
    legend = {},
    bar = $bindable({}),
    selected_series_idx = $bindable(0),
    mode = $bindable(DEFAULTS.histogram.mode),
    tooltip,
    user_content,
    hovered = $bindable(false),
    on_bar_click,
    on_bar_hover,
    selection = $bindable([]),
    on_select,
    view = $bindable(),
    ref_lines = [],
    on_ref_line_click,
    on_ref_line_hover,
    show_controls,
    controls_open = $bindable(false),
    controls_toggle_props,
    controls_pane_props,
    fullscreen = $bindable(false),
    children,
    header_controls,
    controls_extra,
    axis_loading = null,
    on_axis_change,
    pan = {},
    marginals = false,
    facet_layout,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `title` | `children`> &
    BasePlotProps &
    CartesianPlotProps<HistogramHandlerProps> & {
      // Distributions to bin, each sample `values` with optional weights, or pre-binned
      // `edges` + `counts` (all series alike), plus label and color
      series: readonly HistogramSeries[]
      // Number of equal-width bins over the x domain (geometric on a log axis), or explicit
      // ascending bin edges, which also set the x range unless an axis range pins it. Unset (or
      // null) picks NumPy's 'auto' count over all series, hidden ones included, so toggling a
      // series keeps the bin count. Pre-binned series take a count, snapped to the nearest
      // divisor of theirs (merging whole bins), and show their own bins when unset.
      bins?: HistogramBins | null
      // Bar height scaling: raw `count`, `probability` per bin or `density` (bars integrate to 1)
      normalize?: HistogramNormalize
      // Bar fill, opacity and outline overrides; `color` fills only a lone series without its own color
      bar?: BarStyle
      // Index in `series` displayed in single mode; an unavailable index selects the first
      // visible series. Labels are display text and need not be unique or present.
      selected_series_idx?: number
      // `single` draws one series at a time, `overlay` draws all visible series together
      mode?: `single` | `overlay`
      // Snippet that replaces the hover tooltip content, or false to hide it
      tooltip?: TooltipProp<HistogramHandlerProps>
      // Snippet rendered at the end of the settings pane, given the axis configs
      controls_extra?: Snippet<[Required<PlotConfig>]>
      // Called when a bar is clicked or activated by keyboard
      on_bar_click?: (
        data: HistogramHandlerProps & { event: MouseEvent | KeyboardEvent },
      ) => void
      // FocusEvent for keyboard focus, which reaches a bar the same way a hover does
      on_bar_hover?: (
        data: (HistogramHandlerProps & { event: MouseEvent | FocusEvent }) | null,
      ) => void
    } = $props()
  const uid = $props.id()

  // Pre-binned input becomes weighted bin centers here, so only `resolved_bins` knows about it
  const { series: sampled_series, fine_edges } = $derived(sample_prebinned(series_in))
  const legend_vis = create_legend_visibility<SampledHistogramSeries>(
    () => series,
    () => hidden_series,
    (next) => {
      hidden_series = next
      on_hidden_series_change?.(next)
    },
  )
  let series: SampledHistogramSeries[] = $derived(legend_vis.resolve(sampled_series))

  // Merge defaults without writing into the caller's bound state. No default tick format:
  // PlotAxis' format_num uses plain decimals below 1 (0.2 must not render as 200m)
  const { format: _default_format, ...axis_defaults } = AXIS_DEFAULTS
  const { format: _x2_format, ...x2_axis_defaults } = X2_AXIS_DEFAULTS
  const final_x_axis = $derived<AxisConfig>({ ...axis_defaults, label: `Value`, ...x_axis })
  const final_x2_axis = $derived<AxisConfig>({
    ...x2_axis_defaults,
    label: `Value`,
    ...x2_axis,
  })
  // Weighted counts can be fractional; integer weights (pre-binned counts) keep exact integer
  // labels ($derived.by: the entries are declared further down)
  const count_format = $derived.by(() =>
    selected_series_entries.every(
      ({ series_data: { weights } }) =>
        !weights || Array.prototype.every.call(weights, Number.isInteger),
    )
      ? `d`
      : undefined,
  )
  // Normalized bars are fractions, so only raw counts default to integer tick labels
  const value_axis_defaults = $derived(
    normalize === `count`
      ? { label: `Count`, format: count_format }
      : { label: normalize === `density` ? `Density` : `Probability` },
  )
  const value_axis = (axis: AxisConfig): AxisConfig => ({
    ...axis_defaults,
    ...value_axis_defaults,
    ...axis,
  })
  const final_y_axis = $derived(value_axis(y_axis))
  const final_y2_axis = $derived(value_axis(y2_axis))
  const resolved_display = $derived(resolve_plot_display(display, DEFAULTS.plot.display))
  const resolved_bar = $derived({ ...DEFAULTS.histogram.bar, ...bar })

  // === Series selection ===
  const active_series_idx = $derived(
    (series[selected_series_idx]?.visible ?? true) && series[selected_series_idx]
      ? selected_series_idx
      : series.findIndex((series_data) => series_data.visible ?? true),
  )
  const selected_series_entries = $derived.by(() => {
    if (mode === `single`)
      return active_series_idx < 0
        ? []
        : [{ series_data: series[active_series_idx], series_idx: active_series_idx }]
    return series.flatMap((series_data, series_idx) =>
      (series_data.visible ?? true) ? [{ series_data, series_idx }] : [],
    )
  })

  // Value extents per x axis and whether any sample lands on a secondary axis, in one pass.
  // Samples with a non-finite weight are dropped by binning, so they widen no axis either.
  let axis_data = $derived.by(() => {
    const x1_extent = empty_extent()
    const x2_extent = empty_extent()
    let has_y2_points = false
    const columns: Record<`x` | `x2`, ArrayLike<number>[]> = { x: [], x2: [] }
    for (const { series_data: srs } of selected_series_entries) {
      const extent = srs.x_axis === `x2` ? x2_extent : x1_extent
      const previous_count = extent.n_finite
      accumulate_extent(extent, srs.values, srs.weights)
      has_y2_points ||= srs.y_axis === `y2` && extent.n_finite > previous_count
      columns[srs.x_axis === `x2` ? `x2` : `x`].push(srs.values)
    }
    return { x1_extent, x2_extent, has_y2_points, columns }
  })
  let has_x2_points = $derived(axis_data.x2_extent.n_finite > 0)
  let has_y2_points = $derived(axis_data.has_y2_points)
  // Axes whose data are integers tick by whole units: x over integer samples (pre-binned:
  // integer bin centers or edges) and raw counts of unweighted or integer-weighted samples.
  // Density and probability values are fractions, so those value axes keep fractional steps.
  const integer_axes = $derived.by(() => {
    const integer_counts = normalize === `count` && count_format === `d`
    return {
      x:
        integer_valued(axis_data.columns.x) ||
        (fine_edges !== null && integer_valued([fine_edges])),
      x2: integer_valued(axis_data.columns.x2),
      y: integer_counts,
      y2: integer_counts,
    }
  })

  // === Binning ===
  // A log x axis has no place for edges at or below 0 (its range would collapse onto the last
  // edge), so their bins drop like the samples there do. With no positive bin left, a count
  // bins the (equally dropped) samples instead.
  const log_safe_edges = (edges: readonly number[]): HistogramBins => {
    if (get_scale_type_name(final_x_axis.scale_type) !== `log` || edges[0] > 0) return edges
    const positive = edges.filter((edge) => edge > 0)
    return positive.length > 1 ? positive : edges.length - 1
  }
  const resolved_bins = $derived.by(() => {
    if (fine_edges) {
      // arbitrary edges would split pre-binned bins, whose counts can't be divided
      if (bins != null && typeof bins !== `number`) {
        throw new Error(`pre-binned series take a bin count, not edges, to coarsen to`)
      }
      return log_safe_edges(bins == null ? fine_edges : coarsen_edges(fine_edges, bins))
    }
    if (bins != null) return typeof bins === `number` ? bins : log_safe_edges(bins)
    return rule_bins
  })
  // Apart, on the scale types and ranges alone, so other axis edits (a label) don't re-pool
  // every value (~30 ms per 1M)
  const x_bin_scale = $derived(final_x_axis.scale_type)
  const x_bin_range = $derived(final_x_axis.range)
  const x2_bin_scale = $derived(final_x2_axis.scale_type)
  const x2_bin_range = $derived(final_x2_axis.range)
  // A primary and a secondary x axis bin different quantities, so each gets its own auto count
  // and the finer of the two bins both (compute_histogram_counts takes a single count)
  const rule_bins = $derived.by((): HistogramBins => {
    const columns_on = (axis: `x` | `x2`) =>
      series.filter((srs) => (srs.x_axis ?? `x`) === axis).map((srs) => srs.values)
    const n_bins = Math.max(
      auto_bin_count(columns_on(`x`), { scale_type: x_bin_scale, range: x_bin_range }),
      auto_bin_count(columns_on(`x2`), { scale_type: x2_bin_scale, range: x2_bin_range }),
    )
    // edges bin the x axis only
    if (axis_data.columns.x2.length || get_scale_type_name(x_bin_scale) !== `linear`)
      return n_bins
    const { min, max } = axis_data.x1_extent
    const lo = Math.ceil(x_bin_range?.[0] ?? min ?? NaN)
    const hi = Math.floor(x_bin_range?.[1] ?? max ?? NaN)
    return hi >= lo && integer_valued(axis_data.columns.x)
      ? integer_bin_edges(n_bins, [lo, hi])
      : n_bins
  })
  // Pad-independent (no pixel scales) so the legend obstacle field and the count ranges reuse it
  const count_over = (x_domain: Vec2, x2_domain: Vec2) =>
    compute_histogram_counts(selected_series_entries, {
      x_domain,
      x2_domain,
      x_scale_type: final_x_axis.scale_type,
      x2_scale_type: final_x2_axis.scale_type,
      bins: resolved_bins,
    })
  // Every view normalizes by the auto-domain totals, so zooming into a tail keeps its density
  const display_bins = (counted: ReturnType<typeof count_over>) =>
    compute_histogram_bins(counted, normalize, series_color, auto_counts)
  const count_ranges = (binned: readonly BinnedSeries[]) => {
    const on_axis = (axis: `y` | `y2`) =>
      binned.filter((hist) => (hist.y_axis ?? `y`) === axis)
    const range_for = (axis: AxisConfig, key: `y` | `y2`) =>
      compute_count_range(on_axis(key), {
        scale_type: axis.scale_type ?? `linear`,
        y_limit: log_safe_range(axis),
        range_padding,
        nice: axis.nice,
      })
    return { y: range_for(final_y_axis, `y`), y2: range_for(final_y2_axis, `y2`) }
  }

  const bin_count = $derived(
    typeof resolved_bins === `number` ? resolved_bins : resolved_bins.length - 1,
  )
  const auto_x_ranges = $derived.by(() => {
    // explicit edges span the x range exactly, like np.histogram's
    const edge_extent =
      typeof resolved_bins === `number`
        ? null
        : accumulate_extent(empty_extent(), [resolved_bins[0], resolved_bins[bin_count]])
    const nice_for = (extent: typeof axis_data.x1_extent, axis: AxisConfig) =>
      nice_range_from_extent(
        edge_extent ?? extent,
        axis.range ?? [null, null],
        axis.scale_type ?? `linear`,
        edge_extent ? 0 : range_padding,
        { nice: edge_extent ? false : axis.nice },
      )
    return {
      x: nice_for(axis_data.x1_extent, final_x_axis),
      x2: has_x2_points ? nice_for(axis_data.x2_extent, final_x2_axis) : ([0, 1] as Vec2),
    }
  })
  // Bins over the data-driven x domains; they also fix the count ranges so a pan/zoom along x
  // doesn't rescale y.
  const auto_counts = $derived(count_over(auto_x_ranges.x, auto_x_ranges.x2))
  const auto_bins = $derived(display_bins(auto_counts))
  let auto_ranges = $derived({ ...auto_x_ranges, ...count_ranges(auto_bins) })
  // Histogram count ranges depend on the bin domain. Once FacetGrid resolves shared x domains,
  // re-bin against those domains before reporting y so the reconciled count range cannot clip bars.
  const facet_counts = $derived(
    facet_layout
      ? count_over(
          facet_layout.ranges.x ?? auto_x_ranges.x,
          facet_layout.ranges.x2 ?? auto_x_ranges.x2,
        )
      : auto_counts,
  )
  const intrinsic_ranges = $derived(
    facet_layout
      ? { ...auto_ranges, ...count_ranges(display_bins(facet_counts)) }
      : auto_ranges,
  )

  // Controls read the resolved auto value and write back an explicit override.
  const should_show_legend = $derived(
    resolve_legend_visibility(show_legend, legend, series.length),
  )

  // Histogram strips on the x sides inherit the bars' binning (count or edges); CDFs ignore it
  const resolved_marginals = $derived(
    normalize_marginals(
      marginals,
      { top: { type: `cdf` } },
      // x bins mean nothing to a left or right strip, which bins y
      (side) => ({
        ...tooltip_inherited(tooltip),
        ...((side === `top` || side === `bottom`) && { bins: resolved_bins }),
      }),
    ),
  )

  const frame = create_cartesian_frame({
    controls_row: () => has_controls_row(show_controls),
    axes: () => ({ x: final_x_axis, x2: final_x2_axis, y: final_y_axis, y2: final_y2_axis }),
    auto_ranges: () => auto_ranges,
    facet_ranges: () => intrinsic_ranges,
    // Supports one-sided range pinning (null bounds fall back to auto). y/y2 ranges are
    // log-sanitized so an invalid (<= 0) log lower falls back to the auto count minimum.
    range_sources: () => ({
      x: final_x_axis,
      x2: final_x2_axis,
      y: { range: log_safe_range(final_y_axis), scale_type: final_y_axis.scale_type },
      y2: { range: log_safe_range(final_y2_axis), scale_type: final_y2_axis.scale_type },
    }),
    range_sync: `per-axis`,
    integer_axes: () => integer_axes,
    has_x2: () => has_x2_points,
    has_y2: () => has_y2_points,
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
    // Alt+drag selects the drawn bins the rect touches
    on_rect_select: (rect) => {
      const marks: SelectedMark[] = []
      const picked: HistogramHandlerProps[] = []
      for (const hist of histogram_bins) {
        const { x_scale, y_scale, baseline } = bin_scales(hist)
        for (const [bin_idx, bin] of hist.bins.entries()) {
          if (!bin.count) continue
          const x_span: Vec2 = [x_scale(bin.x0), x_scale(bin.x1)]
          if (!overlaps_rect(rect, x_span, [baseline, y_scale(bin.value)])) continue
          marks.push({ series_idx: hist.series_idx, point_idx: bin_idx })
          if (on_select) picked.push(bar_data(hist, bin_idx))
        }
      }
      selection = marks
      on_select?.({ items: picked, rect })
    },
    view: { get: () => view, set: (next) => (view = next) },
    clip_path_id: `histogram-clip-${uid}`,
  })
  const selected_keys = $derived(mark_keys(selection))

  // Bars grow from zero, or from the range floor when zero is off-axis (log, pinned range)
  const bar_foot = ([lower, upper]: Vec2): number =>
    clamp(0, Math.min(lower, upper), Math.max(lower, upper))

  // Obstacle field in normalized [0,1] plot coords (y=0 at top) spanning each filled bar.
  // Pad-independent, so the crowding decision can't see its own reservation.
  const obstacles_norm = $derived.by(() =>
    with_obstacle_frame(frame, histogram_bins.length > 0, () => {
      const { current } = frame.ranges
      const norm = create_axis_scales(frame.axes, current, { l: 0, r: 0, t: 0, b: 0 }, 1, 1)
      return histogram_bins.flatMap((hist) => {
        const x_scale = norm[hist.x_axis ?? `x`]
        const y_scale = norm[hist.y_axis ?? `y`]
        const baseline = y_scale(bar_foot(current[hist.y_axis ?? `y`]))
        return hist.bins.flatMap(({ x0: coord_x_0, x1: coord_x_1, value }) => {
          const cross: Vec2 = [x_scale(coord_x_0), x_scale(coord_x_1)]
          return value === 0 ? [] : bar_obstacles(true, cross, [y_scale(value), baseline])
        })
      })
    }),
  )

  // Keyed on all `series`, not the visible subset, so hiding all but one series doesn't
  // repaint the survivor with `bar.color`
  const series_color = (series_idx: number): string =>
    histogram_series_color(series, series_idx, resolved_bar.color)
  const marginal_series = $derived<MarginalSeriesInput[]>(
    selected_series_entries.map(({ series_data, series_idx }) => ({
      x: series_data.values,
      // the marginal summarizes what the bars count, so weighted samples stay weighted
      weight: series_data.weights,
      color: series_color(series_idx),
      label: series_data.label,
      visible: true,
      x_axis: series_data.x_axis,
      y_axis: series_data.y_axis,
    })),
  )

  // Bins over the current (possibly panned/zoomed) x domains. Until the view moves these are
  // the auto-domain bins, so the common case bins each series exactly once.
  const current_counts = $derived.by(() => {
    if (selected_series_entries.length === 0 || !frame.width || !frame.height) return []
    const { x: coord_x, x2: coord_x_2 } = frame.ranges.current
    if (vec2_equal(coord_x, auto_x_ranges.x) && vec2_equal(coord_x_2, auto_x_ranges.x2))
      return auto_counts
    return count_over(coord_x, coord_x_2)
  })
  let histogram_bins = $derived(display_bins(current_counts))
  // The binning selection indexes. No bins (before layout, at zero size, all series hidden)
  // is no re-bin, so a preset selection names bins of the first real binning
  let selected_counts = untrack(() => current_counts)
  $effect.pre(() => {
    if (current_counts.length === 0) return
    const rebinned = selected_counts.length > 0 && current_counts !== selected_counts
    if (rebinned && untrack(() => selection.length)) selection = []
    selected_counts = current_counts
  })

  // One tab stop for all bins instead of one per bin: a 100-bin histogram would
  // otherwise take 100 presses to tab past. Arrow keys walk the bars.
  const roving = create_roving_focus({
    container: () => frame.svg_element,
    items: () => histogram_bins,
  })

  let legend_data = $derived(
    build_legend_items(series, (series_data, series_idx) => ({
      symbol_type: `Square`,
      symbol_color: series_color(series_idx),
      pattern: series_data.pattern,
    })),
  )

  // Per-series pattern tiles (null: plain fill), derived from the series, not the bins, so
  // rebinning pan/zoom frames don't re-resolve tiles and re-diff the <defs>
  const pattern_uid = `histogram-${uid}`
  let hist_patterns = $derived(
    series.map((series_data, series_idx) =>
      series_data.pattern
        ? resolve_pattern(series_data.pattern, series_color(series_idx), pattern_uid)
        : null,
    ),
  )

  // Handler payload for a bar. Its x, the bin center, is the edges' scale-space midpoint,
  // where the bar is drawn (log [10, 100]: 31.6)
  const bar_data = (hist: BinnedSeries, bin_idx: number) => {
    const { x0: coord_x_0, x1: coord_x_1, count, value } = hist.bins[bin_idx]
    const active_x_axis = hist.x_axis ?? `x`
    const active_y_axis = hist.y_axis ?? `y`
    const bin_x_axis = active_x_axis === `x2` ? final_x2_axis : final_x_axis
    const { fwd, inv } = bin_transform(bin_x_axis.scale_type ?? `linear`)
    // snapped like the edges: a bin straddling 0 symmetrically centers on 0, not -4.4e-16
    const [pos_0, pos_1] = [fwd(coord_x_0), fwd(coord_x_1)]
    const center = inv(zero_if_negligible((pos_0 + pos_1) / 2, pos_1 - pos_0))
    return {
      bin_idx,
      count,
      active_x_axis,
      active_y_axis,
      x: center,
      y: value,
      series_idx: hist.series_idx,
      label: hist.label,
      x_axis: bin_x_axis,
      x2_axis: final_x2_axis,
      y_axis: active_y_axis === `y2` ? final_y2_axis : final_y_axis,
      y2_axis: final_y2_axis,
    } satisfies HistogramHandlerProps
  }
  const bin_scales = (hist: BinnedSeries) => {
    const axis = hist.y_axis ?? `y`
    const y_scale = frame.scales[axis]
    const baseline = y_scale(bar_foot(frame.ranges.current[axis]))
    return { x_scale: frame.scales[hist.x_axis ?? `x`], y_scale, baseline }
  }
  // Compute one series at a time so panning doesn't invalidate a derived per bin.
  const drawn_bars = (hist: BinnedSeries) => {
    const { x_scale, y_scale, baseline } = bin_scales(hist)
    const radius = resolved_bar.border_radius ?? 0
    const drawn: { bin: HistogramBin; bin_idx: number; path: string }[] = []
    for (const [bin_idx, bin] of hist.bins.entries()) {
      if (bin.count === 0) continue
      const x0_px = x_scale(bin.x0)
      const x1_px = x_scale(bin.x1)
      const value_px = y_scale(bin.value)
      const bar_height = Math.abs(baseline - value_px)
      if (!(bar_height > 0)) continue
      const bar_width = Math.max(1, Math.abs(x1_px - x0_px))
      // round the bar's tip, which a reversed count range puts at the bottom
      const flip = value_px > baseline
      const [left, top] = [Math.min(x0_px, x1_px), Math.min(baseline, value_px)]
      const path = bar_path(left, top, bar_width, bar_height, radius, true, flip)
      drawn.push({ bin, bin_idx, path })
    }
    return drawn
  }
  // Formatted like the tooltip, not raw float noise (0.30000000000000004)
  const bar_aria_label = (hist: BinnedSeries, bin: HistogramBin, bin_idx: number): string => {
    const { format } = hist.x_axis === `x2` ? final_x2_axis : final_x_axis
    const [lower, upper] = [bin.x0, bin.x1].map((edge) => format_value_or_num(edge, format))
    const count = format_value_or_num(bin.count, count_format)
    const value =
      normalize === `count` ? `` : `, value ${format_value_or_num(bin.value, `.3~g`)}`
    return `${html_to_text(hist.label)} bin ${bin_idx + 1}: ${lower} to ${upper}, count ${count}${value}`
  }
  // Hover state is indices only: the tooltip follows rebinned data and closes once its bin is
  // gone. A click pins the hovered bin's tooltip unless on_bar_click takes the click.
  type BinKey = { series_idx: number; bin_idx: number }
  const bin_info = (key: BinKey) => {
    const hist = histogram_bins.find((binned) => binned.series_idx === key.series_idx)
    const bin = hist?.bins[key.bin_idx]
    // an empty bin draws no bar, so an emptied one's tooltip closes like a removed series'
    return hist && bin?.count ? bar_data(hist, key.bin_idx) : null
  }
  const hover = create_mark_hover({
    key: ({ series_idx, bin_idx }: BinKey) => `${series_idx}:${bin_idx}`,
    enabled: () => tooltip !== false && !on_bar_click,
    info: bin_info,
    on_clear: () => on_bar_hover?.(null),
  })
  const hover_info = $derived(hover.info)
  // Accepts a FocusEvent too: keyboard focus is the keyboard's hover
  const handle_bar_hover =
    (hist: BinnedSeries, bin_idx: number) => (evt: MouseEvent | FocusEvent) => {
      hovered = true
      hover.set({ series_idx: hist.series_idx, bin_idx })
      on_bar_hover?.({ ...bar_data(hist, bin_idx), event: evt })
    }
  const handle_bar_click =
    (hist: BinnedSeries, bin_idx: number) => (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (!is_activation_key(event)) return
        event.preventDefault()
      }
      on_bar_click?.({ ...bar_data(hist, bin_idx), event })
      // mouse clicks pin through the frame, which also sees clicks on empty space
      if (event instanceof KeyboardEvent) hover.toggle_pin() // focus is the keyboard's hover
    }

  // === Export ===
  // Bins have an extent, so the table reports edges rather than the shared (x, y) long format
  const export_sources = table_sources(() => ({
    header: [`series`, `bin_start`, `bin_end`, `count`, `value`],
    rows: histogram_bins.flatMap((hist) =>
      hist.bins.map((bin) => [html_to_text(hist.label), bin.x0, bin.x1, bin.count, bin.value]),
    ),
  }))
</script>

<CartesianFrame
  empty={!series.some((srs) => srs.values.length)}
  {frame}
  {export_sources}
  plot_class="histogram"
  css_prefix="histogram"
  css_var_fallbacks={{ 'svg-max-height': `100%` }}
  aria_label="Histogram"
  bind:fullscreen
  {show_controls}
  require_size={false}
  marginals={resolved_marginals}
  {marginal_series}
  on_mouse_enter={() => (hovered = true)}
  on_mouse_leave={() => {
    hovered = false
    hover.clear()
  }}
  on_mouse_click={hover.toggle_pin}
  unpin={hover.pin.unpin}
  {header_controls}
  {controls_toggle_props}
  {user_content}
  {children}
  {...rest}
>
  {#snippet layers()}
    <ReferenceLinesLayer {frame} z="below-grid" />
    <ZeroLines {frame} display={resolved_display} />
    <ReferenceLinesLayer {frame} z="below-lines" />
    <ReferenceLinesLayer {frame} z="below-points" />

    <PlotAxes {frame} display={resolved_display} {axis_loading} {on_axis_change} />

    <!-- Histogram bars (rendered after axes so bars appear above grid lines) -->
    <defs><PatternDefs patterns={hist_patterns} /></defs>
    {#each histogram_bins as hist (hist.id)}
      <g
        class="histogram-series"
        data-series-idx={hist.series_idx}
        clip-path="url(#{frame.clip_path_id})"
        opacity={frame.series_opacity(hist.series_idx)}
      >
        {#each drawn_bars(hist) as { bin, bin_idx, path } (bin_idx)}
          <path
            d={path}
            fill={hist_patterns[hist.series_idx]?.url ?? hist.color}
            opacity={hover.lit({ series_idx: hist.series_idx, bin_idx })
              ? 1
              : resolved_bar.opacity}
            stroke={resolved_bar.stroke_color}
            stroke-opacity={resolved_bar.stroke_opacity}
            stroke-width={resolved_bar.stroke_width}
            class:selected-mark={selected_keys.has(roving_key(hist.series_idx, bin_idx))}
            role="button"
            tabindex={roving.tabindex(roving_key(hist.series_idx, bin_idx))}
            data-roving-key={roving_key(hist.series_idx, bin_idx)}
            aria-label={bar_aria_label(hist, bin, bin_idx)}
            onmousemove={handle_bar_hover(hist, bin_idx)}
            onmouseleave={hover.clear}
            onfocusin={(evt) => {
              roving.focusin(evt)
              handle_bar_hover(hist, bin_idx)(evt)
            }}
            onfocusout={hover.clear_on_focus_exit}
            onclick={handle_bar_click(hist, bin_idx)}
            onkeydown={(evt) => {
              if (roving.handle_keydown(evt)) return
              handle_bar_click(hist, bin_idx)(evt)
            }}
            style:cursor={on_bar_click ? `pointer` : undefined}
          />
        {/each}
      </g>
    {/each}

    <ReferenceLinesLayer {frame} z="above-all" />
  {/snippet}

  {#snippet controls(toggle_props, show_controls)}
    <HistogramControls
      {toggle_props}
      pane_props={controls_pane_props}
      {show_controls}
      bind:controls_open
      bind:bins
      {bin_count}
      bin_choices={fine_edges && divisors(fine_edges.length - 1)}
      bind:normalize
      bind:mode
      bind:show_legend
      resolved_show_legend={should_show_legend}
      bind:selected_series_idx={
        () => active_series_idx, (value) => (selected_series_idx = value)
      }
      bind:display
      bind:bar
      bind:x_axis
      bind:x2_axis
      bind:y_axis
      bind:y2_axis
      auto_ranges={frame.controls_auto_ranges}
      {series}
      children={controls_extra}
    />
  {/snippet}

  {#snippet overlays()}
    {#if hover_info && (hovered || hover.pin.value) && tooltip !== false}
      {@const { x: center, count, y: coord_y } = hover_info}
      <!-- avoid_cursor off: the anchor snaps to the bin, not the pointer -->
      <PlotTooltip
        x={frame.scales[hover_info.active_x_axis](center)}
        y={frame.scales[hover_info.active_y_axis](coord_y)}
        avoid_cursor={false}
        offset={{ x: 5, y: -10 }}
        bg_color={series_color(hover_info.series_idx)}
        constrain_to={{ width: frame.width, height: frame.height }}
        exclusion_rects={frame.exclusion_rects}
        fallback_size={{ width: 120, height: mode === `overlay` ? 60 : 40 }}
        pinned={hover.pin.value !== null}
      >
        {#if tooltip}
          {@render tooltip({ ...hover_info, fullscreen })}
        {:else}
          <div>
            <TooltipValue
              label={hover_info.x_axis.label || `Value`}
              unit={hover_info.x_axis.unit}
              value={format_value_or_num(center, hover_info.x_axis.format)}
            />
          </div>
          <div>Count: {format_value_or_num(count, count_format)}</div>
          {#if normalize !== `count`}
            <div>
              <TooltipValue
                label={value_axis_defaults.label}
                value={format_value_or_num(coord_y, `.3~g`)}
              />
            </div>
          {/if}
          {#if mode === `overlay`}<div>{@html sanitize_html(hover_info.label)}</div>{/if}
        {/if}
      </PlotTooltip>
    {/if}

    <PlotLegendLayer
      {frame}
      {legend}
      series_data={legend_data}
      active_series_idx={hover_info?.series_idx ?? frame.hovered_series_idx}
      on_toggle={legend_vis.on_toggle}
      on_group_toggle={legend_vis.on_group_toggle}
      on_double_click={legend_vis.on_double_click}
    />
  {/snippet}
</CartesianFrame>

<style>
  .histogram-series path {
    transition: opacity 0.2s ease;
  }
</style>
