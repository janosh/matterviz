<script lang="ts">
  import { tick, type ComponentProps, type Snippet } from 'svelte'
  import DraggablePane from 'svelte-widgets/DraggablePane.svelte'
  import { viewer_keydown } from 'svelte-widgets/attachments'
  import type { IconData } from 'svelte-widgets/icons'
  import ShortcutsList from 'svelte-widgets/ShortcutsList.svelte'
  import { is_typing_event, matches_shortcut } from 'svelte-widgets/shortcuts'
  import { host } from '#lib/host.ts'
  import { SHORTCUTS, shortcut_entries, type ShortcutScope } from '#lib/shortcuts.ts'
  import type { PanePin } from './viewer-panes.svelte.ts'

  let {
    open = $bindable(false),
    pane = $bindable(null),
    persistent = false,
    pin,
    pane_name,
    class_prefix,
    toggle_props = {},
    pane_props = {},
    closed_icon,
    max_width,
    position = host.pane_position,
    resize = `both`,
    shortcut_scopes,
    children,
    ...rest
  }: Omit<
    ComponentProps<typeof DraggablePane>,
    `children` | `closed_icon` | `toggle_btn` | `has_been_dragged` | `dragging`
  > & {
    pane_name: string
    class_prefix: string
    closed_icon: IconData
    pin?: PanePin // the owning viewer's pin state, overrides `persistent`
    // The owning viewer's keyboard shortcuts, listed at the bottom of the pane
    shortcut_scopes?: readonly ShortcutScope[]
    children?: Snippet
  } = $props()

  // Leave room for the pane's protruding control tab plus a small inset on both sides.
  const container_width_reserve_px = 32
  // A pane the user moved or resized has left its anchor: it keeps only the caller's cap, so a
  // resize can widen it past the default 450px fit to its viewer
  let has_been_dragged = $state(false)

  // Only the pane listing this viewer's shortcuts owns the help chord.
  function shortcut_help(list: HTMLDetailsElement) {
    const viewer = list.closest<HTMLElement>(`[role="application"], [role="img"]`)
    if (!viewer) return
    const chords = SHORTCUTS.help.keys.split(` `)
    return viewer_keydown((event) => {
      if (
        event.repeat ||
        is_typing_event(event) ||
        !chords.some((key) => matches_shortcut(event, key))
      )
        return false
      open = true
      list.open = true
      // Reveal the first row in a long pane without scrolling the surrounding page.
      void tick().then(() => {
        list.querySelector(`summary`)?.focus({ preventScroll: true })
        const content = list.parentElement
        if (content)
          content.scrollTop +=
            list.getBoundingClientRect().top - content.getBoundingClientRect().top
      })
      return true
    })(viewer)
  }
</script>

<DraggablePane
  bind:open
  bind:pane
  bind:has_been_dragged
  bind:persistent={
    () => pin?.get() ?? persistent, (pinned) => (pin ? pin.set(pinned) : (persistent = pinned))
  }
  toggle_props={{
    title: `${open ? `Close` : `Open`} ${pane_name}`,
    ...toggle_props,
    class: [`${class_prefix}-toggle`, `viewer-pane-toggle`, toggle_props.class],
  }}
  pane_props={{
    ...pane_props,
    // a pane floats over its viewer: never part of the figure the viewer exports
    'data-export-exclude': true,
    class: [
      `${class_prefix}-pane`,
      `viewer-pane`,
      pane_props.class,
      open && `viewer-pane-open`,
    ],
  }}
  {closed_icon}
  max_width={
    position === `fixed` || has_been_dragged
      ? max_width
      : `min(${max_width ?? `450px`}, max(100cqw - ${container_width_reserve_px}px, var(--viewer-pane-min-width, 0px)))`
  }
  {position}
  {resize}
  {...rest}>
  {@render children?.()}
  {#if shortcut_scopes}
    <ShortcutsList
      shortcuts={shortcut_entries(shortcut_scopes, host.fullscreen)}
      aria-keyshortcuts={SHORTCUTS.help.keys}
      {@attach shortcut_help} />
  {/if}
</DraggablePane>

<style>
  :global(.viewer-pane .shortcuts-list dt) {
    text-align: left !important; /* ShortcutsList sets right alignment inline */
  }
  /* Absolute panes (the default) scroll with the page, so a pane taller than the screen
     would be unreadable on touch: cap it here. DraggablePane sets a tighter inline cap at
     phone widths, under clipping hosts and on fixed panes. */
  :global(.draggable-pane.viewer-pane-open) {
    --pane-viewport-clamp: calc(100dvh - 4em);
  }
  /* finger-sized toggles and drag/reset/close tab on touch screens; icons keep their size */
  @media (pointer: coarse) {
    :global(button.viewer-pane-toggle) {
      min-width: 32px;
      min-height: 32px;
    }
    :global(.draggable-pane.viewer-pane-open > .control-tab) {
      font-size: 1.5em;
    }
  }
</style>
