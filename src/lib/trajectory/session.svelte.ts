// Headless viewer state over a TrajectoryRun: the frame cache, latest-request-wins frame
// loading, scrub (rAF-coalesced) vs commit (settled) stepping, prefetch, playback (through
// the shared sequence player) and the imperative controller hosts use. No DOM, so it is
// unit-testable on its own; Trajectory.svelte only renders what it exposes.
import { cache_prepared_bonds } from '#lib/structure/bonding.ts'
import { cache_prepared_polyhedra } from '#lib/structure/polyhedra.ts'
import { BondFrame } from '#lib/structure/bond-rendering.ts'
import { numeric_sites } from '#lib/structure/site.ts'
import type { DisplayFrame, FramePreparation } from './prepare.ts'
import { display_cache_budget, display_frame_bytes } from './prepare.ts'
import type { NumericFrame, FrameChannels, VectorMaxima } from './frame.ts'
import { encode_frame, FrameView, materialize_frame } from './frame.ts'
import { create_sequence_player } from 'svelte-widgets/sequence-player'
import type { SequencePlayerInputs } from 'svelte-widgets/sequence-player'
import { display_idx } from '#lib/labels.ts'
import { clamp, to_error, value_key } from 'svelte-widgets/utils'
import { untrack } from 'svelte'
import type { TrajectoryController, TrajectoryFrame, TrajectoryMetadata } from './index.ts'
import type { TrajectoryRun } from './run.ts'

// The host's bound step index and fps as getter/setter thunks, plus its player callbacks.
type PlayerCallbacks = `can_advance` | `on_play` | `on_pause` | `on_end` | `on_loop`
interface TrajectorySessionInputs extends Pick<SequencePlayerInputs, PlayerCallbacks> {
  index: () => number
  set_index: (index: number) => void
  fps: () => number
  set_fps: (fps: number) => void
  fps_range: () => readonly [number, number]
  should_auto_play: () => boolean
  run: () => TrajectoryRun | undefined
  // A visible renderer acknowledges complete scene submission before playback advances.
  wait_for_render?: () => boolean
  preparation?: () => FramePreparation | undefined
  channels?: () => FrameChannels | undefined
  // Fired after every committed index change (slider, keyboard, plot click, controller, clamp)
  on_step_change?: (idx: number) => void
  on_frame_error?: (frame_idx: number, error: Error) => void
}

type SessionFrame = DisplayFrame & { request_key: string }

export interface TrajectorySessionOptions {
  // Bound both numeric buffers and the number of materialized site records.
  cache_max_frames?: number
  cache_max_site_records?: number
  cache_max_bytes?: number
  scrub_settle_ms?: number
  prefetch_delay_ms?: number
}

const PROPERTY_MIRROR_MS = 250
// More unreadable frames in a row than this suggest a failing source, not bad frames
const MAX_PLAYBACK_SKIPS = 10

const site_record_count = ({ frame }: DisplayFrame): number =>
  Array.isArray(frame.sites) ? frame.sites.length : 0

const is_promise = <Value>(value: Value | Promise<Value>): value is Promise<Value> =>
  value instanceof Promise

// One rounding for every index reaching a run (a raw 2.6 tripped read_frame's RangeError);
// null means "no frame". Non-finite resolves to 0 rather than null: null left `loaded` cleared
// AND the correction effect with nothing to write back, so the viewer stayed blank for good.
const normalize_idx = (idx: number, frame_count: number): number | null => {
  if (frame_count <= 0) return null
  return Number.isFinite(idx) ? clamp(Math.floor(idx), 0, frame_count - 1) : 0
}

export function create_trajectory_session(
  inputs: TrajectorySessionInputs,
  options: TrajectorySessionOptions = {},
) {
  const {
    cache_max_frames = 64,
    cache_max_site_records = 200_000,
    // Numeric playback can retain several prepared frames; this bounds their buffers,
    // independently of decoder heaps and GPU resources.
    cache_max_bytes = display_cache_budget(),
    scrub_settle_ms = 80,
    prefetch_delay_ms = 40,
  } = options

  const frame_count = $derived(inputs.run()?.frame_count ?? 0)
  const frame_view = new FrameView()
  let rendered: unknown
  let frame_failure: Error | undefined
  let failure_pause = false // fail_frame is pausing playback to report a failed read
  // Latest request (and whether playback stepped past it), skip streak, one warning per frame
  let last_request: { run: TrajectoryRun; idx: number; skipped?: boolean } | undefined
  let skip_streak = 0
  let skipped = $state.raw(new Map<number, string>())
  let disposed = false
  const render_waiters = new Set<{
    run: TrajectoryRun
    idx: number
    settle: (error?: Error) => void
  }>()
  const cancel_render_waiters = (error: Error): void => {
    for (const waiter of render_waiters) waiter.settle(error)
  }
  $effect(() => {
    if (inputs.wait_for_render?.() === false && render_waiters.size)
      cancel_render_waiters(new DOMException(`Structure view hidden`, `AbortError`))
  })
  const channels = $derived(inputs.channels?.())
  const preparation = $derived.by(() => {
    const settings = inputs.preparation?.()
    return settings && channels ? { ...settings, channels } : settings
  })
  const request_key = $derived(value_key(preparation ?? { channels }))
  const matches_request = (frame: SessionFrame): boolean => frame.request_key === request_key
  // a rounded playback frame stands in for the exact one during playback only
  const precise_enough = ({ frame }: DisplayFrame): boolean =>
    player.is_playing || !frame.approximate
  // whether a read issued now comes back rounded (see read_display)
  const reads_rounded = (run: TrajectoryRun): boolean =>
    player.is_playing && Boolean(run.rounds_display_frames)
  const read_display = (
    run: TrajectoryRun,
    idx: number,
    signal: AbortSignal,
  ): SessionFrame | Promise<SessionFrame> => {
    const key = request_key
    // Frames read during playback from a source that rounds them (a remote host, see
    // TrajectoryRun.rounds_display_frames) arrive approximate; pausing re-reads exactly.
    // Outside request_key, so a rounded frame and its exact re-read share one cache slot.
    const requested = preparation ? preparation.channels : channels
    const read_channels: FrameChannels | undefined = reads_rounded(run)
      ? { ...requested, precision: `display` }
      : requested
    if (preparation) {
      if (!run.prepare_frame) throw new Error(`Trajectory source cannot prepare frames`)
      return run
        .prepare_frame(idx, { ...preparation, channels: read_channels }, signal)
        .then((frame) => ({ ...frame, request_key: key }))
    }
    const frame = run.read_frame(idx, signal, read_channels)
    return is_promise(frame)
      ? frame.then((received) => ({ frame: received, request_key: key }))
      : { frame, request_key: key }
  }

  // === property rows mirrored into state (runs themselves are rune-free) ===
  let properties = $state.raw<{ rows: readonly TrajectoryMetadata[]; complete: boolean }>({
    rows: [],
    complete: true,
  })
  // Every mirror write re-derives plot series, statistics and panes from all rows so far, so a
  // streaming run coalesces its batches to one write per PROPERTY_MIRROR_MS instead of paying
  // O(frames^2). The first batch after a quiet period and completion write immediately.
  $effect(() => {
    const source = inputs.run()?.properties
    let timer: ReturnType<typeof setTimeout> | undefined
    let last_batch_write = -Infinity
    const write = (batch = false) => {
      if (batch) last_batch_write = performance.now()
      clearTimeout(timer)
      timer = undefined
      properties = { rows: source?.rows ?? [], complete: source?.complete ?? true }
    }
    write()
    const unsubscribe = source?.subscribe((_batch, complete) => {
      if (complete) return write()
      if (timer !== undefined) return
      const wait = last_batch_write + PROPERTY_MIRROR_MS - performance.now()
      if (wait <= 0) write(true)
      else timer = setTimeout(() => write(true), wait)
    })
    return () => {
      clearTimeout(timer)
      unsubscribe?.()
    }
  })
  // the run's vector maxima, settled apart from its rows (see TrajectoryProperties)
  let vector_maxima = $state.raw<{ value?: VectorMaxima; pending: boolean }>({
    pending: false,
  })
  $effect(() => {
    const source = inputs.run()?.properties
    const write = () => {
      vector_maxima = {
        value: source?.vector_max_magnitudes,
        pending: source?.vector_maxima_pending ?? false,
      }
    }
    write()
    return source?.subscribe_vector_maxima(write)
  })

  // === frame cache (per run; swapping runs drops it) ===
  // Plain Map: nothing reactive reads it, and a SvelteMap would mint a signal per frame index
  const cache = new Map<number, SessionFrame>()
  let cache_owner: TrajectoryRun | undefined
  let cache_site_records = 0
  let cache_bytes = 0
  const clear_frames = (owner?: TrajectoryRun): void => {
    cache.clear()
    if (skipped.size) skipped = new Map()
    frame_view.clear()
    loaded = null
    rendered = undefined
    cache_site_records = 0
    cache_bytes = 0
    cache_owner = owner
  }
  const claim_cache = (run: TrajectoryRun): void => {
    if (cache_owner !== run) clear_frames(run)
  }
  const cache_get = (frame_idx: number): SessionFrame | undefined => {
    const hit = cache.get(frame_idx)
    if (!hit) return undefined
    cache.delete(frame_idx) // re-insert refreshes recency
    cache.set(frame_idx, hit)
    return hit
  }
  const trim_cache = (
    protected_idx: number | undefined,
    reserved_frames = 0,
    reserved_bytes = 0,
    reserved_records = 0,
    protected_frames?: ReadonlySet<number>,
  ): boolean => {
    const fits = () =>
      cache.size + reserved_frames <= cache_max_frames &&
      cache_bytes + reserved_bytes <= cache_max_bytes &&
      cache_site_records + reserved_records <= cache_max_site_records
    for (const [idx, frame] of cache) {
      if (fits()) break
      if (idx === protected_idx || protected_frames?.has(idx)) continue
      cache.delete(idx)
      cache_bytes -= display_frame_bytes(frame)
      cache_site_records -= site_record_count(frame)
    }
    return fits()
  }
  const cache_put = (
    run: TrajectoryRun,
    frame_idx: number,
    frame: SessionFrame,
    protected_idx = frame_idx,
    protected_frames?: ReadonlySet<number>,
  ): void => {
    if (cache_owner !== run) return
    const previous = cache.get(frame_idx)
    if (previous) {
      cache_site_records -= site_record_count(previous)
      cache_bytes -= display_frame_bytes(previous)
      cache.delete(frame_idx)
    }
    cache.set(frame_idx, frame)
    cache_site_records += site_record_count(frame)
    cache_bytes += display_frame_bytes(frame)
    trim_cache(protected_idx, 0, 0, 0, protected_frames)
  }

  // === current frame: latest request wins, stale async reads are aborted (see trailing) ===
  // Raw: frames can hold thousands of sites and deep-proxying each one makes scrubbing pay
  // proxy traps throughout structure normalization, bonding and scene-buffer updates.
  let loaded = $state.raw<(SessionFrame & { run: TrajectoryRun; idx: number }) | null>(null)
  let in_flight = $state.raw<AbortController>()
  let prefetch_timer: ReturnType<typeof setTimeout> | undefined
  type PrefetchRequest = {
    run: TrajectoryRun
    key: string
    rounded: boolean
    bytes: number
    records: number
    controller: AbortController
    result: SessionFrame | Promise<SessionFrame>
  }
  const prefetched = new Map<number, PrefetchRequest>()

  // Aborting frees nothing on a source that pipelines reads (a remote host, see
  // read_concurrency), so there reads a newer request of the same run and settings supersedes
  // keep running, oldest first, and each shows as it lands, dropping older ones: a drag or
  // held arrow key trails by a round trip instead of showing nothing until it stops. Every
  // trailing read is newer than the displayed frame. Other sources abort superseded reads,
  // which frees their decoder for the target.
  let in_flight_key: string | undefined
  let in_flight_idx = -1
  let in_flight_rounded = false
  // `rounded`: requested at display precision, so it can't stand in for an exact read
  type Read = { controller: AbortController; idx: number; rounded: boolean }
  const trailing: Read[] = []
  const supersede = (reads: Read[]): void => {
    for (const { controller } of reads)
      controller.abort(new DOMException(`Superseded by a newer frame request`, `AbortError`))
  }
  const drop_trailing = (): void => supersede(trailing.splice(0))
  const trail_idx_of = (controller: AbortController): number =>
    trailing.findIndex((read) => read.controller === controller)
  const cancel_in_flight = (trail = false): void => {
    if (in_flight)
      trailing.push({ controller: in_flight, idx: in_flight_idx, rounded: in_flight_rounded })
    in_flight = undefined
    if (!trail) drop_trailing()
  }
  const cancel_prefetch = (): void => {
    if (prefetch_timer !== undefined) clearTimeout(prefetch_timer)
    prefetch_timer = undefined
    for (const request of prefetched.values())
      request.controller.abort(new DOMException(`Prefetch cancelled`, `AbortError`))
    prefetched.clear()
  }

  const reserve_prefetch = (
    frames = 0,
    bytes = 0,
    records = 0,
    protected_frames?: ReadonlySet<number>,
  ): boolean => {
    for (const request of prefetched.values()) {
      frames++
      bytes += request.bytes
      records += request.records
    }
    return trim_cache(loaded?.idx, frames, bytes, records, protected_frames)
  }
  const trim_prefetch = (limit = Infinity): void => {
    const minimum = Math.min(player.is_playing ? 1 : 0, limit)
    for (const [idx, request] of [...prefetched].toReversed()) {
      if (prefetched.size <= limit && (reserve_prefetch() || prefetched.size <= minimum)) break
      prefetched.delete(idx)
      request.controller.abort(new DOMException(`Prefetch cache limit`, `AbortError`))
    }
  }

  const show = (run: TrajectoryRun, frame_idx: number, frame: SessionFrame): void => {
    skip_streak = 0
    loaded = { run, idx: frame_idx, ...frame }
  }
  const settle = (run: TrajectoryRun, frame_idx: number, frame: SessionFrame): void => {
    cache_put(run, frame_idx, frame)
    show(run, frame_idx, frame)
  }
  // Playback steps past an unreadable frame (e.g. MD blow-up), keeping the previous one shown
  const fail_frame = (frame_idx: number, error: unknown, playback: boolean): void => {
    frame_failure = to_error(error)
    cancel_render_waiters(frame_failure)
    if (playback && player.is_playing && last_request && skip_streak < MAX_PLAYBACK_SKIPS) {
      skip_streak++
      last_request.skipped = true
      const { message } = frame_failure
      const warning = `Playback skipped unreadable frame ${display_idx(frame_idx)}: ${message}`
      if (!skipped.has(frame_idx)) skipped = new Map(skipped).set(frame_idx, warning)
      return
    }
    failure_pause = true
    player.pause()
    failure_pause = false
    inputs.on_frame_error?.(frame_idx, frame_failure)
  }

  // `playback`: on_play's request or the frame after the previous request, unlike a seek
  function request_frame(run: TrajectoryRun | undefined, index: number, playback = false) {
    cancel_in_flight(
      run === cache_owner && Boolean(run?.read_concurrency) && in_flight_key === request_key,
    )
    frame_failure = undefined
    const frame_idx = run ? normalize_idx(index, run.frame_count) : null
    const previous = last_request
    last_request = run && frame_idx !== null ? { run, idx: frame_idx } : undefined
    if (run && previous?.run === run)
      playback ||= frame_idx === (previous.idx + 1) % run.frame_count
    for (const waiter of render_waiters) {
      // Initial mounting can refine geometry settings while the first frame is loading.
      // Keep waiting for that frame's current scene; only navigation supersedes the wait.
      if (waiter.run !== run || waiter.idx !== frame_idx)
        waiter.settle(new DOMException(`Displayed frame request superseded`, `AbortError`))
    }
    // a rounded read in flight serves playback only, like a rounded cached frame
    const rounded = Boolean(run && reads_rounded(run))
    const candidate = frame_idx === null ? undefined : prefetched.get(frame_idx)
    const next =
      candidate?.run === run &&
      candidate?.key === request_key &&
      (rounded || !candidate.rounded)
        ? candidate
        : undefined
    const cached = frame_idx !== null && cache_owner === run ? cache_get(frame_idx) : undefined
    const usable = cached && matches_request(cached) ? cached : undefined
    const cache_hit = usable && precise_enough(usable)
    if (next && frame_idx !== null) prefetched.delete(frame_idx)
    // Sequential playback retains the remainder of its pipeline. Seeks and settings/run
    // changes cancel it immediately, including work still opening a preparation worker.
    if (
      (!next && !cache_hit) ||
      !player.is_playing ||
      !loaded ||
      loaded.run !== run ||
      !playback
    )
      cancel_prefetch()
    if (!run || frame_idx === null) {
      clear_frames()
      // These lazy derived values can retain frames after their renderer stops reading them.
      current_frame = null
      scene_frame = null
      displayed_frame = null
      return
    }
    claim_cache(run)
    // A retained read of this frame (a drag back over it) is the target again, not a re-read
    const retained =
      next || cache_hit
        ? -1
        : trailing.findIndex((read) => read.idx === frame_idx && (rounded || !read.rounded))
    const read = retained === -1 ? undefined : trailing.splice(retained, 1)[0]
    if (usable) {
      // paused, a rounded frame shows at once and stays until its exact read lands
      drop_trailing()
      if (cache_hit || loaded?.frame !== usable.frame) show(run, frame_idx, usable)
    }
    if (cache_hit) {
      schedule_prefetch(run, frame_idx)
      return
    }
    if (read) {
      in_flight = read.controller
      in_flight_rounded = read.rounded
      in_flight_idx = frame_idx
      return
    }
    let pending: Promise<SessionFrame>
    const controller = next?.controller ?? new AbortController()
    try {
      const result = next?.result ?? read_display(run, frame_idx, controller.signal)
      if (!is_promise(result)) {
        drop_trailing()
        settle(run, frame_idx, result)
        if (player.is_playing) schedule_prefetch(run, frame_idx)
        return
      }
      pending = result
    } catch (error) {
      drop_trailing()
      return fail_frame(frame_idx, error, playback)
    }
    in_flight = controller
    in_flight_key = request_key
    in_flight_idx = frame_idx
    in_flight_rounded = next?.rounded ?? rounded
    pending.then(
      (frame) => {
        // Cancelled preparation may still finish on the primary worker; never retain it.
        if (!controller.signal.aborted && matches_request(frame))
          cache_put(run, frame_idx, frame)
        if (in_flight === controller) {
          in_flight = undefined
          drop_trailing() // older reads would only step back
        } else {
          const trail_idx = trail_idx_of(controller)
          if (trail_idx === -1) return
          supersede(trailing.splice(0, trail_idx))
          trailing.shift() // this read
        }
        show(run, frame_idx, frame)
        if (!in_flight) schedule_prefetch(run, frame_idx)
      },
      (error: unknown) => {
        const trail_idx = trail_idx_of(controller)
        if (trail_idx !== -1) trailing.splice(trail_idx, 1)
        if (in_flight !== controller) return
        in_flight = undefined
        drop_trailing()
        fail_frame(frame_idx, error, playback)
      },
    )
  }

  // During playback, overlap bounded preparation with rendering and adopt it on advance.
  // Keep the pipeline outside the LRU so it cannot evict the displayed frame.
  // Paused navigation retains its delay and cache budget so slider bursts cancel speculation.
  function schedule_prefetch(run: TrajectoryRun, from_idx: number): void {
    if (scrubbing) return
    if (prefetch_timer !== undefined) clearTimeout(prefetch_timer)
    prefetch_timer = undefined
    const current = cache.get(from_idx)
    const records = current ? site_record_count(current) : run.atom_count
    // Read a second ahead to absorb variable decoding and neighbor-list rebuild costs.
    // Keep at least two waves busy; reservations bound both pending and completed frames.
    // (a host run's worker preparation has no pool size of its own: its reads bound it)
    const concurrency =
      (preparation ? run.preparation_concurrency : undefined) ?? run.read_concurrency
    const playback_window = concurrency ? Math.max(2 * concurrency, Math.ceil(player.fps)) : 1
    // A pipelining source holds at most read_concurrency unanswered reads (the displayed
    // target's and trailing ones included), which a seek then waits behind (the host can't
    // drop a request); answered ones fill the rest of the window
    const { read_concurrency = 0 } = run
    const max_unanswered = read_concurrency > 0 ? read_concurrency : Infinity
    const prefetch_limit = Math.min(
      player.is_playing ? playback_window : 2,
      cache_max_frames - 1,
      run.frame_count - 1,
    )
    trim_prefetch(prefetch_limit)
    if (prefetch_limit < 1) return
    const read_ahead = () => {
      prefetch_timer = undefined
      const protected_frames = new Set<number>()
      let bytes: number | undefined
      for (let ahead = 1; ahead <= prefetch_limit; ahead++) {
        const idx = (from_idx + ahead) % run.frame_count
        if (idx === from_idx || prefetched.has(idx) || cache_owner !== run) continue
        const cached = cache.get(idx)
        if (cached && matches_request(cached) && precise_enough(cached)) {
          protected_frames.add(idx)
          continue
        }
        const unanswered =
          Number(in_flight !== undefined) +
          trailing.length +
          [...prefetched.values()].filter(({ result }) => is_promise(result)).length
        if (unanswered >= max_unanswered) break
        // Reserve only missing frames: a complete loop that fits remains reusable.
        // Playback permits one next frame even when the current frame exceeds its budget.
        bytes ??= current ? display_frame_bytes(current) : 0
        if (
          !reserve_prefetch(1, bytes, records, protected_frames) &&
          (!player.is_playing || prefetched.size > 0 || protected_frames.size > 0)
        )
          break
        const controller = new AbortController()
        try {
          const result = read_display(run, idx, controller.signal)
          if (!is_promise(result)) {
            cache_put(run, idx, result, from_idx, protected_frames)
            if (cache.has(idx)) protected_frames.add(idx)
            continue
          }
          const request: PrefetchRequest = {
            run,
            key: request_key,
            rounded: reads_rounded(run),
            controller,
            result,
            bytes,
            records,
          }
          prefetched.set(idx, request)
          result
            .then((frame) => {
              if (prefetched.get(idx) !== request) return
              request.result = frame
              request.bytes = display_frame_bytes(frame)
              request.records = site_record_count(frame)
              // Actual vector/bond output may exceed the current frame's estimate.
              trim_prefetch()
              if (prefetched.get(idx) !== request || player.is_playing) return
              prefetched.delete(idx)
              cache_put(run, idx, frame, from_idx)
            })
            .catch((error: unknown) => {
              if (prefetched.get(idx) !== request) return
              prefetched.delete(idx)
              if (!controller.signal.aborted && !skipped.has(idx))
                console.warn(`Prefetch of frame ${idx} failed:`, error)
            })
        } catch (error) {
          if (!skipped.has(idx)) console.warn(`Prefetch of frame ${idx} failed:`, error)
        }
        if (!player.is_playing) break
      }
    }
    if (player.is_playing) read_ahead()
    else prefetch_timer = setTimeout(read_ahead, prefetch_delay_ms)
  }

  // Normalize out-of-range and fractional indices (Number.MAX_SAFE_INTEGER means "last frame"
  // for hosts restoring viewer position across reloads); hosts hear about the correction.
  // Must precede the request effect below: effects flush in creation order.
  $effect(() => {
    const idx = inputs.index()
    const clamped = normalize_idx(idx, frame_count)
    if (clamped === null || clamped === idx) return
    untrack(() => {
      inputs.set_index(clamped)
      inputs.on_step_change?.(clamped)
    })
  })

  $effect(() => {
    const run = inputs.run()
    const frame_idx = inputs.index()
    void request_key
    untrack(() => request_frame(run, frame_idx))
  })

  let current_frame = $derived.by((): NumericFrame | null => {
    const run = inputs.run()
    const idx = inputs.index()
    return loaded && loaded.run === run && loaded.idx === idx && matches_request(loaded)
      ? loaded.frame
      : null
  })

  // Keep the last loaded snapshot while another index is requested. All scene consumers
  // share this identity; a new run gets its own preview rather than the previous run's frame.
  const preview_frame = $derived.by(
    (): (DisplayFrame & { run: TrajectoryRun; idx: number }) | null => {
      const run = inputs.run()
      return run && !run.preview.metadata?.render_sample
        ? { run, idx: 0, frame: encode_frame(run.preview) }
        : null
    },
  )
  let scene_frame = $derived(loaded?.run === inputs.run() ? loaded : preview_frame)
  let displayed_frame = $derived.by(() => {
    if (!scene_frame) return null
    const frame = frame_view.update(scene_frame.frame)
    const columns = numeric_sites.get(frame.structure)
    if (columns) {
      columns.display_metrics = scene_frame.metrics
      columns.vector_geometry = scene_frame.vector_geometry
    }
    const { bonds, bond_placements, preparation: prepared_with } = scene_frame
    if (bonds && prepared_with) {
      const bond_frame = new BondFrame(frame.structure, bonds, bond_placements)
      cache_prepared_bonds(
        frame.structure,
        prepared_with.bonding_strategy,
        prepared_with.bonding_options,
        bond_frame,
      )
      if (scene_frame.polyhedra && prepared_with.polyhedra)
        cache_prepared_polyhedra(bond_frame, prepared_with.polyhedra, scene_frame.polyhedra)
    }
    return frame
  })
  const mark_rendered = (snapshot: unknown): boolean => {
    if (!snapshot || snapshot !== scene_frame || snapshot === rendered || !current_frame)
      return false
    rendered = snapshot
    // paused, a rounded stand-in doesn't settle an export's wait: its exact read will
    if (!precise_enough(scene_frame)) return true
    for (const waiter of render_waiters) {
      if (waiter.run === scene_frame.run && waiter.idx === scene_frame.idx) waiter.settle()
    }
    return true
  }

  // Exporters wait for the requested scene submission, not just a completed source read.
  function wait_for_frame(idx: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const run = inputs.run()
    if (frame_failure) return Promise.reject(frame_failure)
    if (disposed || !run || idx !== inputs.index())
      return Promise.reject(
        new Error(`Frame ${display_idx(idx)} is not the requested display frame`),
      )
    if (
      current_frame &&
      scene_frame?.run === run &&
      scene_frame.idx === idx &&
      rendered === scene_frame &&
      precise_enough(scene_frame)
    )
      return Promise.resolve()
    return new Promise((resolve, reject) => {
      const finish = (error?: Error): void => {
        render_waiters.delete(waiter)
        signal.removeEventListener(`abort`, abort)
        if (error) reject(error)
        else resolve()
      }
      const abort = () => finish(to_error(signal.reason))
      const waiter = { run, idx, settle: finish }
      render_waiters.add(waiter)
      signal.addEventListener(`abort`, abort, { once: true })
    })
  }

  // === scrub vs commit ===
  let scrubbing = $state(false)
  let scrub_raf: number | undefined
  let scrub_settle: ReturnType<typeof setTimeout> | undefined
  // With its run: a run swapped in before the next animation frame must not get the index
  let pending_scrub: { idx: number; run: TrajectoryRun | undefined } | undefined

  // Not normalize_idx's map-to-0: `scrub(NaN)` must not silently jump the viewer to frame 0
  function commit_index(idx: number): void {
    if (!Number.isFinite(idx)) return
    const bounded = normalize_idx(idx, frame_count)
    if (bounded === null || bounded === inputs.index()) return
    inputs.set_index(bounded)
    inputs.on_step_change?.(bounded)
  }

  const end_scrub = (): void => {
    if (scrub_raf !== undefined) cancelAnimationFrame(scrub_raf)
    if (scrub_settle !== undefined) clearTimeout(scrub_settle)
    scrub_raf = undefined
    scrub_settle = undefined
    pending_scrub = undefined
  }

  // Slider/pointer bursts: one index write per animation frame, "scrubbing" stays on until
  // the burst has been quiet for scrub_settle_ms so consumers can defer expensive work.
  function scrub(idx: number): void {
    const scrub_run = inputs.run()
    if (idx === pending_scrub?.idx && scrub_run === pending_scrub.run) return
    pending_scrub = { idx, run: scrub_run }
    if (scrub_raf !== undefined) return
    scrubbing = true
    cancel_prefetch()
    if (scrub_settle !== undefined) clearTimeout(scrub_settle)
    scrub_settle = undefined
    scrub_raf = requestAnimationFrame(() => {
      scrub_raf = undefined
      const next = pending_scrub
      pending_scrub = undefined
      try {
        if (next && next.run === inputs.run()) commit_index(next.idx)
      } finally {
        scrub_settle = setTimeout(() => {
          scrub_settle = undefined
          scrubbing = false
          const run = inputs.run()
          if (run) schedule_prefetch(run, inputs.index())
        }, scrub_settle_ms)
      }
    })
  }

  // Explicit navigation (keys, buttons, plot click, controller): settle immediately
  function commit(idx = pending_scrub?.idx): void {
    end_scrub()
    scrubbing = false
    if (idx !== undefined) commit_index(idx)
  }

  const player = create_sequence_player({
    get count() {
      return frame_count
    },
    get index() {
      return inputs.index()
    },
    set index(idx) {
      commit(idx)
    },
    get fps() {
      return inputs.fps()
    },
    set fps(value) {
      inputs.set_fps(value)
    },
    get fps_range() {
      return inputs.fps_range()
    },
    get auto_play() {
      return inputs.should_auto_play() && inputs.run() !== undefined
    },
    can_advance: () =>
      inputs.can_advance?.() !== false &&
      // A skipped frame leaves the scene as it was, so there is no new render to wait for
      ((last_request?.skipped === true && last_request.idx === inputs.index()) ||
        (current_frame !== null && (!inputs.wait_for_render?.() || rendered === scene_frame))),
    on_play: () => {
      inputs.on_play?.()
      const run = inputs.run()
      if (!run) return
      skip_streak = 0
      if (current_frame) schedule_prefetch(run, inputs.index())
      else if (!in_flight) request_frame(run, inputs.index(), true)
    },
    on_pause: () => {
      cancel_prefetch()
      inputs.on_pause?.()
      // re-reading a failed frame would retry it before the error is shown
      if (failure_pause) return
      const [run, idx] = [inputs.run(), inputs.index()]
      // The bound frame is re-read exactly when a rounded one is shown or still in flight;
      // the rounded frame stays on screen until its exact copy replaces it. In a microtask,
      // so a pause that precedes a seek (go_to) doesn't re-read the frame being left.
      queueMicrotask(() => {
        if (
          (loaded?.frame.approximate || (in_flight && in_flight_rounded)) &&
          !player.is_playing &&
          inputs.run() === run &&
          inputs.index() === idx
        )
          request_frame(run, idx)
      })
    },
    on_end: inputs.on_end,
    on_loop: inputs.on_loop,
  })

  const controller: TrajectoryController = {
    set_step: (step_idx) => {
      if (!Number.isFinite(step_idx)) {
        throw new TypeError(`Step index must be finite, got ${step_idx}`)
      }
      const bounded = normalize_idx(step_idx, frame_count) ?? 0
      player.go_to(bounded)
      return bounded
    },
    state: () => ({ current_step_idx: inputs.index(), total_frames: frame_count }),
    play: player.play,
    pause: player.pause,
  }

  // Export complete source frames: reuse only exact unwrapped cache entries, otherwise read
  // without changing the display cache. Run changes and disposal invalidate pending exports.
  async function resolve_frame(
    frame_idx: number,
    signal?: AbortSignal,
  ): Promise<TrajectoryFrame | null> {
    signal?.throwIfAborted()
    const run = inputs.run()
    if (disposed || !run || frame_idx < 0 || frame_idx >= run.frame_count) return null
    claim_cache(run)
    const cached = cache_get(frame_idx)
    if (
      cached &&
      !cached.frame.wrapped &&
      !cached.frame.approximate &&
      !cached.frame.available_vector_keys?.some(
        (key) => !cached.frame.vector_keys.includes(key),
      )
    )
      return materialize_frame(cached.frame)
    const frame = await run.read_frame(frame_idx, signal)
    signal?.throwIfAborted()
    if (disposed || inputs.run() !== run) return null
    // Source exports must not replace prepared display packets or evict the visible frame.
    return materialize_frame(frame)
  }

  $effect(() => () => dispose())

  function dispose(): void {
    disposed = true
    cancel_render_waiters(new DOMException(`Trajectory display disposed`, `AbortError`))
    end_scrub()
    cancel_in_flight()
    cancel_prefetch()
    clear_frames()
    displayed_frame = null
  }

  return {
    get frame_count() {
      return frame_count
    },
    get current_frame() {
      return current_frame ? displayed_frame : null
    },
    get numeric_frame() {
      return current_frame
    },
    get current_structure() {
      return displayed_frame?.structure
    },
    get scene_frame() {
      return scene_frame
    },
    mark_rendered,
    wait_for_frame,
    get loading() {
      return in_flight !== undefined
    },
    get scrubbing() {
      return scrubbing
    },
    get skip_warnings(): string[] {
      return [...skipped.values()] // one per frame playback stepped past in this run
    },
    get property_rows() {
      return properties.rows
    },
    get properties_complete() {
      return properties.complete
    },
    // the run's per-key vector maxima, and whether a scan is still computing them
    get vector_max_magnitudes() {
      return vector_maxima.value
    },
    get vector_maxima_pending() {
      return vector_maxima.pending
    },
    get cached_frames() {
      return cache.size
    },
    get cached_bytes() {
      return cache_bytes
    },
    player,
    controller,
    scrub,
    commit,
    resolve_frame,
    dispose,
  }
}
