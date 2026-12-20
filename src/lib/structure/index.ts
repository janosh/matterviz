import { display_idx } from '#lib/labels.ts'
import { element_core } from '#lib/element/core.ts'
import type { ElementSymbol } from '#lib/element/types.ts'
import type { FileLoadData } from '#lib/io/types.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import type { IsosurfaceSettings } from '#lib/isosurface/types.ts'
import type { CameraProjection } from '#lib/settings.ts'
import type { StructureSettings } from './settings.ts'
import type { CifSymmetry } from './parsers/cif-symmetry.ts'
import type { Pbc } from './pbc.ts'
import { numeric_sites } from './site.ts'
import { SHORTCUTS } from '#lib/shortcuts.ts'
import { shortcut_title } from 'svelte-widgets/shortcuts'

export { default as Arrow } from './Arrow.svelte'
export * from './atom-properties.ts'
export { default as AtomLegend } from './AtomLegend.svelte'
export * from './bond-graph.ts'
export * from './bonding.ts'
export { default as Cylinder } from './Cylinder.svelte'
export { default as Lattice } from './Lattice.svelte'
export type * from './lattice-planes.ts'
export { default as LatticePlanes } from './LatticePlanes.svelte'
export * from './camera-fit.ts'
export * from './density.ts'
export {
  structure_host_tool,
  prediction_to_json,
  prediction_from_json,
} from './host-tool.svelte.ts'
export type {
  StructureToolProps,
  StructureToolRun,
  StructureToolOverlay,
  StructureToolGeometry,
  StructureToolVolume,
  StructureToolProvenance,
  StructureToolPrediction,
  StructureToolView,
  StructureToolViewProps,
} from './host-tool.svelte.ts'
export * from './measure.ts'
export {
  lattice_pbc_or_throw,
  neighbor_query,
  visit_neighbor_distances,
  type NeighborList,
  type NeighborQueryOptions,
} from './neighbor-list.ts'
export * from './material.ts'
export { StructureSession, type StructureSessionInputs } from './session.svelte.ts'
export * from './pbc.ts'
export * from './polyhedra.ts'
export * from './export.ts'
// site construction and provenance reads; the columnar site storage behind them stays internal
export {
  get_image_source_idx,
  get_orig_site_idx,
  get_site,
  is_image_site,
  make_site,
  merge_site_properties,
  site_count,
  structure_json_data,
} from './site.ts'
export { default as Structure } from './Structure.svelte'
export { structures_from_binary } from './binary.ts'
export { default as StructureExplorer } from './StructureExplorer.svelte'
export type { StructureSettings, StructureOptions } from './settings.ts'
export { default as StructureGallery } from './StructureGallery.svelte'

// defined here (not in StructureGallery.svelte's module script) so plain-TS
// consumers can import it from '#lib/structure/index.ts' without a .svelte module
// resolution, which type-aware lint can't see named exports of
export type StructureGalleryItem = {
  id: string
  label: string
  subtitle?: string
  structure: AnyStructure
  // Key/value captions for the viewer. Numeric ones are tinted by their rank across the whole
  // collection when the gallery has a property_color_scheme; `_` marks a subscript (`E_hull`).
  properties?: Record<string, number | string>
}
export { default as StructureControls } from './StructureControls.svelte'
export { default as StructureEditToolbar } from './StructureEditToolbar.svelte'
export { default as StructureExportPane } from './StructureExportPane.svelte'
export { default as StructureInfoPane } from './StructureInfoPane.svelte'
export { default as StructureScene } from './StructureScene.svelte'
export { default as StructureViewport } from './StructureViewport.svelte'
export { default as TrajectoryLines } from './TrajectoryLines.svelte'
export type * from './trajectory-lines.ts'
export * from './order-disorder.ts'
export * from './supercell.ts'
export * from './validation.ts'

export type MeasureMode = `distance` | `angle` | `dihedral` | `edit-bonds` | `edit-atoms`
export type BondEditMode = `add` | `delete`
export type StructureDisplayMode = `structure` | `slice` | `split`
// The one floating pane a Structure viewer has open
export type StructurePane = `controls` | `info` | `export` | `flight`

// A multi-view pane's camera, label and rendering overrides. The direction is relative
// to the structure center. Lighting and isosurface settings inherit from the viewer,
// with an explicit layers array replacing its layers for this pane.
export type StructureView = {
  label?: string
  projection?: CameraProjection
  direction?: Vec3
  scene_props?: Partial<
    Pick<
      StructureSettings,
      `depth_cue` | `ambient_occlusion` | `ambient_light` | `directional_light`
    >
  >
  isosurface_settings?: Partial<IsosurfaceSettings>
}

// Ovito-like default 2x2 view set: one perspective + three orthographic axis views.
export const DEFAULT_STRUCTURE_VIEWS: StructureView[] = [
  { label: `Perspective`, projection: `perspective`, direction: [1, 0.3, 0.8] },
  { label: `Front`, projection: `orthographic`, direction: [0, 0, 1] },
  { label: `Top`, projection: `orthographic`, direction: [0, 1, 0] },
  { label: `Right`, projection: `orthographic`, direction: [1, 0, 0] },
]

// oxidation_state is absent for undecorated species (plain `Fe`); 0 is a real charge (`Fe0+`)
export type Species = {
  element: ElementSymbol
  occu: number
  oxidation_state?: number
  isotope?: `D` | `T` // of an `H` species, for its mass and neutron scattering length
}
export type Site = {
  species: Species[]
  abc: Vec3
  xyz: Vec3
  label: string
  properties: Record<string, unknown>
  // Viewer-generated copies. Kept outside imported properties and preserved by cloning.
  provenance?: {
    image_of?: number
    unit_cell_idx?: number
    merged_split?: boolean // cell conversion combined sites whose properties can differ
    completion?: boolean
    // Stamped by image completion: true on displayed copies whose periodic coordination
    // polyhedron it completed, false on the rest (no polyhedron, cut off at the shell's edge,
    // completion images), so truncated copies at the cell faces don't render
    polyhedron_center?: boolean
    // In a bonded fragment unwrap_molecules kept whole: draws no face image copies
    whole_molecule?: boolean
    // The lattice translation unwrap_molecules moved this site by (absent: not moved)
    unwrap_shift?: Vec3
  }
}

export type LatticeParams = Record<`a` | `b` | `c` | `alpha` | `beta` | `gamma`, number>

export type LatticeType = {
  matrix: Matrix3x3
  pbc: Pbc
  volume: number
} & LatticeParams

export type Molecule = {
  sites: Site[]
  charge?: number
  id?: string
  properties?: StructureProperties
}
export type Crystal = Molecule & { lattice: LatticeType }
export type AnyStructure = Crystal | Molecule

export type BondOrder = 1 | 1.5 | 2 | 3 | `aromatic`

export type StructureBond = {
  site_idx_1: number
  site_idx_2: number
  order: BondOrder
  // Integer lattice-vector offset applied to site_idx_2 relative to site_idx_1.
  cell_shift?: Vec3
}

type StructureProperties = Record<string, unknown> & {
  tensor_units?: Record<string, string>
  bonds?: StructureBond[]
  cif_symmetry?: CifSymmetry
}

// Chemistry/topology bond data shared by rendering, analysis, and editing consumers.
export type BondPair = {
  pos_1: Vec3
  pos_2: Vec3
  site_idx_1: number
  site_idx_2: number
  bond_length: number
  bond_order?: BondOrder
  cell_shift?: Vec3
}

export type { PerceivedBond, PerceptionOptions } from '#lib/structure/bond-order-perception.ts'
export {
  compose_perceived_bonds,
  perceive_bond_orders,
} from '#lib/structure/bond-order-perception.ts'

const masses_by_number = new Map(
  Array.from(element_core.values(), ({ number, atomic_mass }) => [number, atomic_mass]),
)

export function get_center_of_mass(structure: AnyStructure): Vec3 | null {
  let [sum_x, sum_y, sum_z, total_weight] = [0, 0, 0, 0]
  const columns = numeric_sites.get(structure)
  if (columns) {
    const { numbers, coordinates, stride } = columns
    for (let idx = 0; idx < numbers.length; idx++) {
      const weight = masses_by_number.get(numbers[idx])
      if (weight === undefined)
        throw new Error(`Invalid atomic number ${numbers[idx]} at site ${display_idx(idx)}`)
      const offset = idx * stride
      sum_x += weight * coordinates[offset]
      sum_y += weight * coordinates[offset + 1]
      sum_z += weight * coordinates[offset + 2]
      total_weight += weight
    }
  } else
    for (const { species, xyz } of structure.sites) {
      // a disordered site contributes every species, weighted by its occupancy
      for (const { element, occu } of species) {
        const weight = (element_core.get(element)?.atomic_mass ?? 1) * occu
        sum_x += weight * xyz[0]
        sum_y += weight * xyz[1]
        sum_z += weight * xyz[2]
        total_weight += weight
      }
    }
  // no sites, or only empty / zero-occupancy species: there is no center of mass
  if (!(total_weight > 0)) return null
  return [sum_x / total_weight, sum_y / total_weight, sum_z / total_weight]
}

export * from './vectors.ts'
export {
  tensor_from_pas,
  tensor_parameters,
  site_tensor_axes,
  site_tensor_keys,
  tensor_settings_history,
  type TensorSettingsHistory,
  select_tensor,
  tensor_title,
  default_tensor_convention,
  TENSOR_CONVENTIONS,
  TENSOR_QUANTITIES,
  type PrincipalAxes,
  type TensorConvention,
  type TensorQuantity,
  type TensorLayer,
  TENSOR_SHELL_OPACITY,
  type SiteTensorSettings,
} from './site-tensors.ts'
export {
  tensor_units,
  quadrupolar_coupling_mhz,
  type EfgUnit,
  type QuadrupoleMoments,
} from './tensor-units.ts'
export { default as TensorColors } from './TensorColors.svelte'
export { default as TensorOptions } from './TensorOptions.svelte'

export const RESET_VIEW_TITLE = `${shortcut_title(SHORTCUTS.reset_camera, `Reset view`)} or double-click`

// Payload of Structure's file, fullscreen and camera callbacks; each emitter fills what it knows
export interface StructureHandlerData extends FileLoadData {
  structure?: AnyStructure
  file_size?: number
  total_atoms?: number
  error_msg?: string
  fullscreen?: boolean
  camera_position?: Vec3
  camera_target?: Vec3
  camera_zoom?: number
  camera_has_moved?: boolean
}
