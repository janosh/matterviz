// MatterViz settings schema - single source of truth for all MatterViz settings
// Used by both main package and VSCode extension

import { is_plain_object, plain_copy } from 'svelte-widgets/utils'
import type { ColorSchemeName } from '#lib/constants.ts'
import { BZ_ORDERS, type BZOrder } from '#lib/brillouin/types.ts'
import {
  DEFAULT_FPS_RANGE,
  DEFAULT_SURFACE_FINISH,
  ELEMENT_COLOR_SCHEME_NAMES,
  FERMI_COLOR_PROPERTY,
  FPS_STEP,
  INDEX_ABOVE_BYTES,
  POLYHEDRA_DEFAULTS,
} from '#lib/constants.ts'
import type { HullFaceColorMode } from '#lib/convex-hull/types.ts'
import type { ElementSymbol } from '#lib/element/types.ts'
import { capitalize, symbol_names } from '#lib/labels.ts'
import type { Vec2, Vec3 } from '#lib/math.ts'
import type { GizmoOptions } from '#lib/scene/gizmo.ts'
import type { PolyhedraNeighborMode } from '#lib/structure/polyhedra.ts'
import type { ImageAtomCompletion } from '#lib/structure/pbc.ts'
import type { LegendVisibilityMode } from '#lib/plot/core/utils/series-visibility.ts'
import type { ColorScale } from '#lib/plot/core/types.ts'
import { JSON_KINDS } from '#lib/utils.ts'
import { is_color_scale } from '#lib/colors/scale-names.ts'

// Constraints on a number setting, or on each item of an array setting (`items`)
type NumberBounds = { minimum?: number; maximum?: number; multipleOf?: number }
// One leaf of the settings schema, synced into the VS Code extension's contributed
// configuration. A leaf whose `value` is a plain object is a free-form map (JSON-schema
// `object`); `additionalProperties` names its value type (string unless set).
export interface SettingType<T = unknown> extends NumberBounds {
  value: T
  description: string
  enum?: Readonly<Record<Extract<T, string>, string>>
  minItems?: number
  maxItems?: number
  items?: NumberBounds
  additionalProperties?: { type: `string` | `number` | `boolean` | `object` }
  // A value shape richer than the default's: a color scale is a scheme name or a config object
  kind?: `color_scale`
}

// The option labels of an enum setting, for controls that render their <select> from the schema
export function enum_labels(setting: SettingType): Readonly<Record<string, string>> {
  if (!setting.enum) throw new Error(`Setting "${setting.description}" has no enum`)
  return setting.enum
}

export const SHOW_BONDS_OPTIONS = [`never`, `always`, `crystals`, `molecules`] as const
export type ShowBonds = (typeof SHOW_BONDS_OPTIONS)[number]
// Enum labels that are just the capitalized option (`never` -> `Never`)
const capitalized_enum = <const Value extends string>(
  values: readonly Value[],
): Readonly<Record<Value, string>> =>
  Object.fromEntries(values.map((value) => [value, capitalize(value)])) as Record<
    Value,
    string
  >
// Shared enum labels for never|always|crystals|molecules settings (bonds, polyhedra)
const SHOW_BONDS_ENUM = capitalized_enum(SHOW_BONDS_OPTIONS)
const self_labeled_enum = <Value extends string>(
  values: readonly Value[],
): Readonly<Record<Value, Value>> =>
  Object.fromEntries(values.map((value) => [value, value])) as Record<Value, Value>

// Shared enum labels for the tri-state legend settings. 'auto' defers to the shared
// resolve_legend_visibility rule so single-entry plots don't grow a pointless legend.
const LEGEND_VISIBILITY_ENUM: Readonly<Record<LegendVisibilityMode, string>> =
  capitalized_enum([`auto`, `always`, `never`])
const legend_visibility_setting = (plot: string): SettingType<LegendVisibilityMode> => ({
  value: `auto`,
  description: `Legend visibility in ${plot} plots. 'auto' shows one only when the plot renders more than one legend entry`,
  enum: LEGEND_VISIBILITY_ENUM,
})

export type CameraProjection = `perspective` | `orthographic`
const camera_projection_setting = (
  value: CameraProjection,
  description: string,
): SettingType<CameraProjection> => ({
  value,
  description,
  enum: { perspective: `Perspective`, orthographic: `Orthographic` },
})
// A number setting confined to [minimum, maximum]
const bounded_setting = (
  value: number,
  description: string,
  minimum: number,
  maximum: number,
): SettingType<number> => ({ value, description, minimum, maximum })
const opacity_setting = (value: number, description: string): SettingType<number> =>
  bounded_setting(value, description, 0, 1)
const foreground_setting = (description: string): SettingType<string> => ({
  value: `var(--text-color, currentColor)`,
  description,
})

export type SurfaceFinish = 'satin' | 'translucent_shell' | 'chalk' | 'unlit'

const VECTOR_COLOR_MODES = [
  `auto`,
  `element`,
  `spin_direction`,
  `magnitude`,
  `uniform`,
] as const
export type VectorColorMode = (typeof VECTOR_COLOR_MODES)[number]

export type VectorScaleMode = `auto` | `frame`

// Per-key overrides for site vector layers (force, magmom, spin, etc.).
// Omitted fields retain automatic visibility, color, and scale.
export type VectorLayerConfig = {
  visible?: boolean
  color?: string | null // null = auto from palette
  scale?: number | null // null = use global scale only (multiplier of 1.0)
}

export const ATOM_COLOR_MODE_OPTIONS = [
  `element`,
  `coordination`,
  `wyckoff`,
  `selective_dynamics`,
  `property`,
  `custom`,
] as const
export type AtomColorMode = (typeof ATOM_COLOR_MODE_OPTIONS)[number]

type SettingDefinition = Omit<SettingType, `enum`> & {
  enum?: Readonly<Record<string, string>>
}
type SettingsDefinition = {
  [key: string]: SettingDefinition | SettingsDefinition
}
type DefinedSettingValue<Definition> = Definition extends {
  enum: Readonly<Record<infer Value extends string, string>>
}
  ? Value
  : Definition extends { value: infer Value }
    ? Value extends number
      ? number extends Value
        ? number
        : Value // a literal union such as BZOrder
      : Value extends boolean
        ? boolean
        : Value
    : never
type NormalizeSettings<Definition> = {
  [Key in keyof Definition]: Definition[Key] extends SettingDefinition
    ? SettingType<DefinedSettingValue<Definition[Key]>>
    : NormalizeSettings<Definition[Key]>
}
const define_settings = <Definition extends SettingsDefinition>(definition: Definition) =>
  definition as unknown as NormalizeSettings<Definition>
const typed_setting = <Value>(definition: SettingType<Value>): SettingType<Value> => definition
const color_scale_setting = (target: string) =>
  typed_setting<ColorScale>({
    value: `interpolateViridis`,
    description: `Color scale for ${target}: a d3 scheme name (e.g. interpolatePlasma) or a { type, scheme, value_range, palette_range } config`,
    kind: `color_scale`,
  })

// Settings shared by the sunburst + treemap sections below so the two charts'
// options can't drift; `node` names the chart's visual unit (arc/cell) and
// `levels` its depth unit (rings/levels) in descriptions.
const hierarchy_chart_settings = (
  node: `arc` | `cell`,
  levels: `rings` | `levels`,
  zoom_desc: string,
) => ({
  value_mode: {
    value: `leaf-sum` as const,
    description: `How node values are interpreted (plotly branchvalues semantics): leaf-sum ignores parent values, total treats every value as authoritative, remainder adds a node's own value on top of its children`,
    enum: { 'leaf-sum': `Leaf sum`, total: `Total`, remainder: `Remainder` },
  },
  max_depth: {
    value: 0,
    description: `Number of ${levels} shown below the current zoom root (0 = all)`,
    minimum: 0,
    maximum: 10,
  },
  min_fraction: {
    value: 0,
    description: `Group sibling ${node}s smaller than this fraction of the current view's total into one 'Other' ${
      node === `arc` ? `slice` : `cell`
    } per parent (0 = off). Zooming into a parent re-measures its children against it, dissolving the group`,
    minimum: 0,
    maximum: 0.2,
  },
  max_children: {
    value: 0,
    description: `Keep at most this many children per parent, largest first, grouping the rest (0 = unlimited). Unlike min_fraction it guarantees a populated ${levels.slice(
      0,
      -1,
    )} however the values are spread`,
    minimum: 0,
    maximum: 20,
    multipleOf: 1,
  },
  show_labels: {
    value: true,
    description: `Show labels on ${node}s large enough to fit them`,
  },
  label_text: {
    value: `label` as const,
    description: `What ${node} labels display (percent is of the root total, parent-percent of the parent node)`,
    enum: {
      label: `Label`,
      value: `Value`,
      percent: `Percent`,
      'label+value': `Label + value`,
      'label+percent': `Label + percent`,
      'label+value+percent': `Label + value + percent`,
      'label+parent-percent': `Label + % of parent`,
    },
  },
  zoom_on_click: { value: true, description: zoom_desc },
  show_breadcrumbs: {
    value: true,
    description: `Show a clickable ${
      node === `arc` ? `trail` : `pathbar`
    } of ancestors when zoomed into a subtree`,
  },
})

// Settings shared by the binary/ternary/quaternary convex hull sections below so
// the three systems' options can't drift; only camera/threshold values differ.
const convex_hull_settings = (
  system: `binary` | `ternary` | `quaternary`,
  values: {
    camera_zoom: number
    camera_zoom_max: number
    max_hull_dist_show_phases: number
  },
) => {
  const dim = { binary: `2D`, ternary: `3D`, quaternary: `4D` }[system]
  const hull = `${dim} convex hull`
  return {
    camera_zoom: {
      value: values.camera_zoom,
      description: `Initial camera zoom for ${system} (${dim}) convex hull`,
      minimum: 0.1,
      maximum: values.camera_zoom_max,
    },
    color_mode: {
      value: `energy` as const,
      description: `Color mode for ${hull} points`,
      enum: { stability: `Stability`, energy: `Energy above hull` },
    },
    color_scale: color_scale_setting(`${hull} energy mode`),
    show_stable: { value: true, description: `Show stable phases in ${hull}` },
    show_unstable: { value: true, description: `Show unstable phases in ${hull}` },
    show_stable_labels: {
      value: true,
      description: `Show labels for stable phases in ${hull}`,
    },
    show_unstable_labels: {
      value: false,
      description: `Show labels for unstable phases in ${hull}`,
    },
    max_hull_dist_show_phases: {
      value: values.max_hull_dist_show_phases,
      description: `Max eV/atom above hull for showing unstable entries in ${hull}`,
      minimum: 0,
      maximum: 2,
    },
    max_hull_dist_show_labels: {
      value: 0.1,
      description: `Max eV/atom above hull for labeling unstable entries in ${hull}`,
      minimum: 0,
      maximum: 2,
    },
    fullscreen: { value: false, description: `Start in fullscreen for ${hull}` },
    info_pane_open: { value: false, description: `Info pane open by default for ${hull}` },
    legend_pane_open: { value: false, description: `Legend pane open by default for ${hull}` },
  }
}

// Hull-face settings shared by the 3D-capable hulls (ternary + quaternary)
const hull_face_settings = (
  dim: `3D` | `4D`,
  values: { opacity: number; color_mode: HullFaceColorMode },
) => ({
  show_hull_faces: { value: true, description: `Show hull faces in ${dim} convex hull` },
  hull_face_color: {
    value: `#4caf50`,
    description: `Color for hull faces in ${dim} convex hull`,
  },
  hull_face_opacity: opacity_setting(
    values.opacity,
    `Opacity for hull faces in ${dim} convex hull (0-1)`,
  ),
  hull_face_color_mode: {
    value: values.color_mode,
    description: `Coloring mode for hull faces: uniform (single color), formation_energy (by formation energy), dominant_element (by element), or facet_index (categorical)`,
    enum: {
      uniform: `Uniform`,
      formation_energy: `Formation energy`,
      dominant_element: `Dominant element`,
      facet_index: `Facet index`,
    },
  },
})

// Complete settings configuration with values, descriptions, and constraints
export const SETTINGS_CONFIG = define_settings({
  // General display settings
  color_scheme: typed_setting<ColorSchemeName>({
    value: `Vesta`,
    description: `Color scheme for atoms and bonds`,
    enum: self_labeled_enum(ELEMENT_COLOR_SCHEME_NAMES),
  }),
  background_color: { value: `#000000`, description: `Background color of the 3D viewport` },
  // 0.1, not 0: embedded viewers spread DEFAULTS, and 0 renders their background transparent
  background_opacity: opacity_setting(
    0.1,
    `Opacity of the background (0.0 = transparent, 1.0 = opaque)`,
  ),

  // Symmetry Analysis
  symmetry: {
    symprec: {
      value: 1e-4,
      description: `Symmetry precision tolerance for spacegroup detection`,
      minimum: 1e-8,
      maximum: 1,
    },
    algo: {
      value: `Moyo` as const,
      description: `Algorithm for symmetry analysis`,
      enum: { Moyo: `Moyo`, Spglib: `Spglib` },
    },
  },

  // Structure viewer settings
  structure: {
    // Atoms & Bonds
    atom_radius: {
      value: 0.7,
      description: `Radius multiplier for atoms (0.7 = standard atomic radii)`,
      minimum: 0.1,
      maximum: 3.0,
    },
    same_size_atoms: {
      value: false,
      description: `Render all atoms with the same size regardless of element`,
    },
    show_thermal_ellipsoids: {
      value: false,
      description: `Draw atoms with anisotropic displacement parameters (CIF _atom_site_aniso_*) as thermal ellipsoids at true size instead of spheres`,
    },
    ellipsoid_probability: {
      value: 0.5,
      description: `Probability that the atom lies inside its thermal ellipsoid (ORTEP convention, 0.5 = 50%)`,
      minimum: 0.05,
      maximum: 0.99,
    },
    show_atoms: { value: true, description: `Display atoms in the structure` },
    show_image_atoms: {
      value: true,
      description: `Show atoms on the edge of the cell that are not part of the primitive basis`,
    },
    keep_molecules_whole: {
      value: false,
      description: `Reassemble molecules torn across cell faces by per-atom wrapping (bonded fragments drawn whole, centroid in the cell); periodic networks stay wrapped`,
    },
    image_atom_completion: {
      value: `polyhedra`,
      description: `Which atoms beyond the cell faces to draw: the corners of polyhedra crossing a face, those plus every bond partner of atoms on the faces, or none`,
      enum: {
        polyhedra: `Polyhedron corners`,
        boundary: `+ bonds of face atoms`,
        none: `None`,
      } satisfies Record<ImageAtomCompletion, string>,
    },
    sphere_segments: {
      value: 20,
      description: `Maximum sphere detail; large scenes use less detail for distant atoms`,
      minimum: 8,
      maximum: 64,
    },
    bond_thickness: {
      value: 0.09,
      description: `Thickness of bonds relative to atom radius`,
      minimum: 0.01,
      maximum: 0.5,
    },
    auto_bond_order: {
      value: false,
      description: `Automatically perceive double/triple/aromatic bonds from geometry (main-group/organic; metals fall back to single)`,
    },
    aromatic_display: {
      value: `aromatic`,
      description: `How to render perceived aromatic rings`,
      enum: { aromatic: `Aromatic (1.5)`, kekule: `Kekulé (alternating)` },
    },
    show_bonds: {
      value: `always`,
      description: `When to display bonds between atoms`,
      enum: SHOW_BONDS_ENUM,
    },
    bond_color: {
      value: `#666666`,
      description: `Custom bond color (used when bond coloring is Custom, for bonds without an order when it is By order, and for atoms without an element color)`,
    },
    bond_color_mode: {
      value: `gradient`,
      description: `Color bonds by blending their two atoms' colors from end to end, by splitting them into two halves at the middle, all in a single custom color, by their length, or by their bond order`,
      enum: {
        gradient: `Gradient`,
        split: `Split`,
        custom: `Custom`,
        length: `By length`,
        order: `By order`,
      },
    },
    bond_color_scale: color_scale_setting(`coloring bonds by length`),
    bonding_strategy: {
      value: `electroneg_ratio`,
      description: `Method for determining bonds between atoms`,
      enum: {
        electroneg_ratio: `Electronegativity Ratio`,
        pair_cutoffs: `Pair Cutoffs`,
        explicit_only: `Explicit Bonds Only`,
      },
    },
    show_polyhedra: {
      value: `crystals`,
      description: `When to render coordination polyhedra around cation-like centers`,
      enum: SHOW_BONDS_ENUM,
    },
    polyhedra_neighbor_mode: {
      value: POLYHEDRA_DEFAULTS.neighbor_mode,
      description: `Use more electronegative anion neighbors or every bonded neighbor as polyhedron vertices`,
      enum: {
        anion: `Anion neighbors`,
        bonded: `All bonded neighbors`,
      } satisfies Record<PolyhedraNeighborMode, string>,
    },
    polyhedra_opacity: opacity_setting(0.15, `Opacity of coordination polyhedra faces`),
    polyhedra_show_edges: {
      value: true,
      description: `Draw outlines along coordination polyhedra edges`,
    },
    polyhedra_color_mode: {
      value: `vertex`,
      description: `Color polyhedra by the atoms at their corners, the center atom, or a single custom color`,
      enum: { vertex: `Vertex Atoms`, center: `Center Atom`, custom: `Custom` },
    },
    polyhedra_color: {
      value: `#4a90d9`,
      description: `Custom polyhedra color (used when color mode is Custom)`,
    },
    polyhedra_hide_center_atoms: {
      value: false,
      description: `Hide the central atom of each rendered polyhedron`,
    },
    // minimum 4: hulls of <4 points are degenerate and render nothing
    polyhedra_min_neighbors: bounded_setting(
      POLYHEDRA_DEFAULTS.min_neighbors,
      `Minimum number of bonded neighbors (coordination number) to form a polyhedron`,
      4,
      12,
    ),
    polyhedra_max_neighbors: bounded_setting(
      POLYHEDRA_DEFAULTS.max_neighbors,
      `Maximum number of bonded neighbors for a polyhedron (skips e.g. CN-12 cuboctahedra around large A-site cations)`,
      4,
      16,
    ),
    polyhedra_excluded_elements: {
      value: [] as readonly string[],
      description: `Elements excluded from acting as polyhedra centers`,
    },
    polyhedra_included_elements: {
      value: [] as readonly string[],
      description: `Elements always allowed as polyhedra centers (overrides automatic hiding of spectator cations like alkali metals and the max neighbors cap)`,
    },
    atom_color_mode: {
      value: `element`,
      description: `Property to use for atom coloring`,
      enum: {
        element: `Element`,
        coordination: `Coordination Number`,
        wyckoff: `Wyckoff Position`,
        selective_dynamics: `Selective Dynamics`,
        property: `Site Property`,
      } as Readonly<Record<AtomColorMode, string>>,
    },
    atom_color_scale: color_scale_setting(`property-based atom coloring`),
    atom_color_scale_type: {
      value: `continuous`,
      description: `Color scale type for property-based coloring`,
      enum: { continuous: `Continuous Gradient`, categorical: `Discrete Categories` },
    },

    // Camera & Controls
    gizmo: typed_setting<boolean | GizmoOptions>({
      value: true,
      description: `Show orientation gizmo in the corner of structure viewer`,
    }),
    camera_projection: camera_projection_setting(`orthographic`, `Camera projection type`),
    initial_zoom: {
      value: 50,
      description: `Relative orthographic zoom scale (50 = fit the structure as seen from the initial view to the viewport; ignored for perspective)`,
      minimum: 0.1,
      maximum: 200,
    },
    fov: bounded_setting(10, `Field of view in degrees for perspective projection`, 5, 150),
    rotation_damping: {
      // Larger factors settle sooner, not slower: the queued rotation decays by (1 - factor)
      // per frame, so 0.1 keeps drifting for ~0.7 s after release (a fast flick lands another
      // 30°+ past where the pointer stopped) while 0.2 is done in ~0.35 s.
      value: 0.2,
      description: `Camera rotation damping factor (0 disables damping; higher values stop rotation sooner)`,
      minimum: 0,
      maximum: 0.3,
    },
    rotate_speed: {
      // Rotation is 360° * drag_px * rotate_speed / canvas_height_px, so 1.0 spins a full turn
      // per canvas height (0.72 °/px at the default 500 px) — small enough that trackpad jitter
      // swings the view. 0.6 makes a 15° nudge a deliberate ~35 px drag.
      value: 0.6,
      description: `Mouse rotation sensitivity (set to 0 to disable rotation)`,
      minimum: 0,
      maximum: 2.0,
    },
    zoom_speed: bounded_setting(0.5, `Mouse wheel zoom sensitivity`, 0.1, 0.8),
    pan_speed: {
      value: 0.5,
      description: `Mouse pan sensitivity (set to 0 to disable panning)`,
      minimum: 0,
      maximum: 2.0,
    },
    zoom_to_cursor: {
      // off by default: cursor zoom shifts the orbit target toward the pointer and zooming
      // back out does not undo it, so a few wheel flicks walk the structure into a corner
      value: false,
      description: `Zoom toward the cursor instead of the scene center (the view drifts off-center as you zoom)`,
    },
    // Pixels/Å; generous bounds accommodate molecules and large supercells. Auto-fit remains
    // reachable even outside these limits (get_orthographic_zoom_bounds).
    max_zoom: typed_setting<number | undefined>({
      value: 20_000,
      description: `Zoom-in limit in pixels per Angstrom (both projections: the perspective camera stops at the orbit distance that magnifies this much)`,
    }),
    min_zoom: typed_setting<number | undefined>({
      value: 0.1,
      description: `Zoom-out limit in pixels per Angstrom (both projections: the perspective camera stops at the orbit distance that magnifies this little)`,
    }),
    auto_rotate: {
      // Off by default: a permanently spinning scene is hard to read, keeps the render loop
      // running every frame (no on-demand rendering, so it costs battery on every embed),
      // and fights the user the moment they orbit.
      value: 0,
      description: `Automatic rotation speed (0 = disabled, positive = clockwise)`,
      minimum: 0,
      maximum: 2,
    },
    rotation: {
      value: [0, 0, 0] satisfies Vec3,
      description: `Manual rotation around X, Y, Z axes, displayed in degrees [0, 360] but normalized as radians to [-π, π] for each of [x, y, z]. Combines additively with auto-rotation when both are active.`,
      minItems: 3,
      maxItems: 3,
    },

    // Labels & Lighting
    show_site_labels: { value: false, description: `Show element labels on atoms` },
    show_site_indices: { value: false, description: `Show site index numbers on atoms` },
    site_label_size: bounded_setting(1, `Font size for atom labels`, 0.5, 2),
    site_label_color: {
      value: ``,
      description: `Text color for atom labels (empty follows the theme's text color)`,
    },
    site_label_bg_color: {
      value: `transparent`,
      description: `Background color for atom labels`,
    },
    site_label_padding: bounded_setting(2, `Padding around atom labels in pixels`, 0, 10),
    site_label_offset: {
      value: [0, 0.5, 0] satisfies Vec3,
      description: `3D offset for atom labels [x, y, z]`,
      minItems: 3,
      maxItems: 3,
    },
    ambient_light: {
      value: 1.5,
      description: `Ambient light intensity (0 = dark, higher = brighter)`,
      minimum: 0,
      maximum: 4,
    },
    directional_light: {
      value: 2.2,
      description: `Directional light intensity (0 = no shadows, higher = stronger shadows)`,
      minimum: 0,
      maximum: 4,
    },
    depth_cue: bounded_setting(
      0,
      `Depth cueing: fade distant parts of the structure toward the background (0 = off, 1 = farthest point fully faded)`,
      0,
      1,
    ),
    ambient_occlusion: {
      value: false,
      description: `Screen-space ambient occlusion: darken creases and crowded regions (a post pass, costs GPU time)`,
    },

    // Site Vectors (force, magmom, spin) & Lattice
    vector_configs: typed_setting<Record<string, VectorLayerConfig>>({
      value: {},
      description: `Per-key configuration for site vector layers. Keys map to site property names (e.g. force, magmom, force_DFT). Auto-populated when a structure with vector data loads.`,
      additionalProperties: { type: `object` },
    }),
    vector_scale: bounded_setting(0.75, `Scale factor for site vector arrows`, 0.001, 10.0),
    vector_scale_mode: typed_setting<VectorScaleMode>({
      value: `auto`,
      description: `Reference magnitude for site vector arrow lengths and magnitude colors in trajectories and reaction paths. auto = each vector key's largest magnitude across all frames (once a trajectory file is scanned; HDF5 files sample frames), so arrows shrink as forces converge; shown vector keys share one reference, the largest of their run maxima and the frame's own magnitudes. frame = each frame's own largest magnitude, e.g. to see the residual forces of a converged frame. No effect on a single structure.`,
      enum: { auto: `All frames`, frame: `Each frame` },
    }),
    vector_color: {
      value: `#ff0000`,
      description: `Color for site vector arrows (used in uniform mode and as fallback)`,
    },
    vector_color_mode: typed_setting<VectorColorMode>({
      value: `auto`,
      description: `How to color arrows. auto = element for force, spin-direction for magmom/spin. element = majority species color. spin_direction = red/blue by z-component. magnitude = continuous color scale by vector length. uniform = single color (vector_color).`,
      enum: {
        auto: `auto`,
        element: `element`,
        spin_direction: `spin direction`,
        magnitude: `magnitude`,
        uniform: `uniform`,
      },
    }),
    vector_color_scale: color_scale_setting(`vector magnitude coloring`),
    vector_normalize: {
      value: false,
      description: `Show all arrows at the same length (direction only). Useful for spin/magmom visualization where orientation matters but magnitude does not.`,
    },
    vector_uniform_thickness: {
      value: true,
      description: `Use the same shaft and head size for all arrows regardless of length. Negative radii are scaled by characteristic atom spacing.`,
    },
    vector_origin_gap: {
      value: 0,
      description: `Fraction of visual atom radius to offset each arrow origin when multiple vectors are shown per site. 0 = all from atom center, 0.5 = halfway to surface.`,
      minimum: 0,
      maximum: 0.5,
    },
    vector_shaft_radius: {
      value: -0.01,
      description: `Radius of vector shaft (negative = relative to length or atom spacing with uniform thickness, positive = absolute)`,
      minimum: -0.1,
      maximum: 0.1,
    },
    vector_arrow_head_radius: {
      value: -0.04,
      description: `Radius of vector arrow head (negative = relative to length or atom spacing with uniform thickness, positive = absolute)`,
      minimum: -0.2,
      maximum: 0.2,
    },
    vector_arrow_head_length: {
      value: -0.1,
      description: `Length of vector arrow head (negative = relative to length or atom spacing with uniform thickness, positive = absolute). Heads are capped at half the arrow's length, keeping their proportions.`,
      minimum: -0.5,
      maximum: 0.5,
    },
    show_displacement_arrows: {
      value: true,
      description: `Draw an arrow per atom from its position in the reference structure to its current one (only when a reference structure is supplied)`,
    },
    displacement_arrow_scale: {
      value: 1,
      description: `Length multiplier for displacement arrows. Arrows are auto-scaled first so the largest displacement spans ~0.9x the characteristic atom spacing (true magnitudes are reported as RMSD/max), since real relaxations are smaller than an atomic radius and would otherwise hide inside their atoms`,
      minimum: 0.1,
      maximum: 20,
    },
    displacement_arrow_color: {
      value: `#ff7f0e`,
      description: `Color of displacement arrows`,
    },
    show_trajectory_lines: {
      value: false,
      description: `Draw the path each atom traces over the whole trajectory as a polyline (requires a trajectory, not a single structure)`,
    },
    trajectory_line_trail_frames: {
      value: 0,
      description: `Length of the trail behind the current frame, in collected frames. 0 draws the whole run; a finite window leaves a comet tail during playback`,
      minimum: 0,
      maximum: 10000,
      multipleOf: 1,
    },
    trajectory_line_frame_stride: {
      value: 1,
      description: `Draw every Nth collected frame of the trail. Raise it so a 100k-frame run does not allocate 100k vertices per atom`,
      minimum: 1,
      maximum: 1000,
      multipleOf: 1,
    },
    trajectory_line_color_mode: {
      value: `element`,
      description: `Color trails by their atom's element (matching the spheres) or by time along the path`,
      enum: { element: `Element`, time: `Time` },
    },
    trajectory_line_wrap_mode: {
      value: `unwrap`,
      description: `Unwrap paths across periodic boundaries (real diffusion paths, may leave the cell) or keep them wrapped and break the line where an atom crosses a cell face`,
      enum: { unwrap: `Unwrap (continuous)`, break: `Break at cell crossings` },
    },
    show_cell_vectors: {
      value: true,
      description: `Display cell vectors. When omitted, show them only for input cells with at most 100 atoms`,
    },
    cell_edge_opacity: opacity_setting(0.3, `Opacity of cell edge lines`),
    cell_surface_opacity: opacity_setting(0.1, `Opacity of cell surfaces`),
    cell_edge_color: { value: `#808080`, description: `Color of cell edges` },
    cell_surface_color: { value: `#e0e0e0`, description: `Color of cell surfaces` },
    cell_edge_width: bounded_setting(1.5, `Width of cell edge lines`, 0.5, 5.0),
  },

  // Isosurface (volumetric data) settings
  isosurface: {
    surface_finish: typed_setting<SurfaceFinish>({
      value: DEFAULT_SURFACE_FINISH,
      description: `Isosurface material. satin: lit, saturated surfaces whose translucent layers take the translucent_shell look so overlapping lobes stay distinct and atoms inside readable; colormapped surfaces shade only toward their silhouette so colors match the legend. translucent_shell: glossy shells with darkened rims, whose faces fade toward the viewer. chalk: matte diffuse. unlit: flat colors.`,
      enum: {
        satin: `Satin`,
        translucent_shell: `Translucent shell`,
        chalk: `Chalk`,
        unlit: `Unlit`,
      },
    }),
  },

  // Brillouin zone viewer settings
  brillouin: {
    bz_order: typed_setting<BZOrder>({
      value: 1,
      description: `Brillouin zone order to render (1 = first BZ)`,
      minimum: BZ_ORDERS[0],
      maximum: BZ_ORDERS.at(-1),
      multipleOf: 1,
    }),
    surface_color: { value: `#4488ff`, description: `Brillouin zone face color` },
    surface_opacity: opacity_setting(0.3, `Opacity of Brillouin zone faces`),
    edge_color: { value: `#000000`, description: `Brillouin zone edge color` },
    edge_width: {
      value: 0.002,
      description: `Width of Brillouin zone edges (fraction of the zone half-size, ½·mean |b|)`,
      minimum: 0,
      maximum: 0.05,
    },
    show_vectors: { value: true, description: `Display reciprocal lattice vectors` },
    vector_scale: {
      value: 1.0,
      description: `Length multiplier for reciprocal lattice vectors`,
      minimum: 0.1,
      maximum: 5,
    },
    camera_projection: camera_projection_setting(
      `perspective`,
      `Camera projection mode for the Brillouin zone scene`,
    ),
    // Irreducible BZ
    show_ibz: { value: false, description: `Display the irreducible Brillouin zone` },
    ibz_color: { value: `#ff8844`, description: `Irreducible Brillouin zone face color` },
    ibz_opacity: opacity_setting(0.5, `Opacity of irreducible Brillouin zone faces`),
  },

  // Fermi surface viewer settings
  fermi: {
    mu: {
      value: 0,
      description: `Chemical potential offset from the Fermi level, in the band grid's energy unit`,
    },
    color_property: {
      value: FERMI_COLOR_PROPERTY,
      description: `Quantity mapped onto the Fermi surface color scale when the data has no per-state properties (with them, the first property colors the surface unless one is chosen)`,
      enum: { band: `Band`, spin: `Spin`, property: `Property` },
    },
    color_scale: color_scale_setting(`the Fermi surface`),
    representation: {
      value: `solid`,
      description: `How to render the Fermi surface`,
      enum: { solid: `Solid`, wireframe: `Wireframe`, transparent: `Transparent` },
    },
    surface_opacity: opacity_setting(0.8, `Opacity of the Fermi surface`),
    show_bz: { value: true, description: `Display the Brillouin zone around the surface` },
    bz_opacity: opacity_setting(0.1, `Opacity of the Brillouin zone faces`),
    show_vectors: { value: true, description: `Display reciprocal lattice vectors` },
    tile_bz: {
      value: false,
      description: `Tile an irreducible surface across the full Brillouin zone`,
    },
    // Clipping plane
    clip_enabled: {
      value: false,
      description: `Cut the surface with a plane to reveal its interior`,
    },
    clip_axis: {
      value: `z` as const,
      description: `Axis the clipping plane is normal to`,
      enum: { x: `X`, y: `Y`, z: `Z` },
    },
    clip_position: {
      value: 0,
      description: `Clipping plane offset along its axis (fraction of the zone extent)`,
      minimum: -1,
      maximum: 1,
    },
    clip_flip: { value: false, description: `Keep the other side of the clipping plane` },
    interpolation_factor: {
      value: 0,
      description: `Band-grid upsampling factor (higher = smoother surface, slower; 0 = auto: refine coarse k-meshes to ~48 points per axis)`,
      minimum: 0,
      maximum: 5,
    },
    camera_projection: camera_projection_setting(
      `perspective`,
      `Camera projection mode for the Fermi surface scene`,
    ),
  },

  // Trajectory viewer settings
  trajectory: {
    // Core trajectory settings
    auto_play: {
      value: false,
      description: `Automatically start playing trajectory when opened`,
    },
    fps: {
      value: 10,
      description: `Playback FPS in 0.1 increments (0 pauses)`,
      minimum: DEFAULT_FPS_RANGE[0],
      maximum: DEFAULT_FPS_RANGE[1],
      multipleOf: FPS_STEP,
    },
    fps_range: typed_setting<Readonly<Vec2>>({
      value: DEFAULT_FPS_RANGE,
      description: `Allowed range for playback speed [min, max], where 0 means paused`,
      minItems: 2,
      maxItems: 2,
      items: {
        minimum: DEFAULT_FPS_RANGE[0],
        maximum: DEFAULT_FPS_RANGE[1],
        multipleOf: FPS_STEP,
      },
    }),
    display_mode: {
      value: `auto` as const,
      description: `Visible trajectory panes, independent of plot type`,
      enum: {
        auto: `Automatic (hide visually flat plots)`,
        'structure+plot': `Structure + Plot`,
        structure: `Structure`,
        plot: `Plot`,
      },
    },
    plot_type: {
      value: `time-series` as const,
      description: `Trajectory scalar plot type`,
      enum: { 'time-series': `Time series`, distribution: `Distribution` },
    },
    show_controls: { value: true, description: `Show playback controls` },
    step_labels: bounded_setting(5, `Number of frame labels to display`, 0, 20),
    pane_layout: {
      value: `auto` as const,
      description: `Whether the trajectory viewer's structure and plot sit side by side (horizontal) or stacked (vertical), auto going by its size`,
      enum: { auto: `Auto`, horizontal: `Horizontal`, vertical: `Vertical` },
    },

    // File handling and loading
    allow_file_drop: { value: true, description: `Allow drag-and-drop of trajectory files` },
    index_above_bytes: {
      value: INDEX_ABOVE_BYTES,
      description: `Trajectory files (XYZ, EXTXYZ, LAMMPS dump, XDATCAR) larger than this many bytes are parsed in a Web Worker and decoded frame by frame on demand instead of all at once (ASE .traj always is)`,
      minimum: 1000000,
      maximum: 2000000000,
    },
    // Keys are the integer atom types of a LAMMPS dump (JSON object keys are strings);
    // AtomTypeMapping indexes them by number, which resolves to the same properties
    atom_type_mapping: typed_setting<Readonly<Record<string, ElementSymbol>>>({
      value: {},
      description: `Element symbol for each LAMMPS dump atom type, e.g. { "1": "Si", "2": "O" }. Dumps rarely carry an element column; unmapped types are read as atomic numbers (type 1 = H, 2 = He, ...)`,
      additionalProperties: { type: `string` },
    }),
  },

  // Histogram specific
  histogram: {
    mode: {
      value: `overlay` as const,
      description: `Histogram display mode. 'overlay' shows multiple histograms in the same plot, 'single' shows a single histogram`,
      enum: { overlay: `Overlay`, single: `Single` },
    },
    show_legend: legend_visibility_setting(`histogram`),
    normalize: {
      value: `count` as const,
      description: `Bar heights: raw counts, fraction of samples in the plotted range, or probability density (integrates to 1)`,
      enum: { count: `Count`, probability: `Probability`, density: `Density` },
    },
    bar: {
      color: { value: `#4A9EFF`, description: `Histogram bar fill color` },
      opacity: opacity_setting(0.7, `Histogram bar opacity`),
      stroke_width: bounded_setting(1, `Histogram bar stroke width`, 0, 5),
      stroke_color: { value: `#000000`, description: `Histogram bar stroke color` },
      stroke_opacity: opacity_setting(0.5, `Histogram bar stroke opacity`),
    },
  },

  // Bar plot specific
  bar: {
    bar: {
      color: { value: `#4A9EFF`, description: `Bar plot fill color` },
      opacity: opacity_setting(0.6, `Bar plot opacity (overlay mode)`),
      border_radius: bounded_setting(3, `Corner radius for bar tops (px)`, 0, 10),
    },
    line: {
      width: bounded_setting(2, `Bar plot line width`, 0.5, 10),
      color: { value: `#4A9EFF`, description: `Bar plot line color` },
    },
  },

  // Box plot specific
  box: {
    whisker_mode: {
      value: `tukey` as const,
      description: `How whiskers are computed: 'tukey' (1.5*IQR), 'minmax' (data extremes), 'percentile' (5th/95th), or 'std' (mean ± std)`,
      enum: {
        tukey: `Tukey`,
        minmax: `Min/Max`,
        percentile: `Percentile`,
        std: `Std Dev`,
      },
    },
    box_width: bounded_setting(0.8, `Box width as a fraction of the category slot`, 0.1, 1),
    show_outliers: { value: true, description: `Show outlier points beyond the whiskers` },
    show_mean: { value: false, description: `Show the mean marker inside each box` },
    points: {
      value: `none` as const,
      description: `Draw every sample over its box/violin: as a jittered strip or as a non-overlapping swarm`,
      enum: { none: `None`, strip: `Strip`, swarm: `Swarm` },
    },
    kind: {
      value: `box` as const,
      description: `Glyph to draw per series: box, violin (KDE density), or both`,
      enum: { box: `Box`, violin: `Violin`, 'violin+box': `Violin + Box` },
    },
    side: {
      value: `both` as const,
      description: `Which half of the slot a violin occupies (one-sided / split violins)`,
      enum: { both: `Both`, positive: `Positive`, negative: `Negative` },
    },
    bandwidth: {
      value: `silverman` as const,
      description: `KDE bandwidth rule for violins`,
      enum: { silverman: `Silverman`, scott: `Scott` },
    },
    violin_width: {
      value: 0.9,
      description: `Violin width as a fraction of the category slot`,
      minimum: 0.1,
      maximum: 1,
    },
    violin_box_width: {
      value: 0.2,
      description: `Inner box width (fraction of slot) when a box is drawn inside a violin`,
      minimum: 0.05,
      maximum: 1,
    },
    box: {
      color: { value: `#4A9EFF`, description: `Box fill color` },
      opacity: opacity_setting(0.6, `Box fill opacity`),
      stroke_width: bounded_setting(0.5, `Box outline width`, 0, 5),
      stroke_color: foreground_setting(`Box outline color`),
      border_radius: bounded_setting(0, `Corner radius for boxes (px)`, 0, 10),
    },
    whisker: {
      width: bounded_setting(1, `Whisker line width`, 0.5, 5),
      color: foreground_setting(`Whisker line color`),
      cap_fraction: {
        value: 0.3,
        description: `Whisker cap width as a fraction of the box width`,
        minimum: 0,
        maximum: 1,
      },
    },
    median: {
      width: bounded_setting(1.5, `Median line width`, 0.5, 6),
      color: foreground_setting(`Median line color`),
    },
    // Sample dots: the outliers, or every sample when strip/swarm points are on
    sample: {
      radius: bounded_setting(2.5, `Sample point radius (px)`, 0.5, 10),
      opacity: opacity_setting(0.6, `Sample point opacity`),
      stroke_width: bounded_setting(0, `Sample point stroke width`, 0, 3),
    },
    violin: {
      opacity: opacity_setting(0.5, `Violin fill opacity`),
      stroke_width: bounded_setting(1, `Violin outline width`, 0, 5),
    },
  },

  // Sankey diagram specific
  sankey: {
    min_fraction: {
      value: 0,
      description: `Fold a node's outgoing links carrying less than this fraction of its outflow into one 'Other' link (0 = off). Only links to terminal targets are folded, so no downstream flow is lost`,
      minimum: 0,
      maximum: 0.2,
    },
    max_links: {
      value: 0,
      description: `Keep at most this many outgoing links per node, largest first, folding the rest into one 'Other' link (0 = unlimited). Not a hard cap on what is drawn: only links to terminal targets can be folded, and the 'Other' link itself is additional`,
      minimum: 0,
      maximum: 20,
      multipleOf: 1,
    },
    orientation: {
      value: `horizontal` as const,
      description: `Flow direction of the Sankey diagram`,
      enum: { horizontal: `Horizontal`, vertical: `Vertical` },
    },
    node_align: {
      value: `justify` as const,
      description: `How nodes are aligned across columns (maps to d3-sankey alignment)`,
      enum: { justify: `Justify`, left: `Left`, right: `Right`, center: `Center` },
    },
    node_width: bounded_setting(24, `Node thickness in pixels`, 4, 60),
    node_padding: {
      value: 12,
      description: `Vertical gap in pixels between nodes sharing a column`,
      minimum: 0,
      maximum: 40,
    },
    link_opacity: bounded_setting(0.5, `Opacity of link ribbons`, 0.05, 1),
    show_node_labels: { value: true, description: `Show node labels next to each node` },
    iterations: {
      value: 6,
      description: `Number of d3-sankey relaxation iterations for node positioning`,
      minimum: 0,
      maximum: 64,
    },
  },

  // Sunburst chart specific
  sunburst: {
    ...hierarchy_chart_settings(
      `arc`,
      `rings`,
      `Clicking a branch arc zooms into that subtree (center circle zooms out)`,
    ),
    shape: {
      value: `sunburst` as const,
      description: `Chart geometry: polar rings (sunburst) or stacked rows (icicle)`,
      enum: { sunburst: `Sunburst`, icicle: `Icicle` },
    },
    inner_radius: {
      value: 0.25,
      description: `Center hole size as fraction of the outer radius`,
      minimum: 0,
      maximum: 0.8,
    },
    pad_angle: bounded_setting(0.1, `Angular gap in degrees between sibling arcs`, 0, 4),
    label_rotation: {
      value: `auto` as const,
      description: `Arc label orientation (auto picks radial/tangential per arc)`,
      enum: capitalized_enum([`auto`, `radial`, `tangential`, `horizontal`]),
    },
  },

  // Treemap chart specific
  treemap: {
    ...hierarchy_chart_settings(
      `cell`,
      `levels`,
      `Clicking any cell zooms into it, plotly-style (the breadcrumb pathbar zooms out)`,
    ),
    top_level_gap: {
      value: 4,
      description: `Pixel gap between the top-level cells of the current view`,
      minimum: 0,
      maximum: 20,
    },
    padding_inner: {
      value: 0,
      description: `Pixel gap between sibling cells below the top level (0 = cells share a single stroke divider; gaps > 0 show the parent's fill)`,
      minimum: 0,
      maximum: 10,
    },
    padding_top: {
      value: 18,
      description: `Pixel strip reserved at the top of branch cells for their label (0 = no headers)`,
      minimum: 0,
      maximum: 40,
    },
    padding_outer: {
      value: 3,
      description: `Pixel inset of child cells within their parent's left/right/bottom edges, so parents visibly enclose their subtree (plotly marker.pad)`,
      minimum: 0,
      maximum: 10,
    },
  },

  // Scatter plot specific
  scatter: {
    symbol_type: {
      value: `Circle`,
      description: `Default symbol type for scatter plots`,
      enum: self_labeled_enum(symbol_names),
    },
    show_legend: legend_visibility_setting(`scatter`),
    show_points: { value: true, description: `Show points in scatter plots` },
    show_lines: { value: true, description: `Show connecting lines in scatter plots` },
    point: {
      size: bounded_setting(3, `Point size for scatter plots`, 1, 20),
      color: { value: `#4A9EFF`, description: `Default color for scatter plot points` },
      opacity: opacity_setting(1, `Opacity of scatter plot points`),
      stroke_width: bounded_setting(0.5, `Stroke width for scatter plot points`, 0, 5),
      stroke_color: { value: `#000000`, description: `Stroke color for scatter plot points` },
      stroke_opacity: opacity_setting(0.45, `Stroke opacity for scatter plot points`),
    },
    line: {
      width: bounded_setting(2, `Line width for scatter plot connections`, 0.5, 10),
      color: { value: `#4A9EFF`, description: `Default color for scatter plot lines` },
      opacity: opacity_setting(1, `Opacity of scatter plot lines`),
      dash: {
        value: `solid`,
        description: `Line dash pattern for scatter plots (e.g. "4,4" for dashed)`,
      },
    },
  },

  // Plot general (shared by scatter, bar, box and histogram plots)
  plot: {
    display: {
      x_grid: { value: true, description: `Show X-axis grid lines` },
      y_grid: { value: true, description: `Show Y-axis grid lines` },
      y2_grid: { value: false, description: `Show Y2-axis grid lines` },
      x_zero_line: { value: true, description: `Show X-axis zero reference line` },
      y_zero_line: { value: true, description: `Show Y-axis zero reference line` },
    },
  },

  convex_hull: {
    // Convex hull defaults (binary/ternary/quaternary)
    binary: convex_hull_settings(`binary`, {
      camera_zoom: 1.0,
      camera_zoom_max: 10,
      max_hull_dist_show_phases: 0.1,
    }),
    ternary: {
      ...convex_hull_settings(`ternary`, {
        camera_zoom: 1.5,
        camera_zoom_max: 10,
        max_hull_dist_show_phases: 0.5,
      }),
      ...hull_face_settings(`3D`, { opacity: 0.3, color_mode: `uniform` }),
      camera_elevation: {
        value: 45,
        description: `Initial camera elevation (deg) for ternary (3D) convex hull`,
        minimum: -180,
        maximum: 180,
      },
      camera_azimuth: {
        value: 60,
        description: `Initial camera azimuth (deg) for ternary (3D) convex hull`,
        minimum: -360,
        maximum: 360,
      },
    },
    quaternary: {
      ...convex_hull_settings(`quaternary`, {
        camera_zoom: 1.4,
        camera_zoom_max: 20,
        max_hull_dist_show_phases: 0.1,
      }),
      ...hull_face_settings(`4D`, { opacity: 0.03, color_mode: `dominant_element` }),
      camera_rotation_x: {
        value: -0.6,
        description: `Initial camera X rotation (rad) for quaternary (4D) convex hull`,
        minimum: -6.283,
        maximum: 6.283,
      },
      camera_rotation_y: {
        value: 0.8,
        description: `Initial camera Y rotation (rad) for quaternary (4D) convex hull`,
        minimum: -6.283,
        maximum: 6.283,
      },
    },
  },
})

type SettingsConfig = typeof SETTINGS_CONFIG

// Recursively extract each setting's runtime value type from the schema.
type SettingsValues<Config> = {
  [Key in keyof Config]: Config[Key] extends SettingType<infer Value>
    ? Value
    : Config[Key] extends object
      ? SettingsValues<Config[Key]>
      : never
}
export type DefaultSettings = SettingsValues<SettingsConfig>

// Extract values from settings config for runtime use
const extract_values = <Config extends object>(config: Config): SettingsValues<Config> => {
  const result = {} as Record<string, unknown>
  for (const [key, value] of Object.entries(config)) {
    if (!value || typeof value !== `object`) continue
    result[key] = `value` in value ? value.value : extract_values(value)
  }
  return result as SettingsValues<Config>
}

// Runtime defaults - extracted values for use in components
export const DEFAULTS = extract_values(SETTINGS_CONFIG)

// === Validation of stored / host-supplied values ===
// One admissibility rule for every place a setting value arrives from outside the program:
// localStorage view state (settings/viewer-state.ts) and VS Code settings.json (the extension).

const valid_number = (value: unknown, bounds: NumberBounds): value is number => {
  if (typeof value !== `number` || !Number.isFinite(value)) return false
  if (bounds.minimum !== undefined && value < bounds.minimum) return false
  if (bounds.maximum !== undefined && value > bounds.maximum) return false
  if (bounds.multipleOf !== undefined) {
    const quotient = value / bounds.multipleOf
    const tolerance = Number.EPSILON * Math.max(1, Math.abs(quotient)) * 4
    if (Math.abs(quotient - Math.round(quotient)) > tolerance) return false
  }
  return true
}

const same_primitive_type = (value: unknown, reference: unknown): boolean =>
  typeof value === typeof reference && (typeof value !== `number` || Number.isFinite(value))

const valid_array = (value: unknown, setting: SettingType, reference: readonly unknown[]) => {
  if (!Array.isArray(value)) return false
  if (setting.minItems !== undefined && value.length < setting.minItems) return false
  if (setting.maxItems !== undefined && value.length > setting.maxItems) return false
  // The only empty-array settings in the schema are element-symbol lists.
  if (reference.length === 0) return value.every((item) => typeof item === `string`)
  return value.every(
    (item, item_idx) =>
      same_primitive_type(item, reference[item_idx] ?? reference[0]) &&
      (!setting.items || valid_number(item, setting.items)),
  )
}

// Whether `value` may stand in for the schema default: its kind's shape (a color scale name or
// config), enum membership, a finite number inside
// minimum/maximum/multipleOf, an array of the default's item types inside minItems/maxItems
// (items inside `items`), a plain object of `additionalProperties`-typed values for free-form
// maps, else the default's primitive type.
export const is_valid_setting_value = (value: unknown, setting: SettingType): boolean => {
  if (setting.kind === `color_scale`) return is_color_scale(value)
  if (setting.enum) return typeof value === `string` && Object.hasOwn(setting.enum, value)
  if (typeof setting.value === `number`) return valid_number(value, setting)
  if (Array.isArray(setting.value)) return valid_array(value, setting, setting.value)
  if (is_plain_object(setting.value)) {
    // settings.json is not schema-checked: { "1": 14 } must not map a LAMMPS type to 14
    const [is_kind] = JSON_KINDS[setting.additionalProperties?.type ?? `string`]
    return is_plain_object(value) && Object.values(value).every(is_kind)
  }
  return same_primitive_type(value, setting.value)
}

// A copy of `value` when it is admissible for `setting`, else a copy of the schema default
export const validate_setting_value = <Value>(
  value: unknown,
  setting: SettingType<Value>,
): Value =>
  plain_copy(is_valid_setting_value(value, setting) ? (value as Value) : setting.value)

export const get_convex_hull_defaults = (element_count: 2 | 3 | 4) =>
  DEFAULTS.convex_hull[
    element_count === 2 ? `binary` : element_count === 3 ? `ternary` : `quaternary`
  ]

type DeepPartial<T> = {
  [Key in keyof T]?: T[Key] extends Record<string, unknown> ? DeepPartial<T[Key]> : T[Key]
}

// Partial settings at every nesting level (`{ scatter: { point: { size: 5 } } }`): merge()
// fills the gaps from DEFAULTS at every level, so the type and the runtime agree whatever
// depth the schema grows to.
export type PartialSettings = DeepPartial<DefaultSettings>

// Recurse wherever both sides are plain records; anything else the user supplies (a primitive,
// array, null, Date, ...) replaces the default, and an undefined user value keeps it
const merge_deep = <T>(defaults: T, user: unknown): T => {
  if (!is_plain_object(defaults) || !is_plain_object(user)) {
    return (user === undefined ? defaults : user) as T
  }
  const merged: Record<string, unknown> = { ...defaults }
  for (const [key, value] of Object.entries(user)) {
    // JSON.parse yields an own `__proto__` key; assigning it would rewire merged's prototype
    if (key === `__proto__`) continue
    merged[key] = merge_deep(defaults[key], value)
  }
  return merged as T
}

// Starts from a deep copy so callers mutating the result can't corrupt the shared DEFAULTS
export const merge = (user: PartialSettings = {}): DefaultSettings =>
  merge_deep(plain_copy(DEFAULTS), user)

// Group the structure defaults into the prop bundles <Structure> expects. Used by embedders
// (file viewer, VS Code webview) that build a viewer from settings alone.
export const build_structure_props_from_settings = (defaults: DefaultSettings) => {
  const { structure } = defaults
  return {
    scene_props: { ...structure },
    color_scheme: defaults.color_scheme,
    background_color: defaults.background_color,
    background_opacity: defaults.background_opacity,
    show_image_atoms: structure.show_image_atoms,
    image_atom_completion: structure.image_atom_completion,
    keep_molecules_whole: structure.keep_molecules_whole,
    symmetry_settings: { ...defaults.symmetry },
  }
}
