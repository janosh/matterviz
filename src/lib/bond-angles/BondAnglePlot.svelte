<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import type { StructurePlot, StructurePlotProps } from '#lib/plot/bar/index.ts'
  import StructureBarPlot from '#lib/plot/bar/StructureBarPlot.svelte'
  import { compute_structure_entries } from '#lib/plot/core/structure-input.ts'
  import type { StructureEntry } from '#lib/plot/core/structure-input.ts'
  import type { BarHandlerProps } from '#lib/plot/core/types.ts'
  import type { BondingOptions } from '#lib/structure/bonding.ts'
  import { memo_by_identity, to_error, value_key } from 'svelte-widgets/utils'
  import {
    bin_bond_angles,
    bond_angle_bin_sites,
    compute_bond_angles,
    BOND_ANGLE_DEFAULT_BIN_WIDTH,
    MAX_BOND_ANGLE,
  } from './compute-bond-angles.ts'
  import type { BondAngleNormalizeMode, BondAngleSplitMode } from './index.ts'
  import { type BondAngleMetadata, to_angle_bar_series } from './series.ts'

  let {
    // Bonding strategy deciding which atom pairs count as neighbors (`electroneg_ratio` or `explicit_only`).
    strategy = `electroneg_ratio`,
    // The strategy's options (max_distance_ratio, pair_cutoffs, ...), as the 3D scene bonds with.
    bonding_options,
    // Series split: `by_triplet` (neighbor-center-neighbor elements), `by_structure`, or `none` for one combined histogram.
    split_mode = `by_triplet`,
    // `counts` plots raw angle counts, `density` divides by bin width and total so structures of different size compare.
    normalize = `counts`,
    // Histogram bin width in degrees (must be in (0, 180]).
    bin_width = BOND_ANGLE_DEFAULT_BIN_WIDTH,
    // Only these elements may be the central atom of an angle. Unset allows any.
    center_elements,
    // Only these elements may be the two outer atoms of an angle. Unset allows any.
    neighbor_elements,
    mode = $bindable(`grouped`),
    // True while a dropped file is being read; shows the loading message in the empty state.
    loading = $bindable(false),
    // Error text shown in a dismissible notice, e.g. a failed file drop or a structure the neighbor search rejected.
    error_msg = $bindable(),
    controls_open = $bindable(false),
    ...rest
  }: StructurePlotProps & {
    bonding_options?: BondingOptions
    split_mode?: BondAngleSplitMode
    normalize?: BondAngleNormalizeMode
    bin_width?: number
    center_elements?: readonly string[]
    neighbor_elements?: readonly string[]
  } = $props()

  // A structure the neighbor search rejects is reported, not thrown through the render. The
  // search is memoized per structure object, so a new bin width re-bins an unchanged triplet
  // list and one more dropped file searches that file alone.
  const opts = $derived({ strategy, bonding_options, center_elements, neighbor_elements })
  const angles_of = memo_by_identity<ReturnType<typeof compute_bond_angles>>()
  const plot = (entries: StructureEntry[]): StructurePlot => {
    const computed = compute_structure_entries(entries, (structure) =>
      angles_of(structure, value_key(opts), () => compute_bond_angles(structure, opts)),
    )
    let { error } = computed
    let binned: Parameters<typeof to_angle_bar_series>[0] = []
    // resolve_angle_bins throws for a bin_width outside (0, 180], and bin_width is public
    try {
      binned = computed.entries.map((entry) => ({
        ...entry,
        data: bin_bond_angles(entry.data, {
          bin_width,
          split_by_triplet: split_mode === `by_triplet`,
        }),
      }))
    } catch (exc) {
      error ??= to_error(exc).message
    }
    return {
      error,
      subject: `bond angles`,
      series: to_angle_bar_series(binned, split_mode, normalize),
      primary_axis: { label: `Bond Angle (°)`, range: [0, MAX_BOND_ANGLE] },
      value_axis: {
        label: normalize === `density` ? `Density (1/°)` : `Count`,
        range: [0, null],
      },
      // Per structure behind a bar: its angles' centre atoms (site_indices) and bonded outer
      // atoms (neighbor_indices). bar_idx is the angle bin: every series shares one binning
      bar_sites: ({ bar_idx, metadata }) => {
        const { structure_label, triplet } = metadata ?? {}
        return computed.entries
          .filter(
            ({ label }) => typeof structure_label !== `string` || label === structure_label,
          )
          .map(({ label, structure, data }) => ({
            label,
            structure,
            ...bond_angle_bin_sites(data, {
              bin_width,
              bin_idx: bar_idx,
              triplet: typeof triplet === `string` ? triplet : undefined,
            }),
          }))
      },
    }
  }
</script>

{#snippet angle_tooltip(info: BarHandlerProps<BondAngleMetadata>)}
  {@const half_width = (info.metadata?.bin_width ?? bin_width) / 2}
  {format_num(info.x - half_width, `.1f`)}–{format_num(info.x + half_width, `.1f`)}
  <small>°</small>
  <br />
  {normalize === `density` ? `Density` : `Angles`}: {format_num(
    info.y,
    normalize === `density` ? `.4~f` : `.0f`,
  )}
{/snippet}

<StructureBarPlot
  {...rest}
  {plot}
  tooltip={rest.tooltip ?? angle_tooltip}
  bind:mode
  bind:loading
  bind:error_msg
  bind:controls_open
/>
