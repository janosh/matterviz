<script lang="ts">
  import type { BarPlotOptions } from '#lib/plot/index.ts'
  // Shell shared by the bar plots that histogram one-or-many structures (#lib/bond-angles,
  // #lib/coordination, #lib/topology): the structures and files dropped onto them, the error
  // notice, the empty state and the orientation-dependent axis merge. Callers own the maths:
  // their `plot` turns the entries into series and axes.
  // Internal: apps use BondAnglePlot, CoordinationBarPlot, StructureTypePlot or TopologyPlot.
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import ViewerNotices from '#lib/layout/ViewerNotices.svelte'
  import type { FileLoadCallback } from '#lib/io/index.ts'
  import type {
    AxisConfig,
    BarHandlerProps,
    BarSeries,
    Orientation,
  } from '#lib/plot/core/types.ts'
  import { on_change } from '#lib/plot/core/interactions.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { plot_color } from '#lib/colors/index.ts'
  import { format_value } from '#lib/labels.ts'
  import { structure_drop_zone, to_structure_entries } from '#lib/plot/core/structure-input.ts'
  import type {
    StructureEntry,
    StructureInput,
    StructureSiteHighlight,
  } from '#lib/plot/core/structure-input.ts'
  import type { TooltipProp } from '#lib/tooltip/index.ts'
  import BarPlot from './BarPlot.svelte'

  let {
    structures,
    plot,
    tooltip,
    on_entries,
    mode = $bindable(`grouped`),
    orientation = $bindable(`vertical` as Orientation),
    x_axis = {},
    y_axis = {},
    allow_file_drop = true,
    on_file_drop,
    loading = $bindable(false),
    loading_message = `Reading dropped file…`,
    error_msg = $bindable(),
    show_controls,
    controls_open = $bindable(false),
    on_bar_change,
    on_sites_hover,
    display: display_prop = {},
    ...rest
  }: Omit<BarPlotOptions, `tooltip`> & {
    // Structure(s) to analyze: one, a list or a `{ label: structure }` record. Dropped files are added to these.
    structures?: StructureInput
    // The caller's analysis of those structures, dropped ones last
    plot: (entries: StructureEntry[]) => {
      // Not generic over the metadata type: BarPlot's snippet prop is invariant in it, so a
      // narrower Metadata fails to satisfy Snippet<[BarHandlerProps<Record<string, unknown>>]>.
      // Callers keep their metadata fields optional, which makes both directions assignable.
      // A series without a color takes the palette's.
      series: BarSeries<Record<string, unknown>>[]
      // The quantity being histogrammed (bond angle, coordination number) and the count axis.
      // Which one lands on x and which on y follows `orientation`.
      primary_axis: AxisConfig
      value_axis: AxisConfig
      // Fills `Drag and drop structure files here to compute ${subject}` and, unless
      // `empty_subject` overrides it, `No ${subject} to display`
      subject: string
      empty_subject?: string
      // The structures the analysis rejected, for the error notice. A caller that reports
      // through `error_msg` itself leaves the key out.
      error?: string
      // The sites a bar counts, per structure it draws from: backs on_sites_hover, which fires
      // alongside on_bar_change with null once the pointer leaves
      bar_sites?: (bar: BarHover) => StructureSiteHighlight[]
    }
    // Rendered after the series identity: every STRING-valued metadata field of the hovered
    // bar is emitted as a `value —` prefix, in insertion order, so callers stop repeating
    // the same {#if element}/{#if structure_label} pair. Numeric metadata (bin_width) is left
    // to the caller. Unset names the bar's x and y by their axis labels, false hides the tooltip.
    tooltip?: TooltipProp<BarHandlerProps<Record<string, unknown>>>
    // Told the entries as they change, for a caller that analyzes them outside `plot`
    on_entries?: (entries: StructureEntry[]) => void
    x_axis?: AxisConfig
    y_axis?: AxisConfig
    allow_file_drop?: boolean
    on_file_drop?: FileLoadCallback
    loading?: boolean
    // Empty-state text while `loading`; wrappers that compute asynchronously name their job
    loading_message?: string
    error_msg?: string
    // on_bar_hover, but only when the hovered bar changes (BarPlot reports every pointer move)
    on_bar_change?: BarPlotOptions[`on_bar_hover`]
    on_sites_hover?: (highlights: StructureSiteHighlight[] | null) => void
  } = $props()
  type BarHover = NonNullable<Parameters<NonNullable<BarPlotOptions[`on_bar_hover`]>>[0]>

  // Structures parsed out of dropped files, prepended as they arrive. Raw: a deep proxy routed
  // every site read of a neighbor search through proxy traps (12x slower on a dropped 20k-atom
  // file); drops replace the list, never mutate it
  let dropped_entries = $state.raw<StructureEntry[]>([])
  // Labels made unique (`name (2)`), as by_structure series, legends and highlights go by
  // them: two dropped files of one name stay two structures. Numbered oldest first, so a later
  // drop never renames an earlier one
  const entries = $derived.by(() => {
    const given = to_structure_entries(structures)
    const used = new Set<string>()
    const labelled = [...given, ...dropped_entries.toReversed()].map((entry) => {
      let label = entry.label
      for (let count = 2; used.has(label); count++) label = `${entry.label} (${count})`
      used.add(label)
      return label === entry.label ? entry : { ...entry, label }
    })
    return [...labelled.slice(0, given.length), ...labelled.slice(given.length).toReversed()]
  })
  $effect(() => on_entries?.(entries))
  const shown = $derived(plot(entries))
  const series = $derived(
    shown.series.map((bars, idx) => ({ ...bars, color: bars.color ?? plot_color(idx) })),
  )
  // A failure rides back from `plot` because a $derived may not write to a prop
  $effect(() => {
    if (`error` in shown) error_msg = shown.error
  })
  let dragover = $state(false)
  const is_horizontal = $derived(orientation === `horizontal`)
  // The caller's x_axis/y_axis override the screen axis the orientation puts each analysis
  // axis on, also in the tooltip
  const plot_x_axis = $derived({
    ...(is_horizontal ? shown.value_axis : shown.primary_axis),
    ...x_axis,
    label_shift: (is_horizontal ? y_axis : x_axis).label_shift,
  })
  const plot_y_axis = $derived({
    ...(is_horizontal ? shown.primary_axis : shown.value_axis),
    ...y_axis,
    label_shift: { x: 2, ...(is_horizontal ? x_axis : y_axis).label_shift },
  })
  // the zero line along the value axis by default; the caller's display settings win
  let display = $derived({
    x_zero_line: is_horizontal,
    y_zero_line: !is_horizontal,
    ...display_prop,
  })

  // The latest drop's recoverable parse warnings, one dismissible notice
  let parse_warning_msg = $state<string>()
  const drop_zone = structure_drop_zone({
    allow: () => allow_file_drop,
    on_file_drop: () => on_file_drop,
    on_structure: (structure, label) => {
      if (!structure.sites.length) throw new Error(`no sites, nothing to plot`)
      dropped_entries = [{ label, structure }, ...dropped_entries]
    },
    on_error: (msg) => (error_msg = msg),
    on_warning: (msg) => (parse_warning_msg = msg),
    set_loading: (val) => (loading = val),
    on_dragover: (over) => (dragover = over),
  })
  const report_bar_change = on_change(
    (bar: BarHover | null) => bar && `${bar.series_idx}:${bar.bar_idx}`,
    (bar) => {
      on_bar_change?.(bar)
      if (shown.bar_sites) on_sites_hover?.(bar && shown.bar_sites(bar))
    },
  )
</script>

{#snippet labelled_tooltip(info: BarHandlerProps<Record<string, unknown>>)}
  <!-- labels carry markup like their legend entries (a structure's Cs<sub>2</sub> formula) -->
  {#each Object.values(info.metadata ?? {}) as value, idx (idx)}
    {#if typeof value === `string`}{@html sanitize_label(value)} —{/if}
  {/each}
  {#if tooltip}
    {@render tooltip(info)}
  {:else}
    {const [primary_axis, value_axis] = $derived(
      is_horizontal ? [plot_y_axis, plot_x_axis] : [plot_x_axis, plot_y_axis],
    )}
    {primary_axis.label}: {format_value(info.x, `.0f`)}
    <br />
    {value_axis.label}: {format_value(info.y, Number.isInteger(info.y) ? `d` : `.4~g`)}
  {/if}
{/snippet}

<!-- one positioned root: the error floats over the plot instead of taking a grid cell
     or pushing it down -->
<div style="position: relative; height: 100%">
  {#if series.length === 0}
    <StatusMessage
      message={
        loading
          ? loading_message
          : allow_file_drop && entries.length === 0
            ? `Drag and drop structure files here to compute ${shown.subject}`
            : `No ${shown.empty_subject ?? shown.subject} to display`
      }
      {@attach drop_zone} />
  {:else}
    <BarPlot
      {...rest}
      {show_controls}
      bind:controls_open
      {series}
      bind:orientation
      bind:mode
      x_axis={plot_x_axis}
      y_axis={plot_y_axis}
      bind:display
      tooltip={tooltip === false ? false : labelled_tooltip}
      on_bar_hover={
        on_bar_change || (shown.bar_sites && on_sites_hover)
          ? (bar) => {
              rest.on_bar_hover?.(bar)
              report_bar_change(bar)
            }
          : rest.on_bar_hover
      }
      {@attach drop_zone}
      class={[rest.class, dragover && `dragover`]} />
  {/if}
  <ViewerNotices>
    <StatusMessage bind:message={error_msg} type="error" dismissible />
    <StatusMessage bind:message={parse_warning_msg} type="warning" dismissible />
  </ViewerNotices>
</div>
