// Fill-region and error-band types for 2D plots (shaded areas between boundaries).
// Re-exported via #lib/plot/core/types.

import type { ErrorValues } from '#lib/plot/core/error-bars.ts'
import type { FillPattern } from '#lib/plot/core/patterns.ts'
import type { LineCurve, NumericColumn } from '#lib/plot/core/types.ts'

// FillBoundary - references to data sources for fill regions
// Can reference series by index, by id, or specify constant/axis/function/data values
export type FillBoundary =
  | { type: `series`; series_idx: number }
  | { type: `series`; series_id: string | number }
  | { type: `constant`; value: number }
  | { type: `axis`; axis: `x` | `x2` | `y` | `y2`; value?: number }
  | { type: `function`; fn: (coord: number) => number }
  // x is optional; when omitted, values align to the companion boundary's x positions
  | { type: `data`; values: NumericColumn; x?: NumericColumn }
  | number // Shorthand for constant value

// Styling types for fill regions

// Gradient configuration for fill regions
export interface FillGradient {
  type: `linear` | `radial`
  // For linear gradients: angle in degrees (0 = horizontal left-to-right, 90 = vertical top-to-bottom)
  angle?: number
  // For radial gradients: center position (0-1 normalized, default 0.5 each)
  center?: { x?: number; y?: number }
  // Color stops: array of [offset (0-1), color] pairs
  stops: readonly [number, string][]
}

// Line along an edge of a fill region
export interface FillEdgeStyle {
  color?: string // default: the fill color (currentColor for gradients)
  width?: number // default: 1
  dash?: string
  opacity?: number
}

// Hover state styling for fill regions
interface FillHoverStyle {
  fill?: string
  fill_opacity?: number
  cursor?: string
  stroke?: string // Outline color drawn around the region on hover (default: theme-aware contrast)
  stroke_width?: number // Outline width in px on hover (default: 1.5)
}

// Event type for fill region interactions
export interface FillHandlerEvent {
  // FocusEvent when the region was reached by keyboard, where the payload's
  // coordinates are the region's center rather than a pointer position
  event: MouseEvent | KeyboardEvent | FocusEvent
  region_idx: number
  region_id?: string | number
  x: number // Data x-coordinate
  y: number // Data y-coordinate
  px: number // Pixel x-coordinate
  py: number // Pixel y-coordinate
  label?: string
  metadata?: Record<string, unknown>
}

// z-index positions for rendering order (used by fill regions and reference lines)
export type LayerZIndex = `below-grid` | `below-lines` | `below-points` | `above-all`

// Main configuration for a fill region: the area between two boundaries, or inside a polygon
export type FillRegion = FillRegionOptions &
  (
    | {
        upper: FillBoundary
        lower: FillBoundary
        // edge_style of one edge alone
        edge_upper?: FillEdgeStyle
        edge_lower?: FillEdgeStyle
        polygon?: undefined
      }
    // Vertices as [x, y] data coordinates, closed back to the first. For areas with more than
    // one top and bottom per x. The ranges, `where` and `curve` below don't apply.
    | {
        polygon: readonly (readonly [number, number])[]
        upper?: undefined
        lower?: undefined
        edge_upper?: undefined
        edge_lower?: undefined
      }
  )

interface FillRegionOptions {
  // Identity
  id?: string | number
  label?: string

  // Optional range constraints
  x_range?: [number | null, number | null]
  y_range?: [number | null, number | null]

  // Conditional fill: only fill where condition is true
  // Example: where: (x, y_upper, y_lower) => y_upper > y_lower
  where?: (coord_x: number, y_upper: number, y_lower: number) => boolean

  // Styling
  fill?: string | FillGradient
  // Hatch/texture over a solid `fill` color (ignored for gradient fills)
  pattern?: FillPattern
  fill_opacity?: number
  edge_style?: FillEdgeStyle // lines along both edges, or around a polygon (default: none)
  curve?: LineCurve

  // Axes the region is drawn against. A series boundary implies its series' axes, so this
  // is only needed for regions without one (and must agree with it when both are given).
  x_axis?: `x` | `x2`
  y_axis?: `y` | `y2`

  // Rendering
  z_index?: LayerZIndex
  visible?: boolean

  // Interactions
  // null: the region keeps its look under the pointer (background shading); events still fire
  hover_style?: FillHoverStyle | null
  on_click?: (event: FillHandlerEvent) => void
  on_hover?: (event: FillHandlerEvent | null) => void

  // Legend
  show_in_legend?: boolean
  legend_group?: string

  // Metadata for user data
  metadata?: Record<string, unknown>
}

// Convenience type for error bands (symmetric or asymmetric around a series)
export interface ErrorBand {
  // Reference to the central series
  series: { type?: `series` } & ({ series_idx: number } | { series_id: string | number })

  // Symmetric (scalar or per-point array) or asymmetric {upper, lower} magnitudes, resolved
  // like a series' x_error/y_error bars
  error: ErrorValues

  // Styling (defaults applied if not specified)
  fill?: string // Defaults to #4e79a7
  pattern?: FillPattern // hatch/texture over the band fill
  fill_opacity?: number // Defaults to 0.3
  edge_style?: FillEdgeStyle // lines along both edges (default: none)

  // Identity
  id?: string | number
  label?: string
  show_in_legend?: boolean
}
