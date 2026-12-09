<script lang="ts" generics="Input">
  import { materialize_frame_result } from '#lib/trajectory/frame.ts'

  // Chrome shared by every whole-trajectory analysis pane (MSD, VACF, structure-id, ...):
  // the ViewerPane shell, indexed-trajectory warnings, frame-stride and timestep controls, the
  // size estimate, the collect button with progress, and the stale-state bookkeeping. The
  // module supplies the collector, its own option controls and the plot.
  //
  // Contract: `collect` gathers `Input` from the run (progress via `on_progress`); the
  // pane stores it in the bindable `input` and the module's `children` snippet turns it into a
  // plot. Whenever the pane drops its input (trajectory swapped, collect failed) it also calls
  // `on_clear` so the module drops its result — otherwise stale curves hide the new message.
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import { display_idx, from_display_idx } from '#lib/labels.ts'
  import { ViewerPane, type ViewerPaneOptions } from '#lib/overlays/index.ts'
  import type { ParseProgress, TrajectoryFrame, TrajectoryRun } from '#lib/trajectory/index.ts'
  import {
    type AnalysisCollectOptions,
    type AnalysisPaneContext,
    analysis_frame_times,
    analysis_pane_setup,
    analysis_step_interval,
    no_full_pass_message,
    suggest_analysis_frame_stride,
  } from '#lib/trajectory/analysis.ts'
  import { resolve_frame_range } from './runs/accumulate.ts'
  import { create_request_owner } from './async-result.svelte.ts'
  import { to_error } from 'svelte-widgets/utils'
  import { format_bytes, format_num } from 'svelte-widgets/format'
  import { getAbortSignal, type Snippet, untrack } from 'svelte'
  import { Graph, type IconData } from 'svelte-widgets/icons'

  let {
    run,
    pane_open = $bindable(false),
    input = $bindable(),
    error_msg = $bindable(),
    busy = false,
    title,
    pane_name,
    class_prefix,
    icon = Graph,
    analysis_name,
    collect,
    frame_steps,
    frame_unavailable_reason,
    position_buffers,
    suggest_stride,
    compute_label,
    recollect_label,
    collecting_label = `Reading frames…`,
    default_dt = null,
    default_time_unit,
    time_unit_fallback,
    on_clear,
    controls,
    hint,
    children,
    ...pane_options
  }: ViewerPaneOptions & {
    run?: TrajectoryRun
    pane_open?: boolean
    // What `collect` last produced; cleared on trajectory swap and on a failed collect
    input?: Input
    // Collect failures land here; the module's plot binds it too so compute errors share the slot
    error_msg?: string
    // Disables the collect button while the module's downstream compute is still running
    busy?: boolean
    title: string
    pane_name: string
    class_prefix: string
    icon?: IconData
    // Short name for the indexed-trajectory warning, e.g. `MSD`
    analysis_name: string
    collect: (run: TrajectoryRun, options: AnalysisCollectOptions) => Promise<Input>
    // Actual collected steps verify sampling when indexed previews omit intermediate frames.
    frame_steps?: (input: Input) => readonly number[]
    // Validate the selected first frame before enabling collection; checked reads are cancelled
    // when the run or start frame changes, independently of the analysis request.
    frame_unavailable_reason?: (frame: TrajectoryFrame) => string | null
    // Stride that keeps the collected buffer inside the memory budget, by default the one
    // budgeting `position_buffers`. Supplying either renders the frame-stride control; panes
    // that read frames one at a time omit both.
    suggest_stride?: (run: TrajectoryRun, frame_count: number) => number | null
    compute_label: string
    recollect_label: string
    // Button text while `collect` runs
    collecting_label?: string
    // Position-sized (3 × f64) buffers per atom-frame the analysis holds, for the estimate
    // line and the default stride budget (a `suggest_stride` may budget more, as MSD does)
    position_buffers?: number
    // Time between two SOURCE frames as recorded in the file, seeded into the timestep
    // controls (which only render when `time_unit_fallback` is given) and re-seeded on swap
    default_dt?: number | null
    default_time_unit?: string
    time_unit_fallback?: string
    on_clear?: () => void
    // Module-specific option controls, rendered before the shared ones
    controls?: Snippet<[AnalysisPaneContext<Input>]>
    // Extra text appended to the size-estimate hint line
    hint?: Snippet<[AnalysisPaneContext<Input>]>
    // The plot; rendered unconditionally so it owns the message area for both collect and
    // compute errors and the empty state
    children: Snippet<[AnalysisPaneContext<Input>]>
  } = $props()

  const pane_id = $props.id()
  const unavailable_hint_id = `${pane_id}-unavailable`
  // the default budget follows position_buffers, which the MSD/VACF panes only pass once a
  // run is loaded
  const stride_fn = $derived(
    suggest_stride ??
      (position_buffers
        ? (source: TrajectoryRun, frame_count: number) =>
            suggest_analysis_frame_stride(source, undefined, position_buffers, frame_count)
        : undefined),
  )

  // Control-panel state. dt_source is the time between two SOURCE frames; collecting every
  // Nth frame multiplies it (see dt_collected below). null, not 0, is what
  // <input type="number"> writes back when cleared.
  let dt_source = $state<number | null>(1)
  // Seeded by the effect below whenever timestep controls are enabled
  let time_unit = $state(``)
  let use_dt = $state(false)
  let manual_timing = false
  let frame_stride = $state<number | null>(1)
  // 1-based inclusive frames as the inputs show them: only the start shifts to its index, since
  // the exclusive 0-based end index is the inclusive 1-based last frame
  let start_frame = $state<number | null>(1)
  let end_frame = $state<number | null>(null)
  let range = $derived({
    start_frame: from_display_idx(start_frame ?? NaN),
    end_frame: end_frame ?? run?.frame_count ?? 0,
  })
  let range_reason = $derived.by(() => {
    if (!run) return null
    try {
      resolve_frame_range(run.frame_count, range)
      return null
    } catch {
      const [first, last, max] = [start_frame, range.end_frame, run.frame_count]
      if (!Number.isFinite(first) || !Number.isFinite(last))
        return `Enter first and last frames inside 1–${max}`
      return `Frame range ${first}–${last} must be whole frames, nonempty and inside 1–${max}`
    }
  })
  let frame_check = $state.raw<{ run: TrajectoryRun; start: number; reason: string | null }>()
  const frame_reason = $derived(
    run && frame_unavailable_reason && !range_reason
      ? frame_check?.run === run && frame_check.start === range.start_frame
        ? frame_check.reason
        : `Checking selected frame…`
      : null,
  )
  const timing_reason = `Selected frames must have finite, increasing, uniformly spaced steps; adjust the window or stride`
  $effect(() => {
    const requested = run
    const start = range.start_frame
    const validate = frame_unavailable_reason
    if (!requested || !validate || range_reason) return
    const signal = getAbortSignal()
    void (async () => {
      try {
        const frame =
          start === 0
            ? requested.preview
            : await materialize_frame_result(requested.read_frame(start, signal))
        if (!signal.aborted) frame_check = { run: requested, start, reason: validate(frame) }
      } catch (error) {
        if (!signal.aborted)
          frame_check = { run: requested, start, reason: to_error(error).message }
      }
    })()
  })
  let properties_revision = $state(0)
  $effect(() => run?.properties.subscribe(() => properties_revision++))
  let frame_times = $derived.by(() => {
    void properties_revision
    return analysis_frame_times(run)
  })
  let start_time = $derived(frame_times?.values[range.start_frame])
  let end_time = $derived(frame_times?.values[range.end_frame - 1])
  const set_time_bound = (value: number, start: boolean) => {
    if (!frame_times) return
    const idx = frame_times.values.findIndex((time) => (start ? time >= value : time > value))
    const bound = !Number.isFinite(value) ? NaN : idx === -1 ? frame_times.values.length : idx
    if (start) start_frame = display_idx(bound)
    else end_frame = bound
  }
  // Stride the current `input` was collected with. The typed stride can change after a
  // collect without triggering a new one, and the analyses take the time per COLLECTED frame,
  // so dt has to follow the stride that produced the buffer, not the one in the box.
  let collected_stride = $state<number | null>(null)
  let collected_interval = $state<number>()
  let collecting = $state(false)
  let progress = $state<ParseProgress | null>(null)

  let { total_frames, n_atoms, safe_stride, collected_frames, suggested_stride, can_collect } =
    $derived(analysis_pane_setup(run, stride_fn, frame_stride, range_reason ? {} : range))
  let estimated_bytes = $derived(collected_frames * n_atoms * 24 * (position_buffers ?? 1))
  const selected_interval = $derived.by(() => {
    void properties_revision
    if (!time_unit_fallback || !run || range_reason) return undefined
    const rows = run.properties.rows
    if (rows.length <= range.start_frame + (collected_frames - 1) * safe_stride) return
    return analysis_step_interval((idx) => {
      const frame_number = range.start_frame + idx * safe_stride
      const row = rows[frame_number]
      return row?.frame_number === frame_number ? row.step : undefined
    }, collected_frames)
  })
  const disabled_reason = $derived(
    range_reason || frame_reason || (selected_interval === null ? timing_reason : null),
  )
  const timing_interval = $derived(
    collected_stride === null ? selected_interval : collected_interval,
  )
  const seeded_default_dt = $derived(
    run?.time_step && timing_interval !== undefined
      ? timing_interval === null
        ? null
        : (timing_interval * run.time_step.value) / (collected_stride ?? safe_stride)
      : default_dt,
  )
  const seeded_default_unit = $derived(run?.time_step?.unit ?? default_time_unit)

  const clear = () => {
    input = undefined
    collected_stride = null
    collected_interval = undefined
    error_msg = undefined
    on_clear?.()
  }

  // Drop stale input whenever the underlying run is swapped out, and re-seed the
  // timestep from the file. Late metadata seeds untouched controls; manual edits survive
  // until a run swap. Mount preserves an `input` the caller supplied alongside the run.
  let analysed_run = untrack(() => run)
  $effect(() => {
    const run_changed = run !== analysed_run
    if (run_changed) {
      analysed_run = run
      manual_timing = false
      start_frame = 1
      end_frame = null
      clear()
      // a collect still running for the old trajectory may no longer report here
      progress = null
      requests.cancel()
      collecting = false
    }
    if (time_unit_fallback && !manual_timing) {
      const has_default_timestep =
        seeded_default_dt !== null &&
        Number.isFinite(seeded_default_dt) &&
        seeded_default_dt > 0 &&
        Boolean(seeded_default_unit)
      dt_source = has_default_timestep ? seeded_default_dt : 1
      time_unit = (has_default_timestep && seeded_default_unit) || time_unit_fallback
      use_dt = has_default_timestep
    }
  })

  // Analyses take the time per COLLECTED frame, so striding has to be folded in here:
  // entering the real MD timestep with stride 5 would otherwise report D five times too large
  // (MSD) or put every VDOS peak at five times its frequency, with correct-looking units.
  // Before a collect (or for an input the caller supplied) the typed stride is the best guess.
  let dt_collected = $derived((dt_source ?? 1) * (collected_stride ?? safe_stride))
  let has_valid_dt = $derived(
    use_dt &&
      dt_source !== null &&
      Number.isFinite(dt_source) &&
      dt_source > 0 &&
      time_unit.length > 0,
  )
  // Getters rather than one $derived object: a single object would change identity on every
  // field (a stride keystroke, a progress tick), re-running every snippet expression that
  // touched any of it and with it the module's compute on identical options.
  const context: AnalysisPaneContext<Input> = {
    get input() {
      return input
    },
    get has_valid_dt() {
      return has_valid_dt
    },
    get dt_collected() {
      return dt_collected
    },
    get time_unit() {
      return time_unit
    },
    get collected_frames() {
      return collected_frames
    },
    get n_atoms() {
      return n_atoms
    },
    get collecting() {
      return collecting
    },
  }

  const requests = create_request_owner()
  $effect(() => requests.cancel)
  async function run_collect() {
    if (!run || disabled_reason) return
    const requested = run
    const signal = requests.start()
    const is_current = () => run === requested && !signal.aborted
    collecting = true
    error_msg = undefined
    progress = null
    const requested_stride = safe_stride
    const requested_interval = selected_interval
    try {
      const collected = await collect(requested, {
        frame_stride: requested_stride,
        ...range,
        signal,
        on_progress: (parse_progress) => {
          if (is_current()) progress = parse_progress
        },
      })
      if (is_current()) {
        const steps = frame_steps?.(collected)
        const interval = steps
          ? analysis_step_interval((idx) => steps[idx], steps.length)
          : requested_interval
        if (steps && interval == null) throw new Error(timing_reason)
        input = collected
        collected_stride = requested_stride
        collected_interval = interval ?? undefined
      }
    } catch (exc) {
      if (!is_current()) return
      clear()
      error_msg = to_error(exc).message
    } finally {
      if (is_current()) {
        collecting = false
        progress = null
      }
    }
  }
</script>

<ViewerPane
  bind:open={pane_open}
  {pane_name}
  {class_prefix}
  max_width="34em"
  closed_icon={icon}
  {...pane_options}
>
  <h4 style="margin-top: 0">{title}</h4>

  {#if !run}
    <StatusMessage message="No trajectory loaded" style="border: none" />
  {:else}
    {#if disabled_reason}
      <small id={unavailable_hint_id}>{disabled_reason}</small>
    {:else if stride_fn && !can_collect}
      <StatusMessage
        type="warning"
        message={no_full_pass_message(run, analysis_name)}
        style="font-size: 0.8em"
      />
    {/if}

    <div class="analysis-controls {class_prefix}-controls">
      {@render controls?.(context)}
      <label>
        Start frame
        <input
          aria-label="Start frame"
          type="number"
          min="1"
          max={total_frames}
          step="1"
          bind:value={start_frame}
        />
      </label>
      <label>
        End frame
        <input
          aria-label="End frame"
          type="number"
          min="1"
          max={total_frames}
          step="1"
          placeholder={String(total_frames)}
          bind:value={end_frame}
        />
      </label>
      {#if frame_times}
        <label>
          Start time ({frame_times.unit})
          <input
            aria-label="Start time"
            type="number"
            step="any"
            value={start_time}
            onchange={(event) => set_time_bound(event.currentTarget.valueAsNumber, true)}
          />
        </label>
        <label>
          End time, inclusive ({frame_times.unit})
          <input
            aria-label="End time (inclusive)"
            type="number"
            step="any"
            value={end_time}
            onchange={(event) => set_time_bound(event.currentTarget.valueAsNumber, false)}
          />
        </label>
      {/if}
      {#if stride_fn}
        <label>
          Frame stride
          <input
            aria-label="Frame stride"
            type="number"
            min="1"
            step="1"
            bind:value={frame_stride}
          />
          {#if suggested_stride && suggested_stride > safe_stride}
            <span class="hint">needs ≥ {suggested_stride}</span>
          {/if}
        </label>
      {/if}
      {#if time_unit_fallback}
        <label oninput={() => (manual_timing = true)}>
          <span><input type="checkbox" bind:checked={use_dt} /> Time per source frame</span>
          <input
            type="number"
            min="0"
            step="0.001"
            bind:value={dt_source}
            disabled={!use_dt}
            aria-label="Time per source frame"
          />
          <input
            type="text"
            bind:value={time_unit}
            disabled={!use_dt}
            style="width: 4em"
            aria-label="Time unit"
          />
        </label>
      {/if}
      {#if stride_fn || time_unit_fallback || hint}
        <p class="hint">
          {#if stride_fn}
            {collected_frames} frames × {n_atoms} atoms ≈ {format_bytes(estimated_bytes)}
          {/if}
          {#if time_unit_fallback}
            {#if has_valid_dt}
              · {format_num(dt_collected, `.4~g`)} {time_unit} per collected frame
            {:else}
              · no valid timestep is available: lag axis in frames
            {/if}
          {/if}
          {@render hint?.(context)}
        </p>
      {/if}
      <button
        onclick={run_collect}
        disabled={collecting ||
          busy ||
          Boolean(disabled_reason) ||
          (stride_fn && !can_collect)}
        title={disabled_reason ?? undefined}
        aria-describedby={disabled_reason ? unavailable_hint_id : undefined}
      >
        {collecting ? collecting_label : input ? recollect_label : compute_label}
      </button>
      {#if progress}<span class="hint">{progress.stage}</span>{/if}
    </div>

    {@render children(context)}
  {/if}
</ViewerPane>

<style>
  /* descendants are :global because the controls / hint snippets render inside this div
     from the analysis panes' own component scopes. Labels are subgrids, so every field
     starts on one line and shares one width: label text, field, then one unit, hint or
     second field */
  .analysis-controls {
    display: grid;
    grid-template-columns: max-content minmax(4em, 6em) minmax(0, 1fr);
    align-items: center;
    gap: 4pt 6pt;
    font-size: 0.85em;
    > :global(*) {
      grid-column: 1 / -1;
    }
    :global(label) {
      display: grid;
      grid-template-columns: subgrid;
      align-items: center;
    }
    /* a checkbox is its own label text */
    :global(label:has(> input[type='checkbox']:first-child)) {
      display: flex;
      gap: 4pt;
    }
    :global(:is(select, input:is([type='number'], [type='text']))) {
      box-sizing: border-box;
      width: 100%;
      min-width: 0;
      height: var(--pane-input-height, 1.8em);
      margin: 0;
      padding: var(--pane-input-padding, 0 0.5em);
      border-radius: var(--border-radius, 3pt);
      font: inherit;
    }
    :global(input:is([type='number'], [type='text'])) {
      text-align: center;
    }
    :global(label > :is(select, input) ~ :is(select, input[type])) {
      justify-self: start;
      width: 6em;
    }
    :global(button) {
      justify-self: start;
      height: var(--pane-input-height, 1.8em);
      padding: 0 8pt;
    }
    :global(.hint) {
      opacity: 0.7;
      font-size: 0.9em;
      margin: 0;
    }
  }
</style>
