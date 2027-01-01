<script lang="ts" generics="EntryT extends PhaseData = PhaseData">
  // Unified tooltip component for convex hull diagrams
  import { format_num } from 'svelte-widgets/format'
  import { tooltip_paint } from '#lib/colors/index.ts'
  import { format_formula_html, get_electro_neg_formula } from '#lib/composition/index.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { TooltipContent } from '#lib/tooltip/index.ts'
  import {
    type PolymorphStats,
    full_composition,
    get_entry_category,
    get_entry_label,
    has_element_keys,
    tooltip_composition,
  } from './helpers.ts'
  import type { ConvexHullTooltipProp, TooltipSnippetProps } from './index.ts'
  import type { EntryCategoryConfig, HighlightStyle, PhaseData } from './types.ts'
  import { MAGNETIC_ORDERING_CATEGORY } from './types.ts'

  let {
    entry,
    polymorph_stats_map,
    highlight_style,
    entry_category = MAGNETIC_ORDERING_CATEGORY,
    tooltip,
  }: {
    entry: EntryT
    polymorph_stats_map?: Map<string, PolymorphStats>
    highlight_style?: HighlightStyle
    entry_category?: EntryCategoryConfig | null
    tooltip?: ConvexHullTooltipProp<EntryT>
  } = $props()

  const { name: elem_name, fractions } = $derived(tooltip_composition(entry))
  const formula_html = $derived.by(() => {
    const composition = full_composition(entry)
    return has_element_keys(composition)
      ? get_electro_neg_formula(composition)
      : format_formula_html(get_entry_label(entry, []))
  })
  const polymorph_stats = $derived(
    entry.entry_id && polymorph_stats_map ? polymorph_stats_map.get(entry.entry_id) : null,
  )
  const category_value = $derived(get_entry_category(entry, entry_category))
</script>

<TooltipContent
  data={entry}
  snippet_arg={{ entry, highlight_style } as TooltipSnippetProps<EntryT>}
  {tooltip}>
  <div class="tooltip-content">
    {#if highlight_style}
      <!-- a chip in the highlight colour: as text it vanished on a like-coloured point's tooltip -->
      {const badge = $derived(tooltip_paint(highlight_style.color))}
      <span
        class="highlight-badge"
        style:background={badge?.background}
        style:color={badge?.color}>
        ★ Highlighted
      </span>
    {/if}

    <div style="margin-bottom: 2px">
      {#if entry.entry_id}
        <strong style="display: block">
          {entry.entry_id}{elem_name ? ` (${elem_name})` : ``}
        </strong>
      {/if}
      {#if !elem_name || !entry.entry_id}
        <strong style="display: block">
          {@html sanitize_label(formula_html)}
        </strong>
      {/if}
    </div>

    {#if entry.e_above_hull != null}
      <div>
        E<sub>above hull</sub>: {format_num(entry.e_above_hull, `.3~`)} <small>eV/atom</small>
      </div>
    {/if}
    {#if entry.e_form_per_atom != null}
      <div>
        E<sub>form</sub>: {format_num(entry.e_form_per_atom, `.3~`)} <small>eV/atom</small>
      </div>
    {/if}
    {#if entry_category && category_value}
      <div title={entry_category.labels?.[category_value]}>
        {entry_category.label}: {category_value}
      </div>
    {/if}

    {#if fractions.length > 1}
      <div>
        Fractional:
        {#each fractions as [element, fraction]}
          {element}<sub>{format_num(fraction, `.2~`)}</sub>{` `}
        {/each}
      </div>
    {/if}

    {#if polymorph_stats}
      {const { total, higher, lower, equal } = $derived(polymorph_stats)}
      <div
        class="polymorphs"
        title="Total structures with same fractional composition. ↑ = higher energy (less stable), ↓ = lower energy (more stable), = equal energy">
        Polymorphs:
        {total}
        {#if total > 0}
          <span title="{higher} higher in energy">↑{higher}</span>
          <span title="{lower} lower in energy">↓{lower}</span>
          {#if equal > 0}
            <span title="{equal} equal in energy">={equal}</span>
          {/if}
        {/if}
      </div>
    {/if}
  </div>
</TooltipContent>

<style>
  /* rows end in an ellipsis at the chip's max-width rather than wrapping */
  .tooltip-content > div {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .highlight-badge {
    display: inline-block;
    font-size: 0.75em;
    font-weight: 600;
    padding: 0 4px;
    border-radius: 3px;
    margin-bottom: 4px;
  }
  .polymorphs span {
    margin-left: 3px;
  }
</style>
