import { get_custom_colors } from '#lib/structure/atom-properties.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import {
  compute_local_order,
  type LocalOrderOptions,
} from '#lib/structure-id/compute-local-order.ts'
import {
  create_local_order_tracker,
  local_order_color_config,
  solid_liquid_colors,
  SOLID_FRACTION_KEY,
} from '#lib/trajectory/local-order.svelte.ts'
import type { TrajectoryFrame } from '#lib/trajectory/index.ts'
import { trajectory_from_frames } from '#lib/trajectory/runs/memory.ts'
import { synthetic_coexistence_frames } from '#site/coexistence.ts'
import { rgb } from 'd3-color'
import { flushSync } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import { make_diamond, with_random_displacements } from '../structure-id/lattices.ts'

// The worker client, synchronous underneath (happy-dom has no Worker) but holding back the
// request for `held.structure` until held.release() lands it (or, given false, fails it like a
// worker error), to replay a late or failed request. Every request is logged, so tests can see
// what was asked for and what the cache saved.
const held = vi.hoisted(() => ({
  structure: undefined as unknown,
  release: undefined as ((ok?: boolean) => void) | undefined,
  calls: [] as { structure: unknown; options: LocalOrderOptions }[],
}))
vi.mock(`#lib/structure-id/async-compute.svelte.ts`, async () => {
  const { compute_local_order: compute } = await import(
    `#lib/structure-id/compute-local-order.ts`
  )
  return {
    compute_local_order_async: (structure: AnyStructure, options: LocalOrderOptions) => {
      held.calls.push({ structure, options })
      const result = compute(structure, options)
      if (structure !== held.structure) return Promise.resolve(result)
      return new Promise((resolve, reject) => {
        held.release = (ok = true) =>
          ok ? resolve(result) : reject(new Error(`worker failed`))
      })
    },
  }
})
// A tracker over a run of `shown` (while host.enabled) displaying host.frame_idx
type Host = { enabled: boolean; frame_idx: number; options?: Omit<LocalOrderOptions, `pbc`> }
const track = (host: Host, max_frames: number, shown: TrajectoryFrame[] = frames) => {
  const traj = trajectory_from_frames(shown)
  let tracker: ReturnType<typeof create_local_order_tracker> | undefined
  const dispose = $effect.root(() => {
    tracker = create_local_order_tracker({
      run: () => (host.enabled ? traj : undefined),
      frame: () => ({ idx: host.frame_idx, structure: shown[host.frame_idx].structure }),
      options: () => host.options ?? {},
      max_frames: () => max_frames,
    })
  })
  if (!tracker) throw new Error(`tracker not created`)
  flushSync()
  return { tracker, dispose }
}

// Which of `structures` a request was for: frames read through the run are copies, told apart
// by their first (randomly displaced) site
const frame_idx_of = (structures: readonly AnyStructure[], requested: unknown): number =>
  structures.findIndex(
    ({ sites }) => sites[0].xyz[0] === (requested as AnyStructure).sites[0].xyz[0],
  )

// 4x4x8 fcc cells = 512 atoms: big enough for a clean g(r) minimum, small enough to sweep fast
const frames = synthetic_coexistence_frames({ reps: [4, 4, 8], n_frames: 6, relax_frames: 2 })
const NN = 3.615 / Math.SQRT2
// Crystal fraction of each frame by construction: the share of sites below the interface,
// 0.35 + 0.15 exp(-t / 2), floored to whole fcc layers (8 layers of c = 1/16 each)
const crystal_share = (frame_idx: number): number => {
  const interface_c = 0.35 + 0.15 * Math.exp(-frame_idx / 2)
  return Math.ceil(interface_c * 16) / 16
}

describe(`local_order_color_config`, () => {
  const result = compute_local_order(frames[0].structure)
  // the label names the coloring in the color-mode select and the legend, whose chips read
  // value_labels instead of the bare 0/1
  test.each([
    [`q_bar`, (idx: number) => result.q_l_bar[idx], `Local order (q̄6)`, undefined],
    [
      `solid`,
      (idx: number) => result.solid[idx],
      `Local order (solid / liquid)`,
      { 0: `Liquid`, 1: `Solid` },
    ],
  ] as const)(`%s colors each site by its own atom`, (coloring, expected, label, names) => {
    const config = local_order_color_config(result, coloring)
    expect(config.label).toBe(label)
    expect(config.value_labels).toStrictEqual(names)
    const { sites } = frames[0].structure
    expect(sites.map((site, idx) => config.color_fn(site, idx))).toStrictEqual(
      sites.map((_site, idx) => expected(idx)),
    )
    // an image atom takes its source atom's value
    const image = { ...sites[3], provenance: { image_of: 7 } }
    expect(config.color_fn(image, sites.length)).toBe(expected(7))
  })

  // a user's scheme replaces the default one, the fixed value range stays
  test.each([undefined, `interpolatePlasma`] as const)(
    `solid/liquid uses two fixed colors whatever the mix, scheme %s`,
    (scheme) => {
      const config = local_order_color_config(result, `solid`, scheme)
      const { colors } = get_custom_colors(
        frames[0].structure,
        config.color_fn,
        config.color_scale,
        config.scale_type,
      )
      const legend = solid_liquid_colors(config)
      const [solid, liquid] = [legend.solid, legend.liquid].map((color) =>
        rgb(color).formatHex(),
      )
      expect(solid).not.toBe(liquid)
      expect(colors).toStrictEqual([...result.solid].map((label) => (label ? solid : liquid)))
      expect(config.color_scale).toMatchObject({
        scheme: scheme ?? `interpolateRdBu`,
        value_range: [0, 1],
      })
    },
  )
})

describe(`create_local_order_tracker`, () => {
  test(`sweeps the solid fraction, colors the displayed frame and resets when disabled`, async () => {
    held.calls.length = 0
    // frame 3 is displayed from the start and sampled by the sweep: classified once for both
    const host = $state({ enabled: true, frame_idx: 2 })
    const { tracker, dispose } = track(host, 3) // sweeps frames 1, 3, 5 of 6
    await vi.waitFor(() => expect(tracker.rows).toHaveLength(3))
    // a finished sweep clears its progress, which marks the rows as the whole series
    expect(tracker.progress).toBeUndefined()
    // Labels are exact up to the two interface layers (atoms within ~1 shell of it see mixed
    // neighbors): measured |solid fraction - crystal share| <= 0.018, so 0.07 (one of 16 layers
    // plus margin) still fails a classifier that mislabels either phase wholesale
    expect(tracker.rows.map((row) => row.frame_number)).toStrictEqual([0, 2, 4])
    for (const { frame_number, step, properties } of tracker.rows) {
      expect(step).toBe(frames[frame_number].step)
      expect(
        Math.abs(properties[SOLID_FRACTION_KEY] - crystal_share(frame_number)),
      ).toBeLessThan(0.07)
    }
    // frame 1 (half crystal, the most ordered of the run) resolves its first g(r) minimum,
    // between the first and second fcc shell, and its median shell of 12 needs 7 solid bonds at
    // degree 6: all then fixed for every frame
    const { cutoff, neighbors, min_solid_bonds, degree, from_frame } = tracker.resolved ?? {}
    expect(from_frame).toBe(0)
    expect(neighbors).toBe(`all`)
    expect((cutoff ?? NaN) / NN).toBeGreaterThan(1.1)
    expect((cutoff ?? NaN) / NN).toBeLessThan(1.38)
    expect(min_solid_bonds).toBe(7)
    expect(degree).toBe(6)
    await vi.waitFor(() => expect(tracker.shown_for(frames[2].structure)?.frame_idx).toBe(2))
    // a frame the sweep skipped is classified on demand
    host.frame_idx = 5
    flushSync()
    await vi.waitFor(() => expect(tracker.shown_for(frames[5].structure)?.frame_idx).toBe(5))
    // a structure with another atom count gets no (misaligned) result
    expect(tracker.shown_for({ sites: frames[5].structure.sites.slice(1) })).toBeUndefined()
    // the swept frames 1, 3 and 5 are probed with their own options and frame 1's become the
    // run's. Its probe result is kept, so only frames 3 (displayed and swept: one request), 5
    // and 6 are then classified with them.
    const resolved = { cutoff, neighbors, min_solid_bonds, degree }
    expect(
      held.calls.map(({ structure, options }) => [
        frame_idx_of(
          frames.map((frame) => frame.structure),
          structure,
        ),
        options,
      ]),
    ).toStrictEqual([
      ...[0, 2, 4].map((frame_idx) => [frame_idx, {}]),
      ...[2, 4, 5].map((frame_idx) => [frame_idx, resolved]),
    ])
    // only q̄, the label and the options are kept per frame
    expect(
      Object.keys(tracker.shown_for(frames[5].structure)?.result ?? {}).toSorted(),
    ).toStrictEqual([
      `cutoff`,
      `degree`,
      `min_solid_bonds`,
      `neighbors`,
      `q_l_bar`,
      `solid`,
      `solid_fraction`,
    ])

    host.enabled = false
    flushSync()
    expect(tracker.rows).toStrictEqual([])
    expect(tracker.resolved).toBeUndefined()
    expect(tracker.shown_for(frames[5].structure)).toBeUndefined()
    dispose()
  })

  // The run's options come from its most ordered probe frame, not from frame 1
  const diamond = make_diamond()
  const as_frames = (structures: AnyStructure[]): TrajectoryFrame[] =>
    structures.map((structure, step) => ({ step, metadata: {}, structure }))
  // ±0.1 Å keeps the crystal (cut at 3.08 Å, l = 3, 3 bonds, 100% solid). ±0.8 Å leaves a
  // disordered frame that resolves a far wider shell (5.1-5.4 Å, l = 6, 15-17 bonds) and reads
  // 0% solid, or 0.5-1.9% (seeds 2, 1, 3) once a bond needs only 0.5.
  const [crystal, melt] = [0.1, 0.8].map((amplitude) =>
    [2, 1, 3].map((seed) => with_random_displacements(diamond, amplitude, seed)),
  )
  test.each([
    // frame 4 is 100% solid, which no later frame can outrank: frames 5 and 6 go unprobed
    [`a melt that freezes takes the crystal's`, [...melt, ...crystal], 6, {}, 3, [0, 1, 2, 3]],
    // frame 1 is 100% solid: resolved on it alone, the time to first color of a single request
    [`a crystal that melts keeps frame 1's`, [...crystal, ...melt], 6, {}, 0, [0]],
    // frame 1 reads 49.8% solid, frames 4 and 6 50.0%: within the margin, so frame 1 stays (and
    // of the 12 frames only 8, evenly spaced, are probed)
    [
      `a run starting ordered keeps frame 1's when later frames read barely more solid`,
      synthetic_coexistence_frames({ reps: [4, 4, 8], n_frames: 12, solid_end: 0.45 }).map(
        ({ structure }) => structure,
      ),
      12,
      {},
      0,
      [0, 2, 3, 5, 6, 8, 9, 11],
    ],
    // a receding interface played backwards: the first 5 frames have no g(r) peak at all, the
    // rest read 11%, 19% and 50% solid
    [
      `frames without a shell are no candidates`,
      synthetic_coexistence_frames({
        reps: [4, 4, 8],
        n_frames: 8,
        relax_frames: 1,
        solid_end: 0,
      })
        .map(({ structure }) => structure)
        .toReversed(),
      8,
      {},
      7,
      [0, 1, 2, 3, 4, 5, 6, 7],
    ],
    // 74.8%, 86.3% and 100% solid: frame 2 reads over 80% but frame 1 leads (within 80% of
    // it) until frame 3 lifts the bar past frame 1, so probing must not end at the first probe
    // reading 80%, only at a leader that does
    [
      `a run whose leader changes after an ordered probe takes the final leader's`,
      [0.7, 0.85, 1].map(
        (solid_end, frame_idx) =>
          synthetic_coexistence_frames({
            reps: [4, 4, 8],
            n_frames: frame_idx + 2,
            relax_frames: 0.01,
            solid_end,
          })[frame_idx + 1].structure,
      ),
      3,
      {},
      1,
      [0, 1, 2],
    ],
    // no frame is crystalline (0.5%, 1.9%, 0.5% solid): noise picks none over frame 1
    [
      `a run without crystalline order keeps frame 1's`,
      melt,
      3,
      { bond_threshold: 0.5 },
      0,
      [0, 1, 2],
    ],
  ] as const)(
    `%s options`,
    async (_name, structures, n_frames, options, from_frame, probed) => {
      held.calls.length = 0
      const host = $state<Host>({ enabled: true, frame_idx: 0, options })
      const { tracker, dispose } = track(host, n_frames, as_frames([...structures]))
      await vi.waitFor(() => expect(tracker.rows).toHaveLength(n_frames))
      expect(tracker.error).toBeUndefined()
      const { cutoff, neighbors, degree, min_solid_bonds } = compute_local_order(
        structures[from_frame],
        options,
      )
      const resolved = { ...options, cutoff, neighbors, degree, min_solid_bonds }
      expect(tracker.resolved).toStrictEqual({
        cutoff,
        neighbors,
        degree,
        min_solid_bonds,
        from_frame,
      })
      // every frame is classified with exactly those: for a run resolved on frame 1, the solid
      // fractions are bit-identical to classifying with frame 1's options
      expect(
        tracker.rows.map(({ properties }) => properties[SOLID_FRACTION_KEY]),
      ).toStrictEqual(
        structures.map((structure) => compute_local_order(structure, resolved).solid_fraction),
      )
      // probed: at most 8 of the swept frames, evenly spaced from the first to the last, up to
      // the first that reads ORDERED_SHARE (80%) solid and leads
      expect(
        held.calls
          .filter((call) => call.options.cutoff === undefined)
          .map((call) => frame_idx_of(structures, call.structure)),
      ).toStrictEqual(probed)
      dispose()
    },
  )

  test(`options set in full are not resolved: no probe requests, no from_frame`, async () => {
    held.calls.length = 0
    const options = { cutoff: 3.1, neighbors: `all`, degree: 6, min_solid_bonds: 7 } as const
    const host = $state<Host>({ enabled: true, frame_idx: 0, options })
    const { tracker, dispose } = track(host, 6)
    await vi.waitFor(() => expect(tracker.rows).toHaveLength(6))
    // one request per swept frame (frame 1 is also the displayed one), each with the caller's
    // options; with one left open, 6 probes would come first
    expect(held.calls.map((call) => call.options)).toStrictEqual(
      Array.from({ length: 6 }, () => options),
    )
    expect(tracker.resolved).toStrictEqual(options)
    dispose()
  })

  test(`a late or failed display request never sticks`, async () => {
    const host = $state({ enabled: true, frame_idx: 0 })
    const { tracker, dispose } = track(host, 1)
    const shown_idx = (frame_idx: number) =>
      tracker.shown_for(frames[frame_idx].structure)?.frame_idx
    const requests = (frame_idx: number) =>
      held.calls.filter(({ structure }) => structure === frames[frame_idx].structure).length
    // visit `frame_idx` with its request held, then move on to `next` before it settles
    const hold = async (frame_idx: number, next: number | null, ok: boolean) => {
      Object.assign(held, { structure: frames[frame_idx].structure, release: undefined })
      host.frame_idx = frame_idx
      flushSync()
      await vi.waitFor(() => expect(held.release).toBeDefined())
      if (next !== null) host.frame_idx = next
      flushSync()
      held.release?.(ok)
      held.structure = undefined
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    await vi.waitFor(() => expect(shown_idx(0)).toBe(0))
    // 1 -> 4 (held) -> back to 1 (cached) -> 4 lands: 1 stays shown (it showed 4's colors on
    // 1's atoms), and revisiting 4 shows the kept result without another request
    await hold(3, 0, true)
    expect(shown_idx(0)).toBe(0)
    host.frame_idx = 3
    flushSync()
    expect(shown_idx(3)).toBe(3)
    expect(requests(3)).toBe(1)
    // 5 fails while 6 is queued: 6 is still classified and shown (the pump stalled)
    await hold(4, 5, false)
    await vi.waitFor(() => expect(shown_idx(5)).toBe(5))
    expect(tracker.error).toBeUndefined()
    // a failed displayed frame reports the error and shows no colors (not the last frame's)
    await hold(1, null, false)
    expect(tracker.error).toBe(`worker failed`)
    expect(shown_idx(1)).toBeUndefined()
    // the failure was not cached: revisiting 5 requests it again, and its success clears the error
    host.frame_idx = 4
    flushSync()
    await vi.waitFor(() => expect(shown_idx(4)).toBe(4))
    expect(requests(4)).toBe(2)
    expect(tracker.error).toBeUndefined()
    // a frame left for a cached one fails late, or fails on display before the move: either
    // way the cached frame shows without the other frame's error
    await hold(1, 0, false)
    expect([shown_idx(0), tracker.error]).toStrictEqual([0, undefined])
    await hold(1, null, false)
    expect(tracker.error).toBe(`worker failed`)
    host.frame_idx = 0
    flushSync()
    expect([shown_idx(0), tracker.error]).toStrictEqual([0, undefined])
    dispose()
  })

  test(`new options restart the sweep, and a bad one surfaces as an error`, async () => {
    const host = $state<Host>({ enabled: true, frame_idx: 2 })
    const { tracker, dispose } = track(host, 3)
    // The sweep and the display wait on frame 3 when the cutoff changes, and that request of
    // the replaced run lands before the new run's frame 1 or after its whole sweep: rows,
    // requests and colors then come from the new options only
    for (const [cutoff, lands_late] of [
      [2.9, false],
      [3, true],
    ] as const) {
      Object.assign(held, { structure: frames[2].structure, release: undefined })
      host.options = {}
      flushSync()
      await vi.waitFor(() => expect(held.release).toBeDefined())
      const n_calls = held.calls.length
      held.structure = undefined
      host.options = { cutoff }
      flushSync()
      if (!lands_late) held.release?.()
      await vi.waitFor(() => expect(tracker.rows).toHaveLength(3))
      if (lands_late) held.release?.()
      const { neighbors, min_solid_bonds, degree } = compute_local_order(frames[0].structure, {
        cutoff,
      })
      const resolved = { cutoff, neighbors, min_solid_bonds, degree }
      expect(tracker.resolved).toStrictEqual({ ...resolved, from_frame: 0 })
      expect(held.calls.slice(n_calls).map(({ options }) => options)).toStrictEqual([
        ...Array.from({ length: 3 }, () => ({ cutoff })),
        resolved,
        resolved,
      ])
      expect(
        tracker.rows.map(({ properties }) => properties[SOLID_FRACTION_KEY]),
      ).toStrictEqual(
        [0, 2, 4].map(
          (idx) => compute_local_order(frames[idx].structure, resolved).solid_fraction,
        ),
      )
      await vi.waitFor(() => expect(tracker.shown_for(frames[2].structure)?.frame_idx).toBe(2))
      expect(tracker.shown_for(frames[2].structure)?.result.cutoff).toBe(cutoff)
    }
    host.options = { cutoff: -1 }
    flushSync()
    await vi.waitFor(() => expect(tracker.error).toMatch(/cutoff must be a positive finite/))
    expect(tracker.rows).toStrictEqual([])
    expect(tracker.resolved).toBeUndefined()
    dispose()
  })
})
