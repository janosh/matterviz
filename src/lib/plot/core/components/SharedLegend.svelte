<script lang="ts">
  import PlotLegend from '#lib/plot/core/components/PlotLegend.svelte'
  import { type LegendSource, watch_legend_sources } from '#lib/plot/core/shared-legends.ts'
  import type { LegendItem } from '#lib/plot/core/types.ts'
  import type { ComponentProps } from 'svelte'

  // The legend of all plots on the page whose `legend.shared` is `name`. Entries alike in label,
  // group and swatch list once and act on every plot having them.
  let {
    name,
    style = ``,
    ...rest
  }: { name: string } & Omit<
    ComponentProps<typeof PlotLegend>,
    | `series_data`
    | `shared`
    | `wrap`
    | `draggable`
    | `on_toggle`
    | `on_double_click`
    | `on_group_toggle`
    | `on_item_hover`
  > = $props()

  let sources = $state.raw<LegendSource[]>([])
  $effect(() => watch_legend_sources(name, (next) => (sources = next)))

  const entries = $derived([
    ...Map.groupBy(
      sources.flatMap((source) => source.items.map((item) => ({ source, item }))),
      ({ item: { label, legend_group, display_style } }) =>
        JSON.stringify([label, legend_group, display_style]),
    ).values(),
  ])
  const series_data = $derived(
    entries.map((members, idx): LegendItem => ({
      ...members[0].item,
      visible: members.some(({ item }) => item.visible),
      series_idx: idx,
      fill_idx: idx,
    })),
  )
  const set_visible = (members: (typeof entries)[number], visible: boolean) => {
    for (const { source, item } of members) if (item.visible !== visible) source.toggle(item)
  }
  // Show an entry alone in all plots, or everything if it is alone already
  const isolate = (idx: number) => {
    const others = entries.toSpliced(idx, 1).flat()
    const alone = series_data[idx].visible && others.every(({ item }) => !item.visible)
    set_visible(others, alone)
    set_visible(entries[idx], true)
  }
  const toggle_group = (group_name: string) => {
    const members = entries.flat().filter(({ item }) => item.legend_group === group_name)
    set_visible(members, !members.every(({ item }) => item.visible))
  }
</script>

{#if series_data.length > 0}
  <PlotLegend
    {...rest}
    {series_data}
    wrap
    draggable={false}
    on_toggle={(idx) => set_visible(entries[idx], !series_data[idx].visible)}
    on_double_click={isolate}
    on_group_toggle={toggle_group}
    on_item_hover={(hovered) => {
      for (const source of sources) source.hover(null)
      if (hovered)
        for (const { source, item } of entries[hovered.series_idx]) source.hover(item)
    }}
    style="justify-content: center; margin: 0 auto; max-height: none; border: none; background: none; {style}" />
{/if}
