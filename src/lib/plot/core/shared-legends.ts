import type { LegendItem } from '#lib/plot/core/types.ts'

// One plot's part in a legend shared by several: its entries and what acting on one does to it
export type LegendSource = {
  anchor: Element | undefined // where the plot is, as entries list in reading order
  items: readonly LegendItem[]
  toggle: (item: LegendItem) => void
  hover: (item: LegendItem | null) => void
  on_listed: (listed: boolean) => void // whether a SharedLegend lists the entries
}
type SharedLegendState = {
  sources: Set<LegendSource>
  listeners: Set<(sources: LegendSource[]) => void>
  notifying: boolean
}

// By shared name. On globalThis, as every notebook widget loads its own copy of this module.
const registry_key = Symbol.for(`matterviz.shared_legends`)
const page = globalThis as { [registry_key]?: Map<string, SharedLegendState> }
page[registry_key] ??= new Map()
const shared_legends = page[registry_key]

const state_of = (name: string): SharedLegendState => {
  const state = shared_legends.get(name) ?? {
    sources: new Set(),
    listeners: new Set(),
    notifying: false,
  }
  shared_legends.set(name, state)
  return state
}

// Tell the listeners once for all plots changing together
const notify = (state: SharedLegendState): void => {
  if (state.notifying) return
  state.notifying = true
  queueMicrotask(() => {
    state.notifying = false
    const sources = [...state.sources]
      .map((source) => ({ source, rect: source.anchor?.getBoundingClientRect() }))
      .toSorted(
        ({ rect: rect_1 }, { rect: rect_2 }) =>
          (rect_1?.top ?? 0) - (rect_2?.top ?? 0) || (rect_1?.left ?? 0) - (rect_2?.left ?? 0),
      )
      .map(({ source }) => source)
    for (const listener of state.listeners) listener(sources)
    for (const source of sources) source.on_listed(state.listeners.size > 0)
  })
}

// Add a plot's part to a shared legend. Returns the cleanup taking it out again.
export function add_legend_source(name: string, source: LegendSource): () => void {
  const state = state_of(name)
  state.sources.add(source)
  notify(state)
  return () => {
    state.sources.delete(source)
    notify(state)
  }
}

// Call `listener` with the plots sharing a legend, soon and whenever they change. Returns the
// cleanup.
export function watch_legend_sources(
  name: string,
  listener: (sources: LegendSource[]) => void,
): () => void {
  const state = state_of(name)
  state.listeners.add(listener)
  notify(state)
  return () => {
    state.listeners.delete(listener)
    notify(state)
  }
}
