# Site tensor ellipsoids

Solid spheres show atoms. Translucent shells show site tensors, with rings tracing the three principal planes. Open **Structure** to choose an example, or drop a **MAGRES**, **Magres JSON**, **Extended XYZ**, **VASP OUTCAR** or **ORCA** file onto the viewer.

In **Settings**, adjust the colors and scale for each element. Turn on **Principal axes** to see X in red, Y in green and Z in blue, or color them by sign. Use **+ Overlay** to compare tensors at the same sites.

```svelte example
<script lang="ts">
  import {
    FilePicker,
    FormulaText,
    make_site,
    Structure,
    TensorColors,
    TensorOptions,
    tensor_scale_history,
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
      scales: { H: 6, C: 1.5 },
    },
    {
      name: `alanine.magres.gz`,
      label: `Alanine`,
      type: `magres`,
      scales: { H: 6, C: 1.5 },
    },
    {
      name: `stishovite.extxyz.gz`,
      label: `Stishovite (SiO2)`,
      type: `extxyz`,
      scales: { Si: 5 },
    },
    {
      name: `BN.extxyz.gz`,
      label: `Hexagonal boron nitride (BN)`,
      type: `extxyz`,
      scales: { N: 6 },
    },
    { name: `muon.magres.json.gz`, label: `Muon hyperfine`, type: `json` },
    {
      name: `ZnO.magres.json.gz`,
      label: `Zinc oxide (ZnO)`,
      type: `json`,
      scales: { O: 4 },
    },
    {
      name: `aluminosilicate.OUTCAR.gz`,
      label: `Calcium aluminosilicate`,
      type: `outcar`,
      scales: { Ca: 12, Al: 6, Si: 9, H: 2 },
    },
    {
      name: `hydromagnesite.OUTCAR.gz`,
      label: `Hydromagnesite`,
      type: `outcar`,
      scales: { H: 6 },
    },
    { name: `NH2.out.gz`, label: `Amidogen (NH2)`, type: `orca` },
    {
      name: `CH3.out.gz`,
      label: `Methyl (CH3)`,
      type: `orca`,
      scales: { H: 2 },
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
  const scale_history = tensor_scale_history(scene_props)
  const tensor = $derived(scene_props.site_tensor)
  const key = $derived(tensor?.key)
  const anisotropy_only = $derived(tensor?.anisotropy_only)
  const unit = $derived(tensor && tensor_units(tensor, structure).source)
  const limits = $derived.by(() => {
    if (illustrative || !structure || !key)
      return { min: 0.1, max: 0.25, step: 0.01, start: 0.2 }
    const axes = site_tensor_axes(structure.sites, { key, anisotropy_only })
    let maximum = 0
    for (const frame of axes)
      if (frame) maximum = Math.max(maximum, ...frame.values.map(Math.abs))
    const start = maximum ? 0.5 / maximum : 1
    return { min: start / 4, max: start * 2, step: start / 100, start }
  })
  const manual_scales = new Map<string, number>()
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
    // Each example's multipliers describe its default tensor only. Seed those even
    // when the previous selection opens the file on another property.
    const preset = available.includes(`shielding`) ? `shielding` : available[0]
    const active = scene_props.site_tensor?.key
    const property = active && available.includes(active) ? active : preset
    manual_scales.clear()
    if (preset && example?.scales)
      scale_history.set(preset, { element_scales: example.scales })
    // Keep VASP forces available in the controls without obscuring the tensors.
    scene_props.vector_configs =
      example?.type === `outcar` ? { force: { visible: false } } : {}
    // Let the same URL be opened again after a drop replaced its contents.
    source = undefined
    scene_props.initial_zoom = example?.zoom ?? 46
    scene_props.site_tensor = property
      ? {
          key: property,
          ...scale_history.get(property),
          element_colors: { C: `#8656cf`, H: `#4571cb`, Si: `#dd7319` },
        }
      : undefined
  }
  function choose_structure({ name, url }: { name: string; url: string }) {
    if (name === selected && structure) return
    const example = examples[name]
    if (example) {
      scale_history.clear()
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
    if (!tensor) return
    if (tensor.scale !== undefined) manual_scales.set(tensor.key, tensor.scale)
    tensor.scale = automatic
      ? undefined
      : (manual_scales.get(tensor.key) ?? (illustrative ? 0.2 : limits.start))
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
        onclick={() => (examples_open = !examples_open)}
      >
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
              scale_history,
            ))}
        >
          <option value="">Off</option>
          {#each keys as property (property)}
            <option value={property}>{tensor_title(property)}</option>
          {/each}
        </select>
      </label>
      {#if tensor}
        <button
          type="button"
          aria-label="Tensor settings"
          aria-description={tensor.overlays?.length
            ? `Showing ${tensor.overlays.length + 1} tensor layers`
            : undefined}
          aria-expanded={settings_open}
          onclick={() => (settings_open = !settings_open)}
        >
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
        on_click={choose_structure}
      />
    </div>
  {/if}
  {#if settings_open && tensor}
    <div in:slide={{ duration }}>
      <TensorOptions
        {structure}
        {tensor}
        {keys}
        {scale_history}
        onchange={(value) => (scene_props.site_tensor = value)}
      />
      <div class="shell-colors">
        <span>Color &amp; scale</span>
        <TensorColors
          {structure}
          {tensor}
          onchange={(colors) => Object.assign(tensor, colors)}
        />
        <label>
          Opacity
          <input
            type="range"
            aria-label="Tensor opacity"
            min="0"
            max="1"
            step="0.01"
            value={tensor.opacity ?? TENSOR_SHELL_OPACITY}
            oninput={({ currentTarget }) => (tensor.opacity = currentTarget.valueAsNumber)}
          />
          <span style="min-width: 3em; font-variant-numeric: tabular-nums">
            {Math.round((tensor.opacity ?? TENSOR_SHELL_OPACITY) * 100)}%
          </span>
        </label>
      </div>
      <label><input type="checkbox" bind:checked={tensor.show_axes} /> Principal axes</label>
      <label
        ><input type="checkbox" bind:checked={tensor.anisotropy_only} /> Anisotropy only</label
      >
      <div class="scale-controls">
        <label>
          <input
            type="checkbox"
            checked={tensor.scale === undefined}
            onchange={({ currentTarget }) => toggle_auto(currentTarget.checked)}
          />
          Auto scale
        </label>
        {#if tensor.scale !== undefined}
          <input
            type="range"
            aria-label="Manual scale"
            min={limits.min}
            max={limits.max}
            step={limits.step}
            bind:value={tensor.scale}
          />
          <span>{format_num(tensor.scale, `.3~g`)} Å per {unit ?? `unit`}</span>
        {/if}
      </div>
    </div>
  {/if}
</div>
{#key selected}
  <Structure
    bind:structure
    {source}
    {scene_props}
    on_file_load={load_calculation}
    style="height: 400px"
  />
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
      flex: 0 1 22em;
      min-width: 0;
      white-space: nowrap;
      input[type='range'] {
        flex: 1;
        min-width: 0;
      }
      span {
        width: 7em;
        font-variant-numeric: tabular-nums;
      }
    }
  }
</style>
```

The **Synthetic** examples use illustrative values in arbitrary units. The legend shows any element multipliers, such as **H ×6**. Set them to 1 in **Settings** to compare magnitudes directly. Switching tensors restores each property’s scale and multipliers for the current structure. Switching files keeps the selected tensor when available and uses the new file’s scales.

## Calculation files

Each format has two gzip downloads. Drop a file directly onto the viewer to inspect it with the default scales.

| Format       | Examples                                                                                                              | Tensors                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| MAGRES       | [Ethanol](/tensors/ethanol.magres.gz) and [alanine](/tensors/alanine.magres.gz)                                       | Magnetic shielding and electric field gradient (EFG)        |
| Magres JSON  | [Muon](/tensors/muon.magres.json.gz) and [zinc oxide](/tensors/ZnO.magres.json.gz)                                    | Muon hyperfine coupling and ZnO EFG                         |
| Extended XYZ | [Stishovite](/tensors/stishovite.extxyz.gz) and [hexagonal boron nitride](/tensors/BN.extxyz.gz)                      | EFG                                                         |
| VASP OUTCAR  | [Calcium aluminosilicate](/tensors/aluminosilicate.OUTCAR.gz) and [hydromagnesite](/tensors/hydromagnesite.OUTCAR.gz) | EFG and valence chemical shift, respectively                |
| ORCA         | [Amidogen](/tensors/NH2.out.gz) and [methyl](/tensors/CH3.out.gz)                                                     | Hyperfine coupling for both radicals, plus EFG for amidogen |

Ethanol and the muon calculation come from [CrystVis](/tensors/crystvis-license.txt). The [sources and MIT licenses](/tensors/nmr-sources.txt) cover alanine from CCP-NC and the geometry and tensor tables excerpted from pymatgen, RadicalPy and Conrad Szczuka’s ORCA calculations.

Stishovite (JVASP-58348), hexagonal boron nitride (JVASP-17) and zinc oxide (JVASP-1195) use Cartesian positions converted from [JARVIS-EFG](https://doi.org/10.6084/m9.figshare.12307700.v2) by K. Choudhary, J. N. Ansari, I. I. Mazin and K. L. Sauer ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). The Extended XYZ files keep the original EFG units of V/Å². The ZnO calculation uses [atomic units](https://physics.nist.gov/cgi-bin/cuu/Value?auefg=) for Magres JSON.

## Input and scale

Add a 3×3 matrix to `site.properties`, then select it under **Appearance → Site tensors** in the viewer or pass `scene_props={{ site_tensor: { key: 'electric_field_gradient' } }}`. Use the property name from your data. The picker excludes thermal displacement tensors and keys with inconsistent shapes.

- **Cartesian tensor** — Store a finite 3×3 array in `site.properties[key]` in the same frame as `site.xyz`. The viewer diagonalizes the symmetric part $(T + T^\mathsf{T})/2$.
- **Principal-axis system** — `tensor_from_pas(values, vectors)` takes three signed values and their orthonormal Cartesian directions as the **columns** of a 3×3 matrix. Either handedness and any matching order work. The helper returns a Cartesian tensor so changing the displayed crystal cell rotates the tensor with the sites.
- **Scale** — Omit `scale` to set the largest semi-axis across the current structure to 0.5 Å. Every site uses the same multiplier, so relative sizes are preserved. For comparisons between structures or trajectory frames, set a fixed positive `scale` in Å per unit. Each semi-axis then has length `scale × |eigenvalue|`, with a minimum thickness of 0.1% of the longest semi-axis for picking.
- **Color** — Set `site_tensor.color` for all shells (default teal) and `element_colors` for individual elements, e.g. `{ key: 'shielding', color: '#009c99', element_colors: { C: '#8656cf' } }`. The central atom keeps its own color and shrinks to at most 30% of the ellipsoid's longest diameter.
- **Element controls** — Set `element_scales: { O: 2 }` to double the oxygen radii after scaling, or `hidden_elements: ['O']` to hide only oxygen tensors. The checkboxes leave the atoms visible.
- **Overlays** — Use `site_tensor: { key: 'shielding', overlays: [{ key: 'electric_field_gradient', color: '#ce5384' }] }`. Each property has its own scale, appearance, axis convention and label. Set `show_shell` or `show_rings` to `false` to hide either independently.
- **Opacity** — Set `opacity` between 0 and 1 (default 0.2). At zero the shell and rings disappear. The atom and any enabled principal axes remain visible.
- **Principal axes** — `show_axes: true` draws the principal axes with the same colors as the tooltip. Red, green and blue follow X, Y and Z in the selected order. Set `axis_color: 'sign'` to show positive values in blue and negative values in gold. Equal eigenvalues leave the choice of axes within their shared subspace arbitrary.
- **Anisotropy** — `anisotropy_only: true` subtracts the isotropic part $\mathrm{tr}(T)I/3$ before drawing. This reveals differences otherwise obscured by a large common shielding. The tooltip shows the isotropic value and the three signed deviations. A traceless tensor such as the example EFG is unchanged.

## Reading tensors

`convention` orders principal values and their matching directions. Shielding and chemical shifts default to Haeberlen, EFG to NQR and other properties to increasing order. Decreasing order is also available. In both NMR conventions, z has the largest absolute deviation from the mean. The smallest belongs to y in Haeberlen and x in NQR.

Hover for the full readout or set `label` to `isotropic`, `anisotropy`, `reduced_anisotropy`, `asymmetry`, `span` or `skew`. For Haeberlen-ordered deviations from the mean, reduced anisotropy is z, full anisotropy is z − (x + y)/2 and asymmetry is (y − x)/z. Span is the largest eigenvalue minus the smallest. [IUPAC](https://nmr.chem.ucsb.edu/protocols/IUPAC_2008.pdf#page=18) defines shielding skew as 3 × (mean − median)/span. Chemical shifts use the opposite numerator. Pass each non-null frame from `site_tensor_axes(sites, layer)` to `tensor_parameters(frame)` for quantities in the input unit. The frame records the property and whether the values are centered. Set `convention: 'increasing'` to request ascending values for any property. Undefined ratios display as a dash.

### Electric field gradients

The EFG tooltip shows the principal values, the signed largest deviation $V_{zz}$ and the dimensionless asymmetry $\eta_Q = (V_{xx} - V_{yy}) / V_{zz}$ in NQR order. Changing the axis order rearranges the colored values without changing these quantities.

- **Units** — Choose **EFG display** to convert between atomic units and V/Å². One [atomic unit](https://physics.nist.gov/cgi-bin/cuu/Value?auefg=) is approximately 97.173624424 V/Å². Conversion affects the tooltip and site labels. The original matrix and manual scale stay in the input unit. For a file without units, specify the source explicitly, e.g. `{ key: 'efg', unit: 'au', efg_unit: 'V/Å²' }`.
- **Quadrupolar coupling** — Select an isotope next to **C<sub>Q</sub>** to show the signed coupling $C_Q = eQV_{zz}/h$ in MHz. Try oxygen in ethanol or aluminium in the calcium aluminosilicate OUTCAR. The choices use [Pyykkö’s nuclear quadrupole moments](https://doi.org/10.1080/00268976.2018.1426131) in millibarns. Select mass numbers with `isotopes: { O: 17, Al: 27 }`. To add or override a moment independently of the selection, set `quadrupole_moments: { O: { 17: -25.58 } }`. Use `label: 'coupling'` for labels on the selected elements. No isotope is assumed.

### File conventions

MAGRES `ms` and `efg` and Extended XYZ `ms:R:9` and `efg:R:9` map to `shielding` and `electric_field_gradient`. Extended XYZ uses row-major components and accepts `ms_units` and `efg_units` in the comment. For a multi-frame XYZ or NMR OUTCAR, Structure displays the last complete geometry. Open the file in Trajectory to browse the run. ORCA reads Cartesian shielding, EFG and hyperfine blocks for the final geometry. VASP's symmetrized valence shift (`chemical_shift_valence`) excludes core and G=0 contributions. Keep it separate from absolute shielding.

To preserve the full site matrices and units when exporting, choose **JSON**. XYZ export includes scalar and vector properties only.

Missing properties, zero tensors after processing and partially occupied sites keep their usual atom geometry. While `site_tensor` is set, it takes precedence over thermal ellipsoids. Select **Off** to restore the thermal settings.
