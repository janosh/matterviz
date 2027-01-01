// Covers the worker plumbing of compute_vacf_async and the two UI components.
// happy-dom has no Worker, so a stub is installed before the module is imported and the
// real postMessage path runs; the components then exercise the synchronous fallback.
import type * as VacfAsyncModule from '#lib/vacf/async-compute.svelte.ts'
import * as collect_module from '#lib/vacf/collect.ts'
import { compute_vacf } from '#lib/vacf/compute-vacf.ts'
import { collect_msd_positions } from '#lib/msd/collect.ts'
import * as msd_async_module from '#lib/msd/async-compute.svelte.ts'
import { compute_msd } from '#lib/msd/compute-msd.ts'
import MsdPlot from '#lib/msd/MsdPlot.svelte'
import type { TrajectoryRun } from '#lib/trajectory/index.ts'
import { trajectory_from_frames } from '#lib/trajectory/runs/memory.ts'
import type { VacfInput, VacfOptions, VacfResult } from '#lib/vacf/index.ts'
import TrajectoryVacfPane from '#lib/vacf/TrajectoryVacfPane.svelte'
import VacfPlot from '#lib/vacf/VacfPlot.svelte'
import { create_input_store, type WorkerRequest } from 'svelte-widgets/worker-serve'
import { types } from 'node:util'
import { type Component, type ComponentProps, flushSync, mount, tick, unmount } from 'svelte'
import { fromStore, writable } from 'svelte/store'
import { format_bytes } from 'svelte-widgets/format'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import {
  bind_props,
  expect_module_worker,
  install_stub_worker,
  set_input,
  settle,
} from '../setup.ts'
import { make_frame } from '../test-fixtures.ts'
import { build_vacf_input, circular_motion, orbit_run } from './helpers.ts'

// Mirrors vacf-worker.ts: a thrown kernel error becomes an error reply instead of escaping
const input_of = create_input_store<VacfInput>()
const stub = install_stub_worker<WorkerRequest<VacfInput, VacfOptions>>((message) =>
  compute_vacf(input_of(message), message.options),
)

let compute_vacf_async: typeof VacfAsyncModule.compute_vacf_async
let vacf_async_module: typeof VacfAsyncModule

const orbit_input = (n_frames: number, with_velocities = true): VacfInput => {
  const { positions, velocities } = circular_motion(n_frames, 0.04, 1)
  return build_vacf_input(positions, with_velocities ? { velocity_frames: velocities } : {})
}

beforeAll(async () => {
  // Imported after the stub so the module-level singleton picks it up
  vacf_async_module = await import(`#lib/vacf/async-compute.svelte.ts`)
  ;({ compute_vacf_async } = vacf_async_module)
})

afterEach(() => {
  stub.reset()
})

describe(`worker code path`, () => {
  it.each([
    [`stored`, true, 60],
    [`central-difference`, false, 60],
  ])(
    `round-trips a %s request (stored=%s, frames=%i) and copies its buffers`,
    async (_label, stored, n_frames) => {
      const input = orbit_input(n_frames, stored)
      const sync = compute_vacf(input)
      const result = await compute_vacf_async(input)
      expect(stub.posted).toHaveLength(1)
      expect(result).toStrictEqual(sync)
      const { input: payload } = stub.posted[0].message
      expect(payload?.velocities === null).toBe(!stored)
      // Transfers would detach the caller's buffers and break repeat requests.
      expect(stub.posted[0].transfer).toHaveLength(0)
      expect(input.positions).toHaveLength(n_frames * 3)
      expect(payload?.positions).toHaveLength(n_frames * 3)
      if (stored) expect(payload?.velocities).toHaveLength(n_frames * 3)
      // other options on the same input post the options alone: the worker kept the streams
      const options = { max_lag_fraction: 0.3 }
      expect(await compute_vacf_async(input, options)).toStrictEqual(
        compute_vacf(input, options),
      )
      expect(stub.posted.map(({ message }) => Boolean(message.input))).toStrictEqual([
        true,
        false,
      ])
      expect_module_worker(stub.instances, `src/lib/vacf/vacf-worker.ts`)
    },
  )
})

const mount_and_read = async <Props extends Record<string, unknown>>(
  component: Component<Props>,
  props: Props,
): Promise<string> => {
  mount(component, { target: document.body, props })
  await settle()
  return document.body.textContent ?? ``
}

describe(`VacfPlot`, () => {
  const mount_plot = (props: ComponentProps<typeof VacfPlot>): Promise<string> =>
    mount_and_read(VacfPlot, { style: `width: 400px; height: 300px`, ...props })

  // the default panel is `both`; without a timestep the axis is in inverse frames
  it.each([
    [undefined, 2],
    [`vacf` as const, 1],
    [`vdos` as const, 1],
  ])(`renders panel=%s as %i plot(s)`, async (panel, expected) => {
    const text = await mount_plot({ result: compute_vacf(orbit_input(80)), panel })
    expect(document.querySelectorAll(`.scatter`)).toHaveLength(expected)
    if (panel) return
    for (const snippet of [
      `Total`,
      `velocities read from the file`,
      `hann window`,
      `no timestep supplied, so frequencies are per collected frame`,
      `Frequency (1/frame)`,
    ])
      expect(text).toContain(snippet)
  })

  it(`reports the element curve under a legend entry of either panel`, async () => {
    // two atoms on the same orbit, one Li and one Si, so both panels list Total, Li and Si
    const { positions, velocities } = circular_motion(40, 0.04, 1)
    const pair = (frames: number[][][]) => frames.map(([atom]) => [atom, atom])
    const result = compute_vacf(
      build_vacf_input(pair(positions), {
        velocity_frames: pair(velocities),
        elements: [`Li`, `Si`],
      }),
    )
    const on_curve_hover = vi.fn()
    await mount_plot({ result, on_curve_hover })
    const items = [...document.querySelectorAll(`.legend-item`)]
    for (const [label, panel_idx] of Object.entries({ Li: 0, Si: 1, Total: 1 })) {
      const item = items.filter((node) => node.textContent?.includes(`${label} (`))[panel_idx]
      item?.dispatchEvent(new MouseEvent(`mouseenter`))
      item?.dispatchEvent(new MouseEvent(`mouseleave`))
    }
    expect(on_curve_hover.mock.calls.flat()).toStrictEqual([
      `Li`,
      null,
      `Si`,
      null,
      `Total`,
      null,
    ])
  })

  it(`keeps VACF and VDOS control panes independent`, async () => {
    await mount_plot({
      result: compute_vacf(orbit_input(80)),
      vacf_controls_open: true,
      vdos_controls_open: false,
    })
    const toggles = document.querySelectorAll<HTMLButtonElement>(
      `.pane-toggle:not(.export-toggle)`,
    )
    const expanded_states = () =>
      [...toggles].map((toggle) => toggle.getAttribute(`aria-expanded`))
    expect(expanded_states()).toStrictEqual([`true`, `false`])
    const first_toggle = toggles[0]
    if (!first_toggle) throw new Error(`VACF controls toggle not found`)
    first_toggle.click()
    await tick()
    expect(expanded_states()).toStrictEqual([`false`, `false`])
  })

  it(`replaces stale curves with the error when a compute fails`, async () => {
    const text = await mount_plot({
      result: compute_vacf(orbit_input(40)),
      input: orbit_input(40),
      // outside (0, 1], so compute_vacf (and the worker) reject
      vacf_options: { max_lag_fraction: 5 },
    })
    expect(text).toContain(`max_lag_fraction must be in (0, 1]`)
    expect(text).not.toContain(`VACF(0)`)
  })

  it(`discards a pending compute when input is cleared`, async () => {
    const pending_compute = Promise.withResolvers<VacfResult>()
    vi.spyOn(vacf_async_module, `compute_vacf_async`).mockReturnValue(pending_compute.promise)
    const input = orbit_input(40)
    const current_input = fromStore(writable<VacfInput | undefined>(input))
    const state = { result: undefined as VacfResult | undefined, loading: false }
    const component = mount(VacfPlot, {
      target: document.body,
      props: bind_props(
        {
          get input() {
            return current_input.current
          },
        },
        state,
      ),
    })
    try {
      await tick()
      expect(state.loading).toBe(true)
      current_input.current = undefined
      await tick()
      expect(state.loading).toBe(false)

      pending_compute.resolve(compute_vacf(input))
      await settle()
      expect(state.result).toBeUndefined()
    } finally {
      await unmount(component)
    }
  })

  // dt, time_unit and the VDOS window only relabel/rescale a finished correlation, so editing
  // them must not re-run it; the relabelled result is exactly compute_vacf's for the new options
  it.each([true, false])(
    `applies dt and VDOS edits without recomputing (stored=%s)`,
    async (stored) => {
      const compute = vi.spyOn(vacf_async_module, `compute_vacf_async`)
      const input = orbit_input(60, stored)
      const state = $state<{
        vacf_options: VacfOptions
        result?: VacfResult
        error_msg?: string
      }>({ vacf_options: {}, result: undefined, error_msg: undefined })
      const component = mount(VacfPlot, {
        target: document.body,
        props: bind_props({ input }, state),
      })
      const edit = async (vacf_options: VacfOptions) => {
        state.vacf_options = vacf_options
        await settle(6)
        return [state.result, state.error_msg, compute.mock.calls.length]
      }
      const edited: VacfOptions = { dt: 2, time_unit: `fs`, vdos: { window: `gaussian` } }
      const invalid = [undefined, expect.stringContaining(`without time_unit`), 1]
      try {
        await settle(6)
        expect(compute).toHaveBeenCalledTimes(1)
        expect(await edit(edited)).toStrictEqual([compute_vacf(input, edited), undefined, 1])
        // frozen, so the $state it lands in leaves its curves unproxied for the plots
        expect(types.isProxy(state.result?.curves)).toBe(false)
        // an invalid timestep is reported in place of the curves, and correcting it restores
        // them and clears the message, both without recomputing; a lag-range edit recomputes
        expect(await edit({ dt: 2 })).toStrictEqual(invalid)
        expect(await edit(edited)).toStrictEqual([compute_vacf(input, edited), undefined, 1])
        expect((await edit({ ...edited, max_lag_fraction: 0.3 }))[2]).toBe(2)
      } finally {
        await unmount(component)
      }
    },
  )
})

describe(`TrajectoryVacfPane`, () => {
  const run_collect = async () => {
    const button = document.querySelector<HTMLButtonElement>(
      `.trajectory-vacf-controls button`,
    )
    if (!button) throw new Error(`no compute button in the VACF pane`)
    button.click()
    for (let round = 0; round < 40; round++) {
      await settle()
      if (!button.disabled) return
    }
    throw new Error(`collect never finished: button still disabled`)
  }

  // Without a timestep the options do not depend on the stride, so editing it must not
  // hand VacfPlot a fresh options object and send the buffer back through the worker
  it(`starts empty, collects and plots on click, and ignores stride edits without a timestep`, async () => {
    const compute = vi.spyOn(vacf_async_module, `compute_vacf_async`)
    const collect = vi.spyOn(collect_module, `collect_vacf_input`)
    const initial_text = await mount_and_read(TrajectoryVacfPane, {
      run: orbit_run(60, 0.04, 1),
      pane_open: true,
    })
    expect(initial_text).toContain(`No VACF data to display`)
    expect(initial_text).toContain(`Compute VACF`)
    // positions + stored velocities, known from the run before anything is collected
    expect(initial_text).toContain(`60 frames × 1 atoms ≈ ${format_bytes(60 * 48)}`)
    await run_collect()
    const text = document.body.textContent ?? ``
    expect(text).toContain(`velocities read from the file`)
    expect(text).toContain(`Recollect velocities`)
    // both the VACF and the VDOS panel are drawn by default
    expect(document.querySelectorAll(`.scatter`)).toHaveLength(2)
    expect(compute).toHaveBeenCalledTimes(1)
    // the collected stream itself, never a deep $state proxy of its steps and cells
    expect(compute.mock.calls[0][0]).toBe(await collect.mock.results[0].value)
    const stride_input = document.querySelector<HTMLInputElement>(
      `.trajectory-vacf-controls input[min='1'][step='1']`,
    )
    if (!stride_input) throw new Error(`no frame-stride input in the VACF pane`)
    set_input(stride_input, `3`)
    await settle()
    expect(compute).toHaveBeenCalledTimes(1)
  })

  it(`keeps an unrecognized time unit for lag while using inverse-frame VDOS`, async () => {
    const state = { result: undefined as VacfResult | undefined }
    const text = await mount_and_read(
      TrajectoryVacfPane,
      bind_props(
        {
          run: orbit_run(40, 0.04, 1),
          pane_open: true,
          default_dt: 2,
          default_time_unit: `steps`,
        },
        state,
      ),
    )
    expect(text).toMatch(/2\s+steps per collected frame/)
    expect(text).toMatch(/lag time\s+keeps steps/)
    expect(text).toContain(`1/frame`)

    await run_collect()
    expect(state.result?.time_unit).toBe(`steps`)
    expect(state.result?.x_label).toBe(`Lag time (steps)`)
    expect(state.result?.frequency_unit).toBe(`1/frame`)
    expect(state.result?.times[1]).toBe(2)
  })

  it(`disables collection for a frame-only run`, async () => {
    const { collect_positions: _collect_positions, ...run } = orbit_run(40, 0.04, 1)
    await mount_and_read(TrajectoryVacfPane, { run, pane_open: true })
    expect(document.body.textContent).toContain(`only serves frames one at a time`)
    expect(
      document.querySelector<HTMLButtonElement>(`.trajectory-vacf-controls button`)?.disabled,
    ).toBe(true)
    expect(document.body.textContent).not.toContain(`velocities read from the file`)
  })
})

// An orbit whose frames are at the given MD steps of 0.5 fs
const timed_run = (step_of: (idx: number) => number): TrajectoryRun =>
  trajectory_from_frames(
    circular_motion(60, 0.04, 1).positions.map((xyz, idx) => make_frame(step_of(idx), xyz)),
    { time_step: { value: 0.5, unit: `fs` } },
  )

describe(`plots of a trajectory`, () => {
  // the worker stub above answers only VACF requests: compute MSD on this thread
  const setup = (kind: string) => {
    if (kind === `vacf`) {
      return {
        plot: VacfPlot as Component<Record<string, unknown>>,
        option_key: `vacf_options`,
        compute: vi.spyOn(vacf_async_module, `compute_vacf_async`),
        expected: async (run: TrajectoryRun, options: VacfOptions) =>
          compute_vacf(await collect_module.collect_vacf_input(run), options),
      }
    }
    return {
      plot: MsdPlot as Component<Record<string, unknown>>,
      option_key: `msd_options`,
      compute: vi
        .spyOn(msd_async_module, `compute_msd_async`)
        .mockImplementation(async (input, options) => compute_msd(input, options)),
      expected: async (run: TrajectoryRun, options: VacfOptions) =>
        compute_msd(await collect_msd_positions(run), options),
    }
  }

  it.each([`msd`, `vacf`])(`%s collects every frame once, timed by the run`, async (kind) => {
    const { plot, option_key, compute, expected } = setup(kind)
    const run = timed_run((idx) => 100 + 4 * idx)
    const collect = vi.spyOn(run, `collect_positions`)
    const state = $state<Record<string, unknown>>({
      trajectory: run,
      show_controls: true,
      [option_key]: {},
      result: undefined,
      error_msg: undefined,
      loading: false,
    })
    const component = mount(plot, { target: document.body, props: bind_props({}, state) })
    const root = () => document.querySelector(`.${kind}-plot`)
    const expect_after = async (values: object, result: unknown, error_msg?: unknown) => {
      Object.assign(state, values)
      await vi.waitFor(() =>
        expect([state.result, state.error_msg]).toStrictEqual([result, error_msg]),
      )
    }
    try {
      flushSync()
      expect(root()?.getAttribute(`aria-busy`)).toBe(`true`)
      const own_time = { dt: 2, time_unit: `fs` } // 4 steps of 0.5 fs
      await expect_after({}, await expected(run, own_time))
      expect(root()?.getAttribute(`aria-busy`)).toBe(`false`)
      // the options' own time wins whole: its unit is never paired with the run's dt
      const given = { dt: 0.1, time_unit: `ps` }
      await expect_after({ [option_key]: given }, await expected(run, given))
      const unit_only = { [option_key]: { time_unit: `ps` } }
      await expect_after(unit_only, undefined, expect.stringContaining(`without dt`))
      // a new lag range recomputes on the collected frames, which the worker kept
      const shorter = { max_lag_fraction: 0.3 }
      const timed = await expected(run, { ...shorter, ...own_time })
      collect.mockClear() // expected() collected too
      await expect_after({ [option_key]: shorter }, timed)
      expect(collect).not.toHaveBeenCalled()
      expect(new Set(compute.mock.calls.map(([input]) => input)).size).toBe(1)
      // without controls, the summary offers no files either
      expect(root()?.textContent).toContain(`Export files`)
      await expect_after({ show_controls: `never` }, timed)
      expect(root()?.textContent).not.toContain(`Export files`)
      // unevenly spaced frames have no lag time, and a run without a timestep counts frames
      const uneven = { trajectory: timed_run((idx) => idx ** 2) }
      await expect_after(uneven, undefined, expect.stringContaining(`uniformly spaced steps`))
      await expect_after({ trajectory: undefined }, undefined)
      const untimed = orbit_run(60, 0.04, 1)
      await expect_after({ trajectory: untimed }, await expected(untimed, shorter))
    } finally {
      await unmount(component)
    }
  })
})
