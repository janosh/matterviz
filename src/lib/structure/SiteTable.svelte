<script lang="ts">
  import type { RowData } from 'svelte-widgets/table'
  import { display_idx, from_display_idx } from '#lib/labels.ts'
  import HeatmapTable from '#lib/table/HeatmapTable.svelte'
  import { join_hover_link } from '#lib/tooltip/index.ts'
  import { toggle_item } from '#lib/utils.ts'
  import type { ComponentProps } from 'svelte'
  import { same_while_equal } from 'svelte-widgets/utils'
  import {
    DATA_TABLE_PROPS,
    site_columns,
    site_property_specs,
    site_rows,
    type TableSites,
  } from './site-table.ts'

  let {
    sites,
    source_indices,
    selected_atoms = $bindable(),
    hovered_atom = $bindable(null),
    link_hover,
    export_filename = `sites`,
    ...rest
  }: Omit<ComponentProps<typeof HeatmapTable<RowData>>, `data` | `columns`> & {
    sites: TableSites
    // The source atom behind each site of a render sample (0-based)
    source_indices?: readonly number[]
    // Selected source atoms (0-based). Bound, rows get checkboxes and a row click toggles its
    // atom; unbound, rows are display only.
    selected_atoms?: number[]
    // Source atom (0-based) of the row under the pointer, null once it leaves the table. Set
    // from outside (an atom hovered in 3D), it shades that row and scrolls it into view.
    hovered_atom?: number | null
    // Channel of an enclosing hover_links() the row hover joins by source atom, e.g. a
    // Structure's: an atom hovered there shades its row here, and the hovered row's atom there
    link_hover?: string
    export_filename?: string
  } = $props()

  const atom_link = join_hover_link(() => link_hover, `number`)
  $effect(() => atom_link.publish(hovered_atom))
  const shown_atom = $derived(hovered_atom ?? atom_link.linked)

  // 4 significant digits per site keep the columns narrow in a sidebar; a rounded cell's hover
  // tooltip and exports keep every digit (a caller's default_num_format wins)
  const num_format = $derived(rest.default_num_format ?? `.4~g`)
  const keep_specs = same_while_equal<ReturnType<typeof site_property_specs>>()
  const specs = $derived(keep_specs(site_property_specs(sites)))
  let columns = $derived(site_columns(specs))
  const count = $derived(sites.length)
  const ids = $derived.by(() => {
    if (source_indices && source_indices.length !== count)
      throw new Error(`Expected ${count} source site indices, got ${source_indices.length}`)
    return (
      source_indices?.map(display_idx) ??
      Array.from({ length: count }, (_, idx) => display_idx(idx))
    )
  })
  const rows = $derived(site_rows(sites, specs, ids))
  const needs_sort = $derived(
    source_indices?.some((idx, pos) => pos > 0 && idx < source_indices[pos - 1]) ?? false,
  )

  const toggle_atom = (_event: MouseEvent | KeyboardEvent, row: RowData) => {
    if (typeof row.site !== `number`) return
    selected_atoms = toggle_item(selected_atoms ?? [], from_display_idx(row.site))
  }
</script>

<HeatmapTable
  {...DATA_TABLE_PROPS}
  default_num_format={num_format}
  data={rows}
  {columns}
  search={{ placeholder: `Filter sites`, fuzzy: true }}
  export_formats={[`csv`, `json`]}
  {export_filename}
  sort={needs_sort ? [{ column: `site`, dir: `asc` }] : []}
  on_row_click={selected_atoms ? toggle_atom : undefined}
  on_row_hover={(row: RowData | null) =>
    (hovered_atom = typeof row?.site === `number` ? from_display_idx(row.site) : null)}
  highlighted_row_id={shown_atom === null ? null : display_idx(shown_atom)}
  show_row_select={selected_atoms !== undefined}
  row_key="site"
  bind:selected_ids={
    () => (selected_atoms ?? []).map(display_idx),
    (selected) => (selected_atoms = selected.map((id) => from_display_idx(Number(id))))
  }
  {...rest}
/>
