<script lang="ts">
  // Marginal-distribution strips on any side of a 2D plot. Must be a direct child of the host
  // <svg> (outside the plot clip group); each strip self-clips. Math in core/marginals.ts.
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { partition_point, type Vec2 } from '#lib/math.ts'
  import type { Rect, Sides } from '#lib/plot/core/layout.ts'
  import {
    type MarginalAxes,
    type MarginalAxisBinding,
    type MarginalCurve,
    type MarginalHover,
    type MarginalRenderContext,
    type MarginalSeriesCurve,
    type MarginalSeriesInput,
    type MarginalSide,
    type ResolvedMarginalConfig,
    type ResolvedMarginals,
    type ScaleFn,
    MARGINAL_SIDES,
    compute_marginal_curve,
    curves_max,
    default_axis_for_side,
    default_marginal_label,
    create_marginal_hit_test,
    marginal_strip_rect,
    marginal_value_format,
    marginal_value_scale,
  } from '#lib/plot/core/marginals.ts'
  import { create_scale } from '#lib/plot/core/scales.ts'
  import { range_bounds } from '#lib/plot/core/interactions.ts'
  import { line_curve_factory } from '#lib/plot/core/curves.ts'
  import PlotTooltip from '#lib/plot/core/components/PlotTooltip.svelte'
  import { TooltipValue } from '#lib/tooltip/index.ts'
  import { format_value } from '#lib/labels.ts'
  import { DEFAULT_FONT_SPEC, measure_text_line } from '#lib/plot/core/text-metrics.ts'
  import { ticks as d3_ticks } from 'd3-array'
  import { line } from 'd3-shape'
  import { portal } from 'svelte-widgets/attachments'

  let {
    marginals,
    series,
    width,
    height,
    pad,
    outer_pad,
    has_axis,
    axes,
    title_points,
    id: identifier,
  }: {
    marginals: ResolvedMarginals
    series: MarginalSeriesInput[]
    width: number
    height: number
    pad: Required<Sides>
    outer_pad: Required<Sides> // space occupied by outside legends/colorbars
    has_axis: Record<MarginalSide, boolean>
    axes: MarginalAxes
    // Host axis title centers: strip titles line up with the x and y titles
    title_points: Record<`x` | `y`, { x: number; y: number }>
    id: string // unique per host plot; used to scope each strip's clipPath
  } = $props()

  // The marginal datum under the pointer (set by the hit-rects, drives the tooltip below)
  let hovered = $state<MarginalHover | null>(null)

  // Map a pointer event on a strip hit-rect to a MarginalHover via create_marginal_hit_test. The
  // svg has no scaling viewBox, so wrapper px = svg user-space px = the coords PlotTooltip expects.
  const on_marginal_move = (
    event: PointerEvent,
    hit_test: (pixel_x: number, pixel_y: number) => MarginalHover | null,
  ): MarginalHover | null => {
    const svg = (event.currentTarget as Element).closest(`svg`)
    if (!svg) return null
    const box = svg.getBoundingClientRect()
    return hit_test(event.clientX - box.left, event.clientY - box.top)
  }

  // Keep strip pointer/mouse events off the host plot's own handlers (hover, pan, zoom)
  const stop = (event: Event) => event.stopPropagation()

  // A strip shows a hover tooltip unless opted out via tooltip:false or drawn by a custom snippet
  const is_hoverable = (config: ResolvedMarginalConfig) =>
    config.tooltip !== false && !config.snippet

  // An <svg> can't host an HTML tooltip, so portal it next to the <svg> (in wrapper px,
  // above the legend/colorbar), like each host plot's own PlotTooltip
  const portal_to_wrapper = (node: HTMLElement) =>
    portal(node.closest(`svg`)?.parentElement)(node)

  // Tooltip content, recomputed only when `hovered` changes: `head_label`/`head_value` form the
  // position row, `value` the count/density/CDF row (null for rug). `config.tooltip` overrides.
  const tip = $derived.by(() => {
    if (!hovered) return null
    const { kind, config, color, format, pos, pos0, pos1, pos_label } = hovered
    const { value, label, axis_title } = hovered
    const bg_color = color.trim().toLowerCase() === `currentcolor` ? null : color
    const pos_fmt = format || `.3~g`
    const head_label = axis_title?.trim() || (kind === `bars` ? `range` : `pos`)
    const head_value =
      kind === `bars`
        ? `${format_value(pos0 ?? pos, pos_fmt)}–${format_value(pos1 ?? pos, pos_fmt)}`
        : (pos_label ?? format_value(pos, pos_fmt))
    const value_row =
      kind === `rug`
        ? null
        : {
            label: default_marginal_label(config),
            value: format_value(value ?? 0, marginal_value_format(config)),
          }
    return {
      bg_color,
      snippet: config.tooltip,
      label,
      head_label,
      head_value,
      unit: axes[config.axis ?? default_axis_for_side(hovered.side)].unit,
      value: value_row,
    }
  })

  type LinePt = { pos: number; value: number }
  type CurveRender = ReturnType<typeof build_curve_render>
  type ValueAxisRender = {
    spine: { x1: number; y1: number; x2: number; y2: number }
    marks: { x1: number; y1: number; x2: number; y2: number }[]
    ticks: { x: number; y: number; text: string }[]
    anchor: string // text-anchor shared by all tick labels
    baseline: string // dominant-baseline shared by all tick labels
    title: { x: number; y: number; text: string; transform?: string }
  }

  // Values a series contributes for a given side (x for top/bottom, y for left/right)
  const series_values = (
    srs: MarginalSeriesInput,
    is_x: boolean,
  ): { positions: ArrayLike<number>; weights: ArrayLike<number> | undefined } => ({
    positions: (is_x ? srs.x : srs.y) ?? [],
    weights: srs.weight,
  })

  // Values by ascending position, with gaps as NaN, last in `positions`
  const sort_values = ({ positions, weights }: ReturnType<typeof series_values>) => {
    const numbers = (values: ArrayLike<number>) =>
      Float64Array.from(values, (val) => (Number.isFinite(val) ? val : NaN))
    const unsorted = numbers(positions)
    if (!weights) return { positions: unsorted.toSorted() }
    const order = [...unsorted.keys()]
      .filter((idx) => !Number.isNaN(unsorted[idx]))
      .toSorted((left, right) => unsorted[left] - unsorted[right])
    const unsorted_weights = numbers(weights)
    return {
      positions: Float64Array.from(order, (idx) => unsorted[idx]),
      weights: Float64Array.from(order, (idx) => unsorted_weights[idx] ?? NaN),
    }
  }

  // Flatten several series into one positions/weights pair (for `reduce` and merged per_series=false)
  const merge_values = (
    list: MarginalSeriesInput[],
    is_x: boolean,
  ): { positions: number[]; weights: number[] | undefined } => {
    const positions: number[] = []
    const has_weight = list.some(
      (srs) => srs.weight && series_values(srs, is_x).positions.length,
    )
    const weights: number[] | undefined = has_weight ? [] : undefined
    for (const srs of list) {
      const { positions: pos, weights: wts } = series_values(srs, is_x)
      for (let idx = 0; idx < pos.length; idx++) {
        positions.push(pos[idx])
        weights?.push(wts ? wts[idx] : 1)
      }
    }
    return { positions, weights }
  }

  // Build the SVG primitives for one curve given the side's scales
  const build_curve_render = (curve: MarginalSeriesCurve, ctx: MarginalRenderContext) => {
    const { side, positional_scale: pos_scale, value_scale: val_scale, baseline, config } = ctx
    const is_x = side === `top` || side === `bottom`
    const color = config.color ?? curve.color
    const fill = config.fill ?? color
    const fill_opacity = config.fill_opacity ?? 0.6
    const stroke = config.stroke ?? color
    const { stroke_width, opacity } = config
    const data = curve.curve
    const base = {
      kind: data.kind,
      fill,
      fill_opacity,
      stroke,
      stroke_width,
      opacity,
      bars: [] as Rect[],
      area_path: ``,
      line_path: ``,
    }

    if (data.kind === `bars`) {
      base.stroke = config.stroke ?? `none` // histogram bars are fill-only unless a stroke is set
      base.bars = data.bins
        .filter((item) => item.value > 0)
        .map((item) => {
          // bar spans [pos0, pos1] on the positional axis and [baseline, value] on the value axis
          const pos_min = Math.min(pos_scale(item.pos0), pos_scale(item.pos1))
          const pos_len = Math.abs(pos_scale(item.pos1) - pos_scale(item.pos0))
          const value_px = val_scale(item.value)
          const val_min = Math.min(value_px, baseline)
          const val_len = Math.abs(baseline - value_px)
          return is_x
            ? { x: pos_min, y: val_min, width: pos_len, height: val_len }
            : { x: val_min, y: pos_min, width: val_len, height: pos_len }
        })
        // all four must be finite or custom bins emit width="Infinity" (invalid SVG); mirrors
        // create_marginal_hit_test's bar filter
        .filter((bar) => [bar.x, bar.y, bar.width, bar.height].every(isFinite))
      return base
    }

    if (data.kind === `line`) {
      const raw_pts = data.points.filter(
        (point) => isFinite(point.pos) && isFinite(point.value),
      )
      if (raw_pts.length < 2) return base
      // area fills (kde/cdf) read better lighter than histogram bars
      base.fill_opacity = config.fill_opacity ?? 0.5
      // Always interpolate along position. Swap the rendered axes on vertical strips
      // so midpoint steps and asymmetric steps have the same meaning on every side.
      const curve_fn = line_curve_factory(config.curve)
      const pixel_x = (point: LinePt) => pos_scale(point.pos)
      const pixel_y = (point: LinePt) => val_scale(point.value)
      // drop points whose scaled pixels are non-finite (degenerate/log scales) so the path stays
      // valid — mirrors create_marginal_hit_test, which also skips non-finite scaled coords
      const pts = raw_pts.filter(
        (point) => isFinite(pixel_x(point)) && isFinite(pixel_y(point)),
      )
      if (pts.length < 2) return base
      base.line_path =
        line<LinePt>().x(pixel_x).y(pixel_y).curve(curve_fn).digits(6)(pts) ?? ``
      // The fill shares the line's curved edge. Its return edge is straight, so
      // avoid interpolating the curve twice and tracing a baseline vertex per sample.
      const first = pos_scale(pts[0].pos)
      const last = pos_scale(pts[pts.length - 1].pos)
      base.area_path = `${base.line_path}L${last},${baseline}L${first},${baseline}Z`
      return base
    }

    // Build all rug ticks as one disjoint path instead of one DOM line per datum.
    const rug_len = Math.min(config.size, 10)
    const dir = side === `top` || side === `left` ? -1 : 1
    const tick_end = baseline + dir * rug_len
    // one segment per quarter pixel: ticks share a stroke, so overlapping ones never darkened
    const drawn_slots = new Set<number>()
    for (const position of data.positions) {
      const pixel_x = pos_scale(position)
      const slot = Math.round(pixel_x * 4)
      if (!isFinite(pixel_x) || drawn_slots.has(slot)) continue
      drawn_slots.add(slot)
      base.line_path += is_x
        ? `M${pixel_x} ${baseline}L${pixel_x} ${tick_end}`
        : `M${baseline} ${pixel_x}L${tick_end} ${pixel_x}`
    }
    return base
  }

  // .marginal-axis text at 0.65em of the default 16px
  const TICK_FONT = { ...DEFAULT_FONT_SPEC, font_size: 10.4 }
  // The strip's value axis (spine, ticks, title) mirroring the host's axes: tick marks and label
  // offsets as in PlotAxis, titles centered on the host's titles. x-strips read as a y-axis
  // (spine on the left edge, rotated title), y-strips as an x-axis (spine on the bottom edge, on
  // the host's x baseline).
  const build_value_axis = (
    is_x: boolean,
    rect: Rect,
    val_scale: ScaleFn,
    domain: Vec2,
    config: ResolvedMarginalConfig,
  ): ValueAxisRender => {
    const fmt = marginal_value_format(config)
    const title = default_marginal_label(config)
    const [vector_0, vector_1] = [val_scale(domain[0]), val_scale(domain[1])] // spine ends in px
    const mark = 5 // tick mark length, as PlotAxis
    // value px + label per tick, minus non-finite ones and the baseline tick, which would
    // overlap the host plot's adjacent axis tick
    const tick_px = d3_ticks(domain[0], domain[1], 3)
      .map((value) => ({ vpx: val_scale(value), text: format_value(value, fmt) }))
      .filter(({ vpx }) => isFinite(vpx) && Math.abs(vpx - vector_0) > 1)
    if (is_x) {
      // labels left of the spine (anchor end); the title on the host's y title unless labels
      // wider than the host's push it out (4px past them, half its 12px line), never off the svg
      const label_w = Math.max(
        0,
        ...tick_px.map(({ text }) => measure_text_line(text, TICK_FONT).width),
      )
      const title_x = Math.max(6, Math.min(title_points.y.x, rect.x - 8 - label_w - 10))
      const title_y = rect.y + rect.height / 2
      return {
        spine: { x1: rect.x, y1: vector_0, x2: rect.x, y2: vector_1 },
        marks: tick_px.map(({ vpx }) => ({ x1: rect.x - mark, y1: vpx, x2: rect.x, y2: vpx })),
        ticks: tick_px.map(({ vpx, text }) => ({ x: rect.x - 8, y: vpx, text })),
        anchor: `end`,
        baseline: `central`,
        title: {
          x: title_x,
          y: title_y,
          text: title,
          transform: `rotate(-90, ${title_x}, ${title_y})`,
        },
      }
    }
    const axis_y = rect.y + rect.height
    return {
      spine: { x1: vector_0, y1: axis_y, x2: vector_1, y2: axis_y },
      marks: tick_px.map(({ vpx }) => ({ x1: vpx, y1: axis_y, x2: vpx, y2: axis_y + mark })),
      ticks: tick_px.map(({ vpx, text }) => ({ x: vpx, y: axis_y + 12, text })),
      anchor: `middle`,
      baseline: `hanging`,
      title: { x: rect.x + rect.width / 2, y: title_points.x.y, text: title },
    }
  }

  // Keep numeric axis inputs separate from pixel scales: host axes objects can be
  // replaced on resize while their data domains remain unchanged.
  const data_axis = (axis: MarginalAxisBinding) => {
    const source = $derived(axes[axis])
    const lower = $derived(source.range[0])
    const upper = $derived(source.range[1])
    const scale_type = $derived(source.scale_type ?? `linear`)
    return {
      get range(): Vec2 {
        return [lower, upper]
      },
      get scale_type() {
        return scale_type
      },
    }
  }
  const data_axes = {
    x: data_axis(`x`),
    x2: data_axis(`x2`),
    y: data_axis(`y`),
    y2: data_axis(`y2`),
  }

  // Each side's series and the values behind its curves (none with `reduce` or `data`), apart from
  // the range, which changes on every pan frame. A KDE or CDF gets them sorted, so a frame slices
  // out the shown range instead of filtering and sorting every point again
  const side_values = $derived.by(() => {
    const visible = series.filter((srs) => srs.visible ?? true)
    return MARGINAL_SIDES.flatMap((side) => {
      const config = marginals[side]
      if (!config) return []
      const is_x = side === `top` || side === `bottom`
      const axis = config.axis ?? default_axis_for_side(side)
      // Only summarize series that render on the axis this side binds to (a top/x1 marginal
      // ignores x2 series; a right/y1 marginal ignores y2 series)
      const axis_series = visible.filter((srs) =>
        is_x ? (srs.x_axis ?? `x`) === axis : (srs.y_axis ?? `y`) === axis,
      )
      // One combined curve (for reduce / data / merged), colored once
      const merged = {
        series_idx: -1,
        color: config.color ?? axis_series[0]?.color ?? `currentColor`,
      }
      const with_sorted = (values: ReturnType<typeof series_values>) => ({
        ...values,
        sorted:
          config.type === `kde` || config.type === `cdf` ? sort_values(values) : undefined,
      })
      const values =
        config.reduce || config.data
          ? []
          : config.per_series
            ? axis_series.map((srs, series_idx) => ({
                entry: { series_idx, color: srs.color, label: srs.label },
                ...with_sorted(series_values(srs, is_x)),
              }))
            : [{ entry: merged, ...with_sorted(merge_values(axis_series, is_x)) }]
      return [{ side, config, is_x, axis, axis_series, merged, values }]
    })
  })

  const side_data = $derived(
    side_values.map(({ side, config, is_x, axis, axis_series, merged, values }) => {
      const { range: positional_range, scale_type } = data_axes[axis]
      const ctx_base = { config, side, positional_range, scale_type }
      const compute = (
        pos: ArrayLike<number>,
        wts: ArrayLike<number> | undefined,
      ): MarginalCurve =>
        compute_marginal_curve(pos, wts, config, positional_range, scale_type)
      const [lower, upper] = range_bounds(positional_range)
      const in_view = ({ positions, weights }: ReturnType<typeof sort_values>) => {
        const start = partition_point(positions, (val) => val < lower)
        const end = partition_point(positions, (val) => val <= upper)
        return compute(positions.subarray(start, end), weights?.subarray(start, end))
      }

      // Resolve which curves to draw (precedence: reduce > data > per-series > merged)
      let curves: MarginalSeriesCurve[]
      if (config.reduce) {
        const { positions, weights } = merge_values(axis_series, is_x)
        curves = [{ ...merged, curve: config.reduce(positions, weights, ctx_base) }]
      } else if (config.data) {
        const data = typeof config.data === `function` ? config.data(ctx_base) : config.data
        curves = [{ ...merged, curve: compute(data, undefined) }]
      } else {
        curves = values.map(({ entry, positions, weights, sorted }) => ({
          ...entry,
          curve: sorted ? in_view(sorted) : compute(positions, weights),
        }))
      }

      const max = curves_max(curves.map((entry) => entry.curve))
      const domain: Vec2 = config.value_range ?? [0, max * 1.05]
      const data = { ...ctx_base, series: axis_series, curves }
      // Interpolate once in a fixed square. Catmull–Rom uses Euclidean distances,
      // so changing the aspect ratio requires interpolating it again in pixels.
      let geometry: {
        curves: CurveRender[]
        hit_test: ReturnType<typeof create_marginal_hit_test> | null
      } | null = null
      if (
        !config.snippet &&
        config.curve !== `catmull-rom` &&
        curves.every(({ curve }) => curve.kind === `line`)
      ) {
        const rect = { x: 0, y: 0, width: 1024, height: 1024 }
        const positional_scale = create_scale(scale_type, positional_range, [0, 1024])
        const { scale: value_scale, baseline } = marginal_value_scale(side, rect, domain)
        const ctx = { ...data, rect, positional_scale, value_scale, baseline }
        geometry = {
          curves: curves.map((curve) => build_curve_render(curve, ctx)),
          hit_test: is_hoverable(config) ? create_marginal_hit_test(ctx) : null,
        }
      }
      return { axis, is_x, data, max, domain, geometry }
    }),
  )

  // Projection and styling depend on layout; distributions do not.
  const side_renders = $derived.by(() => {
    if (!width || !height) return []
    return side_data.flatMap(({ axis, is_x, data, max, domain, geometry }) => {
      const { side, config, curves } = data
      const { pixel_range, format, tick_label, label: axis_title } = axes[axis]
      const pos_scale = create_scale(data.scale_type, data.positional_range, pixel_range)
      const rect = marginal_strip_rect(
        side,
        pad,
        width,
        height,
        config,
        has_axis[side],
        outer_pad,
      )
      if (rect.width <= 0 || rect.height <= 0) return []

      // Shared per-side value scale so curves compare directly. Auto-scale adds 5% headroom so
      // the peak's stroke isn't clipped at the strip edge; a pinned value_range is honored.
      const { scale: val_scale, baseline } = marginal_value_scale(side, rect, domain)

      const ctx: MarginalRenderContext = {
        ...data,
        rect,
        positional_scale: pos_scale,
        value_scale: val_scale,
        baseline,
        format,
        tick_label,
        axis_title,
      }

      const offset_x = is_x ? pixel_range[0] : rect.x
      const offset_y = is_x ? rect.y : pixel_range[0]
      const pos_span = pixel_range[1] - pixel_range[0]
      const scale_x = (is_x ? pos_span : rect.width) / 1024
      const scale_y = (is_x ? rect.height : pos_span) / 1024
      const cached_hit = geometry?.hit_test
      const hit_test =
        cached_hit && pos_span !== 0
          ? (pixel_x: number, pixel_y: number) => cached_hit(pixel_x, pixel_y, ctx)
          : is_hoverable(config)
            ? create_marginal_hit_test(ctx)
            : null
      return [
        {
          side,
          config,
          rect,
          clip_id: `${identifier}-${side}`,
          ctx,
          hit_test,
          transform: geometry
            ? `translate(${offset_x} ${offset_y}) scale(${scale_x} ${scale_y})`
            : undefined,
          // A snippet renders the strip itself, so skip building the built-in SVG primitives
          curves:
            geometry?.curves ??
            (config.snippet ? [] : curves.map((curve) => build_curve_render(curve, ctx))),
          // Value axis only with a pinned value_range or positive non-rug content (skips rug,
          // empty curves and snippets, which draw their own)
          value_axis:
            config.value_axis && !config.snippet && (config.value_range != null || max > 0)
              ? build_value_axis(is_x, rect, val_scale, domain, config)
              : null,
        },
      ]
    })
  })
</script>

{#each side_renders as render (render.side)}
  {const { side, config, rect, clip_id, ctx, hit_test, curves, transform, value_axis } =
    $derived(render)}
  <defs>
    <clipPath id={clip_id}>
      <rect {...rect} />
    </clipPath>
  </defs>
  <g
    class={[`marginal`, `marginal-${side}`, config.class]}
    clip-path="url(#{clip_id})"
    style={config.style}>
    {#if config.snippet}
      {@render config.snippet(ctx)}
    {:else}
      {#each curves as curve, curve_idx (curve_idx)}
        <!-- Discriminate on the actual curve kind so a custom `reduce`/`data` returning any
             kind renders correctly (empty primitives simply render nothing) -->
        {#if curve.kind === `bars`}
          {#each curve.bars as bar, bar_idx (bar_idx)}
            <rect
              {...bar}
              fill={curve.fill}
              fill-opacity={curve.fill_opacity}
              stroke={curve.stroke}
              stroke-width={curve.stroke_width}
              opacity={curve.opacity} />
          {/each}
        {:else}
          {const path_transform = $derived(
            curve.kind === `line` && (side === `left` || side === `right`)
              ? `${transform ?? ``} matrix(0 1 1 0 0 0)`
              : transform,
          )}
          {#if curve.area_path}
            <path
              d={curve.area_path}
              transform={path_transform}
              fill={curve.fill}
              fill-opacity={curve.fill_opacity}
              stroke="none"
              opacity={curve.opacity} />
          {/if}
          {#if curve.line_path}
            <path
              d={curve.line_path}
              transform={path_transform}
              vector-effect={curve.kind === `line` ? `non-scaling-stroke` : undefined}
              fill="none"
              stroke={curve.stroke}
              stroke-width={curve.stroke_width}
              opacity={curve.opacity} />
          {/if}
        {/if}
      {/each}
    {/if}
  </g>
  <!-- Value-axis (spine + ticks + title). Unclipped so the corner title isn't cut off. -->
  {#if value_axis}
    <g class={[`marginal-axis`, `marginal-axis-${side}`]}>
      <line {...value_axis.spine} />
      {#each value_axis.marks as mark, mark_idx (mark_idx)}<line {...mark} />{/each}
      {#each value_axis.ticks as tick, tick_idx (tick_idx)}
        <text
          x={tick.x}
          y={tick.y}
          text-anchor={value_axis.anchor}
          dominant-baseline={value_axis.baseline}>
          {tick.text}
        </text>
      {/each}
      {#if value_axis.title.text}
        <text
          class="marginal-axis-title"
          x={value_axis.title.x}
          y={value_axis.title.y}
          text-anchor="middle"
          dominant-baseline="central"
          style="font-size: var(--marginal-axis-title-font-size, 0.75em)"
          transform={value_axis.title.transform}>
          {value_axis.title.text}
        </text>
      {/if}
    </g>
  {/if}
  <!-- Transparent hit-rect for hover tooltips. Sits outside the pointer-events:none <g> (so it
       opts back in) and only on built-in strips the user hasn't opted out of via tooltip:false.
       stopPropagation keeps strip pointer/mouse moves from reaching the host plot's own
       hover/pan-zoom handlers (avoids a double tooltip and accidental drag-from-strip). -->
  {#if hit_test}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <rect
      class={[`marginal-hit`, `marginal-hit-${side}`]}
      {...rect}
      fill="transparent"
      style="pointer-events: all"
      onpointermove={(event) => {
        event.stopPropagation()
        hovered = on_marginal_move(event, hit_test)
      }}
      onpointerleave={() => (hovered = null)}
      onmousemove={stop}
      onpointerdown={stop}
      onmousedown={stop} />
  {/if}
{/each}

<!-- Single shared hover tooltip for all strips. Rendered in a foreignObject HTML div that the
     portal relocates to the plot wrapper (an svg can't host an HTML sibling), so it reuses the
     same PlotTooltip, positioning, and z-index as each host plot's own tooltip. Only mounted when
     some strip is actually hoverable (skips the empty portal on plots with no/snippet marginals). -->
{#if side_renders.some((render) => render.hit_test)}
  <foreignObject data-export-exclude width="0" height="0" style="overflow: visible">
    <div
      xmlns="http://www.w3.org/1999/xhtml"
      style="display: contents"
      {@attach portal_to_wrapper}>
      {#if hovered && tip}
        <PlotTooltip
          x={hovered.x}
          y={hovered.y}
          offset={{ x: 10, y: 5 }}
          constrain_to={{ width, height }}
          fallback_size={{ width: 120, height: 44 }}
          bg_color={tip.bg_color}>
          {#if tip.snippet}
            {@render tip.snippet(hovered)}
          {:else}
            {#if tip.label}
              <strong>
                {@html sanitize_label(tip.label)}
              </strong><br />
            {/if}<TooltipValue
              label={tip.head_label}
              value={tip.head_value}
              unit={tip.unit} />{#if tip.value}<br /><TooltipValue {...tip.value} />{/if}
          {/if}
        </PlotTooltip>
      {/if}
    </div>
  </foreignObject>
{/if}

<style>
  .marginal,
  .marginal-axis {
    pointer-events: none;
  }
  .marginal-axis line {
    stroke: var(--border-color, gray);
  }
  .marginal-axis text {
    font-size: var(--marginal-axis-font-size, 0.65em);
  }
</style>
