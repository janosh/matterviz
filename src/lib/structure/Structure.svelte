<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import { SHORTCUTS } from '#lib/shortcuts.ts'
  import {
    get_image_source_idx,
    is_image_site,
    merge_site_properties,
    site_count,
  } from './site.ts'
  // Structure viewer: panes, toolbar, keyboard shortcuts, symmetry and the single/multi-view viewport
  // layout. Acquisition and parsing use the shared material loader.
  import type { ColorSchemeName } from '#lib/colors/index.ts'
  import { see_through_sidebar } from '#lib/colors/backdrop.svelte.ts'
  import { rgb } from 'd3-color'
  import { DEFAULT_PNG_DPI } from 'svelte-widgets/figure-export'
  import { normalize_show_controls } from '#lib/controls.ts'
  import type { ElementSymbol } from '#lib/element/index.ts'
  import EmptyState from 'svelte-widgets/EmptyState.svelte'
  import Icon from 'svelte-widgets/Icon.svelte'
  import {
    HeatmapMatrix,
    Close,
    TwoColumns,
    BrillouinZone,
    Reset,
    HeatmapTable as HeatmapTableIcon,
    ViewGrid,
  } from 'svelte-widgets/icons'
  import type SiteTable from './SiteTable.svelte'
  import { DOCKED_SCROLL_STYLE, has_site_data, load_site_table } from './site-table.ts'
  import DockedSidebar from 'svelte-widgets/DockedSidebar.svelte'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import Toast from 'svelte-widgets/Toast.svelte'
  import LiveMessage from 'svelte-widgets/LiveMessage.svelte'
  import TaskStatus from 'svelte-widgets/TaskStatus.svelte'
  import ViewerError from '#lib/layout/ViewerError.svelte'
  import ViewerNotices from '#lib/layout/ViewerNotices.svelte'
  import { ToastStore } from 'svelte-widgets/toast-queue'
  import { display_idx, parse_warnings_notice, plural } from '#lib/labels.ts'
  import { filename_slug } from 'svelte-widgets/export'
  import { chain_handlers, clamp, to_error } from 'svelte-widgets/utils'
  import { is_editable_event_target, shortcut_attrs } from 'svelte-widgets/shortcuts'
  import { key_walk_root, wheel_zoom_gate, webgpu_available } from '#lib/scene/index.ts'
  import { set_isosurface_error_handler } from '#lib/isosurface/context.ts'
  import { resolve_slice_plane, slice_cell_polygon } from '#lib/isosurface/slice.ts'
  import { create_volume_slice_settings } from '#lib/isosurface/slice-settings.ts'
  import type { VolumeSliceSettings } from '#lib/isosurface/slice-settings.ts'
  import {
    type IsosurfaceLayer,
    type IsosurfaceSettings,
    type VolumeProvider,
    type VolumeSource,
    normalize_active_volume_id,
    index_volumes,
    with_isosurface_defaults,
  } from '#lib/isosurface/types.ts'
  import { slice_sources } from '#lib/isosurface/provider.ts'
  import VolumeSliceView from '#lib/isosurface/VolumeSliceView.svelte'
  import { ViewerChrome, type Viewer3DProps } from '#lib/layout/index.ts'
  import { ToolbarMenu } from '#lib/overlays/index.ts'
  import { create_viewer_panes } from '#lib/overlays/viewer-panes.svelte.ts'
  import { DEFAULTS, type ShowBonds } from '#lib/settings.ts'
  import { resolve_isotopes } from './tensor-units.ts'
  import type { ImageAtomCompletion } from './pbc.ts'
  import {
    type TensorLayer,
    tensor_settings_history,
    site_tensor_keys,
    tensor_elements,
    tensor_title,
    tensor_visible,
  } from './site-tensors.ts'
  import { polyhedra_options_from } from './polyhedra.ts'
  import type { BondingOptions, BondingStrategy } from './bonding.ts'
  import {
    BONDING_STRATEGIES,
    strategy_bonding_options,
    validate_bonding_options,
  } from './bonding.ts'
  import type {
    AnyStructure,
    BondEditMode,
    BondOrder,
    MeasureMode,
    StructureBond,
    StructureDisplayMode,
    StructureHandlerData,
    StructurePane,
    StructureView,
    Site,
  } from '#lib/structure/index.ts'
  import { DEFAULT_STRUCTURE_VIEWS, RESET_VIEW_TITLE } from './camera-fit.ts'
  import { get_element_counts } from './density.ts'
  import { is_crystal } from './validation.ts'
  import type { CellType, SymmetryDataset, SymmetrySettings } from '#lib/symmetry/index.ts'
  import * as symmetry from '#lib/symmetry/index.ts'
  import { OVERLAYS_INPUT_FRAME_NOTE } from './lattice-planes.ts'
  import { type ComponentProps, type Snippet, onDestroy, untrack } from 'svelte'
  import { type TooltipProp, join_hover_link } from '#lib/tooltip/index.ts'
  import { tooltip as attach_tooltip, viewer_keydown } from 'svelte-widgets/attachments'
  import { create_shortcut_flash } from 'svelte-widgets/browser'
  import { MediaQuery, SvelteSet } from 'svelte/reactivity'
  import type { Camera, Scene } from 'three/webgpu'
  import type { AtomColorConfig } from './atom-properties.ts'
  import type { AtomColorField } from './atom-color-field.ts'
  import type { CutawayInput } from './cutaway.ts'
  import { DEFAULT_ATOM_COLOR_CONFIG, normalize_atom_color_config } from './atom-properties.ts'
  import { set_element_palette, ViewerElementPalette } from './element-palette.svelte.ts'
  import AtomLegend from './AtomLegend.svelte'
  import CellSelect from './CellSelect.svelte'
  import type { DisplacementSummary } from './measure.ts'
  import { StructureSession } from './session.svelte.ts'
  import StructureControls from './StructureControls.svelte'
  import StructureEditToolbar from './StructureEditToolbar.svelte'
  import StructureExportPane from './StructureExportPane.svelte'
  import StructureInfoPane from './StructureInfoPane.svelte'
  import { applies_to_structure, resolve_cell_vectors } from './settings.ts'
  import type { StructureSettings } from './settings.ts'
  import {
    default_vector_configs,
    get_structure_vector_keys,
    type VectorGeometrySettings,
  } from './vectors.ts'
  import type { TrajectoryPositionStream } from '#lib/trajectory/index.ts'
  import StructureViewport from './StructureViewport.svelte'
  import type { TrajectoryLinesStats } from './trajectory-lines.ts'
  import type {
    StructureToolGeometry,
    StructureToolPrediction,
    StructureToolProvenance,
    StructureToolView,
  } from './host-tool.svelte.ts'
  import { structure_host_tool, create_structure_tool_controller } from './host-tool.svelte.ts'
  import {
    apply_tool_geometry,
    copy_prediction,
    copy_prediction_input,
    tool_trail_stream,
  } from './prediction.ts'
  import { replace_tool_volumes, tool_surface } from './host-tool-volumes.ts'
  import type { FileLoadCallback } from '#lib/io/index.ts'
  import type { ExportProps } from 'svelte-widgets/export'
  import type { CifFile } from '#lib/file-viewer/parse.ts'
  import type { MaterialSource, OpenedMaterial } from '#lib/file-viewer/open.ts'
  import { create_material_loader } from '#lib/file-viewer/material-loader.svelte.ts'
  import { apply_structure_material } from './material.ts'

  export type StructureControlName =
    | `reset-camera`
    | `fullscreen`
    | `view-mode`
    | `multi-view`
    | `measure-mode`
    | `info-pane`
    | `export-pane`
    | `controls`
    | `site-table`
  type EventHandler = (data: StructureHandlerData) => void
  type StructureLayoutMode = `single` | `multi` | `slice` | `split`

  // Each multi-view pane needs room for orbit controls, labels and atom picking
  const MULTI_VIEW_MIN_PANE = { width: 300, height: 200, gap: 1 }
  const STRUCTURE_LAYOUTS = {
    single: { mode: `single`, icon: BrillouinZone, label: `3D single view` },
    multi: { mode: `multi`, icon: ViewGrid, label: `3D multi-view grid` },
    slice: { mode: `slice`, icon: HeatmapMatrix, label: `2D cross-section` },
    split: { mode: `split`, icon: TwoColumns, label: `3D + 2D cross-section` },
  } as const
  let {
    structure = $bindable(),
    structure_series_key = undefined,
    render_token,
    on_rendered,
    show_host_tool = true,
    reference_structure = undefined,

    bonds = $bindable(),
    scene_props = $bindable<StructureSettings>({
      ...structuredClone(DEFAULTS.structure),
      show_cell_vectors: undefined,
      sphere_segments: undefined, // let the scene choose detail from the displayed site count
    }),
    vector_max_magnitudes = undefined,
    vector_maxima_pending = false,
    active_pane = $bindable(null),
    pinned_panes = new SvelteSet<StructurePane>(),
    multi_view = $bindable(false),
    views = DEFAULT_STRUCTURE_VIEWS,
    enable_measure_mode = true,
    enable_order_disorder = true,
    measure_mode = $bindable<MeasureMode>(`distance`),
    bond_edit_mode = $bindable<BondEditMode>(`add`),
    bond_edit_order = $bindable<BondOrder>(1),
    background_color = $bindable(),
    background_opacity = $bindable(DEFAULTS.background_opacity),
    show_controls,
    persist_settings = false,
    fullscreen = $bindable(false),
    wrapper = $bindable(),
    width = $bindable(0),
    height = $bindable(0),
    hovered = $bindable(false),
    color_scheme = $bindable(DEFAULTS.color_scheme),
    atom_color_config = $bindable<AtomColorConfig>({ ...DEFAULT_ATOM_COLOR_CONFIG }),
    atom_color_field,
    tooltip,
    atom_opacity = 1,
    volume_color_field,
    volume_opacity = 0.35,
    cutaway,

    source,
    cif,
    allow_file_drop = true,
    on_file_drop,
    on_file_load,
    on_error,
    loading = $bindable(false),
    error_msg = $bindable(),
    parse_warnings = $bindable([]),
    dragover = $bindable(false),
    prediction,
    trajectory_position_stream,
    trajectory_line_end_frame,
    defer_expensive_geometry = false,
    enable_exports,

    analyze_symmetry = `on-demand`,
    png_dpi = $bindable(DEFAULT_PNG_DPI),
    export_formats,
    export_filename,
    on_export,
    performance_mode = `quality`,
    show_image_atoms = $bindable(DEFAULTS.structure.show_image_atoms),
    image_atom_completion = $bindable(DEFAULTS.structure.image_atom_completion),
    keep_molecules_whole = $bindable(DEFAULTS.structure.keep_molecules_whole),
    supercell_scaling = $bindable(`1x1x1`),
    apply_supercell_scaling = true,
    cell_type = $bindable(`original`),
    selected_sites = $bindable([]),
    highlighted_sites = $bindable([]),
    hovered_site_idx = $bindable(null),
    link_hover,
    measured_sites = $bindable([]),

    hidden_elements = $bindable(new SvelteSet<ElementSymbol>()),
    show_legend = true,

    symmetry_settings = $bindable(symmetry.default_sym_settings),
    volumetric_data = $bindable<VolumeSource[] | undefined>(),
    volume_provider,
    isosurface_settings = $bindable<Partial<IsosurfaceSettings>>({}),
    slice_settings = $bindable<Partial<VolumeSliceSettings>>({}),
    display_mode = $bindable<StructureDisplayMode>(`structure`),
    active_volume_id = $bindable<string | undefined>(),
    children,
    top_right_controls,
    scene_children,
    controls_extra,
    site_table_props,
    on_fullscreen_change,
    on_camera_move,
    on_camera_reset,
    site_sidebar = $bindable(`auto`),
    // Inline CSS for the viewer's outer element, e.g. `height: 400px`.
    style: outer_style,
    ...rest
  }: Viewer3DProps<StructureControlName, StructureHandlerData> & {
    // A table of the sites beside the 3D view, linked to it (hover highlights, click selects).
    // `auto` docks it when the sites carry numbers worth reading (forces, magnetic moments,
    // charges, velocities) and the viewer is wide enough; its header button closes it.
    site_sidebar?: boolean | `auto`
    // The structure on display. Edit-atoms writes edited copies back. Read as
    // immutable data: assign a new object to update it, in-place edits go unseen. A deep $state
    // costs one copy per new object (~1 s at 100k atoms), which $state.raw or a plain object skip.
    structure?: AnyStructure
    // Stable identity for coordinate-only updates (trajectory playback): camera and selection
    // persist while it is unchanged and the topology is the same
    structure_series_key?: unknown
    // Identifies a complete scene snapshot; acknowledged after its render submission. Use a new,
    // truthy token per acknowledgement: a falsy one (e.g. 0) or a repeat is never acknowledged.
    render_token?: unknown
    // Called with `render_token` once the scene for that token has been submitted to the renderer.
    on_rendered?: (token: unknown) => void
    // Disable nested host tools in a host-owned preview.
    show_host_tool?: boolean
    // Comparison overlay: per-atom displacement arrows from this geometry to `structure`
    // (same atom count and order)
    reference_structure?: AnyStructure
    // Explicit bonds. Source for the edit-bonds layer, which writes merged bonds back.
    bonds?: StructureBond[]
    // `camera_position` unset fits the structure; any tuple, [0, 0, 0] included, is an explicit
    // position. Reset it to undefined to request a fresh fit.
    scene_props?: StructureSettings
    // Series-wide max magnitude per vector key (e.g. { force: 0.8 }), set by Trajectory and
    // NebViewer so arrows keep one scale across frames unless scene_props.vector_scale_mode
    // is 'frame'
    vector_max_magnitudes?: VectorGeometrySettings[`vector_max_magnitudes`]
    // vector_max_magnitudes are still being computed: the controls show "Scale to" disabled
    vector_maxima_pending?: boolean
    // The focused floating pane. Pinned ones stay open beside it, unaffected by its changes.
    active_pane?: StructurePane | null
    // Panes the user pinned open; an owner passes its own set to read or clear them
    pinned_panes?: SvelteSet<StructurePane>
    // Ovito-style grid of `views`; collapses to one pane while the viewer is too small for it
    multi_view?: boolean
    // Panes of multi_view (default: 2x2 of one perspective + three orthographic axis views)
    views?: StructureView[]
    // Offer the measure-mode control (distances, angles, dihedrals, bond and atom editing).
    enable_measure_mode?: boolean
    // Offer sampling an ordered supercell of a disordered input (Cell controls). Off where the
    // structure is a view the host overwrites, e.g. a trajectory frame.
    enable_order_disorder?: boolean
    // What clicking atoms does, measure distance/angle/dihedral or edit bonds/atoms.
    measure_mode?: MeasureMode
    // Whether edit-bonds mode adds or deletes bonds.
    bond_edit_mode?: BondEditMode
    // Order given to bonds added in edit-bonds mode (1, 1.5, 2, 3 or `aromatic`).
    bond_edit_order?: BondOrder
    // Any CSS color for the viewer background. Unset uses the themed default.
    background_color?: string
    // Opacity 0-1 applied to `background_color`.
    background_opacity?: number
    // Opt-in browser persistence of the controls pane settings
    persist_settings?: boolean
    // Element color scheme (palette) used for atoms and legend.
    color_scheme?: ColorSchemeName
    // How atoms are colored (by element, or a property, custom function or analysis result) and the color scale used.
    atom_color_config?: AtomColorConfig
    // File to open: a URL, File or { data, filename } payload holding a structure, volumetric
    // data or prediction JSON, compressed or not (trajectories and other results throw). Pass
    // parsed data via `structure` instead.
    source?: MaterialSource
    // Block picker for a pre-parsed multi-phase CIF. Source and file drops supply it automatically.
    cif?: CifFile
    // False when a parent owns loading
    allow_file_drop?: boolean
    // Takes over loading: receives the raw content of every drop and `source` load instead of
    // the viewer parsing it
    on_file_drop?: FileLoadCallback
    // Reports what loaded (structure, provenance, atom count) before it renders; use
    // on_rendered to wait for the drawn scene
    on_file_load?: EventHandler
    // Called with `error_msg` when loading a file fails.
    on_error?: EventHandler
    // True while a dropped or `source` file is loading.
    loading?: boolean
    // Message of the latest failed load, shown dismissibly. Set it to undefined to clear.
    error_msg?: string
    // Recoverable issues the parser reported for the loaded file (skipped CIF rows,
    // guessed elements, placeholder cells), shown as one dismissible notice
    parse_warnings?: string[]
    // True while a file is dragged over the viewer.
    dragover?: boolean
    // Host-tool result to open, e.g. prediction_from_json(content): replaces the structure with
    // its input and draws its properties, geometry and fields (as dropped prediction JSON does)
    prediction?: StructureToolPrediction
    // Volumetric RGBA color field (e.g. from an analysis) that colors atoms by their position in the cell.
    atom_color_field?: AtomColorField
    // Hovered-atom tooltip: false hides it, a snippet adds rows below the built-in site info
    tooltip?: TooltipProp<{ site: Site; site_idx: number }>
    // Opacity 0-1 of all atoms. Below 1, bonds are drawn capped rather than as full-length cylinders.
    atom_opacity?: number
    // Color field drawn as a translucent cloud (e.g. a density) filling the cell.
    volume_color_field?: AtomColorField
    // Opacity 0-1 of the `volume_color_field` cloud.
    volume_opacity?: number
    // Clips the scene to a plane or slab in fractional cell coordinates, hiding atoms, bonds and polyhedra outside it.
    cutaway?: CutawayInput
    // Positions of all frames of a trajectory, drawn as trails when show_trajectory_lines is on.
    trajectory_position_stream?: TrajectoryPositionStream | null
    // Newest frame the trajectory trails reach. Drive it from a playhead for a comet tail. Unset draws up to the last frame.
    trajectory_line_end_frame?: number
    // Keep the last computed polyhedra instead of recomputing them, e.g. while scrubbing a trajectory.
    defer_expensive_geometry?: boolean
    // Exports to leave out of the export pane. A trajectory viewer passes `{ video: false }`:
    // it plans the camera flight in its own pane and records it there.
    enable_exports?: { video?: boolean }
    // `on-demand` (default) loads the ~0.75 MB symmetry WASM once the viewer is used (the
    // pointer moves over it, a press, focus) or something shows the result: the info, controls
    // or export pane, the cell or atom coloring menu, a conventional/primitive cell or Wyckoff
    // coloring. Only the latter report a failure. `true` analyzes eagerly for hosts reading
    // `analysis.sym_data` or `analysis.wyckoff_positions`; `false` never, for rapidly changing
    // structures.
    analyze_symmetry?: boolean | `on-demand`
    // Resolution in dots per inch of PNG exports.
    png_dpi?: number
    // 'speed' caps sphere tessellation for large structures
    performance_mode?: `quality` | `speed`
    // Draw periodic image atoms on and beyond the cell faces that are not part of the primitive basis.
    show_image_atoms?: boolean
    // Which bonds crossing a cell face get their far atom drawn (see find_image_atoms)
    image_atom_completion?: ImageAtomCompletion
    // Reassemble molecules torn across cell faces (see unwrap_molecules); networks stay wrapped
    keep_molecules_whole?: boolean
    // Supercell as repeats along a, b and c, e.g. `2x2x2`, or a single number for all three.
    supercell_scaling?: string
    // False when `structure` is already expanded to `supercell_scaling`
    apply_supercell_scaling?: boolean
    cell_type?: CellType // original, conventional or primitive (needs symmetry analysis)
    // Indices of the selected sites. Selection drives atom and bond editing.
    selected_sites?: number[]
    // Indices of sites highlighted from outside the 3D view, e.g. by hovering a Wyckoff table row.
    highlighted_sites?: number[]
    // Index of the site under the pointer, or null.
    hovered_site_idx?: number | null
    // Channel of an enclosing hover_links() the site hover joins by source atom (0-based), e.g.
    // a SiteTable's: a site hovered there is hovered here, and an atom hovered here there
    link_hover?: string
    measured_sites?: number[] // ordered picks for distance/angle/dihedral overlays
    // Elements whose atoms are hidden (toggled in the legend).
    hidden_elements?: Set<ElementSymbol>
    // The atom legend (element chips or the property color bar) over the scene. Off leaves
    // only the scene, e.g. for exported images composited elsewhere.
    show_legend?: boolean
    // Symmetry analysis settings, symprec and algorithm.
    symmetry_settings?: Partial<SymmetrySettings>
    // Scalar fields keyed by unique `id`; removing one in the controls drops its
    // surfaces and color references, while a parent replacing fields updates
    // isosurface_settings itself. A volumetric file import adds its fields only when the ordered
    // atoms, species and lattice match the current structure, else replaces scene and fields.
    volumetric_data?: VolumeSource[]
    // Host callbacks for remote fields in `volumetric_data`: `geometry` returns surfaces,
    // `scalars` samples a remote color field at the vertices of any surface, and `slice`
    // enables their 2D and split views.
    volume_provider?: VolumeProvider
    // Isosurface rendering settings (iso value, opacity, ...) for `volumetric_data`; missing
    // keys take DEFAULT_ISOSURFACE_SETTINGS.
    isosurface_settings?: Partial<IsosurfaceSettings>
    // Sampling and rendering settings of the 2D cross-section of `volumetric_data`.
    slice_settings?: Partial<VolumeSliceSettings>
    display_mode?: StructureDisplayMode // 3D structure/isosurface, 2D cross-section or both side by side
    // Field shown by the 2D cross-section; follows its ID through replacement and
    // reordering, falls back to the first field once removed
    active_volume_id?: string
    // Content rendered inside the viewer, given the current structure and fullscreen state.
    children?: Snippet<[{ structure?: AnyStructure; fullscreen: boolean }]>
    top_right_controls?: Snippet // rendered at the end of the control buttons row
    // Extra 3D content drawn inside every 3D pane in the atoms' Cartesian frame (threlte
    // components such as ArrowInstances or InstancedAtoms), e.g. a comparison overlay
    scene_children?: Snippet<[{ site_radius: (site: Site, site_idx: number) => number }]>
    controls_extra?: Snippet // extra settings at the top of the controls (gear) pane
    // Extra props for the docked site table, e.g. its initial `sort`
    site_table_props?: Partial<
      Omit<ComponentProps<typeof SiteTable>, `sites` | `selected_atoms` | `hovered_atom`>
    >
    // Called with camera position, target, zoom and `camera_has_moved` when the camera is moved.
    on_camera_move?: EventHandler
    // Called with the reset camera pose when the camera is reset to fit the structure.
    on_camera_reset?: EventHandler
  } & ExportProps = $props()

  // isosurface_settings with defaults filled in, what every read and the controls see
  const iso_settings = $derived(with_isosurface_defaults(isosurface_settings))

  const has_scene_content = $derived(
    site_count(structure) > 0 || (volumetric_data?.length ?? 0) > 0,
  )
  let picker = $derived<
    | (CifFile & { structure?: AnyStructure; provenance?: OpenedMaterial[`provenance`] })
    | undefined
  >(cif && { ...cif, structure: untrack(() => structure) })
  $effect(() => {
    if (picker && picker.structure !== structure) picker = undefined
  })

  function commit_material(opened: OpenedMaterial) {
    toast_store.clear() // a previous load's notice doesn't describe this one
    parse_warnings = opened.warnings ?? []
    let loaded_structure: AnyStructure | undefined
    if (opened.type === `structure` && opened.prediction) {
      prediction = opened.prediction
      loaded_structure = prediction.input
    } else {
      const { document, notice } = apply_structure_material(
        { structure, volumetric_data, isosurface_settings: iso_settings, active_volume_id },
        opened,
      )
      loaded_structure = document.structure
      ;({ volumetric_data, isosurface_settings, active_volume_id } = document)
      if (notice) show_toast(notice)
    }
    // Avoid wrapping an unchanged plain input in a proxy during a same-geometry volume import.
    if (loaded_structure !== structure) {
      const replacing = structure !== undefined
      session.adopt_structure(loaded_structure)
      if (opened.type === `structure`) {
        const keys = site_tensor_keys(loaded_structure)
        const current = scene_props.site_tensor
        if (current || keys.length) tensor_settings_history(scene_props).clear()
        if (current && keys.includes(current.key)) {
          // An input unit override describes one file. Keep the chosen display unit.
          const for_file = (layer: TensorLayer) =>
            replacing && layer.unit !== undefined ? { ...layer, unit: undefined } : layer
          const overlays = current.overlays
            ?.filter(({ key }) => keys.includes(key))
            .map(for_file)
          scene_props.site_tensor = { ...for_file(current), overlays }
        } else {
          const key = [
            `shielding`,
            `electric_field_gradient`,
            `hyperfine`,
            `chemical_shift_valence`,
          ].find((name) => keys.includes(name))
          if (key || current) scene_props.site_tensor = key ? { key } : undefined
        }
      }
    }
    picker =
      opened.type === `structure` && opened.cif
        ? { ...opened.cif, provenance: opened.provenance, structure }
        : undefined
    on_file_load?.({
      structure: loaded_structure,
      ...opened.provenance,
      total_atoms: site_count(loaded_structure),
    })
  }
  const drop_zone = create_material_loader<AnyStructure>({
    prefer_structure: true,
    source: () => source,
    current_value: () => structure,
    allow_file_drop: () => allow_file_drop,
    on_file_drop: () => on_file_drop,
    set_loading: (value) => (loading = value),
    set_error: (message) => (error_msg = message),
    set_dragover: (over) => (dragover = over),
    commit: commit_material,
    report_error: (message, metadata) => {
      error_msg = message
      on_error?.({ error_msg: message, ...metadata })
    },
  })

  function select_block(select: HTMLSelectElement) {
    const current = picker
    if (!current || current.index === select.selectedIndex) return
    const index = select.selectedIndex
    // Keep the label on the displayed structure until parsing succeeds.
    select.selectedIndex = current.index
    const { blocks, filename } = current
    void drop_zone.load(
      { ...current.provenance, data: blocks[index].content, filename },
      {
        is_current: () => picker === current && current.structure === structure,
        commit: (opened) => {
          if (opened.type !== `structure`) throw new Error(`Invalid CIF block`)
          commit_material({ ...opened, cif: { blocks, index, filename } })
        },
      },
    )
  }

  // Callers may supply plain settings, which become this viewer's own reactive copy (the
  // caller's object is never written). StructureControls edits that proxy in place, so a parent
  // that bound or passed $state sees every change without a new object per edit.
  $effect.pre(() => {
    const reactive_settings = $state(scene_props)
    scene_props = reactive_settings
  })

  // === toast ===
  // One notice at a time: a newer message replaces the current one rather than queueing
  const toast_store = new ToastStore({ duration_ms: 2000 })
  function show_toast(msg: string): void {
    toast_store.clear()
    toast_store.show(msg)
  }

  // Raw: replaced per analysis, never edited; a deep proxy doubled the per-site Wyckoff mapping
  let sym_data = $state.raw<SymmetryDataset | null>(null)

  // === session: display pipeline, selection, editing, cameras ===
  // Coordinate-only updates (trajectory frames) share one key; otherwise every structure is new
  let series_key = $derived(structure_series_key ?? structure)
  // Checked once for every bond search (scene bonds and polyhedra, image completion, whole
  // molecules): invalid settings (pair cutoffs with min > max, an unknown strategy name) bond
  // with a known strategy's defaults and say so in one notice, cleared once valid ones return
  const bonding = $derived.by(
    (): { strategy: BondingStrategy; options: BondingOptions; notice?: string } => {
      const requested = scene_props.bonding_strategy ?? DEFAULTS.structure.bonding_strategy
      const options = strategy_bonding_options(scene_props.bonding_options, requested)
      try {
        return { strategy: requested, options: validate_bonding_options(requested, options) }
      } catch (error) {
        const strategy = Object.hasOwn(BONDING_STRATEGIES, requested)
          ? requested
          : DEFAULTS.structure.bonding_strategy
        const notice = `${to_error(error).message} (bonding with the ${strategy} defaults)`
        return { strategy, options: {}, notice }
      }
    },
  )
  const bonding_strategy = $derived(bonding.strategy)
  const bonding_options = $derived(bonding.options)
  let shown_bonding_notice: string | undefined
  $effect(() => {
    const { notice } = bonding
    untrack(() => {
      if (notice) show_toast(notice)
      else if (toast_store.active_toast?.message === shown_bonding_notice) toast_store.clear()
      shown_bonding_notice = notice
    })
  })
  // Declared before the session: its pre-effect builds the display pipeline during construction,
  // when active_overlay is not yet initialized (and no overlay exists yet).
  let tool_overlay = $state.raw<StructureToolPrediction | null>(null)
  const atom_link = join_hover_link(() => link_hover, `number`)
  const session: StructureSession = new StructureSession({
    structure: () => structure,
    site_properties: (): Record<string, unknown>[] | undefined =>
      active_overlay?.site_properties,
    geometry: () => (tool_overlay ? active_overlay?.geometry : undefined),
    set_structure: (value) => (structure = value),
    bonds: () => bonds,
    set_bonds: (value) => (bonds = value),
    series_key: () => series_key,
    selected_sites: () => selected_sites,
    set_selected_sites: (value) => (selected_sites = value),
    measured_sites: () => measured_sites,
    set_measured_sites: (value) => (measured_sites = value),
    highlighted_sites: () => highlighted_sites,
    set_highlighted_sites: (value) => (highlighted_sites = value),
    hovered_site_idx: () => hovered_site_idx ?? atom_link.linked,
    set_hovered_site_idx: (value) => (hovered_site_idx = value),
    measure_mode: () => measure_mode,
    set_measure_mode: (value) => (measure_mode = value),
    bond_edit_mode: () => bond_edit_mode,
    set_bond_edit_mode: (value) => (bond_edit_mode = value),
    bond_edit_order: () => bond_edit_order,
    set_bond_edit_order: (value) => (bond_edit_order = value),
    supercell_scaling: () => supercell_scaling,
    apply_supercell_scaling: () => apply_supercell_scaling,
    show_image_atoms: () => show_image_atoms,
    keep_molecules_whole: () => keep_molecules_whole,
    // The scene's own polyhedra (absent while hidden; images exist only for crystals) and bonding.
    // Legend-hidden elements draw no polyhedra, so they complete none either.
    image_atom_options: () => {
      if (image_atom_completion === `none`) return { completion: `none` }
      const polyhedra = polyhedra_options_from(scene_props)
      polyhedra.excluded_center_elements = [
        ...polyhedra.excluded_center_elements,
        ...hidden_elements,
      ]
      const show_polyhedra = scene_props.show_polyhedra ?? DEFAULTS.structure.show_polyhedra
      return {
        completion: image_atom_completion,
        ...(applies_to_structure(show_polyhedra, true) && { polyhedra }),
        bonding_strategy,
        bonding_options,
      }
    },
    cell_type: () => cell_type,
    set_cell_type: (value) => (cell_type = value),
    sym_data: () => sym_data,
    atom_color_config: () => atom_color_config,
    bonding_strategy: () => bonding_strategy,
    bonding_options: () => bonding_options,
    on_notice: show_toast,
    tool_prediction: () => saved_prediction,
    // No run computes a restored result: end any run on the replaced input first, so that run's
    // invalidation cannot clear it, then show it on the restored input
    restore_tool_prediction: (restored) => {
      tool_controller.clear()
      apply_tool_overlay({ ...restored, input: copy_prediction_input(session.tool_input) })
    },
  })

  let tool_source = $state.raw<AnyStructure | undefined>()
  let tool_view = $state.raw<StructureToolView | null>(null)
  const active_tool_view = $derived(tool_source === session.tool_input ? tool_view : null)
  // the scene's own warnings only make sense while it is on screen
  const scene_shown = $derived(has_scene_content && !active_tool_view?.content)
  // The shown run's result, kept while a transient overlay previews other field values over it.
  let tool_result = $state.raw<StructureToolPrediction | null>(null)
  let tool_overlay_visible = $state(true)
  const active_prediction = $derived(tool_source === session.tool_input ? tool_overlay : null)
  // Hosts and exports see only predictions; a transient overlay is a live preview.
  const saved_prediction = $derived(
    active_prediction?.transient ? tool_result : active_prediction,
  )
  const active_overlay = $derived(tool_overlay_visible ? active_prediction : null)
  const tool_structure = $derived.by(() => {
    const input = session.tool_input
    const geometry = active_overlay?.geometry
    const moved = input && geometry ? apply_tool_geometry(input, geometry) : input
    const rows = active_prediction?.site_properties
    return moved && rows ? merge_site_properties(moved, rows) : moved
  })
  // A host run's atom trails (e.g. a relaxation's ionic path), drawn by the trajectory trail
  // renderer unless a trajectory supplies its own stream. Each run that publishes a trail shows
  // it; the controls' toggle hides that run's trail without touching the saved trail setting.
  const tool_trail_positions = $derived.by(() => {
    const trail = active_overlay?.trail
    const input = session.tool_input
    // Its frames address the input sites, so another cell (conventional, supercell) draws none.
    if (
      trajectory_position_stream ||
      !trail ||
      !input ||
      !session.shows_input_frame ||
      session.has_supercell
    )
      return null
    return tool_trail_stream(input, trail)
  })
  let hidden_trail_run_id = $state<number | null>(null)
  // null without a host trail
  const host_trail_shown = $derived(
    tool_trail_positions ? active_overlay?.run_id !== hidden_trail_run_id : null,
  )
  const trail_stream = $derived(tool_trail_positions ?? trajectory_position_stream)
  const show_trails = $derived(
    host_trail_shown ??
      scene_props.show_trajectory_lines ??
      DEFAULTS.structure.show_trajectory_lines,
  )
  // Generated fields join the active document registry so imports, exports and controls
  // share stable field IDs, independent of object replacement or array order.
  let owned_volume_ids = $state.raw<string[]>([])
  const owned_volume_set = $derived(new Set(owned_volume_ids))
  const volume_by_id = $derived(index_volumes(volumetric_data ?? []))
  const removed_tool_fields = new Set<string>()
  // Surfaces of owned fields a transient preview leaves out (e.g. an earlier relaxation step
  // without a density), restored with their settings when the run publishes the fields again.
  let parked_tool_layers: IsosurfaceLayer[] = []
  let original_active_volume_id: string | undefined
  const hidden_volume_ids = $derived(
    new Set(
      (volumetric_data ?? []).flatMap((volume) =>
        owned_volume_set.has(volume.id) &&
        (!active_overlay ||
          !session.shows_input_frame ||
          (session.has_supercell && !volume.periodic))
          ? [volume.id]
          : [],
      ),
    ),
  )
  const tool_output_notice = $derived.by(() => {
    if (active_overlay?.geometry && !session.shows_input_frame)
      return `Predicted geometry is hidden in standardized cells. Select the original cell to show it.`
    if (!tool_overlay_visible || hidden_volume_ids.size === 0) return ``
    if (!active_overlay)
      return `Prediction density belongs to a previous input. Run a new prediction.`
    return session.shows_input_frame
      ? `Finite and partially periodic prediction density is shown only in the input cell. Set supercell scaling to 1x1x1.`
      : `Prediction density is hidden in standardized cells. Select the original cell to align it with the atoms.`
  })
  const pane_isosurfaces = (overrides?: Partial<IsosurfaceSettings>): IsosurfaceSettings => {
    const settings = overrides ? { ...iso_settings, ...overrides } : iso_settings
    return hidden_volume_ids.size > 0
      ? {
          ...settings,
          layers: settings.layers.filter(
            (layer) =>
              !hidden_volume_ids.has(layer.volume_id) &&
              (layer.color_volume_id === undefined ||
                !hidden_volume_ids.has(layer.color_volume_id)),
          ),
        }
      : settings
  }
  // The active configuration lives in atom_color_config; retain only its hidden counterpart.
  let inactive_tool_color: AtomColorConfig | null = null
  const set_tool_overlay_visible = (visible: boolean): void => {
    if (visible === tool_overlay_visible) return
    if (inactive_tool_color)
      [atom_color_config, inactive_tool_color] = [inactive_tool_color, atom_color_config]
    tool_overlay_visible = visible
  }
  const apply_tool_overlay = (
    published: StructureToolPrediction | null,
    adopt_source = true,
  ): void => {
    // A transient overlay over its run's result previews other field values (e.g. an earlier
    // SCF step) or geometry (a relaxation step) on the same layers: the result stays the
    // prediction with its site properties and colors, keeps whatever the preview omits, and
    // publishing a result again ends the preview.
    const run_result = published?.transient
      ? tool_result?.run_id === published.run_id
        ? tool_result
        : null
      : published
    const overlay =
      published?.transient && run_result
        ? {
            ...run_result,
            volumes: published.volumes ?? run_result.volumes,
            geometry: published.geometry ?? run_result.geometry,
            trail: published.trail ?? run_result.trail,
            transient: true,
          }
        : published
    tool_result = run_result
    const color_property = overlay?.color_property
    if (color_property) {
      if (tool_overlay_visible) inactive_tool_color ??= atom_color_config
      if (color_property !== active_prediction?.color_property) {
        const config: AtomColorConfig = {
          mode: `property`,
          property_key: color_property,
          color_scale: `interpolateRdBu`,
          scale_type: `continuous`,
        }
        if (tool_overlay_visible) atom_color_config = config
        else inactive_tool_color = config
      }
    } else {
      if (tool_overlay_visible && inactive_tool_color) atom_color_config = inactive_tool_color
      inactive_tool_color = null
    }
    // A publication is a fresh snapshot; remember user removals by field ID within this run.
    const same_run = tool_overlay?.run_id === overlay?.run_id
    if (!same_run) {
      removed_tool_fields.clear()
      parked_tool_layers = []
    } else
      for (const identifier of owned_volume_ids)
        if (!volume_by_id.has(identifier)) removed_tool_fields.add(identifier)
    tool_overlay = overlay
    // The shown output now belongs to the current input
    if (adopt_source) tool_source = session.tool_input
    const restore_active =
      active_volume_id !== undefined && owned_volume_set.has(active_volume_id)
    const preserve_active = restore_active || (same_run && owned_volume_ids.length > 0)
    if (!restore_active) original_active_volume_id = active_volume_id
    const incoming = (overlay?.volumes ?? []).filter(
      ({ id: identifier }) => !removed_tool_fields.has(identifier),
    )
    const incoming_ids = new Set(incoming.map(({ id: identifier }) => identifier))
    const returning = (layer: IsosurfaceLayer) => incoming_ids.has(layer.volume_id)
    const layers = [...iso_settings.layers, ...parked_tool_layers.filter(returning)]
    parked_tool_layers = [
      ...parked_tool_layers.filter((layer) => !returning(layer)),
      ...(overlay?.transient
        ? iso_settings.layers.filter(
            (layer) => owned_volume_set.has(layer.volume_id) && !returning(layer),
          )
        : []),
    ]
    const result = replace_tool_volumes(
      volumetric_data ?? [],
      layers,
      owned_volume_ids,
      incoming,
    )
    volumetric_data = result.volumes
    isosurface_settings = { ...iso_settings, layers: result.layers }
    owned_volume_ids = incoming.map(({ id: identifier }) => identifier)
    active_volume_id = normalize_active_volume_id(
      incoming.length
        ? preserve_active
          ? active_volume_id
          : incoming[0].id
        : restore_active
          ? original_active_volume_id
          : active_volume_id,
      volumetric_data,
    )
  }
  // One seeded ordering of the input's disordered sites in a supercell, as an undoable edit
  const ordering_reports = new WeakMap<AnyStructure, () => string>()
  const ordering_report = $derived(
    session.plain_input && ordering_reports.get(session.plain_input),
  )
  const order_disorder = (scaling: string, seed: number): void => {
    const { structure: ordered, report } = session.order_disorder(scaling, seed)
    ordering_reports.set(ordered, () => JSON.stringify({ seed, scaling, ...report }, null, 2))
    const { sites, n_vacancies, max_deviation } = report
    show_toast(
      `Ordered ${plural(sites.length, `disordered site`)} in a ${scaling} supercell (seed ${seed}): ${plural(n_vacancies, `vacant site`)} removed, composition off by at most ${format_num(max_deviation, `.1~%`)} per site; undo in edit-atoms mode`,
    )
  }
  // A run adopts its result's geometry as the input: one undoable edit of the raw structure
  // (site order, labels, species and properties kept). The run's shown output is rebased onto
  // the new input, so neither invalidation path drops it; its volumes, layers, site properties
  // and colors stay as they are.
  const replace_tool_input = (geometry: StructureToolGeometry, run_id: number): void => {
    const current = session.plain_input
    if (!current) throw new Error(`Host run ${run_id} has no structure to replace`)
    session.replace_structure(apply_tool_geometry(current, geometry))
    if (tool_overlay && tool_overlay.run_id !== run_id) apply_tool_overlay(null)
    else {
      const input = copy_prediction_input(session.tool_input)
      const rebase = (shown: StructureToolPrediction | null) => {
        if (shown?.run_id !== run_id) return shown
        const { geometry: _geometry, ...output } = shown
        return { ...output, input }
      }
      tool_overlay = rebase(tool_overlay)
      tool_result = rebase(tool_result)
    }
    tool_source = session.tool_input
    show_toast(`Applied the result geometry to the structure; undo in edit-atoms mode`)
  }
  const tool_controller = create_structure_tool_controller(
    () => session.tool_input,
    () => (show_host_tool ? structure_host_tool.component : null),
    apply_tool_overlay,
    (view) => {
      tool_view = view
      if (view) tool_source = session.tool_input
    },
    replace_tool_input,
  )
  $effect(() => {
    // Subscribe only to ownership/input changes, not the output mutations in cleanup.
    void [session.tool_input, show_host_tool, structure_host_tool.component]
    untrack(() => {
      tool_controller.invalidate_if_changed()
      clear_stale_prediction()
    })
  })
  // Imported output has no running computation. Clearing it must not abort a newer run.
  function clear_stale_prediction(): void {
    if (tool_overlay && tool_source !== session.tool_input) apply_tool_overlay(null)
  }
  function start_tool_run(provenance: StructureToolProvenance) {
    clear_stale_prediction()
    return tool_controller.start_run(provenance)
  }
  function load_prediction(incoming: StructureToolPrediction): void {
    const snapshot = copy_prediction(incoming)
    session.adopt_structure(snapshot.input)
    session.element_mapping = undefined
    cell_type = `original`
    supercell_scaling = `1x1x1`
    // Abort listeners may restart synchronously; they must capture the imported input.
    tool_controller.clear()
    tool_overlay_visible = true
    volumetric_data = []
    isosurface_settings = { ...iso_settings, layers: [] }
    active_volume_id = undefined
    // The file's run_id came from another session and may equal a live run's.
    apply_tool_overlay({ ...snapshot, run_id: tool_controller.reserve_run_id() })
  }
  $effect(() => {
    const current_prediction = prediction
    if (current_prediction) untrack(() => load_prediction(current_prediction))
  })
  const reset_prediction_surfaces = (): void => {
    isosurface_settings = {
      ...iso_settings,
      layers: tool_surface(
        iso_settings.layers.filter((layer) => !owned_volume_set.has(layer.volume_id)),
        owned_volume_ids.flatMap((identifier) => volume_by_id.get(identifier) ?? []),
      ),
    }
  }

  // === inputs ===
  // JavaScript callers can bypass the TypeScript union with partial JSON; normalize before the
  // first render and again whenever the prop changes
  atom_color_config = normalize_atom_color_config(atom_color_config)
  $effect.pre(() => {
    const normalized = normalize_atom_color_config(atom_color_config)
    if (normalized !== atom_color_config) atom_color_config = normalized
  })

  // === vectors: auto-populate vector_configs for force/magmom/... site properties ===
  // The effect reads the site count itself, so a structure its host fills in place gets its
  // vectors. Not a $derived: one reading through a host's deep-$state structure (even just
  // its site count) kept each replaced one alive (~14 MB per replacement at 2k sites)
  let vectors_auto_populated_for = ``
  let last_auto_configs: Record<string, unknown> | undefined
  $effect(() => {
    const target = site_count(structure) > 0 ? (tool_structure ?? structure) : undefined
    const vector_keys = target ? untrack(() => get_structure_vector_keys(target)) : []
    const signature = vector_keys.join(`\0`)
    if (!structure || signature === vectors_auto_populated_for) return
    // Drop the previous structure's auto configs; keep externally supplied ones
    const existing = scene_props.vector_configs
    if (last_auto_configs && existing === last_auto_configs) {
      scene_props.vector_configs = {}
      last_auto_configs = undefined
    } else if (existing && Object.keys(existing).length > 0) {
      vectors_auto_populated_for = signature
      return
    }
    vectors_auto_populated_for = signature
    if (vector_keys.length === 0) return
    scene_props.vector_configs = default_vector_configs(vector_keys)
    // Read the proxied reference back so the identity check above can recognize it
    last_auto_configs = scene_props.vector_configs
    scene_props.vector_scale ??= DEFAULTS.structure.vector_scale
    scene_props.vector_color ??= DEFAULTS.structure.vector_color
  })

  // this viewer's element colors, shared with its scene, legend and panes
  set_element_palette(new ViewerElementPalette(() => color_scheme))

  // Isosurface geometry-worker failures (chunk 404, OOM): the scene keeps its previous
  // surfaces, so without this notice the user would only see an unchanged view. Isosurface
  // sits several layers down (viewport, scene), so it picks the handler up from context
  let isosurface_error = $state<string>()
  set_isosurface_error_handler((message) => (isosurface_error = message))

  let tensor_warning = $derived.by(() => {
    const { site_tensor } = scene_props
    if (!site_tensor) return
    const warnings = [site_tensor, ...(site_tensor.overlays ?? [])].flatMap((layer) => {
      const { warning } = resolve_isotopes(layer)
      return warning ? [`${layer.key}: ${warning}`] : []
    })
    return warnings.join(`; `) || undefined
  })

  // === symmetry ===
  let symmetry_error = $state<string>()
  // The structure parse_warnings came with: a host swapping in another one (or an edit)
  // retires the notice instead of leaving it to describe the wrong structure
  let warned_structure = $derived.by(() => {
    void parse_warnings
    return untrack(() => structure)
  })
  // Writable so the notice can be dismissed
  let parse_warning_msg = $derived(
    warned_structure === structure ? parse_warnings_notice(parse_warnings) : undefined,
  )
  const cif_symmetry = $derived(structure?.properties?.cif_symmetry)
  let inference_msg = $derived(
    warned_structure === structure &&
      cif_symmetry?.mode === `inferred` &&
      cif_symmetry.settings?.[0]
      ? `Inferred symmetry from ${cif_symmetry.settings[0].label}. Expanded sites match the declared cell counts.`
      : undefined,
  )
  let last_symmetry_structure: AnyStructure | null = null
  // Sticky once set, by using the viewer (the pointer moves over it, a press, focus) or by the
  // effect below latching any other need: the analysis starts before a pane or menu asks for
  // its result and outlives the one that did
  let symmetry_demanded = $state(false)
  const demand_symmetry = () => (symmetry_demanded = true)
  // Sticky too: the cell or atom coloring menu opened, whose options depend on the result
  let symmetry_menu_opened = $state(false)
  const open_symmetry_menu = () => (symmetry_menu_opened = true)
  // The panes showing symmetry data or options that depend on it; the flight planner has none
  const symmetry_panes: StructurePane[] = [`info`, `controls`, `export`]
  // Something shows the result, so a failed analysis is worth a warning
  let symmetry_shown = $derived(
    analyze_symmetry === true ||
      symmetry_menu_opened ||
      symmetry_panes.some((pane) => pane === active_pane || pinned_panes.has(pane)) ||
      cell_type !== `original` ||
      atom_color_config.mode === `wyckoff`,
  )
  // The input whose analysis failed while nothing showed the result: no warning, and no
  // further try on it until something does show it (another input tries again)
  let symmetry_failed_quietly = $state.raw<AnyStructure>()
  let symmetry_wanted = $derived(
    site_count(structure) > 0 &&
      analyze_symmetry !== false &&
      (symmetry_shown ||
        (symmetry_demanded && symmetry_failed_quietly !== session.plain_input)),
  )
  // Read only by CellSelect, which shows for crystals alone
  let symmetry_analyzing = $derived(symmetry_wanted && !sym_data && !symmetry_error)
  // Skipped during atom drags: moving atoms does not change symmetry and WASM analysis on
  // every drag frame drops frames badly
  $effect(() => {
    if (session.dragging_atoms) return
    if (symmetry_wanted) symmetry_demanded = true
    // the session's plain copy: reading tens of thousands of proxied sites again to post them
    // to the analysis worker blocked the first press on a 47k-atom cell for ~0.7 s
    const current_structure = session.plain_input
    if (!symmetry_wanted || !current_structure || !(`lattice` in current_structure)) {
      untrack(() => {
        sym_data = null
        symmetry_error = undefined
      })
      last_symmetry_structure = null
      return
    }
    untrack(() => {
      // Keep previous data while recomputing the same structure so bound consumers
      // (SymmetryStats inputs) do not unmount and lose focus
      if (current_structure !== last_symmetry_structure) sym_data = null
      symmetry_error = undefined
    })
    last_symmetry_structure = current_structure
    // Destructure so symprec/algo changes are tracked, not just the object identity
    const { symprec, algo } = symmetry_settings ?? symmetry.default_sym_settings
    // happy-dom cannot fetch WASM assets
    if (typeof process !== `undefined` && process.env?.VITEST) return
    // aborted when this run is superseded or the viewer unmounts, so it never writes stale data
    // and its queued worker job is dropped
    const controller = new AbortController()
    const { signal } = controller
    symmetry
      .analyze_structure_symmetry(current_structure, { symprec, algo }, signal)
      .then((data) => {
        if (signal.aborted) return
        untrack(() => (sym_data = data))
        symmetry_failed_quietly = undefined // else closing what showed it would drop the data
      })
      .catch((err) => {
        if (signal.aborted) return
        untrack(() => (sym_data = null))
        if (!symmetry_shown) return void (symmetry_failed_quietly = current_structure)
        symmetry_error = `Symmetry analysis failed: ${err?.message || err}`
        console.error(`Symmetry analysis failed:`, err)
      })
    return () => controller.abort()
  })

  // Cell-aligned overlays are blanked outside the input frame
  // (StructureViewport), which would otherwise look like the overlay silently vanished: say
  // why whenever an overlay is on and the rendered cell stops being the input cell (cell
  // switch, or overlay enabled while a conventional/primitive cell is shown)
  let overlay_hidden_by_frame = false
  $effect(() => {
    const symmetry_on = symmetry.has_visible_symmetry_overlay(
      scene_props.symmetry_elements ?? [],
      scene_props.symmetry_elements_props?.show_kinds,
    )
    const planes_on = (scene_props.lattice_planes?.length ?? 0) > 0
    const thermal_on =
      atom_color_field || volume_color_field || (cutaway && cutaway.mode !== `off`)
    const hidden =
      Boolean(symmetry_on || planes_on || thermal_on) && !session.shows_input_frame
    if (hidden && !overlay_hidden_by_frame)
      untrack(() => show_toast(OVERLAYS_INPUT_FRAME_NOTE))
    overlay_hidden_by_frame = hidden
  })

  // === layout ===
  let controls_config = $derived(normalize_show_controls(show_controls))
  // Fit as many columns as the inline viewer can hold. Fullscreen fits every pane,
  // transposing the preferred grid on a portrait display.
  let grid_columns = $derived.by(() => {
    const count = Math.max(1, views.length)
    const preferred = Math.ceil(Math.sqrt(count))
    if (fullscreen) return width < height ? Math.ceil(count / preferred) : preferred
    const { width: pane_width, gap } = MULTI_VIEW_MIN_PANE
    return Math.max(1, Math.min(preferred, Math.floor((width - gap) / (pane_width + gap))))
  })
  let grid_rows = $derived(Math.ceil(views.length / grid_columns))
  let min_grid_height = $derived(
    grid_rows * (MULTI_VIEW_MIN_PANE.height + MULTI_VIEW_MIN_PANE.gap) +
      MULTI_VIEW_MIN_PANE.gap,
  )
  let multi_view_available = $derived(
    views.length > 1 &&
      (fullscreen ||
        (width >= MULTI_VIEW_MIN_PANE.width + 2 * MULTI_VIEW_MIN_PANE.gap &&
          height >= min_grid_height)),
  )
  // The caller's preference survives while a small viewer temporarily collapses the grid
  let is_multi_view_active = $derived(
    display_mode === `structure` && multi_view && multi_view_available,
  )
  const slice_volumes = $derived(slice_sources(volumetric_data ?? [], volume_provider?.slice))
  const slice_layout_available = $derived(
    slice_volumes.length > 0 && controls_config.visible(`view-mode`),
  )
  // Split mode shows the 3D scene next to the cross-section, so 3D-only chrome stays on
  let has_3d_view = $derived(display_mode !== `slice`)
  let multi_layout_available = $derived(
    multi_view_available && controls_config.visible(`multi-view`),
  )
  let layout_control_visible = $derived(
    (display_mode !== `structure` && !slice_volumes.length) ||
      slice_layout_available ||
      (display_mode === `structure` && multi_layout_available),
  )
  let current_layout = $derived(
    STRUCTURE_LAYOUTS[
      display_mode === `structure` ? (is_multi_view_active ? `multi` : `single`) : display_mode
    ],
  )
  let multi_view_unavailable_reason = $derived(
    views.length < 2
      ? `Configure at least two views to enable multi-view`
      : !multi_view_available
        ? `Each pane needs ${MULTI_VIEW_MIN_PANE.width}×${MULTI_VIEW_MIN_PANE.height} px. Enlarge the viewer or use fullscreen.`
        : undefined,
  )
  let focused = $state(false)
  const no_hover = new MediaQuery(`(hover: none)`)
  let view_layout_menu_open = $state(false)
  // The flight planner opens pinned: planning orbits the camera in the viewer beside it
  const { is_pane_open, set_pane_open, pane_setter, pin_of } =
    create_viewer_panes<StructurePane>(
      { get: () => active_pane, set: (pane) => (active_pane = pane) },
      () => pinned_panes,
      [`flight`],
    )
  function select_structure_layout(mode: StructureLayoutMode): void {
    if (mode === `slice` || mode === `split`) display_mode = mode
    else {
      display_mode = `structure`
      multi_view = mode === `multi`
    }
    view_layout_menu_open = false
  }

  // === scene inputs ===
  // Speed mode caps tessellation at render time rather than rewriting the user's setting
  let effective_sphere_segments = $derived(
    performance_mode === `speed` && site_count(session.supercell_structure) > 200
      ? Math.min(scene_props.sphere_segments ?? 12, 12)
      : scene_props.sphere_segments,
  )
  let active_scene_sites = $derived([...new Set(session.highlighted_sites)])
  // Primary-pane outputs: scene/camera for export, readouts for the controls pane
  let scene = $state<Scene | undefined>(undefined)
  let camera = $state<Camera | undefined>(undefined)
  let slice_loading = $state(false)
  const slice_volume = $derived(
    slice_volumes.find(({ id }) => id === active_volume_id && !hidden_volume_ids.has(id)),
  )
  // Split mode marks the cross-section's plane in the 3D scene
  let slice_polygon = $derived.by(() => {
    if (display_mode !== `split` || !slice_volume) return []
    const settings = create_volume_slice_settings(slice_settings)
    const plane = settings.show_plane && resolve_slice_plane(slice_volume, settings)
    return plane ? slice_cell_polygon(slice_volume, plane) : []
  })
  let displacement_summary = $state<DisplacementSummary | null>(null)
  let polyhedra_rendered_elements = $state<string[]>([])
  let trajectory_lines_result = $state<TrajectoryLinesStats | null>(null)
  let reset_camera_available = $derived(
    has_3d_view && session.any_camera_moved && controls_config.visible(`reset-camera`),
  )
  // Inputs shared by every StructureViewport; camera bindings and chrome differ per pane
  const viewport_states: NonNullable<
    ComponentProps<typeof StructureViewport>[`view_state`]
  >[] = []
  const pane_props = (pane_idx: number, view: StructureView) => ({
    label: is_multi_view_active ? view.label : undefined,
    view_scene_props: view.scene_props,
    view_state: (viewport_states[pane_idx] ??= {
      get_pose_key: () =>
        pane_idx === 0 ? JSON.stringify([camera_position, camera_target]) : ``,
    }),
    in_grid: is_multi_view_active,
    active: is_multi_view_active && session.active_pane_idx === pane_idx,
    interactive: !is_multi_view_active || session.active_pane_idx === pane_idx,
    on_activate: () => (session.active_pane_idx = pane_idx),
    reset_token: session.reset_token,
    report_moved: (moved: boolean) => session.report_pane_moved(pane_idx, moved),
  })
  // Every viewport prop reads this bundle, so nothing in it may change per trajectory frame:
  // Svelte re-walks a derived's whole reaction subtree once per dependency path that marks
  // it, and the frame-varying inputs below reached it through a dozen paths, walking ~40k
  // reaction edges per played frame.
  // The settings go by reference, not copied: the scene reads each one through its own
  // signal, so editing one marks only that setting's readers (a copy made every edit re-run
  // polyhedra, fitting and every other scene derived on an atom-radius change).
  let shared_viewport_props = $derived({
    session,
    series_key,
    reference_structure,
    scene_props,
    gizmo: scene_props.gizmo,
    volumetric_data,
    volume_provider,
  })
  // The viewer's own overrides of scene settings, read through getters for the same reason:
  // a cutaway or opacity slider marks only the scene props it feeds
  const scene_overrides = {
    get atom_color_field() {
      return atom_color_field
    },
    get tooltip() {
      return tooltip
    },
    get atom_opacity() {
      return atom_opacity
    },
    get volume_color_field() {
      return volume_color_field
    },
    get volume_opacity() {
      return volume_opacity
    },
    get cutaway() {
      return cutaway
    },
    get defer_expensive_geometry() {
      return defer_expensive_geometry
    },
    get sphere_segments() {
      return effective_sphere_segments
    },
    get slice_polygon() {
      return slice_polygon
    },
    get bonding_strategy() {
      return bonding_strategy
    },
    get bonding_options() {
      return { [bonding_strategy]: bonding_options }
    },
    get scene_children() {
      return scene_children
    },
    get vector_max_magnitudes() {
      return vector_max_magnitudes
    },
  }
  // Scene inputs that follow the displayed frame (tool_trail_positions too, as it reads the
  // frame's tool_input), passed beside the bundle above like active_sites and property_colors
  let frame_scene_props = $derived({
    render_token,
    on_rendered,
    show_cell_vectors: resolve_cell_vectors(scene_props.show_cell_vectors, structure),
    trajectory_position_stream: trail_stream,
    show_trajectory_lines: show_trails,
    // A run's paths are mostly shorter than an atom's radius, so they draw emphasized (see
    // TrajectoryLines), whole and ending at the shown geometry, at every step.
    ...(tool_trail_positions
      ? {
          trajectory_lines_emphasis: true,
          trajectory_line_frame_stride: 1,
          trajectory_line_trail_frames: 0,
          trajectory_line_end_frame: undefined,
        }
      : { trajectory_line_end_frame }),
  })

  // Live read-only results: consumers bind:this and read analysis without copying outputs
  // through effects or exposing setters that the next render would overwrite. sym_data and
  // wyckoff_positions stay empty until the viewer is used unless analyze_symmetry is true.
  export const analysis = {
    get displayed_structure() {
      return session.displayed_structure
    },
    // The cell behind the display (after the cell-type transform and element mapping, before
    // supercell copies and image atoms), which the info pane analyzes
    get base_structure() {
      return session.mapped_base_structure
    },
    // Index into base_structure of a displayed site (as `selected_sites` names them): a
    // periodic image's or supercell copy's source site
    base_site_idx(scene_idx: number): number | undefined {
      const site = session.displayed_structure?.sites[scene_idx]
      return site && session.to_base_site_idx(site, scene_idx)
    },
    // The bond search the scene draws its bonds with (invalid settings already replaced by
    // the strategy's defaults), so an analysis of base_structure can bond alike
    get bonding() {
      return { strategy: bonding_strategy, bonding_options }
    },
    get wyckoff_positions() {
      return session.wyckoff_rows
    },
    get sym_data() {
      return sym_data
    },
    get symmetry_error() {
      return symmetry_error
    },
    get displacement_rmsd() {
      return displacement_summary?.rmsd
    },
    // the last isosurface meshing failure, also shown as a dismissible notice
    get isosurface_error() {
      return isosurface_error
    },
  }
  // Selection follows a field ID through replacement/reordering and resets only after removal.
  $effect(() => {
    void volume_by_id
    // Normalize against the same fields as the controls, even while the pane is closed.
    if (display_mode !== `structure` && volumetric_data?.length && !slice_volumes.length)
      display_mode = `structure`
    const candidates = display_mode === `structure` ? (volumetric_data ?? []) : slice_volumes
    const selected_id = normalize_active_volume_id(active_volume_id, candidates)
    if (selected_id !== active_volume_id) active_volume_id = selected_id
  })
  // untrack: collapsing reads the moved-pane set, which must not re-run this on camera moves
  $effect(() => {
    if (!is_multi_view_active) untrack(session.collapse_to_primary_pane)
  })

  let camera_position = $derived(scene_props.camera_position)
  let camera_target = $derived(scene_props.camera_target)

  // === camera context ===
  // A new series (not coordinate-only frames) re-frames the camera unless the caller supplied
  // an explicit pose. Cell changes within a series (supercell, cell type, a dataset's frames)
  // carry the camera along in StructureScene. The session's own writes (atom edits, undo) are
  // the user's, so the whole pose stays put; a file loaded mid-edit still re-frames.
  let previous_series_key: unknown = untrack(() => series_key)
  $effect.pre(() => {
    if (series_key === previous_series_key) return
    previous_series_key = series_key
    untrack(() => {
      if (session.own_write) return
      session.clear_moved_panes()
      // Keep an explicit caller pose intact when replacing the structure.
      if (scene_props.camera_target !== undefined || scene_props.camera_position !== undefined)
        return
      camera_position = undefined
      camera_target = undefined
    })
  })

  // === keyboard ===
  const shortcut_flash = create_shortcut_flash()
  // Returns true when the key was handled so viewer_keydown suppresses the browser default
  function handle_keydown(event: KeyboardEvent): boolean {
    if (active_tool_view?.content || is_editable_event_target(event.target)) return false
    const editing_bonds = measure_mode === `edit-bonds`
    const editing_atoms = measure_mode === `edit-atoms`
    // Escape unwinds fields, selection, then edit mode, without shortcut flashes. Open panes
    // claim it first (DraggablePane's Escape layer).
    if (event.key === `Escape`) {
      if (editing_atoms && session.add_atom_mode) session.add_atom_mode = false
      else if (editing_atoms && session.change_element_mode)
        session.change_element_mode = false
      else if ((editing_bonds || editing_atoms) && selected_sites.length > 0)
        session.clear_selection()
      else if (editing_bonds || editing_atoms) measure_mode = `distance`
      else return false
      return true
    }
    const key = event.key.toLowerCase()
    const has_modifier = event.ctrlKey || event.metaKey
    const plain = !has_modifier && !event.altKey
    // autorepeat must not flip a toggle over and over while a key is held down
    const plain_press = plain && !event.repeat
    const is_undo = has_modifier && key === `z` && !event.shiftKey
    const is_redo = has_modifier && (key === `y` || (key === `z` && event.shiftKey))

    if ((editing_bonds || editing_atoms) && (is_undo || is_redo)) {
      const [step, history, what] = editing_bonds
        ? [
            is_undo ? session.undo_bond_edit : session.redo_bond_edit,
            session.bond_history,
            ` bond edit`,
          ]
        : [is_undo ? session.undo : session.redo, session.history, ``]
      if (!step()) return false
      const left = (is_undo ? history.undo_stack : history.redo_stack).length
      show_toast(`${is_undo ? `Undo` : `Redo`}${what} (${left} left)`)
      shortcut_flash.show(is_undo ? `undo` : `redo`)
      return true
    }
    if (editing_bonds && plain && (key === `a` || key === `d`)) {
      const next_mode = key === `a` ? `add` : `delete`
      if (bond_edit_mode !== next_mode) shortcut_flash.show(`bond-${next_mode}`)
      bond_edit_mode = next_mode
      return true
    }
    if (editing_atoms) {
      if (event.key === `Delete` || event.key === `Backspace`) return session.delete_selected()
      if (key === `a` && plain_press) {
        session.add_atom_mode = !session.add_atom_mode
        shortcut_flash.show(`measure`)
        return true
      }
      if (key === `e` && plain_press && selected_sites.length > 0) {
        session.change_element_mode = !session.change_element_mode
        shortcut_flash.show(`measure`)
        return true
      }
      if (key === `d` && has_modifier) return session.duplicate_selected()
    }
    // Plain `r` (Cmd/Ctrl+R is browser reload; Shift+R left free)
    if (key === `r` && plain && !event.shiftKey && reset_camera_available) {
      session.reset_all_cameras()
      shortcut_flash.show(`layout`)
      return true
    }
    // View toggles are plain letters everywhere; typing is already excluded by the editable
    // guard above. `f` is owned by FullscreenButton, which arbitrates it between nested
    // viewers. Chords stay the browser's and the host's.
    if (key === `i` && plain_press && has_3d_view && controls_config.visible(`info-pane`)) {
      set_pane_open(`info`, !is_pane_open(`info`))
      shortcut_flash.show(`info`)
      return true
    }
    if (
      key === `g` &&
      plain_press &&
      display_mode === `structure` &&
      controls_config.visible(`multi-view`) &&
      (multi_view_available || multi_view)
    ) {
      multi_view = !multi_view
      shortcut_flash.show(`layout`)
      return true
    }
    // Layer toggles, only while viewing: in edit modes they would hide what is being edited.
    // Shift only picks image atoms (Shift+A); Shift+B/P stay free.
    const layer_key = key === `a` || (!event.shiftKey && (key === `b` || key === `p`))
    if (plain_press && has_3d_view && !editing_bonds && !editing_atoms && layer_key) {
      const show_atoms = !(scene_props.show_atoms ?? DEFAULTS.structure.show_atoms)
      const [label, on] =
        key === `b`
          ? [`Bonds`, toggle_layer(`show_bonds`)]
          : key === `p`
            ? [`Polyhedra`, toggle_layer(`show_polyhedra`)]
            : event.shiftKey
              ? [`Image atoms`, (show_image_atoms = !show_image_atoms)]
              : [`Atoms`, (scene_props.show_atoms = show_atoms)]
      show_toast(`${label} ${on ? `on` : `off`}`)
      return true
    }
    return false
  }
  // Bonds and polyhedra are shown per structure kind (always / crystals / molecules / never):
  // turning one off remembers the mode so turning it back on restores it, falling back to
  // `always` when the remembered mode excludes this structure. Returns whether it is now on.
  const modes_before_off: Partial<Record<`show_bonds` | `show_polyhedra`, ShowBonds>> = {}
  function toggle_layer(setting: `show_bonds` | `show_polyhedra`): boolean {
    const crystal = Boolean(structure && `lattice` in structure)
    const current = scene_props[setting] ?? DEFAULTS.structure[setting]
    if (applies_to_structure(current, crystal)) {
      modes_before_off[setting] = current
      scene_props[setting] = `never`
      return false
    }
    const remembered = modes_before_off[setting]
    scene_props[setting] =
      remembered && applies_to_structure(remembered, crystal) ? remembered : `always`
    return true
  }
  // Hover (window) path: destructive edit keys require focus, not just a hovering pointer
  const keys = viewer_keydown(
    handle_keydown,
    (event) => !measure_mode.startsWith(`edit-`) && handle_keydown(event),
  )
  const key_walk = key_walk_root() // the active pane's atoms, by keyboard (see KeyWalk)
  const wheel_gate = wheel_zoom_gate()

  // Only override the themed --scene-bg when a color is given, its own alpha scaled by the
  // opacity. Any CSS color: appending an alpha byte made `white` or `#fff` invalid, which drops
  // the var() fallback too and leaves the viewer transparent. Colors the browser resolves
  // later (var(), currentColor) go through color-mix, which scales their alpha the same way.
  let background_override = $derived.by(() => {
    if (!background_color) return undefined
    const opacity = clamp(background_opacity, 0, 1)
    const parsed = rgb(background_color)
    return parsed.displayable()
      ? parsed.copy({ opacity: parsed.opacity * opacity }).formatRgb()
      : `color-mix(in srgb, ${background_color} ${format_num(opacity, `.1~%`)}, transparent)`
  })
  // Show only factors that affect visible tensors. Most layers need no site scan.
  const tensor_scales = $derived.by(() => {
    const { site_tensor, show_atoms = DEFAULTS.structure.show_atoms } = scene_props
    if (!show_atoms || !site_tensor) return []
    const layers = [site_tensor, ...(site_tensor.overlays ?? [])]
    return layers.flatMap((layer) => {
      const { key, element_scales, normalize_sites } = layer
      if (!tensor_visible(layer) || (!element_scales && !normalize_sites)) return []
      const label = layers.length > 1 ? tensor_title(key) : `Tensor scale`
      const elements = tensor_elements(session.render_structure, key).filter(
        (element) =>
          !hidden_elements.has(element) && !layer.hidden_elements?.includes(element),
      )
      if (!elements.length) return []
      if (normalize_sites) return [{ key, label, factors: [`Normalized per site`] }]
      const factors = elements.flatMap((element) => {
        const factor = element_scales?.[element]
        return factor === undefined || factor === 1
          ? []
          : [`${element} ×${format_num(factor, `.4~g`)}`]
      })
      return factors.length ? [{ key, label, factors }] : []
    })
  })

  // === site sidebar ===
  // The structure's own sites: image atoms drawn at cell faces repeat them. get_pbc_image_sites
  // appends images after the sites it copies, so a row's index stays its scene index and the
  // rows end where that suffix starts (found without a pass over every site).
  let scene_sites = $derived(session.render_structure?.sites ?? [])
  let sidebar_sites = $derived.by(() => {
    const end = scene_sites.findLastIndex((site) => !is_image_site(site)) + 1
    return end === scene_sites.length ? scene_sites : scene_sites.slice(0, end)
  })
  // The source atom (table row) of the hovered site: an image atom points at the site it copies
  let hovered_atom = $derived(
    hovered_site_idx === null
      ? null
      : get_image_source_idx(scene_sites[hovered_site_idx], hovered_site_idx),
  )
  $effect(() => atom_link.publish(hovered_atom))
  let sidebar_width = $state(0)
  // Fullscreen takes the row around the viewer, so sidebars docked beside it (the site table, a
  // host's tool panel) stay in view and take width from the scene instead of covering it
  let fullscreen_root = $state<HTMLDivElement>()
  // own element: an unbound `wrapper` prop resets whenever a parent's spread props re-evaluate
  let root = $state<HTMLDivElement>()
  // A host that turns the table off and hides its button (Trajectory) never pays for the scan,
  // and a drag (which only moves atoms) keeps the last result until its release
  let site_data_seen = false
  let site_data_available = $derived.by(() => {
    if (session.dragging_atoms) return site_data_seen
    return (site_data_seen =
      (site_sidebar !== false || controls_config.visible(`site-table`)) &&
      has_site_data(sidebar_sites))
  })
  // Row width (px) an `auto` site sidebar docks from, measured with the sidebar included (0
  // once it unmounts) so docking it cannot shrink the viewer below the bar. Narrower, the
  // viewer would keep under ~600 px, where its floating panes (export, info, ~28em) cover
  // most of the scene.
  const SIDEBAR_DOCK_MIN_WIDTH = 900
  let site_sidebar_shown = $derived(
    site_data_available &&
      (site_sidebar === true ||
        (site_sidebar === `auto` && width + sidebar_width >= SIDEBAR_DOCK_MIN_WIDTH)),
  )
  // With a docked sidebar or in fullscreen the outer row takes the caller's size, the viewer fills it
  let row_sized = $derived(site_sidebar_shown || fullscreen)
  // The site table is imported when the sidebar first shows. A failed import (offline, a stale
  // chunk after a deploy) closes the sidebar and reports why.
  let SiteTableComponent = $state.raw<typeof SiteTable>()
  let site_table_loading = false // one import at a time, however often the sidebar toggles
  let unmounted = false
  // Prediction output must not outlive the viewer in a caller's bound document, so release
  // it, but leave the input unread: teardown reads re-run callers' stale deriveds
  onDestroy(() => {
    unmounted = true
    toast_store.destroy()
    tool_controller.dispose()
    if (tool_overlay) apply_tool_overlay(null, false)
  })
  $effect(() => {
    if (!site_sidebar_shown || SiteTableComponent || site_table_loading) return
    site_table_loading = true
    load_site_table().then(
      (component) => (SiteTableComponent = component),
      (exc: unknown) => {
        site_table_loading = false
        if (unmounted) return
        site_sidebar = false
        error_msg = `Site table failed to load: ${to_error(exc).message}`
        on_error?.({ error_msg })
      },
    )
  })
</script>

<div class="structure-fullscreen-root" bind:this={fullscreen_root}>
  <div
    class={[`structure-site-layout`, { 'docked-sidebar-row': site_sidebar_shown }]}
    style={row_sized ? outer_style : undefined}>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      style:--struct-viewport-gap="{MULTI_VIEW_MIN_PANE.gap}px"
      style:--scene-bg={background_override}
      style:--struct-pane-max-height="calc({height}px - 50px)"
      role="application"
      tabindex="0"
      aria-label="Structure viewer"
      bind:this={() => root, (node) => (wrapper = root = node)}
      bind:contentRect={null, (box: DOMRectReadOnly) => ({ width, height } = box)}
      data-export-backdrop
      {...rest}
      onpointerdown={chain_handlers(demand_symmetry, rest.onpointerdown)}
      onpointermove={chain_handlers(({ movementX, movementY }: PointerEvent) => {
        // not content scrolling under a resting cursor, which moves the pointer by nothing
        if (movementX || movementY) demand_symmetry()
      }, rest.onpointermove)}
      onpointerenter={chain_handlers(() => (hovered = true), rest.onpointerenter)}
      onpointerleave={chain_handlers(() => (hovered = false), rest.onpointerleave)}
      onfocusin={chain_handlers(() => (focused = symmetry_demanded = true), rest.onfocusin)}
      onfocusout={chain_handlers((event: FocusEvent) => {
        if (!(event.relatedTarget instanceof Node && root?.contains(event.relatedTarget)))
          focused = false
      }, rest.onfocusout)}
      style={row_sized ? `height: 100%; width: 100%; min-width: 0` : outer_style}
      class={[
        [`structure`, rest.class],
        {
          dragover,
          active: active_pane !== null || pinned_panes.size > 0,
          'multi-view': is_multi_view_active,
        },
      ]}
      {@attach drop_zone}
      {@attach keys}
      {@attach key_walk.attach}
      {@attach wheel_gate}>
      <LiveMessage message={key_walk.message} />
      {@render children?.({ structure, fullscreen })}
      {#if loading}
        <TaskStatus overlay spinner label="Loading structure..." />
      {/if}
      <!-- top-center, so warnings neither cover the atom legend (bottom-right) nor each other -->
      <ViewerNotices>
        <StatusMessage
          bind:message={parse_warning_msg}
          type="warning"
          dismissible
          class="parse-warnings" />
        {#if
          parse_warning_msg &&
          picker &&
          picker.structure === structure &&
          cif_symmetry?.mode === `listed` &&
          cif_symmetry.settings.length
        }
          {#key picker}
            {#await import('./CifPreview.svelte') then { default: CifPreview }}
              <CifPreview
                block={picker.blocks[picker.index].content}
                settings={cif_symmetry.settings}
                listed={site_count(structure)} />
            {/await}
          {/key}
        {/if}
        {#if inference_msg}
          <StatusMessage
            bind:message={inference_msg}
            type="info"
            dismissible
            style="background: var(--page-bg, Canvas); color: var(--text-color, CanvasText)" />
        {/if}
        {#if scene_shown && symmetry_shown && symmetry_error}
          <StatusMessage
            bind:message={symmetry_error}
            type="warning"
            dismissible
            class="symmetry-error" />
        {/if}
        {#if scene_shown && tensor_warning}
          <StatusMessage
            bind:message={tensor_warning}
            type="warning"
            dismissible
            class="tensor-warning" />
        {/if}
        {#if scene_shown && isosurface_error}
          <StatusMessage
            bind:message={isosurface_error}
            type="warning"
            dismissible
            class="isosurface-error" />
        {/if}
      </ViewerNotices>
      {#if show_host_tool && structure_host_tool.component && session.tool_input?.sites.length}
        <div class="host-tool" style:display={active_tool_view?.content ? `none` : `contents`}>
          <structure_host_tool.component
            structure={session.tool_input}
            prediction={saved_prediction}
            overlay_visible={tool_overlay_visible}
            set_overlay_visible={set_tool_overlay_visible}
            start_run={start_tool_run} />
        </div>
      {/if}
      {#if active_tool_view?.content}
        <div class="host-view">
          {@render active_tool_view.content({
            scene_props,
            supercell_scaling,
            show_image_atoms,
            image_atom_completion,
          })}
        </div>
      {:else}
        {#if tool_output_notice}
          <p
            role="status"
            data-export-exclude
            style="position: absolute; bottom: 1rem; left: 1rem; right: 1rem; z-index: 2; background: var(--pane-bg, #222); padding: 0.6rem; border-radius: 0.4rem">
            {tool_output_notice}
            {#if active_overlay && !session.shows_input_frame}
              <button type="button" onclick={() => (cell_type = `original`)}>
                Use original cell
              </button>
            {/if}
            {#if
              active_overlay &&
              session.has_supercell &&
              (volumetric_data ?? []).some(
                (volume) => owned_volume_set.has(volume.id) && !volume.periodic,
              )
            }
              <button type="button" onclick={() => (supercell_scaling = `1x1x1`)}>
                Reset supercell to 1×1×1
              </button>
            {/if}
            <button type="button" onclick={tool_controller.clear}>Clear prediction</button>
          </p>
        {/if}
        {#if has_scene_content || ordering_report}
          <ViewerChrome
            {controls_config}
            bind:fullscreen
            wrapper={fullscreen_root}
            on_fullscreen_change={(value) =>
              on_fullscreen_change?.({ structure, fullscreen: value })
            }
            style="--viewer-buttons-gap: var(--struct-buttons-gap, 4pt); --viewer-buttons-btn-padding: var(--struct-buttons-btn-padding, 1px 2px); --viewer-buttons-align: var(--struct-buttons-align, stretch); --viewer-buttons-hover-bg: transparent; --viewer-buttons-hover-color: light-dark(#000, #fff)">
            {#if
              picker &&
              picker.blocks.length > 1 &&
              picker.structure === structure &&
              controls_config.visible(`cif-block`)
            }
              <select
                aria-label="CIF block"
                title="CIF block"
                style:max-width="min(15em, 35cqw)"
                value={picker.index}
                disabled={loading}
                onchange={(event) => select_block(event.currentTarget)}>
                {#each picker.blocks as block, idx (idx)}
                  <option value={idx}>{display_idx(idx)} · data_{block.name}</option>
                {/each}
              </select>
            {/if}
            {#if layout_control_visible}
              <ToolbarMenu
                bind:open={view_layout_menu_open}
                label="View layout: {current_layout.label}"
                class="view-layout-dropdown"
                button_style={shortcut_flash.style(`layout`)}>
                {#snippet button()}<Icon icon={current_layout.icon} />{/snippet}
                {#each Object.values(STRUCTURE_LAYOUTS) as { mode, icon, label } (mode)}
                  {#if
                    mode === `single` ||
                    (mode === `multi` ? multi_layout_available : slice_layout_available)
                  }
                    <button
                      type="button"
                      class={['view-mode-option', { selected: current_layout.mode === mode }]}
                      {...
                        mode === `multi`
                          ? shortcut_attrs(SHORTCUTS.multi_view, label)
                          : { title: label }
                      }
                      aria-pressed={current_layout.mode === mode}
                      onclick={() => select_structure_layout(mode)}>
                      <Icon {icon} />
                      <span>{label}</span>
                    </button>
                  {/if}
                {/each}
                {#if reset_camera_available}
                  <button
                    type="button"
                    class="view-mode-option reset-camera"
                    title={RESET_VIEW_TITLE}
                    aria-keyshortcuts={SHORTCUTS.reset_camera.keys}
                    onclick={() => {
                      session.reset_all_cameras()
                      view_layout_menu_open = false
                    }}>
                    <Icon icon={Reset} />
                    <span>Reset view <kbd>r</kbd></span>
                  </button>
                {/if}
              </ToolbarMenu>
            {/if}

            {#if has_3d_view && enable_measure_mode && controls_config.visible(`measure-mode`)}
              <StructureEditToolbar {session} shortcut_style={shortcut_flash.style} />
            {/if}

            {#if
              site_data_available &&
              !site_sidebar_shown &&
              controls_config.visible(`site-table`)
            }
              <button
                type="button"
                title="Show the site table"
                aria-label="Show the site table"
                onclick={() => (site_sidebar = true)}>
                <Icon icon={HeatmapTableIcon} />
              </button>
            {/if}

            {#if
              has_3d_view &&
              session.mapped_base_structure &&
              session.displayed_structure &&
              controls_config.visible(`info-pane`)
            }
              <StructureInfoPane
                structure={session.mapped_base_structure}
                displayed_structure={session.render_structure}
                {bonding_strategy}
                {bonding_options}
                bind:pane_open={() => is_pane_open(`info`), pane_setter(`info`)}
                pin={pin_of(`info`)}
                bind:highlighted_sites
                bind:hovered_site_idx
                bind:selected_sites
                {sym_data}
                wyckoff_positions={session.wyckoff_rows}
                toggle_props={{
                  style: shortcut_flash.style(`info`),
                  ...shortcut_attrs(SHORTCUTS.info_pane),
                }}
                shortcut_scopes={[
                  `viewer`,
                  `structure`,
                  `camera`,
                  // layer toggles only while viewing; each edit mode lists only its own keys
                  measure_mode === `edit-atoms`
                    ? `structure-edit-atoms`
                    : measure_mode === `edit-bonds`
                      ? `structure-edit-bonds`
                      : `structure-view`,
                ]}
                {@attach attach_tooltip({ content: `Structure info pane` })} />
            {/if}

            {#if export_formats?.length !== 0 && controls_config.visible(`export-pane`)}
              <StructureExportPane
                {export_formats}
                export_filename={
                  export_filename ??
                  (display_mode === `slice`
                    ? filename_slug(slice_volume?.label ?? `volume`, `slice`)
                    : undefined)
                }
                {on_export}
                prediction={saved_prediction ?? undefined}
                on_clear_prediction={tool_controller.clear}
                on_reset_prediction_surfaces={reset_prediction_surfaces}
                bind:export_pane_open={() => is_pane_open(`export`), pane_setter(`export`)}
                bind:flight_pane_open={() => is_pane_open(`flight`), pane_setter(`flight`)}
                {pin_of}
                structure={session.mapped_normalized_structure}
                {series_key}
                {sym_data}
                wrapper={root}
                {scene}
                enable_3d_export={has_3d_view}
                slice_loading={display_mode !== `structure` && slice_loading}
                {enable_exports}
                bind:png_dpi
                pane_props={{ style: `--pane-max-height: var(--struct-pane-max-height)` }} />
            {/if}

            {#if controls_config.visible(`controls`)}
              <StructureControls
                bind:controls_open={() => is_pane_open(`controls`), pane_setter(`controls`)}
                pin={pin_of(`controls`)}
                {scene_props}
                vector_series_keys={Object.keys(vector_max_magnitudes ?? {})}
                vector_series_pending={vector_maxima_pending}
                bind:host_trail_shown={
                  () => host_trail_shown,
                  (shown) =>
                    (hidden_trail_run_id = shown ? null : (active_overlay?.run_id ?? null))
                }
                trajectory_position_stream={trail_stream}
                bind:show_image_atoms
                bind:image_atom_completion
                bind:keep_molecules_whole
                bind:supercell_scaling
                bind:background_color
                bind:background_opacity
                bind:color_scheme
                bind:atom_color_config
                bind:cell_type
                bind:volumetric_data
                bind:isosurface_settings={
                  () => iso_settings, (value) => (isosurface_settings = value)
                }
                bind:slice_settings
                {volume_provider}
                {slice_volumes}
                bind:active_volume_id
                {display_mode}
                bind:multi_view
                multi_view_control_visible={controls_config.visible(`multi-view`)}
                {multi_view_unavailable_reason}
                structure={tool_structure}
                {sym_data}
                {polyhedra_rendered_elements}
                {displacement_summary}
                {trajectory_lines_result}
                on_reset_camera={
                  reset_camera_available ? session.reset_all_cameras : undefined
                }
                bind:fly_to_request={session.fly_to_request}
                {persist_settings}
                {controls_extra}
                order_disorder={enable_order_disorder ? order_disorder : undefined}
                {ordering_report} />
            {/if}

            {@render top_right_controls?.()}
          </ViewerChrome>

          {#if show_legend && has_3d_view && structure && site_count(structure)}
            <AtomLegend
              bind:atom_color_config
              property_colors={session.property_colors}
              elements={get_element_counts(session.supercell_structure ?? structure)}
              bind:hidden_elements
              bind:hidden_prop_vals={session.hidden_prop_vals}
              bind:element_mapping={session.element_mapping}
              bind:element_radius_overrides={session.element_radius_overrides}
              bind:site_radius_overrides={session.site_radius_overrides}
              selected_sites={measure_mode === `edit-atoms` ? session.selected_sites : []}
              structure={session.render_structure}
              show_mode_toggle={hovered || focused || no_hover.current}
              {sym_data}
              on_symmetry_needed={open_symmetry_menu}>
              {#snippet children()}
                {#if tensor_scales.length}
                  <div class="tensor-scales">
                    {#each tensor_scales as { key, label, factors } (key)}
                      <div>{label} · {factors.join(` · `)}</div>
                    {/each}
                  </div>
                {/if}
                <!-- A lattice is enough: repeating a cell is well defined whatever its pbc flags say
            (the phonon explorer tiles a deliberately aperiodic cell), while the primitive and
            conventional buttons inside gate themselves on sym_data -->
                {#if is_crystal(structure)}
                  <CellSelect
                    bind:supercell_scaling
                    bind:cell_type
                    {sym_data}
                    analyzing={symmetry_analyzing}
                    on_symmetry_needed={open_symmetry_menu} />
                {/if}
              {/snippet}
            </AtomLegend>
          {/if}

          <!-- The primary pane binds scene/camera for export and keeps the camera pose local,
      reporting camera changes through on_camera_move/reset. -->
          {#snippet primary_viewport(view: StructureView)}
            <StructureViewport
              {...pane_props(0, view)}
              {on_camera_move}
              {on_camera_reset}
              {...shared_viewport_props}
              isosurface_settings={pane_isosurfaces(view.isosurface_settings)}
              {scene_overrides}
              {frame_scene_props}
              active_sites={active_scene_sites}
              property_colors={session.property_colors}
              camera_direction={view.direction ?? scene_props.camera_direction}
              camera_up={view.direction ? undefined : scene_props.camera_up}
              camera_projection={view.projection ?? scene_props.camera_projection}
              bind:camera_position
              bind:camera_target
              bind:fly_to_request={session.fly_to_request}
              bind:displacement_summary
              bind:scene
              bind:camera
              {hidden_elements}
              bind:polyhedra_rendered_elements
              bind:trajectory_lines_result />
          {/snippet}

          {#snippet extra_viewport(view: StructureView, pane_idx: number)}
            <StructureViewport
              {...pane_props(pane_idx, view)}
              {...shared_viewport_props}
              isosurface_settings={pane_isosurfaces(view.isosurface_settings)}
              {scene_overrides}
              {frame_scene_props}
              active_sites={active_scene_sites}
              property_colors={session.property_colors}
              camera_direction={view.direction}
              camera_projection={view.projection ?? scene_props.camera_projection}
              {hidden_elements} />
          {/snippet}

          {#snippet slice_view()}
            <!-- the viewer's own export covers the slice -->
            <VolumeSliceView
              volume={slice_volume}
              bind:loading={slice_loading}
              {volume_provider}
              bind:settings={slice_settings}
              export_formats={[]} />
          {/snippet}

          <!-- One stage for every layout, so switching between the cross-section and the split
          view keeps the slice (and between 3D and split the scene) mounted. No GPU adapter in
          SSR and the vitest runner, where only the cross-section renders. -->
          {#if display_mode === `slice` || webgpu_available()}
            <div
              class={[
                `viewport-stage`,
                { multi: is_multi_view_active, split: display_mode === `split` },
              ]}
              style:--struct-grid-columns={is_multi_view_active ? grid_columns : undefined}>
              {#if has_3d_view}
                {@render primary_viewport(
                  multi_view && display_mode === `structure` ? (views[0] ?? {}) : {},
                )}
                {#if is_multi_view_active}
                  {#each views.slice(1) as view, idx (idx)}
                    {@render extra_viewport(view, idx + 1)}
                  {/each}
                {/if}
              {/if}
              {#if display_mode !== `structure`}{@render slice_view()}{/if}
            </div>
          {/if}

          <Toast
            store={toast_store}
            position="bottom-center"
            dismissible={false}
            pause_on_hover={false}
            focus_hotkey={null}
            class="viewer-toast" />
        {:else if !loading && !error_msg}
          <!-- the loading overlay and an error card stand in for the empty state: its label would
               show through them -->
          {#if !structure && allow_file_drop}
            <EmptyState overlay>
              <h3>Drop a structure file</h3>
              <p>
                Supports CIF, POSCAR, JSON, (ext)XYZ, MAGRES and NMR output from VASP or ORCA
              </p>
            </EmptyState>
          {:else}
            <EmptyState
              overlay
              message={
                structure ? `No sites found in structure` : `No structure to display`
              } />
          {/if}
        {/if}
      {/if}
      <ViewerError bind:message={error_msg} dismissible />
    </div>
    {#if site_sidebar_shown}
      <DockedSidebar
        label="site table"
        class="structure-site-sidebar"
        {@attach see_through_sidebar}
        bind:width={sidebar_width}>
        {#snippet header()}
          Sites ({sidebar_sites.length})
          <button
            type="button"
            class="close-btn"
            aria-label="Close the site table"
            title="Close the site table"
            onclick={() => (site_sidebar = false)}>
            <Icon icon={Close} />
          </button>
        {/snippet}
        <SiteTableComponent
          sites={sidebar_sites}
          bind:selected_atoms={selected_sites}
          bind:hovered_atom={
            () => hovered_atom ?? atom_link.linked, (atom) => (hovered_site_idx = atom)
          }
          export_filename="structure-sites"
          scroll_props={{ style: DOCKED_SCROLL_STYLE }}
          {...site_table_props} />
        {#if !SiteTableComponent}
          <StatusMessage message="Loading site table…" type="info" style="border: none" />
        {/if}
      </DockedSidebar>
    {/if}
  </div>
</div>

<style>
  .structure-fullscreen-root:not(:fullscreen) {
    display: contents;
  }
  .structure-fullscreen-root:fullscreen {
    display: flex;
    overflow: hidden;
    /* the viewer row fills what docked siblings leave, whatever size the caller's style asks */
    > .structure-site-layout {
      display: flex;
      flex: 1 1 0;
      width: auto !important;
      min-width: 0 !important;
      max-width: none !important;
      height: 100% !important;
    }
    > .structure-site-layout.docked-sidebar-row {
      display: grid;
    }
  }
  /* Transparent unless docked: the viewer stays the caller's element, styled and sized as before */
  .structure-site-layout:not(.docked-sidebar-row) {
    display: contents;
  }
  .structure-site-layout.docked-sidebar-row {
    height: var(--struct-height, auto);
    contain: size;
    contain-intrinsic-height: 500px;
    min-height: 0;
    width: var(--struct-width, 100%);
    /* viewer and see-through sidebar share one scene well */
    background: var(--scene-bg);
    border-radius: var(--scene-border-radius);
    > :global(*) {
      --scene-bg: transparent;
      --scene-border-radius: 0;
    }
  }
  /* The site table's toolbar (up to six 22px buttons, 142px) shares the header row, left of
     the close button; the gap keeps the title clear of it when the sidebar fits its content,
     and the 22px line height centers the title on the toolbar hanging from its bottom edge.
     An open search box outgrows that, so the toolbar takes its own row meanwhile. */
  :global(.structure-site-sidebar > h4) {
    column-gap: 148px;
    line-height: 22px;
  }
  :global(.structure-site-sidebar > .table-container > .control-buttons) {
    position: absolute;
    bottom: calc(100% + 4pt);
    inset-inline-end: 26px;
    margin: 0;
    &:has(.search-input) {
      position: static;
    }
  }
  /* A circle, never taller than wide, shaded only on hover */
  .close-btn {
    display: grid;
    place-items: center;
    flex: none;
    box-sizing: border-box;
    width: 22px;
    height: 22px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: inherit;
    line-height: 1;
    cursor: pointer;
    --icon-size: 16px;
    &:hover {
      background: color-mix(in srgb, currentColor 12%, transparent);
    }
  }
  .structure {
    position: relative;
    container-type: size; /* enable cqh/cqw for internal panes */
    --ctrl-btn-icon-size: var(--struct-ctrl-btn-icon-size, 1rem);
    height: var(--struct-height, auto);
    contain-intrinsic-height: 500px;
    min-height: 0;
    width: var(--struct-width, 100%);
    max-width: var(--struct-max-width, 100%);
    min-width: var(--struct-min-width, 300px);
    border-radius: var(--scene-border-radius);
    background: var(--scene-bg);
    color: var(--text-color);
    /* The stage and overlays span the content box, even with padding. The toolbar sizes
       the top row so notices clear it without shrinking the scene or jumping on hover. */
    display: grid;
    grid-template: auto minmax(0, 1fr) / 1fr auto;
    > :global(*),
    > .host-tool > :global(*) {
      grid-area: 1 / 1 / -1 / -1;
    }
    > :global(section.control-buttons) {
      grid-area: 1 / 2;
      position: relative;
      place-self: start end;
      inset: auto;
      margin: var(--viewer-buttons-top, var(--ctrl-btn-top, 1ex))
        var(--viewer-buttons-right, var(--ctrl-btn-right, 1ex)) 0 0;
      flex-wrap: wrap;
      justify-content: end;
    }
    > :global(.viewer-notices) {
      grid-row: 2;
      max-width: min(calc(100% - 1em), 36em);
    }
    &.dragover {
      outline: var(--struct-dragover-border, var(--dragover-border));
      outline-offset: -1px;
      background-color: var(--struct-dragover-bg, var(--dragover-bg));
    }
  }
  .structure.active {
    z-index: var(--struct-active-z-index, 2);
  }
  .structure:has(:global(.draggable-pane.pane-open)) {
    z-index: var(--z-index-viewer-pane-open, 12);
  }
  .structure > :global(.viewer-error) {
    z-index: var(--z-index-overlay-controls, 100000000);
  }
  /* Single view: stretch the lone canvas over the viewer in fullscreen mode, which is the screen
    less any docked sidebar. In multi-view the grid fills it and each canvas its 1fr cell. */
  .structure-fullscreen-root:fullscreen .structure:not(.multi-view) :global(canvas) {
    height: 100% !important;
    width: 100% !important;
  }
  .host-view {
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
  }
  .viewport-stage {
    height: 100%;
    width: 100%;
  }
  /* Each row shares the available height; the split cross-section stacks in portrait. */
  .viewport-stage.multi,
  .viewport-stage.split {
    display: grid;
    grid-template-columns: repeat(var(--struct-grid-columns, 2), minmax(0, 1fr));
    grid-auto-rows: minmax(0, 1fr);
    gap: 2px;
  }
  .viewport-stage.multi {
    /* Adjacent pane outlines share the same pixel. Padding keeps the outer outline inside. */
    gap: var(--struct-viewport-gap);
    padding: var(--struct-viewport-gap);
    box-sizing: border-box;
  }
  @container (aspect-ratio < 1) {
    .viewport-stage.split {
      --struct-grid-columns: 1;
    }
  }
  .tensor-scales {
    position: absolute;
    bottom: calc(100% + 0.35em);
    right: 0;
    width: max-content;
    max-width: 90cqw;
    text-align: right;
    padding: 0.15em 0.5em;
    border-radius: var(--border-radius, 3pt);
    background: var(--surface-bg, Canvas);
    color: var(--text-color, CanvasText);
    pointer-events: none;
  }
  /* keep the atom legend on the 3D half instead of over the cross-section */
  .structure:has(> .viewport-stage.split) > :global(.atom-legend) {
    right: calc(50% + clamp(4pt, 3cqmin, 8pt));
    @container (aspect-ratio < 1) {
      right: clamp(4pt, 3cqmin, 8pt);
      bottom: calc(50% + clamp(4pt, 3cqmin, 8pt));
    }
  }
  /* Ensure canvas is transparent so the themed --scene-bg shows through */
  .structure :global(canvas) {
    background: transparent;
    cursor: var(--canvas-cursor, default);
  }
  /* Avoid accidental text selection while interacting with the viewer */
  .structure :global(canvas),
  .structure :global(section.control-buttons) {
    user-select: none;
  }
  /* Transient notices sit inside the viewer (so they follow it into fullscreen) and never
    intercept pointer events meant for the canvas beneath */
  .structure :global(.viewer-toast) {
    --toast-stack-position: absolute;
    --toast-inset: 3rem;
    --toast-z-index: var(--z-index-viewer-dropdown, 100);
    --toast-font-size: 0.8rem;
    :global(.toast) {
      pointer-events: none;
    }
  }
  .structure :global(.cell-select) {
    order: -1;
    transition: opacity 0.3s ease;
  }
  @media (hover: hover) {
    .structure:not(:hover, :focus-within) :global(.cell-select:not(:has(.dropdown))) {
      opacity: 0;
      pointer-events: none;
    }
  }
</style>
