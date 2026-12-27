<script lang="ts">
  import { contrast_text_color, HIGHLIGHT, resolve_backdrop } from '#lib/colors/index.ts'
  import { format_fractional } from '#lib/labels.ts'
  import { get_element_palette } from '#lib/structure/element-palette.svelte.ts'
  import type { MoyoWyckoffPosition } from '@spglib/moyo-wasm'
  import type { HTMLAttributes } from 'svelte/elements'
  import { type WyckoffPos, enrich_wyckoff_rows, wyckoff_letter } from './wyckoff.ts'

  let {
    wyckoff_positions,
    // Full Wyckoff-position database of the space group (from
    // spacegroup_wyckoff_positions). When given, occupied rows gain an ITA coordinates
    // column and unoccupied positions can be listed via show_unoccupied.
    db_positions = [],
    show_unoccupied = false,
    on_sites_hover,
    on_click,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    // Occupied Wyckoff orbits (letter, element, site indices) to list as table rows.
    wyckoff_positions: WyckoffPos[]
    db_positions?: MoyoWyckoffPosition[]
    // Also list Wyckoff positions of the space group that no atom occupies. Needs `db_positions`.
    show_unoccupied?: boolean
    // Called with the hovered row's site indices, or null when the pointer leaves the row.
    on_sites_hover?: (site_indices: number[] | null) => void
    // Called with the clicked row's site indices, or null when the row is deselected.
    on_click?: (site_indices: number[] | null) => void
  } = $props()
  // Enclosing viewer's element colors (page-wide ones when standalone)
  const palette = get_element_palette()

  // Occupied orbits enriched with ITA representative coordinates + site symmetry
  const rows = $derived(enrich_wyckoff_rows(wyckoff_positions, db_positions))
  // Wyckoff positions of the space group not occupied by any atom, smallest
  // multiplicity first (matches the ascending sort of occupied rows)
  const unoccupied_rows = $derived.by(() => {
    if (!show_unoccupied) return []
    const occupied_letters = new Set(rows.map((row) => wyckoff_letter(row.wyckoff)))
    return db_positions
      .filter((pos) => !occupied_letters.has(pos.letter))
      .toSorted(
        (pos_1, pos_2) =>
          pos_1.multiplicity - pos_2.multiplicity || pos_1.letter.localeCompare(pos_2.letter),
      )
  })
  const has_ita_coords = $derived(
    rows.some((pos) => pos.coordinates) || unoccupied_rows.length > 0,
  )
  const has_site_symmetry = $derived(
    rows.some((pos) => pos.site_symmetry) || unoccupied_rows.length > 0,
  )

  // Element colors may be translucent (user overrides), so badge text contrast is computed
  // against the page color behind the table
  let table_node = $state<HTMLTableElement>()
  const backdrop = resolve_backdrop(() => table_node)

  const get_row_key = (wyckoff_pos: WyckoffPos, row_idx: number) =>
    `${wyckoff_pos.wyckoff}-${wyckoff_pos.elem}-${wyckoff_pos.site_indices.join(`,`)}-${row_idx}`
  let selected_key = $state<string | null>(null)
  // A rows change that drops the selected row clears the selection and tells the parent,
  // whose highlight would otherwise outlive the structure it belonged to
  $effect(() => {
    if (selected_key && !rows.some((pos, idx) => get_row_key(pos, idx) === selected_key)) {
      selected_key = null
      on_click?.(null)
    }
  })
  // Unmounting under the pointer (a closed pane, a collapsed table) fires no mouseleave, so
  // the parent's hover highlight would stay on with no row left to clear it
  let hovering = false
  const hover_row = (site_indices: number[] | null) => {
    hovering = site_indices !== null
    on_sites_hover?.(site_indices)
  }
  $effect(() => () => {
    if (hovering) on_sites_hover?.(null)
  })
  const select_row = (row_key: string, wyckoff_pos: WyckoffPos) => {
    const is_selected = selected_key === row_key
    selected_key = is_selected ? null : row_key
    on_click?.(is_selected ? null : wyckoff_pos.site_indices)
  }
</script>

{#if rows.length > 0 || unoccupied_rows.length > 0}
  <!-- the wrapper scrolls sideways in narrow hosts; the table fills it when it fits -->
  <div {...rest} class={[`wyckoff-table`, rest.class]}>
    <table bind:this={table_node} style:--hover-color={HIGHLIGHT.select}>
      <thead>
        <tr>
          {#each
            [
              [`Wyckoff`, `Wyckoff position: Multiplicity + Letter`],
              [`Element`, `Chemical element symbol`],
              [`Fractional Coords`, `Fractional coordinates within the unit cell`],
              ...(has_ita_coords
                ? [
                    [
                      `ITA Coords`,
                      `Representative coordinates from the International Tables: x/y/z mark free parameters, fractions mark symmetry-fixed coordinates`,
                    ],
                  ]
                : []),
              ...(has_site_symmetry
                ? [
                    [
                      `Site Symm.`,
                      `Site symmetry: point group of operations leaving the site invariant`,
                    ],
                  ]
                : []),
            ] as [col, title] (col)
          }
            <th {title}>{col}</th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each rows as wyckoff_pos, row_idx (get_row_key(wyckoff_pos, row_idx))}
          {const { wyckoff, elem, abc, site_indices } = $derived(wyckoff_pos)}
          {const row_key = $derived(get_row_key(wyckoff_pos, row_idx))}
          {const is_selected = $derived(selected_key === row_key)}
          <tr
            class={['wyckoff-row', { selected: is_selected }]}
            tabindex="0"
            onmouseenter={() => hover_row(site_indices)}
            onmouseleave={() => hover_row(null)}
            onclick={() => select_row(row_key, wyckoff_pos)}
            onkeydown={(event) => {
              if ([`Enter`, ` `].includes(event.key)) {
                event.preventDefault()
                select_row(row_key, wyckoff_pos)
              }
            }}>
            <td>{wyckoff}</td>
            <td>
              <span
                style:background-color={palette.colors[elem]}
                style:color={contrast_text_color({
                  bg_color: palette.colors[elem],
                  backdrop: backdrop.current,
                })}
                style="display: inline-block; padding: 0 4pt; border-radius: 3pt; line-height: 1.25">
                {elem}
              </span>
            </td>
            <td>({abc.map(format_fractional).join(`, `)})</td>
            {#if has_ita_coords}
              <td>{wyckoff_pos.coordinates ? `(${wyckoff_pos.coordinates})` : ``}</td>
            {/if}
            {#if has_site_symmetry}
              <td>{wyckoff_pos.site_symmetry ?? ``}</td>
            {/if}
          </tr>
        {/each}
        {#each unoccupied_rows as db_pos (db_pos.letter)}
          <tr style="opacity: 0.5" title="Wyckoff position not occupied in this structure">
            <td>{db_pos.multiplicity}{db_pos.letter}</td>
            <td>&mdash;</td>
            <td>&mdash;</td>
            {#if has_ita_coords}
              <td>({db_pos.coordinates})</td>
            {/if}
            {#if has_site_symmetry}
              <td>{db_pos.site_symmetry}</td>
            {/if}
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}

<style>
  .wyckoff-table {
    max-width: 100%;
    overflow-x: auto;
    margin-top: 0.5em;
    /* a real table again (app.css blocks every table so it can scroll; the wrapper does that
       here), so its rows stretch across the pane instead of hugging their content */
    table {
      display: table;
      width: 100%;
      border-collapse: collapse;
    }
  }
  /* no vertical rules between columns (app.css), so the padding keeps them apart */
  .wyckoff-table :is(th, td) {
    padding: 1px 0.6em;
    text-align: center;
    vertical-align: middle;
  }
  .wyckoff-row {
    cursor: pointer;
    transition: background-color 0.2s ease;
  }
  .wyckoff-row:hover {
    background-color: color-mix(in srgb, var(--hover-color) 40%, transparent);
  }
  .wyckoff-row.selected {
    background-color: color-mix(in srgb, #2563eb 30%, transparent);
    box-shadow: inset 3px 0 var(--accent-color, #1976d2);
  }
  .wyckoff-row.selected:hover {
    background-color: color-mix(in srgb, #2563eb 35%, transparent);
  }
</style>
