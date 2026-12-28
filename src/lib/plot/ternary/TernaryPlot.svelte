<script
  lang="ts"
  generics="Metadata extends Record<string, unknown> = Record<string, unknown>">
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { TooltipMetadata, type TooltipProp, TooltipValue } from '#lib/tooltip/index.ts'
  import { line_curve_factory } from '#lib/plot/core/curves.ts'
  import { line_path } from '#lib/plot/core/svg.ts'
  import { plot_color } from '#lib/colors/index.ts'
  import { TRIANGLE_VERTICES } from '#lib/convex-hull/barycentric-coords.ts'
  import ViewerError from '#lib/layout/ViewerError.svelte'
  import { format_value, format_value_or_num } from '#lib/labels.ts'
  import type { Vec2, Vec3 } from '#lib/math.ts'
  import type { BasePlotProps, ColorScale, LegendConfig, PointStyle } from '#lib/plot/index.ts'
  import ColorBar from '#lib/plot/core/components/ColorBar.svelte'
  import PlotTooltip from '#lib/plot/core/components/PlotTooltip.svelte'
  import ChartShell from '#lib/plot/core/components/ChartShell.svelte'
  import InsetLegend from '#lib/plot/core/components/InsetLegend.svelte'
  import { resolve_color_scale } from '#lib/plot/core/scales.ts'
  import { has_explicit_position } from '#lib/plot/core/decorations/index.ts'
  import { build_legend_items, series_text } from '#lib/plot/core/data-transform.ts'
  import { has_marker } from '#lib/plot/core/types.ts'
  import {
    CANVAS_MARKER_THRESHOLD,
    canvas_safe_color,
    create_marker_batch,
    create_marker_canvas,
    type MarkerBatch,
    push_marker,
  } from '#lib/plot/core/canvas-markers.svelte.ts'
  import { build_spatial_index, query_nearest } from '#lib/plot/core/spatial-index.ts'
  import type { SpatialIndex } from '#lib/plot/core/spatial-index.ts'
  import {
    closest_data_idx,
    focus_left,
    is_activation_key,
    pointer_pos,
    step_point_cursor,
  } from '#lib/plot/core/interactions.ts'
  import { filter_padding, type Rect, type Sides } from '#lib/plot/core/layout.ts'
  import { DEFAULT_FONT_SPEC, measure_text_line } from '#lib/plot/core/text-metrics.ts'
  import { observe_size } from '#lib/plot/core/utils.ts'
  import { table_sources } from '#lib/plot/core/utils/chart-export.ts'
  import { figure_sources, filename_slug } from 'svelte-widgets/export'
  import { COLOR_BAR_GAP } from '#lib/plot/core/utils/hierarchy-chart.ts'
  import { roving_key } from '#lib/plot/core/utils/roving-focus.ts'
  import { create_roving_focus } from 'svelte-widgets/roving-focus'
  import {
    create_legend_visibility,
    resolve_legend_visibility,
  } from '#lib/plot/core/utils/series-visibility.ts'
  import ScatterPoint from '#lib/plot/scatter/ScatterPoint.svelte'
  import { finite_or_null } from '#lib/plot/scatter/scatter-data.ts'
  import type { TernaryPointProps, TernarySeries } from '#lib/plot/ternary/ternary.ts'
  import {
    ternary_fractions,
    ternary_grid_lines,
    ternary_layout,
    ternary_to_xy,
    TRIANGLE_HEIGHT,
  } from '#lib/plot/ternary/ternary.ts'
  import TernaryControls, { GRID_DEFAULTS } from '#lib/plot/ternary/TernaryControls.svelte'
  import { is_modifier_chord } from 'svelte-widgets/shortcuts'
  import { to_error } from 'svelte-widgets/utils'
  import { clear_stale_hover } from '#lib/plot/core/hover.svelte.ts'
  import { TooltipPin } from '#lib/tooltip/pin.svelte.ts'
  import type { ComponentProps, Snippet } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'

  // Room for the corner labels beside the bottom corners and above the apex, and for
  // the tick labels written outside each edge
  const DEFAULT_PADDING: Required<Sides> = { t: 30, b: 34, l: 50, r: 50 }
  // Invisible pick margin around each marker, in px
  const HIT_PADDING = 4

  let {
    series: series_in = [],
    hidden_series = $bindable(),
    labels = [`A`, `B`, `C`],
    grid_step = $bindable(GRID_DEFAULTS.grid_step),
    show_grid = $bindable(GRID_DEFAULTS.show_grid),
    show_ticks = $bindable(GRID_DEFAULTS.show_ticks),
    tick_format = `.0%`,
    color_scale = `interpolateViridis`,
    color_bar = {},
    padding = DEFAULT_PADDING, // px around the triangle for corner and tick labels
    legend = {},
    show_legend,
    tooltip,
    hovered = $bindable(false),
    on_point_click,
    on_point_hover,
    show_controls,
    controls_open = $bindable(false),
    controls_toggle_props,
    controls_pane_props,
    fullscreen = $bindable(false),
    children,
    header_controls,
    controls_extra,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `children`> &
    BasePlotProps & {
      // Bindable legend choices, keyed by each series' legend_id ?? id ?? array index
      hidden_series?: readonly (string | number)[]
      // Compositions to plot as points or lines, each series a list of amount triples
      series?: readonly TernarySeries<Metadata>[]
      // Component names at the right, top and left corner (the order of every triple)
      labels?: readonly [string, string, string]
      grid_step?: number // fraction between grid lines / ticks; 0 disables both
      // Draws grid lines every `grid_step` across the triangle
      show_grid?: boolean
      // Draws tick labels along the triangle edges every `grid_step`
      show_ticks?: boolean
      tick_format?: string // d3-format spec applied to fractions in [0, 1]
      color_scale?: ColorScale // value_range defaults to the extent of all color_values
      // ColorBar props for the color_values scale, shown below the triangle; null hides it
      color_bar?: Partial<ComponentProps<typeof ColorBar>> | null
      legend?: LegendConfig | null // series legend props; null hides it
      // Forces the legend on or off; unset shows it when there is more than one series
      show_legend?: boolean
      // Hover tooltip: a snippet of the point replaces the default content, false hides it
      tooltip?: TooltipProp<TernaryPointProps<Metadata>>
      // Called when a marker is clicked or activated by keyboard
      on_point_click?: (
        data: TernaryPointProps<Metadata> & { event: MouseEvent | KeyboardEvent },
      ) => void
      // Called when a marker is hovered or focused, with null once it is left
      on_point_hover?: (
        data:
          | (TernaryPointProps<Metadata> & { event: MouseEvent | FocusEvent | KeyboardEvent })
          | null,
      ) => void
      // Extra header buttons rendered next to the built-in fullscreen and controls toggles
      header_controls?: Snippet<[{ height: number; width: number; fullscreen: boolean }]>
      // Snippet rendered at the end of the settings pane
      controls_extra?: Snippet
    } = $props()

  let [width, height] = $state([0, 0])
  let wrapper: HTMLDivElement | undefined = $state()
  let svg_element: SVGSVGElement | null = $state(null)
  let colorbar_size = $state({ width: 0, height: 0 })

  // Hover state is indices only: the payload follows new data and closes once the point is gone
  type PointKey = { series_idx: number; point_idx: number }
  const point_key = ({ series_idx, point_idx }: PointKey) => ({ series_idx, point_idx })
  let hover_key = $state.raw<PointKey | null>(null)
  let hover_anchor = $state.raw({ x: 0, y: 0, at_pointer: false })
  let legend_hover_idx = $state<number | null>(null)
  // Legend choices are separate from immutable series data.
  const legend_vis = create_legend_visibility<TernarySeries<Metadata>>(
    () => series,
    () => hidden_series,
    (next) => (hidden_series = next),
  )
  let series: TernarySeries<Metadata>[] = $derived(legend_vis.resolve(series_in))
  const is_visible = (series_idx: number): boolean => series[series_idx]?.visible !== false

  const series_color = (series_idx: number): string =>
    series[series_idx]?.color ?? plot_color(series_idx)
  const series_label = (series_idx: number): string =>
    series[series_idx]?.label ?? `Series ${series_idx + 1}`
  // the label as text, for the accessible names and data export (it may be HTML, e.g. <sub>)
  const label_text = (series_idx: number): string =>
    series_text(series[series_idx]?.label, series_idx)

  // Every point of every series, validated and placed in the unit triangle. An invalid triple
  // fails the whole plot with a message in place of the chart rather than dropping data.
  interface PlacedPoint {
    series_idx: number
    point_idx: number
    fractions: Vec3
    xy: Vec2 // unit triangle coordinates
    color_value: number | null
    style: PointStyle
  }
  // `point_style` is one style for the series or one per point
  const style_at = (srs: TernarySeries<Metadata>, point_idx: number): PointStyle =>
    (Array.isArray(srs.point_style) ? srs.point_style[point_idx] : srs.point_style) ?? {}
  let placed = $derived.by(() => {
    try {
      const groups = series_in.map((srs, series_idx) => {
        // per series: stripping label markup per point dominated placing large series
        const series_name = series_text(srs.label, series_idx)
        return srs.points.map((triple, point_idx): PlacedPoint => {
          const fractions = ternary_fractions(triple, `${series_name} point ${point_idx + 1}`)
          return {
            series_idx,
            point_idx,
            fractions,
            xy: ternary_to_xy(fractions),
            // a NaN color value has no color: the series color, like null
            color_value: finite_or_null(srs.color_values?.[point_idx]),
            style: style_at(srs, point_idx),
          }
        })
      })
      return { groups, error: null }
    } catch (err) {
      return { groups: [] as PlacedPoint[][], error: to_error(err).message }
    }
  })
  const visible_points = $derived(
    placed.groups.flatMap((points, idx) => (is_visible(idx) ? points : [])),
  )
  // Contiguous groups let every hover, pin and keyboard step resolve in constant time.
  // Hidden and line-only series have empty ranges. A shortened group must never spill
  // into its neighbour when the data changes underneath an active point.
  const { rendered, offsets } = $derived.by(() => {
    const starts = [0]
    const groups = placed.groups.map((points, idx) => {
      const markers = is_visible(idx) && draws_points(idx) ? points : []
      starts.push(starts[idx] + markers.length)
      return markers
    })
    return {
      offsets: starts,
      rendered: starts.at(-1) === visible_points.length ? visible_points : groups.flat(),
    }
  })
  const marker_idx = (key: PointKey | null) => {
    if (!key) return -1
    const { series_idx, point_idx } = key
    const idx = offsets[series_idx] + point_idx
    return point_idx >= 0 && idx < offsets[series_idx + 1] ? idx : -1
  }

  // Only the bounds are needed; avoid allocating one array per colored point.
  const color_extent = $derived.by((): Vec2 => {
    let min = Infinity
    let max = -Infinity
    for (const { color_value } of visible_points) {
      if (color_value === null) continue
      if (color_value < min) min = color_value
      if (color_value > max) max = color_value
    }
    return [min, max]
  })
  let color_bar_visible = $derived(color_bar !== null && color_extent[0] <= color_extent[1])
  let color_ramp = $derived(resolve_color_scale(color_scale, color_extent))
  const point_color = (point: PlacedPoint): string =>
    point.color_value === null
      ? series_color(point.series_idx)
      : color_ramp.color_fn(point.color_value)

  let pad = $derived(filter_padding(padding, DEFAULT_PADDING))
  let inner_width = $derived(Math.max(0, width - pad.l - pad.r))
  let colorbar_space = $derived(color_bar_visible ? colorbar_size.height + COLOR_BAR_GAP : 0)
  let free_height = $derived(Math.max(0, height - pad.t - pad.b - colorbar_space))
  // On a phone the triangle takes the whole width, leaving the legend no corner beside it but
  // room below
  let legend_size = $state({ width: 0, height: 0 })
  let legend_visible = $derived(resolve_legend_visibility(show_legend, legend, series.length))
  let legend_room = $derived(free_height - inner_width * TRIANGLE_HEIGHT)
  let legend_below = $derived(
    legend_visible &&
      width > 0 &&
      width < 400 &&
      legend_room > 24 &&
      !has_explicit_position(legend?.style),
  )
  let inner_height = $derived(
    free_height - (legend_below ? Math.min(legend_size.height + 8, legend_room) : 0),
  )
  let layout = $derived(ternary_layout(inner_width, inner_height))
  // Corner pixels in the order of `labels`: right, top, left
  let corners = $derived(TRIANGLE_VERTICES.map((vertex) => layout.to_px(vertex)))
  let outline = $derived(corners.map(([px_x, px_y]) => `${px_x},${px_y}`).join(` `))
  let grid = $derived(show_grid || show_ticks ? ternary_grid_lines(grid_step) : [])
  const pixel = (point: PlacedPoint): Vec2 => layout.to_px(point.xy)
  // the markers sit inside the padded <g>; tooltip and legend are positioned in svg pixels
  const svg_pixel = (point: PlacedPoint): { x: number; y: number } => {
    const [px_x, px_y] = pixel(point)
    return { x: pad.l + px_x, y: pad.t + px_y }
  }
  const marker_anchor = (event: Event, point: PlacedPoint) => {
    const cursor = pointer_pos(event, svg_element)
    return { ...(cursor ?? svg_pixel(point)), at_pointer: Boolean(cursor) }
  }

  // Lines connect each visible series directly from its ordered point group.
  let line_paths = $derived(
    series.flatMap((srs, series_idx) => {
      if (!is_visible(series_idx) || !has_marker(srs, `line`, `points`)) return []
      const points = (placed.groups[series_idx] ?? []).map(pixel)
      if (points.length < 2) return []
      const line_style = srs.line_style ?? {}
      return [
        {
          d: line_path(
            points,
            line_curve_factory(line_style.curve ?? `linear`),
            (pt) => pt[0],
            (pt) => pt[1],
          ),
          series_idx,
          stroke: line_style.color ?? series_color(series_idx),
          stroke_width: line_style.width ?? 1.5,
          dash: line_style.dash,
        },
      ]
    }),
  )
  const draws_points = (series_idx: number): boolean =>
    has_marker(series[series_idx], `points`, `points`)

  const point_props = (point: PlacedPoint): TernaryPointProps<Metadata> => {
    const srs = series[point.series_idx]
    return {
      series_idx: point.series_idx,
      point_idx: point.point_idx,
      series_id: srs.id ?? point.series_idx,
      series_label: series_label(point.series_idx),
      amounts: srs.points[point.point_idx],
      fractions: point.fractions,
      color: point_color(point),
      color_value: point.color_value,
      metadata: Array.isArray(srs.metadata)
        ? (srs.metadata[point.point_idx] as Metadata | undefined)
        : (srs.metadata as Metadata | undefined),
    }
  }
  // A click can target a different point than the hover. Freeze its own anchor.
  const pin = new TooltipPin<PointKey & { anchor: typeof hover_anchor }, PointKey>({
    key: ({ series_idx, point_idx }) => roving_key(series_idx, point_idx),
    enabled: () => tooltip !== false && !on_point_click,
  })
  const hover_idx = $derived(marker_idx(hover_key))
  const pinned_idx = $derived(marker_idx(pin.value))
  const tip_idx = $derived(pin.value ? pinned_idx : hover_idx)
  const tip_info = $derived(tip_idx < 0 ? null : point_props(rendered[tip_idx]))
  clear_stale_hover(() => hover_key && hover_idx < 0, clear_hover)
  clear_stale_hover(() => pin.value && pinned_idx < 0, pin.unpin)
  const accessible_label = (point: PlacedPoint): string =>
    `${label_text(point.series_idx)}: ${labels
      .map((label, idx) => `${label} = ${format_value(point.fractions[idx], tick_format)}`)
      .join(`, `)}`

  // Marker style as drawn, shared by the SVG and canvas paths so they can't drift
  const marker_style = (point: PlacedPoint) => ({
    radius: 4,
    ...point.style,
    fill: point.style.fill ?? point_color(point),
  })
  // Highlight rings animate, so those markers stay SVG nodes in canvas mode
  const needs_svg = ({ style }: PlacedPoint): boolean =>
    Boolean(style.is_highlighted && style.highlight_effect)
  // Past CANVAS_MARKER_THRESHOLD markers paint on one canvas like ScatterPlot's. Null when
  // markers stay SVG: below the threshold or a paint canvas can't parse (e.g. a CSS variable).
  // Hover and click resolve the nearest marker through `hits`, not per-point DOM targets.
  // Markers are undimmed here: a legend hover re-dims them in canvas_markers, keeping the
  // layer and its spatial index.
  type HitItem = { cx: number; cy: number; idx: number }
  const canvas_layer = $derived.by(
    (): {
      markers: MarkerBatch
      series_idxs: number[]
      highlighted: [number, PlacedPoint][]
      hits: SpatialIndex<HitItem>
    } | null => {
      if (rendered.length <= CANVAS_MARKER_THRESHOLD) return null
      const markers = create_marker_batch(rendered.length)
      const series_idxs: number[] = []
      const highlighted: [number, PlacedPoint][] = []
      const items: HitItem[] = []
      let max_radius = 0
      for (const [idx, point] of rendered.entries()) {
        const style = marker_style(point)
        const stroke = style.stroke ?? `transparent`
        if (!canvas_safe_color(style.fill) || !canvas_safe_color(stroke)) return null
        const { x: cx, y: cy } = svg_pixel(point)
        items.push({ cx, cy, idx })
        max_radius = Math.max(max_radius, style.radius)
        if (needs_svg(point)) {
          highlighted.push([idx, point])
          continue
        }
        series_idxs.push(point.series_idx)
        // ScatterPoint's SVG defaults
        push_marker(markers, cx, cy, 1, {
          radius: style.radius,
          symbol_type: style.symbol_type,
          symbol_size: style.symbol_size ?? undefined,
          fill: style.fill,
          fill_opacity: style.fill_opacity ?? 1,
          stroke,
          stroke_width: style.stroke_width ?? 1,
          stroke_opacity: style.stroke_opacity ?? 1,
        })
      }
      // the same reach as an SVG marker's hit target
      return {
        markers,
        series_idxs,
        highlighted,
        hits: build_spatial_index(items, max_radius + HIT_PADDING),
      }
    },
  )
  const canvas_markers = $derived.by(() => {
    if (!canvas_layer) return create_marker_batch(0)
    const { markers, series_idxs } = canvas_layer
    if (legend_hover_idx === null) return markers
    const opacity = markers.opacity.map((value, idx) =>
      idx < markers.length && is_dimmed(series_idxs[idx]) ? 0.25 : value,
    )
    return { ...markers, opacity }
  })
  // In canvas mode only highlighted, hovered and pinned markers need SVG nodes.
  const svg_points = $derived.by(() => {
    if (!canvas_layer) return [...rendered.entries()]
    const { highlighted } = canvas_layer
    const lit_idxs = new Set([hover_idx, pinned_idx])
    const extra = [...lit_idxs]
      .filter((idx) => idx >= 0 && !needs_svg(rendered[idx]))
      .map((idx): [number, PlacedPoint] => [idx, rendered[idx]])
    return extra.length ? [...highlighted, ...extra] : highlighted
  })

  const marker_canvas = create_marker_canvas(() => ({
    markers: canvas_markers,
    width,
    height,
  }))

  const point_from_event = (event: Event): PlacedPoint | null => {
    const svg_idx = closest_data_idx(event, `data-ternary-idx`, svg_element)
    if (svg_idx !== null) return rendered[svg_idx] ?? null
    const pointer = canvas_layer && pointer_pos(event, svg_element)
    if (!canvas_layer || !pointer) return null
    return rendered[query_nearest(canvas_layer.hits, pointer)?.idx ?? -1] ?? null
  }

  // Hover follows the cursor; keyboard focus (no cursor) anchors at the marker. Same
  // point as before only moves the anchor, the callback does not re-fire.
  function handle_hover(
    event: MouseEvent | FocusEvent | KeyboardEvent,
    point = point_from_event(event),
  ) {
    if (!point) return clear_hover()
    hovered = true
    hover_anchor = marker_anchor(event, point)
    if (hover_idx >= 0 && rendered[hover_idx] === point) return
    hover_key = point_key(point)
    on_point_hover?.({ ...point_props(point), event })
  }

  function clear_hover() {
    if (!hover_key) return
    hover_key = null
    hovered = false
    on_point_hover?.(null)
  }

  function handle_click(event: MouseEvent | KeyboardEvent, point = point_from_event(event)) {
    if (point) on_point_click?.({ ...point_props(point), event })
    pin.toggle(point && { ...point_key(point), anchor: marker_anchor(event, point) })
  }

  const roving = create_roving_focus({ container: () => svg_element, items: () => svg_points })

  function handle_keydown(event: KeyboardEvent) {
    if (event.key === `Escape` && pin.unpin()) return event.preventDefault()
    if (roving.handle_keydown(event) || !is_activation_key(event)) return
    event.preventDefault()
    handle_click(event)
  }

  // Canvas markers have no node to focus, so in canvas mode the svg is one tab stop and the
  // arrows walk `rendered` like ScatterPlot's cursor: its point becomes the hovered one and is
  // announced. Apart from hover_key, so the pointer sweeping over markers announces nothing.
  let kbd_key = $state.raw<PointKey | null>(null)
  const kbd_idx = $derived(marker_idx(kbd_key))
  const live_message = $derived(kbd_idx < 0 ? `` : accessible_label(rendered[kbd_idx]))
  function handle_canvas_keydown(event: KeyboardEvent) {
    if (event.target !== svg_element || event.defaultPrevented || is_modifier_chord(event))
      return
    if (event.key === `Escape` && pin.unpin()) return event.preventDefault()
    if (event.key === `Escape` && kbd_key) {
      kbd_key = null
      clear_hover()
    } else if (kbd_idx >= 0 && is_activation_key(event)) handle_click(event, rendered[kbd_idx])
    else {
      const next = step_point_cursor(event.key, kbd_idx < 0 ? null : kbd_idx, rendered.length)
      if (next === null) return
      kbd_key = point_key(rendered[next])
      handle_hover(event, rendered[next])
    }
    event.preventDefault()
  }

  // Legend: one entry per series, toggling hides the series
  let legend_data = $derived(
    build_legend_items(series, (srs, series_idx) => ({
      symbol_type: style_at(srs, 0).symbol_type ?? `Circle`,
      symbol_color: series_color(series_idx),
      line_color: has_marker(srs, `line`, `points`)
        ? (srs.line_style?.color ?? series_color(series_idx))
        : undefined,
      line_dash: srs.line_style?.dash,
    })),
  )
  const is_dimmed = (series_idx: number): boolean =>
    legend_hover_idx !== null && legend_hover_idx !== series_idx

  // <text> placement per edge (tick labels below the bottom edge, beside the slanted ones) and
  // per corner (component labels: right, top, left); dx/dy nudge them clear of the triangle
  const tick_text_attrs = [
    { 'text-anchor': `middle`, 'dominant-baseline': `hanging` },
    { 'text-anchor': `start`, 'dominant-baseline': `middle` },
    { 'text-anchor': `end`, 'dominant-baseline': `middle` },
  ] as const
  const corner_text_attrs = [
    { dx: 8, 'text-anchor': `start`, 'dominant-baseline': `middle` },
    { dy: -10, 'text-anchor': `middle`, 'dominant-baseline': `auto` },
    { dx: -8, 'text-anchor': `end`, 'dominant-baseline': `middle` },
  ] as const
  // Tick and corner labels sit outside the triangle, in the plot box's free corners where the
  // inset legend goes, so it keeps clear of them like of the points. Boxes are estimated at the
  // default font sizes; share of each box left of / above its text anchor:
  const anchor_share = { start: 0, middle: 0.5, end: 1 } as const
  const baseline_share = { hanging: 0, middle: 0.5, auto: 0.8 } as const
  const text_box = (
    text: string,
    [anchor_x, anchor_y]: Vec2,
    attrs: (typeof tick_text_attrs)[number] | (typeof corner_text_attrs)[number],
    font_size: number,
    font_weight = DEFAULT_FONT_SPEC.font_weight,
  ): Rect => {
    const box_width = measure_text_line(text, {
      ...DEFAULT_FONT_SPEC,
      font_size,
      font_weight,
    }).width
    const box_height = font_size * 1.2
    return {
      x: pad.l + anchor_x - anchor_share[attrs[`text-anchor`]] * box_width,
      y: pad.t + anchor_y - baseline_share[attrs[`dominant-baseline`]] * box_height,
      width: box_width,
      height: box_height,
    }
  }
  // a tick's label sits 9px out from the frame along `outward` (unit space, pixels grow down)
  const tick_label_xy = (line: (typeof grid)[number]): Vec2 => {
    const [tick_x, tick_y] = layout.to_px(line.from)
    return [tick_x + 9 * line.outward[0], tick_y - 9 * line.outward[1]]
  }
  // Every nth tick is labelled, as many as fit side by side along the bottom edge
  let tick_labels = $derived.by(() => {
    if (!show_ticks) return []
    const ticks = grid.map((line) => ({ line, text: format_value(line.value, tick_format) }))
    const font = { ...DEFAULT_FONT_SPEC, font_size: 10 }
    const widest = Math.max(0, ...ticks.map(({ text }) => measure_text_line(text, font).width))
    const stride = Math.ceil((widest + 3) / (layout.scale * grid_step))
    return ticks.filter(({ line }) => Math.round(line.value / grid_step) % stride === 0)
  })
  let label_boxes = $derived([
    ...tick_labels.map(({ line, text }) =>
      text_box(text, tick_label_xy(line), tick_text_attrs[line.component], 10),
    ),
    ...labels.map((label, idx) => {
      const attrs = corner_text_attrs[idx]
      const [corner_x, corner_y] = corners[idx]
      const anchor: Vec2 = [
        corner_x + (`dx` in attrs ? attrs.dx : 0),
        corner_y + (`dy` in attrs ? attrs.dy : 0),
      ]
      return text_box(label, anchor, attrs, 13, `600`)
    }),
  ])

  const export_sources = {
    ...figure_sources(() => svg_element),
    ...table_sources(() => ({
      header: [`series`, ...labels, `color_value`],
      rows: visible_points.map((point) => [
        label_text(point.series_idx),
        ...point.fractions,
        point.color_value,
      ]),
    })),
  }
</script>

<ChartShell
  empty={!series_in.some((srs) => srs.points.length)}
  chart_class="ternary"
  css_prefix="ternary"
  bind:wrapper
  bind:width
  bind:height
  bind:fullscreen
  {show_controls}
  {controls_toggle_props}
  {header_controls}
  {export_sources}
  export_filename={filename_slug(`ternary`, ...labels)}
  {children}
  {live_message}
  {...rest}>
  {#snippet controls(toggle_props, show_controls)}
    <TernaryControls
      {toggle_props}
      pane_props={controls_pane_props}
      {show_controls}
      bind:controls_open
      bind:grid_step
      bind:show_grid
      bind:show_ticks>
      {@render controls_extra?.()}
    </TernaryControls>
  {/snippet}

  {#snippet body()}
    <ViewerError message={placed.error} />
    <!-- Pointer picking reaches canvas markers here; keys go through the roving points group,
    or in canvas mode a cursor on the svg itself -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex -->
    <svg
      bind:this={svg_element}
      role="application"
      aria-label={rest[`aria-label`] ?? `Ternary plot of ${labels.join(`, `)}`}
      tabindex={canvas_layer ? 0 : undefined}
      onkeydown={canvas_layer ? handle_canvas_keydown : undefined}
      onmousemove={handle_hover}
      onmouseleave={clear_hover}
      onclick={handle_click}
      style:cursor={canvas_layer && on_point_click && hover_idx >= 0 ? `pointer` : undefined}>
      <g transform="translate({pad.l}, {pad.t})">
        <polygon class="frame" points={outline} />
        {#if show_grid}
          <g class="grid">
            {#each grid as line (`${line.component}-${line.value}`)}
              {const [coord_x_1, coord_y_1] = $derived(layout.to_px(line.from))}
              {const [coord_x_2, coord_y_2] = $derived(layout.to_px(line.to))}
              <line x1={coord_x_1} y1={coord_y_1} x2={coord_x_2} y2={coord_y_2} />
            {/each}
          </g>
        {/if}
        {#if show_ticks}
          <g class="ticks">
            {#each grid as line (`${line.component}-${line.value}`)}
              {const [tick_x, tick_y] = $derived(layout.to_px(line.from))}
              <!-- `outward` points away from the triangle in unit space, pixels grow down -->
              {const [out_x, out_y] = $derived([line.outward[0], -line.outward[1]])}
              <line x1={tick_x} y1={tick_y} x2={tick_x + 5 * out_x} y2={tick_y + 5 * out_y} />
            {/each}
            {#each tick_labels as { line, text } (`${line.component}-${line.value}`)}
              {const [label_x, label_y] = $derived(tick_label_xy(line))}
              <text x={label_x} y={label_y} {...tick_text_attrs[line.component]}>{text}</text>
            {/each}
          </g>
        {/if}
        <g class="corner-labels">
          {#each labels as label, idx (idx)}
            {const [corner_x, corner_y] = $derived(corners[idx])}
            <text x={corner_x} y={corner_y} {...corner_text_attrs[idx]}>{label}</text>
          {/each}
        </g>

        <g class="lines" fill="none">
          {#each line_paths as path (path.series_idx)}
            <path
              d={path.d}
              stroke={path.stroke}
              stroke-width={path.stroke_width}
              stroke-dasharray={path.dash}
              style:opacity={is_dimmed(path.series_idx) ? 0.25 : 1} />
          {/each}
        </g>

        {#if canvas_layer}
          <!-- Below the SVG overlay markers; pointer events stay on the parent SVG -->
          <foreignObject
            x={-pad.l}
            y={-pad.t}
            {width}
            {height}
            pointer-events="none"
            {@attach marker_canvas.attach}></foreignObject>
        {/if}

        <!-- One delegated handler set for every marker: targets resolve via their
        data-ternary-idx attribute (index into `rendered`), canvas markers via `hits` -->
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <g
          class="points"
          role="group"
          onfocusin={(event) => {
            roving.focusin(event)
            handle_hover(event)
          }}
          onfocusout={(event) => focus_left(event, svg_element) && clear_hover()}
          onkeydown={handle_keydown}>
          {#each svg_points as [flat_idx, point] (`${point.series_idx}-${point.point_idx}`)}
            {const [px_x, px_y] = $derived(pixel(point))}
            {const key = $derived(roving_key(point.series_idx, point.point_idx))}
            <ScatterPoint
              x={px_x}
              y={px_y}
              style={{
                ...marker_style(point),
                cursor: on_point_click ? `pointer` : undefined,
              }}
              is_hovered={flat_idx === hover_idx || flat_idx === pinned_idx}
              is_dimmed={is_dimmed(point.series_idx)}
              hit_padding={HIT_PADDING}
              data-ternary-idx={flat_idx}
              role={on_point_click ? `button` : `img`}
              tabindex={roving.tabindex(key)}
              data-roving-key={key}
              aria-label={accessible_label(point)} />
          {/each}
        </g>
      </g>
    </svg>

    {#if tip_info && tooltip !== false}
      {const { at_pointer, ...pos } = $derived(pin.value?.anchor ?? hover_anchor)}
      <PlotTooltip
        {...pos}
        offset={{ x: 10, y: 5 }}
        avoid_cursor={at_pointer}
        constrain_to={{ width, height }}
        fallback_size={{ width: 140, height: 60 }}
        bg_color={tip_info.color}
        pinned={pin.value !== null}>
        {#if tooltip}
          {@render tooltip(tip_info)}
        {:else}
          <strong>{@html sanitize_label(tip_info.series_label)}</strong>
          {#each labels as label, idx (idx)}
            <br /><TooltipValue
              {label}
              value={format_value(tip_info.fractions[idx], tick_format)} />
          {/each}
          {#if tip_info.color_value !== null}
            <br /><TooltipValue
              label={color_bar?.title ?? `value`}
              value={format_value_or_num(tip_info.color_value, color_bar?.tick_format)} />
          {/if}
          <TooltipMetadata metadata={tip_info.metadata} />
        {/if}
      </PlotTooltip>
    {/if}

    {#if legend_visible}
      <InsetLegend
        {legend}
        measured={width > 0 && height > 0}
        plot_bounds={
          legend_below
            ? { x: 8, y: corners[0][1] + pad.t, width: width - 16, height: pad.b }
            : { x: pad.l, y: pad.t, width: inner_width, height: inner_height }
        }
        below={legend_below ? legend_room : undefined}
        bind:size={legend_size}
        obstacles={[...visible_points.map(svg_pixel), ...label_boxes]}
        bind:hover_idx={legend_hover_idx}
        series_data={legend_data}
        on_toggle={legend_vis.on_toggle}
        on_double_click={legend_vis.on_double_click} />
    {/if}

    {#if color_bar_visible && color_bar}
      <ColorBar
        color_scale={color_ramp.color_scale}
        {...color_bar}
        style="position: absolute; bottom: {COLOR_BAR_GAP}px; left: 50%; transform: translateX(-50%); width: var(--ternary-colorbar-width, 40%); min-width: 120px; pointer-events: auto; {color_bar.style ??
        ``}"
        {@attach observe_size((size) => (colorbar_size = size))} />
    {/if}
  {/snippet}
</ChartShell>

<style>
  svg {
    width: var(--ternary-svg-width, 100%);
    height: var(--ternary-svg-height, 100%);
    overflow: var(--ternary-svg-overflow, visible);
    fill: var(--text-color, currentColor);
    font-size: var(--ternary-font-size, 11px);
  }
  /* focusable in canvas mode: no ring on click, keyboard focus keeps it */
  svg:not(:focus-visible) {
    outline: none;
  }
  .frame,
  .ticks line {
    stroke: var(--ternary-frame-color, var(--text-color, currentColor));
  }
  .frame {
    fill: var(--ternary-fill, none);
    stroke-width: var(--ternary-frame-width, 1);
  }
  .grid line {
    stroke: var(--ternary-grid-color, rgba(128, 128, 128, 0.35));
    stroke-width: var(--ternary-grid-width, 0.6);
    stroke-dasharray: var(--ternary-grid-dash, none);
  }
  .ticks text {
    font-size: var(--ternary-tick-font-size, 10px);
    fill: var(--ternary-tick-color, inherit);
  }
  .corner-labels text {
    font-size: var(--ternary-label-font-size, 13px);
    font-weight: var(--ternary-label-font-weight, 600);
  }
  .lines path {
    transition: opacity 0.15s ease;
  }
  .points :global([data-ternary-idx]:focus) {
    outline: none;
  }
  .points :global([data-ternary-idx]:focus > .marker) {
    stroke: var(--ternary-focus-stroke, var(--accent-color, #1976d2));
    stroke-width: 1.5px;
    stroke-opacity: 1;
    vector-effect: non-scaling-stroke;
  }
</style>
