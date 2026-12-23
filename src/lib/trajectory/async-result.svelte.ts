// Drives a worker-backed analysis from reactive inputs inside a component. An async compute
// cannot be a $derived, so this owns the one effect every analysis plot shares: the
// superseded job is aborted so the worker client stops tracking it (and, unless the worker
// retains the input, terminates it once nothing else is in flight), its settlement is ignored,
// and a failure clears the stale curves so the plot's empty-state message can show the error.
import { getAbortSignal } from 'svelte'
import { same_while_equal, to_error } from 'svelte-widgets/utils'
import { analysis_step_interval, UNEVEN_STEPS_MESSAGE } from './analysis.ts'
import type { TrajectoryPositionStream, TrajectoryRun } from './index.ts'

// One pane owns one request across collection and computation. Aborting a settled request
// is harmless, so its signal also remains the stale-result guard until the next request.
export function create_request_owner() {
  let controller: AbortController | undefined
  const cancel = () => {
    controller?.abort()
    controller = undefined
  }
  return {
    cancel,
    start: (): AbortSignal => {
      cancel()
      controller = new AbortController()
      return controller.signal
    },
  }
}

// Structured-cloneable copy of a position stream for a worker payload. Svelte proxies cannot
// be cloned and `$state.snapshot(stream)` would deep-copy the buffer before postMessage copies
// it again, so the typed array goes straight through and only the small plain parts are
// snapshotted. Per-site `vectors` / frame `signals` are dropped: the analyses read them off
// the input they were lifted into (VACF velocities, spectroscopy signals), never off the stream.
export const plain_position_stream = ({
  positions,
  vectors: _vectors,
  signals: _signals,
  ...plain
}: TrajectoryPositionStream): TrajectoryPositionStream => ({
  ...$state.snapshot(plain),
  positions,
})

// Input of a lag analysis (MSD, VACF) that takes it collected or as a run to collect all frames
// of. The run's own timestep then labels the lag axis unless the options say otherwise.
export function lag_analysis_input<Input extends TrajectoryPositionStream>(
  collected: () => Input | undefined,
  run: () => TrajectoryRun | undefined,
  collect: (run: TrajectoryRun, options: { signal: AbortSignal }) => Promise<Input>,
) {
  type LagTime = { dt?: number; time_unit?: string }
  let run_time: LagTime = {} // set before the result it labels lands
  const collect_run = async (source: TrajectoryRun, signal: AbortSignal): Promise<Input> => {
    const input = await collect(source, { signal })
    signal.throwIfAborted()
    const interval = analysis_step_interval((idx) => input.steps[idx], input.steps.length)
    if (interval == null) throw new Error(UNEVEN_STEPS_MESSAGE)
    const { time_step } = source
    if (time_step) run_time = { dt: interval * time_step.value, time_unit: time_step.unit }
    return input
  }
  // One promise per run, so an options edit reuses the frames the worker retains
  const current = $derived.by(() => {
    run_time = {}
    const [input, source] = [collected(), run()]
    return input ?? (source && collect_run(source, getAbortSignal()))
  })
  return {
    get current() {
      return current
    },
    with_time: <Options extends LagTime>(options: Options): Options =>
      options.dt === undefined && options.time_unit === undefined
        ? { ...options, ...run_time }
        : options,
  }
}

interface AsyncResultBinding<Input, Options, Result> {
  // Reactive reads: a new input identity recomputes, options only when their JSON changes (so
  // a recreated but equal object does not). Options must therefore be JSON-serializable.
  // Without input, result/loading/error are the caller's props, reset only on its withdrawal.
  input: () => Input | undefined
  options: () => Options
  compute: (input: Input, options: Options, signal: AbortSignal) => Promise<Result>
  // Worker client `compute` posts to, kept only while there is an input: its idle worker
  // retains a copy of the last one
  client?: { mount: () => () => void }
  // Main-thread edits of the computed result (e.g. relabelling the lag axis for a new dt):
  // reruns on its own reactive reads without recomputing, and reports a throw as the error
  revise?: (result: Result) => Result
  // Writers onto the component's bindable props
  set_result: (result: Result | undefined) => void
  set_loading: (loading: boolean) => void
  set_error: (message: string | undefined) => void
  // Off where the parent reports its own failure into the shared error slot as it withdraws
  // the input (TrajectoryAnalysisPane's failed collect)
  clear_error_on_withdraw?: boolean
}

export function use_async_result<Input, Options, Result>(
  binding: AsyncResultBinding<Input, Options, Result>,
): void {
  // By value: callers rebuild equal options on every read, and a new object must not recompute.
  // A snapshot (workers can't clone a $state proxy), not a JSON round trip: that turned an
  // Infinity option into null.
  const keep_options = same_while_equal<Options>()
  const options = $derived.by(() => {
    const snapshot = $state.snapshot(binding.options())
    return keep_options(snapshot as Options) // the same options, minus proxies
  })
  // Dropped whenever the input changes, so a superseded result is never revised onto the next
  let computed = $state.raw<Result>()
  // Non-reactive, and reset on withdrawal so it never pins a (maybe hundreds of MB) buffer
  let last_input: Input | undefined
  // A flag, so replacing the input does not restart the worker
  const has_input = $derived(binding.input() !== undefined)
  $effect(() => (has_input ? binding.client?.mount() : undefined))
  $effect(() => {
    const input = binding.input()
    if (input !== last_input) computed = undefined
    // Aborted when the effect re-runs or unmounts, so `signal.aborted` is exactly "superseded
    // or unmounted": nobody will read that answer (nor its abort rejection)
    const signal = getAbortSignal()
    if (input) {
      binding.set_loading(true)
      binding.set_error(undefined)
      binding
        .compute(input, options, signal)
        .then((value) => {
          if (!signal.aborted) computed = value
        })
        .catch((err: unknown) => {
          if (signal.aborted) return
          computed = undefined
          binding.set_error(to_error(err).message)
        })
        .finally(() => {
          if (!signal.aborted) binding.set_loading(false)
        })
    } else if (last_input) {
      binding.set_result(undefined)
      binding.set_loading(false)
      if (binding.clear_error_on_withdraw) binding.set_error(undefined)
    }
    last_input = input
  })
  // Without an input the result prop holds the caller's precomputed curves, left untouched
  $effect(() => {
    if (!binding.input()) return
    binding.set_result(undefined)
    // Nothing computed yet, or a failure whose error only a new compute clears
    if (!computed) return
    try {
      // Frozen: a $bindable deep-proxies what it's assigned, but a proxy must return a frozen
      // object's fields as-is (Proxy invariant), so the plots read the curves raw
      binding.set_result(Object.freeze(binding.revise ? binding.revise(computed) : computed))
      binding.set_error(undefined) // a corrected revise-only edit starts no compute to clear it
    } catch (exc) {
      binding.set_error(to_error(exc).message)
    }
  })
}
