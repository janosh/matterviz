<script lang="ts">
  import { sorted_numbers } from '#lib/math.ts'
  import type { StructurePlot, StructurePlotProps } from '#lib/plot/bar/index.ts'
  import StructureBarPlot from '#lib/plot/bar/StructureBarPlot.svelte'
  import {
    compute_structure_entries,
    to_structure_entries,
  } from '#lib/plot/core/structure-input.ts'
  import type { StructureEntry } from '#lib/plot/core/structure-input.ts'
  import type { BondingOptions, BondingStrategy } from '#lib/structure/bonding.ts'
  import { memo_by_identity, value_key } from 'svelte-widgets/utils'
  import { colors } from '#lib/state.svelte.ts'
  import {
    compute_coordination_nums,
    coordination_bar_sites,
    coordination_data,
    split_series,
  } from './compute-coordination.ts'
  import type { CoordinationData } from './compute-coordination.ts'
  import type { CoordinationSplitMode } from './index.ts'

  // One series: its CN->count histogram and, split by_structure, the entry it counts
  type CnGroup = ReturnType<typeof split_series> & {
    histogram: Map<number, number>
    source?: StructureEntry & { data: CoordinationData }
  }

  let {
    // Structure(s) to analyze: one, a list or a `{ label: structure }` record. Dropped files are added to these.
    structures,
    // Bonding strategy deciding which atom pairs count as neighbors (`electroneg_ratio` or `explicit_only`), or a cutoff radius in Å counting every neighbor within it (bonding_options then unused).
    strategy = `electroneg_ratio`,
    // The strategy's options (max_distance_ratio, pair_cutoffs, ...), as the 3D scene bonds with.
    bonding_options,
    // Precomputed per-site coordination numbers (e.g. from another library), used instead of `strategy`: a list for a lone structure, or a `{ label: list }` record covering every label of `structures` (dropped files are still computed).
    coordination_nums,
    // Series split: `by_element` (summed over structures), `by_structure`, or `none` for all sites in one series.
    split_mode = `by_element`,
    // `{ element: CSS color }` overrides of the element colors `by_element` bars take.
    element_colors = {},
    // Label each non-empty `by_element` bar with its element symbol.
    annotate_bars = false,
    mode = $bindable(`grouped`),
    // True while a dropped file is being read; shows the loading message in the empty state.
    loading = $bindable(false),
    // Error text shown in a dismissible notice, e.g. a failed file drop or a structure the neighbor search rejected.
    error_msg = $bindable(),
    controls_open = $bindable(false),
    ...rest
  }: Omit<StructurePlotProps, `strategy`> & {
    strategy?: BondingStrategy | number
    bonding_options?: BondingOptions
    coordination_nums?: number[] | Record<string, number[]>
    split_mode?: CoordinationSplitMode
    element_colors?: Record<string, string>
    annotate_bars?: boolean
  } = $props()

  // Bonded across each structure's own pbc, the same call the 3D viewer makes, so
  // boundary-atom coordination matches it. A structure the neighbor search rejects (or whose
  // precomputed numbers don't fit it) is reported through error_msg rather than crashing the
  // plot. The search is memoized per structure object, so one more dropped file searches that
  // file alone.
  const coordination_of = memo_by_identity<ReturnType<typeof compute_coordination_nums>>()
  // Precomputed numbers of a given entry: a lone list belongs to a lone structure, a record
  // covers every given one (a gap would mix in strategy-computed numbers). Own keys only: a
  // structure labelled `constructor` must not get Object's
  const given_nums = (
    entry: StructureEntry,
    given: StructureEntry[],
  ): number[] | undefined => {
    if (!coordination_nums || !given.includes(entry)) return undefined
    if (Array.isArray(coordination_nums)) {
      if (given.length === 1) return coordination_nums
      throw new Error(`a coordination_nums list needs one structure, got ${given.length}`)
    }
    const nums =
      Object.hasOwn(coordination_nums, entry.label) && coordination_nums[entry.label]
    if (!nums) throw new Error(`coordination_nums has no entry for this structure`)
    return nums
  }

  const plot = (entries: StructureEntry[]): StructurePlot => {
    // dropped files follow the given structures
    const given = entries.slice(0, to_structure_entries(structures).length)
    const computed = compute_structure_entries(entries, (structure, entry) => {
      const nums = given_nums(entry, given)
      if (nums) return coordination_data(structure, nums)
      return coordination_of(structure, value_key({ strategy, bonding_options }), () =>
        compute_coordination_nums(structure, { strategy, bonding_options }),
      )
    })
    // record keys naming no structure would otherwise be dropped silently
    const unknown = Array.isArray(coordination_nums)
      ? []
      : Object.keys(coordination_nums ?? {}).filter(
          (label) => !given.some((entry) => entry.label === label),
        )
    const errors = [
      computed.error,
      unknown.length && `coordination_nums for unknown structures: ${unknown.join(`, `)}`,
    ]
    // Every split mode reduces to CN->count histograms, one per series. by_structure keys by
    // entry, not label: two dropped files of one name stay two series
    const by_key = new Map<unknown, CnGroup>()
    for (const entry of computed.entries) {
      const source = split_mode === `by_structure` ? entry : undefined
      for (const [element, histogram] of entry.data.cn_histogram_by_element) {
        const color = element_colors[element] ?? colors.element[element]
        const series = split_series(split_mode, element, entry, color)
        const key = source ?? series.label
        let group = by_key.get(key)
        if (!group) by_key.set(key, (group = { ...series, histogram: new Map(), source }))
        for (const [coordination_num, count] of histogram) {
          const total = (group.histogram.get(coordination_num) ?? 0) + count
          group.histogram.set(coordination_num, total)
        }
      }
    }
    const listed = [...by_key.values()]
    const groups =
      split_mode === `by_element`
        ? listed.toSorted((group_1, group_2) => group_1.label.localeCompare(group_2.label))
        : listed
    // All series share one x axis spanning the union of their CNs so grouped bars line up
    const cns = sorted_numbers(
      new Set(groups.flatMap(({ histogram }) => [...histogram.keys()])),
    )
    // Axis ticks always show the minimum CN values 0-4, plus whatever the series reach
    const cn_ticks = sorted_numbers(new Set([0, 1, 2, 3, 4, ...cns]))
    const annotate = annotate_bars && split_mode === `by_element`
    return {
      error: errors.filter(Boolean).join(`; `) || undefined,
      subject: `coordination numbers`,
      empty_subject: `coordination data`,
      series: groups.map(({ histogram, source: _source, ...group }) => {
        const counts = cns.map((coordination_num) => histogram.get(coordination_num) ?? 0)
        const labels = counts.map((count) => (count ? group.label : null))
        return { ...group, x: cns, y: counts, bar_width: 0.8, ...(annotate && { labels }) }
      }),
      // CN axis spans all ticks with half-bar margin; count axis always starts at 0
      primary_axis: {
        label: `Coordination Number`,
        format: `d`,
        range: [-0.5, (cn_ticks.at(-1) ?? 4) + 0.5],
        ticks: cn_ticks,
      },
      value_axis: { label: `Count`, format: `d`, range: [0, null] },
      // A by_structure series counts its own entry's sites, the others every entry's sites of
      // the element its metadata names (see split_series)
      bar_sites: ({ x, series_idx, metadata }) => {
        const { source } = groups[series_idx]
        const { element } = metadata ?? {}
        return coordination_bar_sites(source ? [source] : computed.entries, {
          coordination_num: x,
          element: typeof element === `string` ? element : undefined,
        })
      },
    }
  }
</script>

<StructureBarPlot
  {...rest}
  {structures}
  {plot}
  bind:mode
  bind:loading
  bind:error_msg
  bind:controls_open
/>
