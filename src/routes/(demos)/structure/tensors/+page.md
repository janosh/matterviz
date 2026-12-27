# Site tensor ellipsoids

Choose a **Structure** or drop a [calculation file](#calculation-files). Hover an atom to read its tensor. Rings trace the shell’s principal planes. In **Settings**, use **+ Overlay** to compare tensors at the same sites.

```svelte example
<script lang="ts">
  import {
    FilePicker,
    FormulaText,
    make_site,
    Structure,
    TensorColors,
    TensorOptions,
    tensor_settings_history,
    tensor_units,
    select_tensor,
    site_tensor_axes,
    site_tensor_keys,
    tensor_title,
    tensor_from_pas,
    TENSOR_SHELL_OPACITY,
  } from 'matterviz'
  import type { AnyStructure, StructureSettings, StructureHandlerData } from 'matterviz'
  import { prefersReducedMotion } from 'svelte/motion'
  import { slide } from 'svelte/transition'
  import { format_num } from 'svelte-widgets/format'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { ChevronDown, ChevronUp, Tune } from 'svelte-widgets/icons'
  import {
    compute_lattice_params,
    create_frac_to_cart,
    type Matrix3x3,
    type Vec3,
  } from 'matterviz/math'

  // Rotate a principal-axis system around z. The EFG examples below also show
  // how to supply a Cartesian matrix directly.
  const rotated = (values: Vec3, angle: number) => {
    const cosine = Math.cos(angle)
    const sine = Math.sin(angle)
    return tensor_from_pas(values, [
      [cosine, -sine, 0],
      [sine, cosine, 0],
      [0, 0, 1],
    ])
  }
  const sulfur_dioxide = {
    sites: [
      make_site(`S`, [0, 0, 0], [0, 0, 0], `S`),
      ...[-1, 1].map((side) => {
        const xyz: Vec3 = [side * 1.24, 0.72, 0]
        const angle = (side * Math.PI) / 6
        return make_site(`O`, xyz, xyz, `O`, {
          shielding: rotated([3, 1, 1.5], angle),
          electric_field_gradient: [
            [1, side, 0],
            [side, -2, 0],
            [0, 0, 1],
          ],
          polarizability: rotated([1.2, 2.4, 1.8], angle),
        })
      }),
    ],
  }
  const formaldehyde = {
    sites: [
      make_site(`C`, [0, 0, 0], [0, 0, 0], `C`, {
        shielding: rotated([1.6, 2.2, 1], 0),
        electric_field_gradient: rotated([-2, 0.5, 1.5], 0),
        polarizability: rotated([2.4, 1, 1.2], 0),
      }),
      make_site(`O`, [1.21, 0, 0], [1.21, 0, 0], `O`, {
        shielding: rotated([1, 2.8, 1.7], 0),
        electric_field_gradient: rotated([1, 1.5, -2.5], 0),
        polarizability: rotated([2, 1.4, 1.8], 0),
      }),
      ...[-1, 1].map((side) => {
        const xyz: Vec3 = [-0.59, side * 0.94, 0]
        return make_site(`H`, xyz, xyz, `H`)
      }),
    ],
  }
  const matrix: Matrix3x3 = [
    [4.59, 0, 0],
    [0, 4.59, 0],
    [0, 0, 2.96],
  ]
  const cartesian = create_frac_to_cart(matrix)
  const rutile = {
    lattice: { matrix, pbc: [true, true, true] as const, ...compute_lattice_params(matrix) },
    sites: [0, 0.5].flatMap((shift) => {
      const center: Vec3 = [shift, shift, shift]
      const sign = shift === 0 ? 1 : -1
      const angle = (sign * Math.PI) / 4
      return [
        make_site(`Ti`, center, cartesian(center), `Ti`, {
          shielding: rotated([3.2, 1.8, 2.2], angle),
          electric_field_gradient: rotated([-1, -2, 3], angle),
          polarizability: rotated([1.2, 1.6, 2.8], angle),
        }),
        ...[-0.305, 0.305].map((offset) => {
          const abc: Vec3 = [(1 + shift + offset) % 1, (1 + shift + sign * offset) % 1, shift]
          return make_site(`O`, abc, cartesian(abc), `O`, {
            shielding: rotated([1.1, 2.2, 1.4], angle),
            electric_field_gradient: rotated([2, -1.5, -0.5], angle),
            polarizability: rotated([2.5, 1.1, 1.2], angle),
          })
        }),
      ]
    }),
  }
  const examples: Record<string, { structure: AnyStructure; direction: Vec3 }> = {
    'Sulfur dioxide (SO2)': { structure: sulfur_dioxide, direction: [0, 0, 1] },
    // The carbon shielding anisotropy is a disc seen edge-on along z.
    'Formaldehyde (CH2O)': { structure: formaldehyde, direction: [0.7, 0, 1] },
    'Rutile (TiO2)': { structure: rutile, direction: [1, 0.6, 2] },
  }
  const calculations = [
    {
      name: `ethanol.magres.gz`,
      label: `Ethanol`,
      type: `magres`,
      zoom: 82,
      scales: {
        shielding: { H: 6, C: 1.5 },
        electric_field_gradient: { H: 3, C: 9 },
        electric_field_gradient_local: { C: 6 },
      },
    },
    {
      name: `alanine.magres.gz`,
      label: `Alanine`,
      type: `magres`,
      scales: { shielding: { H: 6, C: 1.5 }, electric_field_gradient: { C: 2 } },
    },
    {
      name: `stishovite.extxyz.gz`,
      label: `Stishovite (SiO2)`,
      type: `extxyz`,
      scales: { electric_field_gradient: { Si: 5 } },
    },
    {
      name: `BN.extxyz.gz`,
      label: `Hexagonal boron nitride (BN)`,
      type: `extxyz`,
      scales: { electric_field_gradient: { N: 6 } },
    },
    {
      name: `muon.magres.json.gz`,
      label: `Muon hyperfine`,
      type: `json`,
      normalize_sites: true,
    },
    {
      name: `ZnO.magres.json.gz`,
      label: `Zinc oxide (ZnO)`,
      type: `json`,
      scales: { electric_field_gradient: { O: 4 } },
    },
    {
      name: `aluminosilicate.OUTCAR.gz`,
      label: `Calcium aluminosilicate`,
      type: `outcar`,
      scales: { electric_field_gradient: { Ca: 12, Al: 6, Si: 9, H: 2 } },
    },
    {
      name: `hydromagnesite.OUTCAR.gz`,
      label: `Hydromagnesite`,
      type: `outcar`,
      scales: { chemical_shift_valence: { H: 6, O: 2 } },
    },
    { name: `NH2.out.gz`, label: `Amidogen (NH2)`, type: `orca` },
    {
      name: `CH3.out.gz`,
      label: `Methyl (CH3)`,
      type: `orca`,
      scales: { hyperfine: { H: 2 } },
    },
  ].map((file) => ({ ...file, url: `/tensors/${file.name}` }))
  const files = [
    ...Object.keys(examples).map((name) => ({
      name,
      label: name,
      url: ``,
      type: `synthetic`,
    })),
    ...calculations,
  ]
  const initial = files[0].name
  let selected = $state(initial)
  let filename = $state<string>()
  const example_label = $derived(
    files.find(({ name }) => name === selected)?.label ?? selected,
  )
  let examples_open = $state(false)
  let settings_open = $state(false)
  const duration = $derived(prefersReducedMotion.current ? 0 : 160)
  let source = $state<string>()
  let structure = $state.raw<AnyStructure | undefined>(examples[initial].structure)
  const keys = $derived(site_tensor_keys(structure))
  const illustrative = $derived(Object.hasOwn(examples, selected))
  const scene_props = $state<StructureSettings>({
    site_tensor: { key: `shielding`, element_colors: { C: `#8656cf`, Ti: `#e47b19` } },
    camera_direction: examples[initial].direction,
    bond_thickness: 0.04,
    show_polyhedra: `never`,
    initial_zoom: 40,
  })
  const settings_history = tensor_settings_history(scene_props)
  const tensor = $derived(scene_props.site_tensor)
  const key = $derived(tensor?.key)
  const anisotropy_only = $derived(tensor?.anisotropy_only)
  const unit = $derived(tensor && tensor_units(tensor, structure).source)
  const auto_scale = $derived.by(() => {
    if (!structure || !key) return 1
    const axes = site_tensor_axes(structure.sites, { key, anisotropy_only })
    let maximum = 0
    for (const frame of axes)
      if (frame) maximum = Math.max(maximum, ...frame.values.map(Math.abs))
    return maximum ? 0.5 / maximum : 1
  })
  const scale_range = (center: number) => ({ min: center / 4, max: center * 2 })
  let limits = $derived(illustrative ? { min: 0.1, max: 0.25 } : scale_range(auto_scale))
  const manual_scales = new Map<string, number>()
  // A typed scale or a change of tensor can put the value outside the slider.
  // Recenter only then, so dragging the thumb never moves the endpoints.
  $effect.pre(() => {
    if (tensor?.scale === undefined) return
    const { scale } = tensor
    manual_scales.set(tensor.key, scale)
    if (scale < limits.min || scale > limits.max) limits = scale_range(scale)
  })
  function load_calculation(data: StructureHandlerData) {
    const { structure: loaded, source_url } = data
    if (!loaded) return
    // FilePicker clicks carry a relative URL, drags an absolute URL. Local files have no URL.
    const absolute = (url: string) => new URL(url, document.baseURI).href
    const source_href = source_url && absolute(source_url)
    const example = calculations.find(({ url }) => absolute(url) === source_href)
    selected = example?.name ?? ``
    filename = data.filename
    scene_props.camera_direction = undefined
    const available = site_tensor_keys(loaded)
    const preset = available.includes(`shielding`) ? `shielding` : available[0]
    const active = scene_props.site_tensor?.key
    const property = active && available.includes(active) ? active : preset
    manual_scales.clear()
    if (example?.normalize_sites && preset)
      settings_history.set(preset, { normalize_sites: true })
    for (const [name, element_scales] of Object.entries(example?.scales ?? {}))
      settings_history.set(name, { element_scales })
    // Keep VASP forces available in the controls without obscuring the tensors.
    scene_props.vector_configs =
      example?.type === `outcar` ? { force: { visible: false } } : {}
    // Let the same URL be opened again after a drop replaced its contents.
    source = undefined
    scene_props.initial_zoom = example?.zoom ?? 46
    scene_props.site_tensor = property
      ? {
          key: property,
          ...settings_history.get(property),
          element_colors: { C: `#8656cf`, H: `#4571cb`, Si: `#dd7319` },
        }
      : undefined
  }
  function choose_structure({ name, url }: { name: string; url: string }) {
    if (name === selected && structure) return
    const example = examples[name]
    if (example) {
      settings_history.clear()
      manual_scales.clear()
    }
    if (!illustrative && example) {
      scene_props.site_tensor = {
        key: key && site_tensor_keys(example.structure).includes(key) ? key : `shielding`,
        element_colors: { C: `#8656cf`, Ti: `#e47b19` },
      }
      scene_props.initial_zoom = 40
    }
    selected = name
    structure = example?.structure
    scene_props.camera_direction = example?.direction
    source = url || undefined
  }
  function toggle_auto(automatic: boolean) {
    if (tensor)
      tensor.scale = automatic ? undefined : (manual_scales.get(tensor.key) ?? auto_scale)
  }
</script>

<div class="tensor-controls">
  <div class="toolbar">
    <span>
      Structure
      <button
        type="button"
        aria-label="Choose structure, {selected ? example_label : filename}"
        title={selected || filename}
        aria-expanded={examples_open}
        onclick={() => (examples_open = !examples_open)}>
        <span>
          {#if selected}<FormulaText text={example_label} />{:else}{filename}{/if}
        </span>
        <Icon icon={examples_open ? ChevronUp : ChevronDown} style="flex: none" />
      </button>
    </span>
    {#if keys.length || tensor}
      <label>
        Tensor
        <select
          value={tensor?.key ?? ``}
          onchange={({ currentTarget: { value } }) =>
            (scene_props.site_tensor = select_tensor(
              tensor,
              value,
              illustrative,
              settings_history,
            ))
          }>
          <option value="">Off</option>
          {#each keys as property (property)}
            <option value={property}>{tensor_title(property)}</option>
          {/each}
        </select>
      </label>
      {#if tensor && scene_props.show_atoms === false}
        <button type="button" onclick={() => (scene_props.show_atoms = true)}>
          Show atoms &amp; tensors
        </button>
      {:else if tensor}
        <button
          type="button"
          aria-label="Tensor settings"
          aria-description={
            tensor.overlays?.length
              ? `Showing ${tensor.overlays.length + 1} tensor layers`
              : undefined
          }
          aria-expanded={settings_open}
          onclick={() => (settings_open = !settings_open)}>
          <Icon icon={Tune} /> Settings
          {#if tensor.overlays?.length}
            <span>+{tensor.overlays.length}</span>
          {/if}
          <Icon icon={settings_open ? ChevronUp : ChevronDown} />
        </button>
      {/if}
    {:else if structure}
      <span>No site tensors</span>
    {/if}
  </div>
  {#if examples_open}
    <div in:slide={{ duration }}>
      <FilePicker
        role="group"
        aria-label="Structure"
        {files}
        active_files={[selected]}
        on_click={choose_structure} />
    </div>
  {/if}
  {#if settings_open && tensor && scene_props.show_atoms !== false}
    <div in:slide={{ duration }}>
      <TensorOptions
        {structure}
        {tensor}
        {keys}
        {settings_history}
        onchange={(value) => (scene_props.site_tensor = value)} />
      <div class="shell-colors">
        <span>{tensor.normalize_sites ? `Color` : `Color & scale`}</span>
        <TensorColors
          {structure}
          {tensor}
          onchange={(colors) => Object.assign(tensor, colors)} />
        <label>
          Opacity
          <input
            type="range"
            aria-label="Tensor opacity"
            min="0"
            max="1"
            step="0.01"
            value={tensor.opacity ?? TENSOR_SHELL_OPACITY}
            oninput={({ currentTarget }) => (tensor.opacity = currentTarget.valueAsNumber)} />
          <span style="min-width: 3em; font-variant-numeric: tabular-nums">
            {Math.round((tensor.opacity ?? TENSOR_SHELL_OPACITY) * 100)}%
          </span>
        </label>
      </div>
      <label><input type="checkbox" bind:checked={tensor.show_axes} /> Principal axes</label>
      <label>
        <input type="checkbox" bind:checked={tensor.anisotropy_only} /> Anisotropy only
      </label>
      {#if !tensor.normalize_sites}
        <div class="scale-controls">
          <label>
            <input
              type="checkbox"
              checked={tensor.scale === undefined}
              onchange={({ currentTarget }) => toggle_auto(currentTarget.checked)} />
            Auto scale
          </label>
          {#if tensor.scale !== undefined}
            <input
              type="range"
              aria-label="Manual scale"
              min={limits.min}
              max={limits.max}
              step="any"
              bind:value={tensor.scale} />
            <span title="Base scale at the default atom radius">
              {format_num(tensor.scale, `.3~g`)} Å per {unit ?? `unit`}
            </span>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</div>
{#key selected}
  <Structure
    bind:structure
    {source}
    {scene_props}
    on_file_load={load_calculation}
    style="height: clamp(480px, 68svh, 680px)" />
{/key}

<style>
  .toolbar {
    > span {
      max-width: 22em;
    }
    > span,
    button {
      display: inline-flex;
      align-items: center;
      gap: 0.35em;
      min-width: 0;
    }
    button,
    select {
      font-size: 0.9em;
      @media (pointer: coarse) {
        font-size: max(16px, 1em); /* iOS Safari zooms to smaller focused fields */
      }
      height: 1.5em;
      padding-block: 1px;
      max-width: 100%;
    }
    button {
      padding-inline: 0.5em;
      border: 1px solid var(--border-color);
      background: var(--surface-bg);
      span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      &:hover,
      &[aria-expanded='true'] {
        color: var(--accent-color);
        border-color: currentColor;
      }
    }
    > button {
      margin-inline-start: auto;
    }
    label {
      min-width: 0;
      select {
        field-sizing: content;
      }
    }
  }
  .tensor-controls > div,
  .shell-colors {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5em 1em;
  }
  .tensor-controls > div {
    margin-bottom: 0.5em;
    .shell-colors {
      flex: 1 1 100%;
    }
    label {
      flex-wrap: wrap;
      display: inline-flex;
      align-items: center;
      gap: 0.3em;
    }
    .scale-controls {
      display: flex;
      align-items: center;
      gap: 0.5em;
      flex: 0 1 24em;
      min-width: 0;
      white-space: nowrap;
      input[type='range'] {
        flex: 1;
        min-width: 0;
      }
      span {
        width: 9em;
        min-width: 0;
        white-space: normal;
        overflow-wrap: anywhere;
        font-variant-numeric: tabular-nums;
      }
    }
  }
</style>
```

**Synthetic** examples use arbitrary units. The legend flags element multipliers and per-site normalization. To compare magnitudes, uncheck **Normalize per site** and set multipliers to 1. Each tensor remembers its scale, element visibility and axis order within a file. Loading another file keeps the selected property when available and applies that file’s scales.

## Calculation files

Drop a downloaded gzip file onto the viewer to use default scales.

| Format       | Examples                                                                                                           | Tensors                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| MAGRES       | [Ethanol](/tensors/ethanol.magres.gz), [alanine](/tensors/alanine.magres.gz)                                       | Shielding and electric field gradient (EFG) |
| Magres JSON  | [Muon](/tensors/muon.magres.json.gz), [ZnO](/tensors/ZnO.magres.json.gz)                                           | Muon hyperfine, ZnO EFG                     |
| Extended XYZ | [Stishovite](/tensors/stishovite.extxyz.gz), [hexagonal BN](/tensors/BN.extxyz.gz)                                 | EFG                                         |
| VASP OUTCAR  | [Calcium aluminosilicate](/tensors/aluminosilicate.OUTCAR.gz), [hydromagnesite](/tensors/hydromagnesite.OUTCAR.gz) | EFG, valence chemical shift respectively    |
| ORCA         | [Amidogen](/tensors/NH2.out.gz), [methyl](/tensors/CH3.out.gz)                                                     | Hyperfine for both, EFG for amidogen        |

<details>
<summary>Sources and licenses</summary>

[CrystVis](/tensors/crystvis-license.txt) supplied ethanol and the muon calculation. [Sources and MIT licenses](/tensors/nmr-sources.txt) cover CCP-NC alanine and excerpts from pymatgen, RadicalPy and Conrad Szczuka’s ORCA calculations.

Stishovite (JVASP-58348), hexagonal BN (JVASP-17) and ZnO (JVASP-1195) use Cartesian positions converted from [JARVIS-EFG](https://doi.org/10.6084/m9.figshare.12307700.v2) by K. Choudhary, J. N. Ansari, I. I. Mazin and K. L. Sauer ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). The XYZ files retain V/Å². ZnO uses atomic units.

</details>

## Input and scale

Store a finite Cartesian 3×3 matrix in `site.properties[key]` in the `site.xyz` frame. Choose **Appearance → Site tensors** or pass `scene_props={{ site_tensor: { key: 'electric_field_gradient' } }}`. The viewer diagonalizes $(T + T^\mathsf{T})/2$. For principal values, `tensor_from_pas(values, vectors)` takes signed values and matching orthonormal **columns** in either handedness. Tensors rotate with the cell.

- **Radius scale** resizes atoms and shells together. Solid atoms retain 20% of their usual radii. **Same size** equalizes only the atoms.
- **Auto scale** fits the longest semi-axis to 0.5 Å at radius scale 0.7, before element multipliers. **Normalize per site** (`normalize_sites: true`) fits each site separately for shape comparisons, ignoring manual scales and multipliers.
- For comparisons across files or frames, fix both scales. At radius scale 0.7, each semi-axis measures `scale × |eigenvalue|` (Å), with a 0.1% minimum relative to that site’s longest axis for picking.

<details>
<summary>Shells, colors and overlays</summary>

- `color` sets the shell color (default teal). `element_colors: { C: '#8656cf' }` overrides carbon. Atoms keep their own colors.
- `element_scales: { O: 2 }` doubles oxygen shells. `hidden_elements: ['O']` hides oxygen tensors alone.
- `overlays: [{ key: 'shielding', color: '#ce5384' }]` adds an independently styled tensor with its own scale, convention and label.
- `show_shell` and `show_rings` toggle independently. `opacity` ranges from 0 to 1 (default 0.2). Zero hides both, leaving atoms and enabled axes.
- `show_axes: true` matches tooltip colors (X red, Y green, Z blue). `axis_color: 'sign'` uses blue for positive and gold for negative. Axes within a degenerate subspace are arbitrary.

</details>

Missing or zero tensors and partial sites have no shell. The picker excludes thermal tensors and inconsistent shapes. Select **Off** to restore thermal ellipsoids.

## Reading tensors

**Anisotropy only** (`anisotropy_only: true`) subtracts $\mathrm{tr}(T)I/3$, revealing differences under large isotropic shielding. The tooltip retains the mean and shows signed deviations. Traceless EFGs are unaffected.

`convention` orders values and axes together. Shielding and chemical shifts default to Haeberlen, EFGs to NQR, others to `increasing`. All support `decreasing`. Both NMR orders put the largest absolute deviation on z and the smallest on y (Haeberlen) or x (NQR).

<details>
<summary>Labels and formulas</summary>

Set `label` to a quantity below. The formulas use Haeberlen deviations x, y, z. A dash marks an undefined ratio.

| Quantity             | Definition                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `isotropic`          | Mean eigenvalue                                                                                                                 |
| `anisotropy`         | z − (x + y)/2                                                                                                                   |
| `reduced_anisotropy` | z                                                                                                                               |
| `asymmetry`          | (y − x)/z                                                                                                                       |
| `span`               | Maximum − minimum eigenvalue                                                                                                    |
| `skew`               | [Shielding](https://nmr.chem.ucsb.edu/protocols/IUPAC_2008.pdf#page=18) uses 3 × (mean − median)/span. Shifts reverse the sign. |

Pass non-null frames from `site_tensor_axes(sites, layer)` to `tensor_parameters(frame)` for input-unit quantities. Each frame records the property and whether values are centered.

</details>

### Electric field gradients

The tooltip reports signed $V_{zz}$ and $\eta_Q = (V_{xx} - V_{yy})/V_{zz}$ in NQR order regardless of display order.

- **EFG input** supplies or overrides units. **EFG display** converts readouts only. With `{ key: 'efg', unit: 'V/m^2', efg_unit: 'V/Å²' }`, 1e20 V/m² displays as 1 V/Å². One [atomic unit](https://physics.nist.gov/cgi-bin/cuu/Value?auefg=) ≈ 97.173624424 V/Å².
- **C<sub>Q</sub>** shows signed $eQV_{zz}/h$ in MHz for selected isotopes only. Try `isotopes: { O: 17, Al: 27 }` in ethanol or calcium aluminosilicate. Use `label: 'coupling'` for site labels. Override or extend [Pyykkö’s moments](https://doi.org/10.1080/00268976.2018.1426131) in millibarns with `quadrupole_moments: { O: { 17: -25.58 } }`.

### File conventions

- MAGRES `ms` and `efg` map to `shielding` and `electric_field_gradient`. Extended XYZ uses row-major `ms:R:9` and `efg:R:9`, with optional `ms_units` and `efg_units` in the comment.
- Structure shows the last complete XYZ or NMR OUTCAR geometry. Use Trajectory for all frames. VASP’s symmetrized `chemical_shift_valence` excludes core and G=0 contributions and differs from absolute shielding.
- ORCA reads Cartesian shielding, EFG and hyperfine blocks for the final geometry.
- Export **JSON** to preserve matrices and units. XYZ retains scalar and vector properties only.
