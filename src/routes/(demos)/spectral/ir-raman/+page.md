# IR and Raman Spectra

The `IrRamanSpectrum` component renders vibrational spectra from phonon modes at Γ. Infrared intensities are computed here from Born effective charges and phonon eigenvectors. Raman activities are **not** computed from eigenvectors. They need polarizability derivatives that phonopy does not produce, so supply per-mode tensors or precomputed activities.

<details>
<summary>Where the data comes from</summary>

Three inputs are needed:

| Input                      | Source                                                   | Parser                               |
| -------------------------- | -------------------------------------------------------- | ------------------------------------ |
| Frequencies + eigenvectors | phonopy `band.yaml` / `mesh.yaml`                        | `parse_phonon_modes`                 |
| Born charges + dielectric  | phonopy `BORN`                                           | `parse_born`                         |
| Polarizability derivatives | LEPSILON finite differences (VASP, phonopy-spectroscopy) | supplied directly as `raman_tensors` |

Eigenvectors follow phonopy's convention: eigenvectors of the mass-weighted dynamical matrix, normalized to $\sum \lvert e \rvert^2 = 1$, so the physical displacement of atom $\kappa$ is $e_\kappa / \sqrt{M_\kappa}$. `parse_phonon_modes` verifies the normalization and rejects files that violate it.

> **NaCl** is real first-principles data: Γ-point modes and Born effective charges from [PhononDB](https://github.com/atztogo/phonondb) (PBEsol, [dataset](https://mdr.nims.go.jp/concern/datasets/gf06g7088), DOI [10.48505/nims.4197](https://doi.org/10.48505/nims.4197)), solved from the published force constants with phonopy. Its TO mode lands at 168.5 cm⁻¹ against ~164 cm⁻¹ measured.
>
> **α-quartz** is real too: Γ modes, Born charges and polarizability derivatives from the [Phonopy-Spectroscopy](https://github.com/skelton-group/Phonopy-Spectroscopy/tree/master/example/a-SiO2) VASP example (MIT, © 2017 Jonathan Michael Skelton). Its `Raman-Tensors.yaml` lists only the Raman-active modes, so the four IR-active A₂ modes and the three acoustic branches are zero-filled to give one tensor per mode.
>
> Every fixture rendered on this page is first-principles output. A synthetic CO₂ fixture serves as an analytic oracle in the test suite (a linear symmetric triatomic is the one case with a closed-form IR intensity check); it is not shown here, only in the Phonon Mode Explorer, labeled synthetic.

</details>

## Explore bands, peaks, and atomic motion together

`PhononModeExplorer` connects every selectable band point or IR/Raman stick to a 3D animation of the corresponding complex eigenvector. For the visualization-first experience, open the dedicated [Phonon Mode Explorer](/spectral/phonon-mode-explorer).

<details>
<summary>Explorer details and bundled fixtures</summary>

Away from Γ the explorer applies the Bloch phase across a configurable diagonal supercell and renders the resulting coordinates without periodic wrapping. The trajectory controls provide playback, frame scrubbing, fullscreen, and video export.

The dedicated page bundles nine fixtures: seven phonopy calculations recomputed from published force constants (PhononDB and the phonopy example set), the α-quartz Phonopy-Spectroscopy example and the synthetic CO₂ oracle, ranging from the two-atom NaCl path shown below to the ferroelectric soft mode of cubic BaTiO₃, the 60 low-frequency branches of the 20-atom δ-CsPbI₃ cell, the flexural ZA branch of layered h-BN and the E₂g mode of MgB₂. The larger files store eigenvectors only at every second or third q-point; a band click between them snaps to the nearest q-point that can animate. The embedded example below exposes the same public component alongside its source.

</details>

This compact NaCl Γ→X path was generated from the same published PhononDB force constants as the Γ-only example below. Click a band, an IR stick, or a row in the mode list to change the animation.

```svelte example
<script lang="ts">
  import {
    PhononModeExplorer,
    parse_born,
    parse_phonon_modes,
    spectrum_from_phonon_data,
  } from '#lib/spectral/index.ts'
  import born_file from '#site/phonons/ir-raman/NaCl.BORN?raw'
  import band_yaml from '#site/phonons/ir-raman/NaCl-Gamma-X-band.yaml?raw'

  const modes = parse_phonon_modes(band_yaml)
  const phonons = { modes, spectrum: spectrum_from_phonon_data(modes, parse_born(born_file)) }
</script>

<PhononModeExplorer {phonons} style="height: 680px" />
```

`PhononModeExplorer` is a typed renderer. Parse or fetch files at the application boundary, then pass the resulting modes and optional spectrum together as one dataset.

## Infrared spectrum of NaCl

Rocksalt NaCl has one triply degenerate T₁u optical mode. Its IR intensity is analytic, $Z^{*2}/\mu$ with $\mu$ the reduced mass, which makes it a good end-to-end check of the pipeline.

```svelte example
<script lang="ts">
  import {
    IrRamanSpectrum,
    parse_born,
    parse_phonon_modes,
    spectrum_from_phonon_data,
  } from '#lib/spectral/index.ts'
  import born_file from '#site/phonons/ir-raman/NaCl.BORN?raw'
  import yaml_file from '#site/phonons/ir-raman/NaCl-gamma.yaml.gz?raw'

  const spectrum = spectrum_from_phonon_data(
    parse_phonon_modes(yaml_file),
    parse_born(born_file),
  )
</script>

<IrRamanSpectrum {spectrum} fwhm={8} style="height: 400px" />
```

The three acoustic modes are identified at Γ and excluded from the stick spectrum: with $\sum_\kappa Z^*_\kappa = 0$ and every atom displaced identically, their dipole derivative cancels exactly.

## IR and Raman selection rules in α-quartz

α-quartz (SiO₂, P3₁2₁) has point group 32, where A₁ modes are Raman-active but IR-silent, A₂ modes are IR-active but Raman-silent, and the doubly degenerate E modes are both. Switch between the spectra in the controls pane (hover the plot to reveal it): four A₂ modes carry IR intensity and no Raman activity, and they are the only ones missing from the Raman trace. The dielectric option plots each mode's static contribution 4π k<sub>e</sub> |p<sub>m</sub>|²/(3Vω<sub>m</sub>²) to ε<sub>ion</sub> under their running total, which reaches about 2.2 here. It needs the analytic (TO) Γ frequencies, so it is offered for Γ-only data, never for a band path's Γ point, which carries LO modes under the non-analytic correction.

```svelte example
<script lang="ts">
  import {
    IrRamanSpectrum,
    parse_born,
    parse_phonon_modes,
    spectrum_from_phonon_data,
    type SpectrumKind,
  } from '#lib/spectral/index.ts'
  import raman_data from '#site/phonons/ir-raman/SiO2-raman-tensors.json.gz'
  import born_file from '#site/phonons/ir-raman/SiO2.BORN?raw'
  import yaml_file from '#site/phonons/ir-raman/SiO2-gamma.yaml.gz?raw'

  const spectrum = spectrum_from_phonon_data(
    parse_phonon_modes(yaml_file),
    parse_born(born_file),
    { raman_tensors: raman_data.raman_tensors },
  )

  let kind = $state<SpectrumKind>('ir')
</script>

<label style="display: block; margin-bottom: 0.5em">
  Spectrum:
  <select bind:value={kind}>
    <option value="ir">Infrared</option>
    <option value="raman">Raman</option>
    <option value="dielectric">Dielectric (each mode's ionic ε share, running total)</option>
  </select>
</label>

<IrRamanSpectrum {spectrum} bind:kind fwhm={25} style="height: 400px" />
```

## Static dielectric response of NaCl

`kind="dielectric"` draws each Γ mode's contribution to the ionic dielectric constant ε<sub>ion</sub> as a stick at its frequency, under a step curve that starts at 0 and accumulates them, so the curve's final height is ε<sub>ion</sub> = ε<sub>0</sub> − ε<sub>∞</sub>. In rocksalt the triply degenerate T₁u TO mode carries all of it: the computed 3.35 sits close to the measured ε<sub>0</sub> − ε<sub>∞</sub> ≈ 3.6. The formula needs the analytic TO frequencies, so a band path's Γ point is refused: phonopy evaluates it along a q-direction with the non-analytic correction, which splits off an LO mode at higher frequency and would understate ε<sub>ion</sub>. Molecules and slabs in a vacuum box (an empty gap over 6 Å between atomic planes) get no dielectric kind either, since their ε<sub>ion</sub> would scale with the box size.

```svelte example
<script lang="ts">
  import {
    IrRamanSpectrum,
    parse_born,
    parse_phonon_modes,
    spectrum_from_phonon_data,
    spectrum_sticks,
  } from '#lib/spectral/index.ts'
  import { format_num } from 'svelte-widgets/format'
  import born_file from '#site/phonons/ir-raman/NaCl.BORN?raw'
  import yaml_file from '#site/phonons/ir-raman/NaCl-gamma.yaml.gz?raw'

  const spectrum = spectrum_from_phonon_data(
    parse_phonon_modes(yaml_file),
    parse_born(born_file),
  )
  const { volume = 0 } = spectrum
  const eps_ion = spectrum_sticks(spectrum, `dielectric`).y.reduce((sum, val) => sum + val, 0)
</script>

<p>
  ε<sub>ion</sub> = {format_num(eps_ion, `.3~`)} (cell volume {format_num(volume, `.1f`)} Å³)
</p>

<IrRamanSpectrum {spectrum} kind="dielectric" style="height: 400px" />
```

## Dielectric tab in the Phonon Mode Explorer

For Γ-only mode data the explorer animates a single unit cell by default (band paths get a 3×3×2 supercell) and adds a Dielectric tab next to IR and Raman, inferring the cell volume from the lattice; `spectrum_kind="dielectric"` opens it directly.

```svelte example
<script lang="ts">
  import {
    PhononModeExplorer,
    parse_born,
    parse_phonon_modes,
    spectrum_from_phonon_data,
  } from '#lib/spectral/index.ts'
  import born_file from '#site/phonons/ir-raman/SiO2.BORN?raw'
  import yaml_file from '#site/phonons/ir-raman/SiO2-gamma.yaml.gz?raw'

  const modes = parse_phonon_modes(yaml_file)
  const phonons = { modes, spectrum: spectrum_from_phonon_data(modes, parse_born(born_file)) }
</script>

<PhononModeExplorer {phonons} spectrum_kind="dielectric" style="height: 680px" />
```

## Transmittance presentation

Set `presentation="transmittance"` to flip IR bands downwards. `fwhm` sets the peak width in cm⁻¹ (whatever `units` displays), `shape_factor` the pseudo-Voigt mixing (0 = Gaussian, 1 = Lorentzian).

```svelte example
<script lang="ts">
  import {
    IrRamanSpectrum,
    parse_born,
    parse_phonon_modes,
    spectrum_from_phonon_data,
  } from '#lib/spectral/index.ts'
  import born_file from '#site/phonons/ir-raman/SiO2.BORN?raw'
  import yaml_file from '#site/phonons/ir-raman/SiO2-gamma.yaml.gz?raw'

  const spectrum = spectrum_from_phonon_data(
    parse_phonon_modes(yaml_file),
    parse_born(born_file),
  )
</script>

<IrRamanSpectrum
  {spectrum}
  presentation="transmittance"
  fwhm={30}
  shape_factor={1}
  style="height: 400px" />
```

## Mode table

Selected computed quantities are available per mode, so the raw numbers can be tabulated instead of plotted.

```svelte example
<script lang="ts">
  import {
    convert_frequencies,
    parse_born,
    parse_phonon_modes,
    spectrum_from_phonon_data,
  } from '#lib/spectral/index.ts'
  import { HeatmapTable, type Column } from '#lib/table/index.ts'
  import raman_data from '#site/phonons/ir-raman/SiO2-raman-tensors.json.gz'
  import born_file from '#site/phonons/ir-raman/SiO2.BORN?raw'
  import yaml_file from '#site/phonons/ir-raman/SiO2-gamma.yaml.gz?raw'

  const spectrum = spectrum_from_phonon_data(
    parse_phonon_modes(yaml_file),
    parse_born(born_file),
    { raman_tensors: raman_data.raman_tensors },
  )
  const frequencies = convert_frequencies(
    spectrum.modes.map((mode) => mode.frequency),
    `cm^-1`,
  )
  const mode_data = spectrum.modes.map((mode, idx) => {
    const activity = [
      mode.ir_intensity > 1e-12 && `IR`,
      (mode.raman_activity ?? 0) > 1e-12 && `Raman`,
    ]
      .filter(Boolean)
      .join(` + `)
    return {
      mode: raman_data.mode_labels[mode.mode_idx],
      frequency: frequencies[idx],
      ir_intensity: mode.ir_intensity,
      raman_activity: mode.raman_activity ?? 0,
      character: mode.is_acoustic ? `acoustic` : activity || `silent`,
    }
  })
  const mode_columns = [
    { id: `mode`, label: `Mode`, key: `mode`, color_scale: null, pin: `left` },
    { id: `frequency`, label: `ω (cm⁻¹)`, key: `frequency`, format: `.1f` },
    {
      id: `ir_intensity`,
      label: `IR (e²/amu)`,
      key: `ir_intensity`,
      format: `.2~e`,
      scale_type: `log`,
    },
    {
      id: `raman_activity`,
      label: `Raman (arb. units)`,
      key: `raman_activity`,
      format: `.2~e`,
      scale_type: `log`,
    },
    { id: `character`, label: `Character`, key: `character`, color_scale: null },
  ] satisfies Column[]
</script>

<HeatmapTable data={mode_data} columns={mode_columns} />
```

<details>
<summary>Traps this component deliberately avoids</summary>

- IR/Raman data uses `VibrationalSpectrum` to represent discrete modes and intensities. DOS adapters represent sampled density curves and normalize explicitly declared frequency units to THz.
- **Sticks are broadened, not a sampled density smoothed.** Broadening goes through `broaden_peaks` from `#lib/lineshape.ts` with an injected constant (or frequency-dependent) FWHM, so line shapes are area-normalized and the integrated intensity of each mode is preserved.

</details>
