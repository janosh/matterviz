<script lang="ts">
  import { pick_contrast_color } from 'svelte-widgets/attachments'
  import { format_num } from 'svelte-widgets/format'
  import { resolve_backdrop } from '#lib/colors/index.ts'
  import Spinner from 'svelte-widgets/Spinner.svelte'
  import { format_tick_values } from '#lib/labels.ts'
  import type { Vec2 } from '#lib/math.ts'
  import PopoverSelect from '#lib/plot/core/components/PopoverSelect.svelte'
  import { validate_log_range } from '#lib/plot/core/interactions.ts'
  import {
    color_ramp_scale,
    generate_arcsinh_ticks,
    generate_log_ticks,
    integer_ticks,
    is_integer_format,
    resolve_color_scale,
    tick_label_format,
  } from '#lib/plot/core/scales.ts'
  import { observe_size } from '#lib/plot/core/utils.ts'
  import {
    DEFAULT_FONT_SPEC,
    font_spec_to_css,
    measure_text_line,
    resolve_font_spec,
  } from '#lib/plot/core/text-metrics.ts'
  import {
    type AxisOption,
    type ColorScale,
    type ColorScaleOption,
    type Orientation,
    get_arcsinh_threshold,
    get_scale_type_name,
    SCALE_DEFAULTS,
  } from '#lib/plot/core/types.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { range as d3_range } from 'd3-array'
  import { timeFormat } from 'd3-time-format'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    title,
    categories,
    show_scale = true,
    color_scale = SCALE_DEFAULTS.scheme,
    data_range,
    bar_style,
    title_style,
    wrapper_style,
    tick_labels = 4,
    tick_format,
    orientation = `horizontal`,
    snap_ticks = true,
    extend_range,
    steps = 50,
    nice_range = $bindable(),
    title_side,
    tick_side = `primary`,
    property_options,
    selected_property_key,
    loading = false,
    on_property_change,
    color_scale_options,
    selected_color_scale_key,
    on_color_scale_change,
    backdrop: backdrop_color,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    // Label shown beside the bar; with property or color scale options it becomes a dropdown trigger
    title?: string
    // Discrete label → color swatches replace the continuous gradient and ticks.
    categories?: Record<string, string>
    // Keep property selection available when the plot has no values to color.
    show_scale?: boolean
    // The color mapping the bar draws (same config the colored component takes). value_range
    // ([0, 1] where unset) starts at the bar's start, so a descending range runs high-to-low.
    color_scale?: ColorScale
    // Observed [min, max]. Mark an endpoint when its color also covers values beyond it.
    data_range?: Vec2
    // Defaults to the side opposite the ticks (left of a vertical bar with inside ticks)
    title_side?: `left` | `right` | `top` | `bottom`
    // Inline CSS appended to the gradient bar's style
    bar_style?: string
    // Inline CSS appended to the title row's style
    title_style?: string
    // Inline CSS appended to the outer wrapper's style (e.g. to set its size)
    wrapper_style?: string
    tick_labels?: (string | number)[] | number // explicit tick values, or how many to generate
    tick_format?: string // d3-format spec, or d3-time-format spec when it starts with `%`
    // 'primary' = bottom (horizontal) / right (vertical), 'secondary' = the opposite edge,
    // 'inside' = centered within the bar, hiding the first/last tick
    tick_side?: `primary` | `secondary` | `inside`
    // `horizontal` (default) or `vertical` bar; vertical runs from low (bottom) to high (top)
    orientation?: Orientation
    snap_ticks?: boolean // nice tick values; log/arcsinh ticks are always pretty
    // Widen the bar past value_range to the snapped ticks' nice bounds (the widened ends take
    // the end colors). Default: true, except for diverging scales (a midpoint or symmetric
    // range), whose ends are deliberate. False keeps the bar on value_range, ticks inside it.
    extend_range?: boolean
    steps?: number // number of gradient color stops sampled from the scale
    nice_range?: Vec2 // read-only binding: the bar's range, niced when extend_range applies
    // Property selection (makes the title an interactive dropdown)
    property_options?: AxisOption[]
    // Key of the currently selected entry in `property_options`
    selected_property_key?: string
    // The caller owns loading and commits selected_property_key/color_scale/title together.
    loading?: boolean
    // Called with the key picked from `property_options`
    on_property_change?: (key: string) => void
    // Dropdown labels only; the caller supplies the committed mapping through `color_scale`.
    color_scale_options?: ColorScaleOption[]
    // Key of the currently selected entry in `color_scale_options`
    selected_color_scale_key?: string
    // The caller commits the selected key and `color_scale` together.
    on_color_scale_change?: (key: string) => void
    // Opaque surface behind the bar, used to resolve translucent scale colors.
    backdrop?: string
  } = $props()

  let colorbar_node = $state<HTMLDivElement>()
  const backdrop = resolve_backdrop(() => colorbar_node, {
    override: () => backdrop_color,
  })

  const category_entries = $derived(Object.entries(categories ?? {}))
  const is_vertical = $derived(orientation === `vertical`)
  const opposite_side = { top: `bottom`, bottom: `top`, left: `right`, right: `left` } as const
  const outside_tick_side = $derived.by(() => {
    if (tick_side === `inside`) return null
    if (is_vertical) return tick_side === `primary` ? `right` : `left`
    return tick_side === `primary` ? `bottom` : `top`
  })
  const actual_title_side = $derived(
    title_side || (outside_tick_side ? opposite_side[outside_tick_side] : `left`),
  )
  const n_ticks = $derived(Array.isArray(tick_labels) ? tick_labels.length : tick_labels)
  const { color_fn, color_scale: config } = $derived(resolve_color_scale(color_scale, [0, 1]))
  const scale_type = $derived(config.type ?? `linear`)
  const range = $derived(config.value_range)
  const low = $derived(Math.min(...range))
  const high = $derived(Math.max(...range))
  const clipped_low = $derived(data_range && data_range[0] < low)
  const clipped_high = $derived(data_range && data_range[1] > high)
  const type_name = $derived(get_scale_type_name(scale_type))

  // Generated, snapped ticks widen the bar to nice bounds unless extend_range is off
  const widen = $derived(
    snap_ticks &&
      !clipped_low &&
      !clipped_high &&
      !Array.isArray(tick_labels) &&
      (extend_range ?? !(config.symmetric || config.midpoint !== undefined)),
  )
  // Maps tick values to their position along the bar in percent. Widening nices this scale's
  // domain (arcsinh scales have no nice(); explicit ticks never snap).
  const tick_scale = $derived.by(() => {
    const percent = color_ramp_scale(scale_type, range, is_vertical ? [100, 0] : [0, 100])
    if (widen && `nice` in percent) percent.nice(n_ticks)
    if (type_name === `log`) validate_log_range(percent.domain() as Vec2)
    return percent
  })
  const tick_domain = $derived(tick_scale.domain() as Vec2)
  const ticks = $derived.by((): number[] => {
    if (Array.isArray(tick_labels)) {
      return [...new Set(tick_labels.map(Number))].filter(Number.isFinite)
    }
    const [lower, upper] = tick_domain
    if (n_ticks <= 0) return []
    if (n_ticks === 1) return [lower]
    if (type_name === `log` || type_name === `arcsinh`) {
      const values =
        type_name === `log`
          ? generate_log_ticks(lower, upper, n_ticks)
          : generate_arcsinh_ticks(lower, upper, get_arcsinh_threshold(scale_type), n_ticks)
      return lower > upper ? values.toReversed() : values
    }
    if (!snap_ticks) {
      // Exactly n_ticks on a linear/time scale without expanding the range.
      const position = color_ramp_scale(scale_type, [lower, upper], [0, 1])
      return d3_range(n_ticks).map((idx) => position.invert(idx / (n_ticks - 1)))
    }
    const values = tick_scale.ticks(n_ticks)
    // Nice ticks inside an unwidened range can fall short of the count ([1, 294] at 3 ticks:
    // [100, 200]; [14, 3823] at 2: [2000]), so a finer count fills in. At 4 or more, d3's step
    // is at most ~0.35 of the span, so two or more always fit; overlap thinning drops extras.
    if (widen || values.length >= n_ticks || lower === upper) return values
    return tick_scale.ticks(Math.max(4, 2 * n_ticks))
  })
  $effect.pre(() => {
    nice_range = widen ? [...tick_domain] : range
  })

  // Colors at stops evenly spaced in scale space over the displayed domain, without changing
  // the caller's data-to-color mapping
  const gradient_stops = $derived.by(() => {
    const n_steps = Math.max(2, Math.floor(steps))
    const position = color_ramp_scale(scale_type, tick_domain, [0, 1])
    return d3_range(n_steps)
      .map((idx) => color_fn(position.invert(idx / (n_steps - 1))))
      .join(`, `)
  })
  // Colors the scale can't resolve (CSS variables, unparsable strings) inherit the text color
  const inside_tick_color = (value: number): string => {
    try {
      return pick_contrast_color({
        bg_color: color_fn(value),
        backdrop: backdrop.current,
      })
    } catch {
      return `inherit`
    }
  }
  // Rendered bar length (along its ticks) and font for thinning tick labels on small hosts (0
  // until measured, leaving the tick list untouched)
  let bar_px = $state(0)
  let tick_font = $state(DEFAULT_FONT_SPEC)
  let tick_spacing = $state(8) // label padding plus a 4px gap
  const tick_metrics = $derived.by(() => {
    // Integer formats need integer positions; explicit tick arrays keep their values.
    let values =
      !Array.isArray(tick_labels) && is_integer_format(tick_format)
        ? integer_ticks(ticks, tick_domain)
        : ticks
    // Nice ticks can stop short of the true color limits. Keep clipped endpoints
    // in the generated ticks, respecting an explicit list or a hidden scale.
    if ((clipped_low || clipped_high) && !Array.isArray(tick_labels) && n_ticks > 1) {
      const [start, end] = range
      const [first, last] =
        start < end ? [clipped_low, clipped_high] : [clipped_high, clipped_low]
      if (first && values[0] !== start) values = [start, ...values]
      if (last && values.at(-1) !== end) values = [...values, end]
    }
    const label_format = tick_label_format(values, tick_format)
    let labels: string[]
    if (!label_format) labels = format_tick_values(values)
    else if (label_format.startsWith(`%`)) {
      const format_date = timeFormat(label_format)
      labels = values.map((value) => format_date(new Date(value)))
    } else labels = values.map((value) => format_num(value, label_format))
    const seen = new Set<string>()
    return values.flatMap((value, idx) => {
      const bound =
        value === low && clipped_low ? `≤` : value === high && clipped_high ? `≥` : ``
      const label = bound + labels[idx]
      // Explicit precision/date formats can collapse distinct values to the same text.
      if (seen.has(label)) return []
      seen.add(label)
      return [{ ...measure_text_line(label, tick_font), value, label }]
    })
  })
  // Hosts with a background need room for the centered labels beyond the gradient ends.
  const tick_label_width = $derived(
    Math.max(0, ...tick_metrics.map(({ width }) => width)) + tick_spacing - 4,
  )
  const observe_bar = observe_size<HTMLDivElement>(({ width, height }, node) => {
    bar_px = is_vertical ? height : width
    const label = node.querySelector<HTMLElement>(`.tick-label`)
    if (label) {
      // A new font object per resize would re-measure every tick label
      const font = resolve_font_spec(label)
      if (font_spec_to_css(font) !== font_spec_to_css(tick_font)) tick_font = font
      const style = getComputedStyle(label)
      const pads = [style.paddingLeft, style.paddingRight]
      tick_spacing = pads.reduce((sum, pad) => sum + Number(pad.replace(`px`, ``)), 4)
    }
  })
  // Label deduplication precedes inside-label removal and overlap thinning.
  const visible_ticks = $derived.by(() => {
    const base = tick_side === `inside` ? tick_metrics.slice(1, -1) : tick_metrics
    // explicit tick arrays are the caller's choice
    if (Array.isArray(tick_labels) || !bar_px || base.length <= 2) return base
    // Compare actual neighbors: alternating short and long labels often fit even when
    // budgeting the widest label for every tick would drop an arbitrary middle value.
    // Vertical labels stack by line height (short bars and crowded log decades collide too).
    const last = base.length - 1
    const direction = tick_scale(base[last].value) < tick_scale(base[0].value) ? -1 : 1
    const spacing = is_vertical ? 2 : tick_spacing
    const bounds = base.map(({ value, width, height }) => {
      const center = (direction * tick_scale(value) * bar_px) / 100
      const half_extent = (is_vertical ? height : width) / 2
      return { start: center - half_extent, end: center + half_extent }
    })
    let previous_end = bounds[0].end
    return base.filter((_, idx) => {
      if (idx === 0 || idx === last) return true // always retain the range ends
      const { start, end } = bounds[idx]
      if (start < previous_end + spacing || end + spacing > bounds[last].start) return false
      previous_end = end
      return true
    })
  })

  const wrapper_flex_dir = $derived(
    { left: `row`, right: `row-reverse`, top: `column`, bottom: `column-reverse` }[
      actual_title_side
    ],
  )
  const is_vertical_side = $derived(
    is_vertical && (actual_title_side === `left` || actual_title_side === `right`),
  )
  const final_bar_style = $derived(
    `--cbar-width: ${is_vertical ? `var(--cbar-thickness, 10px)` : `100%`};
    --cbar-height: ${is_vertical ? `100%` : `var(--cbar-thickness, 10px)`};
    background: linear-gradient(${is_vertical ? `to top` : `to right`}, ${gradient_stops});
    ${bar_style ?? ``}`,
  )
  // Push the title away from outside ticks that sit on the same edge
  const actual_title_style = $derived.by(() => {
    const overlap_margin =
      actual_title_side === outside_tick_side
        ? `margin-${opposite_side[actual_title_side]}: var(--cbar-label-overlap-offset, 1em);`
        : ``
    const size_constraint = is_vertical_side
      ? `max-width: var(--cbar-label-max-width, 2em);`
      : ``
    return `${size_constraint} ${overlap_margin} ${title_style ?? ``}`.trim()
  })
  const div_style = $derived(`
    --cbar-wrapper-align-items: ${is_vertical_side ? `stretch` : `center`};
    --cbar-label-display: ${is_vertical_side ? `flex` : `inline-block`};
    height: ${is_vertical ? `var(--cbar-height, 100%)` : `var(--cbar-height, auto)`};
    min-height: ${is_vertical ? `var(--cbar-min-height, 150px)` : `auto`};
    max-height: ${is_vertical ? `var(--cbar-max-height, 1000px)` : `none`}; ${wrapper_style ?? ``}`)
</script>

<div
  bind:this={colorbar_node}
  data-export-overlay
  style:flex-direction={wrapper_flex_dir}
  style:--cbar-tick-label-width={`${tick_label_width}px`}
  {...rest}
  style={div_style + (rest.style ?? ``)}
  class={[`colorbar`, rest.class]}
>
  {#if title || property_options?.length || color_scale_options?.length}
    <div class={[`title-row`, actual_title_side, orientation]} style={actual_title_style}>
      {#if property_options?.length}
        <PopoverSelect
          options={property_options}
          selected_key={selected_property_key}
          on_select={on_property_change}
          disabled={loading}
          placeholder={title ?? `Select property…`}
          class="property-select"
        />
        {#if loading}
          <Spinner
            style="--spinner-size: 0.8em; --spinner-border-width: 2px; --spinner-margin: 0"
          />
        {/if}
      {:else if title}
        <span class="label">{@html sanitize_label(title)}</span>
      {/if}
      {#if color_scale_options?.length}
        <PopoverSelect
          options={color_scale_options}
          selected_key={selected_color_scale_key}
          on_select={on_color_scale_change}
          class="color-scale-select"
        />
      {/if}
    </div>
  {/if}
  {#if show_scale && category_entries.length}
    <div class="category-legend" style:flex-direction={is_vertical ? `column` : `row`}>
      {#each category_entries as [label, color] (label)}
        <span><span style:color aria-hidden="true">●</span> {label}</span>
      {/each}
    </div>
  {:else if show_scale}
    <div
      {@attach observe_bar}
      style={final_bar_style}
      class={[
        `bar`,
        orientation,
        visible_ticks.length > 0 && tick_side !== `inside` && `tick-${tick_side}`,
      ]}
    >
      {#each visible_ticks as { value, label } (value)}
        {const position_percent = $derived(tick_scale(value))}
        <span
          class={[`tick-label`, orientation, `tick-${tick_side}`]}
          style:left={is_vertical ? undefined : `${position_percent}%`}
          style:top={is_vertical ? `${position_percent}%` : undefined}
          style:color={tick_side === `inside` ? inside_tick_color(value) : `inherit`}
        >
          {label}
        </span>
      {/each}
    </div>
  {/if}
</div>

<style>
  .category-legend {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 0.3em 1em;
    > span {
      white-space: nowrap;
    }
  }
  div.colorbar {
    display: flex;
    box-sizing: border-box;
    gap: var(--cbar-gap, 0);
    margin: var(--cbar-margin);
    padding: var(--cbar-padding);
    width: var(--cbar-width, auto);
    /* a fixed --cbar-width/bar_style must shrink to narrow hosts instead of widening them */
    max-width: 100%;
    min-width: 0;
    font-size: var(--cbar-font-size, 9pt);
    /* align-items based on title side for vertical layout */
    align-items: var(--cbar-wrapper-align-items);
  }
  /* color gradient bar */
  div.bar {
    position: relative;
    border-radius: var(--cbar-border-radius, var(--border-radius, 3pt));
    width: var(--cbar-width);
    height: var(--cbar-height);
    /* column layouts (title top/bottom) don't flex-shrink the bar, so cap it explicitly */
    max-width: 100%;
  }
  /* Tick labels are `position: absolute` and otherwise overflow the bar. */
  div.bar.horizontal.tick-primary {
    margin-bottom: var(--cbar-tick-gutter, 1em);
  }
  div.bar.horizontal.tick-secondary {
    margin-top: var(--cbar-tick-gutter, 1em);
  }
  div.bar.vertical.tick-primary {
    margin-right: var(--cbar-tick-gutter, 1em);
  }
  div.bar.vertical.tick-secondary {
    margin-left: var(--cbar-tick-gutter, 1em);
  }
  /* label text */
  span.label {
    text-align: var(--cbar-label-text-align, center);
    padding: var(--cbar-label-padding, 0 5px);
    transform: var(--cbar-label-transform);
    /* Ensure vertical labels are centered within their allocated space */
    display: var(--cbar-label-display);
    align-items: center;
    justify-content: center;
    background: var(--cbar-label-bg);
    border-radius: var(--cbar-label-border-radius, var(--border-radius, 3pt));
    /* keep title selectable/copyable */
    user-select: text;
  }
  span.tick-label {
    position: absolute;
    font-weight: var(--cbar-tick-label-font-weight, 400);
    font-size: var(--cbar-tick-label-font-size, var(--cbar-font-size));
    background: var(--cbar-tick-label-bg);
    border-radius: var(--cbar-tick-label-border-radius, var(--border-radius, 3pt));
    padding: var(--cbar-tick-label-padding, 0 2px);
    white-space: nowrap;
    /* --- Horizontal Ticks --- */
    &.horizontal {
      transform: translateX(-50%); /* Center horizontally by default */
      &.tick-primary {
        top: 100%; /* Position below bar */
        margin-top: var(--cbar-tick-offset, 0);
      }
      &.tick-secondary {
        bottom: 100%; /* Position above bar */
        margin-bottom: var(--cbar-tick-offset, 0);
      }
      &.tick-inside {
        top: 50%; /* Center vertically */
        transform: translate(-50%, -50%); /* Center horizontally and vertically */
      }
    }
    /* --- Vertical Ticks --- */
    &.vertical {
      transform: translateY(-50%); /* Center vertically by default */
      &.tick-primary {
        left: 100%; /* Position right of bar */
        margin-left: var(--cbar-tick-offset, 1pt);
      }
      &.tick-secondary {
        right: 100%; /* Position left of bar */
        margin-right: var(--cbar-tick-offset, 1pt);
      }
      &.tick-inside {
        left: 50%; /* Center horizontally */
        transform: translate(-50%, -50%); /* Center horizontally and vertically */
        padding: 0; /* No extra padding for inside */
      }
    }
  }
  /* Title row with optional selects */
  .title-row {
    display: inline-flex;
    align-items: center;
    gap: var(--cbar-select-gap, 0.3em);
    white-space: nowrap;
    max-width: 100%;
    &:is(.left, .right) {
      flex-direction: column;
      justify-content: center; /* center title vertically along the bar height */
    }
    /* long horizontal titles wrap rather than overflow; the row itself stays nowrap so
       the property/color-scale selects keep sitting on one line */
    &:is(.top, .bottom) .label {
      white-space: normal;
    }
    /* standoff from the bar for every title, so a subscript (T_m) clears it and bars with
       and without one stay aligned; sub/sup don't grow the line box */
    &.top {
      padding-bottom: var(--cbar-title-gap, 0.3em);
    }
    &.bottom {
      padding-top: var(--cbar-title-gap, 0.3em);
    }
    .label :global(:is(sub, sup)) {
      line-height: 0;
    }
    /* Rotate only the label element, not the entire row (keeps selects usable) */
    /* Only rotate when orientation is vertical AND title is on left/right side */
    &.vertical:is(.left, .right) .label {
      writing-mode: vertical-lr;
      white-space: nowrap;
    }
    &.vertical.left .label {
      transform: rotate(180deg);
    }
    /* Style PopoverSelect triggers in colorbar context */
    :global(:is(.property-select, .color-scale-select)) {
      padding: 0 4px;
    }
  }
</style>
