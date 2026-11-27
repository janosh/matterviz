<script lang="ts">
  // Frequency-unit selector shared by the Bands, Dos and IrRamanSpectrum control panes. The
  // bound `units` may arrive in a spelling found in the wild (`cm-1`, `cm⁻¹`); the select
  // shows the canonical unit and writes the canonical spelling back.
  import type { FrequencyUnit } from './frequency-units.ts'
  import {
    FREQUENCY_UNITS,
    frequency_unit_text,
    canonical_frequency_unit,
  } from './frequency-units.ts'

  let { units = $bindable(), id: identifier }: { units: FrequencyUnit; id: string } = $props()
  const unit = $derived(canonical_frequency_unit(units))
</script>

<label>
  <span>Frequency</span>
  <select
    id={identifier}
    value={unit}
    onchange={(event) => (units = canonical_frequency_unit(event.currentTarget.value))}
  >
    {#each FREQUENCY_UNITS as option (option)}
      <option value={option}>{frequency_unit_text(option)}</option>
    {/each}
  </select>
</label>
