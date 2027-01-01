<script lang="ts">
  import type { CartesianFrame } from '#lib/plot/core/cartesian-frame.svelte.ts'
  import {
    type MarginalAxis,
    type MarginalAxisBinding,
    type MarginalSeriesInput,
    type ResolvedMarginals,
    marginal_axis,
    marginal_axis_presence,
    outer_strip_reservation,
    reserve_marginal_pad,
  } from '#lib/plot/core/marginals.ts'
  import PlotMarginals from '#lib/plot/core/components/PlotMarginals.svelte'
  import ChartShell from '#lib/plot/core/components/ChartShell.svelte'
  import PlotTitle from '#lib/plot/core/components/PlotTitle.svelte'
  import PlotTooltip from '#lib/plot/core/components/PlotTooltip.svelte'
  import ZoomRect from '#lib/plot/core/components/ZoomRect.svelte'
  import { get_relative_coords } from '#lib/plot/core/interactions.ts'
  import {
    resolve_line_endpoints,
    resolve_ref_line_axes,
  } from '#lib/plot/core/reference-line.ts'
  import type { UserContentProps } from '#lib/plot/core/types.ts'
  import type { Point2D } from '#lib/math.ts'
  import { figure_sources } from 'svelte-widgets/export'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { chart_export_filename } from '#lib/plot/core/utils/chart-export.ts'
  import { label_to_text } from 'svelte-widgets/utils'
  import type { ComponentProps, Snippet } from 'svelte'
  import type { ClassValue } from 'svelte/elements'
  import { viewer_keys } from 'svelte-widgets/attachments'

  // Public CSS knobs of Cartesian charts on top of ChartShell's
  const css_var_defaults: Record<string, string> = {
    'svg-width': `100%`,
    'svg-height': `100%`,
    'svg-max-height': `none`,
    'svg-overflow': `visible`,
    'font-weight': ``,
    'font-size': ``,
    'dragover-border': `var(--dragover-border)`,
    'dragover-bg': `var(--dragover-bg)`,
  }

  interface Props extends Omit<
    ComponentProps<typeof ChartShell>,
    | `title`
    | `body`
    | `children`
    | `after`
    | `chart_class`
    | `corner`
    | `chrome_color`
    | `width`
    | `height`
  > {
    frame: CartesianFrame
    // Wrapper class the chart is selected by (`histogram`, `bar-plot`, `box-plot`)
    plot_class: ClassValue
    // Accessible name when neither the title nor the x/y axis labels give one (`Bar chart`)
    aria_label: string
    marginals: ResolvedMarginals
    marginal_series: MarginalSeriesInput[]
    marginal_tick_label?: Partial<Record<MarginalAxisBinding, (pos: number) => string>>
    on_mouse_enter?: () => void
    on_mouse_leave?: () => void
    on_mouse_move?: (event: MouseEvent) => void
    // Single clicks, not the click ending a pan or a rect-zoom drag
    on_mouse_click?: (event: MouseEvent) => void
    // Cursor while no pan gesture claims it. Charts switch it to `pointer` when a click on
    // the plot surface would land on a mark, so the hand shows before the user commits.
    idle_cursor?: string
    // Chart-supplied key handling on the plot SVG, run before pan/zoom's own. Return
    // true to consume the key. Canvas-rendered marks have no focusable DOM of their
    // own, so this is the only keyboard route into them.
    on_key_down?: (event: KeyboardEvent) => boolean
    // Unpins the chart's pinned tooltip (see TooltipPin), false when none was. Escape calls it
    // first, from focus inside the chart or the page while the pointer is over it.
    unpin?: () => boolean
    // Caller-drawn SVG rendered first inside the plot SVG, with the scales and ranges
    user_content?: Snippet<[UserContentProps]>
    // Marks, axes, zero lines and reference lines, in the chart's own paint order
    layers?: Snippet
    // Legend and tooltip, rendered after the SVG
    overlays?: Snippet
    // HTML overlays after the SVG, given the same scales/padding as user_content so they can
    // anchor to data coordinates (the .plot-frame is position: relative)
    children?: Snippet<[UserContentProps]>
  }

  let {
    frame,
    plot_class,
    css_var_fallbacks,
    aria_label,
    'aria-label': aria_label_override,
    fullscreen = $bindable(false),
    wrapper = $bindable(),
    marginals,
    marginal_series,
    marginal_tick_label = {},
    on_mouse_enter,
    on_mouse_leave,
    on_mouse_move,
    on_mouse_click,
    idle_cursor = `crosshair`,
    on_key_down,
    unpin,
    export_sources,
    export_filename,
    user_content,
    layers,
    overlays,
    children,
    ...rest
  }: Props = $props()

  const pan_zoom = $derived(frame.pan_zoom)
  // An explicit aria-label wins; otherwise the title, then `X label vs Y label`, then the
  // fallback. Axis labels are HTML (E<sub>F</sub>) the attribute would read out verbatim.
  const svg_aria_label = $derived(
    aria_label_override ??
      (label_to_text(
        frame.title_config?.text ||
          [frame.axes.x.label, frame.axes.y.label].filter(Boolean).join(` vs `),
      ) ||
        aria_label),
  )

  const content_ctx = $derived<UserContentProps>({
    width: frame.width,
    height: frame.height,
    fullscreen,
    x_scale_fn: frame.scales.x,
    x2_scale_fn: frame.scales.x2,
    y_scale_fn: frame.scales.y,
    y2_scale_fn: frame.scales.y2,
    pad: frame.pad,
    // axis_domains: a derived x2 reports its scale's domain, not the data-less [0, 1] range
    x_range: frame.axis_domains.x,
    x2_range: frame.axis_domains.x2,
    y_range: frame.axis_domains.y,
    y2_range: frame.axis_domains.y2,
  })
  const title_pad = $derived(frame.effective_base_pad)
  // axis_domains, so a derived x2's marginal bins over the domain it displays
  const get_marginal_axis = (axis: MarginalAxisBinding): MarginalAxis =>
    marginal_axis(
      frame.scales[axis],
      frame.axis_domains[axis],
      frame.axes[axis],
      marginal_tick_label[axis],
    )
  const marginal_axes = $derived({
    x: get_marginal_axis(`x`),
    x2: get_marginal_axis(`x2`),
    y: get_marginal_axis(`y`),
    y2: get_marginal_axis(`y2`),
  })

  const hovered_line = $derived(
    frame.ref_lines.find(({ idx }) => idx === frame.hovered_ref_line_idx),
  )
  const line_tooltip = $derived(hovered_line?.tooltip)
  // Where the pointer is on a reference line with a tooltip, or `focus` for a line that has
  // keyboard focus. Null off such lines
  let line_pointer = $state<Point2D | `focus` | null>(null)
  // The middle of a focused line, following it through zooms and resizes
  const line_anchor = $derived.by(() => {
    if (line_pointer !== `focus`) return line_pointer
    if (!hovered_line) return null
    const axes = resolve_ref_line_axes(hovered_line, frame.ref_line_axes)
    const ends = resolve_line_endpoints(hovered_line, axes)
    return ends && { x: (ends[0] + ends[2]) / 2, y: (ends[1] + ends[3]) / 2 }
  })
  const closest_line = ({ target }: Event) =>
    target instanceof Element ? target.closest(`.reference-line`) : null
  // To the chart's marks such a line is outside the plot, so only one tooltip shows
  const handle_mouse_move = (event: MouseEvent) => {
    const was_on_line = line_pointer !== null
    const is_dragging = pan_zoom.drag_start || pan_zoom.is_panning
    // a focused line stays the hovered one wherever the pointer is
    const on_line = line_tooltip && closest_line(event)
    line_pointer = on_line && !is_dragging ? get_relative_coords(event) : null
    if (line_pointer) {
      if (!was_on_line) on_mouse_leave?.()
      return
    }
    if (was_on_line) on_mouse_enter?.()
    on_mouse_move?.(event)
  }

  // Destroys the controller it captured: reading `frame` in a teardown resolves it through
  // callers' spread props, re-running their stale deriveds there (see create_prop_state)
  $effect(() => {
    const controller = pan_zoom
    return () => controller.destroy()
  })
</script>

<svelte:window
  onkeydown={pan_zoom.on_window_key_down}
  onkeyup={pan_zoom.on_window_key_up}
  onblur={pan_zoom.on_window_blur} />

<ChartShell
  chart_class={[plot_class, `plot-frame`]}
  css_var_fallbacks={{ ...css_var_defaults, ...css_var_fallbacks }}
  bind:wrapper
  bind:width={frame.width}
  bind:height={frame.height}
  bind:fullscreen
  corner={false}
  export_sources={{ ...figure_sources(() => frame.svg_element), ...export_sources }}
  export_filename={export_filename ?? chart_export_filename(frame)}
  {...rest}
  {@attach viewer_keys(() => ({ Escape: () => unpin?.() ?? false }))}>
  {#snippet body()}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <svg
      bind:this={frame.svg_element}
      role="application"
      aria-label={svg_aria_label}
      tabindex="0"
      onfocusin={(event) => {
        pan_zoom.set_focused(true)
        if (!closest_line(event)?.matches(`:focus-visible`)) return
        on_mouse_leave?.()
        line_pointer = `focus`
      }}
      onfocusout={() => {
        pan_zoom.set_focused(false)
        line_pointer = null
      }}
      onpointerdown={pan_zoom.on_pointer_down}
      onpointermove={pan_zoom.on_pointer_move}
      onpointerleave={pan_zoom.on_pointer_move}
      onpointerup={pan_zoom.on_pointer_up}
      onpointercancel={pan_zoom.on_pointer_up}
      onmousedown={pan_zoom.on_mouse_down}
      ondblclick={pan_zoom.reset_view}
      onkeydown={(event) =>
        (event.key === `Escape` && unpin?.()) ||
        on_key_down?.(event) ||
        pan_zoom.on_key_down(event)
      }
      onmouseenter={on_mouse_enter}
      onmouseleave={() => {
        line_pointer = null
        on_mouse_leave?.()
      }}
      onmousemove={handle_mouse_move}
      onclick={(event) => {
        const { suppress_click, drag_start, is_panning } = pan_zoom
        if (event.detail <= 1 && !suppress_click && !drag_start && !is_panning)
          on_mouse_click?.(event)
      }}
      onwheel={pan_zoom.on_wheel}
      style:cursor={pan_zoom.cursor ?? idle_cursor}
      style:touch-action={pan_zoom.touch_action}>
      <!-- Above a flush top marginal strip, below an outer one at the container edge.
        Narrow plots left-align it, clear of the buttons in the corner -->
      <PlotTitle
        config={{ align: frame.width < 500 ? `start` : `middle`, ...frame.title_config }}
        x={title_pad.l}
        y={
          frame.decoration_solution.pad.t -
          title_pad.t -
          reserve_marginal_pad(marginals).t +
          outer_strip_reservation(marginals.top, frame.has_x2)
        }
        width={Math.max(0, frame.width - title_pad.l - title_pad.r)} />
      <!-- Clip path for the chart area, shared by marks and reference lines -->
      <defs>
        <clipPath id={frame.clip_path_id}>
          <rect
            x={frame.pad.l}
            y={frame.pad.t}
            width={frame.chart_width}
            height={frame.chart_height} />
        </clipPath>
      </defs>

      {@render user_content?.(content_ctx)}
      {@render layers?.()}

      <!-- After the marks so the drag rect stays visible over dense points and canvases -->
      <ZoomRect
        start={pan_zoom.drag_start}
        current={pan_zoom.drag_current}
        mode={pan_zoom.drag_mode} />

      <PlotMarginals
        {marginals}
        series={marginal_series}
        width={frame.width}
        height={frame.height}
        pad={frame.pad}
        outer_pad={frame.outside_pad}
        has_axis={marginal_axis_presence(frame.has_x2, frame.has_y2)}
        axes={marginal_axes}
        title_points={frame.axis_title_points}
        id={frame.clip_path_id} />
    </svg>

    {@render overlays?.()}
    {#if line_tooltip && line_anchor}
      <PlotTooltip
        {...line_anchor}
        constrain_to={{ width: frame.width, height: frame.height }}>
        {@html sanitize_label(line_tooltip)}
      </PlotTooltip>
    {/if}
  {/snippet}
  {#snippet after()}
    {@render children?.(content_ctx)}
  {/snippet}
</ChartShell>

<style>
  /* .chart-shell outranks the shell's own background whatever the stylesheet order */
  :global(.chart-shell.plot-frame.dragover) {
    outline: var(--chart-shell-dragover-border);
    outline-offset: -1px;
    background-color: var(--chart-shell-dragover-bg);
  }
  svg {
    width: var(--chart-shell-svg-width);
    height: var(--chart-shell-svg-height);
    max-height: var(--chart-shell-svg-max-height);
    overflow: var(--chart-shell-svg-overflow);
    fill: var(--text-color, currentColor);
    font-weight: var(--chart-shell-font-weight);
    font-size: var(--chart-shell-font-size);
  }
  /* focusable for keyboard pan/zoom: no ring on click, keyboard focus keeps it */
  svg:not(:focus-visible) {
    outline: none;
  }
  /* Marks an Alt+drag rect selected (bars, bins, boxes) */
  svg :global(:is(path.selected-mark, .selected-mark > :is(.iqr-box, .violin-area))) {
    stroke: var(--plot-selected-stroke, currentColor);
    stroke-width: var(--plot-selected-stroke-width, 2px);
    stroke-opacity: 1;
  }
  /* keyboard focus on a plot item: a dashed text-color stroke traces its shape (not the browser's
     bounding-box ring), contrasting any fill and unlike an Alt+drag selection's solid stroke */
  svg :global([tabindex]:focus) {
    outline: none;
  }
  svg
    :global(
      :is(
        path[tabindex]:focus-visible,
        [tabindex]:focus-visible > :is(.marker, .iqr-box, .violin-area),
        .fill-region:focus-visible > path,
        .reference-line:focus-visible line:not([stroke='transparent'])
      )
    ) {
    stroke: var(--plot-focus-stroke, var(--text-color, currentColor));
    stroke-width: 2px;
    stroke-dasharray: 4 2;
    stroke-opacity: 1;
  }
</style>
