<script module lang="ts">
  // Public CSS knobs of every chart (`--histogram-bg`, `--sankey-bg`, …), mapped onto the
  // shell's own variables so its stylesheet isn't duplicated per chart
  const chart_css_defaults: Record<string, string> = {
    width: `100%`,
    height: `auto`,
    // height when neither the caller nor the parent sets one (an explicit height wins)
    'intrinsic-height': `300px`,
    'z-index': `auto`,
    flex: `1`,
    display: `grid`,
    bg: `var(--plot-bg)`,
    'border-radius': `0`,
    'fullscreen-z-index': `var(--z-index-overlay-nav, 100000001)`,
  }
</script>

<script lang="ts">
  import type { ShowControlsProp } from '#lib/controls.ts'
  import EmptyState from 'svelte-widgets/EmptyState.svelte'
  import LiveMessage from 'svelte-widgets/LiveMessage.svelte'
  // Outer shell of every chart (CartesianFrame wraps it): the measured wrapper div, fullscreen
  // mode and the hover-revealed header row.
  import ChartHeaderControls from '#lib/plot/core/components/ChartHeaderControls.svelte'
  import type { Dims } from '#lib/plot/core/components/ChartHeaderControls.svelte'
  import type { PaneToggleProps } from '#lib/overlays/index.ts'
  import type { ExportProps, ExportSources } from 'svelte-widgets/export'
  import type { Snippet } from 'svelte'
  import type { ClassValue, HTMLAttributes } from 'svelte/elements'

  let {
    chart_class,
    css_prefix,
    css_var_fallbacks = {},
    wrapper = $bindable(),
    width = $bindable(0),
    height = $bindable(0),
    fullscreen = $bindable(false),
    require_size = true,
    show_controls,
    corner = true,
    chrome_color,
    controls_toggle_props,
    header_controls,
    export_sources = {},
    export_formats,
    export_filename = css_prefix,
    on_export,
    controls,
    empty = false,
    live_message = ``,
    body,
    children,
    after,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `children`> &
    ExportProps & {
      // Wrapper class the chart is selected by (`sankey`, `treemap`)
      chart_class: ClassValue
      // Prefix of this chart's public CSS variables (`sankey`, `scatter3d`)
      css_prefix: string
      // Per-chart fallbacks for chart_css_defaults entries whose default differs, and further
      // knobs of the chart's own (an empty one leaves the variable without a fallback)
      css_var_fallbacks?: Record<string, string>
      wrapper?: HTMLDivElement
      // The shell's content box (what a padding in the caller's style leaves), 0 until the
      // first layout pass
      width?: number
      height?: number
      fullscreen?: boolean
      // false renders the content before the container is measured (Histogram)
      require_size?: boolean
      show_controls?: ShowControlsProp<`controls` | `fullscreen`>
      corner?: boolean // see ChartHeaderControls
      // Color for the chrome icons, from what the chart paints under the top-right corner. A
      // prop, not a CSS var in `style`: a caller's rest `style` would clobber that.
      chrome_color?: string
      controls_toggle_props?: PaneToggleProps
      header_controls?: Snippet<[Dims]>
      // What the chart can export (its figure and data), offered in the header's export pane
      export_sources?: ExportSources
      // The controls pane receives layout props and visibility; this row owns mode and style.
      controls?: Snippet<[PaneToggleProps, boolean]>
      // No data to plot: the body stays, overlaid with the shared empty-state message
      empty?: boolean
      // Announced to screen readers via a polite live region, e.g. where a keyboard cursor
      // over marks with no focusable element of their own landed
      live_message?: string
      // Chart content, rendered once the container is measured
      body: Snippet
      children?: Snippet<[Dims]>
      after?: Snippet // rendered last, measured or not
    } = $props()

  // own element: an unbound `wrapper` prop resets whenever a parent's spread props re-evaluate
  let root = $state<HTMLDivElement>()

  const css_vars = $derived(
    Object.entries({ ...chart_css_defaults, ...css_var_fallbacks })
      .map(
        ([key, fallback]) =>
          `--chart-shell-${key}: var(--${css_prefix}-${key}${fallback ? `, ${fallback}` : ``});`,
      )
      .join(` `),
  )
  const dims = $derived({ width, height, fullscreen })
</script>

<div
  bind:this={() => root, (node) => (wrapper = root = node)}
  bind:contentRect={null, (box: DOMRectReadOnly) => ({ width, height } = box)}
  {...rest}
  class={[chart_class, `chart-shell`, rest.class, { fullscreen }]}
  style={`${css_vars} ${rest.style ?? ``}`}>
  {#if width && height}
    <ChartHeaderControls
      {dims}
      bind:fullscreen
      wrapper={root}
      {show_controls}
      {corner}
      {chrome_color}
      {controls_toggle_props}
      {header_controls}
      export_pane={{
        sources: export_sources,
        export_formats,
        on_export,
        filename: export_filename,
      }}
      {controls} />
  {/if}
  {#if !require_size || (width && height)}
    {@render body()}
    {@render children?.(dims)}
    {#if empty}<EmptyState overlay />{/if}
  {/if}
  <LiveMessage message={live_message} />
  {@render after?.()}
</div>

<style>
  .chart-shell {
    position: relative;
    width: var(--chart-shell-width);
    height: var(--chart-shell-height);
    contain-intrinsic-height: var(--chart-shell-intrinsic-height);
    /* a flex item's auto minimum would turn that default back into a floor */
    min-height: 0;
    container-type: size; /* enable cqh for panes if explicit height is set */
    z-index: var(--chart-shell-z-index);
    flex: var(--chart-shell-flex);
    display: var(--chart-shell-display);
    /* one cell the chart fills: unlike a flex column, grid tracks also fill an intrinsic height */
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    background: var(--chart-shell-bg);
    border-radius: var(--chart-shell-border-radius);
  }
  /* Every child shares that cell, which makes it the containing block of the overlays (legend,
     tooltip, chrome): placed from the content box like the chart, they stay on it when the shell
     has padding. Unplaced, or with an auto end line, they are placed from the
     padding box */
  .chart-shell > :global(*) {
    grid-area: 1 / 1 / 2 / 2;
  }
  .chart-shell.fullscreen {
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw !important;
    height: 100vh !important;
    /* Must be higher than Structure.svelte's --struct-buttons-z-index. */
    z-index: var(--chart-shell-fullscreen-z-index);
    margin: 0;
    border-radius: 0;
    max-height: none !important;
    overflow: hidden;
    padding-top: var(--plot-fullscreen-padding-top, 2em);
    box-sizing: border-box;
  }
</style>
