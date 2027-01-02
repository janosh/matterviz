// Steinhardt local order along a trajectory, for watching a solid-liquid interface move: the
// displayed frame is classified lazily in a worker (coalesced to the latest frame while one
// request runs, cached per frame), and a sampled sweep yields the per-frame solid fraction the
// trajectory plot shows next to the frame properties (temperature, energy, ...). One neighbor
// shell, solid-bond count and Steinhardt degree serve the whole run (the user's, else what the
// run's most ordered probed frame resolves, see ORDERED_SHARE) so every frame is classified
// alike.
import type { AtomColorConfig } from '#lib/structure/atom-properties.ts'
import type { AnyStructure, Site } from '#lib/structure/index.ts'
import { get_orig_site_idx, site_count } from '#lib/structure/site.ts'
import { compute_local_order_async } from '#lib/structure-id/async-compute.svelte.ts'
import type {
  LocalOrderOptions,
  LocalOrderResult,
  SteinhardtDegree,
} from '#lib/structure-id/compute-local-order.ts'
import { color_interpolator } from '#lib/plot/core/scales.ts'
import { DEFAULTS } from '#lib/settings.ts'
import type { ColorScaleConfig } from '#lib/plot/core/types.ts'
import { getAbortSignal } from 'svelte'
import { to_error } from 'svelte-widgets/utils'
import { sweep_frame_plan, sweep_frames } from './analysis.ts'
import { materialize_frame_result } from './frame.ts'
import type { TrajectoryMetadata } from './index.ts'
import type { TrajectoryRun } from './run.ts'

export const LOCAL_ORDER_COLORINGS = {
  off: `element (off)`,
  q_bar: `local order (q̄)`,
  solid: `solid / liquid`,
} as const
export type LocalOrderColoring = keyof typeof LOCAL_ORDER_COLORINGS
// A coloring's name with the run's Steinhardt degree filled in once it is resolved
export const local_order_coloring_label = (
  coloring: LocalOrderColoring,
  degree?: SteinhardtDegree,
): string =>
  coloring === `q_bar` && degree ? `local order (q̄${degree})` : LOCAL_ORDER_COLORINGS[coloring]
export const SOLID_FRACTION_KEY = `solid_fraction`
// Fixed per degree so colors mean the same in every frame. q̄6: liquids sit near 0.1-0.25,
// thermal fcc near 0.45-0.55 (Lechner & Dellago 2008, Fig. 3), bcc and hcp in between. q̄4
// (measured, 5th-95th percentiles at 0.07 d Gaussian noise): sc 0.62-0.72, diamond 0.46-0.49,
// an EMT Cu liquid or ideal gas cut at a 6-neighbor shell 0.1-0.3 (0.45 for the gas's tail).
// q̄3 (measured on MACE-MP-0 Si, 5th-95th percentiles): diamond at 1518 K 0.53-0.72 (ideal
// 0.745), the 2024 K liquid cut at the crystal's shell 0.08-0.28.
const Q_BAR_COLOR_RANGES: Record<SteinhardtDegree, [number, number]> = {
  3: [0.1, 0.7],
  4: [0.1, 0.7],
  6: [0.1, 0.5],
}
// Solid/liquid take the ends of a clipped ramp over the 0/1 label: a named scheme keeps the
// structure controls' color-scale picker working (it shows and swaps scheme names)
const SOLID_LIQUID_PALETTE: [number, number] = [0.15, 0.85]
const DEFAULT_SCHEMES = { q_bar: `interpolateViridis`, solid: `interpolateRdBu` } as const
// Per-frame results kept for revisits (~9 B per atom each: q̄ and the label)
const CACHE_FRAMES = 32
const ROWS_THROTTLE_MS = 200
// The options are resolved on one frame, which must be a crystalline one: a liquid's shell is
// wider, sparser and orderless, so a run that starts molten and freezes would be classified with
// the wrong radius, bond count and degree (MACE-MP-0 Si: the 2024 K liquid resolves 3.19 Å,
// l = 6 and 4 bonds, under which the 1518 K crystal reads 21% solid, against 99% under its own
// 3.04 Å, l = 3 and 3 bonds). So up to PROBE_FRAMES of the sweep's frames, evenly spaced from
// its first to its last, are each classified with what they resolve themselves, and the run takes
// the options of the earliest one whose solid fraction reaches ORDERED_SHARE of the highest.
// That margin keeps frame 1 for a run that starts ordered: an equilibrated crystal's fraction
// wanders by a few percent between frames (MACE-MP-0 CuAu at 1100 K: 0.87-0.98), and whichever
// frame happened to top it would change the cutoff with the sweep size. A liquid frame reads
// under 2% solid under its own options (0.000 Si and CuAu, 0.002-0.016 NaCl), far below
// either, so a run whose highest fraction stays under NO_ORDER has no crystalline frame to
// prefer and keeps its first.
const PROBE_FRAMES = 8
const ORDERED_SHARE = 0.8
const NO_ORDER = 0.05

// The options one run classifies every frame with, from the caller's or a frame's result
const run_options_of = <T extends Partial<LocalOrderResolved>>({
  cutoff,
  neighbors,
  degree,
  min_solid_bonds,
}: T): Pick<T, `cutoff` | `neighbors` | `degree` | `min_solid_bonds`> => ({
  cutoff,
  neighbors,
  degree,
  min_solid_bonds,
})
// Whether the caller set all of them, so none is left to resolve
const all_given = (options: Partial<LocalOrderResolved>): options is LocalOrderResolved =>
  Object.values(options).every((value) => value !== undefined)

// What a frame's classification keeps: the q̄ and solid/liquid arrays the colors read, and
// the shell and degree it was classified with (q_l and the counts would cost ~16 B per atom
// per cached frame)
export type LocalOrderFrame = Pick<
  LocalOrderResult,
  | `cutoff`
  | `neighbors`
  | `degree`
  | `q_l_bar`
  | `solid`
  | `min_solid_bonds`
  | `solid_fraction`
>
// The options every frame of a run is classified with, and the 0-based frame that resolved
// them (none when the caller set all four)
export type LocalOrderResolved = Pick<
  LocalOrderFrame,
  `cutoff` | `neighbors` | `degree` | `min_solid_bonds`
> & { from_frame?: number }

// Atom colors for one frame: a fixed-range q̄ ramp or the two-color solid/liquid label, in
// `scheme` (default viridis for q̄, red-blue for solid/liquid). Sites map to atoms through
// their unit-cell/image provenance, as the displacement colors do. The label and value names
// are what the color-mode picker and the atom legend show.
export function local_order_color_config(
  { degree, q_l_bar, solid }: LocalOrderFrame,
  coloring: Exclude<LocalOrderColoring, `off`>,
  scheme: ColorScaleConfig[`scheme`] = DEFAULT_SCHEMES[coloring],
): AtomColorConfig & { mode: `custom` } {
  const color_fn = (values: ArrayLike<number>) => (site: Site, idx: number) =>
    values[get_orig_site_idx(site, idx)]
  if (coloring === `q_bar`) {
    return {
      mode: `custom`,
      color_fn: color_fn(q_l_bar),
      color_scale: { scheme, value_range: Q_BAR_COLOR_RANGES[degree] },
      scale_type: `continuous`,
      label: `Local order (q̄${degree})`,
    }
  }
  return {
    mode: `custom`,
    color_fn: color_fn(solid),
    color_scale: { scheme, value_range: [0, 1], palette_range: SOLID_LIQUID_PALETTE },
    scale_type: `continuous`,
    label: `Local order (solid / liquid)`,
    value_labels: { 0: `Liquid`, 1: `Solid` },
  }
}

// The two colors of a solid/liquid config, for a legend
export function solid_liquid_colors({ color_scale }: AtomColorConfig) {
  const interpolate = color_interpolator(color_scale ?? DEFAULTS.structure.atom_color_scale)
  return { liquid: interpolate(0), solid: interpolate(1) }
}

export interface LocalOrderTrackerInputs {
  // The run to classify; undefined while local order is off
  run: () => TrajectoryRun | undefined
  // The frame on display; its structure must be the full frame (all atoms, source order)
  frame: () => { idx: number; structure: AnyStructure } | undefined
  // compute_local_order options; a missing cutoff, neighbor rule, min_solid_bonds or degree is
  // resolved on the run's most ordered probed frame and then held for every frame
  options: () => Omit<LocalOrderOptions, `pbc`>
  // Frames the solid-fraction sweep samples, evenly spaced over the run
  max_frames: () => number
}

// Must be called during component initialisation: it owns two effects
export function create_local_order_tracker(inputs: LocalOrderTrackerInputs) {
  // Undefined until the probe frames are classified: no frame is shown or swept before, so
  // none is ever classified with options the run then drops
  let resolved = $state.raw<LocalOrderResolved>()
  let rows = $state.raw<TrajectoryMetadata[]>([])
  // Set while the sweep runs, so readers can tell partial rows from the finished series
  let progress = $state.raw<{ done: number; total: number }>()
  // The sweep's failure stops it; a displayed frame's failure lasts until one succeeds
  let sweep_error = $state<string>()
  let frame_error = $state<string>()
  // Latest classified frame. During playback it can trail the displayed frame by a request.
  let shown = $state.raw<{ frame_idx: number; result: LocalOrderFrame }>()
  // Per-frame requests, so a frame both the sweep and the display want is classified once, with
  // the result once it lands (to show a revisit at once). A failed request is dropped, so the
  // frame is retried on its next visit.
  type Entry = { request: Promise<LocalOrderFrame>; result?: LocalOrderFrame }
  const cache = new Map<number, Entry>()
  // The current run's options, abort signal and whether its display pump runs: a new object per
  // run, so work for a replaced run sees it is stale by identity
  type Job = { options: LocalOrderOptions; signal: AbortSignal; pumping?: boolean }
  let job: Job | undefined
  let wanted: { idx: number; structure: AnyStructure } | undefined
  let displayed_idx: number | undefined

  const request = (structure: AnyStructure, { options, signal }: Job) =>
    compute_local_order_async(structure, options, { signal }).then(
      ({ q_l: _q_l, n_neighbors: _counts, n_solid_bonds: _bonds, ...kept }): LocalOrderFrame =>
        kept,
    )
  // A frame's result, requested unless cached; least recently used frames are evicted
  const classify = (frame_idx: number, structure: AnyStructure, owner: Job) => {
    const entry: Entry = cache.get(frame_idx) ?? {
      request: request(structure, owner).then(
        (result) => (entry.result = result),
        (exc: unknown) => {
          if (cache.get(frame_idx) === entry) cache.delete(frame_idx)
          throw exc
        },
      ),
    }
    cache.delete(frame_idx)
    cache.set(frame_idx, entry)
    for (const oldest of cache.keys()) {
      if (cache.size <= CACHE_FRAMES) break
      cache.delete(oldest)
    }
    return entry.request
  }
  // a failure of a replaced or unmounted run's request says nothing about the current one
  const is_current = (owner: Job) => owner === job && !owner.signal.aborted

  // Run-level: resolve the options on the most ordered probe frame (see ORDERED_SHARE), then
  // sweep the sampled frames for the solid fraction
  $effect(() => {
    const [run, options, max_frames] = [
      inputs.run(),
      { ...inputs.options() },
      inputs.max_frames(),
    ]
    cache.clear()
    job = undefined
    wanted = undefined
    shown = undefined
    resolved = undefined
    sweep_error = undefined
    frame_error = undefined
    progress = undefined
    rows = []
    if (!run) return
    // aborted when these inputs change or the owner unmounts
    const owner: Job = { options, signal: getAbortSignal() }
    job = owner
    // rows reach the plot at most every ROWS_THROTTLE_MS, not once per frame
    const collected: TrajectoryMetadata[] = []
    let flushed_at = 0
    const on_progress = (done: number, total: number) => (progress = { done, total })
    const resolve = async () => {
      const given = run_options_of(options)
      // nothing to resolve, so nothing to probe
      if (all_given(given)) {
        resolved = given
        return
      }
      const { frame_numbers } = sweep_frame_plan(run.frame_count, max_frames)
      const n_probes = Math.min(PROBE_FRAMES, frame_numbers.length)
      const spread = n_probes > 1 ? (frame_numbers.length - 1) / (n_probes - 1) : 0
      const probes: { frame_number: number; result: LocalOrderFrame }[] = []
      // A frame too disordered to resolve a shell (no g(r) peak, under 3 neighbors) is no
      // candidate; the run fails with the first such error only when no probe frame resolves
      let first_exc: unknown
      // the earliest probe whose solid fraction reaches ORDERED_SHARE of the highest so far
      const leader = () => {
        const top = Math.max(...probes.map((probe) => probe.result.solid_fraction))
        return probes.find(
          (probe) => top < NO_ORDER || probe.result.solid_fraction >= ORDERED_SHARE * top,
        )
      }
      for (let probe = 0; probe < n_probes; probe++) {
        const frame_number = frame_numbers[Math.round(probe * spread)]
        const frame = await materialize_frame_result(
          run.read_frame(frame_number, owner.signal),
        )
        owner.signal.throwIfAborted()
        try {
          probes.push({ frame_number, result: await request(frame.structure, owner) })
        } catch (exc) {
          owner.signal.throwIfAborted()
          first_exc ??= exc
        }
        // Done once the leader reads ORDERED_SHARE solid: no later fraction tops 1, so none
        // can lift the bar past it, and the earlier probes already fall short of a lower bar.
        // A crystalline start is thus resolved on frame 1 alone, without reading on.
        if ((leader()?.result.solid_fraction ?? 0) >= ORDERED_SHARE) break
      }
      const chosen = leader()
      if (!chosen) throw first_exc
      owner.signal.throwIfAborted()
      const { result, frame_number } = chosen
      const run_options = run_options_of(result)
      owner.options = { ...options, ...run_options }
      // its own options are the run's, so its result stands
      cache.set(frame_number, { request: Promise.resolve(result), result })
      resolved = { ...run_options, from_frame: frame_number }
    }
    const sweep = () =>
      sweep_frames(
        run,
        { max_frames, signal: owner.signal, on_progress },
        async (frame, frame_number) => {
          const result = await classify(frame_number, frame.structure, owner)
          if (owner !== job) return
          collected.push({
            frame_number,
            step: frame.step,
            properties: { [SOLID_FRACTION_KEY]: result.solid_fraction },
          })
          if (performance.now() - flushed_at < ROWS_THROTTLE_MS) return
          flushed_at = performance.now()
          rows = [...collected]
        },
      )
    void resolve()
      .then(sweep)
      .then(
        () => {
          if (owner !== job) return
          rows = collected
          progress = undefined
        },
        (exc: unknown) => {
          if (is_current(owner)) sweep_error = to_error(exc).message
        },
      )
  })

  // Classify whichever frame is displayed latest; one request in flight at a time. An outcome
  // that lands after the display moved on is cached (a result) or dropped (a failure), not
  // shown; a failed displayed frame shows its error and no (stale) colors.
  async function pump() {
    const owner = job
    if (!owner || owner.pumping) return
    owner.pumping = true
    while (wanted) {
      const target = wanted
      wanted = undefined
      const outcome = await classify(target.idx, target.structure, owner).then(
        (result) => ({ result }),
        (exc: unknown) => ({ exc }),
      )
      if (!is_current(owner)) return
      if (target.idx !== displayed_idx) continue
      frame_error = `exc` in outcome ? to_error(outcome.exc).message : undefined
      shown =
        `result` in outcome ? { frame_idx: target.idx, result: outcome.result } : undefined
    }
    owner.pumping = false
  }

  $effect(() => {
    const frame = inputs.frame()
    displayed_idx = frame?.idx
    if (!frame || !resolved) return
    const hit = cache.get(frame.idx)?.result
    if (hit) {
      wanted = undefined
      frame_error = undefined
      shown = { frame_idx: frame.idx, result: hit }
      return
    }
    wanted = frame
    void pump()
  })

  return {
    get resolved() {
      return resolved
    },
    get rows() {
      return rows
    },
    get progress() {
      return progress
    },
    get error() {
      return sweep_error ?? frame_error
    },
    // The latest result whose atom count matches `structure` (stale by at most the request in
    // flight), or undefined
    shown_for(structure: AnyStructure | undefined) {
      return shown && structure && shown.result.solid.length === site_count(structure)
        ? shown
        : undefined
    },
  }
}
