<script lang="ts">
  import { InformationOutline, Graph } from 'svelte-widgets/icons'
  import { format_num } from 'svelte-widgets/format'
  import Spinner from 'svelte-widgets/Spinner.svelte'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import { ViewerPane, type ViewerPaneOptions } from '#lib/overlays/index.ts'
  import type { ParseProgress, TrajectoryRun } from '#lib/trajectory/index.ts'
  import { create_request_owner } from '#lib/trajectory/async-result.svelte.ts'
  import {
    DEFAULT_POSITION_STREAM_MAX_BYTES,
    suggest_frame_stride,
  } from '#lib/trajectory/runs/accumulate.ts'
  import { to_error, value_key } from 'svelte-widgets/utils'
  import {
    collect_trajectory_spectroscopy_input,
    INFRARED_SIGNAL_KEYS,
    infrared_kind_from_key,
    RAMAN_SIGNAL_KEYS,
    spectroscopy_stream_channels,
    trajectory_signal_keys,
  } from './spectroscopy-collect.ts'
  import { compute_trajectory_spectroscopy_async } from './trajectory-spectroscopy-async.svelte.ts'
  import type {
    SpectroscopyPreprocessing,
    TrajectorySpectroscopyInput,
    TrajectorySpectroscopyOptions,
    TrajectorySpectroscopyResult,
  } from './trajectory-spectroscopy.ts'
  import TrajectorySpectrumPlot from './TrajectorySpectrumPlot.svelte'

  let {
    run,
    pane_open = $bindable(false),
    result = $bindable(),
    inline = false,
    ...pane_options
  }: ViewerPaneOptions & {
    run?: TrajectoryRun
    pane_open?: boolean
    result?: TrajectorySpectroscopyResult
    inline?: boolean
  } = $props()

  let infrared_key = $state(``)
  // Follows the chosen IR signal and stays user-editable until the next one is picked
  let infrared_kind = $derived<`dipole` | `polarization` | `current`>(
    infrared_key ? infrared_kind_from_key(infrared_key) : `dipole`,
  )
  // reset whenever an IR signal is picked (select onchange and the run reset below)
  let polarization_branch_continuous = $state(false)
  let raman_key = $state(``)
  let preprocessing = $state<SpectroscopyPreprocessing>(`body_fixed`)
  let analysis_time_step = $state<number>()
  let analysis_time_unit = $state(`fs`)
  let calculation_phase = $state<`idle` | `collecting` | `computing`>(`idle`)
  let details_open = $state(false)
  let calculation_busy = $derived(calculation_phase !== `idle`)
  let calculation_label = $derived(
    calculation_phase === `collecting`
      ? `Collecting trajectory signals…`
      : calculation_phase === `computing`
        ? `Computing spectra…`
        : result
          ? `Recompute spectroscopy`
          : `Compute spectroscopy`,
  )
  let progress = $state<ParseProgress | null>(null)
  let error_msg = $state<string>()

  let infrared_keys = $derived(trajectory_signal_keys(run, [3]))
  let raman_keys = $derived(trajectory_signal_keys(run, [3, 3]))
  let has_physical_time = $derived(
    Boolean(analysis_time_step && analysis_time_step > 0 && analysis_time_unit.trim()),
  )
  // Positions plus the channels the collector will stream (site velocities, frame signals)
  // are budgeted like every other sweep: a run too large for the buffer is sub-sampled rather
  // than refused. The strided steps carry their own spacing, so the frequency axis stays
  // right, but the Nyquist frequency drops by the stride, so a warning flags possible aliasing.
  let frame_stride = $derived(
    run
      ? suggest_frame_stride(
          run.frame_count,
          run.atom_count,
          DEFAULT_POSITION_STREAM_MAX_BYTES,
          spectroscopy_stream_channels(run, {
            infrared_key: infrared_key || null,
            raman_key: raman_key || null,
          }),
        )
      : 1,
  )
  const settings_snapshot = () => ({
    infrared_key: infrared_key || null,
    infrared_kind,
    polarization_branch_continuous,
    raman_key: raman_key || null,
    options: {
      time_step: has_physical_time ? analysis_time_step : undefined,
      time_unit: has_physical_time ? analysis_time_unit.trim() : undefined,
      frequency_unit: has_physical_time ? `cm^-1` : `1/step`,
      preprocessing,
    } satisfies TrajectorySpectroscopyOptions,
  })
  let completed_settings_key = $state<string>()
  let current_settings_key = $derived(value_key(settings_snapshot()))
  let settings_dirty = $derived(
    Boolean(result && completed_settings_key) &&
      completed_settings_key !== current_settings_key,
  )

  let previous_run: TrajectoryRun | undefined
  let auto_calculation_attempted = false
  const requests = create_request_owner()
  // The current run's collect (run data is fixed) for its collection settings: a timing or
  // preprocessing edit recomputes the same input object, which the worker retains, without a
  // re-read or re-send. One slot, dropped with the run: an input can be hundreds of MB.
  let collected:
    | { key: string; input: Promise<TrajectorySpectroscopyInput>; signal?: AbortSignal }
    | undefined
  $effect(() => {
    if (run === previous_run) return
    previous_run = run
    collected = undefined
    requests.cancel()
    result = undefined
    auto_calculation_attempted = false
    error_msg = undefined
    completed_settings_key = undefined
    calculation_phase = `idle`
    progress = null
    details_open = false
    infrared_key = INFRARED_SIGNAL_KEYS.find((key) => infrared_keys.includes(key)) ?? ``
    infrared_kind = infrared_key ? infrared_kind_from_key(infrared_key) : `dipole`
    polarization_branch_continuous = false
    raman_key = RAMAN_SIGNAL_KEYS.find((key) => raman_keys.includes(key)) ?? ``
    analysis_time_step = run?.time_step?.value
    analysis_time_unit = run?.time_step?.unit ?? `fs`
    const structure = run?.preview.structure
    const periodic = structure && `lattice` in structure && structure.lattice.pbc.some(Boolean)
    preprocessing = periodic ? `remove_com` : `body_fixed`
  })

  async function calculate(): Promise<void> {
    if (!run) return
    const request_run = run
    const request_settings = settings_snapshot()
    const { options, ...collection_settings } = request_settings
    // the collect reads the preprocessing only to align strided signals to the body frame
    const aligned = frame_stride > 1 && options.preprocessing === `body_fixed`
    const collection = { ...collection_settings, frame_stride, aligned }
    const signal = requests.start()
    const request_is_current = () => run === request_run && !signal.aborted
    calculation_phase = `collecting`
    error_msg = undefined
    progress = null
    try {
      const key = value_key(collection)
      // not a collect its own (since aborted) request doomed
      if (collected?.key !== key || collected.signal?.aborted) {
        const slot: NonNullable<typeof collected> = {
          key,
          signal,
          input: collect_trajectory_spectroscopy_input(request_run, {
            ...collection_settings,
            frame_stride,
            preprocessing: options.preprocessing,
            signal,
            on_progress: (next_progress) => {
              if (request_is_current()) progress = next_progress
            },
          }),
        }
        collected = slot
        slot.input.then(
          () => (slot.signal = undefined), // collected: outlives its request's abort
          () => collected === slot && (collected = undefined),
        )
      }
      const collected_input = await collected.input
      if (!request_is_current()) return
      calculation_phase = `computing`
      const calculation_result = await compute_trajectory_spectroscopy_async(
        collected_input,
        options,
        { signal },
      )
      if (request_is_current()) {
        // frozen so the $bindable's proxy leaves its curves raw (see ElectronicStructure fill)
        result = Object.freeze(calculation_result)
        completed_settings_key = value_key(request_settings)
      }
    } catch (error) {
      if (request_is_current()) {
        result = undefined
        error_msg = to_error(error).message
      }
    } finally {
      if (request_is_current()) {
        calculation_phase = `idle`
        progress = null
      }
    }
  }

  // Unmount: abort this pane's request and release its claim on the worker, which other
  // mounted panes share
  $effect(() => {
    const unmount = compute_trajectory_spectroscopy_async.mount()
    return () => {
      requests.cancel()
      unmount()
    }
  })

  // The inline trajectory analysis is ready on first entry. Attempt it once per run so
  // invalid data reports once instead of retrying after the handled error clears busy state.
  $effect(() => {
    const ready = inline && pane_open && run && !result && !calculation_busy
    if (!ready || auto_calculation_attempted) return
    auto_calculation_attempted = true
    void calculate()
  })
</script>

{#snippet settings_content()}
  <h4 style="margin-top: 0">Spectroscopy analysis settings</h4>
  {#if !run}
    <StatusMessage message="No trajectory loaded" style="border: none" />
  {:else}
    <fieldset class="spectroscopy-controls" disabled={calculation_busy}>
      <label
        >IR response
        <select
          bind:value={infrared_key}
          onchange={() => (polarization_branch_continuous = false)}
        >
          <option value="">none</option>
          {#each infrared_keys as key (key)}<option value={key}>{key}</option>{/each}
        </select>
      </label>
      {#if infrared_key}
        <label
          >IR signal type
          <select bind:value={infrared_kind}>
            {#each INFRARED_SIGNAL_KEYS as kind (kind)}<option value={kind}>{kind}</option
              >{/each}
          </select>
        </label>
      {/if}
      {#if infrared_kind === `polarization` && infrared_key}
        <label
          ><input type="checkbox" bind:checked={polarization_branch_continuous} /> Branch-continuous
          polarization</label
        >
      {/if}
      <label
        >Raman tensor
        <select bind:value={raman_key}>
          <option value="">none</option>
          {#each raman_keys as key (key)}<option value={key}>{key}</option>{/each}
        </select>
      </label>
      <label
        >Preprocessing
        <select bind:value={preprocessing}
          ><option value="body_fixed">molecular body frame</option><option value="remove_com"
            >remove COM drift</option
          ><option value="raw">raw laboratory frame</option></select
        >
      </label>
      <label
        >Timestep <span class="compact-inputs"
          ><input
            aria-label="Simulation timestep"
            type="number"
            min="0"
            step="any"
            bind:value={analysis_time_step}
          /><input aria-label="Simulation time unit" bind:value={analysis_time_unit} /></span
        ></label
      >
    </fieldset>
    <p class="provenance">
      {run.frame_count} total frames{frame_stride > 1
        ? ` · positions and signals sampled 1 in ${frame_stride} to fit the memory budget`
        : ``} · timestep {has_physical_time
        ? `${format_num(analysis_time_step ?? 0, `.5~g`)} ${analysis_time_unit}`
        : `not recorded`} · raw spectra remain unsmoothed and independently normalized only for display
    </p>
    <button onclick={calculate} disabled={calculation_busy}>{calculation_label}</button>
    {#if progress}<span class="progress">{progress.stage}</span>{/if}
    {#if error_msg}<StatusMessage type="error" message={error_msg} />{/if}
    {#if frame_stride > 1}
      <StatusMessage
        type="warning"
        message={`Sub-sampling lowers the Nyquist frequency ${frame_stride}-fold${result ? ` to ${format_num(result.vdos.nyquist, `.4~g`)} ${result.frequency_unit}` : ``}: vibrations above it alias into spurious lower-frequency peaks.`}
      />
    {/if}
  {/if}
{/snippet}

{#snippet header_controls()}
  <ViewerPane
    bind:open={details_open}
    pane_name="spectroscopy details"
    class_prefix="spectroscopy-details"
    closed_icon={InformationOutline}
    max_width="min(32em, 90cqw)"
    toggle_props={{ 'aria-label': `Spectroscopy details` }}
    pane_props={{ style: `--pane-z-index: 21` }}
  >
    <h4 style="margin-top: 0">Spectroscopy details</h4>
    <p>
      VDOS is derived from atomic velocities; IR spectra use the selected dipole, polarization,
      or current signal.
    </p>
    <p>Choose preprocessing and response channels in the plot controls, then recompute.</p>
  </ViewerPane>
{/snippet}

{#snippet result_content()}
  {#if result}
    {#if settings_dirty}
      <StatusMessage
        type="warning"
        message="Spectroscopy settings changed. Recompute to update the displayed result."
        class="settings-dirty"
      />
    {/if}
    <TrajectorySpectrumPlot
      {result}
      controls_extra={inline ? settings_content : undefined}
      {header_controls}
      show_summary={false}
      style="height: 100%; min-height: 0"
    />
  {:else if error_msg}
    {#if inline}
      {@render settings_content()}
    {/if}
  {:else if run && calculation_busy}
    <div class="analysis-status">
      <Spinner text={calculation_label} style="--spinner-margin: 0" />
    </div>
  {/if}
{/snippet}

{#if inline}
  <section
    class="trajectory-spectroscopy-inline"
    hidden={!pane_open}
    aria-label="Trajectory IR, Raman, and vibrational DOS analysis"
  >
    {@render result_content()}
  </section>
{:else}
  <ViewerPane
    bind:open={pane_open}
    pane_name="trajectory IR, Raman, and vibrational DOS"
    class_prefix="trajectory-spectroscopy"
    max_width="min(96vw, 78em)"
    closed_icon={Graph}
    {...pane_options}
  >
    {@render settings_content()}
    {@render result_content()}
  </ViewerPane>
{/if}

<style>
  .trajectory-spectroscopy-inline {
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    padding: 0.75rem 1ex 0;
    overflow: visible;
    container-type: inline-size;
    box-sizing: border-box;
    background: var(--plot-bg, var(--surface-bg));
  }
  .spectroscopy-controls {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 18em), 1fr));
    gap: 0.65em 1.25em;
    font-size: 1em;
    margin: 0;
    padding: 0;
    min-width: 0;
    border: 0;
  }
  .spectroscopy-controls > label {
    display: grid;
    grid-template-columns: minmax(8.5em, max-content) minmax(7.5em, 1fr);
    align-items: center;
    gap: 0.65em;
  }
  .spectroscopy-controls > label:has(> input[type='checkbox']) {
    grid-template-columns: auto 1fr;
    justify-content: start;
  }
  .spectroscopy-controls > label > :is(select, input:not([type='checkbox']), span),
  .compact-inputs input {
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    max-width: none;
    font: inherit;
  }
  .spectroscopy-controls :is(select, input:not([type='checkbox'])) {
    height: var(--pane-input-height, 1.8em);
  }
  /* the timestep takes the room the short unit field leaves (a number input does not shrink) */
  .compact-inputs {
    display: flex;
    align-items: center;
    gap: 0.35em;
    input {
      flex: 1;
      margin: 0;
    }
    input:not([type='number']) {
      flex: 0 0 4.5em;
    }
  }
  .provenance,
  .progress,
  .analysis-status {
    font-size: 0.9em;
    opacity: 0.75;
  }
  h4 {
    font-size: 1.05em;
  }
  button {
    font-size: 1em;
  }
  .analysis-status {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
    min-height: 0;
    margin: 0;
  }
</style>
