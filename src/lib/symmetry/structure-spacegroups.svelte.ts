// Space group numbers of structures, found by moyo off-thread with the in-browser symmetry
// analysis (sites told apart by element, oxidation state and occupancy, coincident partial
// sites merged), for the plots that count space groups (SpacegroupBarPlot, SpacegroupSunburst).
import { create_structure_batch } from '#lib/plot/core/structure-batch.svelte.ts'
import { to_structure_entries, type StructureInput } from '#lib/plot/core/structure-input.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import { lattice_pbc_or_throw } from '#lib/structure/neighbor-list.ts'
import { analyze_structure_symmetry } from './analyze.ts'
import { count_spacegroups, type SpacegroupData } from './spacegroups.ts'

// One analysis per structure object, shared by every plot on the page and by a batch that
// supersedes the one it started in. Structures count as immutable here (an in-place edit
// keeps the old number) and use moyo's default symprec. A failure is not kept, so it retries.
// It runs while any caller waits without having aborted: the last abort drops it from the
// symmetry worker, a microtask later, so a superseding batch joins it first.
type Analysis = { number: Promise<number>; controller: AbortController; waiters: number }
const analyses = new WeakMap<AnyStructure, Analysis>()

// Drops a structure's analysis unless a newer one replaced it
const forget = (structure: AnyStructure, analysis: Analysis): void => {
  if (analyses.get(structure) === analysis) analyses.delete(structure)
}

const start_analysis = (structure: AnyStructure): Analysis => {
  const controller = new AbortController()
  const number = (async () => {
    // a slab's or wire's 3D space group would count symmetry its vacuum direction lacks. Read
    // as the neighbor search reads it: a lattice without a valid pbc throws naming it
    if (lattice_pbc_or_throw(structure).some((periodic) => !periodic)) {
      throw new Error(`space groups need a structure periodic along a, b and c`)
    }
    return (await analyze_structure_symmetry(structure, {}, controller.signal)).number
  })()
  const analysis = { number, controller, waiters: 0 }
  analyses.set(structure, analysis)
  number.catch(() => forget(structure, analysis))
  return analysis
}

export function structure_spacegroup(
  structure: AnyStructure,
  signal?: AbortSignal,
): Promise<number> {
  // an already-aborted caller never sees an abort event, so it would hold its share forever
  if (signal?.aborted)
    return Promise.reject(new DOMException(`This operation was aborted`, `AbortError`))
  const analysis = analyses.get(structure) ?? start_analysis(structure)
  analysis.waiters++
  signal?.addEventListener(
    `abort`,
    () => {
      analysis.waiters--
      queueMicrotask(() => {
        if (analysis.waiters) return
        forget(structure, analysis) // later callers start anew rather than join the aborted one
        analysis.controller.abort()
      })
    },
    { once: true },
  )
  return analysis.number
}

// The first few of many items, e.g. `"a", "b" and 3 more`, so a notice stays readable
const MAX_LISTED = 5
const listing = (items: readonly string[], separator: string): string => {
  const more = items.length > MAX_LISTED ? ` and ${items.length - MAX_LISTED} more` : ``
  return items.slice(0, MAX_LISTED).join(separator) + more
}

// Counts per space group number of `data` plus the space groups of `structures`, for the
// plots that count them. Call during component init. Structure counts are those of the last
// whole batch landed (create_structure_batch), so a plot never shows a partial count. Unparsable
// `data` entries and structures moyo rejects are named in `error` instead of failing the plot.
export function create_spacegroup_counts(
  data: () => SpacegroupData,
  structures: () => StructureInput | undefined,
) {
  const entries = $derived(to_structure_entries(structures()))
  const batch = create_structure_batch(() => entries, structure_spacegroup)
  const counted = $derived(count_spacegroups(data()))
  const counts = $derived.by(() => {
    const merged = new Map(counted.counts)
    for (const { data: num } of batch.results) merged.set(num, (merged.get(num) ?? 0) + 1)
    return merged
  })
  const error = $derived.by(() => {
    const invalid = [...counted.invalid].map((raw) => JSON.stringify(raw))
    const { failures } = batch
    return (
      [
        invalid.length > 0 && `Unrecognized space groups: ${listing(invalid, `, `)}`,
        failures.length > 0 && listing(failures, `; `),
      ]
        .filter(Boolean)
        .join(`; `) || undefined
    )
  })
  return {
    get counts(): ReadonlyMap<number, number> {
      return counts
    },
    get computing(): boolean {
      return batch.computing
    },
    get error(): string | undefined {
      return error
    },
  }
}
