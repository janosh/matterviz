<script lang="ts">
  import { is_finite_number } from '#lib/utils.ts'
  import SettingsSection from 'svelte-widgets/SettingsSection.svelte'
  import { format_num } from 'svelte-widgets/format'
  import { TooltipValue } from '#lib/tooltip/index.ts'
  import { track_settings } from '#lib/controls.ts'
  import type { ScatterHandlerProps, ScatterPlotOptions } from '#lib/plot/index.ts'
  import { plot_color } from '#lib/colors/index.ts'
  import EmptyState from 'svelte-widgets/EmptyState.svelte'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import type { Vec2 } from '#lib/math.ts'
  import ScatterPlot from '#lib/plot/scatter/ScatterPlot.svelte'
  import SharedHoverTooltip from '#lib/plot/core/components/SharedHoverTooltip.svelte'
  import { accumulate_extent, empty_extent } from '#lib/plot/core/scales.ts'
  import { plot_area_line } from '#lib/plot/core/layout.ts'
  import type { AxisConfig, DataSeries } from '#lib/plot/core/types.ts'
  import { tooltip as attach_tooltip } from 'svelte-widgets/attachments'
  import * as helpers from './helpers.ts'
  import {
    convert_frequencies,
    dos_density_label,
    frequency_unit_per_thz,
    canonical_frequency_unit,
    spectral_value_label,
  } from './frequency-units.ts'
  import FrequencyUnitSelect from './FrequencyUnitSelect.svelte'
  import type {
    DosData,
    FrequencyUnit,
    NormalizationMode,
    PhononDos,
    SpinMode,
    StackedAreaData,
  } from './types.ts'

  let {
    doses,
    a2f = {},
    stack = false,
    sigma = $bindable(0),
    show_raw = $bindable(false),
    units = $bindable(`THz`),
    normalize = $bindable(null),
    orientation = `vertical`,
    x_axis = {},
    y_axis = {},
    view = $bindable(),
    hovered_frequency = $bindable(null),
    reference_frequency = null,
    fermi_level,
    spin_mode = $bindable(`mirror`),
    display = $bindable({ x_grid: true, y_grid: true, x_zero_line: true, y_zero_line: true }),
    controls_open = $bindable(false),
    show_normalize_control = false,
    show_units_control = false,
    sigma_range,
    density_range,
    density_extent = $bindable(),
    a2f_range,
    a2f_extent = $bindable(),
    // the padding the plot settled on; BandsAndDos aligns both panels to it
    resolved_padding = $bindable(),
    ...rest
  }: Omit<ScatterPlotOptions, `controls_extra`> & {
    // Keyed by legend label (`""` for an unlabelled series); parse raw input once with
    // normalize_dos, projections with extract_pdos(raw, 'atom' | 'orbital', filter) or, for
    // phonons, extract_phonon_pdos(raw, 'element' | 'site')
    doses: Record<string, DosData>
    // Eliashberg functions α²F(ω), dimensionless: dashed on their own density axis (top beside
    // bands, else right) over the DOS frequencies, never rescaled with units, normalized or
    // stacked
    a2f?: Record<string, PhononDos>
    // Stack the curves cumulatively as filled areas instead of overlaying them. Curves on
    // different grids add up on the union of their grids, each counting as 0 beyond its own.
    stack?: boolean
    // sigma, sigma_range and both frequencies are in the data unit (THz or eV) whatever
    // `units` displays, so they pass unchanged between Bands, Dos and PhononModeExplorer.
    // Every curve (α²F too) is smoothed by sigma or, if wider, the display width that only
    // removes detail finer than the plot draws (see display_smoother), so 0 draws that.
    sigma?: number
    // Draw the original samples behind each smoothed line, on the same density scale.
    show_raw?: boolean
    // Frequency unit displayed for phonon DOS (data stays in THz); electronic energies are never converted.
    units?: FrequencyUnit
    // Density scaling: `max` (peak = 1), `sum`, `integral` (area = 1) or null for raw values.
    normalize?: NormalizationMode
    // `horizontal` puts frequency or energy on y and density on x, to sit beside a band structure.
    orientation?: `vertical` | `horizontal`
    // Output: frequency under the pointer in the data unit (THz or eV), null when none.
    hovered_frequency?: number | null
    // Frequency in the data unit (THz or eV) at which a dashed reference line is drawn; null draws none.
    reference_frequency?: number | null
    fermi_level?: number // electronic reference, zero allowed; omitted uses the data's efermi
    spin_mode?: SpinMode // How to display spin-polarized DOS: mirror (default), overlay, up_only, down_only, or null (auto)
    show_normalize_control?: boolean // Show normalization selector
    show_units_control?: boolean // Show units selector (phonon DOS only)
    sigma_range?: Vec2 // Min/max range for sigma slider (auto-detected if not provided)
    // the density extent to span instead of the data's (e.g. several plots' union); a range in
    // x_axis or y_axis still wins
    density_range?: Vec2
    density_extent?: Vec2 // read only: the drawn data's density extent (α²F's not included)
    a2f_range?: Vec2 // α²F's axis extent instead of its data's, like density_range
    a2f_extent?: Vec2 // read only: the drawn α²F's extent
  } = $props()

  const is_horizontal = $derived(orientation === `horizontal`)
  // Accept the spellings found in the wild (`cm-1`, `cm⁻¹`) and reject unknown units at the
  // prop boundary; every read below uses the canonical unit
  let unit = $derived(canonical_frequency_unit(units))

  const is_phonon = $derived(helpers.spectral_type(doses, a2f) === `phonon`)
  // electronic energies are drawn in their own unit (a band grid's may be unknown), one per plot
  const energy_unit = $derived(helpers.electronic_energy_unit(Object.values(doses)) ?? null)
  // the axis' unit: displayed frequency unit for phonons, the energies' unit for electrons
  const axis_unit = $derived(is_phonon ? unit : energy_unit)
  const has_a2f = $derived(Object.keys(a2f).length > 0)
  // Display units per data unit; electronic energies are never converted
  const display_factor = $derived(is_phonon ? frequency_unit_per_thz(unit) : 1)
  const display_sigma = $derived(sigma * display_factor)
  // a curve's frequencies or energies as drawn
  const display_x = (dos: DosData): number[] =>
    dos.type === `phonon` ? convert_frequencies(dos.frequencies, unit) : dos.energies
  // A slider drag needs two endpoints, not a flattened or unit-converted copy of every grid.
  const dos_extent = $derived.by(() => {
    const extent = empty_extent()
    for (const dos of Object.values(doses))
      accumulate_extent(extent, dos.type === `phonon` ? dos.frequencies : dos.energies)
    return extent
  })
  // The smoothing width (display unit): sigma, or if wider DISPLAY_BROADENING of the frequency
  // span drawn, a caller's axis range (BandsAndDos's shared energy axis) where it sets one,
  // else all curves' extent, so curves in one plot share one width
  const display_span = $derived.by(() => {
    const extent = { ...dos_extent }
    for (const curve of Object.values(a2f)) accumulate_extent(extent, curve.frequencies)
    const [range_lo, range_hi] = (is_horizontal ? y_axis : x_axis).range ?? []
    const lo = is_finite_number(range_lo) ? range_lo : (extent.min ?? NaN) * display_factor
    const hi = is_finite_number(range_hi) ? range_hi : (extent.max ?? NaN) * display_factor
    return Number.isFinite(hi - lo) ? Math.abs(hi - lo) : 0
  })
  const smooth_width = $derived(
    Math.max(display_sigma, helpers.DISPLAY_BROADENING * display_span),
  )
  const effective_fermi_level = $derived(fermi_level ?? helpers.extract_efermi(doses))
  const fermi_color = `var(--dos-fermi-line-color, light-dark(#e74c3c, #ff6b6b))`

  let has_spin_polarized = $derived(
    Object.values(doses).some(
      (dos) => dos.type === `electronic` && dos.spin_down_densities?.length,
    ),
  )
  // A null spin_mode auto-detects: mirror when spin data exists
  let effective_spin_mode = $derived<SpinMode>(
    spin_mode ?? (has_spin_polarized ? `mirror` : null),
  )

  type Curve = { x: number[]; y: number[] }
  const orient = ({ x, y }: Curve) => (is_horizontal ? { x: y, y: x } : { x, y })

  let { series_data, stacked_areas } = $derived.by(
    (): { series_data: DataSeries[]; stacked_areas: StackedAreaData[] } => {
      const areas: StackedAreaData[] = []
      // The drawn curves in legend order. Stacking moves each onto the grid its spin's curves
      // share and adds those before it, hence two passes: collect, then stack and emit.
      const curves: (Curve & {
        channel: `up` | `down` | `a2f`
        raw?: Curve
        lower?: number[] // the stack below, when stacked
        color: string
        label: string
        id: string
        dash?: string
      })[] = []

      const dos_entries = Object.entries(doses)
      for (const [dos_idx, [label, dos]] of dos_entries.entries()) {
        const color = plot_color(dos_idx)
        const grid = display_x(dos)
        const { x, smooth } = helpers.display_smoother(grid, smooth_width)
        const series_label = label || `DOS ${dos_idx + 1}`
        const raw_down =
          dos.type === `electronic` && dos.spin_down_densities?.length === dos.densities.length
            ? dos.spin_down_densities
            : null

        // Per display unit (a phonon DOS is stored per THz), then smoothed.
        const channels: { spin: `up` | `down`; raw: number[]; smoothed: number[] }[] = []
        const add = (spin: `up` | `down`, densities: number[]) => {
          const raw =
            display_factor === 1 ? densities : densities.map((value) => value / display_factor)
          channels.push({ spin, raw, smoothed: smooth(raw) })
        }
        if (effective_spin_mode !== `down_only`) add(`up`, dos.densities)
        if (raw_down && effective_spin_mode && effective_spin_mode !== `up_only`)
          add(`down`, raw_down)

        // One scale for both spins and their raw overlays preserves peak height ratios.
        const divisor = helpers.density_divisor(
          channels.map(({ smoothed }) => smoothed),
          x,
          normalize,
        )
        for (const { spin, raw, smoothed } of channels) {
          const down = spin === `down`
          const sign = down && effective_spin_mode === `mirror` ? -1 : 1
          const scale = (values: number[]) =>
            sign === 1 && divisor === 1
              ? values
              : values.map((value) => (sign * value) / divisor)
          curves.push({
            channel: spin,
            x,
            y: scale(smoothed),
            raw: show_raw ? { x: grid, y: scale(raw) } : undefined,
            color,
            dash: down && effective_spin_mode === `overlay` ? `4,2` : undefined,
            id: JSON.stringify([label, spin]),
            label: `${series_label}${down ? ` (↓)` : raw_down && effective_spin_mode ? ` (↑)` : ``}`,
          })
        }
      }
      if (stack) {
        // One stack per spin, so spin-down never stacks on top of spin-up. DOS on different
        // grids (two calculations, or projections of each) are summed on the union of them.
        for (const spin of [`up`, `down`] as const) {
          const members = curves.filter((curve) => curve.channel === spin)
          const { x, cumulative } = helpers.stack_curves(members)
          // Display smoothing can bin the data onto a coarser grid.
          const raw =
            show_raw &&
            members.length > 1 &&
            helpers.stack_curves(members.flatMap((curve) => curve.raw ?? []))
          for (const [idx, curve] of members.entries()) {
            curve.x = x
            curve.y = cumulative[idx]
            if (raw) curve.raw = { x: raw.x, y: raw.cumulative[idx] }
            curve.lower = cumulative[idx - 1] ?? x.map(() => 0)
          }
        }
      }
      for (const [idx, [label, dos]] of Object.entries(a2f).entries()) {
        const grid = display_x(dos)
        const { x, smooth } = helpers.display_smoother(grid, smooth_width)
        curves.push({
          channel: `a2f`,
          x,
          y: smooth(dos.densities),
          raw: show_raw ? { x: grid, y: dos.densities } : undefined,
          color: plot_color(dos_entries.length + idx),
          dash: `5,3`,
          id: JSON.stringify([label, `a2f`]),
          label: label || `α²F ${idx + 1}`,
        })
      }
      const all_series = curves.map((curve) => {
        const { id, label, channel, lower, raw, color, dash } = curve
        if (lower)
          areas.push({
            x_values: curve.x,
            upper_densities: curve.y,
            lower_densities: lower,
            color,
          })
        // A shared legend entry hides both lines. Only smoothed samples need hover targets.
        const series: DataSeries = {
          id,
          label,
          ...orient(curve),
          ...(channel === `a2f` && (is_horizontal ? { x_axis: `x2` } : { y_axis: `y2` })),
          markers: `line`,
          line_style: { color, width: 1.5, dash },
        }
        if (channel !== `a2f`) series.point_style = { fill: lower ? color : undefined }
        if (raw) {
          const tint = `color-mix(in srgb, ${color} 45%, transparent)`
          const line_breaks: number[] = []
          let gap = false
          for (let idx = 0; idx < raw.x.length; idx++) {
            const valid = Number.isFinite(raw.x[idx]) && Number.isFinite(raw.y[idx])
            if (valid && gap) line_breaks.push(idx)
            gap = !valid
          }
          series.line_underlays = [
            {
              ...orient(raw),
              line_breaks,
              line_style: { color: tint, width: 1, dash, curve: `linear` },
            },
          ]
        }
        return series
      })
      return { series_data: all_series, stacked_areas: areas }
    },
  )

  // Density decides, not the grid: phonopy grids start a few tenths of a THz below 0 at zero
  // density, while density below -ACOUSTIC_FREQ_THRESHOLD is a real imaginary mode that is
  // never clamped away as noise
  let clamp_to_zero = $derived(
    is_phonon &&
      (dos_extent.min ?? 0) < 0 &&
      helpers.dos_imaginary_frequencies(Object.values(doses)).length === 0,
  )

  let has_mirrored_spin = $derived(effective_spin_mode === `mirror` && has_spin_polarized)

  // Density axes (α²F's too) start at 0 unless mirror mode needs negative values; the frequency
  // axis clamps to 0 only when negative phonon frequencies are noise. Folds over each series
  // without concatenating: this re-runs per sigma tick on grids of up to 1e7 points.
  const compute_range = (
    axis: `x` | `y`,
    is_density_axis: boolean,
    secondary = false,
  ): Vec2 | undefined => {
    const acc = empty_extent()
    for (const srs of series_data) {
      const on_secondary = srs.x_axis === `x2` || srs.y_axis === `y2`
      if (is_density_axis && on_secondary !== secondary) continue
      // Only a drawable pair can expand either axis.
      for (const layer of [srs, ...(srs.line_underlays ?? [])])
        accumulate_extent(acc, layer[axis], layer[axis === `x` ? `y` : `x`])
    }
    if (acc.min === undefined || acc.max === undefined) return undefined
    const from_zero = is_density_axis ? !has_mirrored_spin : clamp_to_zero
    return [from_zero ? 0 : acc.min, acc.max]
  }
  const data_density_extent = $derived(compute_range(is_horizontal ? `x` : `y`, true))
  const data_a2f_extent = $derived(compute_range(is_horizontal ? `x` : `y`, true, true))
  // push the read-only outputs to the bindable props
  $effect(() => {
    density_extent = data_density_extent
    a2f_extent = data_a2f_extent
  })
  const density_axis_range = $derived(density_range ?? data_density_extent)
  const frequency_range = $derived(compute_range(is_horizontal ? `y` : `x`, false))
  const a2f_axis = $derived<AxisConfig>({
    label: `α²F(ω)`,
    format: `.2f`,
    range: a2f_range ?? data_a2f_extent,
    // few ticks along a narrow DOS column beside the bands, as its density axis has
    ...(is_horizontal && { ticks: 2 }),
  })

  let value_label = $derived(spectral_value_label(is_phonon, axis_unit))
  let density_label = $derived(
    dos_density_label(is_phonon, is_horizontal, normalize, is_phonon ? null : energy_unit),
  )

  const internal_x_axis = $derived<AxisConfig>({
    label: is_horizontal ? density_label : value_label,
    format: `.2f`,
    range: is_horizontal ? density_axis_range : frequency_range,
    ...(is_horizontal && { ticks: 4 }),
    integer: false, // frequencies and densities are continuous, like the bands beside them
    ...x_axis,
  })
  const internal_y_axis = $derived<AxisConfig>({
    label: is_horizontal ? value_label : density_label,
    format: `.2f`,
    range: is_horizontal ? frequency_range : density_axis_range,
    integer: false,
    ...y_axis,
  })

  // α²F's own axis on the density side, writable deriveds since ScatterPlot binds its axes
  let internal_x2_axis = $derived({
    ...(has_a2f && is_horizontal && a2f_axis),
    ...rest.x2_axis,
  })
  let internal_y2_axis = $derived({
    ...(has_a2f && !is_horizontal && a2f_axis),
    ...rest.y2_axis,
  })

  // A point's tooltip lines, the y-axis quantity first, named by the axes it is plotted on (an
  // α²F curve by its own) or by their defaults where a label is blanked
  const tooltip_lines = (point: Omit<ScatterHandlerProps, `shared`>) =>
    helpers.format_dos_tooltip({
      x_formatted: point.x_formatted,
      y_formatted: point.y_formatted,
      label: point.label ?? null,
      is_horizontal,
      is_phonon,
      units: axis_unit,
      normalize,
      x_axis_label: point.x_axis.label ?? ``,
      y_axis_label: point.y_axis.label ?? ``,
      num_series: Object.keys(doses).length,
    })

  // sigma slider range unless given: 0 to 5% of the frequency/energy span
  let effective_sigma_range = $derived.by((): Vec2 => {
    if (sigma_range) return sigma_range
    const { min, max } = dos_extent
    if (min === undefined || max === undefined) return [0, 1]
    return [0, Math.max(0.1, (max - min) * 0.05)]
  })

  let safe_sigma_range = $derived(helpers.validate_sigma_range(effective_sigma_range))

  function build_stacked_area_path(
    area: StackedAreaData,
    x_scale_fn: (val: number) => number,
    y_scale_fn: (val: number) => number,
  ): string {
    if (area.x_values.length < 2) return ``
    // vertical: x = frequency, y = density; horizontal: the other way round
    const edge = (densities: number[]): string[] =>
      area.x_values.map((freq, idx) => {
        const [coord_x, coord_y] = is_horizontal
          ? [densities[idx], freq]
          : [freq, densities[idx]]
        return `${x_scale_fn(coord_x).toFixed(2)},${y_scale_fn(coord_y).toFixed(2)}`
      })
    return helpers.closed_edge_path(edge(area.upper_densities), edge(area.lower_densities))
  }

  const spin_display_settings = track_settings(() => ({ spin_mode }), { spin_mode: `mirror` })
  const smearing_settings = track_settings(() => ({ sigma, show_raw }), {
    sigma: 0,
    show_raw: false,
  })
  const dos_settings = track_settings(
    () => ({
      ...(show_normalize_control ? { normalize } : {}),
      ...(show_units_control && is_phonon ? { units: unit } : {}),
    }),
    { normalize: null, units: `THz` },
  )
</script>

{#if series_data.length > 0}
  {#snippet dos_tooltip(props: ScatterHandlerProps)}
    {const tooltip_data = $derived(tooltip_lines(props))}
    <!-- several curves at the hovered energy; a lone one reads as when hovered alone -->
    {#if props.shared && props.shared.points.length > 1}
      <!-- the energy (frequency) line: named even where a linked panel blanks its axis label -->
      {const frequency = $derived(tooltip_data.lines[is_horizontal ? 0 : 1])}
      <SharedHoverTooltip
        {props}
        at={(point) =>
          `${is_horizontal ? point.y_formatted : point.x_formatted} ${frequency.unit ?? ``}`}
      >
        {#snippet header()}<TooltipValue {...frequency} />{/snippet}
        <!-- in the density's unit, also where its axis label is blanked -->
        {#snippet value(hit)}
          {const { value: density, unit } = $derived(
            tooltip_lines(hit).lines[is_horizontal ? 1 : 0],
          )}
          <TooltipValue value={density} {unit} />
        {/snippet}
      </SharedHoverTooltip>
    {:else}
      {#if tooltip_data.title}<strong>{@html sanitize_label(tooltip_data.title)}</strong><br
        />{/if}
      {#each tooltip_data.lines as line, line_idx (line_idx)}
        <TooltipValue {...line} />{#if line_idx < tooltip_data.lines.length - 1}<br />{/if}
      {/each}
    {/if}
  {/snippet}

  <ScatterPlot
    {...rest}
    tooltip={rest.tooltip ?? dos_tooltip}
    series={series_data}
    x_axis={internal_x_axis}
    y_axis={internal_y_axis}
    bind:x2_axis={internal_x2_axis}
    bind:y2_axis={internal_y2_axis}
    bind:view
    bind:display
    bind:resolved_padding
    hover_config={{
      threshold_px: 50,
      ...rest.hover_config,
      // a shared hover reads every curve at the hovered energy, whichever axis that is on:
      // the default with several curves under the tooltip above
      shared:
        (rest.hover_config?.shared ??
          (series_data.length > 1 && rest.tooltip === undefined)) &&
        (is_horizontal ? `y` : `x`),
    }}
    on_point_hover={(event) => {
      const hovered = is_horizontal ? event?.point?.y : event?.point?.x
      hovered_frequency = hovered == null ? null : hovered / display_factor
      rest.on_point_hover?.(event)
    }}
    bind:controls_open
  >
    {#snippet controls_extra()}
      {#if has_spin_polarized}
        <SettingsSection
          title="Spin Display"
          changed_keys={spin_display_settings.changed_keys}
          on_reset={() => (spin_mode = `mirror`)}
        >
          <div class="dos-spin-modes">
            {#each helpers.SPIN_MODES as mode (mode.value)}
              <button
                type="button"
                class={['spin-mode-btn', { active: spin_mode === mode.value }]}
                onclick={() => (spin_mode = mode.value)}
                aria-label={mode.title}
                aria-pressed={spin_mode === mode.value}
                {@attach attach_tooltip({ content: mode.title })}
              >
                {mode.label}
              </button>
            {/each}
          </div>
        </SettingsSection>
      {/if}

      <SettingsSection
        title="Smearing"
        changed_keys={smearing_settings.changed_keys}
        on_reset={() => ({ sigma, show_raw } = smearing_settings.snapshot())}
        layout="flow"
      >
        <label>
          <span title="Gaussian smearing width (σ)">σ</span>
          <span class="sigma-value">{format_num(display_sigma)}</span>
          <input
            id="dos-sigma"
            type="range"
            min={safe_sigma_range[0]}
            max={safe_sigma_range[1]}
            step={(safe_sigma_range[1] - safe_sigma_range[0]) / 100}
            bind:value={sigma}
          />
        </label>
        <label title="Draw the original samples as a faint line behind each smoothed curve">
          <input type="checkbox" name="show_raw" bind:checked={show_raw} />
          Show raw
        </label>
      </SettingsSection>

      {#if show_normalize_control || (show_units_control && is_phonon)}
        <SettingsSection
          title="DOS"
          class="ctrl-line"
          changed_keys={dos_settings.changed_keys}
          on_reset={() => {
            if (show_normalize_control) normalize = null
            if (show_units_control && is_phonon) units = `THz`
          }}
          layout="flow"
        >
          {#if show_normalize_control}
            <label>
              <span>Normalize</span>
              <select id="dos-normalize" bind:value={normalize}>
                {#each helpers.NORMALIZATION_MODES as mode (mode.value)}
                  <option value={mode.value}>{mode.label}</option>
                {/each}
              </select>
            </label>
          {/if}
          {#if show_units_control && is_phonon}
            <FrequencyUnitSelect id="dos-units" bind:units />
          {/if}
        </SettingsSection>
      {/if}
    {/snippet}

    {#snippet user_content(ctx)}
      {const { width, y_scale_fn, x_scale_fn, pad } = $derived(ctx)}
      <!-- Stacked area fills (rendered first so they appear behind lines) -->
      {#each stacked_areas as area, area_idx (area_idx)}
        <path
          d={build_stacked_area_path(area, x_scale_fn, y_scale_fn)}
          fill={area.color}
          fill-opacity="var(--dos-stacked-area-opacity, 0.3)"
          stroke="none"
        />
      {/each}

      <!-- Fermi level line for electronic DOS -->
      {const fermi_pos = $derived(
        effective_fermi_level !== undefined
          ? is_horizontal
            ? y_scale_fn(effective_fermi_level)
            : x_scale_fn(effective_fermi_level)
          : NaN,
      )}
      {#if Number.isFinite(fermi_pos)}
        <line
          class="fermi-level-line"
          {...plot_area_line(fermi_pos, is_horizontal, ctx)}
          stroke={fermi_color}
          stroke-width="var(--dos-fermi-line-width, 1.5)"
          stroke-dasharray="var(--dos-fermi-line-dash, 6,3)"
          opacity="var(--dos-fermi-line-opacity, 0.8)"
        />
        <!-- Fermi level label. Horizontal: in the right margin only when the caller padded
        for it, else inside the plot edge. Vertical: centred above the plot. -->
        {const label_fits_right = $derived(pad.r >= 20)}
        <text
          x={is_horizontal ? width - pad.r + (label_fits_right ? 4 : -4) : fermi_pos}
          y={is_horizontal ? fermi_pos : pad.t - 4}
          dy={is_horizontal ? `0.35em` : undefined}
          text-anchor={is_horizontal ? (label_fits_right ? `start` : `end`) : `middle`}
          font-size="10"
          fill={fermi_color}
          opacity="0.9"
        >
          E<tspan dy="2" font-size="8">F</tspan>
        </text>
      {/if}

      <!-- Reference frequency line -->
      {const ref_display = $derived((reference_frequency ?? NaN) * display_factor)}
      {const ref_pos = $derived(
        is_horizontal ? y_scale_fn(ref_display) : x_scale_fn(ref_display),
      )}
      {#if Number.isFinite(ref_pos)}
        <line
          {...plot_area_line(ref_pos, is_horizontal, ctx)}
          stroke="var(--dos-reference-line-color, light-dark(#d48860, #c47850))"
          stroke-width="var(--dos-reference-line-width, 1)"
          stroke-dasharray="var(--dos-reference-line-dash, 4,3)"
          opacity="var(--dos-reference-line-opacity, 0.5)"
        />
      {/if}
    {/snippet}
  </ScatterPlot>
{:else}
  <EmptyState message="No valid DOS data to display" />
{/if}

<style>
  .dos-spin-modes {
    display: flex;
    gap: 2px;
    flex-wrap: wrap;
  }
  .spin-mode-btn {
    padding: 4px 8px;
    border: 1px solid var(--border-color, light-dark(#d1d5db, #4b5563));
    background: var(--btn-bg, light-dark(#f3f4f6, #374151));
    border-radius: var(--border-radius, 3pt);
    cursor: pointer;
    font-size: 1em;
    transition: all 0.15s ease;
    min-width: 2em;
  }
  .spin-mode-btn:hover {
    background: var(--btn-bg-hover, light-dark(#e5e7eb, #4b5563));
  }
  .spin-mode-btn.active {
    background: var(--btn-bg-active, light-dark(#dbeafe, #1e40af));
    border-color: var(--btn-border-active, light-dark(#3b82f6, #60a5fa));
    color: var(--btn-color-active, light-dark(#1d4ed8, #93c5fd));
  }
  .sigma-value {
    font-family: var(--font-mono);
    font-size: 0.9em;
    text-align: right;
  }
</style>
