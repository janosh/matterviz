<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import { type ScatterPlotOptions, type DataSeries, ScatterPlot } from '#lib/plot/index.ts'
  import { normalize_show_controls } from '#lib/controls.ts'
  import { plot_color } from '#lib/colors/index.ts'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import AnalysisSummary from '#lib/trajectory/AnalysisSummary.svelte'
  import { to_error } from 'svelte-widgets/utils'
  import { lag_analysis_input, use_async_result } from '#lib/trajectory/async-result.svelte.ts'
  import type { TrajectoryPositionStream, TrajectoryRun } from '#lib/trajectory/index.ts'
  import { series_hover_props } from '#lib/plot/core/interactions.ts'
  import { compute_msd_async } from './async-compute.svelte.ts'
  import { collect_msd_positions } from './collect.ts'
  import { fit_msd_curves, with_lag_time_axis } from './compute-msd.ts'
  import type { EinsteinFitOptions, MsdOptions, MsdResult } from './index.ts'

  let {
    result = $bindable(),
    positions,
    trajectory,
    msd_options = {},
    fit_options = {},
    show_fit = true,
    show_summary = true,
    max_visible_curves = 4,
    loading = $bindable(false),
    error_msg = $bindable(),
    x_axis = {},
    y_axis = {},
    show_controls,
    controls_open = $bindable(false),
    on_curve_hover,
    style,
    ...rest
  }: {
    // Precomputed curves. Bindable so a parent can read back what `positions` produced.
    result?: MsdResult
    // Supply positions instead of `result` to have this component compute (in a worker)
    positions?: TrajectoryPositionStream
    // Or a trajectory, whose every frame is collected. `dt` defaults to its recorded timestep
    trajectory?: TrajectoryRun
    msd_options?: MsdOptions
    // Einstein fit window, applied on the main thread to whichever result is shown, so moving
    // it never re-runs the displacement analysis
    fit_options?: EinsteinFitOptions
    show_fit?: boolean
    show_summary?: boolean
    max_visible_curves?: number
    loading?: boolean
    error_msg?: string
    // Hovered curve's label (element or `Total`; a fit counts as its curve), null on leave
    on_curve_hover?: (label: string | null) => void
  } & ScatterPlotOptions = $props()

  const source = lag_analysis_input(
    () => positions,
    () => trajectory,
    collect_msd_positions,
  )
  use_async_result({
    input: () => source.current,
    // dt and time_unit only label the lag axis (revise), so editing them never recomputes
    options: (): MsdOptions => ({
      max_lag_fraction: msd_options.max_lag_fraction,
      max_lags: msd_options.max_lags,
      remove_com_drift: msd_options.remove_com_drift,
    }),
    compute: async (input, options, signal) =>
      compute_msd_async(await input, options, { signal }),
    client: compute_msd_async,
    revise: (computed) => with_lag_time_axis(computed, source.with_time(msd_options)),
    set_result: (value) => (result = value),
    set_loading: (value) => (loading = value),
    set_error: (message) => (error_msg = message),
  })

  // Index-aligned with result.curves; null where the window holds fewer than 2 lags. An
  // invalid window (start >= end) is reported beside the still-valid curves, not thrown.
  let fitted = $derived.by(() => {
    if (!result) return { fits: [], fit_error: undefined }
    try {
      return { fits: fit_msd_curves(result, fit_options), fit_error: undefined }
    } catch (exc) {
      return { fits: [], fit_error: to_error(exc).message }
    }
  })

  // Each plotted series with the curve it belongs to (an Einstein fit belongs to its curve)
  let plotted = $derived.by((): { srs: DataSeries; curve_label: string }[] => {
    if (!result) return []
    const { times, curves, lags, dt: delta_time } = result
    return curves.flatMap((curve, idx) => {
      const color = plot_color(idx)
      const visible = idx < max_visible_curves
      const msd_series: DataSeries = {
        x: times,
        y: curve.msd,
        label: `${curve.label} (${curve.n_atoms} atoms)`,
        visible,
        markers: `line`,
        // n_origins per point so the tooltip can show how thin the tail is
        metadata: times.map((_time, point_idx) => ({
          lag: lags[point_idx],
          n_origins: curve.n_origins[point_idx],
        })),
        line_style: { color, width: 2 },
      }
      const fit = fitted.fits[idx]
      if (!show_fit || !fit) return [{ srs: msd_series, curve_label: curve.label }]
      const [fit_start, fit_end] = [
        fit.lag_window[0] * delta_time,
        fit.lag_window[1] * delta_time,
      ]
      return [
        msd_series,
        {
          x: [fit_start, fit_end],
          y: [fit.intercept + fit.slope * fit_start, fit.intercept + fit.slope * fit_end],
          label: `${curve.label} fit`,
          legend_group: `Einstein fits`,
          visible,
          markers: `line` as const,
          line_style: { color, width: 1, dash: `5,4` },
        },
      ].map((srs) => ({ srs, curve_label: curve.label }))
    })
  })
  let series = $derived(plotted.map(({ srs }) => srs))
  const curve_hover = $derived(
    on_curve_hover &&
      ((series_idx: number | null) =>
        on_curve_hover(plotted[series_idx ?? -1]?.curve_label ?? null)),
  )
</script>

<!-- one root sized by `style`: the plot takes the height the summary leaves -->
<div class="msd-plot" aria-busy={loading} {style}>
  {#if series.length === 0}
    <!-- Single owner of the message area: an error replaces the empty state rather than
  stacking a second StatusMessage above it -->
    <StatusMessage
      message={error_msg ?? (loading ? `Computing MSD…` : `No MSD data to display`)}
      type={error_msg ? `error` : `info`}
      style={error_msg ? `` : `border: none`} />
  {:else if result}
    {const summary = $derived(result)}
    <ScatterPlot
      {...rest}
      {show_controls}
      bind:controls_open
      {series}
      x_axis={{ label: summary.x_label, ...x_axis }}
      y_axis={{ label: `MSD (Å²)`, ...y_axis }}
      styles={{ show_lines: true, show_points: false, ...rest.styles }}
      style="flex: 1 1 320px; min-height: 120px"
      {...series_hover_props(curve_hover, rest)} />
    {#if show_fit && fitted.fit_error}
      <StatusMessage message={fitted.fit_error} type="warning" />
    {/if}
    {#if show_summary}
      <AnalysisSummary
        show_downloads={normalize_show_controls(show_controls).mode !== `never`}
        headers={[`Species`, `Atoms`, `D`, `R²`, `Fit lags`]}
        downloads={[
          {
            label: `MSD CSV`,
            filename: `msd.csv`,
            columns: () => ({
              lag_frames: summary.lags,
              [`lag_time_${summary.time_unit}`]: summary.times,
              ...Object.fromEntries(
                summary.curves.flatMap(({ label, msd, n_origins }) => [
                  [`msd_${label}_A2`, msd],
                  [`n_origins_${label}`, n_origins],
                ]),
              ),
            }),
          },
        ]}>
        {#each summary.curves as { label, n_atoms }, curve_idx (label)}
          {const fit = $derived(fitted.fits[curve_idx])}
          <tr>
            <td>{label}</td>
            <td>{n_atoms}</td>
            <td>
              {fit ? `${format_num(fit.diffusion_coefficient, `.3~e`)} ${fit.units}` : `—`}
              {#if fit?.diffusion_coefficient_cm2_s != null}
                <br /><small>
                  {format_num(fit.diffusion_coefficient_cm2_s, `.3~e`)} cm²/s
                </small>
              {/if}
            </td>
            <td>{fit ? format_num(fit.r_squared, `.4~f`) : `—`}</td>
            <td>{fit ? `${fit.lag_window[0]}–${fit.lag_window[1]}` : `—`}</td>
          </tr>
        {/each}
        {#snippet note()}
          {summary.n_frames} frames × {summary.n_atoms} atoms
          {#if summary.frame_stride > 1}· 1 in {summary.frame_stride} frames{/if}
          {#if summary.lag_stride > 1}· 1 in {summary.lag_stride} lags{/if}
          · {summary.unwrapped ? `unwrapped across periodic images` : `no unwrapping applied`}
          {#if summary.com_drift_removed}· centre-of-mass drift removed{/if}
        {/snippet}
      </AnalysisSummary>
    {/if}
  {/if}
</div>

<style>
  .msd-plot {
    display: flex;
    flex-direction: column;
  }
</style>
