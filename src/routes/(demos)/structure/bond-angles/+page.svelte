<script lang="ts">
  import LazyMount from 'svelte-widgets/LazyMount.svelte'
  import type { Crystal } from '#lib'
  import { SETTINGS_CONFIG } from '#lib/settings.ts'
  import type { BondAngleNormalizeMode, BondAngleSplitMode } from '#lib/bond-angles/index.ts'
  import {
    BondAnglePlot,
    BOND_ANGLE_DEFAULT_BIN_WIDTH,
    BOND_ANGLE_NORMALIZE_MODES,
    BOND_ANGLE_SPLIT_MODES,
  } from '#lib/bond-angles/index.ts'
  import FilePicker from '#lib/FilePicker.svelte'
  import { highlight_site_union } from '#lib/plot/core/structure-input.ts'
  import { Structure } from '#lib/structure/index.ts'
  import type { BondingStrategy } from '#lib/structure/bonding.ts'
  import { structure_files, structure_map } from '#site/structures.ts'
  import EnumSelect from '../../EnumSelect.svelte'
  import StructurePicker, { labeled_structures } from '../../StructurePicker.svelte'

  const { value: default_strategy, enum: strategy_options = {} } =
    SETTINGS_CONFIG.structure.bonding_strategy

  // Zr16Bi16O56 spans several coordination environments, so its ADF shows well separated
  // tetrahedral, octahedral and cubic angle families
  let single_id = $state(`mp-756175`)
  let single_strategy = $state<BondingStrategy>(default_strategy)
  let single_split_mode = $state<BondAngleSplitMode>(`by_triplet`)
  let bin_width = $state(BOND_ANGLE_DEFAULT_BIN_WIDTH)

  const single_struct = $derived<Crystal | null>(structure_map.get(single_id) ?? null)
  const single_scene_props = $derived({ bonding_strategy: single_strategy })

  let selected_ids = $state([`mp-1`, `mp-2`, `mp-1234`])
  let multi_normalize = $state<BondAngleNormalizeMode>(`density`)
  let multi_strategy = $state<BondingStrategy>(default_strategy)

  const selected_structures = $derived(labeled_structures(selected_ids))

  let single_highlight = $state<number[]>([])
</script>

<h1 id="bond-angle-distributions-adf">Bond-Angle Distributions (ADF)</h1>

<p class="demo-intro">
  Periodic image atoms are included in the bond search, so boundary sites remain correctly
  coordinated. Hover a bar to highlight the atoms forming its angles.
</p>

<div class="bleed-1400">
  <h2 id="single-structure">Single Structure</h2>

  <div class="demo-controls">
    <EnumSelect label="Strategy" options={strategy_options} bind:value={single_strategy} />
    <EnumSelect
      label="Split Mode"
      options={BOND_ANGLE_SPLIT_MODES}
      bind:value={single_split_mode}
    />
    <label>
      Bin width:
      <input type="range" min="0.5" max="10" step="0.5" bind:value={bin_width} />
      <span class="demo-value">{bin_width}°</span>
    </label>
  </div>

  <StructurePicker bind:selected={single_id} />

  <LazyMount label="Single Structure" class="demo-2col" style="margin-block: 2em">
    {#if single_struct}
      <BondAnglePlot
        structures={single_struct}
        strategy={single_strategy}
        split_mode={single_split_mode}
        {bin_width}
        style="height: 500px"
        on_sites_hover={(highlights) =>
          (single_highlight = highlight_site_union(highlights?.[0]))}
      />
      <Structure
        structure={single_struct}
        bind:highlighted_sites={single_highlight}
        scene_props={single_scene_props}
        style="height: 500px"
      />
    {/if}
  </LazyMount>

  <h2 id="compare-structures">Compare Structures</h2>
  <p>
    Density normalization gives each structure unit area for cell-size-independent comparison.
  </p>

  <div class="demo-controls">
    <EnumSelect label="Strategy" options={strategy_options} bind:value={multi_strategy} />
    <EnumSelect
      label="Normalization"
      options={BOND_ANGLE_NORMALIZE_MODES}
      bind:value={multi_normalize}
    />
  </div>

  <StructurePicker bind:selected={selected_ids} />

  <LazyMount label="Compare Structures">
    <BondAnglePlot
      structures={selected_structures}
      strategy={multi_strategy}
      split_mode="by_structure"
      normalize={multi_normalize}
      {bin_width}
      style="height: 500px"
    />
  </LazyMount>

  <h2 id="try-your-own-structure">Try Your Own Structure</h2>
  <FilePicker files={structure_files} show_category_filters style="margin-bottom: 1em" />
  <LazyMount label="Try Your Own Structure">
    <BondAnglePlot structures={{}} split_mode="by_triplet" style="height: 500px" />
  </LazyMount>
</div>

<style>
  p {
    text-align: center;
  }
</style>
