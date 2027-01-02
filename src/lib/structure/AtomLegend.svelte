<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import {
    contrast_text_color,
    perceived_brightness,
    resolve_backdrop,
  } from '#lib/colors/index.ts'
  import type { CompositionType } from '#lib/composition/index.ts'
  import { element_core } from '#lib/element/core.ts'
  import { is_elem_symbol } from '#lib/element/helpers.ts'
  import type { ElementSymbol } from '#lib/element/types.ts'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { Close, ChevronCollapse, ChevronExpand } from 'svelte-widgets/icons'
  import { display_idx, ELEM_SYMBOLS } from '#lib/labels.ts'
  import { ColorBar } from '#lib/plot/index.ts'
  import { element_radius, site_base_radius } from '#lib/structure/camera-fit.ts'
  import type { AnyStructure } from '#lib/structure/index.ts'
  import { get_element_palette } from '#lib/structure/element-palette.svelte.ts'
  import type { AtomColorMode } from '#lib/settings.ts'
  import { DEFAULTS } from '#lib/settings.ts'
  import type { AtomColorConfig, AtomPropertyColors } from '#lib/structure/atom-properties.ts'
  import {
    DEFAULT_ATOM_COLOR_CONFIG,
    fit_color_scale,
    get_colorable_property_keys,
    get_atom_color_mode_options,
    next_atom_color_config,
  } from '#lib/structure/atom-properties.ts'
  import type { SymmetryDataset } from '#lib/symmetry/index.ts'
  import { type Snippet, untrack } from 'svelte'
  import {
    anchored_popover,
    click_outside,
    close_before_removal,
    tooltip,
  } from 'svelte-widgets/attachments'
  import type { HTMLAttributes } from 'svelte/elements'
  import { SvelteMap, SvelteSet } from 'svelte/reactivity'

  let {
    atom_color_config = $bindable<AtomColorConfig>({ ...DEFAULT_ATOM_COLOR_CONFIG }),
    property_colors = null,
    elements,
    hidden_elements = $bindable(new SvelteSet()),
    hidden_prop_vals = $bindable(new SvelteSet<number | string>()),
    element_mapping = $bindable(),
    element_radius_overrides = $bindable<Partial<Record<ElementSymbol, number>>>({}),
    site_radius_overrides = $bindable<SvelteMap<number, number>>(new SvelteMap()),
    selected_sites = [],
    sym_data = null,
    structure = undefined,
    show_mode_toggle = true,
    on_symmetry_needed,
    children,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `children`> & {
    atom_color_config?: AtomColorConfig
    property_colors?: AtomPropertyColors | null
    elements?: CompositionType
    hidden_elements?: Set<ElementSymbol>
    hidden_prop_vals?: Set<number | string> // Track hidden property values (e.g. Wyckoff positions, coordination numbers)
    // Element remapping: maps original element symbols to new ones (e.g. {'H': 'Na', 'He': 'Cl'})
    element_mapping?: Partial<Record<ElementSymbol, ElementSymbol>>
    // Per-element and per-site radius overrides (absolute values in Angstroms). The site map
    // is mutated in place so the binding keeps its identity.
    element_radius_overrides?: Partial<Record<ElementSymbol, number>>
    site_radius_overrides?: SvelteMap<number, number>
    selected_sites?: number[] // Currently selected site indices
    sym_data?: SymmetryDataset | null
    structure?: AnyStructure | null
    show_mode_toggle?: boolean
    on_symmetry_needed?: () => void // the mode menu opened: Wyckoff coloring needs sym_data
    children?: Snippet
  } = $props()

  const palette = get_element_palette()

  const legend_id = $props.id()

  const titles = { coordination: `Coordination`, wyckoff: `Wyckoff Position` }

  let colorable_property_keys = $derived(get_colorable_property_keys(structure))
  let color_mode_options = $derived(
    get_atom_color_mode_options(structure, Boolean(sym_data), colorable_property_keys),
  )

  let show_element_legend = $derived(
    atom_color_config.mode === `element` && elements && Object.keys(elements).length > 0,
  )
  let show_property_legend = $derived(
    atom_color_config.mode !== `element` && property_colors?.colors.length,
  )
  // Property mode has no fixed title: the coloring's own label is the useful one, as in
  // custom mode, else the key being colored by
  let legend_title = $derived(
    (`label` in atom_color_config && atom_color_config.label) ||
      (atom_color_config.mode === `property` && atom_color_config.property_key) ||
      titles[atom_color_config.mode as keyof typeof titles] ||
      ``,
  )
  let value_labels = $derived(
    atom_color_config.mode === `custom` ? atom_color_config.value_labels : undefined,
  )

  // Dropdown state
  let mode_menu_open = $state(false)
  let mode_toggle_el = $state<HTMLButtonElement>()
  let mode_toggle_visible = $derived(show_mode_toggle || mode_menu_open)

  // Clear hidden property values when the colored quantity changes (mode or property key): the
  // values they name belong to the previous one. A custom color_fn is not part of the key: hosts
  // rebuild it on every derive, which would clear the user's hidden values each time. The
  // previous key is bookkeeping for this effect only, so it stays a plain variable.
  const colored_by = (config: AtomColorConfig): string =>
    `${config.mode}:${`property_key` in config ? config.property_key : ``}`
  let prev_colored_by = untrack(() => colored_by(atom_color_config))
  $effect(() => {
    const current = colored_by(atom_color_config)
    if (current === prev_colored_by) return
    prev_colored_by = current
    untrack(() => hidden_prop_vals.clear())
  })

  // Format display values based on mode. A custom coloring's value_labels name its values.
  // Wyckoff orbit ids are `${multiplicity}${letter}|${element}` (see get_wyckoff_colors) and
  // read as `Fe:4a` — the conventional-cell multiplicity, not a count of displayed atoms, which
  // supercells and image atoms would inflate.
  const format_value = (val: number | string): string => {
    const named = value_labels?.[String(val)]
    if (named !== undefined) return named
    if (typeof val === `number`) return format_num(val, `.3~f`)
    if (!val.includes(`|`)) return val
    const [wyckoff, element] = val.split(`|`, 2)
    return `${element}:${wyckoff}`
  }

  // Map each property value to its first color in a single O(n) pass (reused in
  // categorical and discrete legends). Skips undefined colors if arrays ever drift.
  // Plain Map: built and consumed inside deriveds, so per-entry reactivity would only
  // add a signal per value.
  let color_map = $derived.by(() => {
    const map = new Map<number | string, string>()
    const { values = [], colors: value_colors = [] } = property_colors ?? {}
    for (const [idx, val] of values.entries()) {
      const color = value_colors[idx]
      if (color !== undefined && !map.has(val)) map.set(val, color)
    }
    return map
  })
  const get_property_color = (value: number | string): string => {
    const color = color_map.get(value)
    if (color === undefined)
      throw new Error(`Missing legend color for property value ${value}`)
    return color
  }

  // Property swatches may be translucent (user color overrides), so their text contrast is
  // computed against the page color behind the legend
  let property_legend_node = $state<HTMLDivElement>()
  const backdrop = resolve_backdrop(() => property_legend_node)
  const property_text_color = (background: string): string =>
    contrast_text_color({ bg_color: background, backdrop: backdrop.current })
  // Click handler and labels shared by the discrete-colorbar and categorical value toggles
  const prop_val_toggle = (value: number | string, hidden: boolean) => ({
    onclick: (event: MouseEvent) =>
      (hidden_prop_vals = toggle_visibility(hidden_prop_vals, value, event)),
    title: hidden ? `Show` : `Hide`,
    'aria-label': `${hidden ? `Show` : `Hide`} ${format_value(value)}`,
  })

  // The legend filter darkens saturated swatches, so their perceived brightness is a
  // better text-color signal than maximum contrast against the unfiltered CSS color.
  const element_text_color = (background?: string): string =>
    background ? (perceived_brightness(background) < 0.5 ? `white` : `black`) : `currentColor`

  // a continuous scale has no range for values that are all text, e.g. a custom coloring's names
  let legend_scale = $derived(
    property_colors?.unique_values.every((val) => typeof val === `string`)
      ? `categorical`
      : atom_color_config.scale_type,
  )

  // Continuous integer properties (e.g. coordination numbers) render as a discrete
  // segmented bar with one labeled block per integer value instead of a smooth gradient.
  // Cap segment count so high-cardinality numeric properties keep the gradient bar.
  const MAX_DISCRETE_SEGMENTS = 20
  let is_discrete_numeric = $derived.by(() => {
    const uniq = property_colors?.unique_values
    // Number.isInteger is false for strings/non-numbers (no coercion), so it also
    // excludes categorical (e.g. Wyckoff) data without a separate type check
    return Boolean(
      uniq?.length && uniq.length <= MAX_DISCRETE_SEGMENTS && uniq.every(Number.isInteger),
    )
  })

  function toggle_visibility<T>(set: Set<T>, value: T, event: MouseEvent): Set<T> {
    event.preventDefault()
    event.stopPropagation()
    const new_set = new SvelteSet(set)
    if (new_set.has(value)) new_set.delete(value)
    else new_set.add(value)
    return new_set
  }

  // Element remapping state
  let remap_menu_open = $state<ElementSymbol | null>(null)
  let remap_search = $state(``)
  // Touch has no hover to reveal a chip's ×, so the first tap does, and only the next one opens
  // the color picker
  let tapped_item = $state<string | number | null>(null)
  const dismiss = click_outside({ callback: () => (tapped_item = null) })
  const reveal_on_tap = (key: string | number) => ({
    class: [`legend-item`, { tapped: tapped_item === key }],
    onclickcapture: (event: MouseEvent) => {
      const on_button = event.target instanceof Element && event.target.closest(`button`)
      // a keyboard's click (detail 0) goes straight to the picker, Tab reaches the ×
      if (on_button || !event.detail || tapped_item === key) return
      if (!matchMedia(`(hover: none)`).matches) return
      event.preventDefault()
      tapped_item = key
    },
  })

  const close_remap_menu = (): void => {
    remap_menu_open = null
    remap_search = ``
  }

  // Filtered elements based on search
  let filtered_elements = $derived.by(() => {
    if (!remap_search) return ELEM_SYMBOLS
    const query = remap_search.toLowerCase()
    return ELEM_SYMBOLS.filter((elem) => {
      const data = element_core.get(elem)
      return elem.toLowerCase().includes(query) || data?.name?.toLowerCase().includes(query)
    })
  })

  let sorted_element_entries = $derived.by(() => {
    if (!elements) return []
    const element_amounts = elements as Record<string, number>
    const ordered_known_entries = ELEM_SYMBOLS.flatMap((element_symbol) => {
      const amount = element_amounts[element_symbol]
      return amount === undefined ? [] : [[element_symbol, amount] as const]
    })
    const unknown_entries = Object.entries(element_amounts)
      .filter(([element_symbol]) => !is_elem_symbol(element_symbol))
      .toSorted(([element_a], [element_b]) => element_a.localeCompare(element_b))
    return [...ordered_known_entries, ...unknown_entries]
  })

  function remap_element(from: ElementSymbol, target: ElementSymbol) {
    if (from === target && element_mapping?.[from]) {
      // Remove mapping if mapping back to original element
      const { [from]: _removed_mapping, ...mapping } = element_mapping
      element_mapping = Object.keys(mapping).length > 0 ? mapping : undefined
    } else if (from !== target) {
      element_mapping = { ...element_mapping, [from]: target }
    }
    close_remap_menu()
  }

  // Radius bounds (Angstroms) - max accommodates largest atomic radii (~2.6Å for Cs)
  const MIN_RADIUS = 0.1
  const MAX_RADIUS = 5

  const parse_radius = (value: string): number | null => {
    const num = Number(value)
    return !isNaN(num) && num >= MIN_RADIUS && num <= MAX_RADIUS ? num : null
  }

  function update_element_radius(elem: ElementSymbol, value: string) {
    const radius = parse_radius(value)
    if (radius !== null) {
      element_radius_overrides = { ...element_radius_overrides, [elem]: radius }
    }
  }

  function clear_element_radius(elem: ElementSymbol) {
    const { [elem]: _removed_radius, ...radii } = element_radius_overrides
    element_radius_overrides = radii
  }

  function update_site_radius(site_idx: number, value: string) {
    const radius = parse_radius(value)
    if (radius !== null) site_radius_overrides.set(site_idx, radius)
  }
</script>

{#snippet mode_selector_snippet()}
  <div class="mode-selector">
    <button
      type="button"
      bind:this={mode_toggle_el}
      class={['mode-toggle', { visible: mode_toggle_visible }]}
      onclick={() => {
        mode_menu_open = !mode_menu_open
        if (mode_menu_open) on_symmetry_needed?.()
      }}
      aria-label="Change atom coloring mode"
      aria-expanded={mode_menu_open}
      aria-hidden={mode_toggle_visible ? undefined : true}
      tabindex={mode_toggle_visible ? undefined : -1}
      {@attach tooltip({ placement: `top` })}>
      <Icon icon={mode_menu_open ? ChevronCollapse : ChevronExpand} />
    </button>
    {#if mode_menu_open}
      <div
        class="mode-dropdown"
        out:close_before_removal
        {@attach anchored_popover({
          anchor: mode_toggle_el,
          placement: `top`,
          on_close: () => (mode_menu_open = false),
        })}>
        {#each color_mode_options as [value, label, unavailable] (value)}
          {const hint_id = $derived(unavailable ? `${legend_id}-${value}-hint` : undefined)}
          <button
            type="button"
            class={[`mode-option`, { selected: atom_color_config.mode === value }]}
            disabled={Boolean(unavailable)}
            title={unavailable ?? undefined}
            aria-describedby={hint_id}
            onclick={() => {
              atom_color_config = next_atom_color_config(
                atom_color_config,
                value as AtomColorMode,
                colorable_property_keys,
              )
              mode_menu_open = false
            }}>
            {titles[value as keyof typeof titles] || label}
            {#if unavailable}
              <small id={hint_id} class="mode-unavailable">{unavailable}</small>
            {/if}
          </button>
        {/each}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet site_radius_control_snippet()}
  {#if selected_sites.length === 1}
    {const site_idx = $derived(selected_sites[0])}
    {const site = $derived(structure?.sites?.[site_idx])}
    {#if site}
      {const main_elem = $derived(site.species[0]?.element ?? `?`)}
      <div class="site-radius-control">
        <label
          title="Radius for selected site {display_idx(site_idx)}"
          {@attach tooltip({ placement: `top` })}>
          <span class="site-label">{main_elem}{display_idx(site_idx)}</span>
          <!-- same rule the scene renders with -->
          <input
            type="number"
            min={MIN_RADIUS}
            max={MAX_RADIUS}
            step={0.05}
            value={site_base_radius(site, site_idx, {
              element_radius_overrides,
              site_radius_overrides,
            })}
            oninput={(event) => update_site_radius(site_idx, event.currentTarget.value)} />
          <span class="unit">Å</span>
        </label>
        {#if site_radius_overrides.has(site_idx)}
          <button
            type="button"
            class="reset-btn"
            onclick={() => site_radius_overrides.delete(site_idx)}
            title="Reset to element default"
            {@attach tooltip({ placement: `top` })}>
            ↺
          </button>
        {/if}
      </div>
    {/if}
  {/if}
{/snippet}

{#if show_element_legend}
  <div {...rest} class={[`atom-legend element-legend`, rest.class]}>
    {@render mode_selector_snippet()}
    {#each sorted_element_entries as [elem, amt] (elem)}
      <!-- The scene renders mapped species, so hiding and coloring act on the displayed
        element; only the remap menu addresses the element the file named -->
      {const symbol = $derived(elem as ElementSymbol)}
      {const displayed_elem = $derived(element_mapping?.[symbol] || symbol)}
      {const is_hidden = $derived(hidden_elements.has(displayed_elem))}
      {const color = $derived(palette.colors[displayed_elem])}
      <!-- the swatch already names the element, so the hover hint is just the action; screen
        readers still hear which atoms -->
      {const visibility_label = $derived(
        `${is_hidden ? `Show` : `Hide`} ${displayed_elem} atoms`,
      )}
      <div {...reveal_on_tap(elem)} {@attach tapped_item === elem && dismiss}>
        <label
          title="{element_core.get(displayed_elem)?.name ?? ``}{displayed_elem !== elem
            ? ` (remapped from ${elem})`
            : ``}"
          {@attach tooltip({ placement: `top` })}
          style:background-color={color}
          style:color={element_text_color(color)}
          class={{ 'is-hidden': is_hidden, remapped: displayed_elem !== elem }}
          ondblclick={(event) => {
            event.preventDefault()
            palette.reset(displayed_elem)
          }}
          oncontextmenu={(event) => {
            event.preventDefault()
            remap_menu_open = remap_menu_open === symbol ? null : symbol
            remap_search = ``
          }}>
          {displayed_elem}
          <sub>{format_num(amt, `.3~f`)}</sub>
          <input
            type="color"
            value={color}
            oninput={(event) => palette.set(displayed_elem, event.currentTarget.value)}
            title="Double click to reset color"
            aria-label="{displayed_elem} color" />
        </label>
        <button
          class={['toggle-visibility', { 'element-hidden': is_hidden }]}
          onclick={(event) =>
            (hidden_elements = toggle_visibility(hidden_elements, displayed_elem, event))
          }
          title={is_hidden ? `Show` : `Hide`}
          aria-label={visibility_label}
          {@attach tooltip({ placement: `top` })}
          type="button">
          <Icon icon={Close} />
        </button>
        {#if remap_menu_open === elem}
          <div
            class="remap-dropdown"
            {@attach click_outside({
              // This menu is opened and toggled shut by a right-click on the swatch, and
              // a right-click fires pointerdown but never click. On the `press` default
              // the opening press dismisses immediately and oncontextmenu reopens it, so
              // the swatch could never close it again.
              dismiss_on: `release`,
              callback: close_remap_menu,
            })}>
            <div class="radius-control">
              <!-- the scene sizes atoms by their displayed (mapped) element, like it colors them -->
              <label
                title={`Radius for ${displayed_elem} atoms`}
                {@attach tooltip({ placement: `top` })}>
                <span>Radius ({displayed_elem})</span>
                <input
                  type="number"
                  min={MIN_RADIUS}
                  max={MAX_RADIUS}
                  step={0.05}
                  value={element_radius(displayed_elem, element_radius_overrides)}
                  oninput={(event) =>
                    update_element_radius(displayed_elem, event.currentTarget.value)
                  } />
                <span class="unit">Å</span>
              </label>
              {#if element_radius_overrides[displayed_elem] !== undefined}
                <button
                  type="button"
                  class="reset-btn"
                  onclick={() => clear_element_radius(displayed_elem)}
                  title="Reset to default radius"
                  {@attach tooltip({ placement: `top` })}>
                  ↺
                </button>
              {/if}
            </div>
            <input
              type="text"
              class="remap-search"
              placeholder="Search elements..."
              bind:value={remap_search}
              onkeydown={(event) => {
                if (event.key === `Escape`) close_remap_menu()
                if (event.key !== `Enter`) return
                event.preventDefault()
                // An empty query lists every element. Enter must not pick H.
                if (remap_search.trim() && filtered_elements.length)
                  remap_element(symbol, filtered_elements[0])
              }} />
            <div class="remap-options">
              {#if displayed_elem !== elem}
                <button
                  type="button"
                  class="remap-option reset"
                  onclick={() => remap_element(symbol, symbol)}>
                  Reset to {elem}
                </button>
              {/if}
              {#each filtered_elements as target_elem (target_elem)}
                {const elem_info = $derived(element_core.get(target_elem))}
                <button
                  type="button"
                  class={['remap-option', { selected: displayed_elem === target_elem }]}
                  onclick={() => remap_element(symbol, target_elem)}
                  style:background-color={palette.colors[target_elem]}
                  style:color={element_text_color(palette.colors[target_elem])}>
                  <small style="opacity: 0.6">{elem_info?.number}</small>
                  <b>{target_elem}</b>
                  {elem_info?.name}
                </button>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    {/each}
    {@render site_radius_control_snippet()}
    {@render children?.()}
  </div>
{:else if show_property_legend}
  <div
    bind:this={property_legend_node}
    {...rest}
    class={[
      [`atom-legend property-legend`, rest.class],
      { 'categorical-legend': legend_scale === `categorical` },
    ]}
    style="font-size: var(--struct-legend-font, clamp(9pt, 3cqmin, 14pt)); {rest.style ?? ``}">
    {@render mode_selector_snippet()}
    {#if legend_title}
      <h4 class="legend-header">{legend_title}</h4>
    {/if}
    {#if legend_scale === `continuous` && property_colors && is_discrete_numeric}
      <div class="discrete-colorbar">
        {#each property_colors.unique_values as value (value)}
          {const color = $derived(get_property_color(value))}
          {const is_hidden = $derived(hidden_prop_vals.has(value))}
          <button
            type="button"
            class={['discrete-segment', { 'is-hidden': is_hidden }]}
            style:background-color={color}
            aria-pressed={is_hidden}
            {...prop_val_toggle(value, is_hidden)}
            {@attach tooltip({ placement: `top` })}
            style:color={property_text_color(color)}>
            {format_value(value)}
          </button>
        {/each}
      </div>
    {:else if legend_scale === `continuous` && property_colors}
      {const { color_scale } = $derived(
        fit_color_scale(
          property_colors.unique_values.filter((val) => typeof val === `number`),
          atom_color_config.color_scale ?? DEFAULTS.structure.atom_color_scale,
        ),
      )}
      <!-- ticks at the ends of the range the gradient spans (a set value_range, else the data's).
        Flush inward, they sit side by side, so the bar fits twice the widest label. -->
      <div
        class="property-colorbar"
        title={legend_title}
        {@attach tooltip({ placement: `top` })}>
        <ColorBar
          {color_scale}
          tick_labels={Array.from(new Set(color_scale.value_range))}
          tick_side="secondary"
          bar_style="height: 10px; --cbar-width: max(100px, 2 * var(--cbar-tick-label-width) + 4px);"
          wrapper_style="padding: 0; gap: 2px;"
          style="margin-top: 0" />
      </div>
    {:else if legend_scale === `categorical` && property_colors}
      {#each property_colors.unique_values as value (`${atom_color_config.mode}-${value}`)}
        {const color = $derived(get_property_color(value))}
        {const is_hidden = $derived(hidden_prop_vals.has(value))}
        <div {...reveal_on_tap(value)} {@attach tapped_item === value && dismiss}>
          <span
            class={['category-label', { 'is-hidden': is_hidden }]}
            style:background-color={color}
            style:color={property_text_color(color)}>
            {format_value(value)}
          </span>
          <button
            class={['toggle-visibility', { 'element-hidden': is_hidden }]}
            {...prop_val_toggle(value, is_hidden)}
            {@attach tooltip({ placement: `top` })}
            type="button">
            <Icon icon={Close} />
          </button>
        </div>
      {/each}
    {/if}
    {@render site_radius_control_snippet()}
    {@render children?.()}
  </div>
{/if}

<style>
  .atom-legend {
    position: absolute;
    z-index: var(--legend-z-index, 2);
    /* own compositing layer, or WKWebView paints the canvas over this (see app.css) */
    will-change: transform;
    pointer-events: auto;
    visibility: visible;
    filter: var(--legend-filter, grayscale(10%) brightness(0.95) saturate(0.8));
    display: flex;
    align-items: center;
    /* the chips line up with the toolbar's icons, which have 4px of padding around them */
    --legend-inset: min(8pt, var(--viewer-inset, 1ex) + 4px);
    bottom: var(--struct-legend-bottom, var(--legend-inset));
    right: var(--struct-legend-right, var(--legend-inset));
    gap: var(--struct-legend-gap, clamp(3pt, 2cqmin, 7pt));
  }
  /* min/max ticks flush inward from the bar ends, never centered past the viewer's edge */
  .property-colorbar :global(.tick-label.horizontal:first-child) {
    transform: none;
  }
  .property-colorbar :global(.tick-label.horizontal:last-child:not(:first-child)) {
    transform: translateX(-100%);
  }
  .element-legend {
    /* 9pt floor keeps chips legible in small embeds (gallery cards) where
      the cqmin term collapses */
    font-size: var(--struct-legend-font, clamp(9pt, 2.5cqmin, 12pt));
  }
  .atom-legend .legend-item {
    position: relative;
    display: inline-block;
  }
  .element-legend label,
  .category-label {
    padding: var(--struct-legend-padding, 0 4pt);
    border-radius: var(--struct-legend-radius, var(--border-radius, 3pt));
    line-height: var(--struct-legend-line-height, 1.3);
    display: inline-block;
    white-space: nowrap;
    transition: opacity 0.2s ease;
  }
  .element-legend label {
    cursor: pointer;
    visibility: visible;
  }
  .element-legend label.is-hidden,
  .category-label.is-hidden {
    opacity: 0.4;
  }
  /* transparent but not visibility: hidden, which took the picker (and the remap menu its
     context-menu key opens) out of the tab order */
  .element-legend label input[type='color'] {
    z-index: var(--struct-legend-input-z, 1);
    opacity: 0;
    position: absolute;
    /* cover the chip instead of protruding past it: an invisible input still widens the
       page's scrollable overflow when the legend sits at the viewer's right edge */
    inset: 0;
    width: 100%;
    height: 100%;
  }
  .element-legend label:has(input:focus-visible) {
    outline: 2px solid var(--accent-color, #4a9eff);
  }
  /* Toggle visibility button - shared between element and property legends */
  .atom-legend button.toggle-visibility {
    --cross: 0.4em; /* the drawn × itself */
    position: absolute;
    top: 0;
    right: 0;
    translate: 50% -50%; /* centred on the swatch's top-right corner */
    width: calc(var(--cross) + 6px); /* 3px of circle around the cross */
    height: calc(var(--cross) + 6px);
    padding: 0;
    margin: 0;
    border: none;
    background: light-dark(rgba(0, 0, 0, 0.5), rgba(255, 255, 255, 0.5));
    color: light-dark(white, black);
    border-radius: 50%;
    font-size: 0.9em;
    cursor: pointer;
    display: grid;
    place-items: center;
    opacity: 0;
    transition:
      opacity 0.2s ease,
      background 0.2s ease,
      transform 0.1s ease;
    z-index: 2;
    pointer-events: auto;
  }
  /* an SVG, not the × glyph: fonts set × off the circle's centre. Its cross spans 14/24 of
     the icon box, so the box is that much larger than the cross */
  .atom-legend button.toggle-visibility :global(svg) {
    width: calc(var(--cross) * 24 / 14);
    height: calc(var(--cross) * 24 / 14);
  }
  .atom-legend button.toggle-visibility:is(.element-hidden, :focus-visible),
  .atom-legend .legend-item:is(:hover, .tapped) button.toggle-visibility {
    opacity: 1;
  }
  /* the × and the color picker get finger-sized hit areas past the chip, which stays snug */
  @media (pointer: coarse) {
    .atom-legend {
      gap: var(--struct-legend-gap, 7px); /* taps miss the neighbor's × */
    }
    .element-legend {
      font-size: var(--struct-legend-font, clamp(10.5pt, 2.5cqmin, 12pt));
    }
    .element-legend label input[type='color'] {
      inset: 50% auto auto 50%;
      translate: -50% -50%;
      width: max(24px, 100% + 6px);
      height: 30px;
    }
    .atom-legend button.toggle-visibility {
      min-width: 0;
      min-height: 0;
      &::before {
        content: '';
        position: absolute;
        /* grows upward, clear of the chip's center (a tap there opens the picker), and right only
           to the viewer's edge, also where a host moves the legend closer to it, or the last one
           widens the page */
        --reach: min(var(--struct-legend-right, var(--legend-inset)), var(--legend-inset));
        inset: auto calc(50% - var(--reach)) -2px auto;
        width: 24px;
        height: 24px;
      }
    }
  }
  @media (hover: none) {
    .atom-legend
      .legend-item:not(.tapped)
      button.toggle-visibility:not(.element-hidden, :focus-visible) {
      opacity: 0;
      pointer-events: none;
    }
    .mode-toggle {
      min-width: 32px;
      min-height: 32px;
      margin-block: -6px; /* no taller than the chips, which it would lift off the corner */
      justify-content: center;
      margin-right: -9px; /* the caret sits near the colors, not its tap area's edge */
    }
  }
  .atom-legend button.toggle-visibility:hover {
    background: light-dark(rgba(0, 0, 0, 0.8), rgba(255, 255, 255, 0.8));
    transform: scale(1.15);
  }
  .element-legend sub {
    font-size: 0.85em;
    margin: 0 0 0 -2pt;
  }
  /* the amount subscript drops below the baseline, onto the chip's bottom edge without this */
  .element-legend label:has(sub) {
    padding-bottom: 2pt;
  }
  .element-legend label.remapped {
    outline: 2px dashed var(--accent-color, #4a90d9);
    outline-offset: 1px;
  }
  .remap-dropdown,
  .mode-dropdown {
    --legend-accent: var(
      --accent-color,
      var(--menu-option-selected-color, light-dark(#2563eb, #6ea8ff))
    );
    background: var(--legend-menu-bg, var(--menu-bg, light-dark(#fff, #2f3137)));
    color: var(--legend-menu-color, var(--menu-color, light-dark(#1a1a1a, #eee)));
    border: 1px solid
      var(--legend-menu-border, var(--menu-border, light-dark(#d0d0d4, #44474f)));
    border-radius: var(--legend-menu-border-radius, 4px);
  }
  .remap-dropdown {
    position: absolute;
    bottom: 100%;
    /* the legend hugs the viewer's right edge: grow leftward, not centered past that edge */
    right: 0;
    margin-bottom: 0.4rem;
    box-shadow: 0 4px 8px rgba(0, 0, 0, 0.25);
  }
  .remap-search {
    width: 100%;
    padding: 0.25rem 0.4rem;
    border: none;
    box-sizing: border-box;
    color: inherit;
    background: transparent;
  }
  .remap-options {
    max-height: 250px;
    overflow-y: auto;
  }
  .remap-option {
    display: flex;
    gap: 3pt;
    place-items: center;
    width: 100%;
    border: none;
    border-radius: 0;
  }
  .remap-option:hover {
    filter: brightness(1.1);
  }
  .remap-option.selected {
    outline: 2px solid currentColor; /* the option's text color, contrasting its element's */
    outline-offset: -3px;
  }
  .remap-option.reset {
    background: var(--surface-bg-hover, rgba(128, 128, 128, 0.1));
    font-style: italic;
    color: inherit;
  }
  :is(.radius-control, .site-radius-control) {
    display: flex;
    align-items: center;
    gap: 4pt;
    padding: 0.3rem 0.4rem;
    border-bottom: 1px solid light-dark(rgba(0, 0, 0, 0.1), rgba(255, 255, 255, 0.1));
    & label {
      display: flex;
      align-items: center;
      gap: 4pt;
      font-size: 0.85em;
      white-space: nowrap;
    }
    & input[type='number'] {
      width: 3.5em;
      padding: 2pt 4pt;
      border: 1px solid light-dark(rgba(0, 0, 0, 0.2), rgba(255, 255, 255, 0.2));
      border-radius: var(--border-radius, 3pt);
      font-size: 0.9em;
      text-align: center;
      box-sizing: border-box;
      &:focus {
        outline: 1px solid var(--accent-color, #4a90d9);
      }
    }
    & .unit {
      font-size: 0.8em;
      opacity: 0.7;
    }
    & .reset-btn {
      background: transparent;
      color: inherit;
      border: none;
      padding: 2pt 4pt;
      cursor: pointer;
      font-size: 0.9em;
      opacity: 0.6;
      transition: opacity 0.15s ease;
      &:hover {
        opacity: 1;
      }
    }
  }
  .site-radius-control {
    border-bottom: none;
    padding: 0.2rem 0.4rem;
    background: light-dark(rgba(0, 0, 0, 0.05), rgba(255, 255, 255, 0.05));
    border-radius: var(--border-radius, 3pt);
    & .site-label {
      font-weight: 500;
      min-width: 2em;
    }
  }
  .mode-selector {
    display: flex;
    align-items: center;
    /* extra gap toward the color labels so the chevron groups with the cell-select control */
    margin-right: calc(0.25 * var(--struct-legend-gap, clamp(3pt, 2cqmin, 7pt)));
  }
  .mode-toggle {
    background: transparent;
    color: inherit;
    border: none;
    padding: 0;
    cursor: pointer;
    display: flex;
    align-items: center;
    font-size: 0.9em;
    opacity: 0;
    pointer-events: none;
    transform: translateY(1px);
    transition: opacity 0.2s ease;
  }
  .mode-toggle :global(svg) {
    font-size: 1.15em;
  }
  .mode-toggle.visible {
    opacity: 1;
    pointer-events: auto;
  }
  .mode-dropdown {
    padding: 0;
    box-shadow:
      0 8px 16px -4px rgba(0, 0, 0, 0.3),
      0 4px 8px -2px rgba(0, 0, 0, 0.1);
    display: flex;
    flex-direction: column;
    min-width: 150px;
  }
  .mode-option {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    padding: 0.4rem 0.6rem;
    box-sizing: border-box;
    background: transparent;
    color: inherit;
    border: none;
    border-radius: 0;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.15s ease;
    font-size: 0.85rem;
    white-space: nowrap;
  }
  .mode-unavailable {
    margin-left: auto;
    max-width: 18em;
    white-space: normal;
    font-size: 0.8em;
    opacity: 0.7;
  }
  .mode-option:first-child {
    border-top-left-radius: var(--legend-menu-border-radius, 4px);
    border-top-right-radius: var(--legend-menu-border-radius, 4px);
  }
  .mode-option:last-child {
    border-bottom-left-radius: var(--legend-menu-border-radius, 4px);
    border-bottom-right-radius: var(--legend-menu-border-radius, 4px);
  }
  .mode-option:is(:hover, :focus-visible):enabled {
    background: var(--btn-bg-hover, rgba(128, 128, 128, 0.1));
  }
  .mode-option.selected {
    color: var(--legend-accent);
    font-weight: 500;
  }
  .mode-option:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  /* Discrete color bar: contiguous integer-labeled segments (e.g. coordination numbers) */
  .discrete-colorbar {
    display: flex;
    flex-wrap: wrap; /* 20 values are wider than a phone */
    border-radius: var(--border-radius, 3pt);
    overflow: hidden;
  }
  .discrete-segment {
    flex: 1 1 0;
    min-width: 1.7em;
    height: var(--struct-discrete-bar-height, 16px);
    margin: 0;
    padding: 0 4pt;
    border: none;
    border-radius: 0;
    font-size: 0.85em;
    line-height: 1;
    cursor: pointer;
    display: grid;
    place-items: center;
    transition: opacity 0.2s ease;
    @media (pointer: coarse) {
      min-width: 24px;
      height: max(24px, var(--struct-discrete-bar-height, 16px));
    }
  }
  .discrete-segment.is-hidden {
    opacity: 0.35;
    text-decoration: line-through;
  }
  .legend-header {
    margin: 0;
    font-size: 1em;
    font-weight: 600;
  }
</style>
