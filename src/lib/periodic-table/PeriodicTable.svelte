<script lang="ts">
  import { is_plain_object } from 'svelte-widgets/utils'
  import { format_num } from 'svelte-widgets/format'
  import { viewer_keys } from 'svelte-widgets/attachments'
  import { is_modifier_chord } from 'svelte-widgets/shortcuts'
  import { is_color, resolve_backdrop } from '#lib/colors/index.ts'
  import {
    type ChemicalElement,
    type ElementCategory,
    type ElementSymbol,
    type SplitLayout,
    type TileBadge,
    type TileSegment,
    element_data,
    ElementPhoto,
    ElementTile,
    is_elem_symbol,
    MAX_SEGMENTS,
    resolve_badge,
    SPLIT_LAYOUTS,
  } from '#lib/element/index.ts'
  import { ELEM_SYMBOLS } from '#lib/labels.ts'
  import { array_extent } from '#lib/math.ts'
  import { nice, ticks as d3_ticks } from 'd3-array'
  import { ColorBar } from '#lib/plot/index.ts'
  import PlotTooltip from '#lib/plot/core/components/PlotTooltip.svelte'
  import {
    beside_rect,
    clip_bounds,
    OVERLAY_LAYER_STYLE,
  } from '#lib/plot/core/decorations/tooltip.ts'
  import type { Rect } from '#lib/plot/core/layout.ts'
  import { resolve_color_scale, to_color_scale_config } from '#lib/plot/core/scales.ts'
  import { type ColorScale, get_scale_type_name } from '#lib/plot/core/types.ts'
  import { colors } from '#lib/state.svelte.ts'
  import type { ComponentProps, Snippet } from 'svelte'
  import { ColorKey, type TooltipProp } from '#lib/tooltip/index.ts'
  import { TooltipPin } from '#lib/tooltip/pin.svelte.ts'
  import type { HTMLAttributes, SVGAttributes } from 'svelte/elements'
  import ChartHeaderControls, {
    EXPORT_ONLY,
  } from '#lib/plot/core/components/ChartHeaderControls.svelte'
  import { json_source, type ExportProps } from 'svelte-widgets/export'
  import type { MissingCellStyle } from '#lib/heatmap-matrix/index.ts'
  import type { ScaleContext } from './index.ts'
  import SplitLegend from './SplitLegend.svelte'
  import TableInset from './TableInset.svelte'
  import { dumbbell_lines, TILE_PLOT_GRID, tile_plot_marks } from './tile-plots.ts'
  import type { TileMark, TilePlotConfig, TilePlotData } from './tile-plots.ts'

  // a tile's heat value: scalar or 1-4-segment array of numbers/colors
  type HeatValue = number | string | (number | string)[]

  const default_f_block_inset_tiles = [
    { name: `Lanthanides`, symbol: `La-Lu`, number: `57-71`, category: `lanthanide` },
    { name: `Actinides`, symbol: `Ac-Lr`, number: `89-103`, category: `actinide` },
  ] as const
  let {
    tile_props,
    show_photo = false,
    disabled = false,
    heatmap_values = [],
    links = null,
    color_scale = `interpolateViridis`,
    active_element = $bindable(null),
    active_category = $bindable(null),
    active_elements = $bindable([]),
    gap,
    lanth_act_tiles = tile_props?.show_symbol === false
      ? []
      : [...default_f_block_inset_tiles],
    color_overrides = {},
    labels = {},
    missing = {},
    split_layout = undefined,
    split_labels = undefined,
    tile_badges = {},
    color_bar = {},
    tile_plots = {},
    tile_plot_config = {},
    inset,
    tooltip,
    on_activate,
    // Keydown handler on the table, run before arrow-key tile navigation; call preventDefault() to skip navigation.
    onkeydown: on_table_keydown,
    export_formats,
    export_filename = `periodic-table`,
    on_export,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    // Props spread onto every ElementTile (e.g. show_name, symbol_style); the per-tile active, backdrop, element, href, label, segments and split_layout are set by the table.
    // Its own onmouseenter, onmouseleave, onfocus, onblur and onpointerdown replace yours (as onclick does on interactive tiles, where tile_props.onclick still runs on activation).
    tile_props?: Omit<
      Partial<ComponentProps<typeof ElementTile>>,
      | `active`
      | `backdrop`
      | `badge`
      | `element`
      | `href`
      | `label`
      | `segments`
      | `split_layout`
    >
    // Show a photo of the active element in the empty area left of the f-block rows.
    show_photo?: boolean
    disabled?: boolean // disable hover and click events from updating active_element
    // array (positional by atomic number, can be partial) or object keyed by element symbol.
    // each value is a single number/color or an array of 1-4 numbers/colors for multi-segment
    // tiles. null/omitted -> missing (uses the `missing` fallback); 0 is a real value
    heatmap_values?: Partial<Record<ElementSymbol, HeatValue | null>> | (HeatValue | null)[]
    // links is either string with element property (name, symbol, number, ...) to use as link,
    // or object with mapping element symbols to link
    links?: keyof ChemicalElement | Partial<Record<ElementSymbol, string>> | null
    // Color scale mapping heatmap_values to tile colors: a d3 interpolator name, function or scale config.
    color_scale?: ColorScale
    // Hovered or keyboard-focused element, null when none. Bindable; writes are ignored while disabled.
    active_element?: ChemicalElement | null
    // Element category currently highlighted (e.g. by hovering a lanthanide/actinide inset tile); tiles of this category show as active.
    active_category?: ElementCategory | null
    // array of element symbols or ChemicalElement objects to highlight
    active_elements?: (ElementSymbol | ChemicalElement)[]
    // gap between element tiles as one CSS length (each tile's margin is half of it); overrides
    // the --ptable-gap CSS variable (default 0.3cqw, i.e. 0.3% of the table's width)
    gap?: string
    // show lanthanides and actinides as tiles
    lanth_act_tiles?: {
      name: string
      symbol: string
      number: string
      category: ElementCategory
    }[]
    // Per-element tile color keyed by symbol; wins over the heatmap color scale and exempts the tile from missing styling.
    color_overrides?: Partial<Record<ElementSymbol, string>>
    // Per-element text keyed by symbol, shown instead of the element name (hidden when the tile shows value labels).
    labels?: Partial<Record<ElementSymbol, string>>
    missing?: MissingCellStyle // styling for tiles with no heatmap value
    // control the layout of multi-value splits for all tiles
    split_layout?: SplitLayout
    // Series name per segment of split tiles (2-4, in heatmap value order) or per dumbbell
    // tile plot lane: draws a legend tile with labelled segments (lane rows in the lane
    // colors) in the auto inset. Every array value and the lane count must match its length.
    split_labels?: readonly string[]
    // Corner badge per element, e.g. `{ Fe: { text: '†', title: 'triple point, not 1 atm' } }`
    tile_badges?: Partial<Record<ElementSymbol, TileBadge>>
    // auto color bar shown when heatmap_values is provided; null hides it
    color_bar?: Partial<ComponentProps<typeof ColorBar>> | null
    // Mini plot per element keyed by symbol: `{ values }` bins into a histogram, `{ x, y }` draws
    // markers and/or a line (a list overlays several series). Tiles share axes; the symbol moves
    // to the top-right corner, a `labels` entry or heatmap value under it, the element name hides.
    // Histograms fill the tile behind these labels, other plots sit below them.
    tile_plots?: Partial<Record<ElementSymbol, TilePlotData | null>>
    // Bin count, x/y drawing mode, colors, log heights and shared axis ranges of the tile plots
    tile_plot_config?: TilePlotConfig
    // Content for the empty grid area above the d-block (columns 3-12, top rows); replaces the auto color bar. Receives the active element.
    inset?: Snippet<[{ active_element: ChemicalElement | null }]>
    // Hover tooltip: a snippet replaces the default, false disables it. Clicking a tile without link or on_activate pins it.
    tooltip?: TooltipProp<{
      element: ChemicalElement
      value: HeatValue | null
      active: boolean
      bg_color: string | null
      scale_context: ScaleContext
    }>
    // Called with the element when an unlinked tile is clicked or activated by keyboard; makes tiles focusable buttons.
    on_activate?: (element: ChemicalElement) => void
  } & ExportProps = $props()

  let heat_values = $derived.by(() => {
    if (Array.isArray(heatmap_values)) {
      if (heatmap_values.length > 118) {
        console.error(
          `heatmap_values is an array of numbers/arrays, length should be 118 or less, one for ` +
            `each element possibly omitting elements at the end, got ${heatmap_values.length}`,
        )
        return []
      }
      return heatmap_values
    }
    // keep absent elements as null (distinct from a real 0 value) so they map to the
    // missing fallback while explicit 0 maps through the color scale
    return ELEM_SYMBOLS.map((symbol) => heatmap_values[symbol] ?? null)
  })
  // The heatmap's values by element symbol, when it has any
  const export_sources = $derived(
    heat_values.some((value) => value != null)
      ? {
          json: json_source(() =>
            Object.fromEntries(
              heat_values.flatMap((value, idx) =>
                value == null ? [] : [[ELEM_SYMBOLS[idx], value]],
              ),
            ),
          ),
        }
      : undefined,
  )

  const set_active_element = (element: ChemicalElement | null): void => {
    if (disabled) return
    active_element = element
  }
  const element_href = (element: ChemicalElement): string | undefined =>
    !links
      ? undefined
      : typeof links === `string`
        ? `/${element[links]}`.toLowerCase()
        : links[element.symbol]
  const element_is_interactive = (element: ChemicalElement): boolean =>
    Boolean(element_href(element) || on_activate)
  // tiles with a plot also take keyboard focus, which enlarges their plot in the inset
  const element_is_focusable = (element: ChemicalElement): boolean =>
    element_is_interactive(element) || Boolean(tile_plot_result.marks[element.symbol])
  let active_symbols = $derived(
    new Set(active_elements.map((elem) => (typeof elem === `string` ? elem : elem.symbol))),
  )
  // shared by the tiles and the tooltip snippet, so both agree on what is active. A pinned
  // tooltip's tile stays active like a hovered one.
  const is_active = (element: ChemicalElement): boolean =>
    active_category === element.category ||
    active_element?.name === element.name ||
    pin.is({ element }) ||
    active_symbols.has(element.symbol)
  let focused_symbol = $state<ElementSymbol | null>(null)
  let first_focusable_symbol = $derived(
    element_data.find(element_is_focusable)?.symbol ?? null,
  )
  let roving_symbol = $derived(
    focused_symbol ??
      (active_element && element_is_focusable(active_element)
        ? active_element.symbol
        : first_focusable_symbol),
  )
  // throws on keys that aren't element symbols and malformed series (see tile_plot_marks)
  // and on a tile color scale beside heatmap_values: two scales would need two color bars
  let tile_plot_result = $derived.by(() => {
    if (tile_plot_config.color_scale && heat_nums.length)
      throw new Error(
        `PeriodicTable takes heatmap_values or tile_plot_config.color_scale, not both`,
      )
    return tile_plot_marks(tile_plots, tile_plot_config)
  })
  // Tiles behind plots share one neutral fill instead of category colors that would compete
  // with the plots (heatmap values and color_overrides still win). A CSS var, so tile text
  // inherits the page color in either theme.
  const plot_tile_bg = `var(--ptable-plot-tile-bg, color-mix(in srgb, currentColor 12%, transparent))`
  let has_tile_plots = $derived(Object.keys(tile_plot_result.marks).length > 0)
  // Keys that aren't element symbols (`fe`, `FE`, `Xx`) match no tile, so they're ignored
  $effect(() => {
    const keyed = { heatmap_values, color_overrides, labels, links, tile_badges }
    for (const [prop, record] of Object.entries(keyed)) {
      if (!is_plain_object(record)) continue // arrays, links templates and unset props
      const bad_keys = Object.keys(record).filter((key) => !is_elem_symbol(key))
      if (bad_keys.length)
        console.warn(`PeriodicTable ${prop}: keys must be element symbols, got ${bad_keys}`)
    }
  })
  $effect(() => {
    if (links && on_activate)
      console.warn(
        `PeriodicTable links use native link activation; on_activate applies only to unlinked tiles.`,
      )
  })

  // The hovered tile's box in table coordinates, and the box that would clip a tooltip there:
  // the table itself when it pans (phones), so f-block tooltips flip above their tiles
  // `labeled`: value labels the tile shows, so the tooltip lists the values only when it hides
  // some (tiles too small for labels, colors, off-scale values, segments past four)
  type TileTooltip = { element: ChemicalElement; tile: Rect; bounds: Rect; labeled: number }
  let tooltip_hover = $state<TileTooltip | null>(null)
  // Clicking a tile without a link or on_activate pins its tooltip, as does a touch preview
  const pin = new TooltipPin<TileTooltip, Pick<TileTooltip, `element`>>({
    key: ({ element }) => element.symbol,
  })
  const shown_tooltip = $derived(pin.shown(tooltip_hover))

  // Touch has no hover, so the first tap on a tile only selects it (active ring, pinned
  // tooltip, inset) and a second tap follows its link or fires on_activate. Mouse clicks
  // unaffected. Plain (non-state) flag: it's consumed by the click of the same tap.
  let tap_is_preview = false
  const handle_tile_pointerdown = (element: ChemicalElement, event: PointerEvent): void => {
    // a plot tile is focusable for keyboards only: a mouse focus would hold its enlarged plot
    // (end_hover restores the focused tile) after the pointer moves on. The click still runs.
    if (event.pointerType === `mouse` && !element_is_interactive(element))
      event.preventDefault()
    tap_is_preview =
      event.pointerType === `touch` && !disabled && active_element?.symbol !== element.symbol
    // select here rather than relying on the compat mouseenter a tap usually emits: without
    // it the second tap would still see another tile active and preview again
    if (tap_is_preview) {
      set_active_element(element)
      handle_tooltip_enter(element, event.currentTarget)
      pin.value = tooltip_hover
    }
  }
  const handle_tile_click = (
    data: { element: ChemicalElement; event: MouseEvent },
    interactive: boolean,
    activation?: (element: ChemicalElement) => void,
  ): void => {
    const preview = tap_is_preview
    tap_is_preview = false
    // the preview tap pinned on pointerdown; keep a link from navigating until the second tap
    if (preview && interactive) return data.event.preventDefault()
    if (interactive) pin.unpin() // activation ends the preview
    else if (!preview)
      pin.toggle(tooltip_hover?.element.symbol === data.element.symbol ? tooltip_hover : null)
    if (activation) activation(data.element)
    else tile_props?.onclick?.(data)
  }

  function handle_key(event: KeyboardEvent & { currentTarget: HTMLDivElement }): void {
    on_table_keydown?.(event)
    if (disabled || event.defaultPrevented) return
    const row_step = event.key === `ArrowUp` ? -1 : event.key === `ArrowDown` ? 1 : 0
    const col_step = event.key === `ArrowLeft` ? -1 : event.key === `ArrowRight` ? 1 : 0
    // Cmd/Ctrl+Arrow scrolls the page; only bare arrows walk tiles
    if ((!row_step && !col_step) || is_modifier_chord(event)) return

    const tile =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>(`.element-tile`)
        : null
    if (!tile || !event.currentTarget.contains(tile)) return
    const current_element = element_data.find(
      ({ symbol }) => symbol === tile.dataset.elementSymbol,
    )
    if (!current_element) return

    event.preventDefault() // prevent scrolling the page
    event.stopPropagation()

    // Walk the grid, including lanthanides (row 9) and actinides (row 10) below empty row 8
    let target_row = current_element.row + row_step
    let target_col = current_element.column + col_step
    // Sparse links and the table's empty grid cells must not strand keyboard focus.
    while (target_row >= 1 && target_row <= 10 && target_col >= 1 && target_col <= 18) {
      const target_element = element_data.find(
        (element) =>
          element.column === target_col &&
          element.row === target_row &&
          element_is_focusable(element),
      )
      if (target_element) {
        focused_symbol = target_element.symbol
        active_element = target_element
        event.currentTarget
          .querySelector<HTMLElement>(`[data-element-symbol="${target_element.symbol}"]`)
          ?.focus()
        return
      }
      target_row += row_step
      target_col += col_step
    }
  }

  // On hover and on keyboard focus alike, so arrow-key navigation shows each tile's tooltip
  function handle_tooltip_enter(element: ChemicalElement, target: EventTarget | null): void {
    if (tooltip === false || disabled) return
    if (!(target instanceof HTMLElement) || !tooltip_layer) return
    const { left, top, width, height } = target.getBoundingClientRect()
    // both boxes in the coordinates of the tooltip's layer, which starts inside the table's
    // border and scrolls with its content when it pans (phones)
    const origin = tooltip_layer.getBoundingClientRect()
    const tile = { x: left - origin.left, y: top - origin.top, width, height }
    const bounds = clip_bounds(tooltip_layer)
    const labeled = [...target.querySelectorAll(`.value`)].filter(
      (label) => getComputedStyle(label).display !== `none`,
    ).length
    tooltip_hover = { element, tile, bounds, labeled }
  }

  // Hover ends: the keyboard-focused tile, if any, takes the active ring and tooltip back
  const end_hover = (): void => {
    const node = focused_symbol
      ? table_node?.querySelector(`[data-element-symbol="${focused_symbol}"]`)
      : null
    const element = element_data.find(({ symbol }) => symbol === focused_symbol)
    set_active_element(element ?? null)
    tooltip_hover = null
    if (node && element) handle_tooltip_enter(element, node)
  }
  // Escape unpins, else hides a hover or focus tooltip (WCAG 1.4.13); false leaves it to the host
  const dismiss_tooltip = (): boolean => {
    if (pin.unpin()) return true
    if (!tooltip_hover) return false
    tooltip_hover = null
    return true
  }

  let use_log = $derived(
    get_scale_type_name(to_color_scale_config(color_scale).type) === `log`,
  )
  // Numeric heat values usable by the active scale; blank/color strings and missing data
  // cannot enter the domain or labels. Log scales also exclude non-positive values.
  const to_heat_num = (value: number | string | false | null | undefined): number | null => {
    const num = typeof value === `string` && value.trim() ? Number(value) : value
    if (typeof num !== `number` || !Number.isFinite(num) || (use_log && num <= 0)) return null
    return num
  }

  let heat_nums = $derived(
    heat_values
      .flat()
      .map(to_heat_num)
      .filter((num): num is number => num !== null),
  )
  // tile colors and the auto ColorBar over one span: explicit value_range ends win, the data
  // extent fills the rest (non-positive log ends lift to the smallest positive value)
  let ramp = $derived(
    resolve_color_scale(color_scale, () => {
      if (!heat_nums.length) return [0, 1]
      const extent = array_extent(heat_nums)
      // Widen the data-to-color mapping with the bar so its ends don't go flat.
      const { type, value_range, symmetric, midpoint } = to_color_scale_config(color_scale)
      const ticks = color_bar?.tick_labels ?? 3
      if (
        !inset &&
        color_bar?.extend_range &&
        color_bar.snap_ticks !== false &&
        typeof ticks === `number` &&
        ticks > 1 &&
        get_scale_type_name(type) === `linear` &&
        !value_range?.some((end) => end != null) &&
        !symmetric &&
        midpoint === undefined
      )
        return nice(extent[0], extent[1], ticks)
      return extent
    }),
  )
  let heat_range = $derived(ramp.color_scale.value_range)

  // whether a value maps to a heatmap color (false => use the missing fallback). 0 is a
  // real value; only absent/null/non-finite (and <=0 in log mode) count as missing. a
  // multi-value tile is missing only when every segment is missing
  const value_is_missing = (value: HeatValue | false | null): boolean => {
    if (Array.isArray(value)) return value.every(value_is_missing) // [] -> true (missing)
    if (is_color(value)) return false // explicit colors are real values, not missing
    return to_heat_num(value) === null
  }

  const bg_color = (
    value: HeatValue | false | null,
    element: ChemicalElement,
  ): string | null => {
    if (Array.isArray(value)) return bg_color(value[0], element) // arrays: use first value
    if (is_color(value)) return value // already a color string

    const num = to_heat_num(value)
    if (!heat_values.length && has_tile_plots) return plot_tile_bg
    if (!heat_values.length || num === null) return missing_fill(element.category)
    return ramp.color_fn(num)
  }
  // default: category colors for a plain table, gray for missing heatmap data
  const missing_fill = (category: ElementCategory): string => {
    const category_color = colors.category[category] || `#cccccc`
    if (missing.color === `element-category`) return category_color
    return missing.color || (heat_values.length ? `#ccc` : category_color)
  }

  // Categories with an element showing data (a heat value or color override). In heatmap mode
  // the f-block placeholder tiles take the missing fill when their rows below hold no data,
  // else the neutral plot-tile fill: a category tint or any one data color would read as a
  // value of their own.
  let categories_with_data = $derived(
    new Set(
      element_data
        .filter(
          ({ number, symbol }) =>
            color_overrides[symbol] || !value_is_missing(heat_values[number - 1] ?? null),
        )
        .map(({ category }) => category),
    ),
  )
  const placeholder_missing = (category: ElementCategory): boolean =>
    heat_values.length > 0 && !categories_with_data.has(category)
  const placeholder_segments = (category: ElementCategory): TileSegment[] | undefined => {
    if (placeholder_missing(category)) return [{ color: missing_fill(category) }]
    if (heat_values.length || has_tile_plots) return [{ color: plot_tile_bg }]
    return undefined
  }

  // One split_layout goes to every tile: check it fits each split tile's segment count here,
  // naming every misfit, instead of failing in the first tile that can't draw it. Counts past
  // the largest split clamp to it like ElementTile (which keeps its own check for direct use).
  let tile_split_layout = $derived.by(() => {
    if (split_layout === undefined) return undefined
    const misfits = new Map<number, ElementSymbol[]>() // segment count -> symbols
    for (const { number, symbol } of element_data) {
      const value = heat_values[number - 1]
      if (!Array.isArray(value) || (!color_overrides[symbol] && value_is_missing(value)))
        continue
      const count = Math.min(value.length, MAX_SEGMENTS)
      if (SPLIT_LAYOUTS[count]?.includes(split_layout) === false)
        misfits.set(count, [...(misfits.get(count) ?? []), symbol])
    }
    if (misfits.size)
      throw new Error(
        `PeriodicTable split_layout "${split_layout}" doesn't fit every split tile: ${[
          ...misfits,
        ]
          .map(
            ([count, symbols]) =>
              `${count} segments (${symbols.join(`, `)}) allow ${SPLIT_LAYOUTS[count].join(`, `)}`,
          )
          .join(`; `)}`,
      )
    return split_layout
  })

  // The legend must name every segment a split tile draws and every dumbbell lane
  let legend_labels = $derived.by(() => {
    if (!split_labels?.length) return null
    const n_labels = split_labels.length
    const bad_idx = heat_values.findIndex(
      (value) => Array.isArray(value) && value.length !== n_labels,
    )
    const bad_value = heat_values[bad_idx]
    if (Array.isArray(bad_value))
      throw new TypeError(
        `PeriodicTable split_labels has ${n_labels} labels but ${element_data[bad_idx].symbol} has ${bad_value.length} values`,
      )
    const { lanes } = tile_plot_result
    if (!lanes && !heat_values.some(Array.isArray))
      throw new Error(
        `PeriodicTable split_labels name split tile segments or dumbbell lanes, but there are neither`,
      )
    if (lanes && lanes.count !== n_labels)
      throw new Error(
        `PeriodicTable split_labels has ${n_labels} labels but dumbbell tile plots have ${lanes.count} lanes`,
      )
    return split_labels
  })

  // Keep each segment's fill and optional label together.
  const tile_segments = (
    value: HeatValue | false | null,
    element: ChemicalElement,
    override: string | undefined,
    tile_missing: boolean,
  ): TileSegment[] => {
    const values = !tile_missing && Array.isArray(value) ? value : [value]
    return values.map((val) => ({
      color: override ?? bg_color(val, element) ?? undefined,
      value:
        (typeof val === `number` || typeof val === `string`) && to_heat_num(val) !== null
          ? val
          : undefined,
    }))
  }

  // The pinned (clicked) tile's plot, else the active (hovered or focused) one's, enlarged with
  // axes in the auto inset, so it persists on mouseleave like the pinned tooltip (a pinned tile
  // without a plot doesn't block hovered ones): its plot
  // box in px (at most 2.5x wider than tall, centered, so wide insets don't flatten it) and
  // ticks as [px, label], about one per 60px on x and 40px on y
  let zoom_size = $state({ width: 0, height: 0 })
  // With no tile hovered, focused or pinned (the pointer crossing the gap between two tiles
  // or leaving the table), the inset keeps the last enlarged plot instead of flashing the
  // hint; a hovered tile without a plot still shows the hint
  let last_zoomed: ChemicalElement | null = null
  let zoom = $derived.by(() => {
    const targets = [pin.value?.element, active_element]
    const current = targets.find((elem) => elem && tile_plot_result.marks[elem.symbol])
    if (current) last_zoomed = current
    const element = targets.some(Boolean)
      ? current
      : last_zoomed && tile_plot_result.marks[last_zoomed.symbol] && last_zoomed
    const marks = element && tile_plot_result.marks[element.symbol]
    const axes = element && tile_plot_result.axes[element.symbol]
    if (!element || !marks || !axes) return null
    const pad = { left: 40, right: 10, top: 16, bottom: 18 }
    const height = Math.max(0, zoom_size.height - pad.top - pad.bottom)
    const width = Math.max(0, Math.min(zoom_size.width - pad.left - pad.right, 2.5 * height))
    if (!width || !height) return null // unmeasured: every tick would land on one px
    const left = (zoom_size.width - width + pad.left - pad.right) / 2
    const {
      x: [x_lo, x_hi],
      y: [y_lo, y_hi],
      log_y,
    } = axes
    const ticks = (lo: number, hi: number, length: number, px_per_tick: number) =>
      d3_ticks(lo, hi, Math.max(2, Math.floor(length / px_per_tick)))
    const tick = (val: number, px: number) => ({ val, px, text: format_num(val) })
    const y_frac = (val: number): number =>
      log_y ? Math.log1p(val) / Math.log1p(y_hi) : (val - y_lo) / (y_hi - y_lo)
    const lane_px = height / (tile_plot_result.lanes?.count ?? 1) // dumbbell lane height
    // log_y histograms tick 0 and powers of ten on their log(1 + count) heights, skipping
    // any closer than 12px to the tick below so labels don't collide. Dumbbell lanes are
    // rows, not a y scale.
    const y_values = tile_plot_result.lanes
      ? []
      : log_y
        ? [
            0,
            ...Array.from({ length: Math.floor(Math.log10(y_hi)) + 1 }, (_, exp) => 10 ** exp),
          ].filter(
            (val, idx, all) => !idx || height * (y_frac(val) - y_frac(all[idx - 1])) >= 12,
          )
        : ticks(y_lo, y_hi, height, 40)
    return {
      element,
      marks,
      box: { left, top: pad.top, width, height },
      x_ticks: ticks(x_lo, x_hi, width, 60).map((val) =>
        tick(val, left + (width * (val - x_lo)) / (x_hi - x_lo)),
      ),
      y_ticks: y_values.map((val) => tick(val, pad.top + height * (1 - y_frac(val)))),
      // off-range dumbbell values just above their chevron tips, against the box edge they
      // point at (clear of the y axis on the left), so a label stays within its lane under
      // the chevron above. Dropped where lanes are too short for 10px text between chevrons.
      clip_labels: (tile_plot_result.labels?.[element.symbol] ?? []).flatMap(
        ({ x, y, arm, text, color }) => {
          const arm_px = (height * arm) / TILE_PLOT_GRID
          if (lane_px < 2 * arm_px + 12) return []
          const label_x = left + (width * x) / TILE_PLOT_GRID + (x ? 0 : 4)
          const label_y = pad.top + (height * y) / TILE_PLOT_GRID - arm_px - 3
          return [{ x: label_x, y: label_y, anchor: x ? `end` : `start`, text, color }]
        },
      ),
    }
  })

  // the auto color bar explains the heatmap, else the tile plots' color scale
  let color_bar_ramp = $derived(heat_nums.length > 0 ? ramp : tile_plot_result.ramp)
  let should_show_color_bar = $derived(color_bar && !inset && color_bar_ramp)
  let show_split_legend = $derived(Boolean(legend_labels) && !inset)
  // Resolve the shared surface once rather than installing a theme observer per tile.
  let table_node = $state<HTMLDivElement>()
  let tooltip_layer = $state<HTMLDivElement>()
  const page_backdrop = resolve_backdrop(() => table_node)
</script>

<div
  bind:this={table_node}
  {...rest}
  class={[`periodic-table`, rest.class]}
  style:--ptable-gap={gap}
  onkeydown={handle_key}
  {@attach viewer_keys(() => ({ Escape: dismiss_tooltip }))}
  onpointerdown={({ target }) => {
    if (!(target instanceof Element && target.closest(`.element-tile, .plot-tooltip`)))
      pin.unpin()
  }}>
  {#snippet plot_marks(marks: TileMark[], attrs: SVGAttributes<SVGSVGElement>)}
    <svg
      {...attrs}
      viewBox="0 0 {TILE_PLOT_GRID} {TILE_PLOT_GRID}"
      preserveAspectRatio="none"
      style:color={tile_plot_config.color}>
      {#each marks as { kind, d, color }, idx (idx)}
        <!-- bars in the labels' own color are faint, as the labels lie over them -->
        <path
          class={kind}
          {d}
          style:color
          fill-opacity={
            kind === `bars` && !(color ?? tile_plot_config.color) ? 0.4 : undefined
          } />
      {/each}
    </svg>
  {/snippet}
  {#if should_show_color_bar || show_split_legend || (has_tile_plots && !inset)}
    <TableInset
      class={[
        `auto-colorbar-inset`,
        has_tile_plots && `with-tile-plots`,
        show_split_legend && `with-split-legend`,
      ]}>
      {#if show_split_legend && legend_labels}
        {const { lanes } = $derived(tile_plot_result)}
        <SplitLegend
          labels={legend_labels}
          split_layout={lanes ? `lanes` : tile_split_layout}
          colors={lanes?.colors} />
      {/if}
      {#if has_tile_plots}
        <figure
          class="tile-zoom"
          bind:contentRect={
            null,
            (box: DOMRectReadOnly) =>
              ({ width: zoom_size.width, height: zoom_size.height } = box)
          }>
          {#if zoom}
            {const { element, marks, box, x_ticks, y_ticks, clip_labels } = $derived(zoom)}
            {const { left, top, width, height } = $derived(box)}
            <svg role="img" aria-label="{element.name} tile plot">
              <text class="title" x={left} y={top - 8}>{element.number} {element.name}</text>
              <path class="frame" d="M{left} {top}V{top + height}H{left + width}" />
              {#each x_ticks as { val, px, text } (val)}
                <g transform="translate({px} {top + height})">
                  <line y2="4" />
                  <text y="15" text-anchor="middle">{text}</text>
                </g>
              {/each}
              {#each y_ticks as { val, px, text } (val)}
                <g transform="translate({left} {px})">
                  <line x2="-4" />
                  <text x="-7" dy="0.35em" text-anchor="end">{text}</text>
                </g>
              {/each}
              {@render plot_marks(marks, { class: `marks`, x: left, y: top, width, height })}
              {#each clip_labels as { x, y, anchor, text, color }, idx (idx)}
                <text
                  {x}
                  {y}
                  text-anchor={anchor}
                  font-size="10"
                  font-weight="600"
                  style:fill={color}>
                  {text}
                </text>
              {/each}
            </svg>
          {:else}
            <figcaption data-export-exclude>
              Hover, tap or focus a tile to enlarge its plot
            </figcaption>
          {/if}
        </figure>
      {/if}
      {#if should_show_color_bar}
        <ColorBar
          color_scale={color_bar_ramp?.color_scale}
          tick_labels={3}
          extend_range={false}
          tick_side="primary"
          bar_style="width: 100%;"
          {...color_bar} />
      {/if}
    </TableInset>
  {:else}
    {@render inset?.({ active_element })}
  {/if}
  {#each element_data as element (element.number)}
    {const { column, row, symbol } = $derived(element)}
    {const href = $derived(element_href(element))}
    {const tile_activation = $derived(href ? undefined : on_activate)}
    {const value = $derived(heat_values[element.number - 1])}
    {const override = $derived(color_overrides[symbol])}
    {const tile_missing = $derived(
      heat_values.length > 0 && !override && value_is_missing(value),
    )}
    {const interactive = $derived(Boolean(href || on_activate))}
    {const active = $derived(is_active(element))}
    {const marks = $derived(tile_plot_result.marks[symbol])}
    {const focusable = $derived(interactive || Boolean(marks))}
    {const clickable = $derived(
      interactive || tooltip !== false || Boolean(tile_props?.onclick),
    )}
    {const label = $derived(labels[symbol] ?? (tile_missing ? missing.label : undefined))}
    {const style = $derived(
      `grid-column: ${column}; grid-row: ${row};${
        tile_props?.style ? ` ${tile_props.style};` : ``
      }${tile_missing && missing.style ? ` ${missing.style}` : ``}`,
    )}
    <ElementTile
      {...tile_props}
      {element}
      {href}
      backdrop={page_backdrop.current}
      data-element-symbol={symbol}
      segments={tile_segments(value, element, override, tile_missing)}
      {active}
      {label}
      {style}
      onmouseenter={(event: MouseEvent) => {
        set_active_element(element)
        handle_tooltip_enter(element, event.currentTarget)
      }}
      onmouseleave={end_hover}
      onfocus={(event: FocusEvent) => {
        focused_symbol = symbol
        set_active_element(element)
        handle_tooltip_enter(element, event.currentTarget)
      }}
      onblur={() => {
        focused_symbol = null
        set_active_element(null)
        tooltip_hover = null
      }}
      role={
        href ? `link` : tile_activation || (marks && clickable) ? `button` : tile_props?.role
      }
      tabindex={focusable ? (roving_symbol === symbol ? 0 : -1) : tile_props?.tabindex}
      onpointerdown={(event: PointerEvent) => handle_tile_pointerdown(element, event)}
      onclick={
        interactive || tooltip !== false
          ? (data: { element: ChemicalElement; event: MouseEvent }) =>
              handle_tile_click(data, interactive, tile_activation)
          : tile_props?.onclick
      }
      split_layout={tile_split_layout}
      badge={tile_badges[symbol]}
      show_name={(tile_props?.show_name ?? true) && (!marks || label !== undefined)}>
      {#if marks}
        {@render plot_marks(marks, { class: `tile-plot marks`, 'aria-hidden': `true` })}
      {/if}
    </ElementTile>
  {/each}
  <!-- show tile for lanthanides and actinides with text La-Lu and Ac-Lr respectively -->
  {#each lanth_act_tiles as lanth_act_element, idx (lanth_act_element.symbol)}
    {const { category } = $derived(lanth_act_element)}
    {const style = $derived(
      `grid-column: 3; grid-row: ${6 + idx}; ${tile_props?.style ?? ``};${
        placeholder_missing(category) && missing.style ? ` ${missing.style}` : ``
      }`,
    )}
    <ElementTile
      {...tile_props}
      element={lanth_act_element as unknown as ChemicalElement}
      backdrop={page_backdrop.current}
      {style}
      onmouseenter={() => !disabled && (active_category = category)}
      onmouseleave={() => (active_category = null)}
      symbol_style="font-size: 30cqw;"
      segments={placeholder_segments(category)} />
  {/each}
  <!-- vertical offset between the main block and the lanthanide/actinide rows -->
  <div class="spacer"></div>

  {#if show_photo && active_element}
    <ElementPhoto element={active_element} style="grid-area: 9/1/span 2/span 2" />
  {/if}

  <div bind:this={tooltip_layer} class="overlay-layer" style={OVERLAY_LAYER_STYLE}>
    {#if shown_tooltip && tooltip !== false}
      {const { element, tile, bounds, labeled } = $derived(shown_tooltip)}
      {const tooltip_value = $derived(heat_values[element.number - 1])}
      {const values = $derived(
        Array.isArray(tooltip_value)
          ? tooltip_value
          : tooltip_value == null
            ? []
            : [tooltip_value],
      )}
      <!-- inline, so it beats PlotTooltip's start default while still reading the variable -->
      <PlotTooltip
        {...beside_rect(tile, `bottom`, 8)}
        arrow
        constrain_to={bounds}
        pinned={pin.value !== null}
        style="text-align: var(--plot-tooltip-text-align, center)">
        {#if typeof tooltip === `function`}
          {@render tooltip({
            element,
            value: tooltip_value ?? null,
            active: is_active(element),
            bg_color: color_overrides[element.symbol] ?? bg_color(tooltip_value, element),
            scale_context: { min: heat_range[0], max: heat_range[1], color_scale },
          })}
        {:else}
          {const badge_note = $derived(resolve_badge(tile_badges[element.symbol])?.title)}
          {element.name}<br />
          <small>{element.symbol} • {element.number}</small>
          {#if badge_note}
            <br /><small>{badge_note}</small>
          {/if}
          <!-- dumbbell tiles: the anchor and each lane's value, named like the legend -->
          {const lane_lines = $derived(
            dumbbell_lines(tile_plots[element.symbol], {
              labels: legend_labels ?? undefined,
              colors: tile_plot_config.lane_colors,
              float_fmt: tile_props?.float_fmt,
            }),
          )}
          {#each lane_lines as { name, text, color }, idx (idx)}
            <br /><small><ColorKey {color}>{name}</ColorKey>: {text}</small>
          {/each}
          {#if values.length > labeled}
            <!-- split values take their split_labels names -->
            {const names = $derived(
              legend_labels?.length === values.length ? legend_labels : null,
            )}
            <br />
            <!-- numbers formatted like the tile labels, colors verbatim -->
            <small>
              {names ? `` : values.length > 1 ? `Values: ` : `Value: `}{values
                .map(
                  (val, idx) =>
                    `${names ? `${names[idx]}: ` : ``}${
                      typeof val === `string`
                        ? val || `n/a`
                        : Number.isFinite(val)
                          ? format_num(val, tile_props?.float_fmt)
                          : `n/a`
                    }`,
                )
                .join(`, `)}
            </small>
          {/if}
        {/if}
      </PlotTooltip>
    {/if}
  </div>
  <!-- in the empty first row left of He, clear of every tile -->
  <ChartHeaderControls
    show_controls={{ ...EXPORT_ONLY, style: `right: calc(100% / 18 + 4px)` }}
    export_pane={{
      filename: export_filename,
      export_formats,
      on_export,
      sources: export_sources,
    }} />
</div>

<style>
  .periodic-table {
    container-type: inline-size; /* for the tiles' margins and the insets' cqw sizes */
    /* 18 square tiles across, 9.5 down: a caller's height narrows the table to fit instead
       of squeezing rows into overlapping tiles */
    aspect-ratio: 1.8944;
    max-width: 100%;
    /* fill flex and grid parents, which size it to its contained (0) content width */
    contain-intrinsic-inline-size: 100vw;
    min-width: 0;
    margin-inline: auto;
    align-content: start;
    display: grid;
    grid-template-columns: repeat(18, minmax(var(--ptable-min-tile-size, 0px), 1fr));
    position: relative;
  }
  /* The gap between tiles, as their margins: cqw in the table's own gap would measure an
     ancestor container, giving a small table in a wide page the gap of a full-width one */
  .periodic-table > :global(.element-tile) {
    margin: calc(var(--ptable-gap, 0.3cqw) / 2);
  }
  /* Phones: a ~370px table has 20px tiles, too small to read or tap, so below this width tiles
     keep a finger-sized floor and the table pans sideways. The query resolves against the
     nearest ancestor container (none: never applies). `--ptable-min-tile-size: 0` opts out. */
  @container (max-width: 600px) {
    .periodic-table {
      --ptable-min-tile-size: 2rem;
      /* tiles wider than the ratio allows; with overflow clipping, the ratio would cut them */
      aspect-ratio: auto;
      overflow-x: auto;
      overflow-y: hidden;
      /* a sideways flick at either end must not drag the whole page */
      overscroll-behavior-x: contain;
    }
    /* its 10 columns of floor-size tiles reach past the visible part */
    .periodic-table :global(.auto-colorbar-inset) {
      right: auto;
      width: min(100%, calc(100cqw - 4rem));
    }
  }
  .periodic-table :global(.auto-colorbar-inset) {
    place-items: center;
    padding: min(1.5cqw, 1em) min(3cqw, 2em);
    --cbar-font-size: min(4.5cqw, 9pt);
    --cbar-thickness: min(5cqw, 14px);
    --cbar-label-padding: 0 0.4em;
    --cbar-tick-label-padding: 0 0.2em;
    --cbar-tick-gutter: 1.2em;
  }
  .periodic-table :global(.auto-colorbar-inset .colorbar) {
    width: 90%;
    line-height: 1.2;
  }
  /* Paint of the tile plots and their enlarged copy: bars filled, markers and lines stroked */
  .marks {
    overflow: visible;
    fill: none;
    stroke: currentColor;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: var(--stroke);
    path {
      vector-effect: non-scaling-stroke;
    }
    .markers {
      stroke-width: calc(2 * var(--stroke));
    }
    /* dumbbell dots (marks after an anchor tick) stand out from their lines */
    .anchor ~ .markers {
      stroke-width: calc(3 * var(--stroke));
    }
    .bars {
      fill: currentColor;
      stroke: none;
    }
  }
  .tile-plot {
    position: absolute;
    inset: auto 6cqw 6cqw;
    width: 88cqw;
    height: 58cqw;
    z-index: 2;
    --stroke: max(1.5px, 3cqw);
    /* bars fill the tile, behind its labels */
    &:has(> .bars) {
      inset: 0;
      width: 100%;
      height: 100%;
    }
  }
  /* With tile plots the enlarged plot takes the inset's full height beside the color bar */
  .periodic-table :global(.auto-colorbar-inset:is(.with-tile-plots, .with-split-legend)) {
    grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
    place-items: center stretch;
    gap: 1em;
    /* a phone's table scrolls under its always-visible export button; one opting out of that
       with --ptable-min-tile-size: 0 has the button beside this inset, not over it */
    @media (pointer: coarse) {
      padding-top: min(34px, 100 * var(--ptable-min-tile-size, 0px));
    }
  }
  /* The split legend takes the inset's left edge beside the color bar (and enlarged plot);
     declared after the tile-plot columns it overrides */
  .periodic-table :global(.auto-colorbar-inset.with-split-legend) {
    grid-template-columns: minmax(0, auto) minmax(0, 1fr);
  }
  .periodic-table
    :global(.auto-colorbar-inset.with-split-legend.with-tile-plots:has(> .colorbar)) {
    grid-template-columns: minmax(0, auto) minmax(0, 3fr) minmax(0, 2fr);
  }
  .tile-zoom {
    position: relative;
    align-self: stretch;
    margin: 0;
    min-height: 0;
    &:only-child {
      grid-column: 1 / -1;
    }
    font-size: 11px;
    > svg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      overflow: visible;
    }
    .marks {
      --stroke: 2.5px;
    }
    .frame,
    line {
      fill: none;
      stroke: currentColor;
      opacity: 0.5;
    }
    text {
      fill: currentColor;
    }
    .title {
      font-weight: 600;
    }
    figcaption {
      display: grid;
      place-items: center;
      height: 100%;
      opacity: 0.85;
    }
  }
  .periodic-table :global(.element-tile:has(> .tile-plot > .bars) > span:not(.badge)) {
    z-index: 3;
    -webkit-text-stroke: 0.25em var(--label-halo);
    paint-order: stroke;
  }
  /* a label or value under the symbol pushes the top of other plots down */
  .periodic-table
    :global(
      .element-tile:has(> span.name, > span.value:not(.multi-value))
        > .tile-plot:not(:has(> .bars))
    ) {
    height: 50cqw;
  }
  /* Number and symbol share the top row (left and right corners), a label or value sits
     under the symbol, and any plot but a histogram fills the rest above split segments */
  .periodic-table :global(.element-tile:has(> .tile-plot)) {
    :global(.symbol) {
      position: absolute;
      top: 6cqw;
      right: 6cqw;
      /* capped: a larger symbol would run into the number */
      font-size: min(var(--elem-symbol-font-size, 24cqw), 24cqw);
    }
    :global(span.name),
    :global(span.value:not(.multi-value)) {
      top: 31cqw;
      right: 6cqw;
      bottom: auto;
      font-size: 12cqw;
    }
    /* the symbol holds the top-right corner, so a badge sits top-center */
    :global(.badge) {
      top: 3cqw;
      right: auto;
      left: 50%;
      transform: translateX(-50%);
    }
  }
  div.spacer {
    grid-row: 8;
    /* spacer height in tile widths; 0 degenerates the ratio to auto, i.e. no offset */
    aspect-ratio: 1 / var(--ptable-inner-transition-offset, 0.5);
  }
</style>
