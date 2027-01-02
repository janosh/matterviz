<script lang="ts">
  import NumberRangeInput from 'svelte-widgets/NumberRangeInput.svelte'
  import SettingsGroup from 'svelte-widgets/SettingsGroup.svelte'
  import SettingsSearch from 'svelte-widgets/SettingsSearch.svelte'
  import SettingsSection from 'svelte-widgets/SettingsSection.svelte'
  import { create_clipboard_feedback, FileExportState } from 'svelte-widgets/browser'
  import { format_num } from 'svelte-widgets/format'
  import { SHORTCUTS } from '#lib/shortcuts.ts'
  import { numeric_sites, snapshot_topologies } from './site.ts'
  import { site_adp } from './thermal-ellipsoids.ts'
  import { tensor_units } from './tensor-units.ts'
  import {
    site_tensor_keys,
    tensor_settings_history,
    select_tensor,
    tensor_title,
    TENSOR_SHELL_OPACITY,
    type SiteTensorSettings,
  } from './site-tensors.ts'
  import { element_from_atomic_number } from '#lib/element/helpers.ts'
  import { INITIAL_SETTINGS_LABELS, track_settings } from '#lib/controls.ts'
  import { resolve_cell_vectors, type StructureSettings } from './settings.ts'
  import type { TrajectoryPositionStream } from '#lib/trajectory/index.ts'
  import { type PaneProps, type PaneToggleProps, ControlPane } from '#lib/overlays/index.ts'
  import { type ColorSchemeName, AXIS_COLORS, css_color_to_hex } from '#lib/colors/index.ts'
  import { resolve_css_color } from '#lib/colors/backdrop.svelte.ts'
  import { ELEMENT_COLOR_SCHEME_NAMES } from '#lib/constants.ts'
  import { scheme_colors } from './element-palette.svelte.ts'
  import ColorInput from 'svelte-widgets/ColorInput.svelte'
  import Icon from 'svelte-widgets/Icon.svelte'
  import Select from 'svelte-widgets/MultiSelect.svelte'
  import Spinner from 'svelte-widgets/Spinner.svelte'
  import type { VolumeSliceSettings } from '#lib/isosurface/slice-settings.ts'
  import { slice_sources } from '#lib/isosurface/provider.ts'
  import type {
    IsosurfaceSettings,
    VolumeProvider,
    VolumeSource,
  } from '#lib/isosurface/types.ts'
  import { capitalize } from '#lib/labels.ts'
  import ExportDestination from 'svelte-widgets/ExportDestination.svelte'
  import { type Vec3, to_degrees, to_radians } from '#lib/math.ts'
  import MillerIndexInput from '#lib/MillerIndexInput.svelte'
  import type { ZoneAxisMode } from '#lib/scene/index.ts'
  import {
    is_valid_zone_axis,
    ZONE_AXIS_MODE_LABELS,
    zone_axis_direction,
  } from '#lib/scene/index.ts'
  import { ColorScaleSelect } from '#lib/plot/index.ts'
  import type { ColorScale } from '#lib/plot/core/types.ts'
  import type { AtomColorMode, SettingType, VectorLayerConfig } from '#lib/settings.ts'
  import { DEFAULTS, SETTINGS_CONFIG } from '#lib/settings.ts'
  import type { ImageAtomCompletion } from './pbc.ts'
  import type { StructurePaneSize, StructureViewState } from '#lib/settings/viewer-state.ts'
  import {
    clear_structure_view_state,
    create_structure_view_state,
    DEFAULT_STRUCTURE_VIEW_STATE,
    deserialize_structure_view_state,
    load_structure_view_state,
    save_structure_view_state,
    serialize_structure_view_state,
  } from '#lib/settings/viewer-state.ts'
  import type { AnyStructure, StructureDisplayMode } from '#lib/structure/index.ts'
  import { RESET_VIEW_TITLE } from '#lib/structure/camera-fit.ts'
  import {
    get_structure_vector_keys,
    group_vector_keys,
    VECTOR_PALETTE,
  } from '#lib/structure/vectors.ts'
  import type { ElementSymbol } from '#lib/element/index.ts'
  import type { AtomColorConfig } from '#lib/structure/atom-properties.ts'
  import {
    DEFAULT_ATOM_COLOR_CONFIG,
    get_colorable_property_keys,
    get_atom_color_mode_options,
    next_atom_color_config,
  } from '#lib/structure/atom-properties.ts'
  import type { DisplacementSummary } from '#lib/structure/measure.ts'
  import type { TrajectoryLinesStats } from '#lib/structure/trajectory-lines.ts'
  import {
    default_pair_cutoff,
    default_pair_cutoffs,
    get_majority_element,
    read_pair_cutoffs,
    site_elements,
  } from '#lib/structure/bonding.ts'
  import { is_valid_supercell_input } from '#lib/structure/supercell.ts'
  import { has_disordered_sites } from '#lib/structure/order-disorder.ts'
  import {
    has_lattice_matrix,
    has_usable_lattice,
    is_periodic,
  } from '#lib/structure/validation.ts'
  import type { CellType, SymmetryDataset } from '#lib/symmetry/index.ts'
  import { clamp, to_error } from 'svelte-widgets/utils'
  import { untrack, type ComponentProps, type Snippet } from 'svelte'
  import { createAttachmentKey } from 'svelte/attachments'
  import { Reset } from 'svelte-widgets/icons'
  import { tooltip } from 'svelte-widgets/attachments'

  let {
    controls_open = $bindable(false),
    scene_props,
    vector_series_keys = [],
    vector_series_pending = false,
    show_image_atoms = $bindable(DEFAULTS.structure.show_image_atoms),
    image_atom_completion = $bindable(DEFAULTS.structure.image_atom_completion),
    keep_molecules_whole = $bindable(DEFAULTS.structure.keep_molecules_whole),
    supercell_scaling = $bindable(`1x1x1`),
    background_color = $bindable(),
    background_opacity = $bindable(DEFAULTS.background_opacity),
    color_scheme = $bindable(DEFAULTS.color_scheme),
    atom_color_config = $bindable<AtomColorConfig>({ ...DEFAULT_ATOM_COLOR_CONFIG }),
    structure = undefined,
    sym_data = null,
    cell_type = $bindable(`original`),
    volumetric_data = $bindable<VolumeSource[]>(),
    isosurface_settings = $bindable<IsosurfaceSettings>(),
    slice_settings = $bindable<Partial<VolumeSliceSettings>>(),
    volume_provider,
    slice_volumes,
    active_volume_id = $bindable<string | undefined>(),
    display_mode = `structure`,
    multi_view = $bindable(false),
    multi_view_control_visible = true,
    multi_view_unavailable_reason = undefined,
    polyhedra_rendered_elements = [],
    displacement_summary = null,
    trajectory_lines_result = null,
    trajectory_position_stream,
    host_trail_shown = $bindable(null),
    on_reset_camera,
    fly_to_request = $bindable(undefined),
    persist_settings = false,
    pane_props = {},
    toggle_props = {},
    controls_extra,
    order_disorder,
    ordering_report,
    ...rest
  }: Omit<ComponentProps<typeof ControlPane>, `children`> & {
    controls_open?: boolean // Control pane state
    // A reactive ($state) object: controls edit it in place, so the viewer and any parent
    // holding it see each change without a binding or a fresh copy per edit
    scene_props: StructureSettings
    vector_series_keys?: readonly string[] // keys with series-wide maxima from the host
    // the host's series maxima are still being computed (a trajectory file's background scan)
    vector_series_pending?: boolean
    trajectory_position_stream?: TrajectoryPositionStream | null
    show_image_atoms?: boolean
    image_atom_completion?: ImageAtomCompletion
    keep_molecules_whole?: boolean
    supercell_scaling?: string
    background_color?: string
    background_opacity?: number
    color_scheme?: ColorSchemeName
    atom_color_config?: AtomColorConfig
    structure?: AnyStructure
    sym_data?: SymmetryDataset | null
    cell_type?: CellType // Cell type: original, conventional, or primitive
    volumetric_data?: VolumeSource[] // Volumetric data volumes for isosurface controls
    isosurface_settings?: IsosurfaceSettings // Isosurface rendering settings
    slice_settings?: Partial<VolumeSliceSettings> // 2D cross-section sampling and rendering settings
    volume_provider?: VolumeProvider
    slice_volumes?: VolumeSource[] // Selected by the viewer according to host sampling support
    active_volume_id?: string // Selected volume ID
    display_mode?: StructureDisplayMode
    multi_view?: boolean
    multi_view_control_visible?: boolean
    multi_view_unavailable_reason?: string
    polyhedra_rendered_elements?: string[] // elements currently anchoring polyhedra
    // Displacement-vs-reference readout, bound out of the scene; null hides the whole section
    displacement_summary?: DisplacementSummary | null
    // Trajectory-trail vertex counts, bound out of the scene, shown as a cost readout
    trajectory_lines_result?: TrajectoryLinesStats | null
    // Whether a host run's own trail (e.g. a relaxation's) shows; null without one. Its toggle
    // never touches the saved trail setting, and the trail options that don't apply stay hidden.
    host_trail_shown?: boolean | null
    on_reset_camera?: () => void // undefined while camera at home (hides button)
    fly_to_request?: Vec3 // (output) one-shot zone-axis camera command
    persist_settings?: boolean // Opt-in browser persistence for safely scoped single-view usage
    pane_props?: PaneProps
    toggle_props?: PaneToggleProps
    controls_extra?: Snippet // host settings shown above the built-in groups
    // Replaces the input with one ordered sampling of its disordered sites in a supercell;
    // the row shows only with this set and disordered sites present. Throws on bad input.
    order_disorder?: (scaling: string, seed: number) => void
    ordering_report?: () => string
  } = $props()

  let controls_pane = $state<HTMLDivElement | null>(null)
  let controls_pane_size = $state<StructurePaneSize>()
  // where a resize drag leaves the pane's width and the height cap of its scrolling content
  const PANE_SIZE_PROPS = [`width`, `--pane-resized-height`] as const
  let settings_import_status = $state<{ message: string; error: boolean }>()
  const update_scene = (updates: Partial<StructureSettings>): void =>
    void Object.assign(scene_props, updates)

  // Per-site scalars/vec3s available to color by (charge, velocity, c_pe, ...). Empty for
  // structures whose parser produced no extra columns, in which case the mode is disabled.
  let colorable_property_keys = $derived(get_colorable_property_keys(structure))
  // Single funnel for every mode/property switch. next_atom_color_config derives the
  // dependent fields and returns the current object untouched when nothing would change,
  // so assigning unconditionally is safe even from an effect.
  const set_atom_coloring = ({
    mode,
    property_key,
    scale_type,
  }: {
    mode: AtomColorMode
    property_key?: string
    scale_type?: AtomColorConfig[`scale_type`]
  }): void => {
    const next = next_atom_color_config(
      atom_color_config,
      mode,
      colorable_property_keys,
      property_key,
    )
    atom_color_config = scale_type ? { ...next, scale_type } : next
  }
  const get_atom_color_scale = () =>
    atom_color_config.color_scale ?? DEFAULTS.structure.atom_color_scale
  const set_atom_color_scale = (color_scale: ColorScale): void => {
    atom_color_config = { ...atom_color_config, color_scale }
  }

  const apply_view_state = (state: StructureViewState): void => {
    const structure_settings = structuredClone(state.settings.structure)
    update_scene({ show_cell_vectors: undefined, ...structure_settings })
    show_image_atoms =
      structure_settings.show_image_atoms ?? DEFAULTS.structure.show_image_atoms
    image_atom_completion =
      structure_settings.image_atom_completion ?? DEFAULTS.structure.image_atom_completion
    keep_molecules_whole =
      structure_settings.keep_molecules_whole ?? DEFAULTS.structure.keep_molecules_whole
    // `custom` needs a runtime color_fn that no saved blob can carry, so a stored value
    // that claims it is treated as unset rather than restored into an invalid config.
    const stored_mode =
      structure_settings.atom_color_mode ?? DEFAULTS.structure.atom_color_mode
    const resolved = next_atom_color_config(
      DEFAULT_ATOM_COLOR_CONFIG,
      stored_mode === `custom` ? `element` : stored_mode,
      colorable_property_keys,
      structure_settings.atom_color_property_key,
    )
    atom_color_config = {
      ...resolved,
      color_scale: structure_settings.atom_color_scale ?? DEFAULTS.structure.atom_color_scale,
      scale_type: structure_settings.atom_color_scale_type ?? resolved.scale_type,
    }
    color_scheme = state.settings.color_scheme
    background_color = state.settings.background_color
    background_opacity = state.settings.background_opacity
    supercell_scaling = state.viewer.supercell_scaling
    cell_type = state.viewer.cell_type
    multi_view = state.viewer.multi_view
    controls_pane_size = state.viewer.controls_pane_size
      ? { ...state.viewer.controls_pane_size }
      : undefined
    if (!controls_pane_size)
      for (const prop of PANE_SIZE_PROPS) controls_pane?.style.removeProperty(prop)
  }

  const restored_view_state = untrack(() =>
    persist_settings ? load_structure_view_state() : null,
  )
  if (restored_view_state) apply_view_state(restored_view_state)

  let current_view_state = $derived(
    create_structure_view_state({
      scene_props,
      color_scheme,
      background_color,
      background_opacity,
      show_image_atoms,
      image_atom_completion,
      keep_molecules_whole,
      atom_color_config,
      supercell_scaling,
      cell_type,
      multi_view,
      controls_pane_size,
    }),
  )
  let last_saved_view_state_json: string | undefined

  $effect(() => {
    const state = current_view_state
    const serialized = serialize_structure_view_state(state)
    last_saved_view_state_json ??= serialized
    if (!persist_settings || serialized === last_saved_view_state_json) return
    const save_timeout = setTimeout(() => {
      save_structure_view_state(state)
      last_saved_view_state_json = serialized
    }, 150)
    return () => clearTimeout(save_timeout)
  })

  // A restored size reaches the pane. Writes only on change: a resize drag feeds every step
  // back through controls_pane_size, and each style write on this ancestor makes the color
  // bars inside re-resolve their theme colors.
  $effect(() => {
    const pane = controls_pane
    if (!pane || !controls_pane_size) return
    const { width, height } = controls_pane_size
    for (const [idx, size] of [width, height].entries()) {
      const length = size ? `${size}px` : ``
      if (pane.style.getPropertyValue(PANE_SIZE_PROPS[idx]) !== length)
        pane.style.setProperty(PANE_SIZE_PROPS[idx], length)
    }
  })
  $effect(() => {
    const pane = controls_pane
    if (!pane) return
    // Only a pixel size set on the pane (a resize drag) is the user's to keep
    const observer = new ResizeObserver(() => {
      const [width, height] = PANE_SIZE_PROPS.map((prop) => {
        const length = pane.style.getPropertyValue(prop)
        return length.endsWith(`px`) ? Number(length.slice(0, -2)) : undefined
      })
      if (!width && !height) return
      if (controls_pane_size?.width !== width || controls_pane_size?.height !== height)
        controls_pane_size = { width, height }
    })
    observer.observe(pane)
    return () => observer.disconnect()
  })

  const set_status = (message: string, error = false): void => {
    settings_import_status = { message, error }
  }

  const { copied, copy } = create_clipboard_feedback(1200, (error) => {
    console.error(`Clipboard access failed`, error)
    set_status(`Clipboard access failed`, true)
  })

  const serialize_current_view_state = (): string =>
    serialize_structure_view_state(current_view_state)
  const copy_view_state = (): void =>
    void copy(serialize_current_view_state(), `viewer-settings`)
  const export_state = new FileExportState(() => `matterviz-view-settings`)
  const download_view_state = () =>
    export_state.run(async ({ filename, open }) =>
      (await open(`${filename}.json`, `application/json`))(serialize_current_view_state()),
    )

  const import_view_state = async (event: Event): Promise<void> => {
    const input = event.currentTarget
    if (!(input instanceof HTMLInputElement)) return
    const file = input.files?.[0]
    // Clear before reading so re-picking the same file still fires a change event
    input.value = ``
    if (!file) return
    const text = await file.text().catch(() => null)
    if (text === null) return set_status(`Could not read ${file.name}`, true)
    const { state, error } = deserialize_structure_view_state(text)
    if (!state) return set_status(error, true)
    apply_view_state(state)
    set_status(`Imported ${file.name}`)
  }

  const reset_all_view_settings = (): void => {
    apply_view_state(DEFAULT_STRUCTURE_VIEW_STATE)
    update_scene({ vector_configs: {} })
    if (persist_settings) clear_structure_view_state()
    set_status(`Restored all viewer defaults`)
  }

  // === Schema-driven rows ===
  // Every uniform control is a Row whose schema value type picks the widget (enum → select,
  // boolean → checkbox, number → slider + input, string → color swatch). Rows edit
  // scene_props[key] unless `get`/`set` point elsewhere (e.g. show_image_atoms). `pair` adds a
  // color input to a mode select: one row, reset and described under the mode's key.
  type StructureSettingKey = keyof typeof SETTINGS_CONFIG.structure
  type Row = {
    key: StructureSettingKey
    label: string
    step?: number
    aria_label?: string
    when?: () => boolean // conditional rows (e.g. a color swatch only in uniform mode)
    // why a shown row can't be used yet (its tooltip), keeping the pane's shape stable
    disabled_reason?: () => string | undefined
    get?: () => unknown
    set?: (value: unknown) => void
    // `label` names the color input, which the row's label (naming its select) does not
    pair?: { key: StructureSettingKey; label: string; when: () => boolean }
  }
  const row = (
    key: StructureSettingKey,
    label: string,
    options?: Omit<Row, `key` | `label`>,
  ): Row => ({ key, label, ...options })
  const number_range_props = (
    schema: SettingType,
    step: number | `any` = schema.multipleOf ?? `any`,
  ) => {
    const { minimum: min, maximum: max, description: title } = schema
    if (min === undefined || max === undefined)
      throw new Error(`Missing range bounds for "${title}": min=${min}, max=${max}`)
    return { min, max, step, title }
  }
  // Snapshot only owned fields; defaults are display-only, and missing keys must stay missing.
  const own_fields = (record: object, keys: readonly string[]) => {
    const snapshot: Record<string, unknown> = {}
    for (const key of keys) {
      // Read missing keys too so Svelte tracks their later addition.
      const value: unknown = Reflect.get(record, key)
      if (Object.hasOwn(record, key)) snapshot[key] = value
    }
    return snapshot
  }
  // Restores `keys` on `record` in place: a key the reference omits is deleted, not set
  // to undefined, so reset leaves no override behind.
  const restore_fields = (
    record: object,
    keys: readonly string[],
    reference: Record<string, unknown>,
  ): void => {
    for (const key of keys) {
      if (Object.hasOwn(reference, key)) Reflect.set(record, key, reference[key])
      else Reflect.deleteProperty(record, key)
    }
  }
  const scene_value = (key: StructureSettingKey): unknown =>
    (scene_props as Record<string, unknown>)[key] ?? DEFAULTS.structure[key]
  const row_value = (current: Row): unknown =>
    current.get ? current.get() : scene_value(current.key)
  const set_row_value = (current: Row, value: unknown): void => {
    if (current.set) current.set(value)
    else update_scene({ [current.key]: value })
  }
  const visibility_rows: Row[] = [
    row(`show_atoms`, `Atoms`),
    row(`show_image_atoms`, `Image atoms`, {
      when: () => periodic,
      get: () => show_image_atoms,
      set: (value) => (show_image_atoms = Boolean(value)),
    }),
    row(`keep_molecules_whole`, `Whole molecules`, {
      when: () => periodic,
      get: () => keep_molecules_whole,
      set: (value) => (keep_molecules_whole = Boolean(value)),
    }),
    row(`show_site_labels`, `Site labels`),
    row(`show_site_indices`, `Site indices`),
    row(`show_cell_vectors`, `Lattice vectors`, {
      when: () => periodic,
      get: () => resolve_cell_vectors(scene_props.show_cell_vectors, structure),
    }),
  ]
  // Enum pickers rendered below the toggle grid, same section
  const visibility_mode_rows: Row[] = [
    row(`show_bonds`, `Bonds`),
    row(`show_polyhedra`, `Polyhedra`),
    row(`image_atom_completion`, `Beyond faces`, {
      when: () => periodic && show_image_atoms,
      get: () => image_atom_completion,
      // the select only offers the schema's enum options
      set: (value) => (image_atom_completion = value as ImageAtomCompletion),
    }),
  ]
  const atom_rows: Row[] = [
    row(`atom_radius`, `Radius scale`, { step: 0.05 }),
    row(`same_size_atoms`, `Same size`),
    // only offered for structures carrying anisotropic displacement parameters (CIF)
    row(`show_thermal_ellipsoids`, `Thermal ellipsoids`, { when: () => has_adps }),
    row(`ellipsoid_probability`, `Ellipsoid probability`, {
      step: 0.05,
      when: () => has_adps && Boolean(scene_value(`show_thermal_ellipsoids`)),
    }),
  ]
  const bond_rows: Row[] = [
    row(`bonding_strategy`, `Strategy`),
    row(`auto_bond_order`, `Auto bond order`),
    row(`aromatic_display`, `Aromatic`, {
      when: () => Boolean(scene_value(`auto_bond_order`)),
    }),
    row(`bond_color_mode`, `Color`, {
      pair: {
        key: `bond_color`,
        label: `Bond color`,
        when: () => scene_value(`bond_color_mode`) === `custom`,
      },
    }),
    row(`bond_color_scale`, `Color scale`, {
      when: () => scene_value(`bond_color_mode`) === `length`,
    }),
    row(`bond_thickness`, `Thickness`, { step: 0.01 }),
  ]
  const polyhedra_rows: Row[] = [
    row(`polyhedra_neighbor_mode`, `Neighbors`),
    row(`polyhedra_opacity`, `Opacity`, { step: 0.05 }),
    row(`polyhedra_color_mode`, `Color`, {
      pair: {
        key: `polyhedra_color`,
        label: `Polyhedra color`,
        when: () => scene_value(`polyhedra_color_mode`) === `custom`,
      },
    }),
    row(`polyhedra_show_edges`, `Edges`),
    row(`polyhedra_hide_center_atoms`, `Hide centers`),
    row(`polyhedra_min_neighbors`, `Min neighbors`, { step: 1 }),
    row(`polyhedra_max_neighbors`, `Max neighbors`, { step: 1 }),
  ]
  const label_rows: Row[] = [
    row(`site_label_color`, `Color`, { aria_label: `Site label color` }),
    row(`site_label_size`, `Size`, { step: 0.1 }),
    row(`site_label_padding`, `Padding`, { step: 1 }),
  ]
  const vector_rows: Row[] = [
    row(`vector_scale`, `Global scale`, { step: 0.001 }),
    row(`vector_scale_mode`, `Scale to`, {
      when: () =>
        available_vector_keys.some(
          (key) =>
            is_key_visible(key) && (vector_series_pending || vector_series_keys.includes(key)),
        ),
      disabled_reason: () =>
        vector_series_pending
          ? `Available once every frame's vectors are scanned; until then each frame scales to itself`
          : undefined,
    }),
    row(`vector_normalize`, `Normalize`),
    row(`vector_uniform_thickness`, `Uniform width`),
    row(`vector_color_mode`, `Color by`),
    row(`vector_color`, `Color`, {
      when: () => scene_value(`vector_color_mode`) === `uniform`,
    }),
    row(`vector_color_scale`, `Color scale`, {
      when: () => scene_value(`vector_color_mode`) === `magnitude`,
    }),
    row(`vector_origin_gap`, `Origin gap`, {
      step: 0.02,
      when: () => available_vector_keys.length > 1,
    }),
  ]
  const cell_rows = [
    row(`cell_edge_color`, `Edge color`),
    row(`cell_edge_opacity`, `Edge opacity`, { step: 0.05 }),
    row(`cell_surface_color`, `Surface color`),
    row(`cell_surface_opacity`, `Surface opacity`, { step: 0.01 }),
  ]
  const view_rows = [
    row(`camera_projection`, `Projection`),
    row(`auto_rotate`, `Auto-rotate speed`, { step: 0.01 }),
    row(`zoom_to_cursor`, `Zoom to cursor`),
  ]
  const pointer_rows = [
    row(`rotate_speed`, `Rotate`, { step: 0.05 }),
    row(`zoom_speed`, `Zoom`, { step: 0.02 }),
    row(`pan_speed`, `Pan`, { step: 0.01 }),
    row(`rotation_damping`, `Damping`, { step: 0.01 }),
  ]
  const lighting_rows = [
    row(`directional_light`, `Directional light`, { step: 0.01 }),
    row(`ambient_light`, `Ambient light`, { step: 0.05 }),
    row(`depth_cue`, `Depth cue`, { step: 0.05 }),
    row(`ambient_occlusion`, `Ambient occlusion`),
  ]
  const displacement_rows: Row[] = [
    row(`show_displacement_arrows`, `Show arrows`),
    row(`displacement_arrow_scale`, `Arrow scale`, { step: 0.1 }),
    row(`displacement_arrow_color`, `Arrow color`, { aria_label: `Displacement arrow color` }),
  ]
  const trails_shown = $derived(
    host_trail_shown ??
      scene_props.show_trajectory_lines ??
      DEFAULTS.structure.show_trajectory_lines,
  )
  const trail_toggle_row = row(`show_trajectory_lines`, `Show trajectory trails`, {
    get: () => trails_shown,
    set: (value) => {
      if (host_trail_shown === null) update_scene({ show_trajectory_lines: Boolean(value) })
      else host_trail_shown = Boolean(value)
    },
  })
  const trail_rows = [
    row(`trajectory_line_frame_stride`, `Frame stride`),
    row(`trajectory_line_color_mode`, `Color by`),
    row(`trajectory_line_wrap_mode`, `Boundaries`),
  ]
  // Descriptions for every row this pane renders: the schema for real settings, plus entries
  // for the pseudo-keys used by rows that drive more than one setting at once.
  const structure_setting_metadata = {
    ...SETTINGS_CONFIG.structure,
    color_scheme: SETTINGS_CONFIG.color_scheme,
    background_color: SETTINGS_CONFIG.background_color,
    background_opacity: SETTINGS_CONFIG.background_opacity,
    atom_color_property_key: `Per-atom property mapped onto the selected color scale`,
    bonding_options: `Bond length range [min, max] in Å per element pair (VESTA-style), both ends inclusive. Pairs not listed never bond.`,
    cell_type: `Transform the displayed structure to its original, conventional, or primitive cell`,
    multi_view: `Show synchronized structure views from multiple directions`,
    polyhedra_centers: `Elements used as centers when constructing coordination polyhedra`,
    site_label_bg_hex: `Background color behind atom labels`,
    site_label_bg_opacity: `Opacity of the background behind atom labels`,
    site_tensor: `Draw a Cartesian tensor property as ellipsoids on fully occupied sites`,
    tensor_scale: `Scale at the default atom radius. Clear to fit the largest semi-axis to 0.5 Å.`,
    tensor_color: `Choose a shell color for all sites or override it for each element`,
    tensor_opacity: `Shell opacity from 0 (hidden) to 1 (opaque). Atoms and principal axes stay visible.`,
    tensor_axes: `Color principal axes by X/Y/Z (red/green/blue) or by sign (blue positive, gold negative)`,
    tensor_anisotropy: `Subtract each site's isotropic value (trace divided by three)`,
    order_disorder: `Replace the structure with one ordered configuration in a supercell: disordered sites' copies get species in proportion to their occupancies, pooled over equivalent sites (largest-remainder rounding, vacancies removed), placed by a seeded shuffle. Random, not energy-ranked. Undo in edit-atoms mode restores the disordered input.`,
    supercell_scaling: `Repeat the unit cell along each lattice direction ("2x2x2", "3x1x2", "2"), or give a supercell matrix as 9 integers row by row, new lattice = M · lattice ("1 1 0, -1 1 0, 0 0 1")`,
    trajectory_line_elements: `Atomic species whose trajectory trails are displayed`,
    zone_axis: `Point the camera along a crystallographic direction or plane normal`,
  }
  type SettingKey = keyof typeof structure_setting_metadata
  const description_for = (key: SettingKey): string => {
    const metadata = structure_setting_metadata[key]
    return typeof metadata === `string` ? metadata : metadata.description
  }
  const setting_attachment_key = createAttachmentKey()
  // Tags a row for per-row reset/search and gives it its description as a tooltip. A spread,
  // so `data-key` exists on first render, when SettingsSection inventories rows. `tip`: advice
  // that depends on the structure (no lattice, no symmetry yet).
  const setting_row = (key: SettingKey, tip?: string) => {
    const description = tip ?? description_for(key)
    return {
      'data-key': key,
      'data-description': description,
      'aria-description': description,
      [setting_attachment_key]: tooltip({
        content: description,
        delegate: `[data-key] > :is(span, legend):first-child`,
      }),
    }
  }

  // A section's rows drive both its "changed" indicator and its reset, so no setting is in one
  // but not the other: plain rows reset scene_props[key], others through their accessors.
  // `extra_keys`: bespoke controls on scene_props (rotation, label offset); `accessors`: pseudo-
  // keys driving several settings. Row and section resets share one reference snapshot.
  type Accessor = { get: () => unknown; set: (value: unknown) => void }
  const local = <T>({ get, set }: { get: () => T; set: (value: T) => void }): Accessor => ({
    get,
    set: (value) => set(value as T),
  })
  // Mode and property resets restore the selected field and its saved scale type together. A
  // custom mode comes back with its own color_fn and names, a property with its host label:
  // no other mode or key switch can supply them.
  const atom_coloring = local({
    get: () => ({
      mode: atom_color_config.mode,
      property_key:
        `property_key` in atom_color_config ? atom_color_config.property_key : undefined,
      label: atom_color_config.mode === `property` ? atom_color_config.label : undefined,
      custom:
        atom_color_config.mode === `custom`
          ? {
              color_fn: atom_color_config.color_fn,
              label: atom_color_config.label,
              value_labels: atom_color_config.value_labels,
            }
          : undefined,
      scale_type: atom_color_config.scale_type,
    }),
    set: ({ custom, label, ...coloring }) => {
      if (coloring.mode === `custom` && custom) {
        const { color_scale } = atom_color_config
        atom_color_config = {
          mode: `custom`,
          ...custom,
          color_scale,
          scale_type: coloring.scale_type,
        }
        return
      }
      set_atom_coloring(coloring)
      // the label names its key alone, so not one the structure no longer carries
      if (
        label &&
        atom_color_config.mode === `property` &&
        atom_color_config.property_key === coloring.property_key
      )
        atom_color_config = { ...atom_color_config, label }
    },
  })
  // One row driving two scene props (a mode plus its color, say). Sharing a key means the row's
  // reset restores both halves at once instead of leaving a half-reverted pair behind.
  const scene_pair = (left: StructureSettingKey, right: StructureSettingKey) =>
    local({
      get: () => own_fields(scene_props, [left, right]),
      set: (reference) => restore_fields(scene_props, [left, right], reference),
    })
  const section_baselines = new Map<
    string,
    {
      keys: string
      tracker: ReturnType<typeof track_settings>
      accessors: Record<string, Accessor>
    }
  >()
  const scene_section = (
    name: string,
    rows: readonly Row[],
    accessors: Record<string, Accessor> = {},
    extra_keys: (keyof StructureSettings)[] = [],
  ) => {
    const keys: string[] = [...extra_keys]
    for (const current of rows) {
      if (current.pair) {
        accessors[current.key] = scene_pair(current.key, current.pair.key)
      } else if (current.get && current.set) {
        accessors[current.key] = { get: current.get, set: current.set }
      } else keys.push(current.key)
    }
    const read_values = () => {
      const values = own_fields(scene_props, keys)
      for (const [key, accessor] of Object.entries(accessors)) values[key] = accessor.get()
      return values
    }
    const section_keys = [...keys, ...Object.keys(accessors)].join(`,`)
    let baseline = section_baselines.get(name)
    if (!baseline || baseline.keys !== section_keys) {
      baseline = {
        keys: section_keys,
        tracker: track_settings(read_values, `initial`),
        accessors,
      }
      section_baselines.set(name, baseline)
    }
    const { tracker } = baseline
    const reset_keys = (requested_keys: readonly string[]) => {
      if (requested_keys.includes(`site_tensor`)) settings_history.clear()
      const reference = tracker.snapshot(requested_keys)
      for (const key of requested_keys) {
        const accessor = baseline.accessors[key]
        if (accessor) accessor.set(reference[key])
      }
      const scene_keys = requested_keys.filter((key) => !baseline.accessors[key])
      restore_fields(scene_props, scene_keys, reference)
    }
    return {
      changed_keys: tracker.changed_keys,
      labels: INITIAL_SETTINGS_LABELS,
      on_reset_key: (key: string) => reset_keys([key]),
      on_reset: () => reset_keys(tracker.changed_keys),
      setting_metadata: structure_setting_metadata,
    }
  }

  const controls_id = $props.id()
  const multi_view_hint_id = `multi-view-hint-${controls_id}`
  let multi_view_blocked = $derived(Boolean(multi_view_unavailable_reason) && !multi_view)

  // Selective-dynamics coloring needs at least one site declaring the property (POSCAR
  // "Selective dynamics" block); without it every atom would land in one `unknown` bucket.
  let color_mode_options = $derived(
    get_atom_color_mode_options(structure, Boolean(sym_data), colorable_property_keys),
  )

  // A newly loaded structure may not carry the property being colored by, in which case
  // the mode drops back to element colors.
  $effect(() => {
    if (
      atom_color_config.mode === `property` &&
      !colorable_property_keys.includes(atom_color_config.property_key)
    ) {
      set_atom_coloring({ mode: `property`, property_key: atom_color_config.property_key })
    }
  })

  // Zone-axis camera: [uvw] is a direct-lattice direction, (hkl) a reciprocal one, so both
  // need a lattice — molecules have no crystallographic directions to look down.
  let zone_axis_indices = $state<Vec3>([0, 0, 1])
  let zone_axis_mode = $state<ZoneAxisMode>(`uvw`)
  let lattice_matrix = $derived(
    structure && `lattice` in structure ? structure.lattice.matrix : null,
  )

  // Resolved eagerly, not on click, so a degenerate (or in hkl mode singular) cell disables the
  // button and says why instead of throwing; the message clears when indices or mode change.
  let zone_axis = $derived.by(() => {
    // Molecules have no crystallographic directions; the button's own title already says so
    if (!lattice_matrix) return { direction: null, error: `` }
    // The indices can be set programmatically to anything, which would otherwise grey the
    // button out with no reason given.
    if (!is_valid_zone_axis(zone_axis_indices)) {
      const error = `${zone_axis_mode} indices must be finite and not all zero`
      return { direction: null, error }
    }
    try {
      const indices = [...zone_axis_indices] as Vec3
      return {
        direction: zone_axis_direction(lattice_matrix, indices, zone_axis_mode),
        error: ``,
      }
    } catch (exc) {
      return { direction: null, error: to_error(exc).message }
    }
  })
  // The scene clears this as it starts the flight, so re-clicking the same axis flies again
  const fly_to_zone_axis = () => {
    if (zone_axis.direction) fly_to_request = zone_axis.direction
  }

  // Unique majority elements, for polyhedra center toggles: compute_polyhedra never uses
  // minority occupancies of disordered sites as centers.
  let previous_elements: { topology: object; elements: ElementSymbol[] } | undefined
  let structure_elements = $derived.by(() => {
    const topology = structure && snapshot_topologies.get(structure)
    if (topology && topology === previous_elements?.topology) return previous_elements.elements
    const elements = new Set<ElementSymbol>()
    const columns = structure && numeric_sites.get(structure)
    if (columns) {
      for (const number of new Set(columns.numbers)) {
        const element = element_from_atomic_number(number)
        if (element) elements.add(element)
      }
    } else
      for (const site of structure?.sites ?? []) {
        const element = get_majority_element(site)
        if (element) elements.add(element)
      }
    const sorted = [...elements].toSorted()
    previous_elements = topology ? { topology, elements: sorted } : undefined
    return sorted
  })

  // === Pair cutoffs: per-pair bond length ranges of the pair_cutoffs strategy ===
  // Unset, the rows are the defaults the scene bonds with; the first edit stores them
  const pair_cutoffs = $derived(
    scene_props.bonding_options?.pair_cutoffs?.pair_cutoffs ??
      default_pair_cutoffs(structure ? site_elements(structure) : []),
  )
  const set_pair_cutoffs = (entries: [string, readonly [number, number]][]): void => {
    const by_strategy = scene_props.bonding_options ?? {}
    const options = { ...by_strategy.pair_cutoffs, pair_cutoffs: Object.fromEntries(entries) }
    update_scene({ bonding_options: { ...by_strategy, pair_cutoffs: options } })
  }
  const cutoff_elements = (key: string): [string, string] => {
    const [elem_a = ``, elem_b = ``] = key.split(`-`).map((part) => part.trim())
    return [elem_a, elem_b]
  }
  // a pair in canonical (sorted) order, as read_pair_cutoffs compares them
  const sorted_pair = (elements: string[]): string => elements.toSorted().join(`-`)
  // A rename onto a pair another row names is refused: read_pair_cutoffs rejects duplicates,
  // and the scene would stop bonding over it
  function rename_cutoff_pair(key: string, elements: string[]) {
    const renamed = sorted_pair(elements)
    const entries = Object.entries(pair_cutoffs)
    const taken = entries.some(
      ([other]) => other !== key && sorted_pair(cutoff_elements(other)) === renamed,
    )
    if (!taken)
      set_pair_cutoffs(
        entries.map(([other, range]) => [other === key ? renamed : other, range]),
      )
  }
  // An edited bound keeps the range valid (0 <= min <= max, max > 0) by moving the other one,
  // since the scene's validation rejects any other range; a blank or non-numeric entry is no edit
  function set_cutoff_bound(key: string, bound: `min` | `max`, value: number) {
    const range = pair_cutoffs[key]
    if (!range || !Number.isFinite(value)) return
    const next: [number, number] =
      bound === `min`
        ? [Math.max(0, value), Math.max(range[1], value)]
        : [Math.min(range[0], Math.max(0, value)), Math.max(value, 0.01)]
    set_pair_cutoffs(Object.entries({ ...pair_cutoffs, [key]: next }))
  }
  // The first element pair of the structure no row names yet, unlike pairs first
  const next_cutoff_pair = $derived.by((): [ElementSymbol, ElementSymbol] | undefined => {
    const named = new Set(
      Object.keys(pair_cutoffs).map((key) => sorted_pair(cutoff_elements(key))),
    )
    for (const elem_a of structure_elements)
      for (const elem_b of structure_elements)
        if (elem_a < elem_b && !named.has(`${elem_a}-${elem_b}`)) return [elem_a, elem_b]
    const same = structure_elements.find((elem) => !named.has(`${elem}-${elem}`))
    return same && [same, same]
  })
  const add_cutoff_pair = ([elem_a, elem_b]: [ElementSymbol, ElementSymbol]) =>
    set_pair_cutoffs([
      ...Object.entries(pair_cutoffs),
      [`${elem_a}-${elem_b}`, default_pair_cutoff(elem_a, elem_b)],
    ])

  // An enabled polyhedra center is not excluded and is force-included or rendered. Configured
  // intent keeps the checkbox reversible: a force-included element the CN/geometry filters
  // can't render still shows checked, so the user can toggle it back off.
  const is_polyhedra_center_enabled = (element: string): boolean => {
    const excluded = scene_props.polyhedra_excluded_elements ?? []
    const included = scene_props.polyhedra_included_elements ?? []
    return (
      !excluded.includes(element) &&
      (included.includes(element) || polyhedra_rendered_elements.includes(element))
    )
  }

  // Enabled centers get excluded; disabled ones force-included (which also bypasses the
  // automatic hiding of spectator cations like Li/Na/Ba).
  function toggle_polyhedra_element(element: string) {
    const excluded = scene_props.polyhedra_excluded_elements ?? []
    const included = scene_props.polyhedra_included_elements ?? []
    const enabled = is_polyhedra_center_enabled(element)
    update_scene({
      polyhedra_excluded_elements: enabled
        ? [...new Set([...excluded, element])]
        : excluded.filter((entry) => entry !== element),
      polyhedra_included_elements: enabled
        ? included.filter((entry) => entry !== element)
        : [...new Set([...included, element])],
    })
  }

  // Species in the collected trajectory stream, for the trail filter. A Li-ion conductor
  // wants Li trails and not the framework, so narrowing this is usually the first move.
  let trail_elements = $derived([...new Set(trajectory_position_stream?.elements)].toSorted())
  // A null filter means "every species", which is also the state the checkboxes start in
  const is_trail_element_on = (element: ElementSymbol): boolean =>
    scene_props.trajectory_line_elements?.includes(element) ?? true

  function toggle_trail_element(element: ElementSymbol) {
    const current = scene_props.trajectory_line_elements ?? trail_elements
    update_scene({
      trajectory_line_elements: is_trail_element_on(element)
        ? current.filter((elem) => elem !== element)
        : [...current, element],
    })
  }

  const hex_color_pattern = /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i
  const color_mix_pattern =
    /^color-mix\(in srgb,\s*(?<hex>#[0-9a-f]{3}(?:[0-9a-f]{3})?)\s+(?<pct>\d+(?:\.\d+)?)%,\s*transparent\)$/i

  const as_hex_color = (color: string | undefined, fallback: string): string =>
    color?.match(hex_color_pattern)?.[0] ?? fallback
  // An empty color default (site_label_color) follows the theme's text color, so the swatch
  // shows that instead of a stand-in. Display only: nothing is stored until the user picks.
  const theme_text = resolve_css_color(() => controls_pane, {
    css_var: `--text-color`,
    fallback: `#808080`,
  })
  const theme_text_hex = $derived(css_color_to_hex(theme_text.current, `#808080`))

  // Every unparsable background (`transparent` included) reports zero opacity, so a picked hex
  // would be lost the moment the slider bottoms out. `remembered_hex` carries it across.
  const parse_label_bg_color = (
    color: string | undefined,
    remembered_hex: string,
  ): { hex_color: string; opacity: number } => {
    const color_mix = color?.match(color_mix_pattern)
    if (color_mix) {
      return { hex_color: color_mix[1], opacity: clamp(Number(color_mix[2]), 0, 100) / 100 }
    }
    const hex_color = color?.match(hex_color_pattern)?.[0]
    return hex_color === undefined
      ? { hex_color: remembered_hex, opacity: 0 }
      : { hex_color, opacity: 1 }
  }

  // Label colors are CSS strings the scene owns, derived not mirrored: only the hex behind a
  // fully transparent background lives here, seeded once from the mount-time color.
  let site_label_bg_hex = $state(
    untrack(() => parse_label_bg_color(scene_props.site_label_bg_color, `#000000`).hex_color),
  )
  let site_label_bg = $derived(
    parse_label_bg_color(scene_props.site_label_bg_color, site_label_bg_hex),
  )
  const set_site_label_bg = (hex_color: string, opacity: number): void => {
    site_label_bg_hex = hex_color
    // Fully transparent round-trips as `transparent`, else merely touching the slider rewrites
    // that default into an equivalent color-mix nobody asked for.
    update_scene({
      site_label_bg_color:
        opacity === 0
          ? `transparent`
          : `color-mix(in srgb, ${hex_color} ${format_num(opacity, `.1~%`)}, transparent)`,
    })
  }
  // The swatch, the opacity slider and the two reset accessors all pair the same getter with the
  // same setter. Naming each pair once stops a change to one from desynchronising the others.
  const get_label_bg_hex = (): string => site_label_bg.hex_color
  const set_label_bg_hex = (hex_color: string): void =>
    set_site_label_bg(hex_color, site_label_bg.opacity)
  const get_label_bg_opacity = (): number => site_label_bg.opacity
  const set_label_bg_opacity = (opacity: number | undefined): void =>
    set_site_label_bg(site_label_bg.hex_color, opacity ?? 0)

  // Collect available vector property keys from the structure
  let available_vector_keys = $derived(structure ? get_structure_vector_keys(structure) : [])
  const is_key_visible = (key: string): boolean =>
    scene_props.vector_configs?.[key]?.visible !== false

  let any_vectors_visible = $derived(available_vector_keys.some(is_key_visible))
  // One toggle, swatch and scale per category, not per component: spin output alone carries
  // a key per (s, l, m) multipole
  let vector_groups = $derived(
    [...group_vector_keys(available_vector_keys)].map(([category, keys]) => ({
      category,
      keys,
      label: capitalize(category.replaceAll(`_`, ` `)),
    })),
  )

  function update_vector_configs(keys: readonly string[], patch: VectorLayerConfig) {
    const configs = scene_props.vector_configs
    update_scene({
      vector_configs: {
        ...configs,
        ...Object.fromEntries(keys.map((key) => [key, { ...configs?.[key], ...patch }])),
      },
    })
  }
  // Track each row's raw fields so explicit defaults remain resettable to omitted values.
  // Keep other rows' edits when removing a config created by this row.
  const vector_accessors = (
    prefix: string,
    fields: (keyof VectorLayerConfig)[],
  ): Record<string, Accessor> =>
    Object.fromEntries(
      vector_groups.map(({ category, keys }) => {
        const initial = scene_props.vector_configs
        const initial_present = Object.hasOwn(scene_props, `vector_configs`)
        return [
          `${prefix}:${category}`,
          local({
            get: () =>
              keys.map((key) => own_fields(scene_props.vector_configs?.[key] ?? {}, fields)),
            set: (references) => {
              const configs = { ...scene_props.vector_configs }
              for (const [key_idx, key] of keys.entries()) {
                const initial_config = initial?.[key]
                const config = { ...configs[key] }
                restore_fields(config, fields, references[key_idx])
                if (Object.keys(config).length || initial_config) configs[key] = config
                else if (Object.hasOwn(initial ?? {}, key))
                  Reflect.set(configs, key, initial_config)
                else Reflect.deleteProperty(configs, key)
              }
              if (Object.keys(configs).length || initial)
                update_scene({ vector_configs: configs })
              else if (initial_present) update_scene({ vector_configs: initial })
              else Reflect.deleteProperty(scene_props, `vector_configs`)
            },
          }),
        ]
      }),
    )

  function update_label_offset(axis_idx: number, value: number) {
    const offset = scene_props.site_label_offset ?? DEFAULTS.structure.site_label_offset
    update_scene({ site_label_offset: offset.with(axis_idx, value) as Vec3 })
  }

  // Cell styling/tiling needs a lattice; image atoms and cell reduction need periodicity.
  let has_lattice = $derived(has_lattice_matrix(structure))
  let periodic = $derived(has_usable_lattice(structure) && is_periodic(structure))
  const tensor_keys = $derived(site_tensor_keys(structure))
  const tensor = $derived(scene_props.site_tensor)
  const settings_history = $derived(tensor_settings_history(scene_props))
  const has_adps = $derived(!tensor && Boolean(structure?.sites?.some(site_adp)))
  function update_tensor(patch: Partial<SiteTensorSettings>) {
    if (tensor) update_scene({ site_tensor: { ...tensor, ...patch } })
  }

  // Applied on Enter/blur: per keystroke, the `3` of `3x1x1` started a 27-tile build
  let supercell_draft = $derived(supercell_scaling)
  let supercell_input_valid = $derived(is_valid_supercell_input(supercell_draft))

  // Ordering disordered sites: supercell and seed of the next sampling, and why the last failed
  let order_scaling = $state(`2x2x2`)
  let order_seed = $state(0)
  // cleared when the structure changes, so an old failure never labels a new input
  let order_error = $derived.by(() => {
    void structure
    return ``
  })
  let order_scaling_valid = $derived(is_valid_supercell_input(order_scaling))
  const run_order_disorder = () => {
    try {
      order_disorder?.(order_scaling, order_seed)
      order_error = ``
    } catch (exc) {
      order_error = to_error(exc).message
    }
  }

  // Rotation is stored in radians; the sliders show degrees in [0, 360)
  const wrap_degrees = (degrees: number): number => ((degrees % 360) + 360) % 360
  let rotation_degrees = $derived(
    scene_props.rotation?.map((rad) => wrap_degrees(to_degrees(rad))) ?? [0, 0, 0],
  )

  function update_rotation(axis_idx: number, degrees: number) {
    const radians = to_radians(wrap_degrees(clamp(degrees, 0, 360)))
    update_scene({
      rotation: (scene_props.rotation ?? [0, 0, 0]).with(axis_idx, radians) as Vec3,
    })
  }

  // Appearance starts open; camera and scene are set-once topics, so stay folded. Conditional
  // groups open when present, since they only render when the data makes them relevant.
  let open_groups = $state({ appearance: true, camera: false, scene: false })
  let has_overlays = $derived(
    Boolean(displacement_summary) || trajectory_position_stream !== undefined,
  )
  // Collapsed groups still need to say what is inside them, so each summary carries a hint
  let camera_summary = $derived(
    `${scene_props.camera_projection ?? DEFAULTS.structure.camera_projection}${
      (scene_props.auto_rotate ?? 0) > 0 ? `, auto-rotating` : ``
    }`,
  )

  // Settings sections with their reset trackers. Built in the script and evaluated once here, so each reset
  // baseline is the mount snapshot even though the pane's contents mount on first open.
  let sections = $derived({
    visibility: scene_section(
      `Visibility`,
      [...visibility_rows, ...visibility_mode_rows],
      vector_accessors(`vector_config`, [`visible`, `color`]),
    ),
    atoms: scene_section(`Atoms`, atom_rows, {
      color_scheme: local({ get: () => color_scheme, set: (value) => (color_scheme = value) }),
      atom_color_mode: atom_coloring,
      atom_color_scale: local({ get: get_atom_color_scale, set: set_atom_color_scale }),
      atom_color_property_key: atom_coloring,
    }),
    tensors: scene_section(`Site tensors`, [], {}, [`site_tensor`]),
    bonds: scene_section(`Bonds`, bond_rows, {}, [`bonding_options`]),
    polyhedra: scene_section(`Polyhedra`, polyhedra_rows, {
      polyhedra_centers: scene_pair(
        `polyhedra_excluded_elements`,
        `polyhedra_included_elements`,
      ),
    }),
    labels: scene_section(
      `Labels`,
      label_rows,
      {
        // One CSS string, two controls, a key each: else an opacity edit would offer a reset
        // on the swatch
        site_label_bg_hex: local({ get: get_label_bg_hex, set: set_label_bg_hex }),
        site_label_bg_opacity: local({ get: get_label_bg_opacity, set: set_label_bg_opacity }),
      },
      [`site_label_offset`],
    ),
    site_vectors: scene_section(
      `Site vectors`,
      vector_rows,
      vector_accessors(`vector_scale`, [`scale`]),
    ),
    cell: scene_section(`Cell`, cell_rows, {
      supercell_scaling: local({
        get: () => supercell_scaling,
        set: (value) => (supercell_scaling = value),
      }),
      ...(periodic && {
        cell_type: local({ get: () => cell_type, set: (value) => (cell_type = value) }),
      }),
    }),
    view: scene_section(
      `View`,
      view_rows,
      { multi_view: local({ get: () => multi_view, set: (value) => (multi_view = value) }) },
      [`rotation`],
    ),
    pointer: scene_section(`Pointer sensitivity`, pointer_rows),
    background: scene_section(`Background`, [], {
      background_color: local({
        get: () => background_color,
        set: (value) => (background_color = value),
      }),
      background_opacity: local({
        get: () => background_opacity,
        set: (value) => (background_opacity = value),
      }),
    }),
    lighting: scene_section(`Lighting`, lighting_rows),
    displacement: scene_section(`Displacement Overlay`, displacement_rows),
    trails: scene_section(`Trajectory Trails`, [trail_toggle_row, ...trail_rows], {}, [
      `trajectory_line_trail_frames`,
      `trajectory_line_elements`,
    ]),
  })
  untrack(() => sections)
</script>

<!-- Declared outside <ControlPane> so they are template snippets, not props of the pane -->
{#snippet enum_options(key: StructureSettingKey)}
  {#each Object.entries(SETTINGS_CONFIG.structure[key].enum ?? {}) as [value, label] (value)}
    <option {value}>{label}</option>
  {/each}
{/snippet}

<!-- One checkbox chip per element (polyhedra centers, trail species) -->
{#snippet element_chips(
  key: SettingKey,
  label: string,
  elements: readonly ElementSymbol[],
  is_on: (element: ElementSymbol) => boolean,
  toggle: (element: ElementSymbol) => void,
  tip?: string,
)}
  <div class="setting" {...setting_row(key, tip)}>
    <span>{label}</span>
    <div class="chip-row">
      {#each elements as element (element)}
        <label>
          <input type="checkbox" checked={is_on(element)} onchange={() => toggle(element)} />
          {element}
        </label>
      {/each}
    </div>
  </div>
{/snippet}

{#snippet setting_rows(rows: readonly Row[])}
  {#each rows as current (current.key)}
    {const { key, label, step, aria_label, pair } = $derived(current)}
    {#if current.when?.() ?? true}
      {const schema = $derived(SETTINGS_CONFIG.structure[key])}
      {const set = $derived((value: unknown) => set_row_value(current, value))}
      {#if typeof schema.value === `number`}
        <NumberRangeInput
          data-key={key}
          {label}
          {...number_range_props(schema, step)}
          bind:value={() => row_value(current) as number | undefined, set}>
          {label}
        </NumberRangeInput>
      {:else if schema.kind === `color_scale`}
        <label {...setting_row(key)}>
          <span>{label}</span>
          <ColorScaleSelect
            bind:value={() => row_value(current) as ColorScale, set}
            style="min-width: 0; border: none" />
        </label>
      {:else if !schema.enum && typeof schema.value !== `boolean`}
        <ColorInput
          {...setting_row(key)}
          {label}
          value={css_color_to_hex(
            row_value(current) as string | undefined,
            as_hex_color(String(schema.value), theme_text_hex),
          )}
          labels={{ picker: aria_label ?? label, hex: `${aria_label ?? label} hex` }}
          on_commit={set} />
      {:else if pair}
        <!-- a ColorInput is a fieldset, which neither a label nor a span may hold -->
        <div class="setting" {...setting_row(key)}>
          <span><label for="{controls_id}-{key}">{label}</label></span>
          <div class="ctrl-pair">
            <select id="{controls_id}-{key}" bind:value={() => row_value(current), set}>
              {@render enum_options(key)}
            </select>
            {#if pair.when()}
              <ColorInput
                label={null}
                aria-label={pair.label}
                value={css_color_to_hex(
                  scene_value(pair.key) as string | undefined,
                  `#000000`,
                )}
                labels={{ picker: pair.label, hex: `${pair.label} hex` }}
                on_commit={(value) => update_scene({ [pair.key]: value })} />
            {/if}
          </div>
        </div>
      {:else}
        {const disabled_reason = $derived(current.disabled_reason?.())}
        <label
          {...setting_row(key, disabled_reason)}
          class={{ disabled: Boolean(disabled_reason) }}>
          <span>{label}</span>
          <span class="ctrl-pair">
            {#if schema.enum}
              <select
                bind:value={() => row_value(current), set}
                disabled={Boolean(disabled_reason)}>
                {@render enum_options(key)}
              </select>
            {:else}
              <input type="checkbox" bind:checked={() => Boolean(row_value(current)), set} />
            {/if}
          </span>
        </label>
      {/if}
    {/if}
  {/each}
{/snippet}

<ControlPane
  bind:controls_open
  bind:pane={controls_pane}
  resize="both"
  pane_class="controls-pane"
  toggle_class="structure-controls-toggle"
  pane_style="--pane-max-height: var(--struct-pane-max-height, 70vh); --pane-padding: 0 1ex; --settings-pack-min: 11em;"
  toggle_style=""
  toggle_props={{
    title: controls_open ? `` : `Structure controls`,
    ...toggle_props,
    'aria-label': toggle_props?.[`aria-label`] ?? `Structure controls`,
  }}
  {pane_props}
  {...rest}>
  <SettingsSearch trigger="icon">
    <!-- Toolbar row the collapsed search magnifier pins to the right end of, so it never sits
      on top of the first group's header. Reset view is hoisted out of the Camera group: the
      one action people reach for repeatedly should not sit behind a disclosure triangle -->
    <div class="pane-toolbar">
      {#if on_reset_camera}
        <button
          type="button"
          class="reset-camera"
          title={RESET_VIEW_TITLE}
          aria-keyshortcuts={SHORTCUTS.reset_camera.keys}
          onclick={on_reset_camera}>
          <Icon icon={Reset} />
          <span>Reset view</span>
        </button>
      {/if}
    </div>
    {@render controls_extra?.()}
    {#if volumetric_data?.length}
      {const slice_choices = $derived(
        slice_volumes ?? slice_sources(volumetric_data, volume_provider?.slice),
      )}
      <SettingsGroup
        title="Volumetric data"
        open
        subtitle={
          {
            structure: `isosurface`,
            slice: `cross-section`,
            split: `isosurface + cross-section`,
          }[display_mode]
        }>
        {#if display_mode !== `structure` && slice_settings && slice_choices.length}
          {#await
            import('#lib/isosurface/VolumeSliceControls.svelte') then {
              default: VolumeSliceControls,
            }
          }
            <VolumeSliceControls
              bind:settings={slice_settings}
              volumes={slice_choices}
              bind:active_volume_id
              show_plane_toggle={display_mode === `split`} />
          {:catch error}
            <p role="alert">Cross-section controls failed to load: {error.message}</p>
          {/await}
        {/if}
        {#if display_mode !== `slice` && isosurface_settings}
          {#await
            import('#lib/isosurface/IsosurfaceControls.svelte') then {
              default: IsosurfaceControls,
            }
          }
            <IsosurfaceControls
              {volume_provider}
              bind:settings={isosurface_settings}
              bind:volumes={volumetric_data}
              bind:active_volume_id />
          {:catch error}
            <p role="alert">Isosurface controls failed to load: {error.message}</p>
          {/await}
        {/if}
      </SettingsGroup>
    {/if}

    <SettingsGroup title="Appearance" bind:open={open_groups.appearance}>
      {#key available_vector_keys.join(`\0`)}
        <SettingsSection title="Visibility" layout="grid" {...sections.visibility}>
          <div class="toggle-grid">
            {@render setting_rows(visibility_rows)}
            {#each vector_groups as { category, keys, label }, group_idx (category)}
              {const group_visible = $derived(keys.some(is_key_visible))}
              {const color = $derived(scene_props.vector_configs?.[keys[0]]?.color)}
              {const description = $derived(
                `Visibility and color of ${label} vectors${keys.length > 1 ? ` (${keys.length} components)` : ``}`,
              )}
              <label data-key={`vector_config:${category}`} data-description={description}>
                <input
                  type="checkbox"
                  checked={group_visible}
                  onchange={() => update_vector_configs(keys, { visible: !group_visible })} />
                <input
                  class="swatch"
                  type="color"
                  aria-label={`${label} color`}
                  value={color ?? VECTOR_PALETTE[group_idx % VECTOR_PALETTE.length]}
                  onchange={(evt) =>
                    update_vector_configs(keys, { color: evt.currentTarget.value })
                  } />
                <span {@attach tooltip({ content: description })}>{label}</span>
                {#if color != null}
                  <button
                    type="button"
                    class="clear-color"
                    aria-label={`Reset ${label} color to default`}
                    onclick={() => update_vector_configs(keys, { color: null })}>
                    ×
                  </button>
                {/if}
              </label>
            {/each}
          </div>
          {@render setting_rows(visibility_mode_rows)}
        </SettingsSection>
      {/key}

      <SettingsSection title="Atoms" layout="grid" {...sections.atoms}>
        {@render setting_rows(atom_rows)}
        <label {...setting_row(`color_scheme`)}>
          <span>Color scheme</span>
          <Select
            options={[...ELEMENT_COLOR_SCHEME_NAMES]}
            mode="single"
            min_select={1}
            bind:value={color_scheme}
            li_option_props={{ style: `padding: 3pt 6pt;` }}
            li_selected_props={{ style: `background-color: transparent;` }}
            ul_selected_props={{ style: `display: contents;` }}
            input_props={{ style: `flex: none; min-width: 0; width: 0; opacity: 0;` }}
            style="min-width: 0; border: none"
            aria-label="Color scheme">
            {#snippet children({ option })}
              <div class="scheme-option">
                {option}
                <!-- common elements preview the scheme -->
                <div class="scheme-swatches">
                  {#each [`H`, `C`, `N`, `O`] as elem (elem)}
                    <div style:background={scheme_colors(option)[elem]}></div>
                  {/each}
                </div>
              </div>
            {/snippet}
          </Select>
        </label>
        <label {...setting_row(`atom_color_mode`)}>
          <span>Color by</span>
          <select
            value={atom_color_config.mode}
            onchange={(event) =>
              set_atom_coloring({ mode: event.currentTarget.value as AtomColorMode })
            }>
            {#each color_mode_options as [value, label, unavailable] (value)}
              <option
                {value}
                disabled={Boolean(unavailable)}
                title={unavailable ?? undefined}
                aria-describedby={unavailable ? `${controls_id}-${value}-hint` : undefined}>
                {unavailable ? `${label} — ${unavailable}` : label}
              </option>
            {/each}
            <!-- a host's own coloring (local order, displacements) is not a mode to pick, but
              the select names it while it is active instead of going blank -->
            {#if atom_color_config.mode === `custom`}
              <option value="custom">{atom_color_config.label ?? `Custom`}</option>
            {/if}
          </select>
        </label>
        {#each color_mode_options as [value, label, unavailable] (value)}
          {#if unavailable}
            <small id={`${controls_id}-${value}-hint`} class="setting-hint">
              {label}: {unavailable}
            </small>
          {/if}
        {/each}
        {#if atom_color_config.mode === `property` && colorable_property_keys.length > 0}
          <label {...setting_row(`atom_color_property_key`)}>
            <span>Property</span>
            <select
              value={atom_color_config.property_key}
              onchange={(event) =>
                set_atom_coloring({
                  mode: `property`,
                  property_key: event.currentTarget.value,
                })
              }>
              {#each colorable_property_keys as key (key)}
                <option value={key}>{key}</option>
              {/each}
            </select>
          </label>
        {/if}
        {#if atom_color_config.mode !== `element`}
          <label {...setting_row(`atom_color_scale`)}>
            <span>Color scale</span>
            <ColorScaleSelect
              bind:value={get_atom_color_scale, set_atom_color_scale}
              color_bar={{ tick_labels: 0, wrapper_style: `width: 100%;` }}
              style="min-width: 0; border: none"
              aria-label="Color scale" />
          </label>
        {/if}
      </SettingsSection>

      {#if tensor_keys.length || tensor}
        <SettingsSection title="Site tensors" layout="grid" {...sections.tensors}>
          <label {...setting_row(`site_tensor`)}>
            <span>Tensor property</span>
            <select
              value={tensor?.key ?? ``}
              onchange={({ currentTarget: { value } }) =>
                update_scene({
                  site_tensor: select_tensor(tensor, value, false, settings_history),
                })
              }>
              <option value="">Off</option>
              {#if tensor && !tensor_keys.includes(tensor.key)}
                <option disabled value={tensor.key}>{tensor.key} (unavailable)</option>
              {/if}
              {#each tensor_keys as key (key)}
                <option value={key}>{tensor_title(key)}</option>
              {/each}
            </select>
          </label>
          {#if tensor}
            <div class="setting" {...setting_row(`tensor_color`)}>
              <span>{tensor.normalize_sites ? `Color` : `Color & scale`}</span>
              {#await import('./TensorColors.svelte') then { default: TensorColors }}
                <TensorColors {structure} {tensor} onchange={update_tensor} />
              {:catch error}
                <span role="alert">Tensor colors failed to load: {error.message}</span>
              {/await}
            </div>
            <NumberRangeInput
              data-key="tensor_opacity"
              label="Tensor opacity"
              min={0}
              max={1}
              step={0.01}
              title={description_for(`tensor_opacity`)}
              bind:value={
                () => tensor?.opacity ?? TENSOR_SHELL_OPACITY,
                (opacity) => update_tensor({ opacity })
              }>
              Shell opacity
            </NumberRangeInput>
            {#if !tensor.normalize_sites}
              <label {...setting_row(`tensor_scale`)}>
                <span>
                  Base scale (Å per {tensor_units(tensor, structure).source ?? `unit`})
                </span>
                <input
                  type="number"
                  placeholder="Auto"
                  min="0"
                  step="any"
                  value={tensor.scale}
                  onchange={({ currentTarget: input }) => {
                    if (input.validity.badInput || input.valueAsNumber <= 0)
                      input.value = String(tensor?.scale ?? ``)
                    else
                      update_tensor({ scale: input.value ? input.valueAsNumber : undefined })
                  }} />
              </label>
            {/if}
            {#await import('./TensorOptions.svelte') then { default: TensorOptions }}
              <TensorOptions
                keys={tensor_keys}
                {structure}
                {tensor}
                {settings_history}
                onchange={(site_tensor) => update_scene({ site_tensor })} />
            {:catch error}
              <p role="alert">Tensor options failed to load: {error.message}</p>
            {/await}
            <label {...setting_row(`tensor_axes`)}>
              <span>Principal axes</span>
              <input
                type="checkbox"
                checked={tensor.show_axes}
                onchange={({ currentTarget }) =>
                  update_tensor({ show_axes: currentTarget.checked })
                } />
            </label>
            <label {...setting_row(`tensor_anisotropy`)}>
              <span>Anisotropy only</span>
              <input
                type="checkbox"
                checked={tensor.anisotropy_only}
                onchange={({ currentTarget }) =>
                  update_tensor({ anisotropy_only: currentTarget.checked })
                } />
            </label>
          {/if}
        </SettingsSection>
      {/if}

      {#if scene_value(`show_bonds`) !== `never`}
        <SettingsSection title="Bonds" layout="grid" {...sections.bonds}>
          {@render setting_rows(bond_rows)}
          {#if scene_value(`bonding_strategy`) === `pair_cutoffs`}
            {const problem = $derived(read_pair_cutoffs(pair_cutoffs))}
            <div class="setting" {...setting_row(`bonding_options`)}>
              <span>Pairs (Å)</span>
              <div class="pair-cutoffs">
                {#each Object.entries(pair_cutoffs) as [key, [min, max]] (key)}
                  {const [elem_a, elem_b] = $derived(cutoff_elements(key))}
                  {const choices = $derived([
                    ...new Set([...structure_elements, elem_a, elem_b]),
                  ])}
                  <div>
                    {#each [elem_a, elem_b] as element, end (end)}
                      <select
                        aria-label="{end ? `Second` : `First`} element of {key}"
                        value={element}
                        onchange={(event) =>
                          rename_cutoff_pair(
                            key,
                            [elem_a, elem_b].with(end, event.currentTarget.value),
                          )
                        }>
                        {#each choices as choice (choice)}
                          <option value={choice}>{choice}</option>
                        {/each}
                      </select>
                    {/each}
                    {#each
                      [
                        [`min`, min],
                        [`max`, max],
                      ] as const as [bound, value] (bound)
                    }
                      <input
                        type="number"
                        aria-label="{key} {bound} (Å)"
                        min="0"
                        step="0.05"
                        {value}
                        onchange={(event) =>
                          set_cutoff_bound(key, bound, event.currentTarget.valueAsNumber)
                        } />
                    {/each}
                    <button
                      type="button"
                      aria-label="Remove {key}"
                      onclick={() =>
                        set_pair_cutoffs(
                          Object.entries(pair_cutoffs).filter(([other]) => other !== key),
                        )
                      }>
                      ×
                    </button>
                  </div>
                {/each}
                <button
                  type="button"
                  disabled={!next_cutoff_pair}
                  onclick={() => next_cutoff_pair && add_cutoff_pair(next_cutoff_pair)}
                  title={
                    next_cutoff_pair
                      ? `Add ${next_cutoff_pair.join(`-`)}`
                      : `Every element pair has a row`
                  }>
                  Add pair
                </button>
                {#if typeof problem === `string`}
                  <span class="setting-hint" role="alert">{problem}</span>
                {/if}
              </div>
            </div>
          {/if}
        </SettingsSection>
      {/if}

      {#if scene_value(`show_polyhedra`) !== `never`}
        <SettingsSection title="Polyhedra" layout="grid" {...sections.polyhedra}>
          {@render setting_rows(polyhedra_rows)}
          {#if structure_elements.length > 0}
            {@render element_chips(
              `polyhedra_centers`,
              `Centers`,
              structure_elements,
              is_polyhedra_center_enabled,
              toggle_polyhedra_element,
              `${description_for(`polyhedra_excluded_elements`)}. Force-including a spectator ` +
                `center (alkali or heavy alkaline-earth, e.g. Li, Na, Ba) may render its ` +
                `polyhedra truncated at cell boundaries.`,
            )}
          {/if}
        </SettingsSection>
      {/if}

      {#if scene_value(`show_site_labels`) || scene_value(`show_site_indices`)}
        <SettingsSection title="Labels" layout="grid" {...sections.labels}>
          {@render setting_rows(label_rows)}
          <ColorInput
            {...setting_row(`site_label_bg_hex`)}
            label="Background"
            labels={{
              picker: `Site label background color`,
              hex: `Site label background color hex`,
            }}
            bind:value={get_label_bg_hex, set_label_bg_hex} />
          <NumberRangeInput
            data-key="site_label_bg_opacity"
            min={0}
            max={1}
            step={0.01}
            title={description_for(`site_label_bg_opacity`)}
            bind:value={get_label_bg_opacity, set_label_bg_opacity}>
            Opacity
          </NumberRangeInput>
          <div class="setting" {...setting_row(`site_label_offset`)}>
            <span>Offset</span>
            <div class="axis-inputs">
              {#each [`X`, `Y`, `Z`] as axis, idx (axis)}
                <label>
                  {axis}
                  <input
                    type="number"
                    min="-1"
                    max="1"
                    step="0.1"
                    value={
                      scene_props.site_label_offset?.[idx] ??
                      DEFAULTS.structure.site_label_offset[idx]
                    }
                    oninput={(event) =>
                      update_label_offset(idx, Number(event.currentTarget.value))
                    } />
                </label>
              {/each}
            </div>
          </div>
        </SettingsSection>
      {/if}

      {#if available_vector_keys.length > 0 && any_vectors_visible}
        {#key available_vector_keys.join(`\0`)}
          <SettingsSection title="Site vectors" layout="grid" {...sections.site_vectors}>
            {@render setting_rows(vector_rows)}
            {#if vector_groups.length > 1}
              {#each
                vector_groups.filter(({ keys }) => keys.some(is_key_visible)) as {
                  category,
                  keys,
                  label,
                } (category)
              }
                {const description = $derived(
                  `Scale multiplier for ${label} arrows (applied on top of global scale)`,
                )}
                <NumberRangeInput
                  data-key={`vector_scale:${category}`}
                  data-description={description}
                  min={0.1}
                  max={5}
                  step={0.1}
                  title={description}
                  bind:value={
                    () => scene_props.vector_configs?.[keys[0]]?.scale ?? 1.0,
                    (scale) => update_vector_configs(keys, { scale: scale ?? 1.0 })
                  }>
                  <span>{label} scale</span>
                </NumberRangeInput>
              {/each}
            {/if}
          </SettingsSection>
        {/key}
      {/if}

      {#if has_lattice}
        <SettingsSection title="Cell" layout="grid" {...sections.cell}>
          {#if periodic}
            <label
              {...setting_row(
                `cell_type`,
                sym_data
                  ? description_for(`cell_type`)
                  : `Symmetry analysis required. Wait for analysis to complete.`,
              )}>
              <span>Cell type</span>
              <select bind:value={cell_type} disabled={!sym_data}>
                <option value="original">Original</option>
                <option value="conventional">Conventional</option>
                <option value="primitive">Primitive</option>
              </select>
            </label>
          {/if}
          <label {...setting_row(`supercell_scaling`)}>
            <span>Supercell</span>
            <input
              type="text"
              bind:value={supercell_draft}
              onchange={() => {
                if (supercell_input_valid) supercell_scaling = supercell_draft
              }}
              placeholder="1x1x1"
              style:border={supercell_input_valid ? undefined : `1px dashed red`}
              inputmode="text"
              autocomplete="off"
              spellcheck="false"
              aria-invalid={!supercell_input_valid}
              title={
                supercell_input_valid
                  ? `Valid supercell scaling: ${supercell_draft}`
                  : `Invalid format. Use "2x2x2", "3x1x2", or "2"`
              } />
          </label>
          {#if !supercell_input_valid}
            <small data-testid="supercell-input-error" class="control-error">
              Invalid format. Use patterns like "2x2x2", "3x1x2", or "2".
            </small>
          {/if}
          {@render setting_rows(cell_rows)}
          {#if order_disorder && periodic && structure && has_disordered_sites(structure)}
            <div class="setting" {...setting_row(`order_disorder`)}>
              <span>Order disorder</span>
              <span class="ctrl-pair">
                <input
                  type="text"
                  bind:value={order_scaling}
                  aria-label="Ordering supercell"
                  aria-invalid={!order_scaling_valid}
                  placeholder="2x2x2"
                  autocomplete="off"
                  spellcheck="false"
                  style:width="5em"
                  style:border={order_scaling_valid ? undefined : `1px dashed red`} />
                <input
                  type="number"
                  bind:value={order_seed}
                  step="1"
                  aria-label="Ordering seed"
                  title="Seed: the same seed gives the same ordering"
                  style:width="4em" />
                <button
                  type="button"
                  onclick={run_order_disorder}
                  disabled={!order_scaling_valid || !Number.isInteger(order_seed)}>
                  Order
                </button>
              </span>
            </div>
            {#if order_error}
              <small class="control-error">{order_error}</small>
            {/if}
          {/if}
          {#if ordering_report}
            <button
              type="button"
              aria-label="Copy ordering report"
              onclick={() => ordering_report && copy(ordering_report(), `ordering-report`)}>
              {copied.has(`ordering-report`) ? `Copied ✓` : `Copy ordering report`}
            </button>
          {/if}
        </SettingsSection>
      {/if}
    </SettingsGroup>

    <SettingsGroup title="Camera" bind:open={open_groups.camera} subtitle={camera_summary}>
      <SettingsSection title="View" layout="grid" {...sections.view}>
        {@render setting_rows(view_rows)}
        {#if multi_view_control_visible && display_mode === `structure`}
          <label {...setting_row(`multi_view`)} class={{ disabled: multi_view_blocked }}>
            <span>Multi-view grid</span>
            <input
              type="checkbox"
              bind:checked={multi_view}
              disabled={multi_view_blocked}
              aria-describedby={
                multi_view_unavailable_reason ? multi_view_hint_id : undefined
              } />
          </label>
          {#if multi_view_unavailable_reason}
            <small id={multi_view_hint_id} class="setting-hint">
              {multi_view_unavailable_reason}
            </small>
          {/if}
        {/if}
        <div class="rotation-axes" data-key="rotation">
          {#each AXIS_COLORS as [axis, color], idx (axis)}
            <NumberRangeInput
              min={0}
              max={360}
              step={1}
              title="{axis}-axis rotation in degrees"
              style={`--range-thumb-bg-override: ${color}`}
              bind:value={
                () => Math.round(rotation_degrees[idx]),
                (degrees) => update_rotation(idx, degrees ?? 0)
              }>
              <span style:color>{axis.toUpperCase()} rotation</span>
            </NumberRangeInput>
          {/each}
        </div>
        <!-- Two rows rather than one: the mode names are sentences ("Plane normal (hkl)") and
        sharing a row with the indices and the button truncated all three -->
        <div
          class="zone-axis"
          {...setting_row(
            `zone_axis`,
            lattice_matrix
              ? description_for(`zone_axis`)
              : `Needs a lattice — molecules have no crystallographic directions`,
          )}>
          <label>
            <span>Look down</span>
            <select
              bind:value={zone_axis_mode}
              aria-label="Zone axis index type"
              disabled={!lattice_matrix}>
              {#each Object.entries(ZONE_AXIS_MODE_LABELS) as [mode, mode_label] (mode)}
                <option value={mode}>{mode_label}</option>
              {/each}
            </select>
          </label>
          <div class="setting">
            <span>Indices</span>
            <span class="ctrl-pair">
              <MillerIndexInput
                bind:value={zone_axis_indices}
                label={zone_axis_mode}
                disabled={!lattice_matrix} />
              <button type="button" onclick={fly_to_zone_axis} disabled={!zone_axis.direction}>
                View
              </button>
            </span>
          </div>
          {#if zone_axis.error}
            <small class="control-error">{zone_axis.error}</small>
          {/if}
        </div>
      </SettingsSection>

      <SettingsSection title="Pointer sensitivity" layout="grid" {...sections.pointer}>
        {@render setting_rows(pointer_rows)}
      </SettingsSection>
    </SettingsGroup>

    <SettingsGroup title="Scene" bind:open={open_groups.scene}>
      <SettingsSection title="Background" layout="grid" {...sections.background}>
        <!-- Keep an unset background undefined until an edit, preserving the theme color. -->
        <ColorInput
          {...setting_row(`background_color`)}
          label="Color"
          value={as_hex_color(background_color, `#000000`)}
          labels={{ picker: `Background color`, hex: `Background color hex` }}
          on_commit={(color) => (background_color = color)} />
        <NumberRangeInput
          data-key="background_opacity"
          label="Opacity"
          {...number_range_props(SETTINGS_CONFIG.background_opacity, 0.02)}
          bind:value={background_opacity}>
          Opacity
        </NumberRangeInput>
      </SettingsSection>

      <SettingsSection title="Lighting" layout="grid" {...sections.lighting}>
        {@render setting_rows(lighting_rows)}
      </SettingsSection>
    </SettingsGroup>

    {#if has_overlays}
      <SettingsGroup title="Overlays" open>
        {#if displacement_summary}
          <SettingsSection
            title="Displacement Overlay"
            layout="grid"
            {...sections.displacement}>
            <!-- `!== null` (not truthiness) so the union discriminates: an empty error string
            would leave the else branch un-narrowed and rmsd possibly undefined -->
            {#if displacement_summary.error !== null}
              <small class="control-error">{displacement_summary.error}</small>
            {:else}
              <div class="readout">
                <span>
                  RMSD <strong>{format_num(displacement_summary.rmsd, `.4~f`)} Å</strong>
                </span>
                <span>
                  Max
                  <strong>
                    {format_num(displacement_summary.max_displacement, `.4~f`)} Å
                  </strong>
                </span>
              </div>
              {@render setting_rows(displacement_rows)}
            {/if}
          </SettingsSection>
        {/if}

        <!-- Only the trajectory viewer can collect a whole-run position stream, so this section
        is absent for plain structures rather than showing dead controls -->
        {#if trajectory_position_stream !== undefined}
          <SettingsSection title="Trajectory Trails" layout="grid" {...sections.trails}>
            {@render setting_rows([trail_toggle_row])}
            {#if trails_shown && trajectory_position_stream}
              {#if trail_elements.length > 1}
                {@render element_chips(
                  `trajectory_line_elements`,
                  `Species`,
                  trail_elements,
                  is_trail_element_on,
                  toggle_trail_element,
                )}
              {/if}
              {#if host_trail_shown === null}
                <NumberRangeInput
                  data-key="trajectory_line_trail_frames"
                  label="Trail length"
                  {...number_range_props(
                    SETTINGS_CONFIG.structure.trajectory_line_trail_frames,
                  )}
                  max={Math.max(1, trajectory_position_stream.n_frames)}
                  bind:value={
                    () => scene_props.trajectory_line_trail_frames,
                    (trajectory_line_trail_frames) =>
                      update_scene({ trajectory_line_trail_frames })
                  }>
                  Trail length <small>(0 = all)</small>
                </NumberRangeInput>
                {@render setting_rows(trail_rows)}
              {/if}
              {#if trajectory_lines_result}
                {const { point_count, segment_count, atom_count, max_segment_length } =
                  $derived(trajectory_lines_result)}
                <div class="readout">
                  <span>{format_num(atom_count, `.3~s`)} atoms</span>
                  <span>{format_num(point_count, `.3~s`)} vertices</span>
                  <span>{format_num(segment_count, `.3~s`)} segments</span>
                  <span
                    {@attach tooltip({
                      content:
                        `Longest drawn segment. With unwrapping on this stays at the scale of a ` +
                        `real per-step displacement; a value near a cell diagonal means the path ` +
                        `is jumping across the box.`,
                    })}>
                    max step <strong>{format_num(max_segment_length, `.3~f`)} Å</strong>
                  </span>
                </div>
              {/if}
            {:else if trails_shown}
              <Spinner text="Collecting trajectory positions..." style="margin: 4pt 0" />
            {/if}
          </SettingsSection>
        {/if}
      </SettingsGroup>
    {/if}

    <SettingsGroup
      title="Preferences"
      subtitle={persist_settings ? `saved in this browser` : `session only`}>
      <ExportDestination state={export_state} />
      <div class="settings-actions">
        <button type="button" onclick={copy_view_state} aria-label="Copy viewer settings JSON">
          {copied.has(`viewer-settings`) ? `Copied ✓` : `Copy JSON`}
        </button>
        <button
          type="button"
          onclick={download_view_state}
          aria-label="Download viewer settings JSON">
          Download JSON
        </button>
        <label class="import-settings">
          Import JSON
          <input
            type="file"
            accept=".json,application/json"
            aria-label="Import viewer settings JSON"
            onchange={import_view_state} />
        </label>
        <button
          type="button"
          class="reset-all-settings"
          onclick={reset_all_view_settings}
          aria-label="Reset all viewer settings to defaults">
          Reset all
        </button>
      </div>
      {#if settings_import_status}
        <small
          class={['settings-import-status', settings_import_status.error && `control-error`]}
          role={settings_import_status.error ? `alert` : `status`}>
          {settings_import_status.message}
        </small>
      {/if}
    </SettingsGroup>
  </SettingsSearch>
</ControlPane>

<style>
  /* Value tracks grow with typed numbers; sliders use the remaining space. */
  :global(.controls-pane) {
    /* Match DraggablePane's bottom resize gutter outside the scrolling content. */
    padding-block: 8px;
    --ctrl-label-w: 9.4em;
    --ctrl-value-w: minmax(6ch, max-content);
    --ctrl-cols: var(--ctrl-label-w) var(--ctrl-value-w) minmax(0, 1fr);
  }
  :global(.draggable-pane.controls-pane input[type='number']) {
    field-sizing: content;
    width: auto;
    min-width: 6ch;
    flex-shrink: 0;
  }
  :global(.controls-pane .settings-group > summary) {
    min-height: 1.8em;
    box-sizing: border-box;
  }
  :global(.controls-pane h4) {
    font-size: 0.95em;
    opacity: 0.75;
  }
  /* section titles: specific enough to beat SettingsSection's own margin without !important */
  :global(.controls-pane .settings-section-heading h4) {
    margin: 0 0 2pt;
  }
  /* as tall as the 1.8em search trigger, which it leaves room for on the right */
  .pane-toolbar {
    display: flex;
    align-items: center;
    min-height: 1.8em;
    padding-right: 2em;
  }
  /* it wraps all settings, which a host's .icon size (Sphinx's Furo theme) would hide */
  :global(.settings-search.icon) {
    width: auto;
    height: auto;
  }
  /* an open search field takes the top line itself, so an empty toolbar has nothing to hold */
  :global(.settings-search:has(> .search-field.open)) .pane-toolbar:empty {
    display: none;
  }
  .reset-camera {
    display: flex;
    align-items: center;
    gap: 5pt;
    padding: 1pt 6pt;
    cursor: pointer;
    border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
    border-radius: var(--border-radius, 3pt);
    background: color-mix(in srgb, currentColor 8%, transparent);
    color: inherit;
    /* host pages often style bare buttons larger than the pane's own text */
    font-family: inherit;
    font-size: 0.9em;
    &:hover {
      background: color-mix(in srgb, currentColor 16%, transparent);
    }
  }
  :is(
    .settings-actions,
    .import-settings,
    .toggle-grid label,
    .chip-row,
    .chip-row label,
    .ctrl-pair,
    .axis-inputs,
    .axis-inputs label,
    .readout,
    .scheme-option
  ) {
    display: flex;
    align-items: center;
  }
  .settings-actions {
    flex-wrap: wrap;
    gap: 4pt;
    button,
    .import-settings {
      font-family: inherit;
      font-size: inherit;
    }
  }
  /* a button-look label: the native file input's "No file chosen" text has no room here */
  .import-settings {
    position: relative;
    padding: 2pt 4pt;
    border-radius: var(--border-radius, 3pt);
    background: var(--btn-bg, rgba(0, 0, 0, 0.12));
    cursor: pointer;
    &:hover {
      background: var(--btn-bg-hover, rgba(0, 0, 0, 0.25));
    }
    &:focus-within {
      outline: 2px solid var(--accent-color, #4a9eff);
    }
    input {
      position: absolute;
      width: 1px;
      height: 1px;
      opacity: 0;
      pointer-events: none;
    }
  }
  /* Boolean toggles read faster as a wrapped two-column block than as one row each */
  .toggle-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(8.4em, 1fr));
    gap: 2pt 8pt;
    margin-bottom: 2pt;
    label {
      gap: 5pt;
      min-height: 1.7em;
      min-width: 0;
      /* a long label must not squeeze the checkbox (bare or in a schema row's .ctrl-pair),
         swatch or clear button: only the text span shrinks, to an ellipsis */
      > :is(input, button, .ctrl-pair) {
        flex-shrink: 0;
      }
      > span:not(.ctrl-pair) {
        min-width: 0;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
    }
    /* schema rows put the label first; in this block the checkbox leads */
    > label:has(> span:first-child) {
      flex-direction: row-reverse;
      justify-content: flex-end;
    }
  }
  .pair-cutoffs {
    display: grid;
    gap: 3pt;
    min-width: 0;
    justify-items: start;
    > div {
      display: grid;
      grid-template-columns: repeat(2, minmax(3.5em, auto)) repeat(2, minmax(0, 4.5em)) auto;
      gap: 3pt;
      align-items: center;
      width: 100%;
      > input {
        min-width: 0;
      }
    }
  }
  .chip-row {
    flex-wrap: wrap;
    gap: 2pt 8pt;
    label {
      gap: 4pt;
    }
  }
  /* Two controls sharing one row's control area (select + swatch, checkbox + swatch) */
  .ctrl-pair {
    gap: 6pt;
    min-width: 0;
    /* a packed checkbox row shrinks its label to an ellipsis, never the box */
    &:has(> input[type='checkbox']) {
      flex-shrink: 0;
    }
    select {
      flex: 1;
    }
  }
  .axis-inputs {
    gap: 6pt;
    label {
      gap: 3pt;
      min-width: 0;
    }
    input {
      min-width: 0;
    }
  }
  /* These wrappers sit one level below the section (they carry the classes tests select on),
     so SettingsSection's direct-child rules miss them and their rows opt in explicitly */
  .rotation-axes,
  .zone-axis {
    display: grid;
    gap: 4pt 0;
    /* global: the rotation rows are NumberRangeInput's own labels */
    > :global(:is(label, .setting)) {
      display: grid;
      grid-template-columns: var(--ctrl-cols);
      align-items: center;
      column-gap: var(--ctrl-gap, 7pt);
      min-height: 1.9em;
      > :nth-child(2):last-child {
        grid-column: 2 / -1;
      }
    }
  }
  /* the section's own range and number rules stop at its direct rows */
  .rotation-axes > :global(label) {
    > :global(input[type='number']) {
      margin-inline-start: 0;
    }
    > :global(input[type='range']) {
      width: 100%;
    }
  }
  /* one level below the section's rows, so the pane's grid-field spacing misses them */
  :is(.ctrl-pair, .zone-axis label) > select {
    min-width: 0;
    margin: 0;
  }
  .zone-axis button {
    padding: 1pt 6pt;
    cursor: pointer;
  }
  .readout {
    flex-wrap: wrap;
    gap: 2pt 10pt;
    opacity: 0.85;
  }
  .swatch {
    box-sizing: border-box;
    width: 2.4em;
    flex-shrink: 0;
    height: 1.5em;
    padding: 0;
    border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
    border-radius: 2pt;
    cursor: pointer;
  }
  .clear-color {
    display: inline-grid;
    place-items: center;
    box-sizing: border-box;
    width: 1.3em;
    height: 1.3em;
    padding: 0;
    border-radius: 50%;
    font-size: 0.8em;
    line-height: 1;
    cursor: pointer;
  }
  .scheme-option {
    gap: 6pt;
    justify-content: space-between;
  }
  .scheme-swatches {
    display: flex;
    gap: 3pt;
    div {
      width: 15px;
      height: 15px;
      border-radius: 2px;
    }
  }
  .control-error {
    color: var(--error-color, #e74c3c);
    font-size: 0.9em;
  }
  label.disabled {
    opacity: 0.6;
  }
  .setting-hint {
    color: var(--text-color-muted, color-mix(in srgb, currentColor 65%, transparent));
    line-height: 1.35;
  }
  input,
  select {
    min-width: 0;
  }
</style>
