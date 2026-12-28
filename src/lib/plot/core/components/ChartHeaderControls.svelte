<script lang="ts" module>
  // Live size and fullscreen state passed to header_controls/children snippets
  export type Dims = { height: number; width: number; fullscreen: boolean }
  // show_controls of a figure whose only chrome is the export button
  export const EXPORT_ONLY = { hidden: [`fullscreen`] } as const
</script>

<script lang="ts">
  import { normalize_show_controls, shows_fullscreen_toggle } from '#lib/controls.ts'
  import type { ShowControlsProp } from '#lib/controls.ts'
  import { tooltip } from 'svelte-widgets/attachments'
  import { figure_sources } from 'svelte-widgets/export'
  import ExportPane from '#lib/io/ExportPane.svelte'
  import FullscreenButton from '#lib/layout/FullscreenButton.svelte'
  import type { PaneToggleProps } from '#lib/overlays/index.ts'
  import type { ComponentProps, Snippet } from 'svelte'

  // Hover-revealed header row of ChartShell (caller buttons, export
  // pane, controls toggle, fullscreen button), a direct child of the wrapper revealing it.
  // Figures with no other chrome mount it for the export pane alone (see EXPORT_ONLY).
  let {
    dims = { width: 0, height: 0, fullscreen: false },
    fullscreen = $bindable(false),
    wrapper,
    show_controls,
    corner = false,
    chrome_color,
    controls_toggle_props,
    header_controls,
    export_pane,
    controls,
  }: {
    dims?: Dims // only read by header_controls
    fullscreen?: boolean
    wrapper?: HTMLDivElement
    show_controls?: ShowControlsProp<`controls` | `fullscreen`>
    // Tucked into the corner with tighter spacing, buttons taking chrome_color
    corner?: boolean
    chrome_color?: string
    controls_toggle_props?: PaneToggleProps
    header_controls?: Snippet<[Dims]>
    // Every chart's one export entry point (hidden when no format is offered). Its images
    // show the element this row sits in unless `sources` says otherwise; `sources` also
    // carries the chart's data (CSV, JSON).
    export_pane?: ComponentProps<typeof ExportPane>
    // The controls pane receives layout props and visibility; this row owns mode and style.
    controls?: Snippet<[PaneToggleProps, boolean]>
  } = $props()

  let row = $state<HTMLDivElement>()
  const own_figure = figure_sources(() => row?.parentElement)
  const controls_config = $derived(normalize_show_controls(show_controls))
  const show_toggle = $derived(shows_fullscreen_toggle(controls_config))
  // ControlPane positions its toggle absolutely by default; static joins the header flex row
  const toggle_props = $derived({
    ...controls_toggle_props,
    style: `position: static; ${controls_toggle_props?.style ?? ``}`,
  })
</script>

<div
  bind:this={row}
  data-export-exclude
  data-overlay-parts=":scope > button"
  class={[`header-controls`, controls_config.class, { corner }]}
  {@attach tooltip({ delegate: `[title]` })}
  style={controls_config.style}
  style:--chart-chrome-color={chrome_color}>
  {#if controls_config.mode !== `never`}
    {@render header_controls?.(dims)}
    {#if export_pane}
      <ExportPane
        {...export_pane}
        sources={{ ...own_figure, ...export_pane.sources }}
        toggle_props={{ title: `Export`, ...export_pane.toggle_props }} />
    {/if}
  {/if}
  {@render controls?.(toggle_props, controls_config.visible(`controls`))}
  {#if fullscreen || show_toggle}
    <FullscreenButton bind:fullscreen hidden={!show_toggle} {wrapper} />
  {/if}
</div>

<style>
  .header-controls {
    /* a step below the 3D viewers' chrome: 16px icons dwarfed the 12px tick labels */
    --icon-size: calc(0.8 * var(--ctrl-btn-icon-size, 1rem));
    position: absolute;
    top: var(--viewer-buttons-top, var(--ctrl-btn-top, 1ex));
    right: var(--fullscreen-btn-right, 4px);
    z-index: var(--fullscreen-btn-z-index, 10);
    display: flex;
    align-items: center;
    /* icons ~9px apart like the 3D viewers' chrome, also in the corner */
    gap: var(--chart-chrome-gap, 4px);
    opacity: 0;
    transition:
      opacity 0.2s,
      background-color 0.2s;
  }
  /* in the corner the chrome floats over the chart, not across cell boundaries and labels */
  .header-controls.corner {
    top: var(--ctrl-btn-top, 2px);
    right: var(--fullscreen-btn-right, 2px);
  }
  /* on the buttons, not the row: <button> doesn't inherit `color`, and the controls pane
     (also a child of this row) must keep its own colors */
  .header-controls.corner > :global(button) {
    color: var(--chart-chrome-color, inherit);
  }
  /* sets the icons off from marks and labels they cover, see ViewerChrome */
  .header-controls > :global(button) {
    backdrop-filter: blur(4px);
  }
  /* Center in the fullscreen band unless the row is taller. A transform would anchor fixed
     panes to the row instead of the viewport. */
  :global(.chart-shell.fullscreen) > .header-controls {
    position: fixed;
    inset-block: 0 calc(100% - var(--plot-fullscreen-padding-top, 2em));
    align-self: safe center;
  }
  /* lifted while its pane is open, else a chart further down paints over a dragged pane */
  .header-controls:has(:global(.draggable-pane.pane-open)) {
    z-index: var(--z-index-viewer-pane-open, 12);
  }
  .header-controls.always-visible,
  :global(:hover) > .header-controls,
  .header-controls:focus-within,
  .header-controls:has(:global(.pane-open)),
  .header-controls:has(:global([aria-expanded='true'])) {
    opacity: 1;
  }
  @media (hover: none) {
    .header-controls.hover-visible {
      opacity: 1;
    }
  }
  @media (pointer: coarse) {
    .header-controls {
      --pane-toggle-padding: 5pt 4px;
      --fullscreen-btn-padding: 7pt 4px;
      gap: 0;
      /* the taller buttons grow into the edge, not over the marks below */
      &:not(.corner) {
        margin-block: -8px;
      }
      > :global(button) {
        min-width: 24px;
        min-height: 32px;
      }
    }
  }
</style>
