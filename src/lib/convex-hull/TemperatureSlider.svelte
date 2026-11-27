<script lang="ts">
  import type { HTMLAttributes } from 'svelte/elements'
  import { get_valid_temperature } from './helpers.ts'
  import VerticalSlider from './VerticalSlider.svelte'

  let {
    available_temperatures,
    interpolate_temperature = true,
    temperature = $bindable(),
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    available_temperatures: number[]
    interpolate_temperature?: boolean
    temperature: number
  } = $props()

  const min_temp = $derived(available_temperatures[0])
  const max_temp = $derived(available_temperatures[available_temperatures.length - 1])
  const slider_value = $derived(
    interpolate_temperature
      ? temperature
      : Math.max(0, available_temperatures.indexOf(temperature)),
  )
  const from_slider = (value: number) =>
    interpolate_temperature ? value : available_temperatures[value]

  // Typed values clamp to the range, or snap to the nearest tabulated T without interpolation
  function set_closest_temp(value: number): void {
    if (!Number.isFinite(value)) return
    temperature = get_valid_temperature(value, available_temperatures, interpolate_temperature)
  }
</script>

<VerticalSlider
  {...rest}
  class={[`temperature-slider`, rest.class]}
  bind:value={() => slider_value, (value) => (temperature = from_slider(value))}
  min={interpolate_temperature ? min_temp : 0}
  max={interpolate_temperature ? max_temp : available_temperatures.length - 1}
  aria_label="Temperature (Kelvin)"
  tooltip_content="Temperature for G(T) free energies"
>
  {#snippet header(value)}
    <input
      type="number"
      value={from_slider(value)}
      min={min_temp}
      max={max_temp}
      onchange={(evt) => {
        set_closest_temp(evt.currentTarget.valueAsNumber)
        // Svelte skips rewriting an unchanged value: re-sync rejected or clamped-to-same text
        evt.currentTarget.value = String(from_slider(slider_value))
      }}
      aria-label="Temperature (Kelvin)"
    />
    <span>K</span>
  {/snippet}
  {#snippet range_label()}
    {min_temp}–{max_temp} K
  {/snippet}
</VerticalSlider>
