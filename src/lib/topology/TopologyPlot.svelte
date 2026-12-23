<script lang="ts">
  import { site_element, split_series } from '#lib/coordination/compute-coordination.ts'
  import type { CoordinationSplitMode } from '#lib/coordination/index.ts'
  import { sorted_numbers } from '#lib/math.ts'
  import type { StructurePlot, StructurePlotProps } from '#lib/plot/bar/index.ts'
  import StructureBarPlot from '#lib/plot/bar/StructureBarPlot.svelte'
  import { compute_structure_entries } from '#lib/plot/core/structure-input.ts'
  import type { StructureEntry } from '#lib/plot/core/structure-input.ts'
  import { colors } from '#lib/state.svelte.ts'
  import { node_sites } from '#lib/structure/bond-graph.ts'
  import type { BondingOptions } from '#lib/structure/bonding.ts'
  import type { AnyStructure } from '#lib/structure/index.ts'
  import { memo_by_identity, value_key } from 'svelte-widgets/utils'
  import { structure_bond_graph } from './graph.ts'
  import { DEFAULT_MAX_RING_SIZE, ring_statistics } from './rings.ts'
  import { DEFAULT_SHELL_DEPTH, coordination_sequences } from './shells.ts'

  // `sequences` follow `centers`, the sites walked
  type Walk = { centers: readonly number[]; sequences: number[][] }
  // One series of shell sizes: summed over its `n_sites` sites, listed per structure
  type SequenceGroup = ReturnType<typeof split_series> & {
    sums: number[]
    n_sites: number
    centers: Map<StructureEntry, number[]>
  }

  let {
    // `shells` plots coordination sequences (atoms per shell of bond steps), `rings` the rings of each size.
    kind = `shells`,
    // Bonding strategy deciding which atom pairs are bonded.
    strategy = `electroneg_ratio`,
    // The strategy's options (max_distance_ratio, pair_cutoffs, ...), as the 3D scene bonds with.
    bonding_options,
    // Replace two-bonded bridges (the O of Si-O-Si) by a bond between their neighbors.
    contract_bridges = false,
    // `shells`: number of shells to walk out from each site.
    depth = DEFAULT_SHELL_DEPTH,
    // `shells`: series split, `by_element` (averaged over structures), `by_structure`, or `none` for all sites in one series.
    split_mode = `by_element`,
    // `shells`: sites to plot one series each instead of `split_mode`'s averages, e.g. a viewer's selection.
    site_indices,
    // `shells`: `{ element: CSS color }` overrides of the element colors `by_element` bars take.
    element_colors = {},
    // `rings`: largest ring to look for, in atoms. Cost grows steeply with it in densely bonded structures.
    max_size = DEFAULT_MAX_RING_SIZE,
    // `rings`: `counts` plots rings per cell, `per_atom` divides by the cell's bonded atoms so structures of different size compare.
    normalize = `counts`,
    mode = $bindable(`grouped`),
    controls_open = $bindable(false),
    ...rest
  }: StructurePlotProps & {
    kind?: `shells` | `rings`
    bonding_options?: BondingOptions
    contract_bridges?: boolean
    depth?: number
    split_mode?: CoordinationSplitMode
    site_indices?: readonly number[]
    element_colors?: Record<string, string>
    max_size?: number
    normalize?: `counts` | `per_atom`
  } = $props()

  const bonding = $derived({ strategy, bonding_options, contract_bridges })
  // Kept with the structure, as its ring counts are, so only what changed is walked again
  const graph_of = (structure: AnyStructure) => structure_bond_graph(structure, bonding)
  const walk_of = memo_by_identity<Walk>()

  function shell_plot(inputs: StructureEntry[]): StructurePlot {
    const { entries, error } = compute_structure_entries(inputs, (structure) =>
      walk_of(structure, value_key({ ...bonding, depth, site_indices }), () => {
        const graph = graph_of(structure)
        // every bonded atom once: split partial sites share one sequence
        const centers = site_indices ?? node_sites(graph)
        return { centers, sequences: coordination_sequences(graph, depth, centers) }
      }),
    )
    const shell_nums = Array.from({ length: depth }, (_unused, idx) => idx + 1)
    const by_label = new Map<string, SequenceGroup>()
    for (const entry of entries) {
      const { structure, label, data } = entry
      for (const [idx, site_idx] of data.centers.entries()) {
        const element = site_element(structure.sites[site_idx])
        let series: ReturnType<typeof split_series>
        if (site_indices) {
          const site = `${element}${site_idx + 1}`
          const name = entries.length > 1 ? `${label} ${site}` : site
          series = { label: name, metadata: { site: name } }
        } else {
          const color = element_colors[element] ?? colors.element[element]
          series = split_series(split_mode, element, entry, color)
        }
        let group = by_label.get(series.label)
        if (!group) {
          group = { ...series, sums: shell_nums.map(() => 0), n_sites: 0, centers: new Map() }
          by_label.set(series.label, group)
        }
        group.n_sites++
        for (const [shell, size] of data.sequences[idx].entries()) group.sums[shell] += size
        const centers = group.centers.get(entry)
        if (centers) centers.push(site_idx)
        else group.centers.set(entry, [site_idx])
      }
    }
    const listed = [...by_label.values()]
    const groups =
      split_mode === `by_element` && !site_indices
        ? listed.toSorted((group_1, group_2) => group_1.label.localeCompare(group_2.label))
        : listed
    return {
      error,
      subject: `coordination sequences`,
      series: groups.map(({ sums, n_sites, centers: _centers, ...group }) => ({
        ...group,
        x: shell_nums,
        y: sums.map((sum) => sum / n_sites),
        bar_width: 0.8,
      })),
      // the sites a bar averages over
      bar_sites: ({ series_idx }) =>
        [...(groups[series_idx]?.centers ?? [])].map(([entry, centers]) => ({
          label: entry.label,
          structure: entry.structure,
          site_indices: centers,
        })),
      primary_axis: {
        label: `Shell`,
        format: `d`,
        range: [0.5, depth + 0.5],
        ticks: shell_nums,
      },
      value_axis: { label: `Atoms`, format: `~s`, range: [0, null] },
    }
  }

  function ring_plot(inputs: StructureEntry[]): StructurePlot {
    const { entries, error } = compute_structure_entries(inputs, (structure) =>
      ring_statistics(graph_of(structure), max_size),
    )
    // one x axis over every ring size any structure holds, so grouped bars line up
    const found = entries.flatMap(({ data }) => [...data.ring_counts.keys()])
    const sizes = sorted_numbers(new Set(found))
    const largest = sizes.at(-1) ?? 3
    const per_atom = normalize === `per_atom`
    return {
      error,
      subject: `ring statistics`,
      empty_subject: `rings of up to ${max_size} atoms`,
      series: sizes.length
        ? entries.map(({ label, color, data }) => {
            // a structure without bonded atoms has no rings to scale
            const scale = per_atom ? 1 / Math.max(data.per_site.size, 1) : 1
            const y = sizes.map((size) => (data.ring_counts.get(size) ?? 0) * scale)
            const metadata = entries.length > 1 ? { structure_label: label } : {}
            return { x: sizes, y, label, color, metadata, bar_width: 0.8 }
          })
        : [],
      // the sites on a ring of the hovered size
      bar_sites: ({ series_idx, x }) => {
        const entry = entries[series_idx]
        if (!entry) return []
        const site_idxs = [...entry.data.per_site].flatMap(([site_idx, counts]) =>
          counts.has(x) ? [site_idx] : [],
        )
        return [{ label: entry.label, structure: entry.structure, site_indices: site_idxs }]
      },
      primary_axis: {
        label: `Ring Size (atoms)`,
        format: `d`,
        range: [2.5, largest + 0.5],
        ticks: Array.from({ length: largest - 2 }, (_unused, idx) => 3 + idx),
      },
      value_axis: {
        label: per_atom ? `Rings per Atom` : `Rings per Cell`,
        format: per_atom ? `.3~g` : `d`,
        range: [0, null],
      },
    }
  }

  const plot = (entries: StructureEntry[]) =>
    kind === `rings` ? ring_plot(entries) : shell_plot(entries)
</script>

<StructureBarPlot {...rest} {plot} bind:mode bind:controls_open />
