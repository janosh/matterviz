<script lang="ts">
  import { shows_fullscreen_toggle, type ShowControlsState } from '#lib/controls.ts'
  // Shared control-buttons row (filename chip + snippet buttons/panes + fullscreen toggle) that
  // viewers render as a direct child of their root; themed via neutral --viewer-* CSS vars.
  // Full-width sequence viewers use SequenceControlBar instead.
  import type { Snippet } from 'svelte'
  import { createAttachmentKey } from 'svelte/attachments'
  import { tooltip } from 'svelte-widgets/attachments'
  import FullscreenButton from './FullscreenButton.svelte'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    controls_config,
    filename,
    fullscreen = $bindable(false),
    fullscreen_bg_css_var = `--fullscreen-bg`,
    on_fullscreen_change,
    wrapper,
    children,
    ...rest
  }: HTMLAttributes<HTMLElement> & {
    controls_config: ShowControlsState
    filename?: string
    fullscreen?: boolean
    fullscreen_bg_css_var?: string
    on_fullscreen_change?: (fullscreen: boolean) => void
    wrapper?: HTMLDivElement
    children?: Snippet // viewer-specific panes and controls, before the fullscreen toggle
  } = $props()

  // Styled tooltip (reads the button's title attr), forwarded as a spreadable attachment
  const tooltip_attachment = { [createAttachmentKey()]: tooltip() }
  const show_toggle = $derived(shows_fullscreen_toggle(controls_config))
</script>

<section
  {...rest}
  data-export-exclude
  class={[`control-buttons`, controls_config.class, rest.class]}
  style={[rest.style, controls_config.style].filter(Boolean).join(`; `)}
>
  {#if filename && controls_config.visible(`filename`)}
    <span class="filename">{filename}</span>
  {/if}

  {#if controls_config.mode !== `never`}
    {@render children?.()}
  {/if}

  {#if fullscreen || show_toggle}
    <FullscreenButton
      bind:fullscreen
      hidden={!show_toggle}
      {wrapper}
      bg_css_var={fullscreen_bg_css_var}
      on_change={on_fullscreen_change}
      {...tooltip_attachment}
    />
  {/if}
</section>

<style>
  section.control-buttons {
    position: absolute;
    display: flex;
    top: var(--viewer-buttons-top, var(--ctrl-btn-top, 1ex));
    right: var(--viewer-buttons-right, var(--ctrl-btn-right, 1ex));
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
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.2s ease;
    align-items: var(--viewer-buttons-align, center);
    /* always: visible; hover: visible while the parent viewer is hovered/focused; never: hidden */
    &.always-visible,
    :global(:is(:hover, :focus-within)) > &.hover-visible {
      opacity: 1;
      pointer-events: auto;
    }
    /* no hover on touch screens: the row would otherwise be unreachable */
    @media (hover: none) {
      &.hover-visible {
        opacity: 1;
        pointer-events: auto;
      }
    }
    /* Fingers need ~32px targets; the icons keep their size, only the hit area grows.
       The filename gives way first so the row never pushes past the viewer edge. */
    @media (pointer: coarse) {
      > :global(button) {
        min-width: 32px;
        min-height: 32px;
      }
    }
    /* menu buttons in the row take its padding, so all icons sit the same distance apart */
    > :global(button),
    > :global(.view-mode-control > button) {
      padding: var(--viewer-buttons-btn-padding, 4px);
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
    :global(button:hover) {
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
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
