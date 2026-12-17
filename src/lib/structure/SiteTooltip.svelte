<script lang="ts">
  // Hovered-atom tooltip: species with occupancies and oxidation states, fractional and
  // Cartesian coordinates, bonded neighbours, then any caller rows below the built-in info
  import { format_num } from 'svelte-widgets/format'
  import { type ElementSymbol, element_by_symbol } from '#lib/element/index.ts'
  import { format_vec3 } from '#lib/labels.ts'
  import type { AtomGroups } from './atom-groups.ts'
  import type { TensorReadout } from './tensor-layers.svelte.ts'
  import { TENSOR_CONVENTIONS } from './site-tensors.ts'
  import { CanvasTooltip } from '#lib/scene/index.ts'
  import { ColorKey } from '#lib/tooltip/index.ts'
  import type { bond_neighbor_summary } from './bond-rendering.ts'
  import type { Site } from '#lib/structure/index.ts'
  import type { Snippet } from 'svelte'

  let {
    site,
    site_idx,
    species,
    atom_groups,
    species_colors,
    bond_summary,
    tensors = [],
    anchor_radius,
    extra_rows,
  }: {
    site: Site
    site_idx: number
    species: Site[`species`] // as drawn: merged split partial sites list every element
    atom_groups: AtomGroups
    species_colors: Readonly<Record<string, string>>
    bond_summary: ReturnType<typeof bond_neighbor_summary>
    tensors?: TensorReadout[]
    anchor_radius: number // includes the outer tensor shell
    extra_rows?: Snippet<[{ site: Site; site_idx: number }]>
  } = $props()
</script>

<CanvasTooltip
  position={site.xyz}
  {anchor_radius}
  avoid_spheres={(add) => {
    for (const atom of atom_groups.first_by_site.values()) {
      if (atom.site_idx !== site_idx)
        add(atom.position, 0.5 * (atom.core_radius ?? atom.radius))
    }
  }}
>
  <!-- Element symbols with occupancies for disordered sites -->
  <div class="elements" style="margin-bottom: var(--canvas-tooltip-elements-margin)">
    {#each species as { element, occu, oxidation_state: oxi_state }, idx (`${element ?? ``}-${occu ?? ``}-${oxi_state ?? ``}-${idx}`)}
      {@const element_name = element_by_symbol.get(element as ElementSymbol)?.name ?? ``}
      <span class="species">
        {#if occu !== 1}<span class="occupancy">{format_num(occu, `.3~f`)}</span>{/if}
        <ColorKey color={species_colors[element]} dot={false}
          ><strong>
            {element}{#if oxi_state != null}<sup
                >{Math.abs(oxi_state)}{oxi_state < 0 ? `−` : `+`}</sup
              >{/if}
          </strong></ColorKey
        >
        {#if element_name}<span class="elem-name">{element_name}</span>{/if}
      </span>
    {/each}
  </div>
  <div class="coordinates">abc: {format_vec3(site.abc, `.3~f`)}</div>
  <div class="coordinates">xyz: {format_vec3(site.xyz, `.3~f`)} <small>Å</small></div>
  {#each tensors as { key, values, parameters, unit, convention, anisotropy_only, axis_color, efg, isotope } (key)}
    <div class="coordinates">
      <strong>{key}{unit ? ` (${unit})` : ``}</strong>
      <small> · {TENSOR_CONVENTIONS[convention]}</small>
    </div>
    <div class="coordinates principal-values">
      {anisotropy_only ? `Deviations` : `Eigenvalues`}:
      {#each values as value, idx (idx)}
        <ColorKey color={axis_color(idx, value)}
          >{`XYZ`[idx]} {format_num(value, `.5~g`)}</ColorKey
        >
      {/each}
    </div>
    {@const asymmetry =
      parameters.asymmetry === null ? `—` : format_num(parameters.asymmetry, `.4~g`)}
    {#if efg}
      <div class="coordinates">
        V<sub>zz</sub>: {format_num(parameters.reduced_anisotropy, `.5~g`)} · η<sub>Q</sub>: {asymmetry}
        {#if parameters.coupling !== undefined}
          · C<sub>Q</sub> ({isotope}): {format_num(parameters.coupling, `.4~g`)} MHz
        {/if}
      </div>
    {:else}
      <div class="coordinates">
        Isotropic: {format_num(parameters.isotropic, `.5~g`)} · Anisotropy: {format_num(
          parameters.anisotropy,
          `.5~g`,
        )}
        · Reduced: {format_num(parameters.reduced_anisotropy, `.5~g`)}
      </div>
      <div class="coordinates">
        Asymmetry: {asymmetry}
        · Span: {format_num(parameters.span, `.5~g`)}
        · Skew: {parameters.skew === null ? `—` : format_num(parameters.skew, `.4~g`)}
      </div>
    {/if}
  {/each}
  {#if bond_summary}
    <div class="coordinates">
      Bonds: {bond_summary.count} ({#each bond_summary.by_element as [element, count], idx (element)}{idx
          ? `, `
          : ``}<ColorKey color={species_colors[element]} dot={false}>{element}</ColorKey>: {count}{/each})
    </div>
  {/if}
  {#if extra_rows}{@render extra_rows({ site, site_idx })}{/if}
</CanvasTooltip>

<style>
  .species {
    display: inline-block;
    white-space: nowrap;
    &:not(:first-child) {
      margin-left: var(--canvas-tooltip-species-gap, 0.5em);
    }
  }
  .occupancy {
    font-size: var(--canvas-tooltip-occu-font-size);
    opacity: var(--canvas-tooltip-occu-opacity);
    margin-right: var(--canvas-tooltip-occu-margin);
  }
  .elem-name {
    font-size: var(--canvas-tooltip-elem-name-font-size, 0.85em);
    opacity: var(--canvas-tooltip-elem-name-opacity, 0.7);
    margin: var(--canvas-tooltip-elem-name-margin, 0 0 0 0.3em);
    font-weight: var(--canvas-tooltip-elem-name-font-weight, normal);
  }
  .principal-values {
    display: flex;
    flex-wrap: wrap;
    gap: 0.1em 0.6em;
  }
  .coordinates {
    font-size: var(--canvas-tooltip-coords-font-size);
    margin: var(--canvas-tooltip-coords-margin);
  }
</style>
