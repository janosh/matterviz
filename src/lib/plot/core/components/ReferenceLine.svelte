<script lang="ts">
  // 2D reference line (horizontal, vertical, diagonal, segment, line) with an optional
  // annotation whose placement the host plot solves together with its other decorations.
  import { ink_over } from '#lib/colors/overlay-contrast.ts'
  import { display_idx } from '#lib/labels.ts'
  import type { Vec4 } from '#lib/math.ts'
  import { path_points } from '#lib/plot/core/svg.ts'
  import { pairs } from 'd3-array'
  import { label_to_text } from 'svelte-widgets/utils'
  import TextSegments from './TextSegments.svelte'
  import type { ReferenceAnnotationCandidate } from '#lib/plot/core/decorations/index.ts'
  import type { RefLineAxes } from '#lib/plot/core/reference-line.ts'
  import {
    estimate_reference_annotation_metrics,
    first_line_offset,
    reference_annotation_text_rect,
    diagonal_curve,
    resolve_line_endpoints,
    segment_arrow,
  } from '#lib/plot/core/reference-line.ts'
  import type { RefLine, RefLineEvent, RefLineStyle } from '#lib/plot/core/types.ts'
  import { REF_LINE_STYLE_DEFAULTS } from '#lib/plot/core/types.ts'

  let {
    ref_line,
    line_idx,
    axes,
    clip_path_id,
    hovered_line_idx = $bindable(null),
    annotation_placement,
    fill_at,
    on_click,
    on_hover,
  }: {
    ref_line: RefLine
    line_idx: number
    axes: RefLineAxes // bounds and scales of the axes this line is drawn on (resolve_ref_line_axes)
    clip_path_id: string
    hovered_line_idx?: number | null
    annotation_placement?: ReferenceAnnotationCandidate | null
    // Opaque color painted behind a pixel (a heatmap's), null for the page: a line and annotation
    // given no color take black or white, whichever reads on it
    fill_at?: ((x: number, y: number) => string | null) | null
    on_click?: (event: RefLineEvent) => void
    on_hover?: (event: RefLineEvent | null) => void
  } = $props()

  const endpoints = $derived(resolve_line_endpoints(ref_line, axes))
  const curve = $derived(diagonal_curve(ref_line, axes))

  let is_focused = $state(false)
  const is_hovered = $derived(hovered_line_idx === line_idx || is_focused)
  const is_clickable = $derived(Boolean(on_click || ref_line.on_click))
  // Otherwise the line and its annotation let the pointer through to the marks below
  const is_interactive = $derived(
    is_clickable ||
      Boolean(on_hover || ref_line.on_hover || ref_line.hover_style || ref_line.tooltip),
  )
  const style = $derived<Required<RefLineStyle>>({
    ...REF_LINE_STYLE_DEFAULTS,
    ...ref_line.style,
    ...(is_hovered && ref_line.hover_style),
  })
  const own_color = $derived(
    Boolean(ref_line.style?.color || (is_hovered && ref_line.hover_style?.color)),
  )
  const fractions = (count: number) =>
    Array.from({ length: count }, (_, idx) => (idx + 0.5) / count)
  const line_ink = $derived.by(() => {
    if (!fill_at || !endpoints || own_color) return null
    const [x1, y1, x2, y2] = endpoints
    const everywhere: Vec4 = [-Infinity, Infinity, -Infinity, Infinity]
    const points = path_points(curve ?? `M${x1},${y1}L${x2},${y2}`, 4, everywhere)
    // halfway between points, as the ends may lie on the plot's edge
    return ink_over(
      pairs(points, ([x_1, y_1], [x_2, y_2]) => fill_at((x_1 + x_2) / 2, (y_1 + y_2) / 2)),
    )
  })
  const text_ink = $derived.by(() => {
    const { color, background } = ref_line.annotation ?? {}
    if (!fill_at || !annotation_placement || own_color || color || background) return null
    const { x, y, width, height } = annotation_placement.rect
    return ink_over(
      fractions(8).flatMap((frac_x) =>
        fractions(3).map((frac_y) => fill_at(x + frac_x * width, y + frac_y * height)),
      ),
    )
  })
  const line_color = $derived(line_ink?.ink ?? style.color)

  const accessible_name = $derived(
    ref_line.label ??
      (ref_line.annotation && label_to_text(ref_line.annotation.text)) ??
      `Reference line ${display_idx(line_idx)}`,
  )

  const make_event = (event: MouseEvent | KeyboardEvent | FocusEvent): RefLineEvent => ({
    event,
    line_idx,
    line_id: ref_line.id,
    type: ref_line.type,
    label: ref_line.label ?? ref_line.annotation?.text,
    metadata: ref_line.metadata,
  })
  const set_hover = (event: MouseEvent | FocusEvent | null) => {
    hovered_line_idx = event && line_idx
    const ref_event = event && make_event(event)
    ref_line.on_hover?.(ref_event)
    on_hover?.(ref_event)
  }
  const emit_click = (event: MouseEvent | KeyboardEvent) => {
    const ref_event = make_event(event)
    ref_line.on_click?.(ref_event)
    on_click?.(ref_event)
  }
</script>

{#if endpoints && ref_line.visible !== false}
  {const arrow = $derived(segment_arrow(ref_line, axes, endpoints, style.width))}
  {const [x1, y1, x2, y2] = $derived(arrow?.shaft ?? endpoints)}
  {const tag = $derived(curve ? `path` : `line`)}
  {const shape = $derived(curve ? { d: curve, fill: `none` } : { x1, y1, x2, y2 })}

  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <g
    class={[`reference-line`, { hovered: is_hovered }]}
    role={is_clickable ? `button` : `img`}
    aria-label={
      ref_line.tooltip
        ? `${accessible_name}: ${label_to_text(ref_line.tooltip)}`
        : accessible_name
    }
    tabindex={is_clickable ? 0 : -1}
    style:cursor={is_clickable || ref_line.tooltip ? `pointer` : `default`}
    onmouseenter={set_hover}
    onmouseleave={() => set_hover(null)}
    onfocus={(evt) => {
      is_focused = true
      set_hover(evt)
    }}
    onblur={() => {
      is_focused = false
      set_hover(null)
    }}
    onclick={(evt) => {
      if (!is_clickable) return // leave it to the plot
      evt.stopPropagation()
      emit_click(evt)
    }}
    onkeydown={(evt) => {
      if (evt.key !== `Enter` && evt.key !== ` `) return
      evt.preventDefault()
      emit_click(evt)
    }}>
    <!-- Lines clipped to plot area -->
    <g clip-path="url(#{clip_path_id})">
      <!-- Invisible hit area for easier interaction (8px wide) -->
      <svelte:element
        this={tag}
        xmlns="http://www.w3.org/2000/svg"
        {...shape}
        stroke="transparent"
        stroke-width="8"
        style:pointer-events={is_interactive ? `stroke` : `none`} />

      {#if line_ink?.halo}
        <svelte:element
          this={tag}
          xmlns="http://www.w3.org/2000/svg"
          class="halo"
          {...shape}
          stroke={line_ink.halo}
          stroke-width={style.width + 2}
          stroke-opacity={style.opacity}
          style:pointer-events="none" />
      {/if}
      <!-- Visible line -->
      <svelte:element
        this={tag}
        xmlns="http://www.w3.org/2000/svg"
        {...shape}
        stroke={line_color}
        stroke-width={style.width}
        stroke-dasharray={style.dash || null}
        stroke-opacity={style.opacity}
        style:pointer-events="none" />
      {#if arrow?.heads}
        <path
          class="arrowheads"
          d={arrow.heads}
          fill={line_color}
          fill-opacity={style.opacity}
          stroke={line_ink?.halo}
          stroke-width={line_ink?.halo && 2}
          paint-order="stroke"
          style:pointer-events="none" />
      {/if}
    </g>

    <!-- Annotation (outside clip-path to remain visible) -->
    {#if annotation_placement && ref_line.annotation}
      {const anno = $derived(ref_line.annotation)}
      {const { x: coord_x, y: coord_y, rotation } = $derived(annotation_placement)}
      {const { text_anchor, dominant_baseline } = $derived(annotation_placement)}
      {const annotation_transform = $derived(
        rotation ? `rotate(${rotation}, ${coord_x}, ${coord_y})` : undefined,
      )}
      {const metrics = $derived(estimate_reference_annotation_metrics(anno))}
      {const first_y = $derived(coord_y + first_line_offset(dominant_baseline, metrics))}
      {#if anno.background}
        {const background_rect = $derived(
          reference_annotation_text_rect(annotation_placement, metrics),
        )}
        <rect
          x={background_rect.x}
          y={background_rect.y}
          width={background_rect.width}
          height={background_rect.height}
          fill={anno.background}
          rx="2"
          ry="2"
          transform={annotation_transform}
          style:pointer-events={is_interactive ? `auto` : `none`} />
      {/if}
      <text
        x={coord_x}
        y={first_y}
        text-anchor={text_anchor}
        dominant-baseline={dominant_baseline}
        transform={annotation_transform}
        fill={anno.color ?? text_ink?.ink ?? style.color}
        stroke={text_ink?.halo}
        stroke-width={text_ink?.halo && 3}
        stroke-linejoin="round"
        paint-order="stroke"
        font-size={anno.font_size ?? `12px`}
        font-family={anno.font_family ?? `inherit`}
        style:pointer-events={is_interactive ? `auto` : `none`}>
        {#each metrics.lines as line, idx (idx)}
          <tspan
            x={coord_x}
            y={first_y + idx * metrics.line_height}
            dominant-baseline={dominant_baseline}>
            <TextSegments segments={line.segments} />
          </tspan>
        {/each}
      </text>
    {/if}
  </g>
{/if}

<style>
  .reference-line.hovered line:not([stroke='transparent']) {
    filter: brightness(1.2);
  }
  .reference-line text {
    user-select: none;
  }
</style>
