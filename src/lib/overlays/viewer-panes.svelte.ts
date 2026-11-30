import { untrack } from 'svelte'
import type { SvelteSet } from 'svelte/reactivity'

// A pane's pin state as a plain prop: unlike a binding it passes through ...rest spreads
export type PanePin = { get: () => boolean; set: (pinned: boolean) => void }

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
  const set_pane_open = (pane: Pane, open: boolean): void => {
    if (open) active.set(pane)
    else {
      pinned().delete(pane)
      if (active.get() === pane) active.set(null)
    }
  }
  return {
    is_pane_open: (pane: Pane): boolean => active.get() === pane || pinned().has(pane),
    set_pane_open,
    // setter half of a `bind:pane_open` pair
    pane_setter: (pane: Pane) => (open: boolean) => set_pane_open(pane, open),
    pin_of: (pane: Pane): PanePin => ({
      get: () => pinned().has(pane),
      // an unpinned pane stays open as the focused one, without re-pinning on the way
      set: (pin) => {
        if (pin) pinned().add(pane)
        else {
          pinned().delete(pane)
          seen = pane
          active.set(pane)
        }
      },
    }),
  }
}
