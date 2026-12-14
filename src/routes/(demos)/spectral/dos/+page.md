# Density of States (DOS)

The `Dos` component visualizes electronic and phonon density of states from canonical data keyed by series label.

## Basic Usage

Pass a record to `doses`. Each entry declares `type: "phonon"` with `frequencies` in THz, or `type: "electronic"` with `energies` and their `energy_unit` (`"eV"`, `"Ry"`, `"Ha"`, or `null` when the source names none, e.g. a DOS from a BXSF/FRMSF band grid; axis labels then say the unit is unknown), plus `densities`. `normalize_dos` converts pymatgen-style input to eV.

```svelte example
<script lang="ts">
  import { Dos } from 'matterviz'
  import { phonon_dos } from '#site/phonons/index.ts'
</script>

<Dos doses={{ '': phonon_dos['mp-2758-Sr4Se4-pbe'] }} />
```

## Electronic DOS with Spin Polarization

Convert pymatgen `CompleteDos` and `LobsterCompleteDos` objects with `normalize_dos` at the input boundary. Spin-polarized data (stored as `{1: [...], -1: [...]}`) is automatically extracted and drawn according to `spin_mode`: `mirror` (default, spin-down below zero), `overlay`, `up_only` or `down_only`. Use `shift_to_fermi()` to center energies at $E_F$ = 0:

```svelte example
<script lang="ts">
  import { Dos } from 'matterviz'
  import { shift_to_fermi, normalize_dos } from '#lib/spectral/helpers.ts'
  import { dos_spin_polarization } from '#site/electronic/dos/index.ts'

  const total_dos = normalize_dos(shift_to_fermi(dos_spin_polarization))
  if (!total_dos) throw new Error('Invalid DOS fixture')
</script>

{#if total_dos}<Dos doses={{ '': total_dos }} />{/if}
```

## Projected DOS (pDOS)

Extract atom-resolved or orbital-resolved projections from `CompleteDos` using `extract_pdos(raw, type)`:

```svelte example
<script lang="ts">
  import { Dos } from 'matterviz'
  import { shift_to_fermi, extract_pdos } from '#lib/spectral/helpers.ts'
  import { dos_spin_polarization } from '#site/electronic/dos/index.ts'

  let pdos_type = $state<'atom' | 'orbital'>('atom')
  const projected = $derived(extract_pdos(shift_to_fermi(dos_spin_polarization), pdos_type))
</script>

<label style="display: block; margin-bottom: 0.5em">
  Projection:
  <select bind:value={pdos_type}>
    <option value="atom">Atom-resolved (Ta, Zn, Co)</option>
    <option value="orbital">Orbital-resolved (s, p, d)</option>
  </select>
</label>

{#if projected}<Dos doses={projected} stack spin_mode="up_only" />{/if}
```

## Raw and smoothed DOS

Enable **Show raw** under **Smearing** or pass `show_raw` to compare sharp peaks with the smoothed curve. The faint line shows the original samples, even at `sigma={0}` when the viewer still smooths detail finer than 1/300 of the displayed span. Both lines share a legend entry and the smoothed curve’s normalization factor. Hover values follow the smoothed line.

```svelte example
<script lang="ts">
  import { Dos } from 'matterviz'
  import { phonon_dos } from '#site/phonons/index.ts'
</script>

<Dos doses={{ 'Sr₄Se₄': phonon_dos['mp-2758-Sr4Se4-pbe'] }} sigma={0.03} show_raw />
```

## Stacking and Smearing

Use `stack` for filled areas, `sigma` for Gaussian smearing and `normalize` (`max`, `sum`, `integral`). Phonon DOS also accepts `units` (`THz`, `eV`, `meV`, `Ha`, `cm^-1`).

```svelte example
<script lang="ts">
  import { Dos } from 'matterviz'
  import { phonon_dos } from '#site/phonons/index.ts'

  const dos = phonon_dos['mp-2758-Sr4Se4-pbe']
  const doses = {
    'Mode A': { ...dos, densities: dos.densities.map((density) => density * 0.45) },
    'Mode B': { ...dos, densities: dos.densities.map((density) => density * 0.35) },
    'Mode C': { ...dos, densities: dos.densities.map((density) => density * 0.2) },
  }
</script>

<Dos {doses} normalize="max" sigma={0.03} stack />
```

## Thermal Properties

`thermal_properties(dos, temperatures, unit)` integrates the Bose–Einstein occupation over a phonon DOS to give the harmonic free energy F, internal energy U, entropy S and heat capacity $C_v$ (eV and eV/K per whatever the DOS integrates to, 3N modes per cell here). `PhononThermalPlot` draws them against temperature, in phonopy's kJ/mol and J/(K·mol) by default, with F and U on the left axis and S and $C_v$ on the right. For this simulated Sr<sub>4</sub>Se<sub>4</sub> DOS (2 atoms in the primitive cell) $C_v$ tends to the classical limit of 6 $k_B$ ≈ 49.9 J/(K·mol), reaching 49.5 by 500 K:

```svelte example
<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import { PhononThermalPlot, thermal_properties } from 'matterviz'
  import { phonon_dos } from '#site/phonons/index.ts'

  let energy_unit = $state<'kJ/mol' | 'eV'>(`kJ/mol`)
  const dos = phonon_dos['mp-2758-Sr4Se4-pbe']
  const temperatures = Array.from({ length: 81 }, (_, idx) => 10 * idx)
  const { zero_point_energy } = thermal_properties(dos, temperatures)
</script>

<label style="display: block; margin-bottom: 1ex">
  Units
  <select bind:value={energy_unit}>
    <option value="kJ/mol">kJ/mol, J/(K·mol)</option>
    <option value="eV">eV, meV/K</option>
  </select>
  · zero-point energy {format_num(zero_point_energy, `.4f`)} eV/cell
</label>

<PhononThermalPlot {dos} {temperatures} {energy_unit} />
```

## Interactive Explorer

Browse all available DOS files. Click to load, use controls to adjust visualization:

```svelte example
<script lang="ts">
  import { Dos, FilePicker } from 'matterviz'
  import { shift_to_fermi, normalize_dos, extract_pdos } from '#lib/spectral/helpers.ts'
  import { dos_spin_polarization, get_dos } from '#site/electronic/dos/index.ts'
  import { phonon_dos } from '#site/phonons/index.ts'
  import { url_selection } from '#site/state.svelte.ts'

  const files = [
    {
      name: 'mp-865805 (Ta-Zn-Co)',
      data: shift_to_fermi(dos_spin_polarization),
      category: 'Electronic',
    },
    {
      name: 'KF Lobster',
      data: get_dos('lobster'),
      category: 'Electronic',
    },
    ...Object.entries(phonon_dos).map(([key, data]) => ({
      name: key.replace('mp-', '').replace(/-/g, ' '),
      data,
      category: 'Phonon',
    })),
  ]

  const file_names = files.map(({ name }) => name)
  const active = url_selection(`file`, file_names)
  let pdos_type = $state<'atom' | 'orbital' | null>(null)

  const active_file = $derived(files.find((file) => file.name === active.value))
  const current_dos = $derived(active_file?.data)
  const doses = $derived.by(() => {
    if (pdos_type) {
      const projected = extract_pdos(current_dos, pdos_type)
      if (!projected) throw new Error(`No ${pdos_type} projected DOS in ${active.value}`)
      return projected
    }
    const total = normalize_dos(current_dos)
    if (!total) throw new Error(`Invalid DOS in ${active.value}`)
    return { '': total }
  })
  const is_electronic = $derived(active_file?.category === 'Electronic')
</script>

<div
  style="display: flex; gap: 1em; margin-bottom: 0.5em; align-items: center; flex-wrap: wrap"
>
  <FilePicker
    files={files.map((file) => ({
      name: file.name,
      category: file.category,
    }))}
    active_files={[active.value]}
    show_category_filters
    on_click={(file) => ([active.value, pdos_type] = [file.name, null])}
  />
  {#if is_electronic}
    <select bind:value={pdos_type} style="padding: 4px">
      <option value={null}>Total DOS</option>
      <option value="atom">Atom pDOS</option>
      <option value="orbital">Orbital pDOS</option>
    </select>
  {/if}
</div>

<Dos
  {doses}
  stack={pdos_type !== null}
  show_normalize_control
  show_units_control={!is_electronic}
/>
```
