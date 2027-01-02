<script lang="ts">
  // Root element of the single-scene viewers (BrillouinZone, FermiSurface, WulffShape): tracks
  // size and hover, owns the viewer keys, the keyboard walk over scene marks (see KeyWalk) and
  // the wheel gate, and stacks toolbar, canvas and overlays in one cell. Themed through the
  // viewer's public CSS variables (`--<css_prefix>-width`, …).
  import type { Viewer3DProps } from '#lib/layout/viewer-props.ts'
  import type { TooltipPin } from '#lib/tooltip/pin.svelte.ts'
  import type { HTMLAttributes } from 'svelte/elements'
  import { viewer_keys } from 'svelte-widgets/attachments'
  import LiveMessage from 'svelte-widgets/LiveMessage.svelte'
  import { chain_handlers } from 'svelte-widgets/utils'
  import { reset_scene_cameras } from './camera-reset.ts'
  import { key_walk_root } from './key-walk.svelte.ts'
  import { wheel_zoom_gate } from './wheel-zoom.svelte.ts'

  let {
    css_prefix,
    pin,
    wrapper = $bindable(),
    width = $bindable(0),
    height = $bindable(0),
    hovered = $bindable(false),
    active = false,
    info_pane_open = $bindable(false),
    has_info_pane = false,
    children,
    ...rest
  }: Pick<Viewer3DProps<string, unknown>, `wrapper` | `width` | `height` | `hovered`> &
    HTMLAttributes<HTMLDivElement> & {
      css_prefix: string
      pin: Pick<TooltipPin<unknown>, `unpin`>
      active?: boolean // a pane is open, which lifts the viewer over its neighbors
      info_pane_open?: boolean
      has_info_pane?: boolean // false leaves the `i` key to the host
    } = $props()

  // An unset `--<css_prefix>-<name>` leaves its counterpart invalid, i.e. at the style's fallback
  const css_vars = $derived(
    `height width max-width min-width text-color active-z-index dragover-border dragover-bg`
      .split(` `)
      .map((name) => `--scene-shell-${name}: var(--${css_prefix}-${name});`)
      .join(` `),
  )

  // `f` is owned by FullscreenButton, Escape by the open pane, else it unpins the tooltip
  const keys = viewer_keys(() => ({
    i: () => {
      if (!has_info_pane) return false
      info_pane_open = !info_pane_open
      return true
    },
    r: () => reset_scene_cameras(wrapper),
    Escape: pin.unpin,
  }))
  const key_walk = key_walk_root()
  const wheel_gate = wheel_zoom_gate()
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  role="application"
  tabindex="0"
  bind:this={wrapper}
  bind:contentRect={null, (box: DOMRectReadOnly) => ({ width, height } = box)}
  data-export-backdrop
  {...rest}
  onpointerenter={chain_handlers(() => (hovered = true), rest.onpointerenter)}
  onpointerleave={chain_handlers(() => (hovered = false), rest.onpointerleave)}
  class={[`scene-shell`, rest.class, { active }]}
  style={`${css_vars} ${rest.style ?? ``}`}
  {@attach keys}
  {@attach key_walk.attach}
  {@attach wheel_gate}
  {@attach (shell: HTMLElement) => {
    // the observer first reports after a frame, which would draw with an unfitted camera
    ;({ clientWidth: width, clientHeight: height } = shell)
  }}>
  <LiveMessage message={key_walk.message} />
  {@render children?.()}
</div>

<style>
  .scene-shell {
    position: relative;
    container-type: size;
    height: var(--scene-shell-height, auto);
    contain-intrinsic-height: 500px;
    min-height: 0;
    width: var(--scene-shell-width, 100%);
    max-width: var(--scene-shell-max-width, 100%);
    min-width: var(--scene-shell-min-width, 300px);
    border-radius: var(--scene-border-radius);
    background: var(--scene-bg);
    color: var(--scene-shell-text-color, var(--text-color));
    /* one cell for every child: overlays count from the content box (see Structure.svelte) */
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    > :global(*) {
      grid-area: 1 / 1 / 2 / 2;
    }
  }
  .scene-shell.active {
    z-index: var(--scene-shell-active-z-index, 2);
  }
  .scene-shell:has(:global(.draggable-pane.pane-open)) {
    z-index: var(--z-index-viewer-pane-open, 12);
  }
  .scene-shell:fullscreen {
    overflow: hidden;
  }
  .scene-shell:fullscreen :global(canvas) {
    height: 100vh !important;
    width: 100vw !important;
  }
  .scene-shell.dragover {
    outline: var(--scene-shell-dragover-border, var(--dragover-border));
    outline-offset: -1px;
    background-color: var(--scene-shell-dragover-bg, var(--dragover-bg));
  }
  .scene-shell :global(canvas) {
    user-select: none;
  }
</style>
