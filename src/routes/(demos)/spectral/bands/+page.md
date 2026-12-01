# Band Structures

`Bands` accepts a record of canonical band structures keyed by material label. Each dataset declares `type: "phonon" | "electronic"`; phonon frequencies are in THz and electronic energies in eV. Convert raw pymatgen data once with `normalize_band_structure(raw)` before passing it to a renderer.

## Phonon Bands with Custom Styling

The symmetry-point labels on the x axis are clickable: each opens a small Brillouin zone marking that point on the k-path. The zone comes from the reciprocal lattice the band data carries (pymatgen's `lattice_rec`, phonopy's `recip_lattice`); pass a `structure` to build it from a crystal's lattice instead.

```svelte example
<script lang="ts">
  import { Bands } from 'matterviz'
  import { phonon_bands } from '#site/phonons/index.ts'

  const band_structs = { '': phonon_bands['mp-2758-Sr4Se4-pbe'] }

  const line_kwargs = {
    acoustic: { color: '#e74c3c', width: 2 },
    optical: { color: '#3498db', width: 1.5 },
  }
</script>

<Bands {band_structs} {line_kwargs} />
```

## Electronic Band Structures

The `normalize_band_structure` adapter converts pymatgen `BandStructureSymmLine` objects, including spin-keyed bands (`"1"` for spin-up, `"-1"` for spin-down), to canonical arrays. The demo fixtures below are converted when loaded. The Fermi level is drawn as a dashed line whenever the data carries `efermi` or the `fermi_level` prop is set:

```svelte example
<script lang="ts">
  import { Bands } from 'matterviz'
  import { electronic_bands } from '#site/electronic/bands/index.ts'
</script>

<Bands band_structs={{ '': electronic_bands.cao_2605 }} />
```

### Spin-Polarized Electronic Bands

Spin-polarized electronic band structures can be shown in `overlay`, `up_only`, or `down_only` mode:

```svelte example
<script lang="ts">
  import { Bands } from 'matterviz'
  import { electronic_bands } from '#site/electronic/bands/index.ts'
</script>

<Bands band_structs={{ '': electronic_bands.vbr2_971787 }} band_spin_mode="overlay" />
```

### Electronic Gap Annotation

For gapped electronic structures, `Bands` automatically annotates VBM/CBM and the gap (`E_g`). You can toggle this with `show_gap_annotation`:

```svelte example
<script lang="ts">
  import { Bands } from 'matterviz'
  import { electronic_bands } from '#site/electronic/bands/index.ts'
</script>

<Bands
  band_structs={{ '': electronic_bands.cao_2605 }}
  band_spin_mode="up_only"
  show_gap_annotation
/>
```

## Comparing Multiple Band Structures

```svelte example
<script lang="ts">
  import { Bands } from 'matterviz'
  import { phonon_bands } from '#site/phonons/index.ts'

  const band_struct = phonon_bands['mp-2758-Sr4Se4-pbe']

  // Create multiple versions with slight variations for demo
  const band_structs = {
    DFT: band_struct,
    'Model A': {
      ...band_struct,
      bands: band_struct.bands.map((band) => band.map((freq) => freq * 1.05)),
    },
    'Model B': {
      ...band_struct,
      bands: band_struct.bands.map((band) => band.map((freq) => freq * 0.95)),
    },
  }
</script>

<Bands {band_structs} show_controls controls_open />
```

### Measured Dispersions (Inelastic Neutron Scattering)

Pass `experimental` to overlay measured points `(q, ω, σ)` with error bars, e.g. phonon dispersions from inelastic neutron scattering. Their q-points are reduced coordinates in the reciprocal basis of `cell`: `'primitive'` (the band structure's own), `'conventional'` (the conventional cell found by a symmetry analysis of `structure`) or a transformation matrix. Each point is matched to the band path through the crystal's point group, so `[ξ, 0, 0]` data land on a path that runs Γ→X along `[0, ξ, 0]`. Set `symmetry: 'none'` to match each q-point only as given, without point-group images or q → −q, for magnons in magnetically ordered or non-reciprocal (Dzyaloshinskii–Moriya) systems where ω(q) ≠ ω(−q). Points that land nowhere on the path are dropped with a notice. The measured modes at one q-point match a model's bands there one-to-one, in frequency order, at least summed squared deviation. Each model's RMS deviation joins its legend label, the tooltip of a measured point lists every model's deviation and its RMS over that path stretch, and `experimental_mode="difference"` (or Measured under Path in the controls) plots ω<sub>model</sub> − ω<sub>exp</sub> around a zero line, the models' markers at one measured point side by side and the measured ±1σ as a shaded box around zero. `bind:experimental_deviations` hands out the per-stretch RMS for tables.

The "measured" points below are **synthetic**: PBE frequencies of SrSe along Γ→X and Γ→L with seeded Gaussian noise, written along `[ξ, 0, 0]` and `[ξ, ξ, −ξ]` of the conventional cubic cell in meV. They are not experimental data.

```svelte example
<script lang="ts">
  import { Bands } from 'matterviz'
  import type { ExperimentalDispersion, ModelDeviation } from 'matterviz'
  import { format_num } from 'svelte-widgets/format'
  import { phonon_method_label } from '#site/phonons/fixtures.ts'
  import { phonon_bands, phonon_data } from '#site/phonons/index.ts'

  const material = 'mp-2758-Sr4Se4'
  const band_structs = Object.fromEntries(
    ['pbe', 'chgnet-v0.3.0', 'm3gnet', 'mace-y7uhwpje'].map((method) => {
      const key = `${material}-${method}`
      return [phonon_method_label(material, key), phonon_bands[key]]
    }),
  )
  const pbe = phonon_bands[`${material}-pbe`]
  const structure = phonon_data[`${material}-pbe`].structure

  // SYNTHETIC "measurement": PBE + seeded noise (σ = 0.05 THz + 2 %), every 10th q-point
  let seed = 42
  const uniform = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  const gaussian = () =>
    Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform())
  const thz_to_mev = 4.135667696
  // conventional fcc cell in SC's primitive basis (a_conv = P·a): f_conv = P·f_prim
  const conv = [
    [-1, 1, 1],
    [1, -1, 1],
    [1, 1, -1],
  ]
  const to_conv = (frac: number[]) =>
    conv.map((row) => row.reduce((sum, val, idx) => sum + val * frac[idx], 0))
  const synthetic: ExperimentalDispersion = {
    label: 'Synthetic INS (PBE + noise)',
    qpoints: [],
    frequencies: [],
    uncertainties: [],
    unit: 'meV',
    cell: 'conventional',
  }
  for (const [start, end, rewrite] of [
    [0, 100, ([q_x, q_y, q_z]: number[]) => [q_y, q_x, q_z]], // Γ→X: [0, ξ, 0] as [ξ, 0, 0]
    [303, 403, ([q_x, q_y, q_z]: number[]) => [q_x, q_y, -q_z]], // Γ→L: [ξ, ξ, ξ] as [ξ, ξ, −ξ]
  ] as const) {
    for (let q_idx = start + 10; q_idx <= end; q_idx += 10) {
      const qpoint = rewrite(to_conv(pbe.qpoints[q_idx].frac_coords))
      for (const band of pbe.bands) {
        const sigma = 0.05 + 0.02 * band[q_idx]
        synthetic.qpoints.push(qpoint as [number, number, number])
        synthetic.frequencies.push((band[q_idx] + sigma * gaussian()) * thz_to_mev)
        synthetic.uncertainties?.push(sigma * thz_to_mev)
      }
    }
  }

  let experimental_deviations = $state<ModelDeviation[]>()
</script>

<Bands
  {band_structs}
  {structure}
  experimental={synthetic}
  bind:experimental_deviations
  units="meV"
  path_mode="intersection"
  show_controls
/>
{#if experimental_deviations}
  <table>
    <thead><tr><th>Model</th><th>Γ→X RMS</th><th>Γ→L RMS</th><th>All RMS</th></tr></thead>
    <tbody>
      {#each experimental_deviations as { label, segments, overall } (label)}
        <tr>
          <td>{label}</td>
          {#each [segments.GAMMA_X, segments.GAMMA_L, overall] as rms, idx (idx)}
            <td
              >{rms
                ? `${format_num(rms.rms * thz_to_mev, '.2f')} meV (${rms.count})`
                : '–'}</td
            >
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
{/if}
```

#### Non-Reciprocal Magnons (`symmetry: 'none'`)

A Dzyaloshinskii–Moriya interaction makes magnons non-reciprocal: for a field-polarized ferromagnetic chain, linear spin-wave theory gives `ω(q) = 2JS(1 − cos qa) + 2DS sin qa + gμ_B B`, so `ω(q) ≠ ω(−q)`. With `symmetry: 'none'` each point stays at its own q, and only the model with DMI fits. The default `'crystal'` would also land every point at −q, where the dispersion's own asymmetry of up to `4DS` reads as model error. The points are again **synthetic** (the DMI model plus seeded noise).

```svelte example
<script lang="ts">
  import { Bands } from 'matterviz'
  import type { BaseBandStructure, ExperimentalDispersion } from 'matterviz'

  // meV: J = 1, D/J = 0.2, S = 1, g = 2, B = 1 T
  const [exchange, spin, zeeman, sigma] = [1, 1, 0.1158, 0.05]
  const thz_to_mev = 4.135667696
  const omega = (xi: number, dmi: number) =>
    2 * exchange * spin * (1 - Math.cos(2 * Math.PI * xi)) +
    2 * dmi * spin * Math.sin(2 * Math.PI * xi) +
    zeeman
  // −X → Γ → X of a chain along x (a = 4 Å), Γ repeated at the joint of the two branches
  const n_steps = 50
  const path_xi = [-0.5, 0].flatMap((start) =>
    Array.from({ length: n_steps + 1 }, (_, idx) => start + idx / (2 * n_steps)),
  )
  const recip = (2 * Math.PI) / 4
  const spin_waves = (dmi: number): BaseBandStructure => ({
    type: 'phonon', // bosonic modes in THz, shown in meV
    qpoints: path_xi.map((xi) => ({
      label: xi === 0 ? 'Γ' : xi === -0.5 ? '−X' : xi === 0.5 ? 'X' : null,
      frac_coords: [xi, 0, 0],
    })),
    branches: [
      { start_index: 0, end_index: n_steps, name: '−X-Γ' },
      { start_index: n_steps + 1, end_index: 2 * n_steps + 1, name: 'Γ-X' },
    ],
    labels_dict: { '−X': [-0.5, 0, 0], Γ: [0, 0, 0], X: [0.5, 0, 0] },
    distance: path_xi.map((xi) => (xi + 0.5) * recip),
    nb_bands: 1,
    bands: [path_xi.map((xi) => omega(xi, dmi) / thz_to_mev)], // data unit: THz
    recip_lattice: [
      [recip, 0, 0],
      [0, recip, 0],
      [0, 0, recip],
    ],
  })
  const band_structs = {
    'With DMI (D/J = 0.2)': spin_waves(0.2),
    'Heisenberg (D = 0)': spin_waves(0),
  }

  // SYNTHETIC "measurement": the DMI model + seeded noise at ξ = −0.45 … 0.45
  let seed = 7
  const uniform = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  const gaussian = () =>
    Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform())
  const measured_xi = Array.from({ length: 19 }, (_, idx) => (idx - 9) / 20)
  const magnons: ExperimentalDispersion = {
    label: 'Synthetic INS',
    qpoints: measured_xi.map((xi) => [xi, 0, 0]),
    frequencies: measured_xi.map((xi) => omega(xi, 0.2) + sigma * gaussian()),
    uncertainties: measured_xi.map(() => sigma),
    unit: 'meV',
    symmetry: 'none',
  }
</script>

<Bands
  {band_structs}
  experimental={magnons}
  units="meV"
  y_axis={{ label: 'Magnon energy (meV)' }}
  show_controls
/>
```

### Path Alignment Modes (`strict`, `intersection`, `union`)

When comparing multiple structures, `path_mode="strict"` (the default) fails fast if symmetry-path segments do not match exactly.

```svelte example
<script lang="ts">
  import { Bands } from 'matterviz'
  import { phonon_bands } from '#site/phonons/index.ts'

  const canonical = phonon_bands['mp-2758-Sr4Se4-pbe']
  const alt_path = {
    ...canonical,
    qpoints: [
      { label: 'GAMMA', frac_coords: [0, 0, 0] },
      { label: null, frac_coords: [0.3, 0.3, 0] },
      { label: 'K', frac_coords: [0.5, 0.5, 0] },
    ],
    branches: [{ start_index: 0, end_index: 2, name: 'GAMMA-K' }],
    labels_dict: { GAMMA: [0, 0, 0], K: [0.5, 0.5, 0] },
    distance: [0, 1, 2],
    bands: canonical.bands.map((band) => [band[0], band[2], band.at(-1) ?? band[0]]),
  }
</script>

<Bands band_structs={{ canonical, alt_path }} path_mode="strict" show_controls controls_open />
```

Switch to `path_mode="intersection"` to compare only shared segments, or `path_mode="union"` to show all segments.

## Phonon Units and Highlight Regions

Use `units` to convert phonon frequencies on the y-axis, and `highlight_regions` to shade custom windows.

```svelte example
<script lang="ts">
  import { Bands } from 'matterviz'
  import { phonon_bands } from '#site/phonons/index.ts'
</script>

<Bands
  band_structs={{ '': phonon_bands['mp-2758-Sr4Se4-pbe'] }}
  units="cm^-1"
  highlight_regions={[
    { y_min: 40, y_max: 120, color: 'rgba(255, 193, 7, 0.35)', label: 'Target window' },
  ]}
  show_controls
  controls_open
/>
```

### Imaginary Mode Shading

For phonons with negative frequencies, `shade_imaginary_modes` shades the `y < 0` region by default. Disable it with `shade_imaginary_modes={false}` if you want a clean axis-only view.

## Fat Bands (Band-Resolved Quantities)

### Basic Fat Bands

Add `band_widths` to your band structure data - a 2D array matching the shape of `bands` where each value represents the ribbon width at that point:

```svelte example
<script lang="ts">
  import { Bands } from 'matterviz'
  import { phonon_bands } from '#site/phonons/index.ts'

  const base_bs = phonon_bands['mp-2758-Sr4Se4-pbe']

  // Simulate electron-phonon coupling: only certain bands couple strongly
  const coupled_bands = [1, 4, 7] // bands with significant coupling
  const band_widths = base_bs.bands.map((band, idx) =>
    band.map((_, q_idx) => {
      const pos = q_idx / band.length
      const envelope = Math.sin(pos * Math.PI) ** 0.5 // smooth peak at zone boundary
      return coupled_bands.includes(idx) ? envelope * (0.6 + 0.4 * Math.cos(idx)) : 0
    }),
  )

  const band_struct = { ...base_bs, band_widths }
</script>

<Bands band_structs={{ '': band_struct }} ribbon_config={{ opacity: 0.4, max_width: 8 }} />
```

### Custom Ribbon Styling

Customize the ribbon appearance with `ribbon_config`. You can set color, opacity, maximum width, and scale factor:

```svelte example
<script lang="ts">
  import { Bands } from 'matterviz'
  import { phonon_bands } from '#site/phonons/index.ts'

  const base_bs = phonon_bands['mp-2758-Sr4Se4-pbe']

  // Simulate d-orbital character: peaks at specific k-points for select bands
  const band_widths = base_bs.bands.map((band, idx) =>
    band.map((_, q_idx) => {
      const pos = q_idx / band.length
      if (idx === 2) return Math.exp(-8 * (pos - 0.3) ** 2) // Gaussian peak near Γ
      if (idx === 5) return Math.exp(-8 * (pos - 0.7) ** 2) // Peak near zone edge
      if (idx === 8) return 0.5 * Math.sin(pos * Math.PI) ** 2 // Weaker, broad
      return 0
    }),
  )

  const band_struct = { ...base_bs, band_widths }
</script>

<Bands
  band_structs={{ '': band_struct }}
  ribbon_config={{ color: '#e74c3c', opacity: 0.4, max_width: 10 }}
  line_kwargs={{ color: '#2c3e50', width: 1.2 }}
/>
```

### Comparing Structures with Fat Bands

When comparing multiple band structures, each can have its own `band_widths`. The ribbon color defaults to the line color for each structure:

```svelte example
<script lang="ts">
  import { Bands } from 'matterviz'
  import { phonon_bands } from '#site/phonons/index.ts'

  const base_bs = phonon_bands['mp-2758-Sr4Se4-pbe']

  // DFT vs ML: coupling on different bands with smooth Gaussian profiles
  const gauss = (pos: number, center: number, width: number) =>
    Math.exp(-((pos - center) ** 2) / width)
  const make_widths = (active_bands: number[], centers: number[]) =>
    base_bs.bands.map((band, idx) =>
      band.map((_, q_idx) =>
        active_bands.includes(idx)
          ? gauss(q_idx / band.length, centers[idx % centers.length], 0.08)
          : 0,
      ),
    )

  const band_structs = {
    DFT: { ...base_bs, band_widths: make_widths([1, 3, 6], [0.3, 0.5, 0.7]) },
    'ML model': {
      ...base_bs,
      bands: base_bs.bands.map((band) => band.map((freq) => freq * 1.015)),
      band_widths: make_widths([2, 5, 8], [0.4, 0.6, 0.8]),
    },
  }
</script>

<Bands {band_structs} ribbon_config={{ opacity: 0.4, max_width: 10 }} />
```

## Supported Formats

The `Bands` component automatically detects and handles:

| Format              | Key Fields                                                                         | Description                                                                                            |
| ------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Pymatgen Electronic | `@class: "BandStructureSymmLine"`, `kpoints`, `bands` (dict), `lattice_rec`        | Standard pymatgen electronic band structure                                                            |
| Pymatgen Phonon     | `@class: "PhononBandStructureSymmLine"`, `qpoints`, `bands` (array), `lattice_rec` | Pymatgen phonon band structure (phonopy-convention `recip_lattice`, no 2π, is accepted too and scaled) |
| Native matterviz    | `qpoints`, `bands` (array), `branches`, `distance`                                 | Internal matterviz format                                                                              |

Pymatgen inputs need the reciprocal lattice because k-path distances are measured in Cartesian reciprocal space (`|Mᵀ·Δq|`, like pymatgen and phonopy); the native format carries precomputed `distance` values instead. A pymatgen-shaped input without `lattice_rec.matrix` (or `recip_lattice.matrix`) is rejected with an error naming the missing key, which `Bands` shows in place of the plot.
