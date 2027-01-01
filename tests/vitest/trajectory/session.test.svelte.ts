import type { FrameChannels, NumericFrame } from '#lib/trajectory/frame.ts'
import {
  create_numeric_md_frame,
  encode_frame,
  materialize_frame_result,
} from '#lib/trajectory/frame.ts'
import type { DisplayFrame, FramePreparation } from '#lib/trajectory/prepare.ts'
import { FramePreparer, display_frame_bytes } from '#lib/trajectory/prepare.ts'
// Headless session: cache LRU + reset on run swap, latest-request-wins with aborted stale
// reads, scrub vs commit, prefetch, controller, property mirroring and playback wrap through
// the shared sequence player (whose own behaviour svelte-widgets tests).
import { trajectory_from_frames } from '#lib/trajectory/runs/memory.ts'
import type { TrajectoryRun } from '#lib/trajectory/run.ts'
import { summarize_run, sync_run, TrajectoryProperties } from '#lib/trajectory/run.ts'
import { host_run } from '#lib/trajectory/runs/host.ts'
import { create_trajectory_session } from '#lib/trajectory/session.svelte.ts'
import { get_bond_data } from '#lib/structure/bonding.ts'
import { compute_polyhedra } from '#lib/structure/polyhedra.ts'
import type { TrajectoryFrame } from '#lib/trajectory/index.ts'
import { flushSync } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { make_trajectory_frame } from '../test-fixtures.ts'

const frames = (count: number, site_count = 3): TrajectoryFrame[] =>
  Array.from({ length: count }, (_unused, idx) =>
    make_trajectory_frame(idx * 10, site_count, { energy: -idx }),
  )

// Lets a read and its handler (two promise hops) land, then flushes effects
const flush_microtasks = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  flushSync()
}
const PREPARATION = { bonding_strategy: `electroneg_ratio`, bonding_options: {} } as const

// Async run whose reads resolve by hand, to order races deliberately. One read at a time
// unless read_concurrency says the source pipelines them (as a host does)
const make_async_run = (frame_list: TrajectoryFrame[], read_concurrency?: number) => {
  const backing = trajectory_from_frames(frame_list)
  // `rounded`: read at display precision (playback), answered with an approximate frame
  const pending: {
    idx: number
    rounded: boolean
    resolve: () => void
    reject: (error: Error) => void
  }[] = []
  const reads: number[] = []
  const host = host_run(summarize_run(backing), (idx, signal, channels) => {
    reads.push(idx)
    const rounded = channels?.precision === `display`
    return new Promise<NumericFrame>((resolve, reject) => {
      const frame = backing.read_frame(idx)
      if (frame instanceof Promise) throw new TypeError(`Memory runs read synchronously`)
      const entry = {
        idx,
        rounded,
        resolve: () => resolve(rounded ? { ...frame, approximate: true } : frame),
        reject,
      }
      pending.push(entry)
      signal?.addEventListener(`abort`, () => {
        const offset = pending.indexOf(entry)
        if (offset !== -1) pending.splice(offset, 1)
        reject(signal.reason instanceof Error ? signal.reason : new Error(`Read aborted`))
      })
    })
  })
  const run = Object.assign(host, { read_concurrency })
  const resolve_next = async (): Promise<void> => {
    pending.shift()?.resolve()
    await flush_microtasks()
  }
  // [frame, rounded] of each read still awaiting its answer
  const unanswered = () => pending.map(({ idx, rounded }) => [idx, rounded])
  return { run, pending, reads, resolve_next, unanswered }
}

type Host = {
  run: TrajectoryRun | undefined
  index: number
  fps: number
  auto_play: boolean
  wait_for_render: boolean
  can_advance: boolean
  preparation?: FramePreparation
  channels?: FrameChannels
}

const session_roots: (() => void)[] = []

function make_session(initial: Partial<Host> = {}, options = {}) {
  const host = $state<Host>({
    run: undefined,
    index: 0,
    fps: 10,
    auto_play: false,
    wait_for_render: false,
    can_advance: true,
    ...initial,
  })
  const events: string[] = []
  const errors: string[] = []
  let session!: ReturnType<typeof create_trajectory_session>
  const destroy = $effect.root(() => {
    session = create_trajectory_session(
      {
        run: () => host.run,
        wait_for_render: () => host.wait_for_render,
        can_advance: () => host.can_advance,
        preparation: () => host.preparation,
        channels: () => host.channels,
        index: () => host.index,
        set_index: (idx) => (host.index = idx),
        fps: () => host.fps,
        set_fps: (fps) => (host.fps = fps),
        fps_range: () => [0, 60],
        should_auto_play: () => host.auto_play,
        on_play: () => events.push(`play`),
        on_pause: () => events.push(`pause`),
        on_end: () => events.push(`end`),
        on_loop: () => events.push(`loop`),
        on_step_change: (idx) => events.push(`step:${idx}`),
        on_frame_error: (idx, error) => errors.push(`${idx}:${error.message}`),
      },
      { cache_max_frames: 4, scrub_settle_ms: 50, prefetch_delay_ms: 10, ...options },
    )
  })
  session_roots.push(destroy)
  flushSync()
  return { host, session, events, errors }
}

// Captures rAF callbacks so tests drive animation frames by hand
const stub_raf = (): FrameRequestCallback[] => {
  const callbacks: FrameRequestCallback[] = []
  vi.spyOn(globalThis, `requestAnimationFrame`).mockImplementation((callback) =>
    callbacks.push(callback),
  )
  vi.spyOn(globalThis, `cancelAnimationFrame`).mockImplementation(() => {})
  return callbacks
}

beforeEach(() => vi.useFakeTimers({ toFake: [`setTimeout`, `clearTimeout`] }))
afterEach(() => {
  for (const destroy of session_roots.splice(0)) destroy()
  vi.useRealTimers()
})

describe(`frame loading`, () => {
  it.each([`geometry`, `channels`])(
    `invalidates prepared prefetch and render acknowledgements when %s change`,
    async (setting) => {
      const run = trajectory_from_frames(frames(3))
      const prepare = new FramePreparer()
      const pending: { idx: number; signal?: AbortSignal; resolve: () => void }[] = []
      run.prepare_frame = (idx, preparation, signal) => {
        const request = Promise.withResolvers<DisplayFrame>()
        const frame = run.read_frame(idx)
        if (frame instanceof Promise) throw new TypeError(`Expected memory frame`)
        const settings = $state.snapshot(preparation)
        pending.push({
          idx,
          signal,
          resolve: () => request.resolve(prepare.prepare(frame, settings)),
        })
        return request.promise
      }
      const initial = { ...PREPARATION, polyhedra: {} } as const
      const { host, session } = make_session({
        run,
        preparation: initial,
        wait_for_render: true,
      })
      const settle = async (idx: number) => {
        pending[idx].resolve()
        await flush_microtasks()
      }
      await settle(0)
      const first = session.scene_frame
      const structure = session.current_structure
      if (!structure || !first?.polyhedra) throw new Error(`Expected prepared polyhedra`)
      const bonds = get_bond_data(structure, initial.bonding_strategy, initial.bonding_options)
      expect(compute_polyhedra(structure, bonds)).toBe(first.polyhedra)
      expect(session.mark_rendered(first)).toBe(true)
      session.player.play()
      expect(pending.map(({ idx }) => idx)).toStrictEqual([0, 1])
      if (setting === `geometry`)
        host.preparation = { ...initial, polyhedra: { min_neighbors: 10 } }
      else host.channels = { vectors: [] }
      flushSync()
      expect(pending[1].signal?.aborted).toBe(true)
      expect(session.mark_rendered(first)).toBe(false)
      expect(session.current_frame).toBeNull()
      const displayed = session.wait_for_frame(0, new AbortController().signal)
      await settle(1) // A superseded prefetch may still finish in a decoder.
      expect(session.scene_frame).toBe(first)
      await settle(2)
      expect(session.scene_frame?.preparation).toMatchObject(
        setting === `geometry`
          ? { polyhedra: { min_neighbors: 10 } }
          : { channels: { vectors: [] } },
      )
      expect(compute_polyhedra(structure, bonds, { min_neighbors: 10 })).not.toBe(
        first.polyhedra,
      )
      expect(session.mark_rendered(session.scene_frame)).toBe(true)
      await displayed
    },
  )
  it(`reloads cached synchronous frames when channels change and exports complete data`, async () => {
    const frame_list = frames(3)
    for (const frame of frame_list)
      for (const site of frame.structure.sites) {
        site.properties.force = [1, 2, 3]
        site.properties.velocity = [4, 5, 6]
      }
    for (const site of frame_list[2].structure.sites) delete site.properties.velocity
    const run = trajectory_from_frames(frame_list)
    const read = vi.spyOn(run, `read_frame`)
    const { host, session } = make_session({ run, channels: { vectors: [] } })
    expect(session.numeric_frame?.vector_keys).toStrictEqual([])
    expect(session.numeric_frame?.available_vector_keys).toStrictEqual([`force`, `velocity`])
    session.commit(1)
    flushSync()
    session.commit(0)
    flushSync()
    const reads = read.mock.calls.length
    host.channels = { vectors: [`velocity`] }
    flushSync()
    expect(read).toHaveBeenCalledTimes(reads + 1)
    expect(session.numeric_frame?.vector_keys).toStrictEqual([`velocity`])
    const displayed = session.numeric_frame
    const exported = await session.resolve_frame(0)
    expect(exported?.structure.sites[0].properties).toMatchObject({
      force: [1, 2, 3],
      velocity: [4, 5, 6],
    })
    expect(session.numeric_frame).toBe(displayed)
    session.commit(2)
    flushSync()
    // Selection allows a channel to be absent at a different step; mandatory analysis
    // channels are validated by the accumulator instead.
    expect(session.numeric_frame?.vector_keys).toStrictEqual([])
    session.commit(0)
    flushSync()
    host.channels = undefined
    flushSync()
    expect(session.numeric_frame?.vector_keys).toStrictEqual([`force`, `velocity`])
  })
  it(`replaces topology when switching equal-size runs with sampled previews`, () => {
    const make_run = (numbers: number[]) =>
      sync_run({
        label: `fixed-order MD`,
        frame_count: 1,
        atom_count: numbers.length,
        preview: { step: 0, metadata: { render_sample: true }, structure: { sites: [] } },
        read: () =>
          create_numeric_md_frame(
            new Float64Array(numbers.length * 3),
            Uint8Array.from(numbers),
            undefined,
            undefined,
            0,
            {},
            [],
          ),
        provenance: {},
        metadata: {},
        warnings: [],
        properties: new TrajectoryProperties(),
      })
    const { host, session } = make_session({ run: make_run([14, 32, 1]) })
    const first = session.current_structure?.sites
    expect(first?.map(({ label }) => label)).toStrictEqual([`Si1`, `Ge2`, `H3`])
    host.run = make_run([1, 8, 6])
    flushSync()
    const second = session.current_structure?.sites
    expect(second).not.toBe(first)
    expect(second?.map(({ label }) => label)).toStrictEqual([`H1`, `O2`, `C3`])
  })

  it(`loads complete frame zero when the host supplies only a sampled preview`, async () => {
    const backing = trajectory_from_frames(frames(2))
    const summary = summarize_run(backing)
    summary.atom_count = 1_000_000
    summary.preview = {
      ...summary.preview,
      metadata: { render_sample: true },
      structure: { ...summary.preview.structure, sites: [] },
    }
    const complete = backing.preview
    const pending = Promise.withResolvers<NumericFrame>()
    const read = vi.fn(() => pending.promise)
    const run = host_run(summary, read)
    expect(run.atom_count).toBe(1_000_000)
    const { session } = make_session({ run })
    expect(read).toHaveBeenCalledWith(0, expect.any(AbortSignal), undefined)
    expect(session.current_structure).toBeUndefined()
    pending.resolve(encode_frame(complete))
    await pending.promise
    await Promise.resolve()
    flushSync()
    expect(session.current_frame).toStrictEqual(complete)
    expect(session.current_structure?.sites).toHaveLength(3)
    expect(await session.resolve_frame(0)).toStrictEqual(complete)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it(`serves sync runs immediately and clamps out-of-range indices with a notification`, () => {
    const run = trajectory_from_frames(frames(5))
    const { host, session, events } = make_session({ run, index: Number.MAX_SAFE_INTEGER })
    expect(host.index).toBe(4)
    expect(events).toStrictEqual([`step:4`])
    expect(session.current_frame?.step).toBe(40)
    const last_frame = materialize_frame_result(run.read_frame(4))
    if (last_frame instanceof Promise) throw new TypeError(`Expected a synchronous memory run`)
    expect(session.current_structure).toStrictEqual(last_frame.structure)
    expect(session.loading).toBe(false)
    host.index = -3
    flushSync()
    expect(host.index).toBe(0)
    expect(session.current_frame?.step).toBe(0)
  })

  // Effects flush in creation order, so the request effect used to see the raw 2.6 and trip
  // run.read_frame's RangeError; NaN normalized to null, which cleared the displayed frame AND
  // left the correction effect nothing to write back, so the viewer stayed blank with no way out
  // frame 0 is the synchronous preview, so the NaN row corrects without an async read
  it.each([
    [`a fractional`, 2.6, 2, [2]],
    [`a non-finite`, Number.NaN, 0, []],
  ])(`corrects %s host index instead of erroring`, (_label, index, expected, want_reads) => {
    const { run, reads } = make_async_run(frames(5))
    const { host, session, events, errors } = make_session({ run })
    host.index = index
    flushSync()
    expect(errors).toStrictEqual([])
    expect(reads).toStrictEqual(want_reads)
    expect(host.index).toBe(expected)
    expect(events).toStrictEqual([`step:${expected}`])
    expect(session.current_structure).toBeDefined()
    expect(session.controller.set_step(3.9)).toBe(3)
  })

  it(`latest request wins: a superseded async read is aborted and never displayed`, async () => {
    const { run, pending, reads, resolve_next } = make_async_run(frames(6))
    const { host, session, errors } = make_session({ run })
    // frame 0 is the preview: shown synchronously
    expect(session.current_frame?.step).toBe(0)
    host.index = 3
    flushSync()
    expect(session.loading).toBe(true)
    expect(session.current_frame).toBeNull()
    // the 3D view keeps this run's structure while the new frame loads (toEqual: the host
    // holds the run in deep $state, so the preview read through it is a proxy)
    expect(session.current_structure).toStrictEqual(run.preview.structure)
    host.index = 5
    flushSync()
    // the read for frame 3 was aborted (removed from pending) before a newer one started
    expect(reads).toStrictEqual([3, 5])
    expect(pending.map(({ idx }) => idx)).toStrictEqual([5])
    await resolve_next()
    expect(session.current_frame?.step).toBe(50)
    expect(session.loading).toBe(false)
    expect(errors).toStrictEqual([])
  })

  it.each([false, true])(`reports current frame read failures (sync: %s)`, async (sync) => {
    const { run, pending, resolve_next } = make_async_run(frames(4))
    if (sync) {
      const read_frame = run.read_frame
      run.read_frame = (idx, ...args) => {
        if (idx === 2) throw new Error(`disk on fire`)
        return read_frame(idx, ...args)
      }
    }
    const { host, session, errors } = make_session({ run })
    host.index = 2
    flushSync()
    if (!sync) pending[0].reject(new Error(`disk on fire`))
    await resolve_next()
    expect(errors).toStrictEqual([`2:disk on fire`])
    expect(session.current_frame).toBeNull()
  })

  it(`caches frames per run (LRU by count) and drops the cache on a run swap`, async () => {
    const first = make_async_run(frames(10))
    const { host, session } = make_session({ run: first.run })
    for (const idx of [1, 2, 3, 4]) {
      host.index = idx
      flushSync()
      await first.resolve_next()
    }
    expect(session.cached_frames).toBe(4) // cache_max_frames, frame 0 evicted
    expect(first.reads).toStrictEqual([1, 2, 3, 4])
    host.index = 3 // cached: no new read
    flushSync()
    expect(first.reads).toStrictEqual([1, 2, 3, 4])
    expect(session.current_frame?.step).toBe(30)
    const second = make_async_run(frames(10, 2))
    host.run = second.run
    flushSync()
    // index 3 of the new run is not loaded yet: its preview shows meanwhile, never the old run
    expect(session.cached_frames).toBe(0)
    expect(session.current_structure?.sites).toHaveLength(2)
    expect(session.current_frame).toBeNull()
    await second.resolve_next()
    expect(session.current_frame?.structure.sites).toHaveLength(2)
    expect(session.cached_frames).toBe(1)
  })

  it.each([false, true])(
    `bounds rich site records without restricting compact arrays: %s`,
    (compact) => {
      const frame_list = frames(4)
      if (!compact)
        for (const frame of frame_list)
          for (const site of frame.structure.sites) site.properties.custom_label = site.label
      const run = trajectory_from_frames(frame_list)
      const { host, session } = make_session({ run }, { cache_max_site_records: 3 })
      for (const idx of [1, 2, 3]) {
        host.index = idx
        flushSync()
      }
      expect(session.cached_frames).toBe(compact ? 4 : 1)
    },
  )

  it(`evicts vector-heavy frames by bytes and keeps an oversized current frame usable`, async () => {
    const frame_list = frames(3)
    const bytes = display_frame_bytes({ frame: encode_frame(frame_list[0]) })
    for (const site of frame_list[1].structure.sites) {
      site.properties.force = [1, 2, 3]
      site.properties.velocity = [4, 5, 6]
    }
    const run = trajectory_from_frames(frame_list)
    const { host, session } = make_session({ run }, { cache_max_bytes: bytes })
    expect(session.cached_bytes).toBe(bytes)
    host.index = 1
    flushSync()
    expect(session.cached_frames).toBe(1)
    expect(session.cached_bytes).toBeGreaterThan(bytes)
    expect(session.current_frame?.step).toBe(10)
    host.index = 2
    flushSync()
    expect(session.cached_frames).toBe(1)
    expect(session.cached_bytes).toBe(bytes)
    session.dispose()
    expect(session.cached_bytes).toBe(0)
  })

  it.each([
    [false, 3, 4, [2]],
    [false, 5, 4, [2]],
    [false, 6, 4, [2, 3]],
    [false, 200_000, 4, [2, 3]],
    [true, 6, 4, [2, 5, 3]],
    [true, 200_000, 1, [2]],
    [true, 200_000, 2, [2, 5, 3]],
    [true, 200_000, 4, [2, 5, 3, 4]],
    [true, 200_000, 4, [2, 5, 3], 2],
  ] as const)(
    `prefetch preserves the displayed frame: sync=%s, site records=%i, frames=%i`,
    async (
      synchronous,
      cache_max_site_records,
      cache_max_frames,
      expected_reads,
      // `as const` rows would narrow an unannotated `byte_frames` to their literal
      // oxlint-disable-next-line no-inferrable-types
      byte_frames: number = Infinity,
    ) => {
      const frame_list = frames(8)
      for (const frame of frame_list)
        for (const site of frame.structure.sites) site.properties.custom_label = site.label
      const delayed = make_async_run(frame_list)
      const run = synchronous ? trajectory_from_frames(frame_list) : delayed.run
      const read_frame = vi.spyOn(run, `read_frame`)
      const { host, session } = make_session(
        { run },
        {
          cache_max_site_records,
          cache_max_frames,
          cache_max_bytes:
            display_frame_bytes({ frame: encode_frame(run.preview) }) * byte_frames,
        },
      )
      read_frame.mockClear()
      host.index = 2
      flushSync()
      // Revisit a cached frame whose immediate successor has not been loaded yet.
      const revisiting = synchronous && cache_max_frames > 1
      if (revisiting) {
        host.index = 5
        flushSync()
        host.index = 2
        flushSync()
      }
      await delayed.resolve_next()
      expect(read_frame.mock.calls.map(([idx]) => idx)).toStrictEqual(
        revisiting ? [2, 5] : [2],
      )
      vi.advanceTimersByTime(10)
      await delayed.resolve_next()
      expect((await session.resolve_frame(2))?.step).toBe(20)
      expect(read_frame.mock.calls.map(([idx]) => idx)).toStrictEqual(expected_reads)
      if (expected_reads.some((idx) => idx === 3)) {
        host.index = 3
        flushSync()
        expect(session.current_frame?.step).toBe(30)
        expect(read_frame.mock.calls.map(([idx]) => idx)).toStrictEqual(expected_reads)
      }
    },
  )
})

describe(`scrub vs commit`, () => {
  it(`coalesces a slider burst into one rAF write, settles after the quiet period, and no-ops on a non-finite index`, () => {
    const raf_callbacks = stub_raf()
    const run = trajectory_from_frames(frames(20))
    const { host, session, events } = make_session({ run })
    session.scrub(4)
    session.scrub(7)
    session.scrub(9)
    expect(session.scrubbing).toBe(true)
    expect(host.index).toBe(0)
    expect(raf_callbacks).toHaveLength(1)
    raf_callbacks[0](16)
    flushSync()
    expect(host.index).toBe(9)
    expect(events).toStrictEqual([`step:9`])
    expect(session.scrubbing).toBe(true)
    vi.advanceTimersByTime(50)
    flushSync()
    expect(session.scrubbing).toBe(false)
    // commit flushes a pending scrub immediately and clears scrubbing
    session.scrub(12)
    session.commit()
    expect(host.index).toBe(12)
    expect(session.scrubbing).toBe(false)
    session.commit(99)
    expect(host.index).toBe(19)
    session.commit(19) // no-op: no duplicate event
    expect(events).toStrictEqual([`step:9`, `step:12`, `step:19`])
    // A non-finite index (an empty range input's valueAsNumber, or NaN from a zero-width
    // layout) is a no-op, not a silent jump to frame 0
    session.scrub(Number.NaN)
    raf_callbacks.at(-1)?.(16)
    flushSync()
    expect(host.index).toBe(19)
    session.commit(Number.NaN)
    expect(host.index).toBe(19)
    expect(events).toStrictEqual([`step:9`, `step:12`, `step:19`])
  })

  it.each([undefined, 1])(
    `with read_concurrency %s, navigation keeps superseded async reads, showing each as it lands`,
    async (read_concurrency) => {
      const raf_callbacks = stub_raf()
      const { run, pending, reads } = make_async_run(frames(8), read_concurrency)
      const { host, session } = make_session({ run })
      const scrub_to = (idx: number) => {
        session.scrub(idx)
        raf_callbacks.at(-1)?.(16)
        flushSync()
      }
      const pending_idxs = () => pending.map(({ idx }) => idx)
      const land = async (idx: number) => {
        const [entry] = pending.splice(pending_idxs().indexOf(idx), 1)
        entry.resolve()
        await flush_microtasks()
      }
      for (const idx of [2, 4, 6]) scrub_to(idx)
      expect(reads).toStrictEqual([2, 4, 6])
      // a source that can't pipeline frees its decoder for the target instead
      expect(pending_idxs()).toStrictEqual(read_concurrency ? [2, 4, 6] : [6])
      if (!read_concurrency) return
      // the settled drag reads nothing ahead while the host still owes more than the cap
      await vi.advanceTimersByTimeAsync(100)
      expect(reads).toStrictEqual([2, 4, 6])
      // a slow source trails the drag: frame 4 shows before the target lands, dropping 2
      await land(4)
      expect(session.scene_frame?.idx).toBe(4)
      expect(session.current_frame).toBeNull()
      expect(pending_idxs()).toStrictEqual([6])
      await land(6)
      expect(session.current_frame?.step).toBe(60)
      // dragging back over a frame still in flight adopts its read instead of re-reading it
      for (const idx of [7, 5, 7]) scrub_to(idx)
      expect(reads.slice(3)).toStrictEqual([7, 5])
      await land(7)
      expect(session.current_frame?.step).toBe(70)
      expect(pending_idxs()).toStrictEqual([])
      // held arrow keys (commits) trail too, and the target landing first drops older reads
      for (const idx of [1, 3, 5]) {
        session.commit(idx)
        flushSync()
      }
      expect(pending_idxs()).toStrictEqual([1, 3, 5])
      await land(5)
      expect(session.current_frame?.step).toBe(50)
      expect(pending_idxs()).toStrictEqual([])
      // a run swap drops the old run's reads
      session.commit(2)
      flushSync()
      expect(pending_idxs()).toStrictEqual([2])
      host.run = trajectory_from_frames(frames(8))
      host.index = 0
      flushSync()
      expect(pending_idxs()).toStrictEqual([])
      expect(host.index).toBe(0)
    },
  )

  it(`drops a pending scrub when the run is swapped before the next animation frame`, () => {
    const raf_callbacks = stub_raf()
    const { host, session, events } = make_session({ run: trajectory_from_frames(frames(20)) })
    session.scrub(7)
    // the viewer adopts a new run and resets its index, as Trajectory's adopt() does
    host.run = trajectory_from_frames(frames(20))
    host.index = 0
    flushSync()
    raf_callbacks[0](16)
    flushSync()
    expect(host.index).toBe(0)
    expect(events).toStrictEqual([])
  })
})

describe(`controller and playback`, () => {
  it.each([
    { site_counts: [3, 3, 3, 3], fits: true },
    { site_counts: [3, 9, 3, 6], fits: true },
    { site_counts: [3, 3, 3, 3], fits: false },
    { site_counts: [3, 9, 3, 6], fits: false },
  ])(
    `retains playback history only while its budget fits: %j`,
    async ({ site_counts, fits }) => {
      stub_raf()
      const frame_list = site_counts.map((count, idx) =>
        make_trajectory_frame(idx * 10, count),
      )
      const run = trajectory_from_frames(frame_list)
      Object.defineProperty(run, `preparation_concurrency`, { value: 3 })
      const prepare = vi.fn(async (idx: number, preparation: FramePreparation) => ({
        frame: await run.read_frame(idx),
        preparation,
      }))
      run.prepare_frame = prepare
      const total_bytes = frame_list.reduce(
        (total, frame) => total + display_frame_bytes({ frame: encode_frame(frame) }),
        0,
      )
      const cache_max_bytes = total_bytes / (fits ? 1 : 2)
      const { host, session } = make_session(
        { run, preparation: PREPARATION },
        { cache_max_bytes },
      )
      await vi.advanceTimersByTimeAsync(0)
      flushSync()
      const first = session.numeric_frame
      const coordinates = first?.coordinates.slice()
      session.player.play()
      for (let step = 0; step < frame_list.length * 3; step++) {
        host.index = step % frame_list.length
        flushSync()
        await vi.advanceTimersByTimeAsync(0)
        flushSync()
        expect(session.current_frame?.step).toBe(host.index * 10)
        expect(session.cached_bytes).toBeLessThanOrEqual(cache_max_bytes)
      }
      expect(first?.coordinates).toStrictEqual(coordinates)
      if (fits) {
        expect(prepare.mock.calls.map(([idx]) => idx)).toStrictEqual([0, 1, 2, 3])
        expect(session.cached_frames).toBe(frame_list.length)
      } else {
        expect(prepare.mock.calls.length).toBeGreaterThan(frame_list.length)
        expect(session.cached_frames).toBeLessThan(frame_list.length)
      }
    },
  )
  it.each([false, true])(
    `bounds retained prefetch when the next frame grows (playing: %s)`,
    async (playing) => {
      stub_raf()
      const frame_list = frames(5)
      frame_list[1] = make_trajectory_frame(10, 30)
      const run = trajectory_from_frames(frame_list)
      Object.defineProperty(run, `preparation_concurrency`, { value: 3 })
      const requests = new Map<number, { signal?: AbortSignal; resolve: () => void }>()
      run.prepare_frame = (idx, preparation, signal) => {
        const pending = Promise.withResolvers<DisplayFrame>()
        const frame = run.read_frame(idx)
        if (frame instanceof Promise) throw new TypeError(`Expected memory frame`)
        requests.set(idx, { signal, resolve: () => pending.resolve({ frame, preparation }) })
        signal?.addEventListener(`abort`, () => pending.reject(signal.reason), { once: true })
        return pending.promise
      }
      const bytes = display_frame_bytes({ frame: encode_frame(run.preview) })
      const { host, session } = make_session(
        { run, preparation: PREPARATION },
        { cache_max_bytes: bytes * 4 },
      )
      const settle = async (idx: number) => {
        requests.get(idx)?.resolve()
        await vi.advanceTimersByTimeAsync(0)
        flushSync()
      }
      await settle(0)
      if (playing) {
        session.player.play()
        await settle(2)
        await settle(3)
        host.index = 1
        flushSync()
        await settle(1)
        // The adopted oversized frame keeps only its nearest lookahead, including
        // when the farther frames already finished before its size was known.
        expect(requests.get(3)?.signal?.aborted).toBe(true)
        expect(requests.get(2)?.signal?.aborted).toBe(false)
        expect(session.current_frame?.step).toBe(10)
      } else {
        await vi.advanceTimersByTimeAsync(10)
        await settle(1)
        expect(requests.get(1)?.signal?.aborted).toBe(true)
        expect(session.cached_bytes).toBe(bytes)
        expect(session.current_frame?.step).toBe(0)
      }
    },
  )
  it.each([2, 4, 7, 9])(
    `prepares a byte-bounded window of %i frames and cancels it on seek`,
    async (capacity) => {
      stub_raf()
      const { run, pending, reads, resolve_next } = make_async_run(frames(12))
      Object.defineProperty(run, `preparation_concurrency`, { value: 3 })
      run.prepare_frame = async (idx, preparation, signal) => ({
        frame: await run.read_frame(idx, signal),
        preparation,
      })
      const bytes = display_frame_bytes({ frame: encode_frame(run.preview) })
      const { host, session } = make_session(
        { run, preparation: { ...PREPARATION, bonds: false } },
        { cache_max_bytes: bytes * capacity, cache_max_frames: capacity },
      )
      await vi.advanceTimersByTimeAsync(0)
      flushSync()
      session.player.play()
      flushSync()
      expect(reads).toStrictEqual(Array.from({ length: capacity - 1 }, (_, idx) => idx + 1))
      await resolve_next()
      host.index = 1
      flushSync()
      // A completed prefetch is immediately displayable, without another loading cycle.
      expect(session.loading).toBe(false)
      expect(session.current_frame?.step).toBe(10)
      await vi.advanceTimersByTimeAsync(0)
      flushSync()
      expect(session.current_frame?.step).toBe(10)
      expect(reads).toStrictEqual(Array.from({ length: capacity }, (_, idx) => idx + 1))
      expect(session.cached_bytes).toBeLessThanOrEqual(bytes * capacity)
      host.index = 6
      flushSync()
      expect(pending.map(({ idx }) => idx)).toStrictEqual([6])
      expect(session.current_frame).toBeNull()
      expect(session.scene_frame?.idx).toBe(1)
      await resolve_next()
      await vi.advanceTimersByTimeAsync(0)
      flushSync()
      expect(session.current_frame?.step).toBe(60)
      session.player.pause()
      expect(pending).toHaveLength(0)
    },
  )

  it.each([
    [undefined, 64, [1]],
    // a pipelining source keeps that many reads unanswered, within the cache budget
    [8, 64, [1, 2, 3, 4, 5, 6, 7, 8]],
    [8, 4, [1, 2, 3]],
    [0, 64, [1]], // zero pipelines nothing, yet still reads one ahead
  ])(
    `plays with read_concurrency %s and cache_max_frames %i reading %o ahead`,
    async (read_concurrency, cache_max_frames, expected) => {
      stub_raf()
      const { run, reads } = make_async_run(frames(40), read_concurrency)
      const { session } = make_session({ run, fps: 30 }, { cache_max_frames })
      session.player.play()
      flushSync()
      await vi.advanceTimersByTimeAsync(0)
      expect(reads).toStrictEqual(expected)
    },
  )

  it(`keeps the read-ahead pipeline when playback skips an unreadable frame`, async () => {
    const raf_callbacks = stub_raf()
    vi.spyOn(performance, `now`).mockReturnValue(0)
    vi.spyOn(console, `warn`).mockImplementation(() => {}) // the failed prefetch
    const { run, pending, reads } = make_async_run(frames(20), 4)
    const { host, session } = make_session({ run, fps: 30 })
    session.player.play()
    flushSync()
    await vi.advanceTimersByTimeAsync(0)
    expect(reads).toStrictEqual([1, 2, 3])
    raf_callbacks.at(-1)?.(34)
    flushSync()
    pending.shift()?.reject(new Error(`Read failed`))
    await vi.advanceTimersByTimeAsync(0)
    expect(session.skip_warnings).toStrictEqual([
      `Playback skipped unreadable frame 2: Read failed`,
    ])
    raf_callbacks.at(-1)?.(68)
    flushSync()
    await vi.advanceTimersByTimeAsync(0)
    // Frame 3's read-ahead stays in flight instead of being aborted and re-issued
    expect([host.index, reads, pending.map(({ idx }) => idx)]).toStrictEqual([
      2,
      [1, 2, 3],
      [2, 3],
    ])
  })

  it(`adopts large-frame read-ahead without duplicate reads or evicting the display`, async () => {
    const raf_callbacks = stub_raf()
    vi.spyOn(performance, `now`).mockReturnValue(0)
    const { run, reads, resolve_next, unanswered } = make_async_run(frames(4))
    const cache_max_bytes = display_frame_bytes({ frame: encode_frame(run.preview) })
    const { session } = make_session({ run, fps: 30 }, { cache_max_bytes })
    session.player.play()
    flushSync()
    await vi.advanceTimersByTimeAsync(0)
    expect(reads).toStrictEqual([1])
    await resolve_next()
    expect(session.current_frame?.step).toBe(0)
    expect(session.cached_frames).toBe(1)
    raf_callbacks.at(-1)?.(34)
    flushSync()
    await Promise.resolve()
    flushSync()
    expect(session.current_frame?.step).toBe(10)
    expect(reads).toStrictEqual([1, 2])
    session.player.pause()
    await flush_microtasks()
    // the read-ahead is dropped; the rounded frame on screen is re-read exactly
    expect(unanswered()).toStrictEqual([[1, false]])
    expect(session.current_frame?.step).toBe(10)
  })

  it(`advances only after read and render, rejects stale acknowledgements and skips failures`, async () => {
    const raf_callbacks = stub_raf()
    vi.spyOn(performance, `now`).mockReturnValue(0)
    const { run, pending, reads, resolve_next } = make_async_run(frames(4))
    const { host, session, errors } = make_session({ run, fps: 30, wait_for_render: true })
    const skipped = `Playback skipped unreadable frame 3: Read failed`
    const state = () => [...errors, ...session.skip_warnings, session.player.is_playing]
    const tick = (time: number) => {
      raf_callbacks.at(-1)?.(time)
      flushSync()
    }
    session.player.play()
    flushSync()
    const initial_snapshot = session.scene_frame
    session.mark_rendered(initial_snapshot)
    tick(34)
    expect(reads).toStrictEqual([1])
    for (const time of [68, 102, 500]) tick(time)
    expect(host.index).toBe(1)
    expect(pending.map(({ idx }) => idx)).toStrictEqual([1])
    await resolve_next()
    expect(session.current_frame?.step).toBe(10)
    const exported = vi.fn()
    const capture = session.wait_for_frame(1, new AbortController().signal).then(exported)
    await Promise.resolve()
    expect(exported).not.toHaveBeenCalled()
    tick(520)
    expect(host.index).toBe(1)
    expect(session.mark_rendered(initial_snapshot)).toBe(false)
    const submitted = session.scene_frame
    expect(session.mark_rendered(submitted)).toBe(true)
    expect(session.mark_rendered(submitted)).toBe(false)
    await capture
    expect(exported).toHaveBeenCalledOnce()
    await session.wait_for_frame(1, new AbortController().signal)
    await expect(session.wait_for_frame(0, new AbortController().signal)).rejects.toThrow(
      `Frame 1 is not the requested display frame`,
    )
    tick(534)
    expect(reads).toStrictEqual([1, 2])
    expect(host.index).toBe(2)
    const failed_capture = session
      .wait_for_frame(2, new AbortController().signal)
      .catch((error: unknown) => error)
    pending[0].reject(new Error(`Read failed`))
    await resolve_next()
    expect(await failed_capture).toMatchObject({ message: `Read failed` })
    await expect(session.wait_for_frame(2, new AbortController().signal)).rejects.toThrow(
      `Read failed`,
    )
    expect(state()).toStrictEqual([skipped, true]) // stepped past it, no render to wait for
    tick(568)
    expect([host.index, reads]).toStrictEqual([3, [1, 2, 3]])
    host.index = 2 // a seek to it, even during playback, pauses on the error instead
    flushSync()
    pending[0].reject(new Error(`Read failed`))
    await resolve_next()
    expect(state()).toStrictEqual([`2:Read failed`, skipped, false])
    expect(pending).toHaveLength(0) // pausing on the error doesn't retry the failed read
  })

  const steps = (count: number) => Array.from({ length: count }, (_unused, idx) => idx + 1)
  it.each([
    { bad: [2], visited: [1, 2, 3, 0, 1, 2, 3, 0], shown: [1, 1, 3, 0, 1, 1, 3, 0] },
    // A readable frame between skips resets the cap
    {
      bad: steps(11).map((idx) => 2 * idx - 1),
      visited: steps(22),
      shown: steps(22).map((idx) => idx - (idx % 2)),
    },
    // Unreadable frames in a row past the cap suggest a failing source: pause on the error
    { bad: steps(11), visited: [...steps(11), 11], shown: Array(12).fill(0), capped: true },
  ])(`playback skips unreadable frames once each: $bad`, ({ bad, visited, shown, capped }) => {
    const raf_callbacks = stub_raf()
    vi.spyOn(performance, `now`).mockReturnValue(0)
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {}) // failed prefetches
    const run = trajectory_from_frames(frames(Math.max(...bad) + 2))
    const { read_frame } = run
    run.read_frame = (idx, ...args) => {
      if (bad.includes(idx)) throw new Error(`non-finite ${idx}`)
      return read_frame(idx, ...args)
    }
    const { host, session, errors } = make_session({ run, fps: 10 })
    const trace: [number, number | undefined][] = []
    const tick = () => {
      raf_callbacks.at(-1)?.((trace.length + 1) * 100)
      flushSync()
      trace.push([host.index, session.scene_frame?.idx])
    }
    session.player.play()
    flushSync()
    for (const _step of visited) tick()
    // Skipped frames keep showing the last readable one; looping passes them without repeats
    expect(trace).toStrictEqual(visited.map((idx, step) => [idx, shown[step]]))
    expect(session.skip_warnings).toStrictEqual(
      bad
        .slice(0, capped ? 10 : undefined)
        .map((idx) => `Playback skipped unreadable frame ${idx + 1}: non-finite ${idx}`),
    )
    // Failed prefetches log until playback skips the frame (a capped streak only logs its first)
    expect(warn.mock.calls.map(([message]) => message)).toStrictEqual(
      bad.slice(0, capped ? 1 : undefined).map((idx) => `Prefetch of frame ${idx} failed:`),
    )
    expect(errors).toStrictEqual(capped ? [`11:non-finite 11`] : [])
    expect(session.player.is_playing).toBe(!capped)
    if (capped) {
      session.player.play() // resuming retries the frame and steps past it with a fresh cap
      flushSync()
      tick()
      expect(trace.at(-1)).toStrictEqual([12, 12])
      expect([session.skip_warnings.length, session.player.is_playing]).toStrictEqual([
        11,
        true,
      ])
    }
    host.run = trajectory_from_frames(frames(2)) // a new run starts without them
    flushSync()
    expect(session.skip_warnings).toStrictEqual([])
  })

  it.each([`abort`, `seek`, `replace`, `dispose`, `settings`, `hide`] as const)(
    `settles a pending capture on %s`,
    async (action) => {
      const { session, host } = make_session({
        run: trajectory_from_frames(frames(3)),
        wait_for_render: true,
      })
      const controller = new AbortController()
      const capture = session
        .wait_for_frame(0, controller.signal)
        .catch((error: unknown) => error)
      if (action === `abort`) controller.abort()
      else if (action === `seek`) session.commit(1)
      else if (action === `replace`) host.run = trajectory_from_frames(frames(3))
      else if (action === `settings`) host.channels = { vectors: [] }
      else if (action === `hide`) host.wait_for_render = false
      else session.dispose()
      flushSync()
      if (action === `settings`) {
        expect(session.mark_rendered(session.scene_frame)).toBe(true)
        expect(await capture).toBeUndefined()
      } else expect(await capture).toMatchObject({ name: `AbortError` })
    },
  )

  it(`controller bounds the step, reports state and pauses playback on seek`, () => {
    const run = trajectory_from_frames(frames(5))
    const { host, session, events } = make_session({ run })
    expect(session.controller.set_step(99)).toBe(4)
    expect(host.index).toBe(4)
    expect(session.controller.set_step(-2.5)).toBe(0)
    expect(() => session.controller.set_step(NaN)).toThrow(/finite/)
    session.controller.play()
    flushSync()
    expect(session.player.is_playing).toBe(true)
    session.controller.set_step(2)
    flushSync()
    expect(session.player.is_playing).toBe(false)
    expect(session.controller.state()).toStrictEqual({ current_step_idx: 2, total_frames: 5 })
    expect(events).toStrictEqual([`step:4`, `step:0`, `play`, `pause`, `step:2`])
  })

  it(`auto_play starts once a run with more than one frame is present`, () => {
    const { host, session } = make_session({ auto_play: true })
    expect(session.player.is_playing).toBe(false)
    host.run = trajectory_from_frames(frames(3))
    flushSync()
    expect(session.player.is_playing).toBe(true)
  })
})

describe(`property mirroring`, () => {
  it(`tracks progressive property rows of the current run`, async () => {
    const backing = trajectory_from_frames(frames(3))
    const progressive = new TrajectoryProperties()
    const run = host_run(
      {
        ...summarize_run(backing),
        properties: { rows: [], complete: false, vector_maxima_pending: false },
      },
      async (idx) => backing.read_frame(idx),
    )
    Object.defineProperty(run, `properties`, { value: progressive })
    const { host, session } = make_session({ run })
    expect(session.property_rows).toStrictEqual([])
    expect(session.properties_complete).toBe(false)
    progressive.push([{ frame_number: 0, step: 0, properties: { energy: 1 } }])
    flushSync()
    expect(session.property_rows).toHaveLength(1)
    // Later batches within the mirror interval coalesce into one trailing write
    for (const frame_number of [1, 2, 3])
      progressive.push([{ frame_number, step: frame_number, properties: { energy: 1 } }])
    flushSync()
    expect(session.property_rows).toHaveLength(1)
    vi.advanceTimersByTime(250)
    flushSync()
    expect(session.property_rows).toHaveLength(4)
    // Completion flushes a pending batch immediately
    progressive.push([{ frame_number: 4, step: 4, properties: { energy: 1 } }])
    progressive.finish()
    flushSync()
    expect(session.property_rows).toHaveLength(5)
    expect(session.properties_complete).toBe(true)
    host.run = trajectory_from_frames(frames(2))
    flushSync()
    expect(session.property_rows).toHaveLength(2)
    expect(session.properties_complete).toBe(true)
    host.run = undefined
    flushSync()
    expect(session.property_rows).toStrictEqual([])
    expect(session.properties_complete).toBe(true)
  })
})

describe(`resolve_frame`, () => {
  it.each([false, true])(
    `exports source coordinates and vectors (hidden: %s)`,
    async (hidden) => {
      const frame_list = [make_trajectory_frame(0, 3, {}, { a: 10, b: 10, c: 10 })]
      frame_list[0].structure.sites[0].xyz = [12, 0, 0]
      frame_list[0].structure.sites[0].abc = [1.2, 0, 0]
      for (const frame of frame_list)
        for (const site of frame.structure.sites) site.properties.velocity = [1, 2, 3]
      const run = trajectory_from_frames(frame_list)
      const prepare = new FramePreparer()
      run.prepare_frame = async (idx, options, signal) =>
        prepare.prepare(await run.read_frame(idx, signal, options.channels), options)
      const read = vi.spyOn(run, `read_frame`)
      const { session } = make_session({
        run,
        preparation: {
          ...PREPARATION,
          bonds: false,
          ...(hidden && { channels: { vectors: [] } }),
        },
      })
      await flush_microtasks()
      const displayed = session.current_frame
      expect(session.numeric_frame?.wrapped).toBe(true)
      // Wrapping 1.2 fractional cells and scaling by 10 incurs 4.44e-16 absolute error.
      expect(Math.abs((session.numeric_frame?.coordinates[0] ?? NaN) - 2)).toBeLessThanOrEqual(
        4 * Number.EPSILON,
      )
      if (hidden)
        expect(displayed?.structure.sites[0].properties).not.toHaveProperty(`velocity`)
      const cached_bytes = session.cached_bytes
      const exported = await session.resolve_frame(0)
      expect(exported?.structure.sites[0].properties.velocity).toStrictEqual([1, 2, 3])
      expect(exported?.structure.sites[0].xyz).toStrictEqual([12, 0, 0])
      expect(exported?.structure.sites[0].abc).toStrictEqual([1.2, 0, 0])
      expect(read.mock.calls.at(-1)).toStrictEqual([0, undefined])
      expect(session.current_frame).toBe(displayed)
      expect(session.cached_bytes).toBe(cached_bytes)
    },
  )
  // A remote host rounds frames read during playback (TrajectoryRun.rounds_display_frames):
  // pausing re-reads the shown frame exactly, and an export never reuses a rounded copy.
  // Prepared reads (a host run with worker preparation) pass the precision on too.
  it.each([
    [true, false],
    [false, false],
    [true, true],
  ])(
    `playback reads are rounded only from a rounding source (%s, prepared %s), paused reads exact`,
    async (rounds, prepares) => {
      const run = Object.assign(trajectory_from_frames(frames(3)), {
        ...(rounds && { rounds_display_frames: true as const }),
      })
      const source_read = run.read_frame.bind(run)
      const read = vi.spyOn(run, `read_frame`).mockImplementation((idx, signal, channels) => {
        const frame = source_read(idx, signal, channels)
        if (frame instanceof Promise) throw new TypeError(`Memory runs read synchronously`)
        return channels?.precision === `display` ? { ...frame, approximate: true } : frame
      })
      if (prepares)
        run.prepare_frame = async (idx, preparation, signal) => ({
          frame: await run.read_frame(idx, signal, preparation.channels),
          preparation,
        })
      const { host, session } = make_session({
        run,
        ...(prepares && { preparation: PREPARATION }),
      })
      await flush_microtasks()
      expect(session.numeric_frame?.approximate).toBeUndefined()
      session.player.play()
      host.index = 1
      flushSync()
      await flush_microtasks()
      expect(session.numeric_frame?.approximate).toBe(rounds || undefined)
      read.mockClear()
      session.player.pause()
      flushSync()
      await flush_microtasks()
      // exact frame 1 replaces the rounded one; a local source had nothing to re-read
      expect(session.numeric_frame?.approximate).toBeUndefined()
      expect(read.mock.calls.map(([idx, , channels]) => [idx, channels])).toStrictEqual(
        rounds ? [[1, undefined]] : [],
      )
      read.mockClear()
      expect((await session.resolve_frame(1))?.structure.sites).toHaveLength(3)
      expect(read).not.toHaveBeenCalled()
    },
  )
  // Pausing while a rounded read is in flight re-reads the bound frame exactly: the rounded
  // read may still land, but never stands in for the exact one or stays on screen
  it(`pausing re-reads the bound frame exactly, not reusing a rounded read in flight`, async () => {
    stub_raf()
    const { run, pending, resolve_next } = make_async_run(frames(6), 8)
    const { host, session } = make_session({ run })
    await flush_microtasks()
    session.player.play()
    host.index = 2
    flushSync()
    await vi.advanceTimersByTimeAsync(0)
    expect(pending.find(({ idx }) => idx === 2)?.rounded).toBe(true)
    session.player.pause()
    flushSync()
    await flush_microtasks()
    expect(pending.filter(({ idx, rounded }) => idx === 2 && !rounded)).toHaveLength(1)
    while (pending.length) await resolve_next()
    expect([host.index, session.current_frame?.step]).toStrictEqual([2, 20])
    expect(session.numeric_frame?.approximate).toBeUndefined()
  })
  it.each([0, 1, 2, 3, 4])(
    `re-reads a rounded frame that landed %i microtasks before the pause exactly once`,
    async (hops) => {
      stub_raf()
      const { run, pending, reads, resolve_next } = make_async_run(frames(6))
      const { host, session } = make_session({ run })
      await resolve_next()
      session.player.play()
      host.index = 1
      flushSync()
      pending.shift()?.resolve()
      for (let hop = 0; hop < hops; hop++) await Promise.resolve()
      session.player.pause()
      await flush_microtasks()
      while (pending.length) await resolve_next()
      expect(reads.filter((idx) => idx === 1)).toHaveLength(2) // rounded, then exact
      expect([session.current_frame?.step, session.numeric_frame?.approximate]).toStrictEqual([
        10,
        undefined,
      ])
    },
  )
  it(`shows a cached rounded frame at once on a paused seek, then reads it and its neighbor exactly`, async () => {
    stub_raf()
    // a pipelining source, whose superseded reads trail rather than abort
    const { run, reads, pending, resolve_next, unanswered } = make_async_run(frames(8), 4)
    const { host, session } = make_session({ run }, { cache_max_frames: 8 })
    await resolve_next()
    session.player.play()
    for (const idx of [1, 2, 3]) {
      host.index = idx
      flushSync()
      await resolve_next()
    }
    session.player.pause()
    await flush_microtasks()
    while (pending.length) await resolve_next() // frame 3 exact, rounded 1 and 2 cached
    const n_reads = reads.length
    const shown = () => [session.current_frame?.step, session.numeric_frame?.approximate]
    // seeking back over 1 adopts its exact read still under way instead of re-reading it
    for (const idx of [1, 5, 1]) {
      host.index = idx
      flushSync()
    }
    expect([shown(), unanswered(), reads.slice(n_reads)]).toStrictEqual([
      [10, true],
      [[1, false]],
      [1, 5],
    ])
    // an export waits for the exact frame, not the rounded stand-in rendered meanwhile,
    // whether it asked before or after that render
    const exported = vi.fn()
    const capture = () =>
      session.wait_for_frame(1, new AbortController().signal).then(exported)
    const captures = [capture()]
    expect(session.mark_rendered(session.scene_frame)).toBe(true)
    captures.push(capture())
    await flush_microtasks()
    expect(exported).not.toHaveBeenCalled()
    await resolve_next()
    expect(shown()).toStrictEqual([10, undefined])
    session.mark_rendered(session.scene_frame)
    await Promise.all(captures)
    expect(exported).toHaveBeenCalledTimes(2)
    // paused read-ahead upgrades the rounded frame 2 instead of counting it as present
    await vi.advanceTimersByTimeAsync(10)
    expect(unanswered()).toStrictEqual([[2, false]])
    await resolve_next()
    host.index = 2
    flushSync()
    expect([shown(), unanswered()]).toStrictEqual([[20, undefined], []])
  })
  it(`pausing on a frame playback skipped re-reads it exactly`, async () => {
    stub_raf()
    const { run, pending, resolve_next, unanswered } = make_async_run(frames(6))
    const { host, session } = make_session({ run })
    await resolve_next()
    session.player.play()
    host.index = 1
    flushSync()
    await resolve_next()
    host.index = 2
    flushSync()
    pending.shift()?.reject(new Error(`Read failed`))
    await flush_microtasks()
    // rounded frame 1 is still shown: the bound frame gets its exact read all the same
    expect([session.skip_warnings.length, session.scene_frame?.idx]).toStrictEqual([1, 1])
    session.player.pause()
    await flush_microtasks()
    expect(unanswered()).toStrictEqual([[2, false]])
  })
  // The pause re-read waits a microtask: a seek that follows the pause supersedes it, where
  // a pipelining host would otherwise answer the frame being left first
  it(`a controller seek during playback reads only its target exactly`, async () => {
    stub_raf()
    const { run, reads, resolve_next, unanswered } = make_async_run(frames(8), 4)
    const { host, session } = make_session({ run })
    await resolve_next()
    session.player.play()
    host.index = 1
    flushSync()
    await resolve_next()
    expect(session.numeric_frame?.approximate).toBe(true)
    session.player.pause()
    session.player.play() // resumed before the re-read: playback keeps its new read-ahead
    const n_reads = reads.length
    await flush_microtasks()
    expect(reads).toHaveLength(n_reads)
    session.controller.set_step(5)
    await flush_microtasks()
    expect(unanswered()).toStrictEqual([[5, false]])
  })
  it(`forwards cancellation to frame reads and allows retry`, async () => {
    const { run, reads, pending, resolve_next } = make_async_run(frames(6))
    const { session } = make_session({ run })
    const controller = new AbortController()
    const cancelled = new Error(`cancelled`)
    const aborted = session.resolve_frame(4, controller.signal)
    controller.abort(cancelled)
    await expect(aborted).rejects.toBe(cancelled)
    expect(pending).toHaveLength(0)
    await expect(session.resolve_frame(4, controller.signal)).rejects.toBe(cancelled)
    const retried = session.resolve_frame(4)
    await resolve_next()
    expect((await retried)?.step).toBe(40)
    expect(reads).toStrictEqual([4, 4])
  })

  it.each([`run swap`, `disposal`])(
    `returns cached source frames and rejects stale export after %s`,
    async (change) => {
      const { run, reads, resolve_next } = make_async_run(frames(6))
      const { host, session } = make_session({ run })
      const resolved = session.resolve_frame(4)
      await resolve_next()
      expect((await resolved)?.step).toBe(40)
      // Export reads are deliberately not cached (a whole-range export would evict playback's
      // frames), but frames playback already holds are served from the cache
      host.index = 2
      flushSync()
      await resolve_next()
      expect(await session.resolve_frame(2)).toMatchObject({ step: 20 })
      expect(reads).toStrictEqual([4, 2])
      expect(await session.resolve_frame(6)).toBeNull()
      const swapped = session.resolve_frame(5)
      if (change === `run swap`) host.run = trajectory_from_frames(frames(2))
      else session.dispose()
      flushSync()
      await resolve_next()
      expect(await swapped).toBeNull()
      if (change === `disposal`) expect(await session.resolve_frame(0)).toBeNull()
    },
  )
})
