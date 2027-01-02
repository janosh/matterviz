<script module lang="ts">
  export { fill_gradient_def }
</script>

<script lang="ts">
  // FillArea component for rendering fill-between regions in ScatterPlot
  // Supports gradients, hover/click interactions, and animated path transitions
  import type { TweenOptions } from 'svelte/motion'
  import { add_alpha } from '#lib/colors/index.ts'
  import { display_idx } from '#lib/labels.ts'
  import PatternDefs from '#lib/plot/core/components/PatternDefs.svelte'
  import { type FillPaths, is_fill_gradient } from '#lib/plot/core/fill-utils.ts'
  import { resolve_pattern } from '#lib/plot/core/patterns.ts'
  import type {
    FillEdgeStyle,
    FillGradient,
    FillHandlerEvent,
    FillRegion,
  } from '#lib/plot/core/types.ts'
  import { create_settling_tween } from '#lib/plot/core/settling-tween.svelte.ts'
  import { interpolate_path } from '#lib/plot/core/svg.ts'

  const uid = $props.id()
  let {
    region,
    region_idx,
    is_first_segment = true,
    defs_id = `fill-${uid}`,
    paths,
    clip_path_id,
    x_scale_fn,
    y_scale_fn,
    is_hovered = false,
    on_click,
    on_hover,
    tween_options,
  }: {
    region: FillRegion
    region_idx: number
    // A region split by gaps or crossings renders one FillArea per segment. They are one
    // logical region, so only the first joins the tab order, carries the label and emits the
    // gradient/pattern <defs> - the rest would otherwise be N identical tab stops announcing
    // the same thing and N identical tiles. Segments of one region must share `defs_id`.
    is_first_segment?: boolean
    defs_id?: string
    paths: FillPaths
    clip_path_id: string
    x_scale_fn: ((coord_x: number) => number) & { invert?: (coord_y: number) => number | Date }
    y_scale_fn: ((coord_y: number) => number) & { invert?: (coord_y: number) => number }
    is_hovered?: boolean
    on_click?: (event: FillHandlerEvent) => void
    on_hover?: (event: FillHandlerEvent | null) => void
    tween_options?: TweenOptions<string>
  } = $props()

  // Scopes gradient/pattern ids to this region; `region.id` is user text and may not be a
  // valid id fragment
  let gradient_id = $derived(`${defs_id}-gradient`)

  // Hover shifts the opacity only a little (down for a nearly opaque fill): an error band has its
  // line's color, so a strong or brightened fill hides the line.
  // hover_style.fill_opacity wins, hover_style: null opts out of every hover emphasis
  let lit = $derived(is_hovered && region.hover_style !== null)
  let base_opacity = $derived(region.fill_opacity ?? 0.3)
  let effective_opacity = $derived(
    lit
      ? (region.hover_style?.fill_opacity ??
          base_opacity + (base_opacity > 0.85 ? -0.15 : 0.15))
      : base_opacity,
  )
  let effective_fill = $derived(
    lit && region.hover_style?.fill ? region.hover_style.fill : (region.fill ?? `steelblue`),
  )
  // Hatch/texture over a solid fill color; a gradient fill has no single color to texture.
  // The fill opacity is baked into the tile backdrop instead of applied to the mark: a 0.3
  // fill-opacity on top of the tile would fade the texture below visibility and its
  // auto-contrast (chosen against the opaque color) would be wrong for the rendered tint.
  // The translucent backdrop makes the texture inherit currentColor, which reads on any tint.
  let tile_bg = $derived(
    typeof effective_fill === `string` ? add_alpha(effective_fill, effective_opacity) : ``,
  )
  let pattern = $derived(
    region.pattern && typeof effective_fill === `string`
      ? resolve_pattern(region.pattern, tile_bg, defs_id)
      : undefined,
  )
  // add_alpha leaves colors it cannot parse (CSS vars) alone; then the mark keeps its opacity
  let path_opacity = $derived(pattern && tile_bg !== effective_fill ? 1 : effective_opacity)
  let path_fill = $derived(
    typeof effective_fill === `object`
      ? `url(#${gradient_id})`
      : (pattern?.url ?? effective_fill),
  )
  // outline drawn only on hover when the user opted in via hover_style.stroke
  let hover_stroke = $derived(lit ? region.hover_style?.stroke : undefined)
  let is_clickable = $derived(Boolean(on_click || region.on_click))
  // Reachable whenever the region reports anything, not only when it is clickable
  let is_interactive = $derived(is_clickable || Boolean(on_hover || region.on_hover))
  let cursor_style = $derived(
    region.hover_style?.cursor ?? (is_clickable ? `pointer` : `default`),
  )

  // tween_options per update, so a plot can drop the morph for a drag the way its lines do
  const tween_path = (source: () => string) =>
    create_settling_tween(
      source,
      { duration: 300, interpolate: interpolate_path },
      { live: () => tween_options },
    )
  const tweened_area = tween_path(() => paths.area)
  const upper_style = $derived(region.edge_upper ?? region.edge_style)
  const lower_style = $derived(region.edge_lower ?? region.edge_style)
  const tweened_upper = tween_path(() => (upper_style ? paths.upper : ``))
  const tweened_lower = tween_path(() => (lower_style ? paths.lower : ``))

  // Emit helpers - call both region-level and prop-level handlers when distinct
  const emit_hover = (evt: FillHandlerEvent | null) => {
    region.on_hover?.(evt)
    if (on_hover !== region.on_hover) on_hover?.(evt)
  }
  const emit_click = (evt: FillHandlerEvent) => {
    region.on_click?.(evt)
    if (on_click !== region.on_click) on_click?.(evt)
  }

  // Client position -> svg-relative pixels -> data coords (time x axes invert to Date)
  const make_event = (
    // FocusEvent for keyboard focus, which carries no pointer and uses the center
    event: MouseEvent | KeyboardEvent | FocusEvent,
    client_x: number,
    client_y: number,
  ): FillHandlerEvent => {
    const target = event.currentTarget
    const svg_rect = (
      target instanceof SVGElement ? target.ownerSVGElement : null
    )?.getBoundingClientRect()
    const pixel_x = client_x - (svg_rect?.left ?? 0)
    const pixel_y = client_y - (svg_rect?.top ?? 0)
    const raw_x = x_scale_fn.invert?.(pixel_x) ?? 0
    return {
      event,
      region_idx,
      region_id: region.id,
      x: raw_x instanceof Date ? raw_x.getTime() : raw_x,
      y: y_scale_fn.invert?.(pixel_y) ?? 0,
      px: pixel_x,
      py: pixel_y,
      label: region.label,
      metadata: region.metadata,
    }
  }
  const mouse_event = (event: MouseEvent) => make_event(event, event.clientX, event.clientY)
  const handle_click = (event: MouseEvent) => {
    event.stopPropagation()
    emit_click(mouse_event(event))
  }
  // Keyboard has no pointer position: report the region's center
  const center_of = (target: EventTarget | null): [number, number] | null => {
    if (!(target instanceof SVGElement)) return null
    const { left, right, top, bottom } = target.getBoundingClientRect()
    return [(left + right) / 2, (top + bottom) / 2]
  }
  const handle_keydown = (event: KeyboardEvent) => {
    // A hover-only region is focusable too, but must leave Space to scroll the page
    if (!is_clickable || (event.key !== `Enter` && event.key !== ` `)) return
    event.preventDefault()
    const center = center_of(event.currentTarget)
    if (center) emit_click(make_event(event, ...center))
  }
  // Focus is the keyboard's hover: without it a keyboard user reaches the region but
  // sees nothing, since every hover payload here comes from a pointer event
  const handle_focus = (event: FocusEvent) => {
    const center = center_of(event.currentTarget)
    if (center) emit_hover(make_event(event, ...center))
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<g
  class={[`fill-region`, { hovered: lit }]}
  clip-path={`url(#${clip_path_id})`}
  style="cursor: {cursor_style}; pointer-events: all"
  onmouseenter={(event) => emit_hover(mouse_event(event))}
  onmouseleave={() => emit_hover(null)}
  onmousemove={(event) => is_hovered && emit_hover(mouse_event(event))}
  onclick={handle_click}
  onkeydown={handle_keydown}
  onfocus={handle_focus}
  onblur={() => emit_hover(null)}
  role="img"
  tabindex={is_interactive && is_first_segment ? 0 : -1}
  aria-hidden={is_first_segment ? undefined : `true`}
  aria-label={region.label ?? `Fill region ${display_idx(region_idx)}`}>
  {#if pattern && is_first_segment}
    <defs><PatternDefs patterns={[pattern]} /></defs>
  {/if}
  {#if is_fill_gradient(region.fill) && is_first_segment}
    <defs>{@render fill_gradient_def(gradient_id, region.fill)}</defs>
  {/if}

  <!-- Main fill path. On hover the opacity boost (effective_opacity) highlights the area. We do NOT
       stroke by default: a fill-between region is one closed polygon, so stroking traces its whole
       perimeter (both boundaries + the straight closing edges), which looks messy and doesn't follow
       the visible area. Users can still opt into an outline via hover_style.stroke. -->
  <path
    d={tweened_area.current}
    fill={path_fill}
    fill-opacity={path_opacity}
    stroke={hover_stroke ?? `none`}
    stroke-width={hover_stroke ? (region.hover_style?.stroke_width ?? 1.5) : 0} />
  {@render edge_line(tweened_upper.current, upper_style)}
  {@render edge_line(tweened_lower.current, lower_style)}
</g>

{#snippet edge_line(path: string, style: FillEdgeStyle | undefined)}
  {#if style && path}
    <path
      class="fill-edge"
      d={path}
      fill="none"
      stroke={
        style.color ?? (typeof effective_fill === `object` ? `currentColor` : effective_fill)
      }
      stroke-width={style.width ?? 1}
      stroke-dasharray={style.dash}
      stroke-opacity={style.opacity ?? 1}
      pointer-events="none" />
  {/if}
{/snippet}

<!-- A linear or radial gradient for <defs>, shared with PlotLegend's fill swatches -->
{#snippet fill_gradient_def(id: string, gradient: FillGradient)}
  {#if gradient.type === `linear`}
    <linearGradient {id} gradientTransform="rotate({gradient.angle ?? 0}, 0.5, 0.5)">
      {#each gradient.stops as [offset, color], stop_idx (stop_idx)}
        <stop offset="{offset * 100}%" stop-color={color} />
      {/each}
    </linearGradient>
  {:else if gradient.type === `radial`}
    <radialGradient {id} cx={gradient.center?.x ?? 0.5} cy={gradient.center?.y ?? 0.5} r="0.5">
      {#each gradient.stops as [offset, color], stop_idx (stop_idx)}
        <stop offset="{offset * 100}%" stop-color={color} />
      {/each}
    </radialGradient>
  {/if}
{/snippet}
