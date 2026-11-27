// Type definitions for Fermi surface visualization
import type { BZHoverData } from '#lib/brillouin/index.ts'
import type { FileLoadData } from '#lib/io/types.ts'
import type { ScalarGrid3D } from '#lib/isosurface/grid.ts'
import type { Matrix3x3, Point2D, Vec2, Vec3 } from '#lib/math.ts'
import type { ColorScale } from '#lib/plot/core/types.ts'
import type { DefaultSettings } from '#lib/settings.ts'
import type { ElectronEnergyUnit } from '#lib/spectral/frequency-units.ts'
import type { TooltipConfig, TooltipProp } from '#lib/tooltip/index.ts'

// Controls `show_controls` can hide by name
export type FermiControlName = `filename` | `fullscreen` | `controls` | `export-pane`

// Viewer settings FermiSurface forwards to FermiSurfaceControls (bound) and FermiSurfaceScene
// (read-only); defaults live in DEFAULTS.fermi, whose color_scale is a bare scheme name
export type FermiSurfaceSettings = Omit<DefaultSettings[`fermi`], `color_scale`> & {
  color_scale: ColorScale
}

export type SpinChannel = `up` | `down` | null

// Property types for coloring: flat colour per band or spin channel, or one of the named
// per-vertex scalar `properties` (Fermi velocity, λ_nk, Δ_nk, …) mapped through a colour scale
export type ColorProperty = `band` | `spin` | `property`

// Named per-vertex scalar fields of one sheet, each holding one value per vertex. NaN marks a
// vertex without a value (e.g. outside the energy window a coupling was computed in).
export type VertexProperties = Record<string, Float32Array>

type ReciprocalCellType = `wigner_seitz` | `parallelepiped`

// One closed sheet of the Fermi surface as an indexed triangle mesh in the layout
// three.js BufferGeometry consumes directly: flat xyz positions/normals and triangle index
// triples. Vertex `idx` lives at positions[3*idx .. 3*idx+2].
export interface FermiIsosurface {
  positions: Float32Array
  indices: Uint32Array
  normals: Float32Array
  properties?: VertexProperties
  band_index: number
  spin: SpinChannel
}

export const vertex_count = (surface: Pick<FermiIsosurface, `positions`>): number =>
  surface.positions.length / 3

// Complete Fermi surface with multiple bands/isosurfaces
export interface FermiSurfaceData {
  isosurfaces: FermiIsosurface[]
  k_lattice: Matrix3x3 // reciprocal lattice vectors
  fermi_energy: number // Fermi level, in energy_unit
  energy_unit: ElectronEnergyUnit | null // the band grid's (null: unknown); IFermi's eV
  reciprocal_cell: ReciprocalCellType
  metadata: FermiSurfaceMetadata
}

export interface FermiSurfaceMetadata {
  n_bands: number
  n_surfaces: number
  source_format?: string // e.g. 'bxsf', 'frmsf', 'json'
}

// One band's energies on the k-grid as a flat z-fastest Float64Array: the value at grid
// point (ix, iy, iz) sits at index (ix * ny + iy) * nz + iz, with dims = k_grid.
export type BandEnergyGrid = ScalarGrid3D<Float64Array>

// Input band energies on a 3D k-point grid (from BXSF/FRMSF files)
export interface BandGridData {
  // [spin][band] → flat grid. spin: 0=up, 1=down (non-spin-polarized has only spin=0)
  energies: BandEnergyGrid[][]
  k_grid: Vec3 // grid dimensions
  k_lattice: Matrix3x3 // reciprocal lattice vectors
  fermi_energy: number // in energy_unit, as are the energies
  // BXSF and FRMSF name none, so read as null (unknown) unless declared (parse_fermi_file's
  // energy_unit option, with_energy_unit): QE fs.x writes eV, WIEN2k for SKEAF Ry
  energy_unit: ElectronEnergyUnit | null
  n_bands: number
  n_spins: number // 1 or 2
  // true: points sit at k=i/n with no duplicated endpoint (FRMSF); false/undefined:
  // endpoint-inclusive grid storing both equivalent k=0 and k=1 (BXSF)
  periodic?: boolean
  // Grid shift per axis in grid steps: grid point i sits at (i + grid_shift)/period (period =
  // n, or n − 1 for endpoint-inclusive grids). Unset/0 for Γ-centred meshes (index 0 is Γ),
  // 0.5 for FRMSF lshift=2, ½ − n/2 for lshift=0 meshes that start near −½.
  grid_shift?: Vec3
  // Absolute 0-based index of each band in `energies` (BXSF `BAND: n` → n − 1), so surfaces can
  // be matched to a band structure of the same calculation; array positions when unset (FRMSF
  // and JSON grids that list only some bands without numbering them)
  band_indices?: number[]
  // Named scalar fields on the same grid, [spin][band] like `energies` (FRMSF colour block,
  // λ_nk, Δ_nk, Fermi velocity). Extraction samples them onto every surface vertex; NaN marks
  // grid points without a value, e.g. outside the window a coupling was computed in.
  properties?: Record<string, BandEnergyGrid[][]>
}

// Slice plane normal·k = distance, with the orthonormal Cartesian (u, v) directions that 2D
// slice coordinates (e.g. points_2d) are expressed in
export interface FermiSlicePlane {
  plane_normal: Vec3
  plane_distance: number
  in_plane_basis: [Vec3, Vec3]
}

// 2D Fermi slice data (cross-section through the BZ)
export interface FermiSliceData extends FermiSlicePlane {
  isolines: Isoline[]
  metadata: { n_lines: number; has_properties: boolean }
}

// Single isoline in a Fermi slice
export interface Isoline {
  points: Vec3[] // 3D coordinates of points on the isoline
  points_2d: Vec2[] // 2D coordinates in plane basis
  properties?: number[] // per-point scalar values
  band_index: number
  spin: SpinChannel
  is_closed: boolean // whether the isoline forms a closed loop
}

// Options for Fermi surface extraction
export interface FermiSurfaceOptions {
  mu?: number // chemical potential offset from fermi_energy (default 0)
  interpolation_factor?: number // tricubic upsampling factor (default 1 = none; 0 = auto)
  // fold the surfaces into the Wigner-Seitz zone (see fold_to_wigner_seitz), e.g. to line them
  // up with a band-structure k-path drawn through the zone
  wigner_seitz?: boolean
}

// Options for Fermi slice computation
export interface FermiSliceOptions {
  miller_indices?: Vec3 // plane orientation (default [0,0,1])
  distance?: number // distance from origin along normal (default 0)
  property?: string // per-vertex property the contours carry (default: the first one present)
}

// Event data for file load
export interface FermiFileLoadData extends FileLoadData {
  fermi_data?: FermiSurfaceData
  band_data?: BandGridData
  filename: string
  file_size: number
}

// Event data for errors
export interface FermiErrorData extends FileLoadData {
  error_msg: string
}

// Hover data emitted when user hovers over a Fermi surface
export interface FermiHoverData {
  band_index: number
  spin: SpinChannel
  position_cartesian: Vec3 // k-space coordinates in Å⁻¹
  position_fractional: Vec3 | null // in reciprocal lattice units (null if conversion failed)
  screen_position: Point2D
  surface_color?: string
  property_value?: number // nearest vertex value of the property the surface is coloured by
  property_name?: string // display label of that property
  // Every named property at the nearest vertex (display label → value), NaN without a value
  property_values?: Record<string, number>
  is_tiled?: boolean // true if from symmetry copy
  // Index into lattice_point_group_matrices(k_lattice) (0 = identity; up to 47 for cubic)
  symmetry_index?: number
  n_symmetry_ops?: number // size of the lattice point group used for tiling (48 cubic, 24 hexagonal, …)
}

// A hovered sheet tile (`sheet`, which lights up) or k-path point (a zone hover) and the tooltip
// it shows. `mark` names it, so a TooltipPin tells marks apart.
export type FermiHover = {
  mark: string
  data: FermiHoverData | BZHoverData
  sheet?: { surface: FermiIsosurface; sym_idx: number }
}

export type FermiTooltipProp = TooltipProp<
  { hover_data: FermiHoverData },
  TooltipConfig<FermiHoverData>
>

// Type guard: checks if parsed result is FermiSurfaceData (has pre-computed isosurfaces)
export const is_fermi_surface_data = (
  data: BandGridData | FermiSurfaceData | null,
): data is FermiSurfaceData => data !== null && `isosurfaces` in data
