<script lang="ts">
  import { HIGHLIGHT } from '#lib/colors/index.ts'
  import { create_on_screen } from 'svelte-widgets/effects'
  import type { D3SymbolName } from '#lib/labels.ts'
  import { symbol_map } from '#lib/plot/core/symbols.ts'
  import { lerp, type Point2D } from '#lib/math.ts'
  import type { HoverStyle, LabelStyle, PointStyle } from '#lib/plot/core/types.ts'
  import { create_settling_tween } from '#lib/plot/core/settling-tween.svelte.ts'
  import {
    estimate_label_size,
    label_ink_box,
    LABEL_LINE_HEIGHT,
    LABEL_PLACEMENT_DEFAULTS,
    label_leader_segment,
    POINT_LABEL_FONT_SIZE,
  } from '#lib/plot/core/utils/label-placement.ts'
  import { DEFAULTS } from '#lib/settings.ts'
  import { rgb } from 'd3-color'
  import { symbol, symbolCircle } from 'd3-shape'
  import { untrack } from 'svelte'
  import { cubicOut } from 'svelte/easing'
  import type { SVGAttributes } from 'svelte/elements'
  import type { TweenOptions } from 'svelte/motion'

  let {
    x: coord_x,
    y: coord_y,
    style = {},
    hover = {},
    label = {},
    offset = { x: 0, y: 0 },
    point_tween = {},
    is_hovered = false,
    is_selected = false,
    is_dimmed = false,
    leader_line_threshold = LABEL_PLACEMENT_DEFAULTS.leader_line_threshold,
    inherited_font_size,
    hit_padding = 0,
    ...rest
  }: Omit<SVGAttributes<SVGGElement>, `style` | `offset` | `transform`> & {
    x: number
    y: number
    style?: PointStyle
    hover?: HoverStyle
    label?: LabelStyle
    offset?: Point2D
    point_tween?: TweenOptions<Point2D>
    is_hovered?: boolean
    is_selected?: boolean
    is_dimmed?: boolean
    leader_line_threshold?: number
    // font size (px) the label inherits, which an em or % label.font_size scales
    inherited_font_size?: number
    hit_padding?: number
  } = $props()

  type Marker = Point2D & Pick<PointStyle, `radius` | `fill`> & { label: Point2D | null }
  // Size, colour and the label's offset glide with the position, so re-encoding a marker (new
  // size or colour column, colour scale, log toggle) or re-placing its label animates like a
  // data change. Colour blends in RGB; an unset radius or a colour d3 can't parse (e.g. a CSS
  // variable) switches at the start. The position interpolator is the caller's, read when the
  // target is set: Tween builds its interpolator on its first frame, which can come after the
  // point unmounted (a hidden window's paused frames), when reading props warns derived_inert.
  const marker_interpolator =
    (interpolate_position?: TweenOptions<Point2D>[`interpolate`]) =>
    (from: Marker, to: Marker) => {
      const position = interpolate_position?.(from, to)
      const [from_fill, to_fill] = [rgb(from.fill ?? ``), rgb(to.fill ?? ``)]
      const blend_fill =
        from.fill !== to.fill && from_fill.displayable() && to_fill.displayable()
      return (frac: number): Marker => ({
        ...(position?.(frac) ?? { x: lerp(from.x, to.x, frac), y: lerp(from.y, to.y, frac) }),
        label:
          from.label && to.label
            ? {
                x: lerp(from.label.x, to.label.x, frac),
                y: lerp(from.label.y, to.label.y, frac),
              }
            : to.label,
        radius:
          from.radius === undefined || to.radius === undefined
            ? to.radius
            : lerp(from.radius, to.radius, frac),
        fill: blend_fill
          ? rgb(
              lerp(from_fill.r, to_fill.r, frac),
              lerp(from_fill.g, to_fill.g, frac),
              lerp(from_fill.b, to_fill.b, frac),
              lerp(from_fill.opacity, to_fill.opacity, frac),
            ).formatRgb()
          : to.fill,
      })
    }
  const label_offset = $derived({ x: label.offset?.x ?? 10, y: label.offset?.y ?? 0 })
  const target = $derived({
    x: coord_x + offset.x,
    y: coord_y + offset.y,
    radius: style.radius,
    fill: style.fill,
    // null while hidden or awaiting auto-placement, so a label appearing after the plot
    // settled lands on its placed spot instead of sliding in from the default offset
    label: label.text && (label.offset || !label.auto_placement) ? label_offset : null,
  })
  // Seeded at the marker's own state so a plot appearing on screen draws it where the data
  // is instead of animating every point in from elsewhere.
  // Object.is, not ===, so a NaN coordinate compares equal to itself instead of retargeting
  // every render (BarPlot passes coordinates through unclamped).
  const tweened = create_settling_tween(
    () => target,
    // every animated update takes `live`'s interpolator; settling updates snap
    { duration: 600, easing: cubicOut },
    {
      live: () => ({
        ...point_tween,
        interpolate: marker_interpolator(point_tween.interpolate),
      }),
      is_same: (left, right) =>
        Object.is(left.x, right.x) &&
        Object.is(left.y, right.y) &&
        Object.is(left.radius, right.radius) &&
        left.fill === right.fill &&
        Object.is(left.label?.x, right.label?.x) &&
        Object.is(left.label?.y, right.label?.y),
    },
  )
  const { radius, fill } = $derived(tweened.current)
  const label_lines = $derived(label.text?.split(/\r?\n/) ?? [])

  // Dashed line from the marker to a label beyond leader_line_threshold, ending at its ink (or
  // a caller-sized box). Auto-placed text is centred on its offset, manual text starts there.
  // It shows only past the padded box placement keeps clear, so a label beside its marker has none
  const leader_to = (text: string, { x: offset_x, y: offset_y }: Point2D) => {
    if (Math.hypot(offset_x, offset_y) <= leader_line_threshold) return null
    const { size, font_size = POINT_LABEL_FONT_SIZE, font_family, auto_placement } = label
    const args = [text, font_size, font_family, inherited_font_size] as const
    const ink = size ? { ...size, center_y: 0 } : label_ink_box(...args)
    // a symbol_size marker's mean edge: the radius of a circle of its area (d3 sizes by area)
    const point_radius =
      style.symbol_size == null ? (radius ?? 3) : Math.sqrt(style.symbol_size / Math.PI)
    const base = { point: { x: 0, y: 0 }, point_radius }
    const x = offset_x + (auto_placement ? 0 : ink.width / 2)
    const label_size = size ?? estimate_label_size(...args)
    if (!label_leader_segment({ ...base, label_center: { x, y: offset_y }, label_size }))
      return null
    const label_center = { x, y: offset_y + ink.center_y }
    return label_leader_segment({ ...base, label_center, label_size: ink, min_length: 0 })
  }
  const marker_transform = () => `translate(${tweened.current.x} ${tweened.current.y})`

  // The ring's CSS pulse animates an SVG transform, which costs a style recalc and layout per
  // frame even off screen (8 rings scrolled away kept a page at ~100 ms/s CPU), so it pauses
  // there
  const ring_visibility = create_on_screen()

  // SVG path data for the marker's `d` attribute
  let marker_path = $derived.by(() => {
    const symbol_key: D3SymbolName = style.symbol_type ?? DEFAULTS.scatter.symbol_type
    const size = style.symbol_size ?? Math.PI * (radius ?? 2) ** 2
    return (
      symbol()
        .type(symbol_map[symbol_key] ?? symbolCircle)
        .size(size)() || ``
    )
  })
</script>

<!-- A spread puts every attribute in one effect that re-reads `rest`, so the tween's frames
     move the marker through the attachment: the attribute (untracked) is only its first
     position, also when rendered on the server -->
<g
  transform={untrack(() => marker_transform())}
  {@attach (node: SVGGElement) => node.setAttribute(`transform`, marker_transform())}
  style="--hover-scale: {hover.scale ?? 1.5}; {hover.stroke === ``
    ? ``
    : `--hover-stroke: ${hover.stroke ?? `white`}; `}--hover-stroke-width: {hover.stroke_width ??
  0}px; --hover-brightness: {hover.brightness ?? 1.2}"
  {...rest}>
  {#if hit_padding > 0}
    <circle
      r={(radius ?? 2) + hit_padding}
      class="marker-hit-target"
      fill="transparent"
      stroke="none"
      pointer-events="all" />
  {/if}
  {#if is_selected}
    <circle
      r={(radius ?? 4) * 2.5}
      class={[`effect-ring selected`, { paused: !ring_visibility.current }]}
      {@attach ring_visibility.attach}
      fill="var(--point-fill-color, {fill ?? `cornflowerblue`})"
      stroke="var(--effect-ring-stroke, currentColor)"
      stroke-width="var(--effect-ring-stroke-width, 1)" />
  {:else if style.is_highlighted && style.highlight_effect}
    <circle
      r={(radius ?? 4) * 2}
      class={[`effect-ring`, style.highlight_effect, { paused: !ring_visibility.current }]}
      {@attach ring_visibility.attach}
      fill={style.highlight_color ?? HIGHLIGHT.emphasis}
      stroke="var(--effect-ring-stroke, currentColor)"
      stroke-width="var(--effect-ring-stroke-width, 1)" />
  {/if}
  <path
    d={marker_path}
    stroke={style.stroke ?? `transparent`}
    stroke-width={style.stroke_width ?? 1}
    fill-opacity={style.fill_opacity ?? 1}
    stroke-opacity={style.stroke_opacity ?? 1}
    fill="var(--point-fill-color, {fill ?? `black`})"
    class={[
      `marker`,
      { 'is-hovered': is_hovered && (hover.enabled ?? true), 'is-dimmed': is_dimmed },
    ]}
    style:cursor={style.cursor} />
  {#if label.text}
    {const label_at = $derived(tweened.current.label ?? label_offset)}
    {const leader_line = $derived(leader_to(label.text, label_at))}
    {#if leader_line}
      <line
        x1={leader_line.x1}
        y1={leader_line.y1}
        x2={leader_line.x2}
        y2={leader_line.y2}
        class="leader-line"
        stroke="var(--scatter-leader-line-color, #888)"
        stroke-width="var(--scatter-leader-line-width, 0.8)"
        stroke-dasharray="var(--scatter-leader-line-dash, 2 2)"
        stroke-opacity="var(--scatter-leader-line-opacity, 0.6)"
        pointer-events="none" />
    {/if}
    <text
      x={label_at.x}
      y={label_at.y}
      text-anchor={label.auto_placement ? `middle` : undefined}
      style="font-size: {label.font_size ??
      POINT_LABEL_FONT_SIZE}; font-family: {label.font_family ??
      `sans-serif`}; pointer-events: var(--scatter-point-label-pointer-events, none)"
      fill="var(--scatter-point-label-fill, currentColor)"
      stroke="var(--scatter-point-label-halo, none)"
      stroke-width="var(--scatter-point-label-halo-width, 3)"
      stroke-linejoin="round"
      paint-order="stroke"
      dominant-baseline="middle"
      class="label-text">
      <!-- extra lines stack around the label centre, as placement sized the block; each line
           is placed on its own: an empty one has no character to carry a relative dy -->
      {#if label_lines.length === 1}
        {label.text}
      {:else}
        {#each label_lines as line, idx (idx)}
          <tspan
            x={label_at.x}
            y={label_at.y}
            dy="{(idx - (label_lines.length - 1) / 2) * LABEL_LINE_HEIGHT}em">
            {line}
          </tspan>
        {/each}
      {/if}
    </text>
  {/if}
</g>

<style>
  .marker {
    /* Match canvas recoloring immediately; reserve transitions for hover/selection effects. */
    transition: var(
      --scatter-point-transition,
      transform 0.2s,
      stroke 0.2s,
      stroke-width 0.2s,
      stroke-opacity 0.2s,
      fill-opacity 0.2s,
      filter 0.2s,
      opacity 0.2s
    );
  }
  .marker.is-hovered {
    transform: scale(var(--hover-scale));
    stroke: var(--hover-stroke);
    stroke-width: var(--hover-stroke-width);
    filter: brightness(var(--hover-brightness));
  }
  .marker.is-dimmed {
    opacity: var(--scatter-point-dimmed-opacity, 0.25);
  }
  .effect-ring {
    pointer-events: none;
    animation: ring-pulse var(--effect-ring-duration, 1s) ease-in-out
      var(--effect-ring-iterations, infinite);
    @media (prefers-reduced-motion: reduce) {
      animation: none;
    }
  }
  .effect-ring.paused {
    animation-play-state: paused;
  }
  .effect-ring.pulse {
    --effect-ring-duration: 1.2s;
  }
  .effect-ring.glow {
    --effect-ring-duration: 1.5s;
    filter: blur(3px);
  }
  /* Opacity only: animating the ring's size or transform laid out JupyterLab's page every frame */
  @keyframes ring-pulse {
    0%,
    100% {
      opacity: 0.2;
    }
    50% {
      opacity: 0.8;
    }
  }
</style>
