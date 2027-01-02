// Exercises the Web Worker branch of compute_msd_async. happy-dom has no Worker, so
// compute-msd.test.ts only ever reaches the synchronous fallback; here a stub Worker
// is installed before the module is imported so the real postMessage plumbing runs.
// The generic client (request ids, dedupe, abort, error replies) is covered by
// svelte-widgets' worker-client tests; only the MSD-specific contract is asserted here.
import type { compute_msd_async as ComputeMsdAsync } from '#lib/msd/async-compute.svelte.ts'
import { compute_msd } from '#lib/msd/compute-msd.ts'
import type { MsdOptions, MsdResult } from '#lib/msd/index.ts'
import MsdPlot from '#lib/msd/MsdPlot.svelte'
import TrajectoryMsdPane from '#lib/msd/TrajectoryMsdPane.svelte'
import type { TrajectoryPositionStream } from '#lib/trajectory/index.ts'
import { create_input_store, type WorkerRequest } from 'svelte-widgets/worker-serve'
import { mount, unmount } from 'svelte'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { bind_props, expect_module_worker, install_stub_worker, settle } from '../setup.ts'
import { drift_positions } from './helpers.ts'
import { orbit_run } from '../vacf/helpers.ts'

// The stub plays msd-worker.ts, whose serve_worker keeps the stream a request names
const input_of = create_input_store<TrajectoryPositionStream>()
const stub = install_stub_worker<WorkerRequest<TrajectoryPositionStream, MsdOptions>>(
  (message) => compute_msd(input_of(message), message.options),
)
let compute_msd_async: typeof ComputeMsdAsync

beforeAll(async () => {
  // Imported after the stub so the module-level singleton picks it up
  ;({ compute_msd_async } = await import(`#lib/msd/async-compute.svelte.ts`))
})
afterEach(stub.reset)

describe(`worker code path`, () => {
  it(`round-trips frames through one worker without transferring buffers`, async () => {
    const n_frames = 30
    const positions = drift_positions(n_frames)
    const result = await compute_msd_async(positions)
    await compute_msd_async(drift_positions(20))
    expect(stub.posted).toHaveLength(2)
    expect(result.curves[0].msd).toStrictEqual(compute_msd(positions).curves[0].msd)
    expect_module_worker(stub.instances, `src/lib/msd/msd-worker.ts`)
    const { input } = stub.posted[0].message
    expect(input?.positions).toBeInstanceOf(Float64Array)
    expect(input?.positions).toHaveLength(n_frames * 2 * 3)
    expect(Array.isArray(input?.elements)).toBe(true)
    // Transferring would detach the caller's buffer and break repeat requests.
    expect(stub.posted[0].transfer).toHaveLength(0)
    expect(positions.positions).toHaveLength(n_frames * 2 * 3)
  })
})

// A timestep only relabels the lag axis, so editing it must not redo the analysis; a lag-range
// edit must, but without re-posting the (possibly hundreds of MB) buffer the worker kept
it(`MsdPlot relabels dt edits without recomputing, and recomputes without re-sending`, async () => {
  const positions = drift_positions(30)
  const state = $state<{
    positions?: TrajectoryPositionStream
    msd_options: MsdOptions
    result?: MsdResult
    error_msg?: string
  }>({
    positions,
    msd_options: { max_lag_fraction: 0.5 },
    result: undefined,
    error_msg: undefined,
  })
  const component = mount(MsdPlot, { target: document.body, props: bind_props({}, state) })
  const edit = async (msd_options: MsdOptions) => {
    state.msd_options = msd_options
    await settle(6)
    return [state.result, state.error_msg, stub.posted.length]
  }
  const relabelled: MsdOptions = { max_lag_fraction: 0.5, dt: 2, time_unit: `fs` }
  const expected = compute_msd(positions, relabelled)
  const invalid = [undefined, expect.stringContaining(`without time_unit`), 1]
  try {
    await settle(6)
    expect(stub.posted).toHaveLength(1)
    expect(await edit(relabelled)).toStrictEqual([expected, undefined, 1])
    // an invalid timestep is reported in place of the curves, and correcting it restores them
    // and clears the message, both without recomputing
    expect(await edit({ max_lag_fraction: 0.5, dt: 2 })).toStrictEqual(invalid)
    expect(await edit(relabelled)).toStrictEqual([expected, undefined, 1])
    const recomputed = { ...relabelled, max_lag_fraction: 0.3 }
    expect(await edit(recomputed)).toStrictEqual([
      compute_msd(positions, recomputed),
      undefined,
      2,
    ])
    expect(stub.posted.map(({ message }) => Boolean(message.input))).toStrictEqual([
      true,
      false,
    ])
    // new positions go to the same worker
    state.positions = drift_positions(20)
    await settle(6)
    expect(state.result).toStrictEqual(compute_msd(drift_positions(20), recomputed))
    expect(stub.instances.map(({ terminated }) => terminated)).toStrictEqual([0])
  } finally {
    await unmount(component)
  }
  // unmounting ends the idle worker, and with it the stream copy it retained
  expect(stub.instances.at(-1)?.terminated).toBe(1)
})

// Fits belong to their curve: hovering `Li fit` in the legend reports Li like `Li` itself
it(`MsdPlot reports the element curve under a legend entry`, async () => {
  const on_curve_hover = vi.fn()
  const result = compute_msd({ ...drift_positions(), elements: [`Li`, `Si`] })
  mount(MsdPlot, {
    target: document.body,
    props: { result, on_curve_hover, style: `width: 400px; height: 300px` },
  })
  await settle()
  const items = [...document.querySelectorAll(`.legend-item`)]
  for (const label of [`Li (1 atoms)`, `Li fit`, `Si (1 atoms)`]) {
    const item = items.find((node) => node.textContent?.includes(label))
    item?.dispatchEvent(new MouseEvent(`mouseenter`))
    item?.dispatchEvent(new MouseEvent(`mouseleave`))
  }
  expect(on_curve_hover.mock.calls.flat()).toStrictEqual([`Li`, null, `Li`, null, `Si`, null])
})

// The pane hands the collected stream itself to the worker client: a deep $state proxy of its
// frame steps and cells makes every payload snapshot 10x slower
it(`TrajectoryMsdPane computes on the collected stream, not a proxy of it`, async () => {
  const async_module = await import(`#lib/msd/async-compute.svelte.ts`)
  const compute = vi.spyOn(async_module, `compute_msd_async`)
  const run = orbit_run(40, 0.04, 1)
  const collect = vi.spyOn(run, `collect_positions`)
  const component = mount(TrajectoryMsdPane, {
    target: document.body,
    props: { run, pane_open: true },
  })
  try {
    await settle()
    document.querySelector<HTMLButtonElement>(`.trajectory-msd-controls button`)?.click()
    await vi.waitFor(() => expect(compute).toHaveBeenCalledTimes(1))
    expect(compute.mock.calls[0][0]).toBe(await collect.mock.results[0].value)
    // drift removal is off until ticked; ticking it recomputes on the stream the worker kept
    document.querySelector<HTMLElement>(`.trajectory-msd-controls [type=checkbox]`)?.click()
    await vi.waitFor(() => expect(compute).toHaveBeenCalledTimes(2))
    const drift_options = compute.mock.calls.map(([, options]) => options?.remove_com_drift)
    expect(drift_options).toStrictEqual([false, true])
    expect(compute.mock.calls[1][0]).toBe(compute.mock.calls[0][0])
    await vi.waitFor(() => expect(document.body.textContent).toContain(`drift removed`))
  } finally {
    await unmount(component)
  }
})
