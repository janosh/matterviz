// Space group numbers of structures, found by moyo off-thread with the in-browser symmetry
// analysis (sites told apart by element, oxidation state and occupancy, coincident partial
// sites merged), for the plots that count space groups (SpacegroupBarPlot, SpacegroupSunburst).
import { to_structure_entries, type StructureInput } from '#lib/plot/core/structure-input.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import { getAbortSignal } from 'svelte'
import { html_to_text, to_error } from 'svelte-widgets/utils'
import { analyze_structure_symmetry } from './analyze.ts'
import { count_spacegroups, type SpacegroupData } from './spacegroups.ts'

// One analysis per structure object, shared by every plot on the page and by a batch that
// supersedes the one it started in. Structures count as immutable here (an in-place edit
// keeps the old number) and use moyo's default symprec. A failure is not kept, so it retries.
const number_of = new WeakMap<AnyStructure, Promise<number>>()

const analyze_number = async (structure: AnyStructure): Promise<number> => {
  // a slab's or wire's 3D space group would count symmetry its vacuum direction lacks
  if (!(`lattice` in structure) || structure.lattice.pbc.some((periodic) => !periodic)) {
    throw new Error(`space groups need a structure periodic along a, b and c`)
  }
  return (await analyze_structure_symmetry(structure)).number
}

export function structure_spacegroup(structure: AnyStructure): Promise<number> {
  let number = number_of.get(structure)
  if (!number) {
    number = analyze_number(structure)
    number_of.set(structure, number)
    number.catch(() => number_of.delete(structure))
  }
  return number
}

// The first few of many items, e.g. `"a", "b" and 3 more`, so a notice stays readable
const MAX_LISTED = 5
const listing = (items: readonly string[], separator: string): string => {
  const more = items.length > MAX_LISTED ? ` and ${items.length - MAX_LISTED} more` : ``
  return items.slice(0, MAX_LISTED).join(separator) + more
}

// Counts per space group number of `data` plus the space groups of `structures`, for the
// plots that count them. Call during component init. A batch's results land together, so a
// plot never shows (nor a static export captures) a partial count, and `computing` already
// reads true on the first paint. Unparsable `data` entries and structures moyo rejects are
// named in `error` instead of failing the plot.
export function create_spacegroup_counts(
  data: () => SpacegroupData,
  structures: () => StructureInput | undefined,
) {
  const entries = $derived(to_structure_entries(structures()))
  let analyzed = $state.raw<{
    source?: typeof entries
    numbers: number[]
    failures: string[]
  }>({ numbers: [], failures: [] })
  // the batch that landed answers the current structures
  const ready = $derived(analyzed.source === entries)
  const computing = $derived(entries.length > 0 && !ready)
  $effect(() => {
    const source = entries
    const signal = getAbortSignal() // set once newer structures supersede this batch
    const requests = source.map(({ label, structure }) =>
      structure_spacegroup(structure).catch(
        (exc: unknown) => `${html_to_text(label)}: ${to_error(exc).message}`,
      ),
    )
    void Promise.all(requests).then((results) => {
      if (signal.aborted) return
      analyzed = {
        source,
        numbers: results.filter((result) => typeof result === `number`),
        failures: results.filter((result) => typeof result === `string`),
      }
    })
  })
  const counted = $derived(count_spacegroups(data()))
  const counts = $derived.by(() => {
    if (!ready) return counted.counts
    const merged = new Map(counted.counts)
    for (const num of analyzed.numbers) merged.set(num, (merged.get(num) ?? 0) + 1)
    return merged
  })
  const error = $derived.by(() => {
    const invalid = [...counted.invalid].map((raw) => JSON.stringify(raw))
    const failures = ready ? analyzed.failures : []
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
      return computing
    },
    get error(): string | undefined {
      return error
    },
  }
}
