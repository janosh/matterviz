<script lang="ts">
  import { shows_fullscreen_toggle, type ShowControlsState } from '#lib/controls.ts'
  // Shared control-buttons row (filename chip + snippet buttons/panes + fullscreen toggle) that
  // viewers render as a direct child of their root; themed via neutral --viewer-* CSS vars.
  // Full-width sequence viewers use SequenceControlBar instead.
  import type { Snippet } from 'svelte'
  import { tooltip } from 'svelte-widgets/attachments'
  import FullscreenButton from './FullscreenButton.svelte'
  import MiddleEllipsis from './MiddleEllipsis.svelte'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    controls_config,
    filename,
    fullscreen = $bindable(false),
    on_fullscreen_change,
    wrapper,
    children,
    ...rest
  }: HTMLAttributes<HTMLElement> & {
    controls_config: ShowControlsState
    filename?: string
    fullscreen?: boolean
    on_fullscreen_change?: (fullscreen: boolean) => void
    wrapper?: HTMLDivElement
    children?: Snippet // viewer-specific panes and controls, before the fullscreen toggle
  } = $props()

  const show_toggle = $derived(shows_fullscreen_toggle(controls_config))
</script>

<section
  {...rest}
  data-export-exclude
  data-overlay-parts=":scope > button, :scope > .view-mode-control > button"
  class={[`control-buttons`, controls_config.class, rest.class]}
  {@attach tooltip({ delegate: `[title]` })}
  style={[rest.style, controls_config.style].filter(Boolean).join(`; `)}>
  {#if filename && controls_config.visible(`filename`)}
    <span class="filename"><MiddleEllipsis text={filename} /></span>
  {/if}

  {#if controls_config.mode !== `never`}
    {@render children?.()}
  {/if}

  {#if fullscreen || show_toggle}
    <FullscreenButton
      bind:fullscreen
      hidden={!show_toggle}
      {wrapper}
      on_change={on_fullscreen_change} />
  {/if}
</section>

<style>
  section.control-buttons {
    position: absolute;
    display: flex;
    top: var(--viewer-buttons-top, var(--ctrl-btn-top, var(--viewer-inset, 1ex)));
    right: var(--viewer-buttons-right, var(--ctrl-btn-right, var(--viewer-inset, 1ex)));
    /* the buttons' own 4px padding spaces the icons ~9px apart */
    gap: var(--viewer-buttons-gap, 1px);
    z-index: var(--viewer-buttons-z-index, var(--z-index-overlay-controls, 100000000));
    /* own compositing layer, or WKWebView paints the canvas over this (see app.css) */
    will-change: transform;
    /* but not under an open pane: a fixed one (notebook hosts) would take this layer as its
       containing block and land offset by the toolbar's position. It has its own layer. */
    &:has(:global(.draggable-pane.pane-open)) {
      will-change: auto;
    }
    transition: opacity 0.2s ease;
    align-items: var(--viewer-buttons-align, center);
    border-radius: var(--border-radius, 3pt);
    @media (hover: hover) {
      :global(:not(:hover, :focus-within)) > &.hover-visible:not(:has(:global(.pane-open))) {
        opacity: 0;
        pointer-events: none;
      }
    }
    /* Fingers need larger targets, which grow in height: 24px wide keeps the icons ~9px apart.
       The filename gives way first so the row never pushes past the viewer edge. */
    @media (pointer: coarse) {
      gap: 1px;
      > :global(button) {
        min-width: 24px;
        min-height: 32px;
      }
      /* they reach past the row, whose icons then sit as close to the top as to the side */
      > :global(:is(button, .view-mode-control)) {
        margin-block: var(--viewer-buttons-btn-margin, -4px);
      }
    }
    /* menu buttons in the row take its padding, so all icons sit the same distance apart */
    > :global(button),
    > :global(.view-mode-control > button) {
      padding: var(--viewer-buttons-btn-padding, 4px);
      /* sets the icons off from what they cover. Not on the row: a backdrop-filter there would
         anchor fixed panes to it. */
      backdrop-filter: blur(4px);
    }
    > :global(button) {
      background-color: transparent;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: var(--border-radius, 3pt);
      font-size: var(--ctrl-btn-icon-size, 1rem);
    }
    > :global(:is(button, .fullscreen-btn) svg),
    > :global(.view-mode-control > button svg) {
      width: var(--viewer-buttons-icon-size, var(--ctrl-btn-icon-size, 1rem));
      height: var(--viewer-buttons-icon-size, var(--ctrl-btn-icon-size, 1rem));
    }
    /* not the buttons of panes opened from here, which have their own */
    :global(button:hover:not(:where(.draggable-pane *))) {
      background-color: var(
        --viewer-buttons-hover-bg,
        color-mix(in srgb, currentColor 8%, transparent)
      );
      color: var(--viewer-buttons-hover-color, currentColor);
    }
  }
  .filename {
    font-size: 0.9em;
    background: var(--code-bg, rgba(0, 0, 0, 0.1));
    padding: 3pt 6pt;
    border-radius: 3pt;
    max-width: 200px;
    flex: 0 1 auto;
    min-width: 0;
  }
</style>
