<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import {
    composite_color,
    contrast_text_color,
    is_opaque_color,
    opaque_contrast_color,
    resolve_backdrop,
  } from '#lib/colors/index.ts'
  import type {
    ChemicalElement,
    SplitLayout,
    TileBadge,
    TileSegment,
  } from '#lib/element/index.ts'
  import {
    MAX_SEGMENTS,
    resolve_badge,
    SPLIT_LAYOUTS,
    SPLIT_LINES,
    SPLIT_SHAPES,
  } from '#lib/element/helpers.ts'
  import type { Vec2 } from '#lib/math.ts'
  import { colors } from '#lib/state.svelte.ts'
  import type { Snippet } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    element,
    segments = [],
    show_symbol = undefined, // auto-determined from segment count
    show_number = undefined, // auto-determined from segment count
    show_name = true,
    symbol_style = ``,
    active = false,
    href = undefined,
    text_color = undefined,
    backdrop: backdrop_color = undefined,
    float_fmt = undefined,
    label = undefined,
    split_layout = undefined, // auto-determined from segment count
    split_lines = false,
    badge = undefined,
    onclick,
    onkeydown,
    children,
    ...rest
  }: Omit<HTMLAttributes<HTMLElement>, `onclick` | `children`> & {
    // Element whose number, symbol, name and category color the tile shows.
    element: ChemicalElement
    // 0 segments paints the category color, 1 paints a solid tile, 2-4 split it. Each
    // segment carries its own color and optional value label.
    segments?: TileSegment[]
    // Show the element symbol; unset hides it (except from screen readers) where three
    // value labels would overlap it.
    show_symbol?: boolean
    show_number?: boolean
    // Show the element name (or label) when the tile has no value labels.
    show_name?: boolean
    // Inline CSS applied to the symbol.
    symbol_style?: string
    // Draw the tile highlighted, e.g. while it is hovered or selected.
    active?: boolean
    // Render the tile as a link to this URL instead of a div.
    href?: string
    // Text color for the tile; unset picks black or white per background for contrast.
    text_color?: string
    // Opaque surface behind the tile. Supplying it avoids a per-tile theme observer.
    backdrop?: string
    // format_num spec for numeric segment values (e.g. `.2f`); unset uses format_num's default.
    float_fmt?: string
    // Text shown instead of the element name; hidden when value labels are shown.
    label?: string
    // Which split to use (default: the first for the segment count); one the count lacks throws.
    split_layout?: SplitLayout
    // Separate the segments by lines in the color behind the tile, blurred under the symbol.
    split_lines?: boolean
    // Corner flag with an accessible title, e.g. `†` for a value with a caveat.
    badge?: TileBadge
    // Called with the element and click event.
    onclick?: (data: { element: ChemicalElement; event: MouseEvent }) => void
    // Extra content drawn inside the tile, e.g. a mini plot.
    children?: Snippet
  } = $props()

  // Value-label and badge CSS classes of every split layout (SPLIT_LAYOUTS in helpers.ts says
  // which segment counts each one serves, SPLIT_SHAPES their segments' outlines). `rooms`: characters each label
  // fits at full size before it shrinks (default 7, the tile width; a bold digit is at most
  // ~0.6em, 10.8cqw at 18cqw). Labels sharing a row split it. The badge takes a spot no label
  // holds (default top-right); `crowded` is [index, room] of a label sharing its row, which
  // shrinks to stay clear of a two-character badge (left of 71cqw).
  const SPLIT_CLASSES: Record<
    SplitLayout,
    { positions: string[]; rooms?: number[]; badge?: string; crowded?: [number, number] }
  > = {
    diagonal: { positions: [`top-left`, `bottom-right`], crowded: [0, 5.5] },
    horizontal: {
      positions: [`bar-top-left`, `bar-middle-right`, `bar-bottom-left`],
      crowded: [0, 5.5],
    },
    // labels run up their stripes (rotated), so each fits its own stripe at full size and the
    // badge sits bottom-left under the left one
    vertical: {
      positions: [`bar-left-top`, `bar-middle-bottom`, `bar-right-top`],
      badge: `badge-bottom-left`,
      crowded: [0, 6],
    },
    quadrant: {
      positions: [`tl`, `tr`, `bl`, `br`].map((pos) => `value-quadrant-${pos}`),
      rooms: [4, 4, 4, 4],
      badge: `badge-right-center`,
    },
    // the top label is centered, so a top-right badge leaves it half the width
    triangular: {
      positions: [`top`, `right`, `bottom`, `left`].map((pos) => `triangle-${pos}-pos`),
      rooms: [7, 4, 7, 4],
      crowded: [0, 3.5],
    },
  }

  const category_color = $derived(colors.category[element.category] ?? `#cccccc`)
  const rendered_segments = $derived.by(() => {
    if (segments.length <= MAX_SEGMENTS) return segments
    console.warn(
      `ElementTile supports at most ${MAX_SEGMENTS} segments; rendering the first ${MAX_SEGMENTS} for ${element.symbol}`,
    )
    return segments.slice(0, MAX_SEGMENTS)
  })
  const segment_colors = $derived(
    rendered_segments.map((segment) => segment.color ?? category_color),
  )
  // Uniformly colored segments need no split painting; one flat fill renders the same.
  const has_split_background = $derived(
    rendered_segments.length > 1 &&
      segment_colors.some((color) => color !== segment_colors[0]),
  )
  // A visually split tile is painted by its segment divs, so the tile stays transparent.
  let fallback_bg_color = $derived(
    has_split_background ? `transparent` : (segment_colors[0] ?? category_color),
  )

  let node = $state<HTMLElement | null>(null)
  const backdrop = resolve_backdrop(() => node, { override: () => backdrop_color })
  const auto_text_color = (background: string): string =>
    contrast_text_color({ bg_color: background, backdrop: backdrop.current })
  // Symbol and number sit across all segments, so on a split tile they contrast against
  // the backdrop rather than against any one segment.
  let computed_text_color = $derived(
    text_color ?? auto_text_color(has_split_background ? backdrop.current : fallback_bg_color),
  )

  // Outlines labels where they overlap a plot, in the color the fill shows. Set
  // --elem-label-halo where the backdrop of see-through fills is unknown (transparent exports).
  const halo_color = (fill: string): string =>
    is_opaque_color(fill)
      ? fill
      : `var(--elem-label-halo, ${composite_color(fill, backdrop.current)})`

  const has_values = $derived(rendered_segments.some((segment) => segment.value !== undefined))
  // Hide the atomic number only when multiple value labels would overlap it.
  let should_show_number = $derived(
    show_number ?? !(rendered_segments.length > 1 && has_values),
  )

  // The middle one of three labels leaves no room for the symbol: it sits beside the center
  const symbol_visible = $derived(
    show_symbol ??
      !(rendered_segments.length === 3 && rendered_segments[1].value !== undefined),
  )

  const format_value = (val: number | string | undefined): string => {
    if (typeof val === `number`) return format_num(val, float_fmt)
    if (typeof val !== `string`) return ``
    const parsed_num = Number(val)
    return val.trim() && Number.isFinite(parsed_num) ? format_num(parsed_num, float_fmt) : val
  }

  // The split layout, failing fast on one that doesn't exist for the segment count (like
  // SplitLegend, so a tile and its legend can't disagree)
  const layout = $derived.by((): SplitLayout | null => {
    const count = rendered_segments.length
    const layouts = SPLIT_LAYOUTS[count]
    if (!layouts) return null
    if (split_layout === undefined) return layouts[0]
    if (!layouts.includes(split_layout))
      throw new Error(
        `ElementTile split_layout "${split_layout}" is not valid for ${count} segments of ${element.symbol} (${layouts.join(`, `)})`,
      )
    return split_layout
  })
  const layout_config = $derived(layout && SPLIT_CLASSES[layout])
  // A segment's box: a rect as insets, which pixel-snap so neighbours meet without a
  // hairline, other shapes as a clip-path
  const segment_css = (shape: readonly Vec2[]): string => {
    if (shape.length !== 4)
      return `inset: 0; clip-path: polygon(${shape.map(([x, y]) => `${x}% ${y}%`).join(`, `)})`
    const [[left, top], , [right, bottom]] = shape
    return `inset: ${top}% ${100 - right}% ${100 - bottom}% ${left}%`
  }
  const badge_spec = $derived(resolve_badge(badge))
  // characters label idx fits at full size (see SPLIT_CLASSES)
  const label_room = (idx: number): number => {
    const { rooms, crowded } = layout_config ?? {}
    return badge_spec && crowded?.[0] === idx ? crowded[1] : (rooms?.[idx] ?? 7)
  }
</script>

<svelte:element
  this={href ? `a` : `div`}
  bind:this={node}
  {...
    href ? { href, role: `link`, tabindex: 0 } : onclick ? { role: `button`, tabindex: 0 } : {}
  }
  data-category={element.category}
  style:background-color={fallback_bg_color}
  style:--tile-fill={composite_color(fallback_bg_color, backdrop.current)}
  style:color={computed_text_color}
  style:--label-halo={
    has_split_background
      ? opaque_contrast_color(computed_text_color)
      : halo_color(fallback_bg_color)
  }
  onclick={(event: MouseEvent) => onclick?.({ element, event })}
  onkeydown={(event: KeyboardEvent & { currentTarget: EventTarget & HTMLElement }) => {
    onkeydown?.(event)
    // Enter/Space activate a clickable tile as a real click; a link's Enter is the browser's
    const activates = onclick && !href && (event.key === `Enter` || event.key === ` `)
    if (!activates || event.defaultPrevented) return
    event.preventDefault() // Space would scroll the page
    event.currentTarget.click()
  }}
  {...rest}
  class={[`element-tile`, rest.class, { active, clickable: Boolean(onclick) }]}>
  {#if should_show_number}
    <span class="number">
      {element.number}
    </span>
  {/if}
  {#if show_symbol !== false}
    <span class={[`symbol`, { covered: !symbol_visible }]} style={symbol_style}>
      {element.symbol}
    </span>
  {/if}
  {#if has_values}
    {#if layout_config}
      <!-- One label per segment, positioned by the layout -->
      {#each rendered_segments as segment, idx (idx)}
        {#if segment.value !== undefined}
          {const label = $derived(format_value(segment.value))}
          <span
            class={[`value multi-value`, layout_config.positions[idx]]}
            style:color={text_color ?? auto_text_color(segment_colors[idx])}
            style:--label-halo={halo_color(segment_colors[idx])}
            style:--value-chars={label.length}
            style:--value-room={label_room(idx)}>
            {label}
          </span>
        {/if}
      {/each}
    {:else}
      <span class="value">{format_value(rendered_segments[0]?.value)}</span>
    {/if}
  {:else if show_name}
    <span class="name">
      {label ?? element.name}
    </span>
  {/if}

  {#if badge_spec}
    {const { text, title, color } = $derived(badge_spec)}
    <!-- role img: the title is the badge's accessible name, read with the tile's -->
    <span
      class={[`badge`, (has_values && layout_config?.badge) || `badge-top-right`]}
      role="img"
      aria-label={title}
      {title}
      style:background-color={color}
      style:color={
        color
          ? contrast_text_color({ bg_color: color, backdrop: backdrop.current })
          : undefined
      }>
      {text}
    </span>
  {/if}

  <!-- Extra tile content, e.g. a PeriodicTable mini plot -->
  {@render children?.()}

  <!-- Split backgrounds, one div per segment -->
  {#if layout && has_split_background}
    {#each segment_colors as color, idx (idx)}
      <div
        class="segment"
        style={segment_css(SPLIT_SHAPES[layout][idx])}
        style:background-color={color}></div>
    {/each}
  {/if}
  {#if active}
    <!-- an element since exported figures leave out pseudo-elements -->
    <span class="outline"></span>
  {/if}
  {#if layout && split_lines}
    <!-- drawn twice around a symbol: sharp at the tile's edge, blurred in its center -->
    {#each symbol_visible ? [`edge`, `center`] : [``] as part (part)}
      <svg
        class={[`split-lines`, part]}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true">
        <path d={SPLIT_LINES[layout]} stroke={backdrop.current} />
      </svg>
    {/each}
  {/if}
</svelte:element>

<style>
  .element-tile {
    position: relative;
    transition: background-color var(--elem-tile-transition-duration, 0.4s);
    aspect-ratio: 1;
    display: flex;
    place-items: center;
    place-content: center;
    /* proportional on small tiles, where a fixed radius rounds them into blobs */
    border-radius: var(--elem-tile-border-radius, min(8%, 2pt));
    box-sizing: border-box;
    container-type: inline-size;
    overflow: hidden;
  }
  .element-tile span {
    line-height: 1em;
  }
  .element-tile.active,
  .element-tile:hover {
    /* Page ink stands out from any fill on a dark page. On a light one it is lost on dark fills,
       so the edge is a dark shade of the tile's own hue there and dark fills light up a little. */
    --edge: light-dark(oklch(from var(--tile-fill) 0.2 c h), var(--text-color, currentColor));
    --lit: light-dark(
      oklch(from var(--tile-fill) max(l, 0.2 + 0.7 * l) calc(c * 1.1) h),
      transparent
    );
    background-image: linear-gradient(var(--lit), var(--lit));
    .segment {
      box-shadow: inset 0 0 0 100vmax light-dark(rgb(255 255 255 / 15%), transparent);
    }
  }
  /* lies over the tile's content, which a border would shift and keep off the tile's edge */
  .outline,
  .element-tile:hover:not(.active)::after {
    content: '';
    position: absolute;
    z-index: 4;
    inset: 0;
    border: var(
      --elem-tile-active-border,
      var(--elem-tile-hover-border-width, 1px) solid var(--edge)
    );
    border-radius: inherit;
    pointer-events: none;
  }
  /* without fills, only a frame shows where a tile is */
  @media (forced-colors: active) {
    .element-tile {
      border: 1px solid;
    }
  }
  .element-tile.clickable {
    cursor: pointer;
  }
  .number {
    font-size: var(--elem-number-font-size, 22cqw);
    position: absolute;
    top: 6cqw;
    font-weight: var(--elem-number-font-weight, 300);
    left: 6cqw;
  }
  .symbol {
    font-size: var(--elem-symbol-font-size, 40cqw);
    font-weight: var(--elem-symbol-font-weight, 400);
    position: relative; /* exported figures ignore the z-index of static elements */
  }
  /* small tiles drop the labels over the symbol, and a plot moves it into a corner */
  @container (width > 36px) {
    .element-tile:not(:has(> :global(.tile-plot))) > .covered {
      opacity: 0;
    }
  }
  /* multi-value labels place and size themselves below; span.value would out-specify them */
  span.name,
  span.value:not(.multi-value) {
    position: absolute;
    bottom: 8cqw;
  }
  span.value:not(.multi-value) {
    font-size: var(--elem-value-font-size, 18cqw);
  }
  span.name {
    font-size: var(--elem-name-font-size, 12cqw);
  }
  /* Under ~36px the number (22cqw) and name/value (12-18cqw) labels are below 8px and read
     as specks; drop them so the symbol has the tile. Tiles in a desktop-width table are
     wider than this and keep every label. */
  @container (max-width: 36px) {
    .number,
    span.name {
      display: none;
    }
    span.value {
      display: var(--elem-small-value-display, none);
    }
  }
  .badge {
    position: absolute;
    z-index: 3;
    padding: 1cqw 3cqw;
    border-radius: 6cqw;
    font-size: var(--elem-badge-font-size, 14cqw);
    font-weight: 600;
    line-height: 1.1;
    background: var(--elem-badge-bg, #c0392b);
    color: var(--elem-badge-color, white);
  }
  .badge-top-right {
    top: 3cqw;
    right: 3cqw;
  }
  .badge-bottom-left {
    bottom: 3cqw;
    left: 3cqw;
  }
  .badge-right-center {
    top: 50%;
    right: 3cqw;
    transform: translateY(-50%);
  }
  /* Multi-value positioning */
  .multi-value {
    position: absolute;
    /* labels longer than their room (in characters, set per label; e.g. 0.0000899 past 7)
       shrink to fit it */
    font-size: calc(
      var(--elem-multi-value-font-size, 18cqw) * min(1, var(--value-room) / var(--value-chars))
    );
    font-weight: 600;
    z-index: var(--elem-multi-value-z-index, 2);
  }
  /* 2-value diagonal and 4-value quadrant positions */
  .top-left,
  .value-quadrant-tl {
    top: 4cqw;
    left: 4cqw;
  }
  .value-quadrant-tr {
    top: 4cqw;
    right: 4cqw;
  }
  .value-quadrant-bl {
    bottom: 4cqw;
    left: 4cqw;
  }
  .bottom-right,
  .value-quadrant-br {
    bottom: 4cqw;
    right: 4cqw;
  }
  /* 3-value horizontal bar positions */
  .bar-top-left {
    top: 8cqw;
    left: 4cqw;
  }
  .bar-middle-right {
    top: calc(50% - 7cqw);
    right: 4cqw;
  }
  .bar-bottom-left {
    bottom: 8cqw;
    left: 4cqw;
  }
  /* 3-value vertical bar positions: centered in their stripes, reading bottom-to-top */
  .bar-left-top,
  .bar-middle-bottom,
  .bar-right-top {
    writing-mode: vertical-rl;
    transform: translateX(-50%) rotate(180deg);
  }
  .bar-left-top {
    top: 4cqw;
    left: 16.67%;
  }
  .bar-middle-bottom {
    bottom: 4cqw;
    left: 50%;
  }
  .bar-right-top {
    top: 4cqw;
    left: 83.33%;
  }
  /* 4-value triangular positions (tips meet in center) */
  .triangle-top-pos {
    top: 3cqw;
    left: 50%;
    transform: translateX(-50%);
  }
  .triangle-right-pos {
    top: calc(50% - 7cqw);
    right: 3cqw;
  }
  .triangle-bottom-pos {
    bottom: 3cqw;
    left: 50%;
    transform: translate(-50%, 2px);
  }
  .triangle-left-pos {
    top: calc(50% - 7cqw);
    left: 3cqw;
  }
  /* Multi-segment backgrounds, shaped per segment by inline styles from SPLIT_SHAPES */
  .segment {
    position: absolute;
    z-index: 1;
  }
  .split-lines {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    z-index: 1;
    stroke-width: 1.5px;
    path {
      vector-effect: non-scaling-stroke;
    }
    &.edge {
      mask: radial-gradient(closest-side, transparent 45%, black 75%);
    }
    &.center {
      filter: blur(5cqw);
      mask: radial-gradient(closest-side, black 45%, transparent 75%);
    }
  }
  .element-tile:has(> :is(.segment, .split-lines)) :is(.symbol, .number, .name) {
    z-index: 2;
    /* readable on every segment color */
    -webkit-text-stroke: 0.2em var(--label-halo);
    paint-order: stroke;
  }
</style>
