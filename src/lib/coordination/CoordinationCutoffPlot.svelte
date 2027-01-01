<script lang="ts">
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import ViewerNotices from '#lib/layout/ViewerNotices.svelte'
  import type { FileLoadCallback } from '#lib/io/index.ts'
  import type { DataSeries, ScatterPlotOptions } from '#lib/plot/index.ts'
  import { ScatterPlot } from '#lib/plot/index.ts'
  import {
    compute_structure_entries,
    structure_drop_zone,
    to_structure_entries,
    type StructureEntry,
    type StructureInput,
    unique_entry_labels,
  } from '#lib/plot/core/structure-input.ts'
  import type { Vec2 } from '#lib/math.ts'
  import { colors } from '#lib/state.svelte.ts'
  import type { Pbc } from '#lib/structure/index.ts'
  import { coordination_vs_cutoff, site_element } from './compute-coordination.ts'

  // Dash per structure (colors encode elements), cycled past five structures
  const STRUCTURE_DASHES = [undefined, `6 3`, `2 3`, `8 3 2 3`, `12 4`]

  let {
    structures,
    cutoff_range = [1, 5],
    n_points = 50,
    element_colors = {},
    pbc,
    allow_file_drop = true,
    on_file_drop,
    loading = $bindable(false),
    loading_message = `Reading dropped file…`,
    error_msg = $bindable(),
    controls_open = $bindable(false),
    x_axis = {},
    y_axis = {},
    ...rest
  }: Omit<ScatterPlotOptions, `series`> & {
    // Structure(s) to analyze: one, a list or a `{ label: structure }` record. Dropped files are added to these.
    structures?: StructureInput
    // Smallest and largest cutoff radius in Å
    cutoff_range?: Vec2
    // Number of evenly spaced cutoffs across `cutoff_range` (1: its minimum alone)
    n_points?: number
    // `{ element: CSS color }` overrides of the element colors the lines take
    element_colors?: Record<string, string>
    // Periodic axes to image along. Defaults to each lattice's own pbc flags.
    pbc?: Pbc
    // Accept dropped structure files, which are added to the structures being plotted.
    allow_file_drop?: boolean
    // Takes over dropped files (raw content, filename, metadata): the built-in structure parsing is skipped.
    on_file_drop?: FileLoadCallback
    // True while a dropped file is being read; shows `loading_message` in the empty state.
    loading?: boolean
    // Empty-state text while `loading`
    loading_message?: string
    // Error text shown in a dismissible notice (failed file drop or structure the neighbor search rejected).
    error_msg?: string
  } = $props()

  // Raw: drops replace the list, never mutate it, and a deep proxy slows every site read
  let dropped_entries = $state.raw<StructureEntry[]>([])
  let parse_warning_msg = $state<string>()
  const drop_zone = structure_drop_zone({
    allow: () => allow_file_drop,
    on_file_drop: () => on_file_drop,
    on_structure: (structure, label) => {
      if (!structure.sites.length) throw new Error(`no sites, nothing to plot`)
      dropped_entries = [...dropped_entries, { label, structure }]
    },
    on_error: (msg) => (error_msg = msg),
    on_warning: (msg) => (parse_warning_msg = msg),
    set_loading: (val) => (loading = val),
  })

  // n_points evenly spaced cutoffs from lo to hi (just lo for one point), or why not
  const cutoffs = $derived.by((): number[] | string => {
    const [lo, hi] = cutoff_range
    if (!Number.isInteger(n_points) || n_points < 1) {
      return `n_points must be a positive integer, got ${n_points}`
    }
    if (!(lo >= 0 && hi >= lo && Number.isFinite(hi))) {
      return `cutoff_range must be [min, max] with 0 <= min <= max, got [${lo}, ${hi}]`
    }
    const n_steps = Math.max(n_points - 1, 1)
    return Array.from({ length: n_points }, (_, idx) => lo + ((hi - lo) * idx) / n_steps)
  })
  const entries = $derived(
    unique_entry_labels([...to_structure_entries(structures), ...dropped_entries]),
  )
  // One neighbor search per structure at the largest cutoff gives every cutoff's counts
  const computed = $derived(
    typeof cutoffs === `string`
      ? { entries: [], error: cutoffs }
      : compute_structure_entries(entries, (structure) =>
          coordination_vs_cutoff(structure, cutoffs, pbc),
        ),
  )
  $effect(() => {
    error_msg = computed.error
  })

  // One line per structure and element: the mean count over sites of that (majority)
  // element, bucketed like CoordinationBarPlot's by_element bars
  const series = $derived.by<DataSeries[]>(() => {
    if (typeof cutoffs === `string`) return []
    const multi = computed.entries.length > 1
    return computed.entries.flatMap(({ label, structure, data }, struct_idx) => {
      const site_elements = structure.sites.map(site_element)
      const elements = [...new Set(site_elements)].toSorted()
      return elements.map((element) => {
        const rows = data.filter((_, site_idx) => site_elements[site_idx] === element)
        return {
          x: cutoffs,
          y: cutoffs.map(
            (_, cutoff_idx) =>
              rows.reduce((sum, row) => sum + row[cutoff_idx], 0) / rows.length,
          ),
          label: element,
          ...(multi && { legend_group: label }),
          markers: `line` as const,
          line_style: {
            color: element_colors[element] ?? colors.element[element],
            dash: STRUCTURE_DASHES[struct_idx % STRUCTURE_DASHES.length],
            width: 2,
          },
        }
      })
    })
  })
</script>

<!-- one positioned root: the error floats over the plot instead of taking a grid cell -->
<div style="position: relative; height: 100%">
  {#if series.length === 0}
    <StatusMessage
      message={
        loading
          ? loading_message
          : allow_file_drop
            ? `Drag and drop structure files here to plot coordination vs cutoff`
            : `No coordination data to display`
      }
      {@attach drop_zone} />
  {:else}
    <ScatterPlot
      {...rest}
      bind:controls_open
      {series}
      x_axis={{ label: `Cutoff Distance (Å)`, ...x_axis }}
      y_axis={{ label: `Coordination Number`, ...y_axis }}
      styles={{ show_lines: true, show_points: false, ...rest.styles }}
      {@attach drop_zone} />
  {/if}
  <ViewerNotices>
    <StatusMessage bind:message={error_msg} type="error" dismissible />
    <StatusMessage bind:message={parse_warning_msg} type="warning" dismissible />
  </ViewerNotices>
</div>
