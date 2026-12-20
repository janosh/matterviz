import { site_count } from './site.ts'
import type { ComponentProps } from 'svelte'
import type StructureScene from './StructureScene.svelte'
import type Structure from './Structure.svelte'
import type { HTMLAttributes } from 'svelte/elements'
import { DEFAULTS, type DefaultSettings, type ShowBonds } from '#lib/settings.ts'
import type { AnyStructure } from './index.ts'

type SceneProps = ComponentProps<typeof StructureScene>

export const applies_to_structure = (when: ShowBonds, crystal: boolean): boolean =>
  when === `always` || when === (crystal ? `crystals` : `molecules`)

// Sphere triangles grow quadratically. Spend detail on small molecules and keep the
// existing large-scene budget, where InstancedAtoms can reduce it further with distance.
export const default_sphere_segments = (count: number): number =>
  count <= 128 ? 48 : count <= 512 ? 32 : DEFAULTS.structure.sphere_segments

// Count atoms in the input cell, excluding periodic images and display-only tiling.
export const resolve_cell_vectors = (
  visible: boolean | undefined,
  structure: AnyStructure | undefined,
): boolean => visible ?? site_count(structure) <= 100

// Persisted appearance settings plus scene-only configuration. Scene data, editing state
// and computed outputs remain owned by Structure.
export type StructureSettings = Pick<
  SceneProps,
  | Extract<keyof DefaultSettings[`structure`], keyof SceneProps>
  | `camera_position`
  | `camera_target`
  | `camera_direction`
  | `camera_up`
  | `bonding_options`
  | `bond_colors`
  | `lattice_planes`
  | `symmetry_elements`
  | `symmetry_elements_props`
  | `symmetry_declutter`
  | `atom_label`
  | `selection_highlight_color`
  | `active_highlight_color`
  | `element_radius_overrides`
  | `site_radius_overrides`
  | `site_tensor`
  | `trajectory_line_elements`
>

// Appearance and local controls for a Structure embedded in a composite viewer.
export type StructureOptions = Pick<
  HTMLAttributes<HTMLDivElement>,
  'id' | 'class' | 'style' | 'role' | 'aria-label'
> &
  Pick<
    ComponentProps<typeof Structure>,
    | 'children'
    | 'tooltip'
    | 'apply_supercell_scaling'
    | 'show_host_tool'
    | 'scene_props'
    | 'active_pane'
    | 'multi_view'
    | 'views'
    | 'enable_measure_mode'
    | 'measure_mode'
    | 'background_color'
    | 'background_opacity'
    | 'show_controls'
    | 'persist_settings'
    | 'color_scheme'
    | 'atom_color_config'
    | 'analyze_symmetry'
    | 'png_dpi'
    | 'performance_mode'
    | 'show_image_atoms'
    | 'image_atom_completion'
    | 'keep_molecules_whole'
    | 'supercell_scaling'
    | 'cell_type'
    | 'hidden_elements'
    | 'show_legend'
    | 'symmetry_settings'
    | 'isosurface_settings'
    | 'slice_settings'
    | 'cutaway'
    | 'display_mode'
    | 'on_camera_move'
    | 'on_camera_reset'
  >
