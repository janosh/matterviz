import type { ExportProps } from 'svelte-widgets/export'
import type { ShowControlsProp } from '#lib/controls.ts'
import type { PaneProps, PaneToggleProps } from '#lib/overlays/index.ts'
import type { ShortcutScope } from '#lib/shortcuts.ts'
import type { D3InterpolateName } from '#lib/colors/index.ts'
import type { D3SymbolName } from '#lib/labels.ts'
import type { Point2D, Vec2 } from '#lib/math.ts'
import type { ComponentProps, Snippet } from 'svelte'
import type { HTMLAttributes } from 'svelte/elements'
import type { TweenOptions } from 'svelte/motion'
import type { Sides } from '#lib/plot/core/layout.ts'
import type { PixelRect } from '#lib/plot/core/interactions.ts'
import type { FacetLayoutContext } from '#lib/plot/core/facets.ts'
import type { MarginalsProp } from '#lib/plot/core/marginals.ts'
import type { RefLine, RefLineEvent } from '#lib/plot/core/types/reference-lines.ts'
import type PlotLegend from '#lib/plot/core/components/PlotLegend.svelte'
import type { PlacementConfig } from '#lib/plot/core/placed-decoration.svelte.ts'
import type { PlotTitleConfig } from '#lib/plot/core/plot-title.ts'
import type { TicksOption } from '#lib/plot/core/scales.ts'
import type { TickStrategy } from '#lib/plot/core/tick-layout.ts'
import type { FillPattern } from '#lib/plot/core/patterns.ts'
import type { FillGradient } from '#lib/plot/core/types/fills.ts'
import { type ErrorValues, error_lengths, type PointError } from '#lib/plot/core/error-bars.ts'

export type { TweenOptions } from 'svelte/motion'

type XyShift = { x?: number; y?: number } // For optional shift/offset values

// Current [min, max] range of each of the four axes
export type AxisRanges = { x: Vec2; x2: Vec2; y: Vec2; y2: Vec2 }

export type Point<Metadata = Record<string, unknown>> = {
  x: number
  y: number
  metadata?: Metadata
}

export interface PointStyle {
  fill?: string
  radius?: number
  stroke?: string
  stroke_width?: number
  stroke_opacity?: number
  fill_opacity?: number
  symbol_type?: D3SymbolName
  symbol_size?: number | null // d3 symbol area overriding radius (not where size_values apply)
  cursor?: string // Cursor style for the point
  // Highlight ring animation for phase diagrams and other use cases (size/colour highlights
  // are expressed through radius/fill directly)
  is_highlighted?: boolean
  highlight_color?: string
  highlight_effect?: `pulse` | `glow`
}

export interface HoverStyle {
  enabled?: boolean
  scale?: number
  stroke?: string
  stroke_width?: number
  brightness?: number
}

export interface LabelStyle {
  text?: string
  offset?: Point2D
  font_size?: string
  font_family?: string
  auto_placement?: boolean // Enable/disable auto-placement
  size?: { width: number; height: number }
}

export interface BarStyle {
  color?: string
  opacity?: number
  stroke_width?: number
  stroke_color?: string
  stroke_opacity?: number
  border_radius?: number // Corner radius (px) on the free end of each bar, clamped to half the bar size
  label_rotation?: number // Bar-label rotation in degrees
  [key: string]: unknown
}

// Shared by connecting lines, marginal distributions, fill boundaries and error bands.
export type LineCurve =
  | `linear`
  | `monotone`
  | `monotone-y`
  | `step`
  | `step-before`
  | `step-after`
  | `basis`
  | `cardinal`
  | `catmull-rom`
  | `natural`

// The one line vocabulary of every plot: series `line_style`, `styles.line` overrides, ternary
// and pressure-temperature lines
export interface LineStyle {
  color?: string
  width?: number
  dash?: string // SVG stroke-dasharray
  curve?: LineCurve // d3-shape curve for the connecting line; `linear` = straight segments
}

export type Markers = `line` | `points` | `line+points` | `none`

// Define the structure for a data series in the plot
export interface DataSeries<Metadata = Record<string, unknown>> {
  id?: string | number // Omitted IDs use array positions; supply stable IDs for reordering or persisted visibility
  // Shared legend/visibility identity for several drawing series. hidden_series uses this
  // key when supplied; each drawing still needs its own unique id. Labels alone never group series.
  legend_id?: string | number
  x: NumericColumn // plain or typed array, as every numeric column below
  y: NumericColumn
  // Original values for transformed series, exposed to hover handlers alongside y.
  // When present, raw_y must have the same one-to-one alignment as x and y.
  raw_y?: NumericColumn
  // Extra paths rendered behind the main line without becoming independent semantic series.
  line_underlays?: Pick<DataSeries<Metadata>, `x` | `y` | `line_style` | `line_breaks`>[]
  // Optional marker display type override for this specific series
  markers?: Markers
  // Specify which x-axis to use: 'x' (bottom, default) or 'x2' (top)
  x_axis?: `x` | `x2`
  // Specify which y-axis to use: 'y' (left, default) or 'y2' (right)
  y_axis?: `y` | `y2`
  color_values?: (number | null)[] | null
  size_values?: readonly (number | null)[] | null
  // Per-point uncertainty, drawn as capped bars. Scalar, per-point array, or
  // {upper, lower}. Unlike `error_bands` (a ribbon over a connected series) these are
  // pointwise, so they suit scattered data, and x_error has no band equivalent at all.
  x_error?: ErrorValues
  y_error?: ErrorValues
  // Color of the error bars (default: the first point's fill, or its stroke where the fill is
  // none or transparent)
  error_color?: string
  metadata?: Metadata[] | Metadata // Can be array or single object
  // Stable per-point keys (material IDs, element symbols, ...) that link views: points carry
  // them as `point_id`, and ScatterPlot's `highlighted_ids` matches against them
  point_ids?: readonly (string | number)[]
  point_style?: PointStyle[] | PointStyle // Can be array or single object
  point_hover?: HoverStyle[] | HoverStyle // Can be array or single object
  point_label?: LabelStyle[] | LabelStyle // Can be array or single object
  point_offset?: Point2D[] | Point2D // Can be array or single object
  visible?: boolean // Initial legend visibility; explicit hidden_series takes precedence
  // false: hover, clicks and keyboard focus skip this series, for guides like a fit or frontier
  hoverable?: boolean
  label?: string // Optional series label for legend
  show_in_legend?: boolean // false: draws without a legend row (default: true)
  legend_label?: string // shown in the legend instead, e.g. what series of one legend_id share
  // Group name for organizing legend items. Series with the same legend_group
  // are displayed together under a collapsible header. Click the header to toggle
  // visibility of all series in the group, or the chevron to collapse/expand.
  legend_group?: string
  unit?: string // Optional unit for the series (e.g. "eV", "eV/Å", "GPa")
  // Optional y-axis grouping key. Series sharing a unit normally share an axis;
  // a distinct axis_group forces a separate axis (e.g. log-scaled convergence
  // residuals in eV must not share the linear energy axis).
  axis_group?: string
  line_style?: LineStyle
  // Point indices where the line lifts the pen and starts anew, ascending: many disjoint
  // stretches in one series draw as one path (a band across a path's branches)
  line_breaks?: readonly number[]
}

// A per-point column as series accept it: a plain array or a typed array (Float64Array, ...)
export type ArrayColumn<Value> = ArrayLike<Value> & Iterable<Value>
export type NumericColumn = ArrayColumn<number>

// Runtime check for a NumericColumn (DataView excluded: it is a view but holds no elements)
export const is_numeric_column = (value: unknown): value is ArrayLike<number> =>
  Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView))

// Throw when arrays that are indexed in lockstep have different lengths. Absent arrays are skipped.
export function assert_aligned_lengths(
  where: string,
  arrays: Record<string, ArrayLike<unknown> | undefined>,
): void {
  const present = Object.entries(arrays).filter(([, arr]) => arr !== undefined)
  if (new Set(present.map(([, arr]) => arr?.length)).size <= 1) return
  const detail = present.map(([name, arr]) => `${name}=${arr?.length}`).join(`, `)
  throw new RangeError(`${where}: aligned arrays must have equal lengths, got ${detail}`)
}

// Series props that are indexed per point when given as arrays; a non-array value applies to
// every point and an empty array (e.g. `point_label: []` to hide labels) to none
export const PER_POINT_KEYS = [
  `metadata`,
  `color_values`,
  `size_values`,
  `point_style`,
  `point_hover`,
  `point_label`,
  `point_offset`,
] as const

// Per-point arrays of any plot series (bar, scatter, 3D, dense). Only the aligned fields matter.
type AlignedSeries = {
  id?: string | number
  label?: string
  x: ArrayLike<unknown>
  y: ArrayLike<unknown>
  z?: ArrayLike<unknown>
  raw_y?: ArrayLike<unknown>
  point_ids?: ArrayLike<unknown>
  x_error?: ErrorValues
  y_error?: ErrorValues
  line_underlays?: readonly { x: ArrayLike<unknown>; y: ArrayLike<unknown> }[]
  // of bars
  labels?: unknown
  bar_width?: unknown
} & Partial<Record<(typeof PER_POINT_KEYS)[number], unknown>>

export function assert_series_lengths(series: AlignedSeries, series_idx?: number): void {
  const { x: coord_x, y: coord_y, z: coord_z, raw_y, point_ids } = series
  const name = series.id ?? series.label
  const where =
    name === undefined
      ? `Series${series_idx === undefined ? `` : ` at index ${series_idx}`}`
      : `Series "${name}"`
  // Errors are scalar-or-array; only their array form is indexed in lockstep with x/y.
  // An asymmetric error contributes both sides separately - they are indexed
  // independently, so checking only one lets the other run short unnoticed.
  const aligned = Object.fromEntries([
    ...([...PER_POINT_KEYS, `labels`, `bar_width`] as const).flatMap((key) => {
      const values = series[key]
      return Array.isArray(values) && values.length > 0 ? [[key, values] as const] : []
    }),
    ...([`x_error`, `y_error`] as const).flatMap((key) => error_lengths(series[key], key)),
  ])
  assert_aligned_lengths(where, {
    x: coord_x,
    y: coord_y,
    z: coord_z,
    raw_y,
    point_ids,
    ...aligned,
  })
  series.line_underlays?.forEach((underlay, idx) =>
    assert_aligned_lengths(`${where} line_underlays[${idx}]`, {
      x: underlay.x,
      y: underlay.y,
    }),
  )
}

// Internal ScatterPlot point: a Point merged with its series-level and per-point styling
export interface InternalPoint<Metadata = Record<string, unknown>> extends Point<Metadata> {
  series_idx: number // Index of the series this point belongs to
  point_idx: number // Index of the point within its series
  point_id?: string | number // The series' point_ids entry for this point, if any
  color_value?: number | null
  size_value?: number | null
  point_style?: PointStyle
  point_hover?: HoverStyle
  point_label?: LabelStyle
  point_offset?: Point2D // Individual point offset (distinct from label offset)
  // Resolved [below, above] magnitudes; absent when the series declares no error
  x_error?: PointError
  y_error?: PointError
}

export interface HandlerProps<Metadata = Record<string, unknown>> {
  x: number
  y: number
  metadata?: Metadata | null
  label?: string | null
  series_idx: number
  x_axis: AxisConfig
  x2_axis?: AxisConfig
  y_axis: AxisConfig
  y2_axis?: AxisConfig
  fullscreen?: boolean
}

export interface ScatterHandlerProps<
  Metadata = Record<string, unknown>,
> extends HandlerProps<Metadata> {
  cx: number
  cy: number
  x_formatted: string
  y_formatted: string
  raw_y?: number
  color_value?: number | null
  color_bar?: {
    value?: number | null
    title?: string | null
    color_scale?: ColorScale
    tick_format?: string | null
  }
  // hover_config.shared: each visible series where the guide through this point's x
  // (`axis: 'x'`) or y reads it, this point included, in series order
  shared?: { axis: `x` | `y`; points: ScatterSharedPoint<Metadata>[] }
}
// What a shared hover's tooltip (SharedHoverTooltip) reads of a point: its series, its values
// as its axes format them and where it is drawn
export type SharedHoverPoint = Pick<
  HandlerProps,
  `series_idx` | `label` | `x_axis` | `y_axis`
> & { x_formatted: string; y_formatted: string; cx: number; cy: number }
// A series' point under a shared hover: the props it would have hovered alone, plus the point
// and the color it is drawn in. `interpolated`: read off the series' line where the guide
// meets it between two samples, with `point` and `metadata` those of the nearer one
export type ScatterSharedPoint<Metadata = Record<string, unknown>> = Omit<
  ScatterHandlerProps<Metadata>,
  `shared`
> & { point: InternalPoint<Metadata>; color: string; interpolated: boolean }
export type ScatterHandlerEvent<Metadata = Record<string, unknown>> =
  ScatterHandlerProps<Metadata> & { event: MouseEvent; point: InternalPoint<Metadata> }

export interface BarHandlerProps<
  Metadata = Record<string, unknown>,
> extends HandlerProps<Metadata> {
  bar_idx: number
  orient_x: number
  orient_y: number
  active_y_axis: `y` | `y2`
  active_x_axis: `x` | `x2`
  color: string
  category_label?: string // original string category (undefined when numeric x)
  // orient_x and orient_y as the tooltip shows them: the category by its label, the value in
  // its axis' format with its y_error
  x_formatted: string
  y_formatted: string
  // where the mark is drawn: a bar's tip, a line series' point
  cx: number
  cy: number
  // hover_config.shared: every visible series' mark at this one's category, this one
  // included, in series order (`axis`: the screen axis the categories are on)
  shared?: { axis: `x` | `y`; points: Omit<BarHandlerProps<Metadata>, `shared`>[] }
}

// `x` is the bin center, `y` the (normalized) bar height
export interface HistogramHandlerProps extends Omit<HandlerProps, `metadata`> {
  bin_idx: number // the bin's index in the series' current binning
  count: number
  label: string // the series label, `Series N` when unset
  active_y_axis: `y` | `y2`
  active_x_axis: `x` | `x2`
}

export type TimeInterval = `day` | `month` | `year`

// Base scale type names
type ScaleTypeName = `linear` | `log` | `arcsinh` | `time`

// Arcsinh scale configuration with optional threshold parameter
// threshold controls where linear→log transition occurs (default: 1)
// For |x| << threshold: behaves linearly
// For |x| >> threshold: behaves logarithmically
export interface ArcsinhScaleConfig {
  type: `arcsinh`
  threshold?: number // default: 1
}

// Scale type can be a simple string or arcsinh config object
export type ScaleType = ScaleTypeName | ArcsinhScaleConfig

// Colors blended in RGB between stops
export type ColorStops = readonly string[] | readonly (readonly [number, string])[]

// The one value -> color mapping every color-mapped component (plots, ternary, sunburst/
// treemap, heatmap matrix, periodic table, Fermi surface, convex hull, chempot diagram,
// structure atoms/vectors, …) and ColorBar take as `color_scale`
export type ColorScaleConfig = {
  type?: ScaleType // spacing of the colors over value_range: linear, log or arcsinh
  // Prefixed d3 interpolator name (`interpolateViridis`, not `Viridis`), two or more CSS colors
  // spread evenly or [fraction, color] stops ascending from 0 to 1, or a t in [0, 1] -> CSS
  // color function
  scheme?: D3InterpolateName | ColorStops | ((fraction: number) => string)
  // Data values mapped to the palette ends; a null or unset end fits the data
  value_range?: [number | null, number | null]
  // Fraction of the palette to use, e.g. [0.25, 1] to keep low counts visibly colored.
  // A descending slice ([1, 0]) reverses the palette, e.g. to flip a diverging scheme.
  palette_range?: Vec2
  // Diverging scales: the data value taking the palette's center color. Values on either side
  // spread over their own palette half up to their value_range end, so an asymmetric range
  // keeps the center color at the midpoint. Must be > 0 on log scales.
  midpoint?: number
  // Widen value_range's auto-filled ends to midpoint (default 0) ± the larger distance of
  // either end from it, e.g. data [-50, 200] -> [-200, 200], so equal deviations take equally
  // strong colors. Set ends stay. Linear and arcsinh scales only.
  symmetric?: boolean
}
// A bare interpolator name is shorthand for { scheme: name }
export type ColorScale = D3InterpolateName | ColorScaleConfig
export type SizeScaleConfig = {
  type?: ScaleType
  radius_range?: Vec2
  value_range?: [number | null, number | null] // null ends follow the data, like ColorScaleConfig
}

// Shared defaults for color/size scales and colorbar layout (scatter, bar, binned-scatter, …)
const COLOR_BAR_WIDTH = 220
export const COLOR_BAR_DEFAULTS = {
  width: COLOR_BAR_WIDTH,
  horizontal_bar_height: 16,
  binned_bar_height: 10,
  horizontal_footprint: { width: COLOR_BAR_WIDTH, height: 56 },
  vertical_footprint: { width: 56, height: 100 },
  axis_clearance: 8,
} as const
// Shared color/size scale defaults for scatter, scatter-3d, binned-scatter, bar, …
const VIRIDIS: D3InterpolateName = `interpolateViridis`
const SCATTER_RADIUS: Vec2 = [2, 10]
const BINNED_RADIUS: Vec2 = [4, 12]
export const SCALE_DEFAULTS: {
  scheme: D3InterpolateName
  color: ColorScaleConfig
  radius: Vec2
  binned_radius: Vec2
  size: SizeScaleConfig
  size_3d: SizeScaleConfig
} = {
  scheme: VIRIDIS,
  color: { type: `linear`, scheme: VIRIDIS },
  radius: SCATTER_RADIUS,
  binned_radius: BINNED_RADIUS,
  size: { type: `linear`, radius_range: SCATTER_RADIUS, value_range: undefined },
  size_3d: { type: `linear`, radius_range: [0.05, 0.2], value_range: undefined },
}

// Type guard for select value narrowing (avoids unsafe casts)
const SCALE_TYPE_NAMES = new Set<string>([`linear`, `log`, `arcsinh`, `time`])
export const is_scale_type_name = (val: string): val is ScaleTypeName =>
  SCALE_TYPE_NAMES.has(val)

export function get_scale_type_name(scale_type: ScaleType | undefined): ScaleTypeName {
  if (!scale_type) return `linear`
  if (typeof scale_type === `string`) return scale_type
  return scale_type.type
}

// 1 for non-arcsinh scales
export function get_arcsinh_threshold(scale_type: ScaleType | undefined): number {
  if (typeof scale_type === `object` && scale_type.type === `arcsinh`) {
    const threshold = scale_type.threshold ?? 1
    if (!Number.isFinite(threshold) || threshold <= 0) {
      throw new Error(`arcsinh threshold must be a positive finite number, got ${threshold}`)
    }
    return threshold
  }
  return 1
}

export const is_time_scale = (scale_type: ScaleType | undefined): boolean =>
  get_scale_type_name(scale_type) === `time`

// Energy weights for the simulated annealing label placement
export interface LabelPlacementWeights {
  overlap?: number // Label-label overlap penalty (default: 30)
  marker?: number // Label-marker overlap penalty (default: 100)
  leader_cross?: number // Leader line crossing penalty (default: 10)
  leader_text?: number // Leader line crossing label text penalty (default: 8)
  distance?: number // Anchor distance penalty (default: 0.5)
  bounds?: number // Out-of-bounds penalty (default: 100)
}

// Configuration for the label auto-placement algorithm (simulated annealing)
export interface LabelPlacementConfig {
  sa_iterations?: number // SA iterations per label (default: 1000)
  // SA iterations per label when a solve inherits the previous layout, as happens on every
  // pan/zoom frame (default: WARM_SA_ITERATIONS)
  warm_sa_iterations?: number
  weights?: LabelPlacementWeights // Energy function weights
  leader_line_threshold?: number // Min displacement (px) to show dotted leader line (default: 15)
  max_labels?: number // Skip SA when label count exceeds this (default: 300)
  candidate_gap?: number // Extra gap (px) between marker radius and label candidates (default: 4)
  // Hide labels in dense regions with more than `count` neighbors within `radius` px
  max_neighbors?: { count: number; radius: number }
  // Labels dodge other drawn in-view markers until those plus the labels number more than this
  // many per label-sized patch of the plot (default: 2), then ignore them all. Infinity (1e9
  // from Python) always dodges, 0 never does. Throws unless >= 0.
  max_markers_per_label?: number
}
export type HoverConfig = {
  threshold_px: number // Max screen distance (pixels) to trigger hover
  // Max screen distance (pixels) for a plot-surface click to select the hovered point; defaults
  // to threshold_px, which also caps it: a click can only reach a point the tooltip reaches. A
  // tooltip can afford a generous reach where a click should not.
  click_threshold_px?: number
  // `x` ignores vertical distance and binary-searches monotonic series. This is useful for
  // time-series scrubbers where the horizontal coordinate selects a frame and avoids building
  // a full 2D spatial index for tens of thousands of samples. `y` ignores horizontal distance
  // (e.g. a spectrum with a vertical frequency axis).
  mode?: `nearest` | `x` | `y`
  // Hover every visible series at once: a dashed guide marks the hovered point's x (or y), each
  // series gets a ring and one tooltip lists them all. A series is read at its sample on the
  // guide, else off its line where the guide meets it between two samples (as drawn, for
  // linear, step and monotone curves), else at its nearest sample within threshold_px. `true`
  // shares the mode's axis (x unless the mode is `y`); `x` or `y` names it. Handlers and
  // custom tooltips get the points as `shared`: a custom tooltip lists them with
  // SharedHoverTooltip. (BarPlot has a `hover_config.shared` of its own.)
  shared?: boolean | `x` | `y`
}

// Kernel density contours drawn under each visible series (ScatterPlot `density_contours`).
// The KDE runs in screen space, so it follows log/arcsinh axes and pan/zoom like the markers.
// Levels are fractions of the whole series' density, so panning moves contours unchanged
// (zoomed so far in that the series can't be gridded at the kernel's scale, of the view's).
export type DensityContourConfig = {
  // Number of evenly spaced enclosed-mass fractions (4 -> 0.2, 0.4, 0.6, 0.8) or the fractions
  // themselves in (0, 1): the 0.5 contour bounds the densest region holding half a series'
  // density, so levels compare across series of any size
  levels?: number | readonly number[]
  bandwidth?: number // Gaussian kernel std in px (default 20)
  filled?: boolean // stack translucent bands instead of drawing lines (default false)
  fill_opacity?: number // per band; nested bands darken toward the core (default 0.15)
  stroke_width?: number // contour line width in px (default 1, or 0 when filled)
}

// ScatterPlot `size_legend`: reference circles for the size scale, placed clear of the data
// like the colorbar (`wrapper_style` pins it instead, e.g. `right: 1em; top: 2em`)
export type SizeLegendConfig = PlacementConfig & {
  title?: string
  values?: readonly number[] // legend values (default: `count` round ones across the scale)
  count?: number // default 3
  format?: string // d3-format spec for the value labels
  font_size?: number
  // A dropdown in place of the title for picking what sizes the markers, as on the color bar.
  // The caller commits selected_property_key along with new series size_values.
  property_options?: AxisOption[]
  selected_property_key?: string
  on_property_change?: (key: string) => void
}

// Legend callbacks observe chart-owned visibility updates; they do not replace them.
export type LegendConfig = Omit<
  ComponentProps<typeof PlotLegend>,
  `series_data` | `on_drag_start` | `on_drag` | `on_drag_end` | `wrap` // wrap: frame-managed
> & {
  tween?: TweenOptions<Point2D>
  responsive?: boolean // Allow legend to move if density changes (default: false)
  // Minimum distance from plot edges to avoid axis label overlap (default: 40)
  axis_clearance?: number
}

// attributes for each item passed to the legend
export interface LegendItem {
  label: string
  visible: boolean
  series_idx: number
  legend_group?: string // Optional group name for grouped legend rendering
  // Type of item: 'series' for data series (default), 'fill' for fill regions
  item_type?: `series` | `fill`
  // For fill regions, the index in the computed_fills array (for unique keying)
  fill_idx?: number
  // For fill regions, the source type and index (for toggle handlers)
  fill_source_type?: `fill_region` | `error_band`
  fill_source_idx?: number
  display_style: {
    // A short continuous color-scale bar, with ordinary series toggle behavior.
    color_scale?: ColorScale
    symbol_type?: D3SymbolName
    symbol_color?: string
    symbol_opacity?: number
    symbol_stroke?: string // outline, for markers that are hollow or filled in another color
    line_color?: string
    line_dash?: string
    line_opacity?: number
    // Fill region styling
    fill_color?: string
    fill_opacity?: number
    edge_color?: string
    // Gradient fill for legend swatch (when fill is a gradient, not a solid color)
    fill_gradient?: FillGradient
    // Hatch/texture the series paints with, drawn over the swatch's symbol/fill color
    pattern?: FillPattern
  }
}

// Badge auto-placed in the plot area where it overlaps the least data (e.g. MAE/R² stats):
// plain text (newlines break lines) or a snippet receiving the plot size
export type PlotAnnotation =
  | string
  | Snippet<[{ height: number; width: number; fullscreen: boolean }]>

export type UserContentProps = {
  height: number
  width: number
  x_scale_fn: (coord_x: number) => number
  x2_scale_fn?: (coord_x: number) => number
  y_scale_fn: (coord_y: number) => number
  y2_scale_fn?: (coord_y: number) => number
  pad: Required<Sides>
  x_range: Vec2
  x2_range?: Vec2
  y_range: Vec2
  y2_range?: Vec2
  fullscreen: boolean
}

export type Orientation = `vertical` | `horizontal`
export type BarMode = `overlay` | `stacked` | `grouped`

export interface BarSeries<Metadata = Record<string, unknown>> {
  id?: string | number // Omitted IDs use array positions; supply stable IDs for reordering or persisted visibility
  x: ArrayColumn<number | string> // string categories, or numeric positions (a typed array too)
  y: NumericColumn
  label?: string
  show_in_legend?: boolean // false: draws without a legend row (default: true)
  // Group name for organizing legend items. Series with the same legend_group
  // are displayed together under a collapsible header. Click the header to toggle
  // visibility of all series in the group, or the chevron to collapse/expand.
  legend_group?: string
  unit?: string // Optional value unit used for automatic axis assignment
  // Override unit-based automatic axis grouping (e.g. a separately scaled residual).
  axis_group?: string
  color?: string
  // Hatch/texture over the bar fill: a shape name, plotly-style shorthand or PatternOptions
  pattern?: FillPattern
  // Width in category-axis units; defaults to 0.75 for string categories, 0.5 for numeric x.
  bar_width?: number | readonly number[]
  visible?: boolean
  metadata?: Metadata[] | Metadata
  labels?: readonly (string | null | undefined)[]
  render_mode?: `bar` | `line` // Render as bars (default) or as a line
  // Per-bar uncertainty along the value axis (e.g. std across seeds), drawn as a capped bar at
  // each bar's tip (a stack's: the error of the cumulative value) or line point. Same shape as
  // DataSeries.y_error: scalar, per-bar array, or asymmetric { lower, upper } magnitudes.
  y_error?: ErrorValues
  // Specify which x-axis to use: 'x' (bottom, default) or 'x2' (top)
  x_axis?: `x` | `x2`
  // Specify which y-axis to use: 'y' (left, default) or 'y2' (right)
  y_axis?: `y` | `y2`
  line_style?: Pick<LineStyle, `width` | `dash`>
  // Marker-related fields for line series (matching DataSeries)
  markers?: Markers // 'line' | 'points' | 'line+points' | 'none'
  color_values?: (number | null)[] | null
  size_values?: readonly (number | null)[] | null
  point_style?: PointStyle[] | PointStyle
  point_hover?: HoverStyle[] | HoverStyle
  point_label?: LabelStyle[] | LabelStyle
  point_offset?: Point2D[] | Point2D
}

type TickEndpointPolicy = `preserve` | `adaptive`

export interface TickAutoLayoutConfig {
  // Defaults to upright, wrap, rotate, thin, and collision-gated stagger. Ellipsis is opt-in.
  strategies?: readonly TickStrategy[]
  // Largest automatic absolute rotation in degrees (default: 90).
  max_angle?: number
  // Hard limit on the outward label band in pixels.
  max_band?: number
  // Smallest number of labels a thinning candidate may retain (default: 2).
  min_visible_ticks?: number
  // Clear space retained at both ends of the rendered axis extent, in pixels.
  edge_gap?: number
  // Whether thinning must retain endpoints (default) or may choose interior representatives.
  endpoint_policy?: TickEndpointPolicy
}

// Tick label configuration
export interface TickLabelConfig {
  inside?: boolean // Render tick labels inside the plot area (default: false/outside)
  hidden?: boolean // Draw the ticks without labels and give their room to the plot
  shift?: XyShift
  // Angle in degrees, or `auto` (default on x/x2) to wrap/rotate. Pass 0 for upright/unwrapped.
  rotation?: number | `auto`
  // Maximum auto-wrapped lines (default: 3). Pass 1 to disable wrapping.
  max_lines?: number
  auto_layout?: TickAutoLayoutConfig
}

// Option for axis property dropdown (enables interactive axis switching)
export interface AxisOption {
  key: string // unique identifier (e.g., 'energy', 'volume')
  label: string // display name (e.g., 'Total Energy')
  unit?: string // optional unit (e.g., 'eV', 'Å³')
}

// Y2 axis synchronization modes
// - 'none': Independent axes (default)
// - 'synced': Y2 has exact same range as Y1
// - 'align': Y2 expands to show all data while keeping align_value (default 0) at same position as Y1
export type Y2SyncMode = `none` | `synced` | `align`

// Type guard for select value narrowing (avoids unsafe casts)
const Y2_SYNC_MODES = new Set<string>([`none`, `synced`, `align`])
export const is_y2_sync_mode = (val: string): val is Y2SyncMode => Y2_SYNC_MODES.has(val)

export interface Y2SyncConfig {
  mode: Y2SyncMode
  // For align mode: optionally specify which value to align (default: 0)
  align_value?: number
}

// Axis configuration type for grouping related axis properties
export interface AxisConfig {
  label?: string
  description?: string // explains the axis when its title is hovered
  format?: string
  ticks?: TicksOption
  tick_label?: TickLabelConfig
  scale_type?: ScaleType
  range?: [number | null, number | null]
  nice?: boolean // false keeps auto range ends at the padded data instead of nice ticks (default true)
  unit?: string
  label_shift?: XyShift
  grid_style?: HTMLAttributes<SVGLineElement>
  color?: string | null // Color for axis label, tick labels, and axis line
  // Interactive axis options (enables clickable axis labels)
  options?: AxisOption[] // available properties for this axis
  selected_key?: string // currently selected property key
  // Makes tick labels buttons; called with the tick's data value (Bands opens a Brillouin zone
  // popup for the clicked symmetry point)
  on_tick_click?: (tick: number, event: MouseEvent | KeyboardEvent) => void
  // Tick whose label is drawn in the active (pressed) state, e.g. the one whose popup is open;
  // colored by --tick-active-fill
  active_tick?: number | null
  // Synchronization with y axis (only applicable when used as y2_axis)
  // - 'synced': Y2 has exact same range as Y1
  // - 'align': Y2 expands to show all data, align_value (default 0) at same position
  // - 'none' or undefined: Independent axes (default)
  // Shorthand: 'synced' | 'align' | 'none'
  // Full config: { mode: Y2SyncMode, align_value?: number }
  sync?: Y2SyncConfig | Y2SyncMode
  categories?: readonly string[] // explicit category order/filter for categorical bar plots
  // Unlabeled minor ticks at 2..9 x each decade, on by default for log axes only
  minor_ticks?: boolean
  // Generated linear ticks at whole units only. Unset, it holds when the plotted data on this
  // axis are all integers (indices, epochs, counts); false keeps a continuous quantity that
  // happens to be sampled at integers on fractional ticks
  integer?: boolean
  // x2_axis only: label the top axis with a function of x (photon energy -> wavelength), ticks
  // at x = inverse(tick) on `scale_type`'s scheme (default x's). No ticks where forward isn't
  // finite and monotonic over the view (1240 / x across 0); a time-scale x axis throws.
  derive?: AxisDerive
}

export interface AxisDerive {
  forward: (value: number) => number // primary axis value -> derived value
  inverse: (derived: number) => number // derived value -> primary axis value
}

// Async data retrieval is owned by the caller, independently of chart rendering.
export type AxisLoader<Result> = (
  axis: AxisKey,
  property_key: string,
  signal: AbortSignal,
) => Promise<Result>

// Option for color scale dropdown in ColorBar
export interface ColorScaleOption {
  key: string // e.g., 'viridis', 'plasma'
  label: string // e.g., 'Viridis', 'Plasma'
}

// Display configuration for grid lines and zero lines
export interface DisplayConfig {
  x_grid?: boolean
  x2_grid?: boolean
  y_grid?: boolean
  y2_grid?: boolean
  x_zero_line?: boolean
  x2_zero_line?: boolean
  y_zero_line?: boolean
  y2_zero_line?: boolean
  // Lines along the axes, from corner to corner of the plot area. Default: true, except for
  // ScatterPlot, whose axes are their ticks alone
  axis_lines?: boolean
}

// Style overrides for point and line properties
export interface StyleOverrides {
  // Sparse overrides for the selected series. Omitted fields use authored per-series styles;
  // clearing an override restores those styles even when the override equaled a default.
  point?: {
    size?: number
    color?: string
    opacity?: number
    stroke_width?: number
    stroke_color?: string
    stroke_opacity?: number
    // Marker shape for points without their own point_style.symbol_type (replaces the
    // per-series symbol cycle; the VS Code `scatter.symbol_type` setting lands here)
    symbol_type?: D3SymbolName
  }
  line?: Omit<LineStyle, `curve`> & { opacity?: number }
  show_points?: boolean
  show_lines?: boolean
}

export type AxisKey = `x` | `x2` | `y` | `y2`
// Grouped configuration for plot axes and display settings
export interface PlotConfig {
  // Primary horizontal axis (bottom): label, ticks, scale type, range
  x_axis?: AxisConfig
  // Secondary horizontal axis (top), drawn only when a series is assigned to it
  x2_axis?: AxisConfig
  // Primary vertical axis (left): label, ticks, scale type, range
  y_axis?: AxisConfig
  // Secondary vertical axis (right), drawn only when a series is assigned to it
  y2_axis?: AxisConfig
  // Toggles for grid lines and zero lines on each axis
  display?: DisplayConfig
}

// Pan configuration for 2D plot components
export interface PanConfig {
  enabled?: boolean // default: true - whether panning is enabled
  wheel_sensitivity?: number // default: 1 - multiplier for wheel delta
  drag_sensitivity?: number // default: 1 - multiplier for drag delta
  touch_enabled?: boolean // default: true - whether touch gestures are enabled
}

export interface PlotControlsProps
  extends PlotConfig, Pick<BasePlotProps, `show_controls` | `controls_open`> {
  // Custom sections rendered before / after the shared axis sections
  children?: Snippet
  post_children?: Snippet
  // Rendered inside the Display row (points/lines toggles and similar); the extra values
  // join the row's reset snapshot so its reset button also restores them
  display_children?: Snippet
  display_extra_values?: Record<string, unknown>
  on_display_extra_reset?: (reference: Record<string, unknown>) => void
  // Data-derived ranges for display; cleared bounds stay null in caller state.
  // Include x2/y2 to expose their controls;
  // omitting a secondary axis hides it. Each omitted primary range defaults to [0, 1].
  auto_ranges?: Partial<Record<AxisKey, Vec2>>
  // Axes of category slots, which have no scale type, tick count or number format to set
  category_axes?: readonly AxisKey[]
  // Component props
  controls_title?: string
  controls_name?: string
  toggle_props?: PaneToggleProps
  pane_props?: PaneProps
  shortcut_scopes?: readonly ShortcutScope[] // the host viewer's, listed at the pane's bottom
}

// Base props shared across plot components (non-bindable props only)
// Components should declare x_axis, y_axis, display, etc. as $bindable() grouped configs.
// The export props are consumed by the chart's frame/shell (export pane in the header row).
export interface BasePlotProps extends ExportProps {
  // Space in px between the chart's edge and its plot area; Cartesian plots grow unset sides to fit tick labels and title
  padding?: Sides
  // State
  hovered?: boolean // True while the pointer is over the plot
  // Controls
  show_controls?: ShowControlsProp<`controls` | `fullscreen`> // false hides all chart chrome
  controls_open?: boolean // settings pane open; kept but not shown while show_controls hides it
  // Extra props for the button that opens the settings pane, e.g. title or style
  controls_toggle_props?: PaneToggleProps
  // Extra props for the settings pane itself, e.g. style or max_width
  controls_pane_props?: PaneProps
  // Fullscreen
  fullscreen?: boolean // True while the chart fills the viewport
  // Children
  children?: Snippet<[{ height: number; width: number; fullscreen?: boolean }]> // Rendered over the chart, receives its measured size
}

// A mark in a chart's Alt+drag selection: its series and its index there (scatter point, bar or
// histogram bin; 0 for a BoxPlot box, one per series)
export type SelectedMark = { series_idx: number; point_idx: number }

// Props the CartesianFrame charts (ScatterPlot, BarPlot, BoxPlot, Histogram) share, `Item`
// being the handler data a chart reports for each selected mark
export interface CartesianPlotProps<Item = unknown> extends PlotConfig {
  // Bindable: the marks the last Alt+drag rect touched, drawn selected. Settable for linked
  // views. ScatterPlot, BarPlot and BoxPlot keep its indices across `series` changes; a
  // Histogram's point_idx names a bin of the current binning, so a re-bin (pan/zoom, new
  // samples) empties it
  selection?: readonly SelectedMark[]
  // Fires on every Alt+drag, including one that selected nothing, with the marks' handler
  // data and the drag rect in px
  on_select?: (event: { items: Item[]; rect: PixelRect }) => void
  range_padding?: number // Factor to pad auto-detected ranges before nicing (default 0)
  // Text drawn above the plot, or a config with subtitle, alignment and font overrides
  title?: string | PlotTitleConfig
  // Bindable legend choices, keyed by each series' legend_id ?? id ?? array index. `series`
  // stays a read-only input: visibility lives here and zoom in `view`.
  hidden_series?: readonly (string | number)[]
  // Fires after the chart applied a legend toggle, for wrappers controlling visibility
  on_hidden_series_change?: (hidden: readonly (string | number)[]) => void
  // Legend placement, layout and styling; null hides the legend
  legend?: LegendConfig | null
  // Forces the legend on or off; unset shows it when the plot has more than one series (BoxPlot: off)
  show_legend?: boolean
  // Snippet drawn inside the SVG on top of the data, given the plot's scales and dimensions
  user_content?: Snippet<[UserContentProps]>
  // Extra header buttons rendered next to the built-in fullscreen and controls toggles
  header_controls?: Snippet<[{ height: number; width: number; fullscreen: boolean }]>
  // Horizontal, vertical, diagonal or segment lines with optional annotations, drawn over the plot
  ref_lines?: RefLine[]
  // Called when a reference line is clicked
  on_ref_line_click?: (event: RefLineEvent) => void
  // Called with the hovered reference line, or null when the pointer leaves it
  on_ref_line_hover?: (event: RefLineEvent | null) => void
  // The host owns property selection, loading, and publishing the resulting data.
  axis_loading?: `x` | `x2` | `y` | `y2` | null
  // Called with the axis and option key picked from an axis's `options`; the host swaps in the new data
  on_axis_change?: (axis: `x` | `x2` | `y` | `y2`, key: string) => void
  // Wheel, drag, touch and keyboard panning/zooming options; `{ enabled: false }` turns it off
  pan?: PanConfig
  // Bindable: the range each axis shows after pan/zoom. Hosts writing it move the view
  // without touching the axis props, e.g. to sync the zoom of two plots.
  view?: Partial<AxisRanges>
  // Marginal distribution plots (histogram, KDE, ...) along the plot edges: true, a type, or a per-side map
  marginals?: MarginalsProp
  // Layout context a FacetGrid passes to a child plot so panels share padding and axis ranges
  facet_layout?: FacetLayoutContext
}
// Default grid line style (SSOT for all plot components)
export const DEFAULT_GRID_STYLE = {
  stroke: `var(--border-color, gray)`,
  'stroke-dasharray': `4`,
  'stroke-width': `0.5`,
} as const

export const DEFAULT_MARKERS = `line+points` as const
// Whether a series draws its `points` or its `line`, for plots whose unset markers mean
// `fallback` (ternary series default to points only)
export const has_marker = (
  series: { markers?: Markers | null } | undefined,
  part: `points` | `line`,
  fallback: Markers = DEFAULT_MARKERS,
): boolean => (series?.markers ?? fallback).includes(part)

// Default series symbols for auto-differentiation (cycling through distinct shapes)
export const DEFAULT_SERIES_SYMBOLS = [
  `Circle`,
  `Square`,
  `Triangle`,
  `Cross`,
  `Diamond`,
  `Star`,
  `Wye`,
] as const satisfies readonly D3SymbolName[]

// Sub-domain types live in ./types/* and are re-exported so `#lib/plot/core/types` is the
// one import path for plot types.
export type * from '#lib/plot/core/types/plot-3d.ts'
export type * from '#lib/plot/core/types/fills.ts'
export * from '#lib/plot/core/types/reference-lines.ts'
