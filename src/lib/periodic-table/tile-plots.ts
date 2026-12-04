import { format_num } from 'svelte-widgets/format'
import { is_elem_symbol } from '#lib/element/helpers.ts'
import type { ElementSymbol } from '#lib/element/types.ts'
import { array_max, type Vec2 } from '#lib/math.ts'
import { resolve_color_scale } from '#lib/plot/core/scales.ts'
import type { ColorScale } from '#lib/plot/core/types.ts'

// Plain or typed arrays
type Numbers = ArrayLike<number> & Iterable<number>
// [min, max], where null (Python None) leaves that end to the data
type Range = readonly [number | null, number | null]
// Raw `values` bin into a histogram; `x`/`y` pairs draw markers and/or a line, with optional
// `color_values` coloring each marker and line segment through `tile_plot_config.color_scale`;
// an `anchor` with `values` draws dumbbells. `color` overrides the series color (default: the
// tile's text color).
export type TilePlotSeries =
  | { values: Numbers; color?: string }
  // pre-binned histogram: one count per bin over the explicit x_range (e.g. binned in
  // Python, so only counts cross the wire)
  | { counts: Numbers; color?: string }
  | { x: Numbers; y: Numbers; color_values?: Numbers; color?: string }
  // dumbbells on the shared x axis: a reference value (e.g. experiment) drawn as a tick across
  // the tile and one lane per compared value (e.g. per model, the same number in every tile;
  // null/NaN leaves a lane empty), each a line from the anchor to a dot
  | { anchor: number | null; values: Numbers | readonly (number | null)[]; color?: string }
// One element's mini plot: a series or several (e.g. one line per dataset)
export type TilePlotData = TilePlotSeries | readonly TilePlotSeries[]
// Options for a kind of plot the table doesn't hold (e.g. bins with x/y data) throw.
export type TilePlotConfig = {
  bins?: number // histogram bin count (integer in [1, 1000]); edges shared by all tiles (default 20)
  mode?: `markers` | `line` | `line+markers` // how x/y pairs are drawn (default markers)
  color?: string // CSS color of every series without its own (default: the tile's text color)
  // Colors histogram bars by bin position, or markers and lines by color_values; shared by all
  // tiles and shown in the auto color bar (so not combinable with heatmap_values). Values a log
  // scale can't map (<= 0) keep the series color.
  color_scale?: ColorScale
  log_y?: boolean // histogram bar heights on a log(1 + count) scale
  // Axis ranges shared by all tiles so they compare at a glance; unset ends span every tile's
  // data. Values outside are dropped (dumbbells clamp them to the edge with a chevron).
  // y_range is for x/y plots: histogram heights scale to each tile's tallest bin and
  // dumbbells stack one lane per value.
  x_range?: Range
  y_range?: Range
  // dumbbells: one CSS color per lane, the same in every tile and the split legend
  lane_colors?: readonly string[]
  // dumbbells: x is value - anchor, so every anchor tick sits at 0 (the tile center unless
  // x_range says otherwise) and lines show differences on one shared axis, readable even
  // where they're small next to the values (x_range is then in difference units)
  relative?: boolean
}

// Side of the square box marks are drawn in (viewBox 0 0 1000 1000, y down): integer
// coordinates there stay sub-pixel at any size a tile or its enlarged copy renders
export const TILE_PLOT_GRID = 1000
// Colors a color scale is quantized to: one path per step, never per bar, segment or point
const COLOR_STEPS = 64
// One SVG path in the TILE_PLOT_GRID box; no color paints the series/tile color
export type TileMark = {
  kind: `bars` | `line` | `markers` | `anchor` | `clipped`
  d: string
  color?: string
}
// A number at grid point (x, y) of the TILE_PLOT_GRID box: a dumbbell value past the x range,
// at the tip of its chevron on the left (x = 0) or right (x = TILE_PLOT_GRID) edge. `arm` is
// the chevron's half height, so the label can sit just above it. No color is the series color.
type TileLabel = { x: number; y: number; arm: number; text: string; color?: string }
type Ramp = ReturnType<typeof resolve_color_scale>
// A tile's data ranges along its plot box: x/y spans, for histograms y is [0, tallest count]
// with bar heights on a log(1 + count) scale when log_y, for dumbbells [0, lane count]
type TileAxes = { x: Vec2; y: Vec2; log_y: boolean }
export type TilePlotMarks = {
  marks: Partial<Record<ElementSymbol, TileMark[]>>
  axes: Partial<Record<ElementSymbol, TileAxes>> // per plotted tile, e.g. to draw its axes
  ramp: Ramp | null // the shared color scale, null without one or without finite color data
  // dumbbell lane count and colors, e.g. for a legend
  lanes?: { count: number; colors?: readonly string[] }
  // dumbbell tiles' off-range values, to annotate where there's room (the enlarged plot)
  labels?: Partial<Record<ElementSymbol, TileLabel[]>>
}

type HistSeries = Extract<TilePlotSeries, { values: Numbers } | { counts: Numbers }>
type XySeries = Extract<TilePlotSeries, { x: Numbers }>
type DumbbellSeries = Extract<TilePlotSeries, { anchor: unknown }>
type Entry<Series> = [ElementSymbol, Series]

// Every series of every tile by kind, failing fast on a bad key or a shape of no kind
const parse_series = (plots: Partial<Record<string, TilePlotData | null>>) => {
  const [hists, xys, dumbbells]: [
    Entry<HistSeries>[],
    Entry<XySeries>[],
    Entry<DumbbellSeries>[],
  ] = [[], [], []]
  for (const [symbol, data] of Object.entries(plots)) {
    if (data == null) continue
    if (!is_elem_symbol(symbol))
      throw new Error(`tile_plots keys must be element symbols, got ${symbol}`)
    for (const series of Array.isArray(data) ? data : [data]) {
      const keys = series == null ? [] : Object.keys(series)
      const has = (...names: string[]) => names.some((key) => keys.includes(key))
      const n_hist_keys = [`values`, `counts`].filter((key) => keys.includes(key)).length
      if (has(`anchor`) && has(`values`) && !has(`counts`, `x`, `y`, `colors`))
        dumbbells.push([symbol, series as DumbbellSeries])
      else if (n_hist_keys === 1 && !has(`x`, `anchor`))
        hists.push([symbol, series as HistSeries])
      else if (has(`x`) && has(`y`) && !n_hist_keys && !has(`anchor`))
        xys.push([symbol, series as XySeries])
      else {
        throw new Error(
          `tile_plots.${symbol}: each series needs { values }, { counts }, { x, y } or { anchor, values }, got ${JSON.stringify(series)}`,
        )
      }
    }
  }
  return { hists, xys, dumbbells }
}

// [min, max] of the finite values, padded when they collapse to one value; null if none
const finite_extent = (arrays: Iterable<number>[]): Vec2 | null => {
  let [min, max] = [Infinity, -Infinity]
  for (const arr of arrays) {
    for (const val of arr) {
      if (!Number.isFinite(val)) continue // ±Inf would stretch every tile's axis to infinity
      if (val < min) min = val
      if (val > max) max = val
    }
  }
  if (!Number.isFinite(min)) return null
  if (min !== max) return [min, max]
  // Half a unit rounds away for large constants. Keep both bounds finite at ±MAX_VALUE.
  const pad = Math.max(0.5, Math.abs(min) * Number.EPSILON)
  return [Math.max(-Number.MAX_VALUE, min - pad), Math.min(Number.MAX_VALUE, max + pad)]
}

// A user range with its null ends filled from the data ([0, 1] when there is none to draw)
const resolve_range = (name: string, range: Range | undefined, data: Numbers[]): Vec2 => {
  let [lo, hi] = range ?? [null, null]
  if (lo == null || hi == null) {
    const auto = finite_extent(data) ?? [0, 1]
    lo ??= auto[0]
    hi ??= auto[1]
  }
  if (!(Number.isFinite(lo) && Number.isFinite(hi) && lo < hi))
    throw new Error(
      `tile_plot_config.${name} must be finite numbers lo < hi, got [${lo}, ${hi}]`,
    )
  return [lo, hi]
}

// Collects path data per color. A segment starting where its color's path ended extends that
// polyline instead of moving the pen, so runs of one color stay one line. Each line step and
// pen move is written absolute or relative (`l`, `m`), whichever is shorter. Pen positions
// are compared as numbers.
type ColorPath = { parts: string[]; x: number; y: number; open: boolean }
// the shorter of an absolute and a relative command (relative wins only for nearby points)
const shorter = (absolute: string, relative: string): string =>
  relative.length < absolute.length ? relative : absolute
class PathsByColor {
  readonly #paths = new Map<string | undefined, ColorPath>()
  #path(color: string | undefined): ColorPath {
    let path = this.#paths.get(color)
    if (!path) this.#paths.set(color, (path = { parts: [], x: NaN, y: NaN, open: false }))
    return path
  }
  segment(color: string | undefined, x0: number, y0: number, x1: number, y1: number): void {
    const path = this.#path(color)
    const continues = path.open && path.x === x0 && path.y === y0
    const step = shorter(`L${x1} ${y1}`, `l${x1 - x0} ${y1 - y0}`)
    path.parts.push(continues ? step : `${this.#move(path, x0, y0)}${step}`)
    Object.assign(path, { x: x1, y: y1, open: true })
  }
  // a zero-length segment with round caps draws an undistorted dot
  dot(color: string | undefined, x: number, y: number): void {
    const path = this.#path(color)
    path.parts.push(`${this.#move(path, x, y)}h0`)
    Object.assign(path, { x, y })
  }
  // pen move to (x, y), relative to the path's last point when that is shorter
  #move(path: ColorPath, x: number, y: number): string {
    const absolute = `M${x} ${y}`
    return path.parts.length ? shorter(absolute, `m${x - path.x} ${y - path.y}`) : absolute
  }
  // a closed shape, not continued by what follows
  shape(color: string | undefined, d: string): void {
    const path = this.#path(color)
    path.parts.push(d)
    path.open = false
  }
  marks(kind: TileMark[`kind`]): TileMark[] {
    return [...this.#paths].map(([color, { parts }]) => {
      const d = parts.join(``)
      return color ? { kind, d, color } : { kind, d }
    })
  }
}

// Value -> one of COLOR_STEPS palette colors by its place on the scale, undefined where the
// scale can't map it (NaN, <= 0 on log)
const quantized_colors = (ramp: Ramp | null) => {
  if (!ramp) return null
  const palette = Array.from({ length: COLOR_STEPS }, (_, idx) =>
    ramp.color_at(idx / (COLOR_STEPS - 1)),
  )
  const color_of_position = (frac: number): string | undefined =>
    Number.isFinite(frac) ? palette[Math.round(frac * (COLOR_STEPS - 1))] : undefined
  return {
    color_of_position,
    color_of: (value: number) => color_of_position(ramp.position(value)),
  }
}
type Colors = ReturnType<typeof quantized_colors>

// Bin index of `val` among `n_bins` equal bins over [lo, hi], or -1 outside. Like numpy, a
// value on an inner edge belongs to the bin above and hi to the last bin; the index is nudged
// against the exact edges since (val - lo) / width can round across one (0.3 in [0, 1] / 10).
const bin_index = (val: number, [lo, hi]: Vec2, n_bins: number): number => {
  // null (Python None) would compare as 0, so finiteness is checked first
  if (!Number.isFinite(val) || val < lo || val > hi) return -1
  const edge = (idx: number): number => lo + ((hi - lo) * idx) / n_bins
  let idx = Math.min(n_bins - 1, Math.floor(((val - lo) / (hi - lo)) * n_bins))
  if (val < edge(idx)) idx--
  else if (idx < n_bins - 1 && val >= edge(idx + 1)) idx++
  return idx
}

// Counts of `values` in `n_bins` equal bins over `range`
const bin_counts = (values: Numbers, range: Vec2, n_bins: number): number[] => {
  const counts = Array.from({ length: n_bins }, () => 0)
  for (const val of values) {
    const idx = bin_index(val, range, n_bins)
    if (idx >= 0) counts[idx]++
  }
  return counts
}

// Bars of one series' counts, scaled so `max_count` (the tile's tallest bin) fills the box
const bar_marks = (
  counts: number[],
  color: string | undefined,
  [lo, hi]: Vec2,
  max_count: number,
  log_y: boolean,
  colors: Colors,
): TileMark[] => {
  const height = (count: number): number => (log_y ? Math.log1p(count) : count)
  const [n_bins, max_height] = [counts.length, height(max_count)]
  const edge = (idx: number): number => Math.round((TILE_PLOT_GRID * idx) / n_bins)
  const paths = new PathsByColor()
  for (let idx = 0; idx < n_bins; idx++) {
    if (!counts[idx]) continue
    const top = Math.round(TILE_PLOT_GRID * (1 - height(counts[idx]) / max_height))
    const bin_center = lo + ((hi - lo) * (idx + 0.5)) / n_bins
    const bar_color = color ?? colors?.color_of(bin_center)
    const rest = `V${top}H${edge(idx + 1)}V${TILE_PLOT_GRID}Z`
    paths.shape(bar_color, `M${edge(idx)} ${TILE_PLOT_GRID}${rest}`)
  }
  return paths.marks(`bars`)
}

// A line skips points within LINE_TOLERANCE grid units (0.2% of the box) of the last drawn one,
// which add nothing visible (each run's end is kept). Markers drop repeats within one
// DEDUPE_CELL-unit cell of the same color step, well under a marker's diameter.
const LINE_TOLERANCE = 2
const DEDUPE_CELL = 5
type LinePoint = { px: number; py: number; pos: number }

const xy_marks = (
  [symbol, { x, y, color_values, color }]: Entry<XySeries>,
  [x_lo, x_hi]: Vec2,
  [y_lo, y_hi]: Vec2,
  mode: NonNullable<TilePlotConfig[`mode`]>,
  ramp: Ramp | null,
  colors: Colors,
): TileMark[] => {
  if (x.length !== y.length || (color_values && color_values.length !== x.length)) {
    const lengths = [x, y, color_values ?? []].map((arr) => arr.length)
    throw new Error(`tile_plots.${symbol}: x, y and color_values lengths differ (${lengths})`)
  }
  const [x_scale, y_scale] = [TILE_PLOT_GRID / (x_hi - x_lo), TILE_PLOT_GRID / (y_hi - y_lo)]
  // with a scale and color_values, markers take their value's color and line segments the
  // color at the midpoint of their ends' places on the scale (right for log scales too)
  const by_value = ramp && colors && color_values && !color ? colors : null
  const [line, markers] = [new PathsByColor(), new PathsByColor()]
  const seen_cells = new Set<number>()
  // last drawn line point, the latest point skipped since (drawn if its run ends there) and
  // whether the current run drew a segment yet
  let [prev, skipped]: (LinePoint | null)[] = [null, null]
  let run_drawn = false
  const draw_segment = (from: LinePoint, to: LinePoint): void => {
    const seg_color = by_value ? by_value.color_of_position((from.pos + to.pos) / 2) : color
    line.segment(seg_color, from.px, from.py, to.px, to.py)
    run_drawn = true
  }
  const end_run = (): void => {
    if (prev && skipped) draw_segment(prev, skipped)
    // a lone point has no segment to draw: in line mode it shows as a dot so its data stays
    // visible (line+markers already marks it)
    else if (prev && !run_drawn && mode === `line`)
      markers.dot(by_value ? by_value.color_of_position(prev.pos) : color, prev.px, prev.py)
    ;[prev, skipped, run_drawn] = [null, null, false]
  }
  for (let idx = 0; idx < x.length; idx++) {
    const [x_val, y_val] = [x[idx], y[idx]]
    // null (Python None) would compare as 0, so finiteness is checked first. A point outside
    // the ranges (or non-finite) is dropped and breaks the line.
    if (
      !Number.isFinite(x_val) ||
      !Number.isFinite(y_val) ||
      x_val < x_lo ||
      x_val > x_hi ||
      y_val < y_lo ||
      y_val > y_hi
    ) {
      end_run()
      continue
    }
    const px = Math.round((x_val - x_lo) * x_scale)
    const py = Math.round(TILE_PLOT_GRID - (y_val - y_lo) * y_scale)
    // non-finite color data (NaN, null, ±Inf, which a clamped scale would pin to an end
    // color) leaves the marker and its segments the series color
    const color_value = color_values?.[idx] ?? NaN
    const pos =
      by_value && ramp && Number.isFinite(color_value) ? ramp.position(color_value) : NaN
    if (mode !== `markers`) {
      const point = { px, py, pos }
      const near_prev =
        prev &&
        Math.abs(px - prev.px) <= LINE_TOLERANCE &&
        Math.abs(py - prev.py) <= LINE_TOLERANCE
      if (!prev) prev = point
      else if (near_prev) skipped = point
      else {
        draw_segment(prev, point)
        ;[prev, skipped] = [point, null]
      }
    }
    if (mode !== `line`) {
      // keyed on cell and color step, so overlapping dots of other colors all stay
      const color_step = Number.isFinite(pos)
        ? Math.round(pos * (COLOR_STEPS - 1))
        : COLOR_STEPS
      const cell =
        (Math.round(px / DEDUPE_CELL) * 1024 + Math.round(py / DEDUPE_CELL)) * 128 + color_step
      if (seen_cells.has(cell)) continue
      seen_cells.add(cell)
      markers.dot(by_value ? by_value.color_of_position(pos) : color, px, py)
    }
  }
  end_run()
  return [...line.marks(`line`), ...markers.marks(`markers`)]
}

// Dumbbells of one tile: the anchor's tick spans every lane, and lane idx (of n_lanes, top
// down) a line from the anchor to its value's dot. A value past the x range clamps to the box
// edge with an outward chevron for its dot (an anchor gets one at each tick end) and a label
// with its value (minus the anchor when relative, signed). A null/NaN value leaves its lane
// empty, a null/NaN anchor the tile.
const dumbbell_marks = (
  [, { anchor, values, color }]: Entry<DumbbellSeries>,
  [x_lo, x_hi]: Vec2,
  n_lanes: number,
  lane_colors: readonly string[] | undefined,
  relative: boolean,
): { marks: TileMark[]; labels: TileLabel[] } => {
  const is_finite = (val: number | null): val is number => Number.isFinite(val)
  if (!is_finite(anchor)) return { marks: [], labels: [] }
  // grid x of a value (minus the anchor when relative) clamped into the box, and the side it
  // was clamped to (-1 left, 1 right)
  const place = (value: number): Vec2 => {
    const val = relative ? value - anchor : value
    return val < x_lo
      ? [0, -1]
      : val > x_hi
        ? [TILE_PLOT_GRID, 1]
        : [Math.round(((val - x_lo) * TILE_PLOT_GRID) / (x_hi - x_lo)), 0]
  }
  const lane_height = TILE_PLOT_GRID / n_lanes
  // the tick ends a tenth of a lane short of the box edges; chevron arms stay within a lane
  const tick_inset = Math.round(0.1 * lane_height)
  const arm = Math.round(Math.min(40, 0.3 * lane_height))
  const [ticks, lines, dots, clipped] = Array.from({ length: 4 }, () => new PathsByColor())
  const chevron = (chevron_color: string | undefined, x: number, y: number, side: number) =>
    clipped.shape(
      chevron_color,
      `M${x - side * arm} ${y - arm}L${x} ${y}L${x - side * arm} ${y + arm}`,
    )
  const [anchor_x, anchor_side] = place(anchor)
  ticks.segment(color, anchor_x, tick_inset, anchor_x, TILE_PLOT_GRID - tick_inset)
  if (anchor_side)
    for (const y of [tick_inset, TILE_PLOT_GRID - tick_inset])
      chevron(color, anchor_x, y, anchor_side)
  const labels: TileLabel[] = []
  Array.from(values).forEach((val, idx) => {
    if (!is_finite(val)) return
    const [x, side] = place(val)
    const y = Math.round(lane_height * (idx + 0.5))
    const lane_color = lane_colors?.[idx] ?? color
    lines.segment(lane_color, anchor_x, y, x, y)
    if (!side) return dots.dot(lane_color, x, y)
    chevron(lane_color, x, y, side)
    const shown = relative ? val - anchor : val
    const text = `${relative && shown > 0 ? `+` : ``}${format_num(shown)}`
    labels.push({ x, y, arm, text, ...(lane_color && { color: lane_color }) })
  })
  const marks = [
    ...ticks.marks(`anchor`),
    ...lines.marks(`line`),
    ...dots.marks(`markers`),
    ...clipped.marks(`clipped`),
  ]
  return { marks, labels }
}

type PlotKind = `histogram` | `x/y` | `dumbbell`
// The plot kinds each option applies to; the rest (color, x_range) apply to all. An option set
// for a table of another kind throws rather than being silently ignored.
const OPTION_KINDS: readonly [keyof TilePlotConfig, readonly PlotKind[]][] = [
  [`bins`, [`histogram`]],
  [`log_y`, [`histogram`]],
  [`mode`, [`x/y`]],
  [`y_range`, [`x/y`]],
  [`color_scale`, [`histogram`, `x/y`]],
  [`lane_colors`, [`dumbbell`]],
  [`relative`, [`dumbbell`]],
]

// Marks and axes for every element's mini plot, on axes and a color scale shared across tiles.
// A table holds one kind: histograms, x/y plots or dumbbells.
export function tile_plot_marks(
  plots: Partial<Record<string, TilePlotData | null>>,
  config: TilePlotConfig = {},
): TilePlotMarks {
  const {
    color_scale,
    log_y = false,
    x_range,
    y_range,
    lane_colors,
    relative = false,
  } = config
  // null (Python None) is unset too
  const [bins, mode] = [config.bins ?? 20, config.mode ?? `markers`]
  const { hists, xys, dumbbells } = parse_series(plots)
  // more bins than grid columns would round bars to zero width
  if (!Number.isInteger(bins) || bins < 1 || bins > TILE_PLOT_GRID)
    throw new Error(
      `tile_plot_config.bins must be an integer in [1, ${TILE_PLOT_GRID}], got ${bins}`,
    )
  const kinds = [
    [hists, `histogram`, `histogram { values }`],
    [xys, `x/y`, `x/y`],
    [dumbbells, `dumbbell`, `dumbbell { anchor, values }`],
  ] as const
  const used_kinds = kinds.filter(([entries]) => entries.length)
  if (used_kinds.length > 1)
    throw new Error(
      `tile_plots mixes ${used_kinds.map(([, , shape]) => shape).join(` and `)} series, use one kind per table`,
    )
  // without data there is no kind to check options against, and nothing they could change
  const kind = used_kinds[0]?.[1]
  for (const [name, option_kinds] of OPTION_KINDS) {
    const value = config[name]
    // null (Python None), false and an all-null range ([null, null]: fit the data) mean
    // unset; an empty array is set (as lane_colors it has the wrong length for any lane count)
    const unset =
      value == null ||
      value === false ||
      (Array.isArray(value) && value.length > 0 && value.every((end) => end == null))
    if (kind && !unset && !option_kinds.includes(kind))
      throw new Error(
        `tile_plot_config.${name} applies only to ${option_kinds.join(` and `)} tile plots, not ${kind}`,
      )
  }
  if (kind === `x/y` && color_scale && !xys.some(([, srs]) => srs.color_values))
    throw new Error(
      `tile_plot_config.color_scale colors x/y tile plots by color_values, but no series has any`,
    )
  const [marks, axes]: [TilePlotMarks[`marks`], TilePlotMarks[`axes`]] = [{}, {}]
  const labels: NonNullable<TilePlotMarks[`labels`]> = {}

  if (dumbbells.length) {
    // lane idx is the same series (e.g. model) in every tile, so every tile has all lanes
    let n_lanes = 0
    const seen = new Set<ElementSymbol>()
    for (const [symbol, { anchor, values }] of dumbbells) {
      if (seen.has(symbol))
        throw new Error(`tile_plots.${symbol}: one dumbbell series per tile`)
      seen.add(symbol)
      if (anchor !== null && typeof anchor !== `number`)
        throw new Error(
          `tile_plots.${symbol}: anchor must be a number or null, got ${JSON.stringify(anchor)}`,
        )
      // Python/JSON input may send a non-array
      const is_array = Array.isArray(values) || ArrayBuffer.isView(values)
      if (!is_array || !values.length || (n_lanes && values.length !== n_lanes))
        throw new Error(
          `tile_plots.${symbol}: dumbbell values must be arrays of one length (>= 1) in every tile, got ${JSON.stringify(values)}${n_lanes ? ` where others have ${n_lanes}` : ``}`,
        )
      n_lanes = values.length
    }
    if (lane_colors && lane_colors.length !== n_lanes)
      throw new Error(
        `tile_plot_config.lane_colors needs one color per lane (${n_lanes}), got ${lane_colors.length}`,
      )
    // relative: the differences, spanning ±the largest so 0 sits mid-tile; NaN skips a missing
    // anchor or lane
    const x = resolve_range(
      `x_range`,
      x_range,
      dumbbells.map(([, { anchor, values }]) => {
        const lane_vals = Array.from(values, (val) => val ?? NaN)
        if (!relative) return [anchor ?? NaN, ...lane_vals]
        return lane_vals.flatMap((val) => [val - (anchor ?? NaN), (anchor ?? NaN) - val])
      }),
    )
    for (const entry of dumbbells) {
      const tile = dumbbell_marks(entry, x, n_lanes, lane_colors, relative)
      if (!tile.marks.length) continue
      marks[entry[0]] = tile.marks
      axes[entry[0]] = { x, y: [0, n_lanes], log_y: false }
      if (tile.labels.length) labels[entry[0]] = tile.labels
    }
    const lanes = { count: n_lanes, colors: lane_colors }
    return { marks, axes, ramp: null, lanes, labels }
  }

  if (hists.length) {
    // pre-binned counts carry no values to range over, so their bins need explicit edges
    const prebinned = hists.some(([, srs]) => `counts` in srs)
    if (prebinned && !(x_range?.[0] != null && x_range[1] != null)) {
      throw new Error(`tile_plots with { counts } need tile_plot_config.x_range [lo, hi]`)
    }
    const x = resolve_range(
      `x_range`,
      x_range,
      hists.flatMap(([, srs]) => (`values` in srs ? [srs.values] : [])),
    )
    const series_counts = ([symbol, srs]: Entry<HistSeries>): number[] => {
      if (`values` in srs) return bin_counts(srs.values, x, bins)
      const counts = Array.from(srs.counts)
      if (counts.length !== bins) {
        throw new Error(
          `tile_plots.${symbol}: counts must have tile_plot_config.bins=${bins} entries, got ${counts.length}`,
        )
      }
      // typeof also rejects null (which compares like 0) and numeric strings
      const bad_idx = counts.findIndex(
        (count) => typeof count !== `number` || !Number.isFinite(count) || count < 0,
      )
      if (bad_idx !== -1) {
        throw new Error(
          `tile_plots.${symbol}: counts must be finite and non-negative, got counts[${bad_idx}] = ${String(counts[bad_idx])}`,
        )
      }
      return counts
    }
    // a tile's series share its tallest bin, so overlaid histograms compare
    const tiles = [...Map.groupBy(hists, ([sym]) => sym)]
      .map(([symbol, entries]) => {
        const counts = entries.map(series_counts)
        const max_count = counts.reduce((peak, series) => Math.max(peak, array_max(series)), 0)
        return { symbol, entries, counts, max_count }
      })
      .filter(({ max_count }) => max_count > 0)
    // no bars, no scale: a color bar would explain nothing
    const ramp = color_scale && tiles.length ? resolve_color_scale(color_scale, x) : null
    const colors = quantized_colors(ramp)
    for (const { symbol, entries, counts, max_count } of tiles) {
      marks[symbol] = entries.flatMap(([, { color }], idx) =>
        bar_marks(counts[idx], color, x, max_count, log_y, colors),
      )
      axes[symbol] = { x, y: [0, max_count], log_y }
    }
    return { marks, axes, ramp }
  }

  const x = resolve_range(
    `x_range`,
    x_range,
    xys.map(([, srs]) => srs.x),
  )
  const y = resolve_range(
    `y_range`,
    y_range,
    xys.map(([, srs]) => srs.y),
  )
  // wrapped, since flatMap would not flatten typed arrays
  const color_range = finite_extent(
    xys.flatMap(([, srs]) => (srs.color_values ? [srs.color_values] : [])),
  )
  const ramp =
    color_scale && color_range ? resolve_color_scale(color_scale, color_range) : null
  const colors = quantized_colors(ramp)
  for (const entry of xys) {
    const new_marks = xy_marks(entry, x, y, mode, ramp, colors)
    if (!new_marks.length) continue
    ;(marks[entry[0]] ??= []).push(...new_marks)
    axes[entry[0]] = { x, y, log_y: false }
  }
  return { marks, axes, ramp }
}

// Tooltip lines of a dumbbell tile: its anchor, then each lane's value and difference from
// the anchor, named by `labels` (else Lane 1, 2, ...), colored by `colors` (the lane_colors)
// and formatted with format_num (n/a where null or NaN). [] for data that isn't one dumbbell
// series.
type DumbbellLine = { name: string; text: string; color?: string }
export const dumbbell_lines = (
  data: TilePlotData | null | undefined,
  {
    labels,
    colors,
    float_fmt,
  }: {
    labels?: readonly string[]
    colors?: readonly string[]
    float_fmt?: string
  } = {},
): DumbbellLine[] => {
  const series = Array.isArray(data) ? data : [data]
  const [dumbbell] = series
  if (series.length !== 1 || !dumbbell || !(`anchor` in dumbbell)) return []
  const { anchor, values } = dumbbell
  const fmt = (val: number | null): string =>
    typeof val === `number` && Number.isFinite(val) ? format_num(val, float_fmt) : `n/a`
  return [
    { name: `Reference`, text: fmt(anchor) },
    ...Array.from(values, (val: number | null, idx) => {
      const delta = val === null || anchor === null ? NaN : val - anchor
      const diff = Number.isFinite(delta) ? ` (${delta > 0 ? `+` : ``}${fmt(delta)})` : ``
      const name = labels?.[idx] ?? `Lane ${idx + 1}`
      const color = colors?.[idx]
      return { name, text: `${fmt(val)}${diff}`, ...(color && { color }) }
    }),
  ]
}
