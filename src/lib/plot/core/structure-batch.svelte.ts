// An async analysis of every structure a plot is given (space groups, XRD patterns), run off
// the render in batches that land whole, so a plot never shows (nor a static export waiting on
// its aria-busy captures) a partial result. Newer structures or a new `key` (the analysis'
// options) abort the batch in flight. Structures the analysis rejects are named in `failures`
// instead of failing the plot. Call during component init.
import type { StructureEntry } from '#lib/plot/core/structure-input.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import { getAbortSignal } from 'svelte'
import { html_to_text, to_error } from 'svelte-widgets/utils'

export function create_structure_batch<Data>(
  // must keep its identity until the structures change (a $derived), or every read restarts
  entries: () => readonly StructureEntry[],
  analyze: (structure: AnyStructure, signal: AbortSignal) => Promise<Data>,
  key: () => string = () => ``,
) {
  let landed = $state.raw<{
    source?: readonly StructureEntry[]
    key?: string
    results: (StructureEntry & { data: Data })[]
    failures: string[]
  }>({ results: [], failures: [] })
  // derived, not set in the effect, so it already reads true on the first paint
  const current = $derived(landed.source === entries() && landed.key === key())
  const computing = $derived(entries().length > 0 && !current)
  // The last landed batch, whole, until the next lands: never a mix of two, so a count over
  // them stays one consistent set. None under another key or without structures.
  const results = $derived(entries().length > 0 && landed.key === key() ? landed.results : [])
  $effect(() => {
    const [source, request_key] = [entries(), key()]
    const signal = getAbortSignal() // aborted once newer structures or a new key supersede it
    const requests = source.map(async (entry) => {
      try {
        return { ...entry, data: await analyze(entry.structure, signal) }
      } catch (exc) {
        return `${html_to_text(entry.label)}: ${to_error(exc).message}`
      }
    })
    void Promise.all(requests).then((settled) => {
      if (signal.aborted) return
      landed = {
        source,
        key: request_key,
        results: settled.filter((result) => typeof result !== `string`),
        failures: settled.filter((result) => typeof result === `string`),
      }
    })
  })
  return {
    get results() {
      return results
    },
    get failures(): readonly string[] {
      return current ? landed.failures : []
    },
    get computing(): boolean {
      return computing
    },
  }
}
