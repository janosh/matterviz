<script lang="ts">
  import NumberRangeInput from 'svelte-widgets/NumberRangeInput.svelte'
  import SettingsSection from 'svelte-widgets/SettingsSection.svelte'
  import { series_text } from '#lib/plot/core/data-transform.ts'
  import { enum_options } from '#lib/plot/core/components/PlotControls.svelte'
  import ColorInput from 'svelte-widgets/ColorInput.svelte'
  import { css_color_to_hex } from '#lib/colors/index.ts'
  import { track_settings } from '#lib/controls.ts'
  import type { BarStyle, HistogramSeries, PlotConfig } from '#lib/plot/index.ts'
  import { PlotControls } from '#lib/plot/index.ts'
  import type { PlotControlsProps } from '#lib/plot/core/types.ts'
  import {
    type HistogramBins,
    type HistogramNormalize,
    snap_bin_count,
    uses_bar_color,
  } from '#lib/plot/histogram/histogram.ts'
  import { legend_mode_to_prop } from '#lib/plot/core/utils/series-visibility.ts'
  import { DEFAULTS, SETTINGS_CONFIG } from '#lib/settings.ts'
  import { type Snippet, untrack } from 'svelte'

  let {
    series = [],
    bins = $bindable(),
    bin_count = 1,
    bin_choices = null,
    normalize = $bindable(DEFAULTS.histogram.normalize),
    mode = $bindable(DEFAULTS.histogram.mode),
    bar = $bindable({}),
    // explicit type arg keeps `undefined` (auto) in the prop type
    show_legend = $bindable<boolean | undefined>(),
    resolved_show_legend = false,
    selected_series_idx = $bindable(0),
    x_axis = $bindable({}),
    x2_axis = $bindable({}),
    y_axis = $bindable({}),
    y2_axis = $bindable({}),
    display = $bindable({}),
    controls_open = $bindable(false),
    children,
    ...rest
  }: Omit<PlotControlsProps, `children` | `post_children`> & {
    series?: readonly HistogramSeries[]
    // undefined/null = NumPy's 'auto' count; Histogram resolves `bins` into `bin_count`.
    // Moving the slider replaces explicit edges by a count
    bins?: HistogramBins | null
    bin_count?: number
    // The counts pre-binned series coarsen to exactly; the slider steps between them
    bin_choices?: readonly number[] | null
    normalize?: HistogramNormalize
    mode?: `single` | `overlay`
    bar?: BarStyle
    // undefined = auto (same contract as Histogram / resolve_legend_visibility)
    show_legend?: boolean | undefined
    resolved_show_legend?: boolean
    // Index in the original series array, independent of its label or visibility.
    selected_series_idx?: number
    children?: Snippet<[Required<PlotConfig>]>
  } = $props()

  let has_visible_series = $derived(series.some((srs) => srs.visible ?? true))
  const resolved_bar = $derived({ ...DEFAULTS.histogram.bar, ...bar })
  const set_bar = (key: keyof typeof DEFAULTS.histogram.bar) => (value: string | number) =>
    (bar = { ...bar, [key]: value })

  const histogram_settings = track_settings(
    () => ({ bins: bins ?? undefined, normalize, mode, show_legend }),
    {
      // the bins the plot was made with (a pre-binned widget's count, not all its fine bins)
      bins: untrack(() => bins) ?? undefined,
      normalize: DEFAULTS.histogram.normalize,
      mode: DEFAULTS.histogram.mode,
      show_legend: legend_mode_to_prop(DEFAULTS.histogram.show_legend),
    },
  )
  const bar_style_settings = track_settings(() => resolved_bar, DEFAULTS.histogram.bar)
</script>

<PlotControls
  bind:controls_open
  bind:display
  bind:x_axis
  bind:x2_axis
  bind:y_axis
  bind:y2_axis
  {...rest}
>
  {@render children?.({ x_axis, x2_axis, y_axis, y2_axis, display })}
  <SettingsSection
    title="Histogram"
    changed_keys={histogram_settings.changed_keys}
    on_reset={() => ({ bins, normalize, mode, show_legend } = histogram_settings.snapshot())}
    layout="flow"
  >
    <!-- pre-binned counts span decades (1 to ~10^4), so their slider is logarithmic and the
    number box commits whole entries, which snap to the nearest allowed count -->
    <NumberRangeInput
      min={1}
      max={bin_choices?.at(-1) ?? Math.max(100, bin_count)}
      step={bin_choices ? `any` : 1}
      scale={bin_choices ? `log` : `linear`}
      commit={bin_choices ? `change` : `input`}
      bind:value={
        () => bin_count,
        (value) => (bins = bin_choices ? snap_bin_count(value, bin_count, bin_choices) : value)
      }
    >
      Bins
    </NumberRangeInput>
    <div class="ctrl-line">
      <label>
        <span>Normalize</span>
        <select bind:value={normalize}>
          {@render enum_options(SETTINGS_CONFIG.histogram.normalize)}
        </select>
      </label>
      {#if series.length > 1}
        <label>
          <span>Mode</span>
          <select bind:value={mode}>
            {@render enum_options(SETTINGS_CONFIG.histogram.mode)}
          </select>
        </label>
        {#if mode === `single`}
          <label style="flex-basis: 100%">
            <span>Series</span>
            <select bind:value={selected_series_idx} disabled={!has_visible_series}>
              {#if !has_visible_series}<option value={-1}>No visible series</option>{/if}
              {#each series as { label, visible = true }, series_idx (series_idx)}
                {#if visible}
                  <option value={series_idx}>{series_text(label, series_idx)}</option>
                {/if}
              {/each}
            </select>
          </label>
        {/if}
      {/if}
      <label>
        <input
          type="checkbox"
          checked={show_legend ?? resolved_show_legend}
          onchange={(event) => (show_legend = event.currentTarget.checked)}
        />
        Show legend
      </label>
    </div>
  </SettingsSection>

  <SettingsSection
    title="Bar style"
    changed_keys={bar_style_settings.changed_keys}
    on_reset={() => (bar = bar_style_settings.snapshot())}
    layout="flow"
  >
    {#each [[`color`, `opacity`], [`stroke_color`, `stroke_opacity`]] as const as [color_key, opacity_key] (color_key)}
      {const stroke = $derived(color_key === `stroke_color`)}
      {const color_label = $derived(stroke ? `Stroke color` : `Fill color`)}
      {#if stroke}
        <NumberRangeInput
          min={0}
          max={5}
          step={0.1}
          bind:value={() => resolved_bar.stroke_width, set_bar(`stroke_width`)}
        >
          Stroke width
        </NumberRangeInput>
      {/if}
      <div class="style-row">
        {#if stroke || uses_bar_color(series)}
          <ColorInput
            label={stroke ? `Color` : `Fill`}
            value={css_color_to_hex(
              resolved_bar[color_key],
              DEFAULTS.histogram.bar[color_key],
            )}
            labels={{ picker: color_label, hex: `${color_label} hex` }}
            on_commit={set_bar(color_key)}
          />
        {/if}
        <NumberRangeInput
          min={0}
          max={1}
          step={0.05}
          bind:value={() => resolved_bar[opacity_key], set_bar(opacity_key)}
        >
          {stroke ? `Stroke opacity` : `Opacity`}
        </NumberRangeInput>
      </div>
    {/each}
  </SettingsSection>
</PlotControls>
