<script lang="ts">
  import { InformationOutline } from 'svelte-widgets/icons'
  import { copy_text } from 'svelte-widgets/browser'
  import { format_num } from 'svelte-widgets/format'
  import type {
    InfoPaneCard,
    InfoPaneRow,
    PaneProps,
    PaneToggleProps,
  } from '#lib/overlays/index.ts'
  import { INFO_PANE_MAX_WIDTH, ViewerPane } from '#lib/overlays/index.ts'
  import type { PanePin } from '#lib/overlays/viewer-panes.svelte.ts'
  import InfoPaneCards from '#lib/overlays/InfoPaneCards.svelte'
  import { get_electro_neg_formula } from '#lib/composition/index.ts'
  import { element_core } from '#lib/element/core.ts'
  import type { ElementSymbol } from '#lib/element/types.ts'
  import { get_element_palette } from '#lib/structure/element-palette.svelte.ts'
  import { get_density } from '#lib/structure/density.ts'
  import type { AnyStructure } from '#lib/structure/index.ts'
  import type { BondingOptions, BondingStrategy } from '#lib/structure/bonding.ts'
  import { toggle_item } from '#lib/utils.ts'
  import { has_usable_lattice } from '#lib/structure/validation.ts'
  import { DEFAULTS } from '#lib/settings.ts'
  import type { SymmetryDataset, WyckoffPos } from '#lib/symmetry/index.ts'
  import { count_symmetry_op_kinds, WyckoffTable } from '#lib/symmetry/index.ts'
  import type { HTMLAttributes } from 'svelte/elements'
  import type { ShortcutScope } from '#lib/shortcuts.ts'

  type SiteCard = InfoPaneCard & { idx: number; element: string }

  const USAGE_TIPS = [
    [`File Drop`, `Drop POSCAR, XYZ, CIF or JSON files to load structures`],
    [
      `Atom Selection`,
      `Click atoms to select them, then pick a measure mode: distance measures all selected pairs, angle all three angles of the last 3 picks, dihedral the torsion of the last 4`,
    ],
    [
      `Camera Reset`,
      `Press r, double-click the canvas, or use Reset view at the top of the settings pane`,
    ],
    [
      `Colors`,
      `Click legend labels to change colors, double-click to reset, right-click to remap elements`,
    ],
    [
      `Keyboard`,
      `Press f for fullscreen, i to toggle this pane, g for multi-view, r to reset the view`,
    ],
  ] as const

  let {
    structure,
    displayed_structure = structure,
    bonding_strategy = DEFAULTS.structure.bonding_strategy,
    bonding_options,
    pane_open = $bindable(false),
    toggle_props = {},
    pane_props = {},
    highlighted_sites = $bindable([]),
    hovered_site_idx = $bindable(null),
    selected_sites = $bindable([]),
    sym_data = null,
    wyckoff_positions = [],
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    structure: AnyStructure
    // Analysis excludes render-only images; selected indices address displayed_structure.
    displayed_structure?: AnyStructure
    bonding_strategy?: BondingStrategy
    // The strategy's options, as the scene bonds with, so the plots count the bonds it draws
    bonding_options?: BondingOptions
    pane_open?: boolean
    pin?: PanePin // passed on to ViewerPane with ...rest
    toggle_props?: PaneToggleProps
    pane_props?: PaneProps
    shortcut_scopes?: readonly ShortcutScope[] // the Structure's, listed at the pane's bottom
    highlighted_sites?: number[] // Sites highlighted from Wyckoff table hover
    hovered_site_idx?: number | null // Site hovered in this pane or in the 3D scene
    selected_sites?: number[] // Sites selected from Wyckoff table click
    sym_data?: SymmetryDataset | null // Symmetry analysis data for the Symmetry card
    // Wyckoff rows whose site_indices address the sites the scene renders (StructureSession
    // .wyckoff_rows), so hovering/clicking a row highlights the right atoms in conventional/
    // primitive cells and supercells too, not the analyzed cell's indices
    wyckoff_positions?: WyckoffPos[]
  } = $props()
  const palette = get_element_palette()

  // Whether the hover came from this pane's site cards. Closing the pane (Esc) unmounts them
  // under the pointer without a mouseleave, so the close clears their hover itself, leaving
  // one from the 3D scene alone.
  let pane_hover = false
  function set_site_hover(site_idx: number | null) {
    highlighted_sites = site_idx === null ? [] : [site_idx]
    hovered_site_idx = site_idx
    pane_hover = site_idx !== null
  }
  $effect(() => {
    if (!pane_open && pane_hover) set_site_hover(null)
  })

  function select_site(site_idx: number, event?: MouseEvent | KeyboardEvent) {
    set_site_hover(null)
    if (event?.shiftKey) {
      selected_sites = toggle_item(selected_sites, site_idx)
      return
    }
    selected_sites =
      selected_sites.length === 1 && selected_sites[0] === site_idx ? [] : [site_idx]
  }

  const site_summary = (card: SiteCard): string =>
    [card.subtitle, ...card.rows.map(({ label, value }) => `${label}: ${value}`)].join(`; `)

  function handle_site_keydown(event: KeyboardEvent, card: SiteCard) {
    const plain_key = !event.altKey && !event.ctrlKey && !event.metaKey
    if ([`Enter`, ` `].includes(event.key)) {
      event.preventDefault()
      select_site(card.idx, event)
    } else if (event.key === `c` && plain_key) {
      event.preventDefault()
      void copy_text(`${card.title}: ${site_summary(card)}`) // beside the focused card
    } else if (plain_key && [`ArrowDown`, `ArrowUp`].includes(event.key)) {
      event.preventDefault()
      const current_card = event.currentTarget
      if (!(current_card instanceof HTMLElement)) return
      const sibling_cards = [
        ...(current_card.parentElement?.querySelectorAll<HTMLElement>(`.site-card`) ?? []),
      ]
      const current_idx = sibling_cards.indexOf(current_card)
      const next_idx =
        event.key === `ArrowDown`
          ? Math.min(current_idx + 1, sibling_cards.length - 1)
          : Math.max(current_idx - 1, 0)
      sibling_cards[next_idx]?.focus()
    }
  }

  // Numbers and numeric strings: Number() showed booleans (selective dynamics) as 1/0 and '' as 0
  const format_numeric = (value: unknown): string | null => {
    const num = typeof value === `string` && value.trim() ? Number(value) : value
    return typeof num === `number` && !Number.isNaN(num) ? format_num(num, `.3~f`) : null
  }

  function format_site_property(prop_key: string, prop_value: unknown): InfoPaneRow | null {
    if (prop_value == null || (Array.isArray(prop_value) && prop_value.length === 0))
      return null
    const row = { label: prop_key, key: prop_key }
    const numbers = [prop_value].flat().map(format_numeric)
    if (
      /^forces?$/.test(prop_key) &&
      Array.isArray(prop_value) &&
      prop_value.length === 3 &&
      prop_value.every((value) => typeof value === `number`)
    ) {
      const force_values = prop_value as [number, number, number]
      return {
        ...row,
        value: `${format_num(Math.hypot(...force_values), `.3~f`)} eV/Å`,
        tooltip: `Force vector: ${numbers.join(`, `)} <small>eV/Å</small>`,
      }
    }
    const value = Array.isArray(prop_value)
      ? `(${prop_value.map((item, idx) => numbers[idx] ?? String(item)).join(`, `)})`
      : (numbers[0] ?? String(prop_value))
    // Collinear (scalar) and non-collinear (vector) moments alike, as the site arrows draw them
    if (/^magmoms?$|magnet/.test(prop_key) && numbers.every((num) => num !== null)) {
      return { ...row, value: `${value} μB`, tooltip: `Magnetic moment in Bohr magnetons` }
    }
    return { ...row, value }
  }

  const info_row = (label: string, value: string, key: string) => ({ label, value, key })
  const format_list = (values: number[], format: string, unit: string): string =>
    values.map((value) => `${format_num(value, format)}${unit}`).join(`, `)
  // Skipped while closed — ViewerPane keeps children mounted (display:none).
  let structure_cards = $derived.by((): InfoPaneCard[] => {
    if (!pane_open) return []
    const structure_rows: InfoPaneRow[] = [
      {
        label: `Formula`,
        value: `${get_electro_neg_formula(structure)} (${structure.sites.length} sites)`,
        key: `structure-formula`,
      },
      info_row(`Charge`, `${format_num(structure.charge || 0)}e`, `structure-charge`),
    ]
    // Only display scalar values (skip arrays and objects), numbers to 6 significant digits
    for (const [key, value] of Object.entries(structure.properties ?? {})) {
      if (value == null || typeof value === `object`) continue
      const label = key.replaceAll(`_`, ` `).replaceAll(/\b\w/g, (char) => char.toUpperCase())
      const text = typeof value === `number` ? format_num(value, `.6~g`) : String(value)
      structure_rows.push(info_row(label, text, `structure-prop-${key}`))
    }
    const cards: InfoPaneCard[] = [{ title: `Structure`, rows: structure_rows }]
    if (!(`lattice` in structure)) return cards
    const { a, b, c, alpha, beta, gamma, volume } = structure.lattice
    cards.push({
      title: `Cell`,
      rows: [
        {
          label: `Volume, Density`,
          value: `${format_num(volume, `.1~f`)} Å³, ${format_num(get_density(structure), `.3~f`)} g/cm³`,
          key: `cell-volume-density`,
        },
        info_row(`a, b, c`, `${format_list([a, b, c], `.3~f`, ``)} Å`, `cell-abc`),
        info_row(`α, β, γ`, format_list([alpha, beta, gamma], `.2~f`, `°`), `cell-angles`),
      ],
    })
    if (!sym_data) return cards
    const { operations } = sym_data
    const { translations, rotations, roto_translations } = count_symmetry_op_kinds(operations)
    const space_group_symbol = sym_data.hm_symbol.replaceAll(/\s+/g, ``)
    cards.push({
      title: `Symmetry`,
      rows: [
        {
          label: `Space Group`,
          value: space_group_symbol
            ? `${sym_data.number} (${space_group_symbol})`
            : String(sym_data.number),
          key: `symmetry-space-group`,
        },
        info_row(`Hall Number`, String(sym_data.hall_number), `symmetry-hall-number`),
        info_row(`Pearson Symbol`, sym_data.pearson_symbol, `symmetry-pearson-symbol`),
        {
          label: `Symmetry Ops`,
          value: `${operations.length} (${translations} trans, ${rotations} rot, ${roto_translations} roto-trans)`,
          key: `symmetry-operations-total`,
        },
      ],
    })
    return cards
  })

  let site_search = $state(``)
  const site_matches = $derived.by(() => {
    const query = site_search.trim().toLowerCase()
    if (!pane_open || !query) return []
    const matches: { idx: number; label: string }[] = []
    for (const [idx, site] of displayed_structure.sites.entries()) {
      const element = site.species.map((species) => species.element).join(`/`)
      const label = `${element}${idx + 1}`
      const names = site.species
        .map((species) => element_core.get(species.element)?.name)
        .join(` `)
      if (`${label} ${names}`.toLowerCase().includes(query) || String(idx + 1) === query) {
        matches.push({ idx, label })
        if (matches.length === 20) break
      }
    }
    return matches
  })
  let analysis_open = $state(false)
  // The analysis plots (and the plot code they share) load on demand, not with every Structure.
  // Quoted, not backticks: svelte-package only rewrites #lib in quoted specifiers for dist/
  const load_analysis_plots = () =>
    Promise.all([
      import('#lib/rdf/RdfPlot.svelte'),
      import('#lib/coordination/CoordinationBarPlot.svelte'),
      import('#lib/bond-angles/BondAnglePlot.svelte'),
      import('#lib/topology/TopologyPlot.svelte'),
    ])
  const rdf_structure = $derived(has_usable_lattice(structure) ? structure : undefined)
  // A boolean, so a new periodic structure keeps the user's plot choice
  const rdf_available = $derived(Boolean(rdf_structure))
  let analysis_kind = $derived<`rdf` | `coordination` | `angles` | `shells` | `rings`>(
    rdf_available ? `rdf` : `coordination`,
  )
  const plot_props = {
    allow_file_drop: false,
    show_controls: false,
    style: `height: 250px; width: 100%`,
  }

  let site_cards = $derived.by((): SiteCard[] => {
    if (!pane_open) return []
    return selected_sites.flatMap((idx) => {
      const site = displayed_structure.sites[idx]
      // Image sites can disappear during a drag while the parent retains the selection.
      if (!site) return []
      const element = site.species?.[0]?.element || `Unknown`
      const element_name = element_core.get(element as ElementSymbol)?.name ?? element
      const rows: InfoPaneRow[] = []
      for (const [label, key, coords, unit] of [
        [`Frac.`, `fractional`, site.abc, ``],
        [`Cart.`, `cartesian`, site.xyz, ` Å`],
      ] as const) {
        const value = `(${coords.map((coord) => format_num(coord, `.3~f`)).join(`, `)})${unit}`
        rows.push({ label, key, value })
      }
      for (const [prop_key, prop_value] of Object.entries(site.properties ?? {})) {
        const row = format_site_property(prop_key, prop_value)
        if (row) rows.push(row)
      }
      const title = `${element}${idx + 1}`
      return [{ idx, element, title, subtitle: element_name, key: title, rows }]
    })
  })

  const site_card_attrs = (card: SiteCard): HTMLAttributes<HTMLElement> => ({
    class: [
      `site-card selected`,
      { highlighted: highlighted_sites.includes(card.idx) || hovered_site_idx === card.idx },
    ],
    'data-site-idx': card.idx,
    style: `--site-color: ${palette.colors[card.element as ElementSymbol] ?? `#888`}`,
    title: `Click to select ${card.title}. Press c to copy.`,
    role: `button`,
    tabindex: 0,
    onmouseenter: () => set_site_hover(card.idx),
    onmouseleave: () => set_site_hover(null),
    onfocus: () => set_site_hover(card.idx),
    onblur: () => set_site_hover(null),
    onclick: (event) => select_site(card.idx, event),
    onkeydown: (event) => handle_site_keydown(event, card),
  })

  // Through a boolean, like analysis_kind: the rows are rebuilt on every displayed-structure
  // change (image atoms, supercells, edits), which must not undo the user's collapse/expand
  const wyckoff_table_short = $derived(wyckoff_positions.length < 50)
  let wyckoff_table_expanded = $derived(wyckoff_table_short)
</script>

<ViewerPane
  bind:open={pane_open}
  pane_name="structure info"
  class_prefix="structure-info"
  max_width={INFO_PANE_MAX_WIDTH}
  {toggle_props}
  pane_props={{
    ...pane_props,
    style: [`--pane-padding: 4pt; --pane-gap: 2pt`, pane_props?.style]
      .filter(Boolean)
      .join(`; `),
  }}
  closed_icon={InformationOutline}
  {...rest}>
  <div class="structure-info">
    <InfoPaneCards cards={structure_cards} empty_label="structure info" show_filter={false} />

    {#if pane_open}
      {#if wyckoff_positions.length > 0}
        <details class="wyckoff" bind:open={wyckoff_table_expanded}>
          <summary>Wyckoff table ({wyckoff_positions.length})</summary>
          {#if wyckoff_table_expanded}
            <WyckoffTable
              {wyckoff_positions}
              on_sites_hover={(site_indices) => (highlighted_sites = site_indices ?? [])}
              on_click={(site_indices) => (selected_sites = site_indices ?? [])}
              style="width: 100%; margin-top: 2pt; font-size: 0.8em" />
          {/if}
        </details>
      {/if}
      <section class="selected-sites">
        <h4>Selected sites ({site_cards.length})</h4>
        <input
          type="search"
          aria-label="Find site"
          placeholder="Find site by element or index"
          bind:value={site_search} />
        {#if site_search.trim()}
          <div class="site-matches">
            {#each site_matches as { idx, label } (idx)}
              <button
                type="button"
                onclick={(event) => {
                  select_site(idx, event)
                  site_search = ``
                }}>
                {label}
              </button>
            {:else}
              <span>No matching sites.</span>
            {/each}
            {#if site_matches.length === 20}
              <small>First 20 matches. Refine your search for more.</small>
            {/if}
          </div>
        {/if}
        {#if site_cards.length > 0}
          <InfoPaneCards
            cards={site_cards}
            show_filter={false}
            empty_label="selected sites"
            page_size={100}
            card_attrs={site_card_attrs}
            class="site-cards" />
        {:else}
          <p>
            Select atoms in the viewer or find a site above. Shift-click to select several.
          </p>
        {/if}
      </section>

      <details class="analysis" bind:open={analysis_open}>
        <summary>Structure analysis</summary>
        {#if analysis_open}
          <label>
            Plot
            <select aria-label="Structure analysis plot" bind:value={analysis_kind}>
              {#if rdf_structure}<option value="rdf">Radial distribution</option>{/if}
              <option value="coordination">Coordination numbers</option>
              <option value="angles">Bond angles</option>
              <option value="shells">Coordination sequences</option>
              <option value="rings">Ring sizes</option>
            </select>
          </label>
          {#await
            load_analysis_plots() then [
              { default: RdfPlot },
              { default: CoordinationBarPlot },
              { default: BondAnglePlot },
              { default: TopologyPlot },
            ]
          }
            {#if analysis_kind === `rdf` && rdf_structure}
              <RdfPlot
                structures={rdf_structure}
                mode="full"
                cutoff={8}
                n_bins={80}
                show_legend={false}
                {...plot_props} />
            {:else if analysis_kind === `coordination`}
              <CoordinationBarPlot
                structures={structure}
                strategy={bonding_strategy}
                {bonding_options}
                {...plot_props} />
            {:else if analysis_kind === `angles`}
              <BondAnglePlot
                structures={structure}
                strategy={bonding_strategy}
                {bonding_options}
                split_mode="none"
                show_legend={false}
                {...plot_props} />
            {:else if analysis_kind === `shells` || analysis_kind === `rings`}
              <TopologyPlot
                kind={analysis_kind}
                structures={structure}
                strategy={bonding_strategy}
                {bonding_options}
                show_legend={analysis_kind === `rings` ? false : undefined}
                {...plot_props} />
            {/if}
          {:catch error}
            <p role="alert">Analysis plots failed to load: {error.message}</p>
          {/await}
        {/if}
      </details>
    {/if}

    <section>
      <h4>Usage Tips</h4>
      {#each USAGE_TIPS as [label, value] (label)}
        <div class="tips-item">
          <span>{label}</span>
          <span>{value}</span>
        </div>
      {/each}
    </section>
  </div>
</ViewerPane>

<style>
  .structure-info {
    display: grid;
    gap: 4pt;
    --info-card-accent: 0;
    --info-card-padding: 2pt 4pt;
    --info-row-padding: 0;
    --info-card-heading-gap: 1pt;
    :is(section, details) {
      padding-top: 3pt;
      border-top: 1px solid color-mix(in srgb, currentColor 15%, transparent);
    }
    summary {
      cursor: pointer;
      font-weight: 600;
      font-size: 0.95em;
    }
    h4 {
      margin: 3pt 0;
    }
    input[type='search'] {
      width: 100%;
      box-sizing: border-box;
    }
    p {
      font-size: 0.8em;
      margin: 5pt 0;
    }
    .site-matches {
      display: flex;
      flex-wrap: wrap;
      gap: 3pt;
      margin: 4pt 0;
      small {
        width: 100%;
      }
    }
    .analysis label {
      display: flex;
      align-items: center;
      gap: 6pt;
      margin: 6pt 0;
    }
  }
  .structure-info :global(.site-cards) {
    --info-card-padding: 4pt 8pt;
    --info-row-value-align: left;
    font-size: 0.9em; /* times the card table's 0.9em: no smaller than ~10px in a 12px pane */
  }
  .structure-info :global(.site-card) {
    border-left: 3px solid var(--site-color, #888);
    cursor: pointer;
    outline: none;
  }
  /* every card is a selected site; hover/highlight must come after to show through */
  .structure-info :global(.site-card.selected) {
    box-shadow: inset 0 0 0 1px var(--site-color, currentColor);
    background: color-mix(in srgb, var(--site-color, currentColor) 25%, transparent);
  }
  .structure-info :global(.site-card:is(:hover, :focus-visible, .highlighted)) {
    background: color-mix(in srgb, var(--site-color, currentColor) 40%, transparent);
    box-shadow: inset 0 0 0 2px var(--accent-color, #1976d2);
  }
  .tips-item {
    display: grid;
    gap: 1pt;
    padding: 4pt 0;
    font-size: 0.85em;
    line-height: 1.25;
    span:first-child {
      font-weight: 600;
    }
    span:last-child {
      opacity: 0.8;
    }
  }
</style>
