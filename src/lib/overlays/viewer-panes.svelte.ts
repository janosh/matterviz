import { untrack } from 'svelte'
import type { SvelteSet } from 'svelte/reactivity'

// A viewer's floating panes: the focused one (its bindable `active_pane`) plus the pinned
// ones, which stay open beside it until closed. `opens_pinned` panes pin whenever they
// become active, host writes to `active_pane` included. Call during component init.
export const create_viewer_panes = <Pane extends string>(
  active: { get: () => Pane | null; set: (pane: Pane | null) => void },
  pinned: () => SvelteSet<Pane>,
  opens_pinned: readonly Pane[] = [],
) => {
  let seen: Pane | null = null
  $effect.pre(() => {
    const pane = active.get()
    if (pane === seen) return
    seen = pane
    if (pane && opens_pinned.includes(pane)) untrack(() => pinned().add(pane))
  })
  const is_pane_open = (pane: Pane): boolean => active.get() === pane || pinned().has(pane)
  const set_pane_open = (pane: Pane, open: boolean): void => {
    if (open) active.set(pane)
    else {
      pinned().delete(pane)
      if (active.get() === pane) active.set(null)
    }
  }
  return {
    is_pane_open,
    set_pane_open,
    // setter halves of `bind:pane_open` and `bind:persistent` pairs
    pane_setter: (pane: Pane) => (open: boolean) => set_pane_open(pane, open),
    // an unpinned pane stays open as the focused one, without re-pinning on the way
    pin_setter: (pane: Pane) => (pin: boolean) => {
      if (pin) pinned().add(pane)
      else {
        pinned().delete(pane)
        seen = pane
        active.set(pane)
      }
    },
  }
}
