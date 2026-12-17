// Shared hover state of chart components.

import { focus_left } from '#lib/plot/core/interactions.ts'
import { TooltipPin } from '#lib/tooltip/pin.svelte.ts'
import { untrack } from 'svelte'

// A data swap or a hidden series fires no pointer event, so a hover whose item is gone would
// linger (and the host's on_*_hover never hear null). Runs `clear` once `is_stale` turns truthy.
// Creates an $effect, so it must be called during component init.
export function clear_stale_hover(is_stale: () => unknown, clear: () => void): void {
  $effect.pre(() => {
    if (is_stale()) untrack(clear)
  })
}

// Hover and pinned-tooltip state of a chart whose marks are DOM nodes (bars, bins, boxes). A
// mark is named by indices only, so the tooltip follows new data and closes once its mark is
// gone or hidden (`info` returns null). Creates $effects, so call it during component init.
export function create_mark_hover<Mark extends Named, Info, Named = Mark>(opts: {
  key: (mark: Named) => unknown // names the mark (see TooltipPin)
  enabled: (mark: Mark) => boolean // whether a click pins its tooltip
  info: (mark: Mark) => Info | null // what the tooltip shows
  set_hovered: (hovered: boolean) => void
  on_clear: (left: Mark | null) => void // the hover ended; null when no mark was hovered
}) {
  let mark = $state.raw<Mark | null>(null)
  const pin = new TooltipPin<Mark, Named>(opts)
  const shown = $derived(pin.shown(mark))
  const info = $derived(shown && opts.info(shown))
  const clear = (): void => {
    opts.on_clear(mark)
    mark = null
  }
  // the shown mark's info is at hand: only a mark hovered beside a pinned one is read anew
  clear_stale_hover(() => mark && !(pin.same(shown, mark) ? info : opts.info(mark)), clear)
  clear_stale_hover(() => pin.value && !info, pin.unpin)
  const toggle_pin = () => pin.toggle(mark)
  return {
    pin,
    toggle_pin,
    frame_events: {
      on_mouse_click: toggle_pin,
      unpin: pin.unpin,
      on_mouse_leave: () => {
        opts.set_hovered(false)
        clear()
      },
    },
    get info() {
      return info
    },
    // Pointer moves within one mark keep its object, so its lit styles and tooltip don't re-run
    set: (next: Mark): void => {
      opts.set_hovered(true)
      if (JSON.stringify(next) !== JSON.stringify(mark)) mark = next
    },
    clear,
    clear_on_focus_exit: (event: FocusEvent & { currentTarget: SVGElement }) =>
      focus_left(event, event.currentTarget.ownerSVGElement) && clear(),
    lit: (named: Named): boolean => pin.lit(named, mark),
  }
}
