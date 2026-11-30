<script lang="ts">
  import type { ViewerPaneOptions } from '#lib/overlays/index'
  import type { TrajectoryPositionStream, TrajectoryRun } from '#lib/trajectory/index'
  import type { AnalysisPaneContext } from '#lib/trajectory/analysis'
  import { position_buffers, suggest_analysis_frame_stride } from '#lib/trajectory/analysis'
  import { msd_stride_buffers } from '#lib/vacf/collect'
  import TrajectoryAnalysisPane from '#lib/trajectory/TrajectoryAnalysisPane.svelte'
  import { collect_msd_positions } from './collect'
  import type { EinsteinFitOptions, MsdOptions, MsdResult } from './index'
  import MsdPlot from './MsdPlot.svelte'

  let {
    run,
    pane_open = $bindable(false),
    persistent = $bindable(false),
    result = $bindable(),
    default_dt = null,
    default_time_unit,
    on_curve_hover,
    ...pane_options
  }: ViewerPaneOptions & {
    run?: TrajectoryRun
    pane_open?: boolean
    result?: MsdResult
    // Time between source frames as recorded in the file. When present the pane starts
    // with a real time axis instead of lags in frames; the user can still override it.
    default_dt?: number | null
    default_time_unit?: string
    // Curve under the pointer (element symbol or `Total`), for highlighting its atoms
    on_curve_hover?: (label: string | null) => void
  } = $props()

  let max_lag_fraction = $state(0.5)
  // Off by default: removing the drift changes the reported diffusion coefficients
  let remove_com_drift = $state(false)
  let fit_start_fraction = $state(0.2)
  let fit_end_fraction = $state(0.8)
  // Raw: a deep proxy of the stream's frame steps and cells made each worker payload
  // snapshot 10x slower (31 vs 3 ms at 3k frames)
  let positions = $state.raw<TrajectoryPositionStream | undefined>(undefined)
  let plotting = $state(false)
  let error_msg = $state<string | undefined>(undefined)

  // Not destructured: the context fields are getters and MsdPlot recomputes on every new
  // options object, so dt/time_unit are only read once a timestep is actually in use
  const msd_options = (ctx: AnalysisPaneContext<TrajectoryPositionStream>): MsdOptions => ({
    ...(ctx.has_valid_dt ? { dt: ctx.dt_collected, time_unit: ctx.time_unit } : {}),
    max_lag_fraction,
    remove_com_drift,
  })
  // Kept out of msd_options: the fit window refits the shown result instead of re-running MSD
  const fit_options: EinsteinFitOptions = $derived({
    start_fraction: fit_start_fraction,
    end_fraction: fit_end_fraction,
  })
</script>

<TrajectoryAnalysisPane
  {run}
  bind:pane_open
  bind:persistent
  bind:input={positions}
  bind:error_msg
  busy={plotting}
  title="Mean Squared Displacement"
  pane_name="mean squared displacement"
  class_prefix="trajectory-msd"
  analysis_name="MSD"
  collect={collect_msd_positions}
  frame_steps={(input) => input.steps}
  position_buffers={run && position_buffers(run)}
  suggest_stride={(source, frame_count) =>
    suggest_analysis_frame_stride(source, undefined, msd_stride_buffers(source), frame_count)}
  compute_label="Compute MSD"
  recollect_label="Recollect positions"
  {default_dt}
  {default_time_unit}
  time_unit_fallback="ps"
  on_clear={() => (result = undefined)}
  {...pane_options}
>
  {#snippet controls()}
    <label>
      Max lag
      <input type="number" min="0.05" max="1" step="0.05" bind:value={max_lag_fraction} />
      <span>× length</span>
    </label>
    <label
      title="Subtract each frame's centre of mass (standard atomic masses) so a cell translating as a whole does not count as diffusion"
    >
      <input type="checkbox" bind:checked={remove_com_drift} />
      Remove COM drift
    </label>
    <label>
      Fit window
      <input
        type="number"
        aria-label="Einstein fit window start (fraction of max lag)"
        min="0"
        max="1"
        step="0.05"
        bind:value={fit_start_fraction}
      />
      <input
        type="number"
        aria-label="Einstein fit window end (fraction of max lag)"
        min="0"
        max="1"
        step="0.05"
        bind:value={fit_end_fraction}
      />
    </label>
  {/snippet}
  {#snippet children(ctx)}
    <MsdPlot
      {on_curve_hover}
      positions={ctx.input}
      msd_options={msd_options(ctx)}
      {fit_options}
      bind:result
      bind:loading={plotting}
      bind:error_msg
    />
  {/snippet}
</TrajectoryAnalysisPane>
