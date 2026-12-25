<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import { type ScatterPlotOptions, type DataSeries, ScatterPlot } from '#lib/plot/index.ts'
  import { normalize_show_controls } from '#lib/controls.ts'
  import { plot_color } from '#lib/colors/index.ts'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import { frequency_unit_label } from '#lib/spectral/frequency-units.ts'
  import AnalysisSummary from '#lib/trajectory/AnalysisSummary.svelte'
  import { lag_analysis_input, use_async_result } from '#lib/trajectory/async-result.svelte.ts'
  import type { TrajectoryRun } from '#lib/trajectory/index.ts'
  import { series_hover_props } from '#lib/plot/core/interactions.ts'
  import { compute_vacf_async } from './async-compute.svelte.ts'
  import { collect_vacf_input } from './collect.ts'
  import { revise_vacf } from './compute-vacf.ts'
  import type { VacfInput, VacfOptions, VacfResult } from './index.ts'

  let {
    result = $bindable(),
    input,
    trajectory,
    vacf_options = {},
    panel = `both`,
    show_summary = true,
    max_visible_curves = 4,
    loading = $bindable(false),
    error_msg = $bindable(),
    show_controls,
    vacf_controls_open = $bindable(false),
    vdos_controls_open = $bindable(false),
    on_curve_hover,
    style,
    ...rest
  }: {
    // Precomputed curves. Bindable so a parent can read back what `input` produced.
    result?: VacfResult
    // Supply an input instead of `result` to have this component compute (in a worker)
    input?: VacfInput
    // Or a trajectory, whose every frame is collected. `dt` defaults to its recorded timestep
    trajectory?: TrajectoryRun
    vacf_options?: VacfOptions
    // Which of the two panels to render
    panel?: `vacf` | `vdos` | `both`
    show_summary?: boolean
    max_visible_curves?: number
    loading?: boolean
    error_msg?: string
    vacf_controls_open?: boolean
    vdos_controls_open?: boolean
    // Hovered curve's label (element or `Total`) in either panel, null on leave
    on_curve_hover?: (label: string | null) => void
  } & Omit<ScatterPlotOptions, `controls_open`> = $props()

  const source = lag_analysis_input(
    () => input,
    () => trajectory,
    collect_vacf_input,
  )
  use_async_result({
    input: () => source.current,
    // dt, time_unit and the VDOS window/unit are applied to the finished correlation (revise)
    options: (): VacfOptions => ({
      max_lag_fraction: vacf_options.max_lag_fraction,
      max_lags: vacf_options.max_lags,
      velocity_source: vacf_options.velocity_source,
    }),
    compute: async (request_input, options, signal) =>
      compute_vacf_async(await request_input, options, { signal }),
    client: compute_vacf_async,
    revise: (computed) => revise_vacf(computed, source.with_time(vacf_options)),
    set_result: (value) => (result = value),
    set_loading: (value) => (loading = value),
    set_error: (message) => (error_msg = message),
  })

  const curve_series = (
    x_values: number[],
    pick: (curve: VacfResult[`curves`][number]) => number[],
    metadata?: (curve: VacfResult[`curves`][number]) => Record<string, unknown>[],
  ): DataSeries[] =>
    (result?.curves ?? []).map((curve, idx) => ({
      x: x_values,
      y: pick(curve),
      label: `${curve.label} (${curve.n_atoms} atoms)`,
      visible: idx < max_visible_curves,
      markers: `line`,
      ...(metadata ? { metadata: metadata(curve) } : {}),
      line_style: { color: plot_color(idx), width: 2 },
    }))

  // n_origins per point so the tooltip can show how thin the tail is. The VDOS gets none:
  // its x axis is frequency bins, which have no time origins.
  let vacf_series = $derived(
    curve_series(
      result?.times ?? [],
      (curve) => curve.vacf_normalized,
      (curve) =>
        (result?.lags ?? []).map((lag, point_idx) => ({
          lag,
          n_origins: curve.n_origins[point_idx],
        })),
    ),
  )
  let vdos_series = $derived(
    result?.frequencies.length ? curve_series(result.frequencies, (curve) => curve.vdos) : [],
  )

  // Both panels plot result.curves one series each, in order
  const curve_hover = $derived(
    on_curve_hover &&
      ((series_idx: number | null) =>
        on_curve_hover(result?.curves[series_idx ?? -1]?.label ?? null)),
  )

  let show_vacf = $derived(panel !== `vdos` && vacf_series.length > 0)
  let show_vdos = $derived(panel !== `vacf` && vdos_series.length > 0)
</script>

<!-- one root sized by `style`: the plots share the height the summary leaves -->
<div class="vacf-plot" aria-busy={loading} {style}>
  {#if !show_vacf && !show_vdos}
    <!-- Single owner of the message area: an error replaces the empty state rather than
  stacking a second StatusMessage above it -->
    <StatusMessage
      message={error_msg ?? (loading ? `Computing VACF…` : `No VACF data to display`)}
      type={error_msg ? `error` : `info`}
      style={error_msg ? `` : `border: none`} />
  {:else}
    <!-- keyed on the result: when it clears, svelte 5.59 updates this block's markup before
  the {#if} above removes it, so the markup must never read an undefined result -->
    {#each result ? [result] : [] as summary (summary)}
      {#snippet panel_plot(
        series: DataSeries[],
        x_label: string,
        y_label: string,
        controls_open: boolean,
        set_controls_open: (value: boolean) => void,
      )}
        <ScatterPlot
          {...rest}
          {show_controls}
          bind:controls_open={() => controls_open, set_controls_open}
          {series}
          x_axis={{ label: x_label, ...rest.x_axis }}
          y_axis={{ label: y_label, ...rest.y_axis }}
          styles={{ show_lines: true, show_points: false, ...rest.styles }}
          style="flex: 1 1 280px; min-height: 120px"
          {...series_hover_props(curve_hover, rest)} />
      {/snippet}
      {#if show_vacf}
        {@render panel_plot(
          vacf_series,
          summary.x_label,
          `VACF / VACF(0)`,
          vacf_controls_open,
          (value) => (vacf_controls_open = value),
        )}
      {/if}
      {#if show_vdos}
        {@render panel_plot(
          vdos_series,
          summary.frequency_label,
          `VDOS (arb. units)`,
          vdos_controls_open,
          (value) => (vdos_controls_open = value),
        )}
      {/if}
      {#if show_summary}
        <AnalysisSummary
          show_downloads={normalize_show_controls(show_controls).mode !== `never`}
          headers={[`Species`, `Atoms`, `VACF(0)`, `Peak`]}
          downloads={[
            {
              label: `VACF CSV`,
              filename: `vacf.csv`,
              columns: () => ({
                lag_frames: summary.lags,
                [`lag_time_${summary.time_unit}`]: summary.times,
                ...Object.fromEntries(
                  summary.curves.flatMap(({ label, vacf, vacf_normalized }) => [
                    [`vacf_${label}`, vacf],
                    [`vacf_normalized_${label}`, vacf_normalized],
                  ]),
                ),
              }),
            },
            {
              label: `VDOS CSV`,
              filename: `vdos.csv`,
              columns: () => ({
                [`frequency_${summary.frequency_unit}`]: summary.frequencies,
                ...Object.fromEntries(
                  summary.curves.map(({ label, vdos }) => [`vdos_${label}`, vdos]),
                ),
              }),
            },
          ]}>
          {#each summary.curves as { label, n_atoms, vacf, peak_frequency } (label)}
            <tr>
              <td>{label}</td>
              <td>{n_atoms}</td>
              <td>{format_num(vacf[0], `.3~e`)} {summary.velocity_unit}</td>
              <td>
                {format_num(peak_frequency, `.4~g`)}
                {@html frequency_unit_label(summary.frequency_unit)}
              </td>
            </tr>
          {/each}
          {#snippet note()}
            {summary.n_frames} velocity frames × {summary.n_atoms} atoms
            {#if summary.frame_stride > 1}· 1 in {summary.frame_stride} source frames{/if}
            ·
            {summary.velocity_source === `stored`
              ? `velocities read from the file`
              : `central differences of ${summary.unwrapped ? `unwrapped` : `raw`} positions`}
            · {summary.window} window
            {#if summary.frequency_unit === `1/frame`}
              · no timestep supplied, so frequencies are per collected frame
            {/if}
          {/snippet}
        </AnalysisSummary>
      {/if}
    {/each}
  {/if}
</div>

<style>
  .vacf-plot {
    display: flex;
    flex-direction: column;
  }
</style>
