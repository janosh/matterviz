<script lang="ts">
  // Phase statistics + entry table for a convex hull (standalone or inside the info pane)
  import type { RowData } from 'svelte-widgets/table'
  import { format_num } from 'svelte-widgets/format'
  import {
    count_atoms_in_composition,
    format_formula_html,
    get_electro_neg_formula,
    get_reduced_formula,
  } from '#lib/composition/index.ts'
  import type { InfoPaneCard } from '#lib/overlays/index.ts'
  import InfoPaneCards from '#lib/overlays/InfoPaneCards.svelte'
  import Histogram from '#lib/plot/histogram/Histogram.svelte'
  import type { Column } from '#lib/table/index.ts'
  import HeatmapTable from '#lib/table/HeatmapTable.svelte'
  import { join_hover_link } from '#lib/tooltip/index.ts'
  import { escape_html } from 'svelte-widgets/utils'
  import type { Snippet } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'
  import {
    full_composition,
    get_arity,
    get_entry_label,
    has_element_keys,
    is_on_hull,
    visible_entries as filter_visible,
  } from './helpers.ts'
  import { active_elements } from './entry-stability.ts'
  import type { HullModel } from './model.ts'
  import type { EntryCategoryConfig, PhaseArityField } from './types.ts'
  import { MAGNETIC_ORDERING_CATEGORY } from './types.ts'

  type ModelEntry = HullModel[`entries`][number]

  let {
    model,
    show_stable = true,
    show_unstable = true,
    entry_category = MAGNETIC_ORDERING_CATEGORY,
    hidden_categories = [],
    layout = `toggle`,
    on_entry_click,
    highlighted_entry_id,
    link_hover,
    min_n_elements = $bindable(1),
    entry_href,
    cards = [],
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    model: Pick<HullModel, `entries` | `phase_stats`>
    show_stable?: boolean
    show_unstable?: boolean
    // Categorical classification + hidden values (excluded from shown counts/table)
    entry_category?: EntryCategoryConfig | null
    hidden_categories?: string[]
    // 'toggle' switches between stats and table; 'side-by-side' shows both
    layout?: `toggle` | `side-by-side`
    on_entry_click?: (entry: ModelEntry) => void // table row click
    highlighted_entry_id?: string // row to highlight (e.g. current material on a detail page)
    // Channel of an enclosing hover_links() the table's row hover joins (by entry_id), e.g.
    // the hull's: an entry hovered there shades and scrolls to its row here, and back
    link_hover?: string
    min_n_elements?: number // table filter: minimum number of elements (bindable for URL sync)
    entry_href?: (entry: ModelEntry) => string | null // makes the ID column a link
    // extra cards appended to the stats, e.g. stability_comparison_card(compare_stability(...))
    cards?: InfoPaneCard[]
  } = $props()

  let view_mode = $state<`stats` | `table`>(`stats`)
  let formula_filter = $state(``) // table shows only this reduced formula when set
  const table_height = `var(--hull-stats-table-height, calc(var(--hull-stats-table-row-height, 2.35rem) * 10 + var(--hull-stats-table-header-height, 3.5rem)))`

  const phase_stats = $derived(model.phase_stats)
  // synthetic corners only close the hull (no data entries), so leave them out like phase_stats
  const all_entries = $derived(model.entries.filter((entry) => !entry.is_synthetic))
  const shown_entries = $derived(
    filter_visible(all_entries, show_stable, show_unstable, entry_category, hidden_categories),
  )

  const arity_types: [string, PhaseArityField, number][] = [
    [`Unary`, `unary`, 1],
    [`Binary`, `binary`, 2],
    [`Ternary`, `ternary`, 3],
    [`Quaternary`, `quaternary`, 4],
    [`Quinary+`, `quinary_plus`, 5],
  ]

  const finite = (values: (number | undefined)[]): number[] =>
    values.filter((val): val is number => val !== undefined && Number.isFinite(val))
  // E_form only: an energy_per_atom fallback histograms two incomparable quantities as one
  const e_form_values = $derived(finite(all_entries.map((entry) => entry.e_form_per_atom)))
  const e_hull_values = $derived(finite(all_entries.map((entry) => entry.e_above_hull)))
  const histogram_props = {
    bins: 50,
    y_axis: { label: ``, ticks: 3 },
    show_legend: false,
    show_controls: false,
    padding: { t: 5, b: 22, l: 35, r: 5 },
    style: `height: 100px`,
  } as const

  // Stat cards: phase counts, stability, then one per energy distribution (each followed
  // by its histogram in the markup)
  type StatCard = `counts` | `stability` | `e_form` | `e_hull`
  // e_form card is absent when no entry has a formation energy
  type StatCards = Omit<Record<StatCard, InfoPaneCard>, `e_form`> & { e_form?: InfoPaneCard }
  const stat_cards = $derived.by((): StatCards | null => {
    if (!phase_stats) return null
    const { total, chemical_system, max_arity, e_form_range, hull_distance } = phase_stats
    const count_row = (label: string, count: number, key: string) => ({
      label,
      value: `${format_num(count)} (${total > 0 ? format_num(count / total, `.1~%`) : `0%`})`,
      key: `pd-${key}`,
    })
    const energy_card = (title: string, label: string, values: number[], key: string) => ({
      title,
      rows: [{ label, value: values.map((val) => format_num(val, `.3f`)).join(` / `), key }],
    })
    return {
      counts: {
        title: ``,
        rows: [
          {
            label: `Total entries in ${chemical_system}`,
            value: format_num(total),
            key: `pd-total-entries`,
          },
          // Only arities that exist or fit the system dimensionality (respects zeroed counts)
          ...arity_types
            .filter(([, field, arity]) => phase_stats[field] > 0 || max_arity >= arity)
            .map(([display, field]) =>
              count_row(`${display} phases`, phase_stats[field], `${field}-phases`),
            ),
        ],
      },
      stability: {
        title: `Stability`,
        rows: [
          count_row(`Stable phases`, phase_stats.stable, `stable-phases`),
          count_row(`Unstable phases`, phase_stats.unstable, `unstable-phases`),
          ...(phase_stats.unknown_stability > 0
            ? [
                count_row(
                  `Unknown stability`,
                  phase_stats.unknown_stability,
                  `unknown-stability`,
                ),
              ]
            : []),
        ],
      },
      e_form: e_form_range
        ? energy_card(
            `E<sub>form</sub> distribution`,
            `Min / avg / max (eV/atom)`,
            [e_form_range.min, e_form_range.avg, e_form_range.max],
            `pd-formation-energy`,
          )
        : undefined,
      e_hull: energy_card(
        `E<sub>above hull</sub> distribution`,
        `Max / avg (eV/atom)`,
        [hull_distance.max, hull_distance.avg],
        `pd-hull-distance`,
      ),
    }
  })

  // Binary subsystem coverage: entries per element pair (ternary to 10-component systems)
  const subsystem_coverage = $derived.by(() => {
    if (!phase_stats) return null
    const elements = phase_stats.chemical_system.split(`-`)
    if (elements.length < 3 || elements.length > 10) return null
    const pair_counts = new Map<string, number>()
    const pair_key = (el_a: string, el_b: string) =>
      el_a < el_b ? `${el_a}-${el_b}` : `${el_b}-${el_a}`
    for (const entry of all_entries) {
      const active = active_elements(entry)
      for (let idx_a = 0; idx_a < active.length; idx_a++) {
        for (let idx_b = idx_a + 1; idx_b < active.length; idx_b++) {
          const key = pair_key(active[idx_a], active[idx_b])
          pair_counts.set(key, (pair_counts.get(key) ?? 0) + 1)
        }
      }
    }
    return elements.flatMap((el_a, idx_a) =>
      elements.slice(idx_a + 1).map((el_b) => {
        const pair = pair_key(el_a, el_b)
        return { pair, count: pair_counts.get(pair) ?? 0 }
      }),
    )
  })
  // === Table ===
  // Formulas per composition object: threshold and visibility changes rebuild the table from
  // the same entries, so each composition is reduced and formatted once, not on every update
  const formula_cache = new WeakMap<Record<string, number>, { key: string; html: string }>()
  const formulas_of = (entry: ModelEntry): { key: string; html: string } => {
    const comp = full_composition(entry)
    let formulas = formula_cache.get(comp)
    if (!formulas) {
      if (has_element_keys(comp)) {
        const reduced = get_reduced_formula(comp)
        formulas = {
          key: get_electro_neg_formula(reduced, { plain_text: true, delim: `` }),
          html: get_electro_neg_formula(reduced),
        }
      } else {
        const label = get_entry_label(entry, [])
        formulas = { key: label, html: format_formula_html(label) }
      }
      formula_cache.set(comp, formulas)
    }
    return formulas
  }
  const composition_key = (entry: ModelEntry): string => formulas_of(entry).key
  const polymorph_counts = $derived.by(() => {
    const counts = new Map<string, number>()
    for (const entry of all_entries) {
      const key = composition_key(entry)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  })
  const poly_formulas = $derived(
    [...polymorph_counts.entries()]
      .filter(([, count]) => count > 1)
      .toSorted(([, count_a], [, count_b]) => count_b - count_a),
  )
  const has_polymorphs = $derived(poly_formulas.length > 0)
  // A filter value that no longer names a polymorph group (data changed) falls back to all
  const active_formula_filter = $derived(
    poly_formulas.some(([formula]) => formula === formula_filter) ? formula_filter : ``,
  )

  const table_entries = $derived(
    shown_entries.filter(
      (entry) =>
        (min_n_elements <= 1 || get_arity(entry) >= min_n_elements) &&
        (!active_formula_filter || composition_key(entry) === active_formula_filter),
    ),
  )
  const has_raw = $derived(table_entries.some((entry) => entry.energy_per_atom !== undefined))
  const has_ids = $derived(table_entries.some((entry) => entry.entry_id))
  const max_n_el = $derived(
    all_entries.reduce((max, entry) => Math.max(max, get_arity(entry)), 1),
  )

  const is_highlighted = (entry: ModelEntry): boolean => {
    if (!highlighted_entry_id) return false
    const data = entry.data as Record<string, unknown> | undefined
    return [entry.entry_id, data?.mat_id, data?.structure_id].includes(highlighted_entry_id)
  }

  // Table rows, index-aligned with table_entries (the `#` column is idx + 1, which is how
  // a clicked row maps back to its entry, and the row key: threshold and temperature steps
  // rebuild every row object, which unkeyed would remount every rendered row). Cell HTML is
  // sanitized by HeatmapTable (unsafe hrefs are dropped there).
  const table_data = $derived(
    table_entries.map((entry, idx): RowData => {
      const formula = formulas_of(entry).html
      const row: RowData = {
        '#': idx + 1,
        Formula: is_on_hull(entry) ? `<strong>${formula}</strong>` : formula,
        'E<sub>above hull</sub>': entry.e_above_hull ?? null,
        'E<sub>form</sub>': entry.e_form_per_atom ?? null,
      }
      if (has_raw) row[`E<sub>raw</sub>`] = entry.energy_per_atom
      if (has_ids) {
        const href = entry_href?.(entry)
        const safe_id = entry.entry_id ? escape_html(entry.entry_id) : undefined
        row.ID =
          href && safe_id
            ? `<a href="${escape_html(href)}" target="_blank" rel="noopener">${safe_id}</a>`
            : safe_id
      }
      if (has_polymorphs) row.Poly = polymorph_counts.get(composition_key(entry)) ?? 1
      row[`N<sub>el</sub>`] = get_arity(entry)
      row[`N<sub>atoms</sub>`] = count_atoms_in_composition(full_composition(entry))
      if (is_highlighted(entry)) {
        row.style = `background: color-mix(in srgb, var(--hull-stable-color, #22c55e) 15%, transparent); box-shadow: inset 3px 0 var(--accent-color, #1976d2)`
      }
      return row
    }),
  )

  const row_entry = (row: RowData): ModelEntry | undefined =>
    table_entries[Number(row[`#`]) - 1]
  function handle_row_click(_event: KeyboardEvent | MouseEvent, row: RowData): void {
    const entry = row_entry(row)
    if (entry) on_entry_click?.(entry)
  }
  const entry_link = join_hover_link(() => link_hover, `string`)
  const linked_row = $derived.by((): number | null => {
    const idx = table_entries.findIndex(({ entry_id }) => entry_id === entry_link.linked)
    return entry_link.linked === null || idx === -1 ? null : idx + 1
  })

  // Every column's header is its id; only the energy columns are colour-scaled
  const col = (id: string, opts: Partial<Column> = {}): Column => ({
    id,
    label: id,
    color_scale: null,
    ...opts,
  })
  const energy_opts = { format: `.4f`, better: `lower` } as const
  const table_columns = $derived<Column[]>([
    col(`#`, { format: `d`, description: `Row number` }),
    col(`Formula`),
    col(`E<sub>above hull</sub>`, {
      ...energy_opts,
      color_scale: `interpolateRdYlGn`,
      description: `Energy above hull (eV/atom)`,
    }),
    col(`E<sub>form</sub>`, {
      ...energy_opts,
      color_scale: `interpolateBlues`,
      description: `Formation energy (eV/atom)`,
    }),
    ...(has_raw
      ? [
          col(`E<sub>raw</sub>`, {
            format: `.4f`,
            color_scale: `interpolateCool`,
            description: `Raw energy per atom (eV/atom)`,
          }),
        ]
      : []),
    ...(has_ids ? [col(`ID`, { description: `Entry identifier` })] : []),
    ...(has_polymorphs
      ? [col(`Poly`, { description: `Number of polymorphs (same reduced formula)` })]
      : []),
    col(`N<sub>el</sub>`, { description: `Number of elements` }),
    col(`N<sub>atoms</sub>`, { format: `d`, description: `Number of atoms in unit cell` }),
  ])

  // Filename for HeatmapTable's built-in CSV/JSON export
  const export_filename = $derived(
    phase_stats?.chemical_system?.toLowerCase().replaceAll(/\s+/g, `-`) ?? `convex-hull-stats`,
  )
  const cards_props = {
    show_filter: false,
    empty_label: `stats`,
    heading_level: 5,
    variant: `flat`,
  } as const
</script>

{#snippet stats_panel()}
  {#if stat_cards}
    <InfoPaneCards cards={[stat_cards.counts]} {...cards_props} />
    {#if subsystem_coverage}
      <div class="subsystem-coverage" data-testid="pd-binary-subsystem-coverage">
        <span class="subsystem-label">
          Binary subsystem coverage ({subsystem_coverage.length} pairs)
        </span>
        {#each subsystem_coverage as { pair, count } (pair)}
          <span class={[`subsystem-chip`, { 'has-entries': count > 0 }]}>
            <span style="font-weight: 500">{pair}</span>
            <span class="count">{count}</span>
          </span>
        {/each}
      </div>
    {/if}
    <hr />
    <InfoPaneCards cards={[stat_cards.stability]} {...cards_props} />
    <hr />
    {#if stat_cards.e_form}
      <InfoPaneCards cards={[stat_cards.e_form]} {...cards_props} />
    {/if}
    {#if e_form_values.length > 0}
      <Histogram
        {...histogram_props}
        series={[{ values: e_form_values, label: `Formation energy` }]}
        x_axis={{ label: ``, format: `.2f` }}
        bar={{ color: `steelblue`, opacity: 0.7 }} />
    {/if}
    <hr />
    <InfoPaneCards cards={[stat_cards.e_hull]} {...cards_props} />
    {#if e_hull_values.length > 0}
      <Histogram
        {...histogram_props}
        series={[{ values: e_hull_values, label: `Energy above hull` }]}
        x_axis={{ label: ``, format: `.2f`, range: [0, null] }}
        bar={{ color: `coral`, opacity: 0.7 }} />
    {/if}
  {/if}
  {#if cards.length > 0}
    <hr />
    <InfoPaneCards {cards} {...cards_props} />
  {/if}
{/snippet}

{#snippet table_panel()}
  <div class="table-filters">
    {#if max_n_el > 2}
      <label>
        <!-- one flex item, or the label's gap splits N from its subscript -->
        <span>Min N<sub>el</sub>:</span>
        <select bind:value={min_n_elements}>
          {#each Array.from({ length: max_n_el }, (_, idx) => idx + 1) as nel (nel)}
            <option value={nel}>{nel}{nel === 1 ? ` (all)` : ``}</option>
          {/each}
        </select>
      </label>
    {/if}
    {#if has_polymorphs}
      <label>
        Polymorphs:
        <select bind:value={formula_filter}>
          <option value="">all</option>
          {#each poly_formulas as [formula, count] (formula)}
            <option value={formula}>{formula} ({count})</option>
          {/each}
        </select>
      </label>
    {/if}
    <span class="filter-count">{table_entries.length} entries</span>
  </div>
  <HeatmapTable
    data={table_data}
    columns={table_columns}
    sort={[{ column: `E<sub>above hull</sub>`, dir: `asc` }]}
    virtual
    scroll_props={{
      style: `height: ${table_height}; min-height: ${table_height}; max-height: var(--hull-stats-max-height, 70vh); max-width: 100%; overflow: auto`,
    }}
    style="width: 100%; min-width: 0; margin-inline: 0; flex: 1 1 0"
    on_row_click={on_entry_click ? handle_row_click : undefined}
    on_row_hover={
      link_hover === undefined
        ? undefined
        : (row: RowData | null) =>
            entry_link.publish((row && row_entry(row)?.entry_id) ?? null)
    }
    highlighted_row_id={linked_row}
    row_key="#"
    {export_filename} />
{/snippet}

{#snippet view_panel(mode: `stats` | `table`, content: Snippet)}
  <div class="view-panel" aria-hidden={view_mode !== mode} inert={view_mode !== mode}>
    {@render content()}
  </div>
{/snippet}

<div {...rest} class={[`convex-hull-stats`, layout, rest.class]}>
  {#if layout === `side-by-side`}
    <div class="stats-pane">{@render stats_panel()}</div>
    <div class="table-pane">{@render table_panel()}</div>
  {:else}
    <div class="view-toggle">
      {#each [`stats`, `table`] as const as mode (mode)}
        <button
          type="button"
          aria-pressed={view_mode === mode}
          onclick={() => (view_mode = mode)}>
          {mode === `stats` ? `Stats` : `Table`}
        </button>
      {/each}
    </div>
    {@render view_panel(`stats`, stats_panel)}
    {@render view_panel(`table`, table_panel)}
  {/if}
</div>

<style>
  .convex-hull-stats {
    background: var(--hull-stats-bg, var(--plot-bg));
    border-radius: var(--border-radius, 3pt);
    box-sizing: border-box;
    max-width: 100%;
    overflow: hidden;
    padding: var(--hull-stats-padding, 1em);
    --info-card-padding: 3pt;
    --info-card-heading-gap: 6px;
    --info-row-padding: 1pt;
    --info-row-label-color: var(--text-color-muted, light-dark(#666, #bbb));
  }
  .convex-hull-stats.side-by-side {
    display: flex;
    /* the table drops below the stats once the host is too narrow for both */
    flex-wrap: wrap;
    gap: var(--hull-stats-gap, 1.5em);
    align-items: stretch;
    width: fit-content;
    max-width: 100%;
    margin-inline: auto;
  }
  .stats-pane {
    flex: 0 0 auto;
    width: fit-content;
    min-width: var(--hull-stats-pane-min-width, 200px);
    max-width: var(--hull-stats-pane-max-width, 320px);
  }
  .table-pane {
    flex: 1 1 var(--hull-stats-table-min-width, 300px);
    max-width: 100%;
    min-width: 0;
    overflow: auto;
    display: flex;
    flex-direction: column;
  }
  .view-toggle {
    display: flex;
    margin-bottom: 8pt;
    max-width: 100%;
    min-width: 0;
  }
  .view-toggle button {
    flex: 1;
    min-width: 0;
    padding: 2pt 8pt;
    border: 1px solid
      var(--hull-stats-border-color, color-mix(in srgb, currentColor 20%, transparent));
    background: transparent;
    color: inherit;
    cursor: pointer;
    font-size: 0.85em;
  }
  .view-toggle button:first-child {
    border-radius: 4pt 0 0 4pt;
  }
  .view-toggle button:last-child {
    border-radius: 0 4pt 4pt 0;
    border-left: none;
  }
  .view-toggle button[aria-pressed='true'] {
    background: var(--hull-stats-toggle-active-bg, var(--accent-color, #1976d2));
    color: var(--accent-text-color, white);
    font-weight: 500;
  }
  /* the hidden view stays mounted (its scroll and filters survive a switch) but takes no room */
  .view-panel[aria-hidden='true'] {
    visibility: hidden;
    height: 0;
    overflow: hidden;
  }
  .table-filters {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.75em;
    margin-bottom: 6pt;
    font-size: 0.85em;
    label {
      display: flex;
      align-items: center;
      gap: 0.4em;
    }
    /* the pane field look, kept here as the stats also render outside panes */
    select {
      flex: none;
      box-sizing: border-box;
      height: var(--pane-input-height, 1.8em);
      margin: 0;
      padding: var(--pane-input-padding, 0 0.5em);
      border: 1px solid
        var(--hull-stats-border-color, var(--border-color, light-dark(#ccc, #555)));
      border-radius: var(--border-radius, 3pt);
      background: var(--surface-bg, light-dark(white, #333));
      color: inherit;
      font: inherit;
      @media (pointer: coarse) {
        font-size: max(16px, 1em);
      }
    }
  }
  .filter-count,
  .subsystem-label {
    color: var(--text-color-muted, light-dark(#666, #bbb));
    font-size: 0.9em;
  }
  .subsystem-label {
    flex-basis: 100%; /* chips start on their own row instead of one trailing the label */
  }
  .subsystem-coverage {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4pt 1em;
    padding: 1pt 3pt;
  }
  .subsystem-chip {
    display: inline-flex;
    align-items: center;
    padding: 1pt 5pt;
    border-radius: 3pt;
    font-size: 0.78em;
    line-height: 1.2;
    background: color-mix(in srgb, currentColor 5%, transparent);
    color: var(--text-color-muted, light-dark(#666, #bbb));
    .count {
      margin-left: 3pt;
      font-size: 0.9em;
      font-weight: 600;
    }
    &.has-entries {
      background: color-mix(in srgb, var(--hull-stable-color, #22c55e) 15%, transparent);
      color: inherit;
    }
  }
</style>
