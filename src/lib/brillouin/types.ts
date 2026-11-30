import type { Matrix3x3, Point2D, Vec2, Vec3 } from '#lib/math.ts'
import type { DefaultSettings } from '#lib/settings.ts'
import type { TooltipConfig, TooltipProp } from '#lib/tooltip/index.ts'

// Viewer settings BrillouinZone forwards to BrillouinZoneControls (bound) and
// BrillouinZoneScene (read-only); defaults live in DEFAULTS.brillouin
export type BrillouinZoneSettings = DefaultSettings[`brillouin`]

// A symmetry point BrillouinZonePopup marks: label plus its fractional and Cartesian
// (2π-included) k-coords
export type BZPopupPoint = { label: string; frac_coords: Vec3; position: Vec3 }
// Canvas width the popup renders at unless a caller sets `width`; Bands reads it to keep the
// popup inside the plot before it has measured anything
export const BZ_POPUP_DEFAULT_WIDTH = 320

// A band structure's k-path in a reciprocal-space scene: Cartesian k-points (Å⁻¹), their
// symmetry-point labels (index-aligned, null if unlabelled) and the inclusive q-point index
// ranges [start, end] of its continuous branches. Steps between branches are not path: a jump
// (U|K) or the repeated point at a junction (X, X).
export type KPathData = { points: Vec3[]; labels: (string | null)[]; branches: Vec2[] }
// The k-path q-point under the pointer and the pointer's client position (on_kpath_hover)
export type KPathHover = { qpoint_index: number; position: Point2D }

// Hover data for BZ tooltip
export type BZHoverData = {
  position_cartesian: Vec3 // k-point in Cartesian coords (Å⁻¹)
  position_fractional: Vec3 | null // k-point in fractional coords
  screen_position: Point2D // for tooltip positioning
  is_ibz: boolean // true if hovering the IBZ mesh
  bz_order: number
  bz_volume: number
  ibz_volume: number | null // only when IBZ is shown
  symmetry_multiplicity: number | null // BZ volume / IBZ volume (e.g., 48 for cubic)
}

// A hovered zone or IBZ face or k-path point and the tooltip it shows. `mark` names it, so a
// TooltipPin tells marks apart; `face` is a face's hit triangle, whose polygon lights up;
// `qpoint_idx` is set on k-path points only.
export type BZHover = { mark: string; data: BZHoverData; face?: number; qpoint_idx?: number }

export type BZTooltipProp = TooltipProp<
  { hover_data: BZHoverData },
  TooltipConfig<BZHoverData>
>

type BZMeshData = {
  vertices: Vec3[]
  faces: number[][] // Face indices for mesh rendering
  edges: Vec3[][] // Edge segments for boundary rendering
}

// Data structure for the irreducible Brillouin zone wedge
export type IrreducibleBZData = BZMeshData & { volume: number } // IBZ volume in Å⁻³

export type BrillouinZoneData = BZMeshData & {
  order: number // 1st, 2nd, 3rd BZ
  k_lattice: Matrix3x3 // reciprocal lattice vectors
  volume: number // BZ volume in Å⁻³
}

export type ConvexHullData = Pick<BZMeshData, `vertices` | `faces`> & {
  edges: Vec2[] // pairs of vertex indices
}

// Controls `show_controls` can hide by name
export type BZControlName =
  | `filename`
  | `fullscreen`
  | `info-pane`
  | `export-pane`
  | `controls`

// Zone orders the viewer computes
export const BZ_ORDERS = [1, 2, 3] as const
export type BZOrder = (typeof BZ_ORDERS)[number]

// "1st", "2nd", "3rd" zone labels
export const ordinal_label = (order: number): string =>
  `${order}${[`th`, `st`, `nd`, `rd`][order] ?? `th`}`
