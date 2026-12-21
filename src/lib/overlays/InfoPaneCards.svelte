<script lang="ts" generics="Card extends InfoPaneCard">
  // Filterable label/value cards for info panes. Long lists page through `page_size` cards at
  // a time; hosts can decorate cards via `card_attrs`.
  import type { InfoPaneCard, InfoPaneRow } from '#lib/overlays/index.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { hover_tooltip } from '#lib/tooltip/hover.svelte.ts'
  import { label_to_text } from 'svelte-widgets/utils'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { Search } from 'svelte-widgets/icons'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    cards,
    filter_placeholder,
    empty_label,
    title,
    collapsible_filter,
    show_filter = true,
    heading_level = 4,
    variant = `cards`,
    page_size = Infinity,
    card_attrs,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    cards: Card[]
    filter_placeholder?: string
    empty_label: string
    title?: string
    collapsible_filter?: boolean
    show_filter?: boolean
    heading_level?: 4 | 5
    variant?: `cards` | `flat`
    page_size?: number // cards per page; pager controls appear once the filtered list exceeds it
    card_attrs?: (card: Card) => HTMLAttributes<HTMLElement>
  } = $props()

  let filter = $state(``)
  let filter_open = $state(false)
  const row_key = (card: Card, row: InfoPaneRow, row_idx: number): string =>
    row.key ?? `${card.title}:${row.label}:${row.value}:${row_idx}`

  const filtered_cards = $derived.by(() => {
    const normalized_filter = filter.trim().toLowerCase()
    if (!normalized_filter) return cards
    return cards.flatMap((card) => {
      // match rendered text, not markup: `F<sub>max</sub>` answers `fmax`, not `sub`
      const rows = card.rows.filter(({ label, value }: InfoPaneRow) =>
        label_to_text(`${card.title} ${card.subtitle ?? ``} ${label} ${value}`)
          .toLowerCase()
          .includes(normalized_filter),
      )
      return rows.length ? [{ ...card, rows }] : []
    })
  })
  // Requested page start, clamped so a shrinking list never leaves an empty page
  let page_start = $state(0)
  const last_page_start = $derived(Math.max(0, filtered_cards.length - page_size))
  const first_idx = $derived(Math.min(page_start, last_page_start))
  const page_end = $derived(Math.min(first_idx + page_size, filtered_cards.length))
  const paged_cards = $derived(filtered_cards.slice(first_idx, page_end))
  const show_filter_ui = $derived(Boolean(filter_placeholder && (show_filter || filter)))
  const turn_page = (direction: -1 | 1): void => {
    page_start = Math.min(last_page_start, Math.max(0, first_idx + direction * page_size))
  }
</script>

{#if title || show_filter_ui}
  <header class={{ collapsible: collapsible_filter }}>
    {#if title}<h4>{title}</h4>{/if}
    {#if show_filter_ui}
      {#if !collapsible_filter || filter_open || filter}
        <!-- svelte-ignore a11y_autofocus (focus follows an explicit search-button click) -->
        <input
          autofocus={collapsible_filter}
          class="info-filter"
          type="search"
          bind:value={filter}
          oninput={() => (page_start = 0)}
          placeholder={filter_placeholder}
          aria-label={filter_placeholder}
          onblur={() => (filter_open = Boolean(filter))}
        />
      {:else}
        <button
          type="button"
          class="filter-toggle"
          title={filter_placeholder}
          aria-label={filter_placeholder}
          onclick={() => (filter_open = true)}
        >
          <Icon icon={Search} style="width: 1em; height: 1em" />
        </button>
      {/if}
    {/if}
  </header>
{/if}

{#if filtered_cards.length === 0}
  <!-- an empty list with no filter typed has nothing to match against -->
  <p class="empty-filter">No {empty_label}{filter.trim() ? ` matches "${filter}"` : ``}.</p>
{:else}
  {#if filtered_cards.length > page_size}
    {#snippet page_button(label: string, direction: -1 | 1, disabled: boolean)}
      <button type="button" {disabled} onclick={() => turn_page(direction)}>{label}</button>
    {/snippet}
    <nav class="pager" aria-label="{empty_label} pages">
      {@render page_button(`Previous`, -1, first_idx === 0)}
      <span>{first_idx + 1}-{page_end} of {filtered_cards.length}</span>
      {@render page_button(`Next`, 1, page_end >= filtered_cards.length)}
    </nav>
  {/if}
  <div {...rest} class={[`info-cards`, variant, rest.class]}>
    {#each paged_cards as card (card.key ?? card.title)}
      {const attrs = $derived(card_attrs?.(card) ?? {})}
      <section {...attrs} class={[`info-card`, attrs.class]}>
        {#if card.title || card.subtitle}
          <svelte:element this={`h${heading_level}`}>
            {@html sanitize_label(card.title)}
            {#if card.subtitle}<span class="subtitle">{card.subtitle}</span>{/if}
          </svelte:element>
        {/if}
        {#if card.columns}
          <table>
            <thead>
              <tr>
                <th></th>
                {#each card.columns as { label, tooltip } (label)}
                  {#snippet column_tooltip()}{tooltip}{/snippet}
                  <th
                    aria-label={tooltip ? `${label}: ${tooltip}` : undefined}
                    {@attach tooltip ? hover_tooltip(column_tooltip) : undefined}
                  >
                    {label}
                  </th>
                {/each}
              </tr>
            </thead>
            <tbody>
              {#each card.rows as row, row_idx (row_key(card, row, row_idx))}
                {#snippet row_tooltip()}{@html sanitize_label(row.tooltip ?? ``)}{/snippet}
                <tr data-testid={row.key}>
                  <th
                    scope="row"
                    aria-label={row.tooltip
                      ? label_to_text(`${row.label}: ${row.tooltip}`)
                      : undefined}
                    {@attach row.tooltip ? hover_tooltip(row_tooltip) : undefined}
                  >
                    {@html sanitize_label(row.label)}
                  </th>
                  {#each [row.value].flat() as cell, cell_idx (cell_idx)}
                    <td>{@html sanitize_label(cell)}</td>
                  {/each}
                </tr>
              {/each}
            </tbody>
          </table>
        {:else}
          {#each card.rows as row, row_idx (row_key(card, row, row_idx))}
            {#snippet row_tooltip()}{@html sanitize_label(row.tooltip ?? ``)}{/snippet}
            <div class="info-row" data-testid={row.key}>
              <span>{@html sanitize_label(row.label)}</span>
              <span
                aria-label={row.tooltip
                  ? label_to_text(`${row.value}: ${row.tooltip}`)
                  : undefined}
                {@attach row.tooltip ? hover_tooltip(row_tooltip) : undefined}
              >
                {@html sanitize_label(row.value)}
              </span>
            </div>
          {/each}
        {/if}
      </section>
    {/each}
  </div>
{/if}

<style>
  header {
    h4 {
      margin: 0;
    }
    &.collapsible {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      gap: 4pt;
      .info-filter {
        grid-column: 1 / -1;
      }
    }
  }
  .info-filter {
    box-sizing: border-box;
    width: 100%;
    height: var(--pane-input-height, 1.8em);
    margin-bottom: 5pt;
    padding: var(--pane-input-padding, 0 0.5em);
    font: inherit;
    font-size: var(--pane-input-font-size, 0.85em);
    border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
    border-radius: var(--border-radius, 3pt);
    background: color-mix(in srgb, var(--pane-bg, Canvas) 88%, currentColor);
    color: inherit;
  }
  .filter-toggle {
    display: grid;
    place-items: center;
    padding: 2pt;
    color: var(--text-color-muted, currentColor);
  }
  .empty-filter {
    margin: 0.25em 0;
    opacity: 0.75;
  }
  .pager {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 5pt;
    margin-bottom: 5pt;
    font-size: 0.9em;
  }
  .subtitle {
    margin-left: 0.5em;
    font-weight: normal;
    opacity: 0.75;
  }
  .info-cards {
    display: grid;
    gap: 5pt;
  }
  .info-cards.flat {
    gap: 0;
    .info-card {
      padding: 0 3pt;
      border-left: 0;
      background: transparent;
    }
    .info-row {
      grid-template-columns: minmax(0, 1fr) auto;
    }
  }
  .info-card {
    padding: var(--info-card-padding, 5pt);
    border-left: var(--info-card-accent, 3px solid var(--accent-color, currentColor));
    border-radius: 0;
    background: var(--info-card-bg, color-mix(in srgb, currentColor 4%, transparent));
    text-align: left;
    :is(h4, h5) {
      margin: 0 0 var(--info-card-heading-gap, 3pt);
      font-size: 1.15em;
    }
  }
  .info-card:has(table) {
    overflow-x: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.9em;
    font-variant-numeric: tabular-nums;
    :is(th, td) {
      padding: 1pt 0 1pt 5pt;
      font-weight: normal;
      text-align: right;
      white-space: nowrap;
    }
    tr > :first-child {
      padding-left: 0;
      text-align: left;
      white-space: normal; /* labels wrap so each number keeps one line */
    }
    thead th {
      color: var(--text-color-muted, currentColor);
    }
    :global(small) {
      opacity: 0.7;
    }
  }
  .info-row {
    display: grid;
    grid-template-columns: fit-content(40%) minmax(0, 1fr);
    align-items: center;
    gap: 5pt;
    padding: var(--info-row-padding, 1pt 0);
    line-height: 1.5;
    span:first-child {
      color: var(--info-row-label-color);
      text-align: left;
    }
    /* long values wrap: an ellipsis hid them with no way to read the rest */
    span:nth-child(2) {
      overflow-wrap: anywhere;
      text-align: var(--info-row-value-align, right);
    }
  }
</style>
