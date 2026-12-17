<script lang="ts">
  import type { VirtualScroll } from 'svelte-widgets/table'
  import { with_defaults } from 'svelte-widgets/utils'
  import { FileExportState } from 'svelte-widgets/browser'
  import { DEFAULT_PNG_DPI } from 'svelte-widgets/figure-export'
  import ExportPane from '#lib/io/ExportPane.svelte'
  import EmptyState from 'svelte-widgets/EmptyState.svelte'
  import { export_sink, json_source, run_export, figure_sources } from 'svelte-widgets/export'
  import type { ExportProps, ExportSources } from 'svelte-widgets/export'
  import {
    hide_controls,
    normalize_show_controls,
    type ShowControlsProp,
  } from '#lib/controls.ts'

  import { contrast_color_memo, is_color, resolve_backdrop } from '#lib/colors/index.ts'
  import { sanitize_html } from 'svelte-widgets/sanitize'
  import { partition_point, quantile_unordered, type Vec2 } from '#lib/math.ts'
  import type { AxisConfig, BasePlotProps, ColorScale } from '#lib/plot/core/types.ts'
  import { get_scale_type_name } from '#lib/plot/core/types.ts'
  import { resolve_color_scale, to_color_scale_config } from '#lib/plot/core/scales.ts'
  import ChartHeaderControls from '#lib/plot/core/components/ChartHeaderControls.svelte'
  import ColorBar from '#lib/plot/core/components/ColorBar.svelte'
  import PlotTooltip from '#lib/plot/core/components/PlotTooltip.svelte'
  import { beside_rect } from '#lib/plot/core/decorations/tooltip.ts'
  import type { Rect } from '#lib/plot/core/layout.ts'
  import type { TooltipProp } from '#lib/tooltip/index.ts'
  import { virtual_window } from 'svelte-widgets/virtual'
  import { format_num, rows_to_csv } from 'svelte-widgets/format'
  import { is_editable_event_target, is_modifier_chord } from 'svelte-widgets/shortcuts'
  import { type ComponentProps, type Snippet, onDestroy, onMount, tick } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'
  import HeatmapMatrixControls from './HeatmapMatrixControls.svelte'
  import {
    type AxisItem,
    type CellContext,
    type CellValue,
    type HeatmapDomainMode,
    type HeatmapValues,
    type MissingCellStyle,
    type SymmetricMode,
    axis_key,
    cell_value_getter,
    matrix_to_rows,
    VIRTUAL_CELL_THRESHOLD,
  } from './index.ts'

  type SelectionMode = `single` | `multi` | `range`
  type AxisOrder =
    | `label`
    | `key`
    | `sort_value`
    | ((value_a: AxisItem, value_b: AxisItem) => number)
  type CellPos = { x_idx: number; y_idx: number }
  type Axis = `x` | `y`

  let {
    x_items,
    y_items,
    values = [],
    color_scale = $bindable(`interpolateViridis`),
    color_overrides = {},
    missing = {},
    backdrop = undefined,
    domain_mode = $bindable(`auto`),
    color_bar = $bindable({}),
    // Interaction props
    active_cell = $bindable(null),
    selected_cells = $bindable([]),
    selection_mode = `single`,
    pinned_cell = $bindable(null),
    tooltip_mode = `hover`,
    disabled = false,
    on_click,
    on_double_click,
    on_select,
    on_context_menu,
    enable_brush = false,
    on_brush,
    // Display props
    tile_size = `6px`,
    gap = `0px`,
    hide_empty = false,
    show_x_labels = true,
    show_y_labels = true,
    stagger_axis_labels = `auto`,
    symmetric = $bindable(false),
    symmetric_label_position = `diagonal`,
    label_style = ``,
    x_order,
    y_order,
    search_query = $bindable(``),
    virtual,
    export_formats,
    export_filename = `heatmap`,
    on_export,
    show_row_summaries = $bindable(false),
    show_col_summaries = $bindable(false),
    show_values = $bindable(false),
    show_controls,
    controls_open = $bindable(false),
    controls_toggle_props,
    controls_pane_props,
    controls_extra,
    x_axis = {},
    y_axis = {},
    tooltip,
    cell,
    children,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `onclick` | `ondblclick` | `oncontextmenu`> &
    ExportProps &
    Pick<BasePlotProps, `controls_toggle_props` | `controls_pane_props`> & {
      // Column items in input order (display order is set by x_order). Index into each values row.
      x_items: AxisItem[]
      // Row items in input order (display order is set by y_order). Index into values.
      y_items: AxisItem[]
      // Cell values: values[y_idx][x_idx], or nested records keyed by item key (y then x). Missing entries render as missing cells.
      values?: HeatmapValues
      // value_range overrides the data-derived color domain per end (null keeps that bound)
      color_scale?: ColorScale
      // CSS colors for single cells, nested like the record form of `values` (y key, then x key)
      color_overrides?: Record<string, Record<string, string>>
      // Styling for cells with no value (null, non-finite, or non-positive on log scales).
      missing?: MissingCellStyle
      // Opaque color painted behind the matrix, used to composite translucent cell fills
      // before picking label contrast. Defaults to the --page-bg token on the matrix.
      backdrop?: string
      // How the color domain is fitted to the data where value_range leaves an end unset: auto uses min/max, robust the 2nd-98th percentile.
      domain_mode?: HeatmapDomainMode
      // null hides the bar; orientation `horizontal` places it below the matrix, else right of it
      color_bar?: Partial<ComponentProps<typeof ColorBar>> | null
      // Hovered cell position, null when none.
      active_cell?: CellPos | null
      // Selected cell positions, updated by clicks per selection_mode.
      selected_cells?: CellPos[]
      // single: click replaces; multi: Cmd/Ctrl+click toggles; range: Shift+click spans
      selection_mode?: SelectionMode
      // Cell whose tooltip is pinned open, null when none; set by clicks unless tooltip_mode is hover.
      pinned_cell?: CellPos | null
      // hover: tooltip follows the pointer; pinned: click pins it; both
      tooltip_mode?: `hover` | `pinned` | `both`
      // Ignore all pointer interaction (hover, click, selection, tooltips).
      disabled?: boolean
      // Called with the clicked cell; delayed briefly when on_double_click is also set to tell the two apart.
      on_click?: (cell: CellContext) => void
      // Called with the double-clicked cell.
      on_double_click?: (cell: CellContext) => void
      // Called with the full selection after each click changes selected_cells.
      on_select?: (cells: CellPos[]) => void
      // Called on right-click of a cell; the browser's context menu is suppressed when set.
      on_context_menu?: (cell: CellContext, event: MouseEvent) => void
      // Drag a cell rectangle for on_brush; x/y_range are its end item indices in rendered order
      enable_brush?: boolean
      // Called with the brushed rectangle and its cells; needs enable_brush.
      on_brush?: (payload: { x_range: Vec2; y_range: Vec2; cells: CellContext[] }) => void
      // Minimum width and height of each cell as a CSS length (e.g. `6px`): cells stretch to fill
      // the width. Virtual scrolling sizes its window in px, so give px (other units count as 12px
      // there) or disable `virtual`.
      tile_size?: string
      // Gap between cells as a CSS length (e.g. `1px`); px only under virtual scrolling, like tile_size.
      gap?: string
      // 'compact' removes all-null rows/cols, 'gaps' hides them but keeps their grid positions
      hide_empty?: false | `compact` | `gaps`
      // Show column labels along the top.
      show_x_labels?: boolean
      // Show row labels along the left.
      show_y_labels?: boolean
      // Alternate labels between the two edges so dense axes stay legible (auto: >= 24 items)
      stagger_axis_labels?: boolean | `auto`
      // For square matrices, render only the `lower` or `upper` triangle (false shows all cells).
      symmetric?: SymmetricMode
      // In symmetric mode, keep labels on the outer edges or hug the diagonal
      symmetric_label_position?: `diagonal` | `edge`
      // Inline CSS applied to every axis label.
      label_style?: string
      // Column order: sort by `label`, `key` or `sort_value`, or a comparator over AxisItems. Unset keeps x_items order.
      x_order?: AxisOrder
      // Row order: sort by `label`, `key` or `sort_value`, or a comparator over AxisItems. Unset keeps y_items order.
      y_order?: AxisOrder
      // Case-insensitive substring filter on item keys/labels of both axes
      search_query?: string
      // Render only cells inside the scroll viewport (both axes): `overscan` extra tracks per
      // side, at least `min_window` (also rendered before measuring). Unset turns it on past
      // VIRTUAL_CELL_THRESHOLD cells (counted before search or hide_empty), false renders every
      // cell. Windowing caps the grid's height at --heatmap-virtual-max-height (default 70vh).
      virtual?: VirtualScroll
      // Mean of each visible row/column in an extra track
      show_row_summaries?: boolean
      // Show the mean of each column in an extra row below the grid.
      show_col_summaries?: boolean
      // Value text in each cell: true formats like the tooltip (format_num's default), a string
      // is a format_num spec. Ignored when `cell` is set
      show_values?: boolean | string
      // Controls pane (HeatmapMatrixControls inside the shell)
      show_controls?: ShowControlsProp<`controls`>
      // Whether the controls pane is open.
      controls_open?: boolean
      // Snippet rendered at the end of the controls pane
      controls_extra?: Snippet
      // Axis config (label used as axis title)
      x_axis?: AxisConfig
      // Row axis config; its label is used as the axis title.
      y_axis?: AxisConfig
      // Hover tooltip: a snippet replaces the default, false disables it.
      tooltip?: TooltipProp<CellContext>
      // Custom cell content rendered inside each cell (replaces show_values text).
      cell?: Snippet<[CellContext]>
      // Extra content rendered inside the matrix container.
      children?: Snippet
    } = $props()

  // Cells on the far side of the diagonal (by rendered rank) are skipped in symmetric mode.
  // This and the other per-cell lookups below are closures over the current props and
  // deriveds, so each of the thousands of rendered cells makes one reactive read per lookup
  // rather than one per prop it consults.
  const is_hidden_cell = $derived.by(() => {
    const [mode, rank_x, rank_y] = [symmetric, ranks.x, ranks.y]
    if (!mode) return (_x_idx: number, _y_idx: number): boolean => false
    return (x_idx: number, y_idx: number): boolean =>
      mode === `lower` ? rank_x[x_idx] > rank_y[y_idx] : rank_x[x_idx] < rank_y[y_idx]
  })

  // === Value resolution ===
  let x_keys = $derived(x_items.map(axis_key))
  let y_keys = $derived(y_items.map(axis_key))
  let get_value = $derived(cell_value_getter(values, x_items, y_items))

  // === Visible rows/columns: search filter, empty removal, ordering ===
  function sort_order(items: AxisItem[], order?: AxisOrder): number[] {
    const indices = items.map((_item, idx) => idx)
    if (!order) return indices
    const text = order === `key` ? axis_key : (item: AxisItem) => item.label
    const cmp: (value_a: AxisItem, value_b: AxisItem) => number =
      typeof order === `function`
        ? order
        : order === `sort_value`
          ? (left_value, right_value) =>
              (left_value.sort_value ?? Infinity) - (right_value.sort_value ?? Infinity)
          : (left_value, right_value) => text(left_value).localeCompare(text(right_value))
    return indices.toSorted((idx_a, idx_b) => cmp(items[idx_a], items[idx_b]))
  }
  let sorted = $derived({ x: sort_order(x_items, x_order), y: sort_order(y_items, y_order) })
  // item index -> rendered rank (grid track under `gaps`, side of the symmetric diagonal)
  const to_ranks = (order: number[]): number[] => {
    const ranks = Array<number>(order.length)
    for (const [rank, idx] of order.entries()) ranks[idx] = rank
    return ranks
  }
  let ranks = $derived({ x: to_ranks(sorted.x), y: to_ranks(sorted.y) })
  let search_query_norm = $derived(search_query.trim().toLowerCase())
  const matches_search = (item: AxisItem): boolean =>
    axis_key(item).toLowerCase().includes(search_query_norm) ||
    item.label.toLowerCase().includes(search_query_norm)

  // Changing the search text doesn't change which tracks contain data.
  const populated = $derived.by(() => {
    if (!hide_empty) return sorted
    const [n_x, n_y] = [x_items.length, y_items.length]
    const [hidden, value_at] = [is_hidden_cell, get_value]
    const col_has_data = new Uint8Array(n_x)
    const row_has_data = new Uint8Array(n_y)
    let unknown_cols = n_x
    for (let y_idx = 0; y_idx < n_y; y_idx++) {
      for (let x_idx = 0; x_idx < n_x; x_idx++) {
        if (row_has_data[y_idx] && col_has_data[x_idx]) continue
        if (hidden(x_idx, y_idx) || value_at(x_idx, y_idx) === null) continue
        if (!col_has_data[x_idx]) {
          col_has_data[x_idx] = 1
          unknown_cols--
        }
        row_has_data[y_idx] = 1
        if (!unknown_cols) break
      }
    }
    return {
      x: sorted.x.filter((idx) => col_has_data[idx]),
      y: sorted.y.filter((idx) => row_has_data[idx]),
    }
  })
  const vis_x = $derived(
    search_query_norm
      ? populated.x.filter((idx) => matches_search(x_items[idx]))
      : populated.x,
  )
  const vis_y = $derived(
    search_query_norm
      ? populated.y.filter((idx) => matches_search(y_items[idx]))
      : populated.y,
  )

  // === Color domain ===
  let use_log = $derived(
    get_scale_type_name(to_color_scale_config(color_scale).type) === `log`,
  )
  // One pass over visible numeric values: min, max, smallest positive (log floor; a
  // Number.MIN_VALUE floor squashed all colors to the top). Robust domains also collect values
  // for quantiles (positive ones on log scales). Filtering rescales the colors.
  const data_domain = $derived.by((): Vec2 => {
    const numeric: number[] = []
    const collect = domain_mode === `robust`
    const [hidden, value_at, log, columns] = [is_hidden_cell, get_value, use_log, vis_x]
    let min = Infinity
    let max = -Infinity
    let pos = Infinity
    for (const y_idx of vis_y) {
      for (const x_idx of columns) {
        if (hidden(x_idx, y_idx)) continue
        const value = value_at(x_idx, y_idx)
        if (typeof value !== `number` || !Number.isFinite(value)) continue
        if (collect && (!log || value > 0)) numeric.push(value)
        if (value < min) min = value
        if (value > max) max = value
        if (value > 0 && value < pos) pos = value
      }
    }
    // Both selections can permute this local array. Nothing retains it after the scan.
    if (collect && numeric.length) {
      const lower = quantile_unordered(numeric, 0.02)
      const upper = quantile_unordered(numeric, 0.98)
      min = lower <= upper ? lower : upper
      max = lower <= upper ? upper : lower
    } else if (collect || min === Infinity) {
      min = 0
      max = 1
    }
    return [log && min <= 0 ? (pos === Infinity ? max : pos) : min, max]
  })
  // Unset value_range ends fit the data domain (lazily), non-positive log floor lifted to the
  // smallest positive value. The color bar spans the same resolved range.
  const ramp = $derived(resolve_color_scale(color_scale, () => data_domain))
  // vertical beside the matrix unless asked for horizontal below it
  let color_bar_side = $derived(color_bar?.orientation === `horizontal` ? `bottom` : `right`)
  // fill for cells with no mappable value (default transparent)
  let missing_fill = $derived(missing.color ?? `transparent`)
  // whether a value lacks a mappable scale color (-> missing fill + label/style decorations)
  const cell_is_missing = $derived.by(() => {
    const log = use_log
    return (val: CellValue): boolean =>
      val === null ||
      (typeof val === `string` ? !is_color(val) : !Number.isFinite(val) || (log && val <= 0))
  })
  const format_value = (raw: number | string): string =>
    typeof raw === `number`
      ? format_num(raw, typeof show_values === `string` ? show_values : undefined)
      : raw
  // Longest value text (missing labels included), which sizes value fonts so every value fits
  // its tile. Past 32 rows or columns a strided sample of about 32x32 cells stands in for all
  const value_chars = $derived.by(() => {
    if (cell || !show_values) return 1
    const [n_x, n_y] = [x_items.length, y_items.length]
    const [x_step, y_step] = [Math.ceil(n_x / 32), Math.ceil(n_y / 32)]
    let longest = 1
    for (let y_idx = 0; y_idx < n_y; y_idx += y_step) {
      for (let x_idx = 0; x_idx < n_x; x_idx += x_step) {
        const raw = get_value(x_idx, y_idx)
        const text =
          raw === null || cell_is_missing(raw) ? (missing.label ?? ``) : format_value(raw)
        longest = Math.max(longest, text.length)
      }
    }
    return longest
  })
  // Resolved per rendered or inspected cell, so offscreen virtualized cells cost nothing
  const background_at = $derived.by(() => {
    const [overrides, keys_x, keys_y] = [color_overrides, x_keys, y_keys]
    const [fill_missing, color_fn] = [missing_fill || null, ramp.color_fn]
    return (
      x_idx: number,
      y_idx: number,
      val: CellValue,
      is_missing: boolean,
    ): string | null => {
      const override = overrides[keys_y[y_idx]]?.[keys_x[x_idx]]
      if (override != null) return override
      if (is_missing) return fill_missing
      return typeof val === `number` ? color_fn(val) : val
    }
  })

  let matrix_el: HTMLDivElement | undefined = $state()
  let root_el: HTMLDivElement | undefined = $state()
  // Cell fills may be translucent (overrides, missing fills), so contrast needs the backdrop
  const page_backdrop = resolve_backdrop(() => matrix_el, { override: () => backdrop })
  // Contrast color per cell, resolved on demand
  const contrast_for_bg = contrast_color_memo({ backdrop: () => page_backdrop.current })

  const build_cell_context = (
    x_idx: number,
    y_idx: number,
    value = get_value(x_idx, y_idx),
    bg_color = is_hidden_cell(x_idx, y_idx)
      ? null
      : background_at(x_idx, y_idx, value, cell_is_missing(value)),
  ): CellContext => ({
    x_item: x_items[x_idx],
    y_item: y_items[y_idx],
    x_idx,
    y_idx,
    value,
    bg_color,
  })

  // === Grid layout ===
  // In symmetric mode, labels stay on outer edges ('edge') or hug the diagonal ('diagonal')
  let diagonal_labels = $derived(Boolean(symmetric) && symmetric_label_position === `diagonal`)
  const staggered = (count: number) =>
    stagger_axis_labels === true || (stagger_axis_labels === `auto` && count >= 24)
  // Split labels between both edges (odd tracks move to the far edge); not for y when
  // symmetric (one side has no cells) and not for x when the labels hug the diagonal
  let split_labels = $derived({
    x: staggered(vis_x.length) && !diagonal_labels,
    y: staggered(vis_y.length) && !symmetric,
  })
  const EDGE_CLASSES = {
    x: [`x-edge-top`, `x-edge-bottom`],
    y: [`y-edge-left`, `y-edge-right`],
  }
  let right_y_labels = $derived(split_labels.y || symmetric === `upper`)
  // 'gaps' keeps a grid track per item so hidden rows/cols leave their positions empty
  let gaps_mode = $derived(hide_empty === `gaps`)
  let col_count = $derived(gaps_mode ? x_items.length : vis_x.length)
  let row_count = $derived(gaps_mode ? y_items.length : vis_y.length)

  // item index -> grid track (0-based; its rank under `gaps`), or null when the item is hidden
  let track_pos = $derived({
    x: new Map(vis_x.map((item_idx, pos) => [item_idx, pos])),
    y: new Map(vis_y.map((item_idx, pos) => [item_idx, pos])),
  })
  const track = (axis: Axis, idx: number): number | null =>
    (gaps_mode ? ranks[axis][idx] : track_pos[axis].get(idx)) ?? null
  const parity = (axis: Axis, idx: number): number => (track(axis, idx) ?? 0) % 2
  // grid lines are 1-based and the first track holds the axis labels
  const grid_line = (axis: Axis, idx: number): number | undefined => {
    const pos = track(axis, idx)
    return pos === null ? undefined : pos + 2
  }
  function x_label_grid_row(x_idx: number): number | undefined {
    if (diagonal_labels) {
      const pos = track(`y`, x_idx)
      if (pos === null) return undefined
      // upper triangle: label below the diagonal (empty lower-left); lower: above it
      return symmetric === `upper` ? Math.min(row_count + 1, pos + 3) : Math.max(1, pos + 1)
    }
    if (split_labels.x && parity(`x`, x_idx))
      return row_count + 2 + (show_col_summaries ? 1 : 0)
    return 1
  }
  const y_label_grid_col = (y_idx: number): number =>
    symmetric === `upper` || (split_labels.y && parity(`y`, y_idx))
      ? col_count + 2 + (show_row_summaries ? 1 : 0)
      : 1

  // === Virtual window ===
  // its own boolean, so new item arrays on one side of the threshold keep virtual_config
  let virtual_auto = $derived(x_items.length * y_items.length > VIRTUAL_CELL_THRESHOLD)
  let virtual_config = $derived(
    with_defaults(virtual ?? virtual_auto, {
      overscan: 3,
      min_window: 0,
    }),
  )
  // Zero is a legitimate size (`0px` gaps are common), so only blank, negative or non-px input
  // falls back (treating 0 as invalid made the window cover a fraction of on-screen cells)
  const parse_px = (size: string): number => {
    const parsed = Number(/^(?<num>[\d.]+)(?:px)?$/.exec(size.trim())?.groups?.num)
    return Number.isFinite(parsed) ? parsed : 12
  }
  // never 0: the window maths divides by it
  let stride_px = $derived(Math.max(1, parse_px(tile_size) + parse_px(gap)))
  let scroll_left = $state(0)
  let scroll_top = $state(0)
  let viewport_width = $state(0)
  let viewport_height = $state(0)
  // where the first cell track starts, past the label track
  let grid_offset_left = $state(0)
  let grid_offset_top = $state(0)
  // Window [start, end) in grid-track space, destructured into primitive deriveds below so
  // scroll events within one track leave the rendered rows and cells untouched
  const window_bounds = (scroll: number, viewport: number, count: number): Vec2 => {
    if (!virtual_config) return [0, count]
    const { start, end } = virtual_window({
      scroll,
      viewport,
      item_size: stride_px,
      count,
      ...virtual_config,
    })
    return [start, end]
  }
  let [x_start, x_end] = $derived(
    window_bounds(scroll_left - grid_offset_left, viewport_width, col_count),
  )
  let [y_start, y_end] = $derived(
    window_bounds(scroll_top - grid_offset_top, viewport_height, row_count),
  )
  // Windowed by rank under `gaps`, else by position in `visible`
  const window_axis = (axis: Axis, start: number, end: number) => {
    const [visible, rank] = axis === `x` ? [vis_x, ranks.x] : [vis_y, ranks.y]
    if (!virtual_config) return visible
    if (!gaps_mode) return visible.slice(start, end)
    // Filtering preserves rank order even when hidden tracks leave gaps.
    const bound = (track_idx: number) =>
      partition_point(visible, (idx) => rank[idx] < track_idx)
    return visible.slice(bound(start), bound(end))
  }
  let render_vis_x = $derived(window_axis(`x`, x_start, x_end))
  let render_vis_y = $derived(window_axis(`y`, y_start, y_end))
  // DOM order: each key keeps its rank from when first rendered, so reordering moves no nodes
  // (grid lines place them). Plain maps: bookkeeping, not reactive state.
  const key_ranks = { x: new Map<string, number>(), y: new Map<string, number>() }
  const in_dom_order = (axis: Axis, idxs: number[], keys: string[]): number[] => {
    const first_seen = key_ranks[axis]
    for (const idx of idxs)
      if (!first_seen.has(keys[idx])) first_seen.set(keys[idx], first_seen.size)
    const rank = (idx: number) => first_seen.get(keys[idx]) ?? 0
    return idxs.toSorted((idx_a, idx_b) => rank(idx_a) - rank(idx_b))
  }
  let dom_x = $derived(in_dom_order(`x`, render_vis_x, x_keys))
  let dom_y = $derived(in_dom_order(`y`, render_vis_y, y_keys))
  // Each column's grid line as --c<item index> on the grid, read by every cell of that column
  let column_vars = $derived(
    dom_x.map((x_idx) => `--c${x_idx}: ${grid_line(`x`, x_idx)}`).join(`; `),
  )
  // Scroll is hot: only read offsets there. Client sizes and grid offsets force sync layout.
  function sync_scroll(): void {
    if (!matrix_el) return
    scroll_left = matrix_el.scrollLeft
    scroll_top = matrix_el.scrollTop
  }
  function measure_viewport(): void {
    if (!matrix_el) return
    sync_scroll()
    viewport_width = matrix_el.clientWidth
    viewport_height = matrix_el.clientHeight
    const first_cell = matrix_el.querySelector<HTMLElement>(`.cell[data-x][data-y]`)
    if (!first_cell) return
    const x_idx = Number(first_cell.dataset.x)
    const y_idx = Number(first_cell.dataset.y)
    grid_offset_left = first_cell.offsetLeft - (track(`x`, x_idx) ?? 0) * stride_px
    grid_offset_top = first_cell.offsetTop - (track(`y`, y_idx) ?? 0) * stride_px
  }
  onMount(measure_viewport)
  // A container resized but never scrolled would keep windowing against its mount viewport
  $effect(() => {
    if (!virtual_config || !matrix_el || typeof ResizeObserver === `undefined`) return
    // Size-guarded: remeasuring re-windows the grid, which can add or drop the scrollbar
    const observer = new ResizeObserver(([{ target }]) => {
      const { clientWidth: width, clientHeight: height } = target
      if (width !== viewport_width || height !== viewport_height) measure_viewport()
    })
    observer.observe(matrix_el)
    return () => observer.disconnect()
  })
  // Label tracks size to content: filtering moves the grid origin without a container resize
  $effect(() => {
    void [vis_x, vis_y, stride_px, show_x_labels, show_y_labels]
    if (virtual_config) measure_viewport()
  })

  // === Selection, brush, tooltip ===
  const cell_pos_key = (x_idx: number, y_idx: number): string => `${x_idx}:${y_idx}`
  let selected_key_set = $derived(
    new Set(selected_cells.map((pos) => cell_pos_key(pos.x_idx, pos.y_idx))),
  )
  let last_selected_cell: CellPos | null = null
  let brush_start: CellPos | null = null
  let brush_end: CellPos | null = null

  // Rectangle between two corners in rendered order and its cells, minus the hidden triangle.
  // Hidden corners (e.g. filtered out by search) drop out; null once an axis has none left.
  function cells_between(corner_a: CellPos, corner_b: CellPos) {
    const span = (axis: Axis, order: number[], start: number, end: number): number[] => {
      const positions = track_pos[axis]
      const first = positions.get(start)
      const last = positions.get(end)
      if (first === undefined) return last === undefined ? [] : [end]
      if (last === undefined) return [start]
      return order.slice(Math.min(first, last), Math.max(first, last) + 1)
    }
    const x_span = span(`x`, vis_x, corner_a.x_idx, corner_b.x_idx)
    const y_span = span(`y`, vis_y, corner_a.y_idx, corner_b.y_idx)
    if (x_span.length === 0 || y_span.length === 0) return null
    const cells: CellPos[] = []
    for (const y_idx of y_span)
      for (const x_idx of x_span)
        if (!is_hidden_cell(x_idx, y_idx)) cells.push({ x_idx, y_idx })
    const ends = (items: number[]): Vec2 => [items[0], items[items.length - 1]]
    return { x_range: ends(x_span), y_range: ends(y_span), cells }
  }

  function update_selected_cells(event: MouseEvent, clicked: CellPos): void {
    const clicked_key = cell_pos_key(clicked.x_idx, clicked.y_idx)
    if (selection_mode === `range` && event.shiftKey && last_selected_cell) {
      selected_cells = cells_between(last_selected_cell, clicked)?.cells ?? [clicked]
    } else if (selection_mode === `multi` && (event.metaKey || event.ctrlKey)) {
      selected_cells = selected_key_set.has(clicked_key)
        ? selected_cells.filter((pos) => cell_pos_key(pos.x_idx, pos.y_idx) !== clicked_key)
        : [...selected_cells, clicked]
      last_selected_cell = clicked
    } else {
      selected_cells = [clicked]
      last_selected_cell = clicked
    }
    on_select?.(selected_cells)
  }

  // active_cell is deferred to rAF so a dense matrix doesn't restyle its cells per pointer
  // move; the tooltip, one component, follows each cell entered at once. It holds the cell's
  // position, not its context, so new values or colors reach a tooltip already open.
  let tooltip_hover = $state<{ pos: CellPos; cell: Rect } | null>(null)
  let active_cell_raf = 0
  let last_hover = { x_idx: -1, y_idx: -1 }
  const cancel_raf = () => {
    if (active_cell_raf !== 0) globalThis.cancelAnimationFrame(active_cell_raf)
    active_cell_raf = 0
  }

  // Pointer handlers first resolve the cell under the event and do nothing when disabled
  const on_cell =
    (handler: (context: CellContext, event: MouseEvent, cell_el: HTMLElement) => void) =>
    (event: MouseEvent) => {
      const cell_el =
        !disabled && event.target instanceof Element
          ? event.target.closest(`[data-x][data-y]`)
          : null
      if (!(cell_el instanceof HTMLElement)) return
      const [x_idx, y_idx] = [Number(cell_el.dataset.x), Number(cell_el.dataset.y)]
      if (Number.isInteger(x_idx) && Number.isInteger(y_idx)) {
        handler(build_cell_context(x_idx, y_idx), event, cell_el)
      }
    }

  function show_tooltip(cell_el: HTMLElement, { x_idx, y_idx }: CellContext): void {
    if (tooltip === false) return
    const { left, top, width, height } = cell_el.getBoundingClientRect()
    tooltip_hover = { pos: { x_idx, y_idx }, cell: { x: left, y: top, width, height } }
  }
  const hide_tooltip = () => (tooltip_hover = null)

  const handle_mouseover = on_cell((context, event, cell_el) => {
    const { x_idx, y_idx } = context
    // Ignore redundant enters on the same cell (nested children)
    if (last_hover.x_idx === x_idx && last_hover.y_idx === y_idx) return
    last_hover = { x_idx, y_idx }
    cancel_raf()
    active_cell_raf = globalThis.requestAnimationFrame(() => {
      active_cell = { x_idx, y_idx }
    })
    // a release outside the window never reaches the window mouseup: drop the brush unreported
    if (brush_start && event.buttons === 0) [brush_start, brush_end] = [null, null]
    if (enable_brush && brush_start) brush_end = { x_idx, y_idx }
    if (tooltip_mode !== `pinned`) show_tooltip(cell_el, context)
  })

  function handle_mouseout(event: MouseEvent) {
    if (disabled) return
    const related = event.relatedTarget
    if (related instanceof Element && related.closest(`[data-x][data-y]`)) return
    last_hover = { x_idx: -1, y_idx: -1 }
    const keep_tooltip =
      tooltip_mode === `pinned` || (tooltip_mode === `both` && pinned_cell !== null)
    if (!keep_tooltip) hide_tooltip()
    cancel_raf()
    active_cell_raf = globalThis.requestAnimationFrame(() => {
      active_cell = null
    })
  }

  // With both handlers set, a click waits out the dblclick window so dblclicks don't fire it
  const DBLCLICK_DELAY_MS = 250
  let click_timeout: ReturnType<typeof setTimeout> | null = null
  let pending_click_key: string | null = null
  function clear_pending_click(): void {
    if (click_timeout !== null) clearTimeout(click_timeout)
    click_timeout = null
    pending_click_key = null
  }
  function schedule_single_click(context: CellContext): void {
    clear_pending_click()
    pending_click_key = cell_pos_key(context.x_idx, context.y_idx)
    click_timeout = setTimeout(() => {
      on_click?.(context)
      clear_pending_click()
    }, DBLCLICK_DELAY_MS)
  }

  const handle_click = on_cell((context, event, cell_el) => {
    const { x_idx, y_idx } = context
    update_selected_cells(event, { x_idx, y_idx })
    if (tooltip_mode !== `hover`) {
      pinned_cell = { x_idx, y_idx }
      show_tooltip(cell_el, context)
    }
    if (!on_click) return
    if (on_double_click) schedule_single_click(context)
    else on_click(context)
  })

  const handle_dblclick = on_cell((context) => {
    if (!on_double_click) return
    const pending = pending_click_key
    clear_pending_click()
    // without on_click nothing is pending, so orphaned dblclicks still fire
    if (!on_click || pending === cell_pos_key(context.x_idx, context.y_idx))
      on_double_click(context)
    else schedule_single_click(context)
  })

  const handle_contextmenu = on_cell((context, event) => {
    if (!on_context_menu) return
    event.preventDefault()
    on_context_menu(context, event)
  })

  const handle_mousedown = on_cell(({ x_idx, y_idx }) => {
    if (!enable_brush) return
    brush_start = { x_idx, y_idx }
    brush_end = brush_start
  })
  function handle_mouseup(): void {
    const rect = brush_start && brush_end && cells_between(brush_start, brush_end)
    if (enable_brush && on_brush && rect) {
      on_brush({
        ...rect,
        cells: rect.cells.map(({ x_idx, y_idx }) => build_cell_context(x_idx, y_idx)),
      })
    }
    brush_start = null
    brush_end = null
  }
  // === Keyboard navigation ===
  // A step past the virtual window scrolls the track in (aligned to the travel edge so cells
  // land just inside the viewport) and waits for the re-render before focusing.
  async function focus_cell(
    x_idx: number,
    y_idx: number,
    x_step = 0,
    y_step = 0,
  ): Promise<void> {
    const cell_node = () => matrix_el?.querySelector(`[data-x="${x_idx}"][data-y="${y_idx}"]`)
    if (virtual_config && matrix_el && !cell_node()) {
      const edge = (axis: Axis, idx: number, step: number, offset: number, extent: number) =>
        Math.max(
          0,
          offset + (track(axis, idx) ?? idx) * stride_px + (step > 0 ? stride_px - extent : 0),
        )
      if (x_step)
        matrix_el.scrollLeft = edge(`x`, x_idx, x_step, grid_offset_left, viewport_width)
      if (y_step)
        matrix_el.scrollTop = edge(`y`, y_idx, y_step, grid_offset_top, viewport_height)
      measure_viewport()
      await tick()
    }
    const target = cell_node()
    if (!(target instanceof HTMLElement)) return
    target.focus()
    active_cell = { x_idx, y_idx }
  }

  const export_state = new FileExportState(() => export_filename)
  // the export pane's image options, which the `e` shortcut exports with too
  let png_dpi = $state(DEFAULT_PNG_DPI)
  let opaque = $state(false)
  // Visible matrix (rendered order) as tidy rows for CSV/JSON; the tiles with their axis
  // titles and color bar as the figure
  const visible_rows = () =>
    matrix_to_rows(
      vis_x.map((x_idx) => x_items[x_idx]),
      vis_y.map((y_idx) => y_items[y_idx]),
      vis_y.map((y_idx) => vis_x.map((x_idx) => get_value(x_idx, y_idx))),
    )
  const export_sources: ExportSources = {
    ...figure_sources(() => root_el),
    // explicit header: object key order would put integer-like labels ("1", "10") first
    csv: () =>
      rows_to_csv(visible_rows(), [
        `y_key`,
        ...vis_x.map((x_idx) => axis_key(x_items[x_idx])),
      ]),
    json: json_source(visible_rows),
  }
  const controls_mode = $derived(normalize_show_controls(show_controls))
  const ARROW_STEPS: Record<string, [x: number, y: number]> = {
    ArrowRight: [1, 0],
    ArrowLeft: [-1, 0],
    ArrowDown: [0, 1],
    ArrowUp: [0, -1],
  }
  function handle_keydown(event: KeyboardEvent): void {
    // `e` downloads a file, so typing mustn't reach it; chords (Cmd+Arrow) stay the browser's
    if (is_editable_event_target(event.target) || is_modifier_chord(event)) return
    if (event.key.toLowerCase() === `e` && !event.repeat) {
      const format = (Object.keys(export_sources) as (keyof ExportSources)[]).find(
        (fmt) => export_formats?.includes(fmt) ?? true,
      )
      const source = format && export_sources[format]
      if (format && source && controls_mode.mode !== `never`)
        void export_state.run(
          (context) => run_export(format, source, { ...context, png_dpi, opaque }),
          export_sink(format, on_export, { png_dpi, opaque }),
        )
      return
    }
    const active_el = event.target // the focused cell: the listener shares its tree
    if (!(active_el instanceof HTMLElement) || !active_el.dataset.x) return
    // Enter and Space activate the focused cell like a click (cells are not buttons)
    if (event.key === `Enter` || event.key === ` `) {
      event.preventDefault()
      return active_el.click()
    }
    const step = ARROW_STEPS[event.key]
    if (!step) return
    const x_idx = Number(active_el.dataset.x)
    const y_idx = Number(active_el.dataset.y)
    event.preventDefault()
    // visible items are in rendered order under both compact and gaps tracks
    let x_pos = track_pos.x.get(x_idx)
    let y_pos = track_pos.y.get(y_idx)
    if (x_pos === undefined || y_pos === undefined) return
    // skip over the hidden triangle in symmetric mode
    while (true) {
      x_pos += step[0]
      y_pos += step[1]
      if (x_pos < 0 || y_pos < 0 || x_pos >= vis_x.length || y_pos >= vis_y.length) return
      if (!is_hidden_cell(vis_x[x_pos], vis_y[y_pos])) break
    }
    void focus_cell(vis_x[x_pos], vis_y[y_pos], step[0], step[1])
  }

  // === Summaries ===
  // Mean over the visible numeric cells of one column (axis x) or row (axis y), null when none
  function axis_mean(axis: Axis, idx: number): number | null {
    let [sum, count] = [0, 0]
    for (const other of axis === `x` ? vis_y : vis_x) {
      const [x_idx, y_idx] = axis === `x` ? [idx, other] : [other, idx]
      const value = get_value(x_idx, y_idx)
      if (is_hidden_cell(x_idx, y_idx) || typeof value !== `number` || !Number.isFinite(value))
        continue
      sum += value
      count++
    }
    return count === 0 ? null : sum / count
  }

  let has_interaction_handlers = $derived(
    !disabled &&
      (Boolean(on_click ?? on_double_click ?? on_context_menu) ||
        selection_mode !== `single` ||
        tooltip_mode !== `hover`),
  )
  // An interactive matrix is a grid widget (one tab stop, arrow keys); otherwise a static table
  let cell_role = $derived(has_interaction_handlers ? `gridcell` : `cell`)
  // Roving tab stop (last focused, else first rendered cell), set imperatively so moving focus
  // touches two cells instead of re-rendering all
  let tab_cell: HTMLElement | null = null
  const handle_focusin = ({ target }: FocusEvent): void => {
    const cell_el = target instanceof Element && target.closest(`[data-x][data-y]`)
    if (!(cell_el instanceof HTMLElement) || cell_el === tab_cell) return
    tab_cell?.setAttribute(`tabindex`, `-1`)
    cell_el.setAttribute(`tabindex`, `0`)
    tab_cell = cell_el
  }
  // Re-pick once virtualization unmounts the tab stop; re-assert after re-enabling resets it
  $effect(() => {
    void [render_vis_x, render_vis_y]
    if (!has_interaction_handlers || !matrix_el) return
    const cell_el = tab_cell?.isConnected
      ? tab_cell
      : matrix_el.querySelector<HTMLElement>(`.cell[data-x][data-y]`)
    cell_el?.setAttribute(`tabindex`, `0`)
    tab_cell = cell_el
  })

  // Reset index-based interaction state when the axis keys change
  const keys_equal = (keys_a: string[], keys_b: string[]): boolean =>
    keys_a.length === keys_b.length && keys_a.every((key, idx) => key === keys_b[idx])
  let prev_axis_keys: { x: string[]; y: string[] } | null = null
  $effect(() => {
    const changed =
      prev_axis_keys !== null &&
      !(keys_equal(x_keys, prev_axis_keys.x) && keys_equal(y_keys, prev_axis_keys.y))
    prev_axis_keys = { x: x_keys, y: y_keys }
    if (!changed) return
    cancel_raf()
    clear_pending_click() // before old cell coordinates can fire on new axes
    active_cell = null
    pinned_cell = null
    selected_cells = []
    last_selected_cell = null
    brush_start = null
    brush_end = null
    last_hover = { x_idx: -1, y_idx: -1 }
    hide_tooltip()
  })

  onDestroy(() => {
    cancel_raf()
    clear_pending_click()
  })
</script>

<svelte:window onmouseup={handle_mouseup} />

{#snippet color_bar_el()}
  {#if color_bar}
    <ColorBar
      title="Value"
      tick_labels={5}
      color_scale={ramp.color_scale}
      orientation={color_bar_side === `right` ? `vertical` : `horizontal`}
      wrapper_style={color_bar_side === `bottom` ? `--cbar-width: 180px;` : undefined}
      {...color_bar}
      class={[`color-bar`, `color-bar-${color_bar_side}`, color_bar.class]}
    />
  {/if}
{/snippet}

<!-- data-export-backdrop: the figure spans the tiles, titles and color bar, not the root's
     own box, background and border -->
<div
  {...rest}
  bind:this={root_el}
  data-export-backdrop
  class={[`heatmap`, color_bar && `color-bar-${color_bar_side}`, rest.class]}
  style:padding-left={y_axis.label ? `1.8em` : undefined}
  style:--n-cols={col_count + (show_row_summaries ? 1 : 0)}
  style:--n-rows={row_count + (show_col_summaries ? 1 : 0)}
  style:--extra-right-y={right_y_labels ? 1 : 0}
  style:--extra-bottom-x={split_labels.x ? 1 : 0}
  style:--tile-size={tile_size}
  style:--gap={gap}
>
  <!-- the charts' header row: export and controls toggles side by side, revealed on hover -->
  <ChartHeaderControls
    show_controls={hide_controls<`controls` | `fullscreen`>(show_controls, `fullscreen`)}
    {controls_toggle_props}
  >
    <!-- its own export pane rather than the row's, to bind the image options the `e` shortcut
         exports with -->
    {#snippet header_controls()}
      <ExportPane
        sources={export_sources}
        {export_formats}
        {on_export}
        state={export_state}
        bind:png_dpi
        bind:opaque
        toggle_props={{ title: `Export` }}
      />
    {/snippet}
    {#snippet controls(toggle_props, visible)}
      <HeatmapMatrixControls
        {toggle_props}
        pane_props={controls_pane_props}
        children={controls_extra}
        bind:controls_open
        bind:color_scale
        bind:domain_mode
        bind:color_bar
        bind:search_query
        bind:symmetric
        bind:show_values
        bind:show_row_summaries
        bind:show_col_summaries
        show_controls={visible}
      />
    {/snippet}
  </ChartHeaderControls>
  {#if !x_items.length || !y_items.length}<EmptyState />{/if}
  <!-- the box the matrix fits: as tall as its tiles need, or as a height on the root leaves -->
  <div class={[`matrix-area`, { virtual: virtual_config }]}>
    <!-- svelte-ignore a11y_mouse_events_have_key_events (hover shows the tooltip; keys move the cells' tab stop and act on the focused cell) -->
    <div
      bind:this={matrix_el}
      class="grid"
      role={has_interaction_handlers ? `grid` : `table`}
      style={column_vars}
      style:--right-y-track={right_y_labels ? `max-content` : `0`}
      style:--bottom-x-track={split_labels.x ? `max-content` : `0`}
      style:--value-chars={value_chars}
      style:gap
      onmouseover={handle_mouseover}
      onmouseout={handle_mouseout}
      onmousedown={handle_mousedown}
      onclick={handle_click}
      ondblclick={handle_dblclick}
      oncontextmenu={handle_contextmenu}
      onkeydown={handle_keydown}
      onfocusin={has_interaction_handlers ? handle_focusin : undefined}
      onscroll={virtual_config ? sync_scroll : undefined}
    >
      {#snippet axis_label(axis: Axis, idx: number)}
        {@const { label } = (axis === `x` ? x_items : y_items)[idx]}
        <div
          class={[
            `${axis}-label`,
            split_labels[axis] && EDGE_CLASSES[axis][parity(axis, idx)],
          ]}
          role={axis === `x` ? `columnheader` : `rowheader`}
          style={label_style || undefined}
          style:grid-column={axis === `x` ? grid_line(`x`, idx) : y_label_grid_col(idx)}
          style:grid-row={axis === `x` ? x_label_grid_row(idx) : grid_line(`y`, idx)}
          title={label}
        >
          {label}
        </div>
      {/snippet}
      <!-- Row means in an extra column on the right, column means in an extra row below -->
      {#snippet summary_cell(axis: Axis, idx: number)}
        {@const summary = axis_mean(axis, idx)}
        <div
          class={[`summary`, axis === `x` ? `summary-col` : `summary-row`]}
          role={cell_role}
          style:grid-column={axis === `x` ? grid_line(`x`, idx) : col_count + 2}
          style:grid-row={axis === `x` ? row_count + 2 : grid_line(`y`, idx)}
        >
          {#if summary != null}{format_num(summary)}{/if}
        </div>
      {/snippet}

      <!-- Rows and columns sit in item order, placed by grid lines (--r per row, --c<idx> on the grid): a reorder
         rewrites those few variables instead of moving and restyling every cell. Row wrappers are display:contents. -->
      {#if show_x_labels}
        <div class="row" role="row">
          {#if show_y_labels}<div class="corner" role="columnheader"></div>{/if}
          {#each dom_x as x_idx (x_keys[x_idx])}{@render axis_label(`x`, x_idx)}{/each}
        </div>
      {/if}

      {#each dom_y as y_idx (y_keys[y_idx])}
        <div class="row" role="row" style:--r={grid_line(`y`, y_idx)}>
          {#if show_y_labels}{@render axis_label(`y`, y_idx)}{/if}
          {#each dom_x as x_idx (x_keys[x_idx])}
            {#if is_hidden_cell(x_idx, y_idx)}
              <div
                class="cell empty"
                role={cell_role}
                style:grid-column="var(--c{x_idx})"
              ></div>
            {:else}
              {@const raw = get_value(x_idx, y_idx)}
              {@const cell_missing = cell_is_missing(raw)}
              {@const bg_color = background_at(x_idx, y_idx, raw, cell_missing)}
              {@const selected = selected_key_set.has(cell_pos_key(x_idx, y_idx))}
              <!-- svelte-ignore a11y_no_noninteractive_tabindex (tabindex only with role gridcell) -->
              <div
                class={[`cell`, { interactive: has_interaction_handlers }]}
                class:selected
                role={cell_role}
                tabindex={has_interaction_handlers ? -1 : undefined}
                aria-selected={has_interaction_handlers ? selected : undefined}
                data-x={x_idx}
                data-y={y_idx}
                style={cell_missing ? missing.style : undefined}
                style:background-color={bg_color}
                style:color={cell || show_values ? contrast_for_bg(bg_color) : undefined}
                style:--heatmap-selected-outline-color={selected
                  ? contrast_for_bg(bg_color)
                  : undefined}
                style:grid-column="var(--c{x_idx})"
              >
                {#if cell}
                  {@render cell(build_cell_context(x_idx, y_idx, raw, bg_color))}
                {:else if cell_missing}
                  {#if missing.label}<span class="cell-value">{missing.label}</span>{/if}
                {:else if show_values && raw !== null}
                  <span class="cell-value">{format_value(raw)}</span>
                {/if}
              </div>
            {/if}
          {/each}
          {#if show_row_summaries}{@render summary_cell(`y`, y_idx)}{/if}
        </div>
      {/each}

      {#if show_col_summaries}
        <div class="row" role="row">
          {#each dom_x as x_idx (x_keys[x_idx])}{@render summary_cell(`x`, x_idx)}{/each}
        </div>
      {/if}

      <!-- an axis shrunk under an open tooltip leaves its indices dangling until the reset effect -->
      {#if tooltip !== false && tooltip_hover && x_items[tooltip_hover.pos.x_idx] && y_items[tooltip_hover.pos.y_idx]}
        {@const { pos, cell } = tooltip_hover}
        {@const context = build_cell_context(pos.x_idx, pos.y_idx)}
        {@const { value, x_item, y_item } = context}
        {@const value_str =
          value == null ? `` : typeof value === `number` ? format_num(value) : String(value)}
        <!-- inline, so it beats PlotTooltip's start default while still reading the variable -->
        <PlotTooltip
          {...beside_rect(cell, `bottom`, 4)}
          fixed
          bg_color={context.bg_color}
          style="text-align: var(--plot-tooltip-text-align, center)"
        >
          {#if typeof tooltip === `function`}
            {@render tooltip(context)}
          {:else}
            {x_item.label} - {y_item.label}{value_str && `: ${value_str}`}
          {/if}
        </PlotTooltip>
      {/if}

      {@render children?.()}
    </div>
    <!-- beside the tiles, in their row of the area: as tall as they are -->
    {#if color_bar_side === `right`}{@render color_bar_el()}{/if}
  </div>

  <!-- axis titles take sub/superscript markup like every other plot's (E<sub>F</sub>) -->
  {#if x_axis.label}<div class="x-title">{@html sanitize_html(x_axis.label)}</div>{/if}
  {#if y_axis.label}<div class="y-title">{@html sanitize_html(y_axis.label)}</div>{/if}
  {#if color_bar_side === `bottom`}{@render color_bar_el()}{/if}
</div>

<style>
  .heatmap {
    position: relative;
    /* the matrix row takes the height a host gives the root, else its own (see .matrix-area);
       titles and a color bar below it take theirs */
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    /* tiles fill the width up to --heatmap-max-tile (or a larger tile_size) each, so small
       matrices stay compact instead of growing 300px tiles. A width or height on the root
       (style, class) replaces this: the matrix then fits the box it is given */
    width: min(
      100%,
      var(--heatmap-max-width, 1200px),
      var(--n-cols) * var(--tile-max) + var(--label-width) + var(--color-bar-space, 0px)
    );
    max-width: var(--heatmap-max-width, 1200px);
    margin-inline: auto;
    --tile-max: max(var(--heatmap-max-tile, 100px), var(--tile-size, 6px));
    /* what the tiles leave of each direction: gaps and an estimate per label track, whose
       real size is only known once laid out. The matrix centers in whatever the estimate
       is off by */
    --label-track: var(--heatmap-label-track, 2em);
    --label-width: calc(
      (1 + var(--extra-right-y, 0)) * var(--label-track) + var(--n-cols) * var(--gap, 0px)
    );
    --label-height: calc(
      (1 + var(--extra-bottom-x, 0)) * var(--label-track) + var(--n-rows) * var(--gap, 0px)
    );
    box-sizing: border-box;
    container-type: inline-size;
    /* the toolbar in the corner, above the column labels' right end and the color bar */
    --viewer-buttons-top: 2px;
    --fullscreen-btn-right: 2px;
    /* the width a color bar beside the tiles takes (see .matrix-area). The root's width above
       reserves it, since the inline-size container has no content width */
    &.color-bar-right {
      --color-bar-space: var(--heatmap-color-bar-space, 5em);
      /* the bar's lowest tick label is centered on its end, half a line below the tiles:
         without an x title under them that is outside the root, where a host clips it */
      &:not(:has(> .x-title)) {
        padding-bottom: 0.6em;
      }
    }
    /* in flow below the matrix and x title, so it never covers cells whatever its height */
    &.color-bar-bottom :global(.color-bar-bottom) {
      margin: 4px auto 0;
    }
    .x-title {
      text-align: center;
      font-size: 0.9em;
      margin-top: 4px;
    }
    /* a placed absolute child is positioned in its grid area, which excludes the root's
       padding: the matrix's cell centers the title on the tiles, right: 100% moves it out
       of that cell into the padding reserved for it instead of onto the row labels */
    .y-title {
      position: absolute;
      grid-area: 1 / 1 / 2 / 2;
      right: 100%;
      top: 50%;
      writing-mode: vertical-lr;
      transform: translateY(-50%) rotate(180deg);
      font-size: 0.9em;
      white-space: nowrap;
    }
  }
  .matrix-area {
    grid-row: 1;
    min-height: 0;
    display: grid;
    /* one row as tall as the matrix, in the middle of the area: the area is as tall as an
       estimate of the label tracks makes it, or as a host makes the root */
    grid-template: fit-content(100%) / minmax(0, 1fr);
    align-content: center;
    /* a size container, so the tiles can fit its height as well as its width. That takes its
       height from outside: the root's when a host sets one, else the height below, which the
       tiles need at the size the root's width gives them (cqi here is the root's) */
    container-type: size;
    --own-tile: max(
      var(--tile-size, 6px),
      min(
        var(--tile-max),
        (100cqi - var(--color-bar-space, 0px) - var(--label-width)) / var(--n-cols)
      )
    );
    contain-intrinsic-block-size: calc(var(--n-rows) * var(--own-tile) + var(--label-height));
    /* windowing reads this box's height: a tall, narrow matrix would grow to all its rows */
    &.virtual {
      max-height: var(--heatmap-virtual-max-height, 70vh);
    }
    /* a column of its own beside the matrix, in its row: the bar ends with the tiles and
       starts below the column labels (or the corner toolbar, which its top tick label must
       clear) */
    .color-bar-right > & {
      /* at least the reserved space (with the gap), so the tile estimates hold */
      grid-template-columns: minmax(0, 1fr) minmax(calc(var(--color-bar-space) - 0.5em), auto);
      column-gap: 0.5em;
      > :global(.color-bar) {
        grid-area: 1 / 2;
        margin-top: var(--heatmap-color-bar-top, max(2em, 30px));
        /* room for the tick labels, which the bar positions absolutely beside itself */
        --cbar-tick-gutter: calc(var(--cbar-tick-label-width) + 4px);
        --cbar-height: auto; /* stretched to the row, which ColorBar's 100% would overshoot */
      }
    }
  }
  .grid {
    display: grid;
    /* square tiles as large as both directions of the area allow (cq units here are the
       area's). Also sizes the text */
    --tile-fill: calc(
      (100cqi - var(--color-bar-space, 0px) - var(--label-width)) / var(--n-cols)
    );
    --tile-px: max(
      var(--tile-size, 6px),
      min(var(--tile-fill), (100cqb - var(--label-height)) / var(--n-rows))
    );
    --column-px: var(--tile-px);
    grid-template-columns:
      max-content repeat(var(--n-cols), minmax(var(--tile-size, 6px), var(--column-px)))
      var(--right-y-track, 0);
    grid-template-rows:
      max-content repeat(var(--n-rows), minmax(var(--tile-size, 6px), var(--tile-px)))
      var(--bottom-x-track, 0);
    position: relative;
    /* shrink-wraps its tracks in the middle of its column, and scrolls once they hit
       tile_size */
    justify-self: center;
    max-width: 100%;
    max-height: 100%;
    overflow: auto;
    /* rows squeeze into the windowed height while columns keep the width's share */
    .virtual > & {
      --column-px: max(var(--tile-size, 6px), min(var(--tile-max), var(--tile-fill)));
    }
  }
  .row {
    display: contents;
  }
  .corner {
    min-width: 0; /* spacer in top-left when both axes have labels */
  }
  .cell {
    /* Recolor dense grids immediately; theme transitions create one animation per cell. */
    transition: none;
    grid-row: var(--r); /* set on the row wrapper */
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    border-radius: var(--heatmap-cell-border-radius, 0);
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: default;
    &.interactive {
      cursor: pointer;
    }
    &.selected {
      box-shadow: inset 0 0 0
        var(
          --heatmap-selected-outline-width,
          clamp(1px, calc(var(--tile-size, 6px) * 0.16), 3px)
        )
        color-mix(
          in srgb,
          var(--heatmap-selected-outline-color, currentColor) 75%,
          transparent
        );
    }
    &.empty {
      pointer-events: none;
    }
    .cell-value {
      /* the longest value fills 95% of a tile at 0.6em per (tabular) character, up to 20px.
         0 below 8px (round() is 0 there), where text no longer reads: tooltips show values */
      --value-px: min(20px, var(--tile-px) * 0.95 / (0.6 * var(--value-chars, 1)));
      font-size: min(var(--value-px), round(down, var(--value-px), 8px) * 100);
      font-variant-numeric: tabular-nums;
      user-select: none;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  }
  :is(.x-label, .y-label) {
    font-size: clamp(10px, calc(var(--tile-px) * 0.5), 14px);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    text-align: center;
  }
  .x-label {
    overflow: visible;
    text-overflow: clip;
    align-items: flex-end;
    padding: 2px;
    &:is(.x-edge-top, .x-edge-bottom) {
      min-height: 1.6em;
    }
    &.x-edge-bottom {
      align-items: flex-start;
    }
  }
  .y-label {
    padding: 0 2px;
    /* dense rows are shorter than the 10px minimum font: clip only the width, else every
       glyph loses its top and bottom (staggered labels have two rows of room) */
    overflow: clip visible;
    &:is(.y-edge-left, .y-edge-right) {
      min-width: 1.6em;
    }
    &.y-edge-left {
      justify-content: flex-end;
      text-align: right;
    }
    &.y-edge-right {
      justify-content: flex-start;
      text-align: left;
    }
  }
  .summary {
    font-size: clamp(9px, calc(var(--tile-px) * 0.3), 16px);
    align-self: center;
    justify-self: center;
    color: var(--text-color-muted, currentColor);
    opacity: 0.9;
  }
</style>
