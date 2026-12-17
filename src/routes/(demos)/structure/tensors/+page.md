# Site tensor ellipsoids

Solid spheres show atoms. Translucent shells show site tensors, with rings tracing the three principal planes. Choose **All** to recolor every shell or use an element's swatch to change just that element. Turn on **Principal axes** to see positive (blue) and negative (gold) values.

Compare magnetic shielding, electric field gradients (EFG) and polarizability in two molecules and a crystal. All three datasets use illustrative values in arbitrary units.

```svelte example
<script lang="ts">
  import {
    make_site,
    Structure,
    TensorColors,
    tensor_from_pas,
    TENSOR_SHELL_OPACITY,
  } from 'matterviz'
  import type { AnyStructure, StructureSettings } from 'matterviz'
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
    'Sulfur dioxide (SO₂)': { structure: sulfur_dioxide, direction: [0, 0, 1] },
    // The carbon shielding anisotropy is a disc seen edge-on along z.
    'Formaldehyde (CH₂O)': { structure: formaldehyde, direction: [0.7, 0, 1] },
    'Rutile (TiO₂)': { structure: rutile, direction: [1, 0.6, 2] },
  }
  const [initial] = Object.keys(examples)
  let selected = $state(initial)
  let manual_scale = $state(0.2)
  const scene_props = $state<StructureSettings>({
    site_tensor: { key: `shielding`, element_colors: { C: `#8656cf`, Ti: `#e47b19` } },
    camera_direction: examples[initial].direction,
    bond_thickness: 0.04,
    show_polyhedra: `never`,
    initial_zoom: 40,
  })
  const tensor = $derived(scene_props.site_tensor)
  function toggle_auto(automatic: boolean) {
    if (!tensor) return
    if (tensor.scale !== undefined) manual_scale = tensor.scale
    tensor.scale = automatic ? undefined : manual_scale
  }
</script>

<div class="tensor-controls">
  <div>
    <label>
      Structure
      <select
        value={selected}
        onchange={({ currentTarget }) => {
          selected = currentTarget.value
          scene_props.camera_direction = examples[selected].direction
        }}
      >
        {#each Object.keys(examples) as name (name)}
          <option value={name}>{name}</option>
        {/each}
      </select>
    </label>
    <label>
      Tensor
      <select
        value={tensor?.key ?? ``}
        onchange={({ currentTarget: { value } }) =>
          (scene_props.site_tensor = value ? { ...tensor, key: value } : undefined)}
      >
        <option value="">Off</option>
        <option value="shielding">Magnetic shielding</option>
        <option value="electric_field_gradient">Electric field gradient</option>
        <option value="polarizability">Polarizability</option>
      </select>
    </label>
  </div>
  {#if tensor}
    <div>
      <div class="shell-colors">
        Color
        <TensorColors
          structure={examples[selected].structure}
          {tensor}
          onchange={(colors) => Object.assign(tensor, colors)}
        />
      </div>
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
    <div>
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
            min="0.1"
            max="0.25"
            step="0.01"
            bind:value={tensor.scale}
          />
          <span>{tensor.scale} Å per unit</span>
        {/if}
      </div>
    </div>
  {/if}
</div>
{#key selected}
  <Structure structure={examples[selected].structure} {scene_props} style="height: 400px" />
{/key}

<style>
  .tensor-controls > div {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5em 1em;
    margin-bottom: 0.5em;
    label,
    .shell-colors {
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

## Input and scale

Add a 3×3 matrix to `site.properties`, then select it under **Appearance → Site tensors** in the viewer or pass `scene_props={{ site_tensor: { key: 'electric_field_gradient' } }}`. Use the property name from your data. The picker excludes thermal displacement tensors and keys with inconsistent shapes.

- **Cartesian tensor** — Store a finite 3×3 array in `site.properties[key]` in the same frame as `site.xyz`. The viewer diagonalizes the symmetric part $(T + T^\mathsf{T})/2$.
- **Principal-axis system** — `tensor_from_pas(values, vectors)` takes three signed values and their orthonormal Cartesian directions as the **columns** of a 3×3 matrix. Either handedness and any matching order work. The helper returns a Cartesian tensor so changing the displayed crystal cell rotates the tensor with the sites.
- **Scale** — Omit `scale` to set the largest semi-axis across the current structure to 0.5 Å. Every site uses the same multiplier, so relative sizes are preserved. For comparisons between structures or trajectory frames, set a fixed positive `scale` in Å per unit. Each semi-axis then has length `scale × |eigenvalue|`, with a minimum thickness of 0.1% of the longest semi-axis for picking.
- **Color** — Set `site_tensor.color` for all shells (default teal) and `element_colors` for individual elements, e.g. `{ key: 'shielding', color: '#009c99', element_colors: { C: '#8656cf' } }`. The central atom keeps its own color and shrinks to at most 30% of the ellipsoid's longest diameter.
- **Opacity** — Set `opacity` between 0 and 1 (default 0.2). At zero the shell and rings disappear. The atom and any enabled principal axes remain visible.
- **Principal axes** — `show_axes: true` draws a tip-to-tip overlay through each ellipsoid. Blue marks positive principal values and gold marks negative ones. Equal eigenvalues leave the choice of axes within their shared subspace arbitrary.
- **Anisotropy** — `anisotropy_only: true` subtracts the isotropic part $\mathrm{tr}(T)I/3$ before drawing. This reveals differences otherwise obscured by a large common shielding. The tooltip shows the isotropic value and the three signed deviations. A traceless tensor such as the example EFG is unchanged.

Missing properties, zero tensors after processing and partially occupied sites keep their usual atom geometry. While `site_tensor` is set, it takes precedence over thermal ellipsoids. Select **Off** to restore the thermal settings.
