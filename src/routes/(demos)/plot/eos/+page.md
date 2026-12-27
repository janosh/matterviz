# Equation of State

`fit_eos(volumes, energies, kind)` fits the four parameters $E_0$, $V_0$, $B_0$, $B_0'$ of a Birch–Murnaghan, Murnaghan or Vinet equation of state to an energy–volume scan (Levenberg–Marquardt, seeded from a parabola through the data). `EosPlot` does the fit and draws the data points and fitted curve(s) in one go; hover a curve for its fitted parameters with their one-sigma standard errors. Each `EosFit` also carries `b0_gpa` and `std_errors` (from the covariance s²·(JᵀJ)⁻¹ at the optimum, as scipy's `curve_fit` reports it; `null` for a 4-point scan, which leaves no residual to estimate the noise from). The forms and their parameterization are identical to `pymatgen.analysis.eos`, so fits agree with pymatgen to better than 1e-7 (relative) in E<sub>0</sub>/V<sub>0</sub> and 1e-5 in B<sub>0</sub>/B<sub>0</sub>'.

<div class="bleed-1400 demo-pairs" style="--pair-rows: 4">
<section>

## Fitting a Scan

A simulated 9-point scan of fcc Cu (±12 % around equilibrium, ~1 meV noise). Toggle the forms with the buttons: near V<sub>0</sub> all three agree to second order, so the fitted parameters barely move, while the curves separate visibly once extrapolated:

```svelte example
<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import { EOS_KIND_LABELS, EOS_KINDS, EosPlot } from 'matterviz'
  import { toggle_item } from 'matterviz/utils'
  import type { EosFit, EosKind } from 'matterviz'

  const volumes = [10.384, 10.738, 11.092, 11.446, 11.8, 12.154, 12.508, 12.862, 13.216]
  const energies = [
    -3.60480992, -3.65001692, -3.67844077, -3.69497369, -3.70053567, -3.69525616, -3.68211321,
    -3.66370053, -3.64106684,
  ]

  let kinds = $state<EosKind[]>([`birch_murnaghan`])
  let fits = $state<EosFit[]>([])
</script>

<div style="display: flex; gap: 1ex; margin-bottom: 1ex">
  {#each EOS_KINDS as kind (kind)}
    <button
      class={{ active: kinds.includes(kind) }}
      onclick={() => (kinds = toggle_item(kinds, kind))}>
      {EOS_KIND_LABELS[kind]}
    </button>
  {/each}
</div>

<EosPlot {volumes} {energies} {kinds} bind:fits />

{#if fits.length > 0}
  <p style="text-align: center">
    {fits
      .map((fit) => `${EOS_KIND_LABELS[fit.kind]}: V₀ = ${format_num(fit.v0, `.3f`)} Å³`)
      .join(` · `)}
  </p>
{/if}

<style>
  button.active {
    background: var(--accent-color, #4e79a7);
    color: var(--accent-text-color);
  }
</style>
```

</section>
<section>

## Sparse or Noisy Data

`fit_eos` needs at least four volumes that bracket the energy minimum (a scan entirely on one side of V<sub>0</sub> is refused, as in pymatgen); the ASE equation-of-state tutorial's five-point fcc Ag scan is enough. Its two central points share the lowest energy (to the 10 meV the tutorial quotes), so the minimum is located only by the curvature of their neighbours. Beyond the fit itself, `eos_pressure(kind, fit, volume)` gives P(V) = −dE/dV in eV/Å³ (× `EV_PER_A3_TO_GPA` for GPa):

```svelte example
<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import { EosPlot, eos_pressure } from 'matterviz'
  import { EV_PER_A3_TO_GPA } from 'matterviz/constants'
  import type { EosFit } from 'matterviz'

  const volumes = [13.72, 14.83, 16.0, 17.23, 18.52]
  const energies = [-56.29, -56.41, -56.46, -56.46, -56.42]
  let fits = $state<EosFit[]>([])
  const pressures = $derived(
    fits.length > 0
      ? volumes.map((vol) => eos_pressure(fits[0].kind, fits[0], vol) * EV_PER_A3_TO_GPA)
      : [],
  )
</script>

<EosPlot {volumes} {energies} bind:fits data_label="fcc Ag (ASE tutorial)" />

{#if pressures.length > 0}
  <table style="margin: 1em auto">
    <thead>
      <tr>
        <th>V (Å³)</th>
        <th>E (eV)</th>
        <th>P (GPa)</th>
      </tr>
    </thead>
    <tbody>
      {#each volumes as vol, idx (vol)}
        <tr>
          <td>{format_num(vol, `.2f`)}</td>
          <td>{format_num(energies[idx], `.2f`)}</td>
          <td>{format_num(pressures[idx], `.1f`)}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}
```

</section>
</div>
