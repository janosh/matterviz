// An async analysis of every structure a plot is given (space groups, XRD patterns), run off
// the render in batches that land whole, so a plot never shows (nor a static export waiting on
// its aria-busy captures) a partial result. Until the batch for the current structures and
// `options` lands, the last landed one stays up and `computing` flags it stale, so a plot
// updates in place instead of blanking. Each structure keeps its results for the last few
// option sets, so one more structure computes alone and switching options back (Cu to Mo to
// Cu radiation) reuses them. Structures the analysis rejects are
// named in `failures` instead of failing the plot. Call during component init.
import type { StructureEntry } from '#lib/plot/core/structure-input.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import { untrack } from 'svelte'
import { label_to_text, to_error, value_key } from 'svelte-widgets/utils'

// Runs jobs one at a time: the one in flight finishes and lands, and only the newest of those
// handed over meanwhile runs next, so fast-changing inputs (a streaming slider) keep landing
// results without a backlog. Jobs start a microtask late, so one flush runs only its last.
// Unmounting aborts the job in flight and drops the waiting one.
function create_latest_runner() {
  const controller = new AbortController()
  $effect(() => () => controller.abort())
  const { signal } = controller
  let waiting: ((signal: AbortSignal) => Promise<void>) | undefined
  let running = false
  return async (job: (signal: AbortSignal) => Promise<void>) => {
    waiting = job
    if (running) return
    running = true
    await Promise.resolve()
    while (waiting && !signal.aborted) {
      const next = waiting
      waiting = undefined
      // a failed job is logged without stranding the one waiting behind it
      await next(signal).catch((exc: unknown) => console.error(exc))
    }
    running = false
  }
}

// Option sets whose results each structure keeps (a wavelength slider would otherwise grow
// them without bound)
const CACHED_OPTION_SETS = 8

export function create_structure_batch<Data, Options = undefined>(
  // must keep its identity until the structures change (a $derived), or every read restarts
  entries: () => readonly StructureEntry[],
  analyze: (structure: AnyStructure, signal: AbortSignal, options: Options) => Promise<Data>,
  // required unless the analysis takes none, so the default's cast only ever names undefined
  ...[options = () => undefined as Options]: undefined extends Options
    ? [options?: () => Options]
    : [options: () => Options]
) {
  let landed = $state.raw<{
    source?: readonly StructureEntry[]
    key?: string
    results: (StructureEntry & { data: Data })[]
    failures: string[]
  }>({ results: [], failures: [] })
  const key = $derived(value_key(options()))
  // per structure, results by options key, least recently used first
  const reused = new WeakMap<AnyStructure, Map<string, { data: Data }>>()
  // derived, not set in the effect, so it already reads true on the first paint
  const current = $derived(landed.source === entries() && landed.key === key)
  const computing = $derived(entries().length > 0 && !current)
  // The last landed batch, whole, until the next lands (whatever structures or key it was
  // computed for): never a mix of two, so a count over them stays one consistent set. None
  // without structures.
  const shown = $derived(entries().length > 0 ? landed : { results: [], failures: [] })
  const run = create_latest_runner()
  $effect(() => {
    // options by key: an equal object in a new identity changes nothing
    const [source, request, request_key] = [entries(), untrack(options), key]
    void run(async (signal) => {
      const settled = await Promise.all(
        source.map(async (entry) => {
          try {
            const hit = reused.get(entry.structure)?.get(request_key)
            const data = hit ? hit.data : await analyze(entry.structure, signal, request)
            // read again after the await: a concurrent batch may have added results
            const results = reused.get(entry.structure) ?? new Map<string, { data: Data }>()
            results.delete(request_key)
            results.set(request_key, { data })
            for (const stale_key of results.keys())
              if (results.size > CACHED_OPTION_SETS) results.delete(stale_key)
            reused.set(entry.structure, results)
            return { ...entry, data }
          } catch (exc) {
            return `${label_to_text(entry.label)}: ${to_error(exc).message}`
          }
        }),
      )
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
      return shown.results
    },
    get failures(): readonly string[] {
      return shown.failures
    },
    get computing(): boolean {
      return computing
    },
  }
}
