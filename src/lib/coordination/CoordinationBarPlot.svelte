<script lang="ts">
  import { plot_color } from '#lib/colors/index.ts'
  import { format_value } from '#lib/labels.ts'
  import { type Vec2, sorted_numbers } from '#lib/math.ts'
  import type { BarSites, StructurePlotProps } from '#lib/plot/bar/index.ts'
  import StructureBarPlot from '#lib/plot/bar/StructureBarPlot.svelte'
  import {
    compute_structure_entries,
    to_structure_entries,
  } from '#lib/plot/core/structure-input.ts'
  import type { StructureEntry } from '#lib/plot/core/structure-input.ts'
  import type { BarHandlerProps, BarSeries } from '#lib/plot/core/types.ts'
  import type { BondingOptions, BondingStrategy } from '#lib/structure/bonding.ts'
  import { memo_by_identity, value_key } from 'svelte-widgets/utils'
  import { colors } from '#lib/state.svelte.ts'
  import {
    compute_coordination_nums,
    coordination_bar_sites,
    coordination_data,
  } from './compute-coordination.ts'
  import type { CoordinationSplitMode } from './index.ts'

  // Series identity travels as string metadata, which StructureBarPlot turns into the tooltip
  // prefix; `element` and `structure_label` are only ever set one at a time.
  // The plot boundary widens to `unknown`: BarPlot's snippet prop is invariant in its
  // metadata type, so a narrower one here fails to satisfy it.
  type CoordinationMetadata = Record<string, string>
  type PlotMetadata = Record<string, unknown>
  type CnGroup = {
    label: string
    histogram: Map<number, number>
    color?: string
    metadata: CoordinationMetadata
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
    show_controls,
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

  // Raw: a deep proxy routed every site read of the neighbor search through proxy traps
  // (12x slower on a dropped 20k-atom file); drops replace the list, never mutate it
  let dropped_entries = $state.raw<StructureEntry[]>([])

  // Bonded across each structure's own pbc, the same call the 3D viewer makes, so
  // boundary-atom coordination matches it. A structure the neighbor search rejects (or whose
  // precomputed numbers don't fit it) is reported through error_msg rather than crashing the
  // plot. The search is memoized per structure object, so one more dropped file searches that
  // file alone.
  const coordination_of = memo_by_identity<ReturnType<typeof compute_coordination_nums>>()
  const given_entries = $derived(to_structure_entries(structures))
  // Precomputed numbers of a given entry: a lone list belongs to a lone structure
  const given_nums = (entry: StructureEntry): number[] | undefined => {
    if (!coordination_nums || !given_entries.includes(entry)) return undefined
    if (!Array.isArray(coordination_nums)) {
      // a record covers every given structure: a gap would mix in strategy-computed numbers.
      // Own keys only: a structure labelled `constructor` must not get Object's
      const nums =
        Object.hasOwn(coordination_nums, entry.label) && coordination_nums[entry.label]
      if (!nums) throw new Error(`coordination_nums has no entry for this structure`)
      return nums
    }
    if (given_entries.length === 1) return coordination_nums
    throw new Error(
      `a coordination_nums list needs one structure, got ${given_entries.length}`,
    )
  }
  const computed = $derived.by(() => {
    const result = compute_structure_entries(
      [...given_entries, ...dropped_entries],
      (structure, entry) => {
        const given = given_nums(entry)
        if (given) return coordination_data(structure, given)
        return coordination_of(structure, value_key({ strategy, bonding_options }), () =>
          compute_coordination_nums(structure, { strategy, bonding_options }),
        )
      },
    )
    // record keys naming no structure would otherwise be dropped silently
    const labels = new Set(given_entries.map((entry) => entry.label))
    const unmatched = Array.isArray(coordination_nums)
      ? []
      : Object.keys(coordination_nums ?? {}).filter((label) => !labels.has(label))
    const unmatched_msg =
      unmatched.length > 0
        ? `coordination_nums for unknown structures: ${unmatched.join(`, `)}`
        : undefined
    return {
      ...result,
      error: [result.error, unmatched_msg].filter(Boolean).join(`; `) || undefined,
    }
  })
  $effect(() => {
    error_msg = computed.error
  })

  // Adds `histogram`'s CN counts into `target`
  const add_counts = (target: Map<number, number>, histogram: Map<number, number>): void => {
    for (const [coordination_num, count] of histogram)
      target.set(coordination_num, (target.get(coordination_num) ?? 0) + count)
  }

  // Every split mode reduces to a list of CN->count histograms, one per series
  const groups = $derived.by<CnGroup[]>(() => {
    const entries_with_data = computed.entries
    if (split_mode === `by_element`) {
      // One series per element, summed across all structures
      const by_element = new Map<string, Map<number, number>>()
      for (const entry of entries_with_data) {
        for (const [element, histogram] of entry.data.cn_histogram_by_element) {
          let target = by_element.get(element)
          if (!target) by_element.set(element, (target = new Map()))
          add_counts(target, histogram)
        }
      }
      return Array.from(by_element.entries())
        .toSorted(([elem_a], [elem_b]) => elem_a.localeCompare(elem_b))
        .map(([element, histogram]) => ({
          label: element,
          histogram,
          color: element_colors[element] ?? colors.element[element],
          metadata: { element },
        }))
    }
    if (split_mode === `by_structure`) {
      return entries_with_data.map((entry) => ({
        label: entry.label,
        histogram: entry.data.cn_histogram,
        color: entry.color,
        metadata: { structure_label: entry.label },
      }))
    }
    // split_mode === `none`: every site of every structure in one series
    const combined = new Map<number, number>()
    for (const entry of entries_with_data) add_counts(combined, entry.data.cn_histogram)
    return [{ label: `All Sites`, histogram: combined, metadata: {} }]
  })

  // All series share one x axis spanning the union of their CNs so grouped bars line up. Every
  // split mode partitions the same sites, so this union equals the one over cn_histogram.
  const cns = $derived.by(() => {
    const seen = new Set(groups.flatMap((group) => [...group.histogram.keys()]))
    return sorted_numbers(seen)
  })
  const bar_series = $derived<BarSeries<PlotMetadata>[]>(
    groups.map(({ label, histogram, color, metadata }, idx) => {
      const counts = cns.map((coordination_num) => histogram.get(coordination_num) ?? 0)
      const annotate = annotate_bars && split_mode === `by_element`
      return {
        x: cns,
        y: counts,
        label,
        color: color ?? plot_color(idx),
        bar_width: 0.8,
        visible: true,
        metadata,
        ...(annotate && { labels: counts.map((count) => (count ? label : null)) }),
      }
    }),
  )

  // Axis ticks always show the minimum CN values 0-4, plus whatever the series reach
  const cn_ticks = $derived(sorted_numbers(new Set([0, 1, 2, 3, 4, ...cns])))
  // CN axis spans all ticks with half-bar margin; count axis always starts at 0
  const cn_axis = $derived({
    label: `Coordination Number`,
    format: `d`,
    range: [-0.5, (cn_ticks.at(-1) ?? 4) + 0.5] as Vec2,
    ticks: cn_ticks,
  })
  const bar_sites: BarSites = (bar) => {
    // Series metadata names the bar's element or structure (see `groups`)
    const { element, structure_label } = bar.metadata ?? {}
    return coordination_bar_sites(computed.entries, {
      coordination_num: bar.x,
      element: typeof element === `string` ? element : undefined,
      structure_label: typeof structure_label === `string` ? structure_label : undefined,
    })
  }
  const count_axis = { label: `Count`, format: `d`, range: [0, null] as [number, null] }
</script>

{#snippet cn_tooltip(info: BarHandlerProps<PlotMetadata>)}
  CN: {format_value(info.x, `.0f`)}
  <br />
  Sites: {format_value(info.y, `.0f`)}
{/snippet}

<StructureBarPlot
  {...rest}
  tooltip={rest.tooltip ?? cn_tooltip}
  {show_controls}
  bind:controls_open
  series={bar_series}
  primary_axis={cn_axis}
  value_axis={count_axis}
  subject="coordination numbers"
  empty_subject="coordination data"
  bind:dropped_entries
  bind:mode
  bind:loading
  bind:error_msg
  {bar_sites}
/>
