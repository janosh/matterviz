import { type Vec2, assert_non_negative } from '#lib/math.ts'
import type { Rect, Sides } from '#lib/plot/core/layout.ts'
import { is_valid_range, max_side_padding, union_ranges } from '#lib/plot/core/shared-axes.ts'

export const FACET_AXES = [`x`, `x2`, `y`, `y2`] as const
const FACET_AXIS_MODES = [`shared`, `free`, `row`, `col`] as const
const FACET_AXIS_VISIBILITY_MODES = [`auto`, `all`, `outer`, `inner`, `none`] as const

export type FacetAxis = (typeof FACET_AXES)[number]
export type FacetAxisMode = (typeof FACET_AXIS_MODES)[number]
export type FacetAxisVisibilityMode = (typeof FACET_AXIS_VISIBILITY_MODES)[number]
export type FacetKey = string | number
export type FacetAxisRanges = Partial<Record<FacetAxis, Vec2>>
export type FacetAxisModes = Record<FacetAxis, FacetAxisMode>
export type FacetAxisVisibilityModes = Partial<Record<FacetAxis, FacetAxisVisibilityMode>>
export type FacetAxisVisibility = Record<FacetAxis, boolean>
type FacetRangeUpdate = Vec2 | null
type FacetRangeUpdateCallback = (axis: FacetAxis, range: FacetRangeUpdate) => void
type FacetSharedBand = `title` | `legend` | `color_bar`

export interface FacetPanel<Datum = unknown> {
  key: FacetKey
  data: Datum
  row?: number
  column?: number
  row_span?: number
  column_span?: number
}

interface PositionedFacetPanel<Datum = unknown> extends Required<FacetPanel<Datum>> {
  index: number
}

interface FacetGridLayout<Datum = unknown> {
  rows: number
  columns: number
  panels: PositionedFacetPanel<Datum>[]
}

export interface FacetPanelLayoutReport {
  padding?: Sides
  // These are the child's intrinsic/auto ranges, not ranges previously supplied by the grid.
  ranges?: FacetAxisRanges
  // Link this panel’s x and y groups for the initial domain and reset only.
  shared_xy_range?: boolean
}

// Shared chrome occupies deterministic outer tracks around the panel grid. Title is
// a top band spanning the full grid; legend and color bar are right-side bands.
export interface FacetSharedBandSizes {
  title_height?: number
  legend_width?: number
  color_bar_width?: number
  gap?: number
}

interface FacetGridGeometry {
  width: number
  height: number
  row_gap?: number
  column_gap?: number
  shared_bands?: FacetSharedBandSizes
}

export interface FacetSharedBandContext {
  band: FacetSharedBand
  rect: Rect
}

export interface ResolvedFacetGridGeometry {
  panel_grid: Rect
  columns: number[]
  rows: number[]
  panels: { key: FacetKey; rect: Rect }[]
  title?: FacetSharedBandContext
  legend?: FacetSharedBandContext
  color_bar?: FacetSharedBandContext
}

// Focused child-plot contract. FacetPanelContext extends this shape so a grid snippet can pass
// its context directly as `<ScatterPlot facet_layout={context} ...>`.
export interface FacetLayoutContext {
  padding: Sides
  ranges: FacetAxisRanges
  axis_visibility: FacetAxisVisibility
  report_layout: (report: FacetPanelLayoutReport) => void
  update_range: FacetRangeUpdateCallback
}

export interface FacetPanelContext<Datum = unknown>
  extends PositionedFacetPanel<Datum>, FacetLayoutContext {
  rect: Rect
}

const assert_integer = (
  value: number,
  name: string,
  minimum: number,
  key?: FacetKey,
): void => {
  if (Number.isInteger(value) && value >= minimum) return
  const panel_text = key === undefined ? `` : ` for facet "${key}"`
  throw new RangeError(`${name}${panel_text} must be an integer >= ${minimum}, got ${value}`)
}

// Assign panels in row-major order while honoring explicit row/column placement and spans.
// Partially explicit placement is supported: a fixed row scans columns and a fixed column scans rows.
export function assign_facet_panels<Datum>(
  panels: readonly FacetPanel<Datum>[],
  columns: number,
  rows?: number,
): FacetGridLayout<Datum> {
  assert_integer(columns, `columns`, 1)
  if (rows !== undefined) assert_integer(rows, `rows`, 1)

  const first_idx_by_key = new Map<FacetKey, number>()
  for (const [panel_idx, panel] of panels.entries()) {
    const duplicate_idx = first_idx_by_key.get(panel.key)
    if (duplicate_idx !== undefined) {
      throw new Error(
        `Duplicate facet key "${panel.key}" at indices ${duplicate_idx} and ${panel_idx}`,
      )
    }
    first_idx_by_key.set(panel.key, panel_idx)
  }

  const occupied: boolean[][] = []
  const positioned_panels: PositionedFacetPanel<Datum>[] = []
  const fits = (row: number, column: number, height: number, width: number) => {
    for (let offset = 0; offset < height; offset++) {
      const taken = occupied[row + offset]
      if (!taken) continue
      for (let col = column; col < column + width; col++) if (taken[col]) return false
    }
    return true
  }
  let first_free = 0
  let required_rows = 0

  for (const [panel_idx, panel] of panels.entries()) {
    const row_span = panel.row_span ?? 1
    const column_span = panel.column_span ?? 1
    assert_integer(row_span, `row_span`, 1, panel.key)
    assert_integer(column_span, `column_span`, 1, panel.key)
    if (column_span > columns) {
      throw new RangeError(
        `column_span for facet "${panel.key}" exceeds ${columns} columns: ${column_span}`,
      )
    }
    if (panel.row !== undefined) assert_integer(panel.row, `row`, 0, panel.key)
    if (panel.column !== undefined) assert_integer(panel.column, `column`, 0, panel.key)
    if (panel.column !== undefined && panel.column + column_span > columns) {
      throw new RangeError(
        `Facet "${panel.key}" ends beyond column ${columns}: column ${panel.column}, span ${column_span}`,
      )
    }
    if (rows !== undefined && panel.row !== undefined && panel.row + row_span > rows) {
      throw new RangeError(
        `Facet "${panel.key}" ends beyond row ${rows}: row ${panel.row}, span ${row_span}`,
      )
    }

    // Only skip occupied cells. A gap too small for a span can still fit a later panel.
    while (occupied[Math.floor(first_free / columns)]?.[first_free % columns]) first_free++
    const auto_row = Math.floor(first_free / columns)
    const last_row = panel.row ?? (rows ?? Infinity) - row_span
    const last_column = panel.column ?? columns - column_span
    let row = panel.row ?? auto_row
    let column = 0
    placement: for (; row <= last_row; row++) {
      column = panel.column ?? (row === auto_row ? first_free % columns : 0)
      for (; column <= last_column; column++) {
        if (fits(row, column, row_span, column_span)) break placement
      }
    }

    if (row > last_row) {
      const placement = [
        panel.row === undefined ? `any row` : `row ${panel.row}`,
        panel.column === undefined ? `any column` : `column ${panel.column}`,
      ].join(`, `)
      throw new Error(
        `Cannot place facet "${panel.key}" at ${placement} with span ${row_span}x${column_span}`,
      )
    }

    required_rows = Math.max(required_rows, row + row_span)
    for (let offset = 0; offset < row_span; offset++) {
      occupied[row + offset] ??= []
      for (let col = column; col < column + column_span; col++)
        occupied[row + offset][col] = true
    }
    positioned_panels.push({
      key: panel.key,
      data: panel.data,
      index: panel_idx,
      row,
      column,
      row_span,
      column_span,
    })
  }

  return { rows: rows ?? required_rows, columns, panels: positioned_panels }
}

// Intrinsic ranges and interactive zooms must group spanning panels by the same edge.
const axis_group = (panel: PositionedFacetPanel, mode: FacetAxisMode): number => {
  if (mode === `shared`) return 0
  if (mode === `free`) return panel.index
  return mode === `row` ? panel.row : panel.column
}

const axis_modes_with_defaults = (modes: Partial<FacetAxisModes>): FacetAxisModes => {
  const resolved: FacetAxisModes = { x: `shared`, x2: `shared`, y: `shared`, y2: `shared` }
  for (const axis of FACET_AXES) {
    const mode = modes[axis]
    if (mode === undefined) continue
    if (!FACET_AXIS_MODES.includes(mode)) {
      throw new Error(`Invalid ${axis} facet axis mode: ${mode}`)
    }
    resolved[axis] = mode
  }
  return resolved
}

// A parity panel links the entire x group to its y group. Resolve those links before
// taking unions: e.g. two row groups can both be linked to one column group.
export function reconcile_facet_ranges(
  layout: FacetGridLayout,
  reports: ReadonlyMap<FacetKey, FacetPanelLayoutReport>,
  modes: Partial<FacetAxisModes> = {},
  overrides?: ReadonlyMap<FacetKey, FacetAxisRanges>,
): FacetAxisRanges[] {
  const resolved_modes = axis_modes_with_defaults(modes)
  const links = new Map<string, string>()
  const group_id = (panel: PositionedFacetPanel, axis: FacetAxis) => {
    const start = `${axis}:${axis_group(panel, resolved_modes[axis])}`
    let group = start
    for (let next = links.get(group); next; next = links.get(group)) group = next
    if (group !== start) links.set(start, group)
    return group
  }
  for (const panel of layout.panels) {
    if (!reports.get(panel.key)?.shared_xy_range) continue
    const [x_group, y_group] = [group_id(panel, `x`), group_id(panel, `y`)]
    if (x_group !== y_group) links.set(y_group, x_group)
  }
  const slots = layout.panels.flatMap((panel) =>
    FACET_AXES.map((axis) => ({ panel, axis, range: reports.get(panel.key)?.ranges?.[axis] })),
  )
  const groups = Map.groupBy(slots, ({ panel, axis }) => group_id(panel, axis))
  const result = layout.panels.map((): FacetAxisRanges => ({}))
  for (const group of groups.values()) {
    const shared = union_ranges(group.map(({ range }) => range))
    // A linked group takes one direction, even when only one axis is free.
    const reverse =
      group.every(({ range }) => !is_valid_range(range) || range[0] > range[1]) &&
      group.some(
        ({ panel, axis }) =>
          resolved_modes[axis] === `free` ||
          ((axis === `x` || axis === `y`) && reports.get(panel.key)?.shared_xy_range),
      )
    if (reverse) shared?.reverse()
    for (const {
      panel: { key, index },
      axis,
    } of group) {
      const override = overrides?.get(key)?.[axis]
      if (is_valid_range(override)) result[index][axis] = override
      else if (shared) result[index][axis] = [...shared]
    }
  }
  return result
}

// Apply one interactive zoom/reset to every panel in the source panel's sharing group.
// null removes the linked override so intrinsic reports determine the range again.
export function propagate_facet_range(
  layout: FacetGridLayout,
  overrides: Map<FacetKey, FacetAxisRanges>,
  source: PositionedFacetPanel,
  axis: FacetAxis,
  range: FacetRangeUpdate,
  modes: Partial<FacetAxisModes> = {},
): void {
  if (range !== null && !is_valid_range(range)) {
    throw new TypeError(`Invalid ${axis} facet range update: ${String(range)}`)
  }
  const mode = axis_modes_with_defaults(modes)[axis]
  const group = axis_group(source, mode)
  for (const panel of mode === `free` ? [source] : layout.panels) {
    if (axis_group(panel, mode) !== group) continue
    const previous = overrides.get(panel.key)
    const current = previous?.[axis]
    if (range) {
      if (Object.is(current?.[0], range[0]) && Object.is(current?.[1], range[1])) continue
      overrides.set(panel.key, { ...previous, [axis]: [...range] })
    } else if (current) {
      const { [axis]: _removed, ...rest } = previous
      if (Object.keys(rest).length) overrides.set(panel.key, rest)
      else overrides.delete(panel.key)
    }
  }
}

// Every panel receives the same side-wise maxima so equal CSS grid cells have aligned
// plotting rectangles even when their tick labels and titles reserve different space.
export const reconcile_facet_padding = (
  layout: FacetGridLayout,
  reports: ReadonlyMap<FacetKey, FacetPanelLayoutReport>,
): Sides => max_side_padding(layout.panels.map(({ key }) => reports.get(key)?.padding))

// `auto` suppresses duplicates only when a group crosses the axis's perpendicular direction:
// x axes shared down columns and y axes shared across rows. Ragged edges follow occupied panels.
export function resolve_facet_axis_visibility(
  { panels }: FacetGridLayout,
  modes: Partial<FacetAxisModes> = {},
  visibility_modes: FacetAxisVisibilityModes = {},
): FacetAxisVisibility[] {
  const resolved_modes = axis_modes_with_defaults(modes)
  const visibility = (axis: FacetAxis, across: `row` | `col`) => {
    const mode = visibility_modes[axis] ?? `auto`
    if (!FACET_AXIS_VISIBILITY_MODES.includes(mode)) {
      throw new Error(`Invalid ${axis} facet axis visibility mode: ${mode}`)
    }
    if (mode !== `auto`) return mode
    return resolved_modes[axis] === `shared` || resolved_modes[axis] === across
      ? `outer`
      : `all`
  }
  const bottom_mode = visibility(`x`, `col`)
  const top_mode = visibility(`x2`, `col`)
  const left_mode = visibility(`y`, `row`)
  const right_mode = visibility(`y2`, `row`)

  // Panels never overlap. The extreme start in each track identifies the exposed panel.
  const top: number[] = []
  const bottom: number[] = []
  const left: number[] = []
  const right: number[] = []
  for (const { column, row, column_span, row_span } of panels) {
    for (let idx = column; idx < column + column_span; idx++) {
      top[idx] = Math.min(top[idx] ?? row, row)
      bottom[idx] = Math.max(bottom[idx] ?? row, row)
    }
    for (let idx = row; idx < row + row_span; idx++) {
      left[idx] = Math.min(left[idx] ?? column, column)
      right[idx] = Math.max(right[idx] ?? column, column)
    }
  }
  // An outer axis must be exposed on every track it spans.
  const show = (
    mode: FacetAxisVisibilityMode,
    edge: number[],
    start: number,
    span: number,
    pos: number,
  ) => {
    if (mode === `all` || mode === `none`) return mode === `all`
    for (let idx = start; idx < start + span; idx++)
      if (edge[idx] !== pos) return mode === `inner`
    return mode === `outer`
  }
  return panels.map(({ column, row, column_span, row_span }) => ({
    x: show(bottom_mode, bottom, column, column_span, row),
    x2: show(top_mode, top, column, column_span, row),
    y: show(left_mode, left, row, row_span, column),
    y2: show(right_mode, right, row, row_span, column),
  }))
}

export function compute_facet_geometry(
  layout: Pick<FacetGridLayout, 'rows' | 'columns'> & {
    panels: (PositionedFacetPanel & { padding?: Sides })[]
  },
  geometry: FacetGridGeometry,
): ResolvedFacetGridGeometry {
  const {
    width,
    height,
    row_gap = 0,
    column_gap = 0,
    shared_bands: {
      title_height = 0,
      legend_width = 0,
      color_bar_width = 0,
      gap: shared_band_gap = 0,
    } = {},
  } = geometry
  assert_non_negative(width, `width`)
  assert_non_negative(height, `height`)
  assert_non_negative(row_gap, `row_gap`)
  assert_non_negative(column_gap, `column_gap`)
  assert_non_negative(title_height, `shared_bands.title_height`)
  assert_non_negative(legend_width, `shared_bands.legend_width`)
  assert_non_negative(color_bar_width, `shared_bands.color_bar_width`)
  assert_non_negative(shared_band_gap, `shared_bands.gap`)

  const has_title = title_height > 0
  const has_legend = legend_width > 0
  const has_color_bar = color_bar_width > 0
  const side_band_count = Number(has_legend) + Number(has_color_bar)
  const title_gap = has_title ? shared_band_gap : 0
  const panel_grid: Rect = {
    x: 0,
    y: title_height + title_gap,
    width: width - legend_width - color_bar_width - side_band_count * shared_band_gap,
    height: height - title_height - title_gap,
  }
  if (panel_grid.width < 0 || panel_grid.height < 0) {
    throw new RangeError(
      `Shared facet bands exceed grid size: ${width}x${height} with title ${title_height}, legend ${legend_width}, color_bar ${color_bar_width}, gap ${shared_band_gap}`,
    )
  }

  if (layout.panels.length && layout.rows < 1)
    throw new RangeError(`rows must be positive when panels are present`)
  if (layout.panels.length && layout.columns < 1)
    throw new RangeError(`columns must be positive when panels are present`)
  const available_width = panel_grid.width - column_gap * (layout.columns - 1)
  const available_height = panel_grid.height - row_gap * (layout.rows - 1)
  if (layout.panels.length && (available_width < 0 || available_height < 0)) {
    throw new RangeError(
      `Facet gaps exceed panel grid size: ${panel_grid.width}x${panel_grid.height} with gaps ${column_gap}x${row_gap}`,
    )
  }
  // Track sizes drive both CSS and child rectangles. Reserve the largest label
  // padding at either end of each track and split the remaining space equally.
  const tracks = (horizontal: boolean, available: number, origin: number, gap: number) => {
    const count = horizontal ? layout.columns : layout.rows
    const starts = Array<number>(count).fill(0)
    const ends = Array<number>(count).fill(0)
    for (const panel of layout.panels) {
      const { padding } = panel
      if (!padding || (horizontal ? panel_grid.width : panel_grid.height) === 0) continue
      const first = horizontal ? panel.column : panel.row
      const last = first + (horizontal ? panel.column_span : panel.row_span) - 1
      starts[first] = Math.max(starts[first], (horizontal ? padding.l : padding.t) ?? 0)
      ends[last] = Math.max(ends[last], (horizontal ? padding.r : padding.b) ?? 0)
    }
    const sizes = starts.map((start, idx) => start + ends[idx])
    const fixed = sizes.reduce((total, size) => total + size, 0)
    const core = count ? Math.max(0, (available - fixed) / count) : 0
    let total = 0
    const offsets = Array<number>(count)
    for (let idx = 0; idx < count; idx++) {
      offsets[idx] = origin + total + gap * idx
      sizes[idx] += core
      total += sizes[idx]
    }
    const span = (start: number, length: number) => {
      let size = 0
      for (let idx = start; idx < start + length; idx++) size += sizes[idx]
      return size + gap * (length - 1)
    }
    return { sizes, offsets, span }
  }
  const cols = tracks(true, available_width, panel_grid.x, column_gap)
  const rows = tracks(false, available_height, panel_grid.y, row_gap)
  const side_band = (band: FacetSharedBand, x: number, band_width: number) => ({
    band,
    rect: { x, y: panel_grid.y, width: band_width, height: panel_grid.height },
  })
  const bands_x = panel_grid.width + shared_band_gap
  const color_bar_x = bands_x + (has_legend ? legend_width + shared_band_gap : 0)
  return {
    panel_grid,
    columns: cols.sizes,
    rows: rows.sizes,
    panels: layout.panels.map(({ key, column, row, column_span, row_span }) => ({
      key,
      rect: {
        x: cols.offsets[column],
        y: rows.offsets[row],
        width: cols.span(column, column_span),
        height: rows.span(row, row_span),
      },
    })),
    ...(has_title && {
      title: { band: `title`, rect: { x: 0, y: 0, width, height: title_height } },
    }),
    ...(has_legend && { legend: side_band(`legend`, bands_x, legend_width) }),
    ...(has_color_bar && { color_bar: side_band(`color_bar`, color_bar_x, color_bar_width) }),
  }
}
