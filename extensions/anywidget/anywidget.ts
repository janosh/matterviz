/// <reference types="vite/client" />

// MatterViz AnyWidget Entry Point

import { is_plain_object, to_error } from 'svelte-widgets/utils'
import { check_blob_workers } from 'svelte-widgets/worker-client'
import type { AnyModel, Render } from 'anywidget/types'
import type { LobsterKind, PourbaixHoverInfo, WulffShapeData } from 'matterviz'
import {
  chem_sys_sunburst_data,
  PDF_DEFAULT_CUTOFF,
  PDF_DEFAULT_N_BINS,
  POURBAIX_DEFAULTS,
  WULFF_DEFAULTS,
} from 'matterviz'
import { is_binary_envelope, series_from_binary } from 'matterviz/io'
import { export_figure } from 'svelte-widgets/figure-export'
import { tooltip } from 'svelte-widgets/attachments'
import { host } from 'matterviz/host'
import { DEFAULTS } from 'matterviz/settings'
import { watch_theme } from 'matterviz/theme/embedded'
import { lazy_module } from 'matterviz/utils'
import { type Component, mount, unmount } from 'svelte'
import load_component from 'virtual:matterviz-widget-components'
import type { COMPONENTS } from '../../src/elements/components.ts'
import type { WidgetKeySchema } from './model-schema.ts'
import type { DrivenProp, ModelKeyTarget, ModelKind } from './reactive.svelte.ts'
import { widget_css } from './widget-css.ts'
import {
  derived_prop,
  drive_prop,
  get_prop,
  next_event_id,
  nullable_prop,
  reactive_widget,
  set_model,
  throttle,
  words,
  writeback_prop,
} from './reactive.svelte.ts'

// Workers ship inline and run from blob: URLs (see vite.config.ts), which a page CSP may refuse
await check_blob_workers(`MatterViz`, `classic`)
// Notebook cells clip their output: fixed panes overflow the cell instead of being cut off
host.pane_position = `fixed`

// === Data preprocessors ===
// Trait parsers and importers, imported on the first render of a widget with a prop calling them
// (its DrivenProp.load), so e.g. a histogram skips the trajectory parsers. A prop's compute stays
// synchronous: it reads the module render_widget loaded alongside the component
const trajectory_io = lazy_module(() => import(`./preprocessors/trajectory.ts`))
const structures_io = lazy_module(() => import(`./preprocessors/structures.ts`))
const volume_io = lazy_module(() => import(`./preprocessors/volume.ts`))
const spectral_io = lazy_module(() => import(`./preprocessors/spectral.ts`))
const lobster_io = lazy_module(() => import(`./preprocessors/lobster.ts`))
const pourbaix_io = lazy_module(() => import(`./preprocessors/pourbaix.ts`))
const wulff_io = lazy_module(() => import(`./preprocessors/wulff.ts`))
const pseudopotential_io = lazy_module(() => import(`./preprocessors/pseudopotential.ts`))
// by file name
const PREPROCESSORS = {
  trajectory: trajectory_io,
  structures: structures_io,
  volume: volume_io,
  spectral: spectral_io,
  lobster: lobster_io,
  pourbaix: pourbaix_io,
  wulff: wulff_io,
  pseudopotential: pseudopotential_io,
}

// Per-element teardown of the mounted widget: theme observer, model listeners + writeback
// effects, interaction throttles and the Svelte instance itself
const cleanups = new WeakMap<HTMLElement, () => void>()
// widget_type of each mounted element, for export_svg
const rendered_types = new WeakMap<HTMLElement, string>()

const cleanup_element = (element: HTMLElement): void => {
  cleanups.get(element)?.()
  cleanups.delete(element)
}

// Build an object of { key: model.get(key) } for each key in the list
const pick_props = (model: AnyModel, keys: readonly string[]) =>
  Object.fromEntries(keys.map((key) => [key, get_prop(model, key)]))

// The props taking structures, which reach the component as structures_io reads them
const STRUCTURE_PROPS = new Set(words(`structure structures reference target paths`))
const drive_props = (keys: string): DrivenProp[] =>
  words(keys).map((key) =>
    STRUCTURE_PROPS.has(key)
      ? {
          ...drive_prop(key),
          compute: (model) => structures_io().read_structures(get_prop(model, key)),
          load: structures_io.load,
        }
      : drive_prop(key),
  )

// Each key lands unchanged under the prop path `path` (targets of a picked prop)
const nested_targets = (
  path: readonly string[],
  keys: readonly string[],
): Record<string, ModelKeyTarget> =>
  Object.fromEntries(keys.map((key) => [key, [...path, key]]))

// Derived prop bundling several traits into one object prop (deps == picked keys),
// e.g. bands_props / dos_props.
const picked_prop = (name: string, keys: string): DrivenProp =>
  derived_prop(
    name,
    words(keys),
    (model) => pick_props(model, words(keys)),
    nested_targets([name], words(keys)),
  )

const merge_object_prop = (
  base: unknown,
  key: string,
  value: unknown,
): Record<string, unknown> | undefined => {
  const base_record = is_plain_object(base) ? base : {}
  if (value === undefined) return base === undefined ? undefined : base_record
  return { ...base_record, [key]: value }
}

// Derived prop that folds a flat source trait into a target object trait under sub_key
// (for example, x_range -> x_axis.range).
const merged_prop = (target: string, sub_key: string, source: string): DrivenProp =>
  derived_prop(
    target,
    [target, source],
    (model) => merge_object_prop(get_prop(model, target), sub_key, get_prop(model, source)),
    { [target]: [target], [source]: [target, sub_key] },
  )

// Plot series as JSON, or (for large ones) binary `plot-series` envelopes whose numeric
// columns arrive as typed arrays (readme)
const series_prop = derived_prop(
  `series`,
  [`series`],
  (model) => {
    const series = get_prop(model, `series`)
    if (is_binary_envelope(series)) {
      throw new TypeError(
        `series must be a list of series; wrap a binary plot-series in a list`,
      )
    }
    return Array.isArray(series)
      ? series.map((srs: unknown) => (is_binary_envelope(srs) ? series_from_binary(srs) : srs))
      : series
  },
  { series: [`series`] },
)

// The text above a plot and its display, legend and padding objects: every cartesian plot takes
// them itself or hands them on to the ScatterPlot/BarPlot it wraps
const plot_presentation_keys = `title display legend padding`
const plot_common_drive: readonly DrivenProp[] = [
  series_prop,
  ...drive_props(`${plot_presentation_keys} ref_lines range_padding`),
  ...words(`x x2 y y2`).map((axis) => merged_prop(`${axis}_axis`, `range`, `${axis}_range`)),
]
// Every plot component (the generic plots and the Bands/Dos/XrdPlot/RdfPlot wrappers alike)
// declares these four controls props and forwards the pane attribute dicts to its PlotControls
const plot_control_keys = `show_controls controls_open controls_toggle_props controls_pane_props`
const plot_controls_drive = words(plot_control_keys).map((key) =>
  key === `controls_open` ? writeback_prop(key, false) : drive_prop(key),
)
const with_plot_controls = (keys: string): DrivenProp[] => [
  ...plot_controls_drive,
  ...drive_props(keys),
]
// What the Python side converts for a prop taking one or more structures (input_format)
const structures_doc = `structures is a pymatgen, ASE or phonopy structure or structure dict, a
  list of them or a {label: structure} dict.`
const phase_entries_doc = `entries is a pymatgen PhaseDiagram or a list of pymatgen entries or
  dicts with a composition and total energy (eV).`
// A plot computing the series of the ScatterPlot/BarPlot it wraps: what it hands on to that plot
// plus its own keys
const wrapped_plot_drive = (keys: string): DrivenProp[] =>
  with_plot_controls(`${keys} x_axis y_axis show_legend ${plot_presentation_keys}`)
// The 2D cartesian plots: the shared series/axis traits, the controls, and their own keys
const cartesian_plot_drive = (keys: string): DrivenProp[] => [
  ...plot_common_drive,
  ...with_plot_controls(keys),
]
// Treemap and Sunburst: the HierarchyChartProps traits they share plus their own keys.
// zoom_root_id is two-way: click-zoom in the UI notifies Python; Python can re-root the view
const hierarchy_drive = (keys: string): DrivenProp[] => [
  ...with_plot_controls(`value_mode sort level_lighten min_fraction max_children other_label
    max_depth show_labels label_text zoom_on_click show_breadcrumbs legend show_legend
    value_format title padding export_formats export_filename ${keys}`),
  writeback_prop(`zoom_root_id`),
]
// Treemap/Sunburst nodes: `data` as given, or the arity -> chemical system (-> formula) tree
// of chem_sys_counts ({chem_sys, formula?, count} rows, as chem_sys_hierarchy sends them)
const hierarchy_nodes_prop = derived_prop(
  `data`,
  [`data`, `chem_sys_counts`],
  (model) => {
    const counts = get_prop(model, `chem_sys_counts`)
    return Array.isArray(counts) ? chem_sys_sunburst_data(counts) : get_prop(model, `data`)
  },
  { data: [`data`], chem_sys_counts: { type: [`array`] } },
)
// The JSON form of color_values names a numeric field or count pair in node metadata.
const hierarchy_nodes_drive = (keys: string): DrivenProp[] => [
  hierarchy_nodes_prop,
  ...drive_props(`color_values color_scale color_bar_side value_unit`),
  nullable_prop(`color_bar`),
  ...hierarchy_drive(keys),
]
const sunburst_keys = `shape inner_radius pad_angle label_rotation`

// Scene traits forwarded verbatim into scene_props via pick_props. Label settings and unit-cell
// rendering live here too: Structure forwards them to StructureScene via {...scene_props}, not
// as top-level Structure props
const scene_pick_keys = words(`atom_radius show_atoms same_size_atoms show_bonds bond_thickness
  bond_color bond_color_mode bond_color_scale bonding_strategy vector_configs vector_scale
  vector_scale_mode vector_color vector_normalize vector_uniform_thickness vector_origin_gap
  show_site_labels show_site_indices cell_edge_opacity cell_surface_opacity cell_edge_color
  cell_surface_color cell_edge_width show_cell_vectors camera_position camera_target
  camera_direction camera_up camera_projection fov initial_zoom rotation show_polyhedra
  ambient_light directional_light depth_cue`)
// All scene traits (deps for the reactive scene_props derived prop); auto_rotate and gizmo
// are defaulted in get_scene_props rather than picked verbatim.
const scene_prop_keys = [...scene_pick_keys, `auto_rotate`, `gizmo`]

// Top-level Structure traits forwarded into a nested structure_props
// (show_site_labels/show_site_indices are NOT here -- they ride inside scene_props). cutaway
// is JSON CutawaySettings, sliced in the displayed cell; a hotspots-pane cutaway overrides it
const nested_structure_prop_keys = words(
  `show_image_atoms color_scheme background_color background_opacity cutaway show_legend`,
)

// Build scene/lattice props shared by structure and trajectory renderers. Unset traits fall
// back to the same settings defaults the components use, so a notebook widget and a page
// embed look alike.
const get_scene_props = (model: AnyModel) => ({
  ...pick_props(model, scene_pick_keys),
  auto_rotate: get_prop(model, `auto_rotate`) ?? DEFAULTS.structure.auto_rotate,
  gizmo: get_prop(model, `gizmo`) ?? DEFAULTS.structure.gizmo,
})

// Trajectory and StructureExplorer forward a fixed config object to their embedded Structure
// view. atom_color_config ({ mode: 'property', property_key }) colors every frame or structure
// they show; the structure widget syncs its own both ways instead (see writeback_prop there)
const nested_structure_keys = [...nested_structure_prop_keys, `atom_color_config`]
const nested_structure_prop = derived_prop(
  `structure_props`,
  [...scene_prop_keys, ...nested_structure_keys],
  (model) => ({
    scene_props: get_scene_props(model),
    ...pick_props(model, nested_structure_keys),
  }),
  {
    ...nested_targets([`structure_props`, `scene_props`], scene_prop_keys),
    ...nested_targets([`structure_props`], nested_structure_keys),
  },
)

// Spectral traits carry pymatgen as_dict() documents (or matterviz-shaped ones), alone or
// as {label: document}; Bands/Dos take {label: normalized} records, with an empty label
// for an unnamed dataset. A trait that is neither throws, failing the mount.
const spectral_record = <T>(
  value: unknown,
  normalize: (doc: unknown) => T | null,
  kind: string,
): Record<string, T> | undefined => {
  if (value == null) return undefined
  const single = normalize(value)
  if (single) return { '': single }
  if (!is_plain_object(value)) throw new Error(`${kind} must be a document or a map of them`)
  return Object.fromEntries(
    Object.entries(value).map(([label, doc]) => {
      const normalized = normalize(doc)
      if (!normalized) throw new Error(`${kind} "${label}" is not a ${kind} document`)
      return [label, normalized]
    }),
  )
}
const band_structs_prop = derived_prop(
  `band_structs`,
  [`band_structs`],
  (model) =>
    spectral_record(
      get_prop(model, `band_structs`),
      spectral_io().normalize_band_structure,
      `band structure`,
    ),
  { band_structs: { type: [`object`] } },
  spectral_io.load,
)
// `project` splits site-projected phonon DOS into element or site curves, drawn with their
// Total unless stacked (stacked curves already sum to it)
const doses_prop = derived_prop(
  `doses`,
  [`doses`, `project`, `stack`],
  (model) => {
    const raw = get_prop(model, `doses`)
    const { extract_phonon_pdos, normalize_dos } = spectral_io()
    const totals = spectral_record(raw, normalize_dos, `DOS`)
    const project = get_prop(model, `project`)
    if (!totals || (project !== `element` && project !== `site`)) return totals
    // an unlabeled DOS is the trait itself, see spectral_record
    const docs = normalize_dos(raw) ? { '': raw } : (raw as Record<string, unknown>)
    const stack = get_prop(model, `stack`)
    return Object.fromEntries(
      Object.entries(totals).flatMap(([label, total]) => {
        const projected = extract_phonon_pdos(docs[label], project)
        if (!projected) throw new Error(`DOS "${label}" has no site projections to project`)
        const curves = { ...projected, ...(!stack && { Total: total }) }
        const prefix = label && `${label} - `
        return Object.entries(curves).map(([key, dos]) => [prefix + key, dos])
      }),
    )
  },
  {
    doses: { type: [`object`] },
    project: { type: [`string`, `null`], enum: [`element`, `site`] },
  },
  spectral_io.load,
)

// The JSON trait (pymatgen Trajectory, { frames }, array of structures) or a binary
// envelope (readme) becomes an in-memory run; data_url is fetched and parsed by the file
// viewer. A malformed trait throws like a malformed spectral one, failing the mount
const trajectory_prop = derived_prop(
  `trajectory`,
  [`trajectory`],
  (model) => {
    const value = get_prop(model, `trajectory`)
    if (value == null) return undefined
    const { trajectory_from_binary, trajectory_from_json } = trajectory_io()
    if (is_binary_envelope(value)) return trajectory_from_binary(value)
    return trajectory_from_json(value, { format: `json` })
  },
  { trajectory: { type: [`object`, `array`] } },
  trajectory_io.load,
)

// Parse of a widget's latest trait value, so the props reading it parse each value once
const last_parse = <T>(key: string, parse: (raw: unknown) => T) => {
  const cache = new WeakMap<AnyModel, { raw: unknown; parsed: T }>()
  return (model: AnyModel): T => {
    const raw = get_prop(model, key)
    let last = cache.get(model)
    if (!last || last.raw !== raw) cache.set(model, (last = { raw, parsed: parse(raw) }))
    return last.parsed
  }
}

const structure_volumes = last_parse(`volumetric_data`, (raw) =>
  raw == null ? undefined : volume_io().volume_props(raw),
)

// A data trait taking matterviz's own shape (`is_native`) or a foreign document `parse` imports
// (pymatgen, Materials Project) into that shape, plus the traits `keys` the import may also
// fill, e.g. the water energy pymatgen's Pourbaix energies are referenced to. Set traits win.
// Those of `writebacks` the component's controls change sync back, falling back to its default.
const imported_props = (
  data_key: string,
  is_native: (raw: unknown) => boolean,
  parse: (raw: unknown) => object,
  keys: string,
  writebacks: Record<string, unknown> = {},
): DrivenProp[] => {
  const imported = last_parse(data_key, (raw): Record<string, unknown> =>
    raw == null || is_native(raw) ? { [data_key]: raw } : { ...parse(raw) },
  )
  return [
    derived_prop(data_key, [data_key], (model) => imported(model)[data_key], {
      [data_key]: { type: [`object`, `array`] },
    }),
    ...words(keys).map((key) => ({
      ...derived_prop(
        key,
        [key, data_key],
        (model) => get_prop(model, key) ?? imported(model)[key],
        { [key]: [key] },
      ),
      ...(key in writebacks && { writeback: true, fallback: writebacks[key] }),
    })),
  ]
}
// Settings a component's controls change, synced both ways, unset ones at the given defaults
const writeback_props = (defaults: Record<string, unknown>): DrivenProp[] =>
  Object.entries(defaults).map(([key, fallback]) => writeback_prop(key, fallback))
// What the component computes, sent to Python as to_model(value) of the JSON kinds `kinds` and
// never driven: a trait only the frontend writes, read-only in a wrapper (see output_keys)
const output_prop = (
  prop: string,
  kinds: readonly ModelKind[],
  to_model: (value: unknown) => unknown = (value) => value,
): DrivenProp => ({
  prop,
  deps: [],
  compute: () => undefined,
  writeback: true,
  targets: { [prop]: { type: kinds } },
  to_model,
})
// The Pourbaix domain under the pointer without its pH and potential, so Python hears of domain
// crossings rather than every mouse move
const pourbaix_domain = (info: unknown) => {
  if (!info) return null
  const { label, species, metal_fractions } = (info as PourbaixHoverInfo).plane
  const shares = species.map(({ entry, ...share }) => ({ formula: entry.formula, ...share }))
  return { label, species: shares, metal_fractions }
}
// The computed Wulff shape without its geometry: per input family its share of the surface, the
// absent families' Miller indices and the shape's summary numbers
const wulff_summary = (data: unknown) => {
  if (!data) return null
  const {
    vertices: _vertices,
    facets: _facets,
    edges: _edges,
    point_group: _point_group,
    ...summary
  } = data as WulffShapeData
  const absent = summary.families.filter(({ n_facets }) => n_facets === 0)
  return { ...summary, absent_families: absent.map(({ miller }) => miller) }
}
// LOBSTER output as { file name: text } (COHPCAR/COOPCAR/COBICAR.lobster, their ICOHPLIST etc.,
// DOSCAR.lobster, POSCAR), parsed once for the curves and the DOS beside them
const lobster_files = last_parse(`lobster_files`, (files) =>
  files == null ? null : lobster_io().parse_lobster_files(files as Record<string, string>),
)

// Shape pushed back to Python for scatter point click/hover interactions.
type ScatterPointEvent = {
  point?: { series_idx?: number; point_idx?: number; x?: number; y?: number }
} | null
const scatter_point_payload = (data: ScatterPointEvent) =>
  data?.point
    ? {
        series_idx: data.point.series_idx,
        point_idx: data.point.point_idx,
        x: data.point.x,
        y: data.point.y,
      }
    : null

// Scatter click/hover callbacks: click writes active_point with a monotonic
// event_id (so re-clicking the same point still notifies Python, since traitlets
// skip equal reassignments); hover writes hovered_point throttled (fires per
// mousemove) and the throttle is cancelled on widget cleanup.
const scatter_interactions = (model: AnyModel) => {
  const on_point_hover = throttle(
    (data: ScatterPointEvent) =>
      set_model(model, `hovered_point`, scatter_point_payload(data)),
    80,
  )
  return {
    props: {
      on_point_click: (data: ScatterPointEvent) => {
        const payload = scatter_point_payload(data)
        set_model(
          model,
          `active_point`,
          payload && { ...payload, event_id: next_event_id(model, `active_point`) },
        )
      },
      on_point_hover,
    },
    cleanup: on_point_hover.cancel,
  }
}

// Declarative description of one widget: its reactive props (drive / derived / writeback) and
// optional interaction callbacks + teardown. Its component is COMPONENTS' entry for the same
// widget_type, loaded on first render (vite.config.ts's widget_components)
type WidgetSpec = {
  // The model keys holding the widget's data, in the order a wrapper's constructor takes them
  // positionally
  data_keys: string
  // Docstring of the wrapper class generated for a component that needs no hand-written one
  doc?: string
  drive: readonly DrivenProp[]
  // Fixed props the component declares; anything else would fall through ...rest onto its
  // wrapper element as an unknown HTML attribute
  static_props?: Record<string, unknown>
  interactions?: (model: AnyModel) => { props: Record<string, unknown>; cleanup?: () => void }
  // Model traits written by interaction callbacks (not derivable from drive specs) and the JSON
  // kinds written; listed so WIDGET_MODEL_KEYS reflects the full Python<->JS trait contract.
  // `output` marks those only the frontend writes. A key Python also assigns is not one:
  // link_selection follows scatter clicks through active_point, which a script sets to select
  // a point itself
  interaction_model_keys?: Readonly<Record<string, WidgetKeySchema>>
  // Selector of an HTML-built figure (CSS grids, side-by-side panels) export_svg redraws as SVG:
  // the element the component's own Export pane exports, so both give the same file
  html_figure?: string
}

// Every prop a spec drives: its own, and the style every component takes on its root. Its trait
// is named css: ipywidgets' DOMWidgetView takes a `style` trait for a StyleModel and throws
const driven_props = ({ drive }: WidgetSpec): readonly DrivenProp[] => [
  derived_prop(`style`, [`css`], (model) => get_prop(model, `css`), { css: [`style`] }),
  ...drive,
]
// Viewers with a drop zone: file drops are off in notebooks
const no_file_drop = { allow_file_drop: false }

// Mount a widget's component: build a two-way reactive $state props object (Python
// trait changes -> live view, component interaction -> model). Returns the teardown that
// unregisters the model listeners, stops the writeback effects and unmounts the component.
// Exported so tests can mount a single widget's wiring directly.
export const mount_spec = (
  model: AnyModel,
  element: HTMLElement,
  spec: WidgetSpec,
  component: Component<Record<string, unknown>>,
  on_update_error?: (error: unknown) => void,
): (() => void) => {
  element.style.boxSizing = `border-box`
  element.style.maxWidth = `100%`
  const interaction = spec.interactions?.(model)
  const { props, dispose } = reactive_widget(
    model,
    driven_props(spec),
    { ...spec.static_props, ...interaction?.props },
    on_update_error,
  )
  let instance: ReturnType<typeof mount> | undefined
  const teardown = (): void => {
    interaction?.cleanup?.()
    dispose()
    if (instance) void unmount(instance)
  }
  try {
    instance = mount(component, { target: element, props })
  } catch (error) {
    teardown() // a mount throwing on a malformed trait must not leave model listeners behind
    throw error
  }
  return teardown
}

// Python sends a whole new structure on every update (a notebook slider restacking an
// interface). Like trajectory frames, updates are one series while the sites keep their species
// in order: the camera and selection carry over instead of re-framing every step. Added or
// reordered atoms start a new series.
const species_sequence = (model: AnyModel): string | undefined => {
  const structure = get_prop(model, `structure`)
  const sites = is_plain_object(structure) ? structure.sites : undefined
  if (!Array.isArray(sites)) return undefined
  return sites
    .map((site: unknown) => JSON.stringify(is_plain_object(site) ? site.species : site))
    .join(`;`)
}

// === Widget registry ===
// One spec per component of the registry shared with the custom elements, keyed by widget_type.
// Exported so tests can exercise each widget's drive/writeback/derived wiring.
export const WIDGETS: Record<string, WidgetSpec> = {
  structure: {
    data_keys: `structure`,
    static_props: no_file_drop,
    drive: [
      // show_site_labels/show_site_indices are delivered via scene_props (see scene_pick_keys),
      // not as top-level Structure props.
      // site_sidebar: the docked site table (true, false or 'auto'). Drive-only: its header
      // button closes it in the browser
      ...drive_props(
        `show_controls structure png_dpi isosurface_settings cell_type site_sidebar`,
      ),
      // Drive-only: the component sets it from info-pane hover (high frequency), so writeback
      // would flood the comm channel. A new structure clears highlights it isn't sent with, so
      // each one re-sends Python's, even unchanged ones (traitlets send no event for those)
      {
        ...drive_prop(`highlighted_sites`),
        deps: [`highlighted_sites`, `structure`],
        refresh: true,
      },
      ...nested_structure_prop_keys.map(drive_prop),
      derived_prop(
        `source`,
        [`data_url`, `structure_string`, `structure`],
        (model) => {
          // the loader reads any source over `structure`, which takes precedence
          if (get_prop(model, `structure`)) return undefined
          const url = get_prop(model, `data_url`)
          const data = get_prop(model, `structure_string`)
          if (url) return url
          return data ? { data, filename: `string` } : undefined
        },
        { data_url: [`source`], structure_string: [`source`, `data`] },
      ),
      derived_prop(
        `volumetric_data`,
        [`volumetric_data`],
        (model) => structure_volumes(model)?.volumetric_data,
        { volumetric_data: { type: [`object`, `array`] } },
        volume_io.load,
      ),
      derived_prop(
        `volume_provider`,
        [`volumetric_data`],
        (model) => structure_volumes(model)?.volume_provider,
      ),
      // Using the viewer normally fetches symmetry WASM from a CDN.
      derived_prop(`analyze_symmetry`, [`volumetric_data`], (model) =>
        structure_volumes(model)?.volume_provider ? false : undefined,
      ),
      derived_prop(`structure_series_key`, [`structure`], species_sequence),
      // Element symbols as the Set the component takes. Sets compare equal as JSON, so every
      // trait event is stored. Drive-only: legend toggles replace the set in the browser
      {
        ...derived_prop(
          `hidden_elements`,
          [`hidden_elements`],
          (model) => {
            const hidden = get_prop(model, `hidden_elements`)
            return Array.isArray(hidden) ? new Set(hidden) : hidden
          },
          { hidden_elements: { type: [`array`] } },
        ),
        refresh: true,
      },
      writeback_prop(`active_volume_id`),
      writeback_prop(`display_mode`, `structure`),
      writeback_prop(`slice_settings`, {}),
      // the supercell and atom coloring the controls and legend change
      writeback_prop(`supercell_scaling`, `1x1x1`),
      writeback_prop(`atom_color_config`, {
        mode: `element`,
        color_scale: DEFAULTS.structure.atom_color_scale,
        scale_type: DEFAULTS.structure.atom_color_scale_type,
      }),
      writeback_prop(`selected_sites`, []),
      writeback_prop(`hovered_site_idx`),
      // Open floating pane (StructurePane), e.g. 'flight' for the camera-flight planner
      writeback_prop(`active_pane`),
      derived_prop(
        `scene_props`,
        scene_prop_keys,
        get_scene_props,
        nested_targets([`scene_props`], scene_prop_keys),
      ),
    ],
  },
  trajectory: {
    data_keys: `trajectory`,
    static_props: no_file_drop,
    drive: [
      ...drive_props(`show_controls pane_layout auto_play step_labels property_labels`),
      trajectory_prop,
      derived_prop(`source`, [`data_url`], (model) => get_prop(model, `data_url`), {
        data_url: [`source`],
      }),
      // atom_type_mapping ({ "1": "Si", "2": "O" }) names the atom types of a LAMMPS dump
      // fetched from data_url; it rides in the file viewer's loading_options. None/{} mean
      // unset, so loading_options falls back to the viewer's default
      derived_prop(
        `loading_options`,
        [`atom_type_mapping`],
        (model) => {
          const atom_type_mapping = get_prop(model, `atom_type_mapping`)
          const is_set =
            is_plain_object(atom_type_mapping) && Object.keys(atom_type_mapping).length > 0
          return is_set ? { atom_type_mapping } : undefined
        },
        { atom_type_mapping: [`loading_options`, `atom_type_mapping`] },
      ),
      // Keep playback, layout and plot selection synchronized with the notebook.
      writeback_prop(`current_step_idx`, 0),
      writeback_prop(`display_mode`, DEFAULTS.trajectory.display_mode),
      writeback_prop(`plot_type`, DEFAULTS.trajectory.plot_type),
      writeback_prop(`fps`, DEFAULTS.trajectory.fps),
      writeback_prop(`distribution_property`),
      // Open floating pane (TrajectoryPane), e.g. 'hotspots' or 'flight'
      writeback_prop(`active_pane`),
      // Docked data inspector sidebar, closed by default as in the component
      writeback_prop(`data_inspector_open`, false),
      nested_structure_prop,
    ],
  },
  scatter_plot: {
    data_keys: `series`,
    // selected_point drives the highlight from Python; active_point/hovered_point are
    // written back via the interaction callbacks.
    drive: [
      ...cartesian_plot_drive(`styles show_legend marker_renderer color_scale size_scale
        density_contours fill_regions error_bands heatmap hover_config label_placement_config
        point_tween line_tween selected_point highlighted_ids annotation parity point_density marginals`),
      // None hides these, {} keeps the defaults
      nullable_prop(`color_bar`),
      nullable_prop(`size_legend`),
    ],
    interactions: scatter_interactions,
    // { series_idx, point_idx, x, y } (active_point adds event_id), or null when cleared
    interaction_model_keys: {
      active_point: { type: [`object`, `null`] },
      hovered_point: { type: [`object`, `null`], output: true },
    },
  },
  scatter_plot_3d: {
    data_keys: `series`,
    drive: [
      series_prop,
      ...with_plot_controls(`surfaces ref_lines ref_planes x_axis y_axis z_axis display styles
        show_legend color_scale size_scale legend camera_projection point_tween`),
    ],
  },
  binned_scatter_plot: {
    data_keys: `series`,
    drive: [
      series_prop,
      ...drive_props(`size_scale density overlays padding range_padding title point_labels
        selected_point_id marginals annotation parity show_controls`),
      // x_range/y_range fold into the axes like the other cartesian plots'
      ...words(`x y`).map((axis) => merged_prop(`${axis}_axis`, `range`, `${axis}_range`)),
      // Switches between density bins and points as the user zooms (density.auto_point_mode)
      writeback_prop(`render_mode`, `density`),
      nullable_prop(`color_bar`),
    ],
  },
  // settings the controls pane changes write back, so Python and exports see them
  bar_plot: {
    data_keys: `series`,
    drive: [
      ...cartesian_plot_drive(`show_legend bar line color_scale size_scale`),
      writeback_prop(`orientation`, `vertical`),
      writeback_prop(`mode`, `overlay`),
    ],
  },
  histogram: {
    data_keys: `series`,
    drive: [
      ...cartesian_plot_drive(`show_legend bar marginals`),
      writeback_prop(`bins`),
      writeback_prop(`mode`, DEFAULTS.histogram.mode),
      writeback_prop(`normalize`, DEFAULTS.histogram.normalize),
      writeback_prop(`selected_series_idx`, 0),
    ],
  },
  composition: {
    data_keys: `composition`,
    drive: [
      ...drive_props(`composition show_percentages patterns`),
      // both change from the chart's context menu
      ...writeback_props({ mode: `pie`, color_scheme: `Vesta` }),
    ],
  },
  convex_hull: {
    doc: `Phase stability of a binary, ternary or quaternary system as a convex hull.
      ${phase_entries_doc} The dicts may give energy_per_atom instead. The hull, energies above it
      and stability are computed in the browser.`,
    data_keys: `entries`,
    static_props: no_file_drop,
    drive: [
      // x_axis/y_axis reach the 2D plot of a binary hull. show_stable_labels,
      // show_unstable_labels and temperature stay drive-only: unset, the component picks them
      // from the data (labels off past label_threshold entries, the first temperature the
      // entries carry), which it can only tell from a prop left undefined, and a writeback
      // prop is always seeded
      ...drive_props(`show_controls entries hull_face_opacity show_stable_labels
        show_unstable_labels max_hull_dist_show_labels max_hull_dist_show_phases temperature
        x_axis y_axis`),
      ...writeback_props({
        show_stable: true,
        show_unstable: true,
        show_hull_faces: true,
        color_mode: `energy`,
        color_scale: `interpolateViridis`,
      }),
    ],
  },
  band_structure: {
    data_keys: `band_structs`,
    drive: [
      band_structs_prop,
      ...wrapped_plot_drive(`fermi_level reference_frequency`),
      // phonon frequency unit, also picked in the controls pane
      writeback_prop(`units`, `THz`),
    ],
  },
  dos: {
    data_keys: `doses`,
    drive: [
      doses_prop,
      // normalize and units have selects only behind show_normalize_control and
      // show_units_control, which no trait sets, so nothing in the widget changes them
      ...wrapped_plot_drive(`stack normalize units orientation fermi_level
        reference_frequency`),
      ...writeback_props({ sigma: 0, show_raw: false, spin_mode: `mirror` }),
    ],
  },
  bands_and_dos: {
    data_keys: `band_structs doses structure`,
    // BandsAndDos forwards config to its child Bands/Dos via bands_props/dos_props.
    // The parent owns the shared Fermi reference; hover frequency and DOS orientation
    // are controlled internally.
    html_figure: `.bands-and-dos`,
    drive: [
      // structure adds its Brillouin zone beside the bands, configured by bz_props
      band_structs_prop,
      doses_prop,
      ...drive_props(`fermi_level structure bz_props`),
      picked_prop(`bands_props`, `show_legend ${plot_control_keys}`),
      picked_prop(
        `dos_props`,
        `stack sigma show_raw normalize show_legend spin_mode ${plot_control_keys}`,
      ),
    ],
  },
  fermi_surface: {
    data_keys: `fermi_data band_data`,
    static_props: no_file_drop,
    drive: [
      ...drive_props(`show_controls fermi_data band_data mu color_property color_scale
        property_name custom_property_label representation surface_opacity show_bz bz_opacity
        show_vectors camera_projection`),
      nullable_prop(`color_bar`),
    ],
  },
  brillouin_zone: {
    data_keys: `structure bz_data`,
    static_props: no_file_drop,
    drive:
      drive_props(`show_controls structure bz_data surface_color surface_opacity edge_color
      edge_width show_vectors show_ibz ibz_color ibz_opacity camera_projection k_path
      default_k_path`),
  },
  phase_diagram: {
    doc: `Isobaric binary phase diagram: temperature-composition regions, boundaries and special
      points (eutectic, peritectic, ...). data is a MatterViz binary-phase-diagram/2 dict, whose
      phases may set a color. series (x in mole fraction, y in K) and ref_lines draw over it.
      config styles it, e.g. regions={"two_phase": "mix"} for solid fills and boundary={"width": 1}
      for one plain line style. legend=None hides the legend. Not for pymatgen's PhaseDiagram,
      which is a convex hull (convex_hull).`,
    data_keys: `data`,
    static_props: no_file_drop,
    drive: [
      ...drive_props(`show_controls data overlays observations predictions temperature_bands
        phase_color_keys series ref_lines config temp_unit comp_unit isopleth show_boundaries
        show_labels show_special_points show_grid show_component_labels show_observations
        show_uncertainty show_disagreement`),
      ...words(`x y`).map((axis) => merged_prop(`${axis}_axis`, `range`, `${axis}_range`)),
      nullable_prop(`legend`),
    ],
  },
  xrd: {
    data_keys: `patterns`,
    static_props: no_file_drop,
    drive: [
      ...wrapped_plot_drive(`patterns structures wavelength annotate_peaks hkl_format show_angles
        peak_width`),
      // the probe computed patterns use, also picked in the controls pane
      writeback_prop(`radiation`, `xray`),
    ],
  },
  saed_pattern: {
    doc: `Zone-axis electron diffraction pattern of a crystal: a pymatgen, ASE or phonopy structure
      or structure dict. zone_axis is the beam direction [u, v, w] in lattice vectors (default
      [0, 0, 1]). The beam is given by accelerating_voltage in kV (default 200) or wavelength in Å.
      max_g (default 2 Å⁻¹) limits the spots, crystal_thickness (default 50 Å) sets how far off the
      Ewald sphere a spot still shows. Clicked spots sync back as selected_spot.`,
    data_keys: `structure`,
    drive: [
      ...drive_props(`structure zone_axis wavelength accelerating_voltage max_g crystal_thickness
        debye_waller_factors intensity_tol hkl_format annotate_spots max_spots spot_radius_range show_scale_bar margin export_formats
        export_filename`),
      writeback_prop(`selected_spot`, null),
    ],
  },
  msd_plot: {
    data_keys: `trajectory`,
    html_figure: `.msd-plot:has(.scatter)`,
    drive: [
      trajectory_prop,
      ...wrapped_plot_drive(
        `msd_options fit_options show_fit show_summary max_visible_curves`,
      ),
    ],
  },
  vacf_plot: {
    data_keys: `trajectory`,
    html_figure: `.vacf-plot:has(.scatter)`,
    drive: [
      trajectory_prop,
      ...drive_props(`vacf_options panel show_summary max_visible_curves show_controls
        controls_toggle_props controls_pane_props x_axis y_axis show_legend`),
    ],
  },
  periodic_table: {
    data_keys: `heatmap_values`,
    html_figure: `.periodic-table`,
    drive: [
      ...drive_props(`heatmap_values color_scale color_overrides labels gap missing tile_plots
        tile_plot_config split_layout tile_props active_elements`),
      nullable_prop(`color_bar`),
      // Tile clicks toggle elements in active_elements once Python opts in by setting it to
      // a list (link_selection does); until then they pin the tile's tooltip and inset plot
      derived_prop(`on_activate`, [`active_elements`], (model) => {
        const active = model.get(`active_elements`) as string[] | null | undefined
        if (!active) return undefined
        return ({ symbol }: { symbol: string }) =>
          set_model(
            model,
            `active_elements`,
            active.includes(symbol)
              ? active.filter((sym) => sym !== symbol)
              : [...active, symbol],
          )
      }),
    ],
  },
  rdf_plot: {
    data_keys: `structures`,
    static_props: no_file_drop,
    drive: wrapped_plot_drive(`patterns structures mode show_reference_line cutoff n_bins`),
  },
  pdf_plot: {
    doc: `Plot the pair distribution function of crystals, as measured by total scattering.
      ${structures_doc}
      quantity is "reduced_g_r" (default), the G(r) = 4πrρ₀(g(r) - 1) in Å⁻² that PDF refinement
      programs plot, or "g_r". Element pairs are weighted by how they scatter radiation: "xray"
      (default), "neutron" or "electron". cutoff defaults to 30 Å, show_partials adds a curve per
      element pair. Settings changed above the plot sync back.`,
    data_keys: `structures`,
    drive: [
      ...wrapped_plot_drive(`structures`),
      ...writeback_props({
        quantity: `reduced_g_r`,
        radiation: `xray`,
        cutoff: PDF_DEFAULT_CUTOFF,
        n_bins: PDF_DEFAULT_N_BINS,
        show_partials: false,
      }),
    ],
  },
  bond_angle_plot: {
    doc: `Histogram the angles between bonds sharing an atom. ${structures_doc}
      strategy and its bonding_options decide which atoms are bonded, center_elements and
      neighbor_elements restrict the central and the two outer atoms, bin_width is in degrees.
      split_mode makes a series per "by_triplet" (default), "by_structure" or "none",
      normalize="density" compares structures of different size.`,
    data_keys: `structures`,
    static_props: no_file_drop,
    drive: [
      ...wrapped_plot_drive(`structures strategy bonding_options split_mode normalize bin_width
        center_elements neighbor_elements orientation`),
      writeback_prop(`mode`, `grouped`),
    ],
  },
  topology_plot: {
    doc: `Plot the topology of the bond network. ${structures_doc}
      kind="shells" (default) is the coordination sequence, atoms per shell of bond steps out to
      depth (default 10), averaged as split_mode says or for the single sites of site_indices.
      kind="rings" is the number of rings of up to max_size atoms (default 12),
      normalize="per_atom" to compare structures of different size. contract_bridges replaces
      two-bonded bridges (the O of Si-O-Si) by a bond.`,
    data_keys: `structures`,
    static_props: no_file_drop,
    drive: [
      ...wrapped_plot_drive(`structures kind strategy bonding_options contract_bridges depth
        split_mode site_indices element_colors max_size normalize orientation`),
      writeback_prop(`mode`, `grouped`),
    ],
  },
  coordination_bar_plot: {
    doc: `Bar chart of how many sites have each coordination number. ${structures_doc} strategy
      ("electroneg_ratio", "explicit_only", "pair_cutoffs" or a cutoff radius in Å) bonds them,
      unless coordination_nums gives each site's number (a list for one structure or {label:
      list}). split_mode makes a series "by_element", "by_structure" or "none" for all sites.`,
    data_keys: `structures`,
    // Computes its CN series from the structures, so the shared `series` trait has no place here
    static_props: no_file_drop,
    drive: [
      ...wrapped_plot_drive(`structures strategy bonding_options coordination_nums split_mode
        element_colors annotate_bars orientation`),
      writeback_prop(`mode`, `grouped`),
    ],
  },
  coordination_cutoff_plot: {
    data_keys: `structures`,
    static_props: no_file_drop,
    drive: wrapped_plot_drive(`structures cutoff_range n_points element_colors pbc`),
  },
  heatmap_matrix: {
    data_keys: `x_items y_items values`,
    html_figure: `.heatmap`,
    drive: [
      ...drive_props(`show_controls x_items y_items values missing x_axis y_axis tile_size gap
        label_style x_order y_order hide_empty`),
      // settings the controls pane changes
      ...writeback_props({
        color_scale: `interpolateViridis`,
        show_values: false,
        symmetric: false,
        controls_open: false,
      }),
      nullable_prop(`color_bar`),
    ],
  },
  spacegroup_bar: {
    data_keys: `data`,
    // No show_controls: the component renders its BarPlot without controls
    drive: drive_props(`data structures show_counts show_legend orientation x_axis y_axis
      title`),
  },
  chem_pot_diagram: {
    doc: `Stability regions of phases in chemical potential space. ${phase_entries_doc}`,
    data_keys: `entries`,
    drive: drive_props(`entries config temperature`),
  },
  treemap: {
    data_keys: `data`,
    drive:
      hierarchy_nodes_drive(`top_level_gap padding_inner padding_top padding_outer label_fit
      label_align label_min_font_size label_max_font_size parent_label_font_size
      metric_labels value_labels`),
  },
  sunburst: { data_keys: `data`, drive: hierarchy_nodes_drive(sunburst_keys) },
  spacegroup_sunburst: {
    data_keys: `data`,
    // `data` holds space groups, not nodes: the component builds the crystal-system rings
    drive: hierarchy_drive(`data structures ${sunburst_keys}`),
  },
  sankey: {
    data_keys: `data`,
    drive: with_plot_controls(`data orientation node_width node_padding node_align min_fraction
      max_links iterations link_opacity link_color_mode show_node_labels label_text value_format
      padding legend show_legend`),
  },
  shared_legend: {
    doc: `The legend of all plots whose legend={"shared": name} names it, which then draw none of
      their own. Entries alike in label and swatch list once and toggle in every plot.
      widget_grid(..., shared_legend=True) sets this up.`,
    data_keys: `name`,
    html_figure: `.legend`,
    drive: drive_props(`name`),
  },
  box_plot: {
    data_keys: `series`,
    drive: cartesian_plot_drive(`show_legend orientation box whisker median_style
      sample_style whisker_mode whisker_range whisker_percentiles show_outliers show_mean points
      show_value_labels value_label_stat value_label_format kind side bandwidth violin_width
      violin_style kde_clip point_side`),
  },
  ternary_plot: {
    doc: `Plot points on a ternary triangle. Each series dict has points, a list of [a, b, c]
      amounts normalized to fractions, plus optional label, color, markers and color_values.
      labels names the three corners.`,
    data_keys: `series`,
    drive: [
      series_prop,
      ...with_plot_controls(`labels grid_step show_grid show_ticks tick_format color_scale
        padding legend show_legend`),
      nullable_prop(`color_bar`),
    ],
  },
  ternary_phase_diagram: {
    doc: `Ternary phase diagram across temperatures, optionally with gases at set partial
      pressures. ${phase_entries_doc} Clicking a phase syncs selected_phase, probing a composition
      pinned_composition.`,
    data_keys: `entries`,
    static_props: no_file_drop,
    drive: [
      ...drive_props(`show_controls entries options temperature display free_energy_mode t_range
        n_samples gas_enabled gas_pressures title`),
      // Clicked phase (index into the computed diagram's phases) and composition probe
      writeback_prop(`selected_phase`),
      writeback_prop(`pinned_composition`),
    ],
  },
  neb_plot: {
    doc: `Plot NEB reaction paths: image energies with the interpolated barrier. paths is a list
      of images (dicts with energy, structure and optional forces), a path dict {"images": [...],
      "label": ...} or a dict of labeled paths. The x axis is the arc length through the image
      structures in Å or, with coord_mode="image_index", the image number. Hovering or clicking an
      image syncs active_path_key and active_image_idx, e.g. to link a structure widget showing
      that image.`,
    data_keys: `paths`,
    drive: [
      ...wrapped_plot_drive(`paths coord_options annotate_barrier`),
      // the Profile settings of the controls pane
      ...writeback_props({
        coord_mode: `arc_length`,
        energy_reference: `initial`,
        show_spline: true,
      }),
      // The hovered or clicked image, to link e.g. a structure widget showing it
      writeback_prop(`active_path_key`, ``),
      writeback_prop(`active_image_idx`, 0),
    ],
  },
  eos_plot: {
    doc: `Fit and plot an equation of state through an energy-volume scan. volumes (Å³) and
      energies (eV) are the scan, fitted in the browser with each of kinds (default
      Birch-Murnaghan). The read-only fits holds the fitted E0, V0, B0, B0' and RMSE per kind.`,
    data_keys: `volumes energies`,
    drive: [
      ...wrapped_plot_drive(`volumes energies kinds show_fit_params data_label`),
      // the fitted E0, V0, B0, B0' and RMSE per successful kind
      output_prop(`fits`, [`array`, `null`]),
    ],
  },
  phonon_mode_explorer: {
    doc: `Explore phonon modes: pick a mode on the dispersion or spectrum and watch
      its atoms move in the structure. phonons is a dict {"modes": {...}, "spectrum"?: {...}} with
      the atoms, lattice, q-points (frequencies and eigenvectors) and path segments of MatterViz's
      PhononModeData. selection ({"qpoint_idx", "mode_idx"}) syncs both ways.`,
    data_keys: `phonons`,
    // No show_controls prop: the explorer's panes carry their own chrome
    drive: [
      ...drive_props(`phonons spectrum_kind amplitude supercell n_frames fps show_vectors
        vector_thickness vector_color auto_play pane_ratio show_bz_inset band_coloring
        mode_values`),
      // The animated mode { qpoint_idx, mode_idx }: follows clicks on the dispersion/spectrum
      writeback_prop(`selection`),
    ],
  },
  pourbaix_diagram: {
    doc: `Pourbaix (potential-pH) diagram of one or two metals. entries takes dicts like
      {"formula": "Zn^2+", "energy": -1.52} (ΔfG° in eV per formula unit), a pymatgen
      PourbaixDiagram or a list of PourbaixEntry, IonEntry or ComputedEntry (as from MPRester's
      get_pourbaix_entries), as objects or as_dict() dicts. pymatgen's are read with its water
      energy, solid filtering and, for a PourbaixDiagram, its comp_dict and conc_dict, unless
      water_energy, composition, log_conc or element_log_conc is set. Settings changed in the
      widget sync back. The read-only hover_info holds the domain under the pointer: its label,
      species (formula, aqueous, weight) and metal_fractions, None off the diagram.`,
    data_keys: `entries`,
    // entries: PourbaixEntry list, or pymatgen PourbaixEntry/IonEntry/ComputedEntry dicts or a
    // PourbaixDiagram dict (with comp_dict and conc_dict)
    drive: [
      ...imported_props(
        `entries`,
        (raw) =>
          Array.isArray(raw) &&
          raw.every((entry?: { formula?: unknown }) => typeof entry?.formula === `string`),
        (raw) => pourbaix_io().import_pymatgen_pourbaix(raw),
        `water_energy composition log_conc element_log_conc`,
        { log_conc: POURBAIX_DEFAULTS.log_conc, composition: null },
      ).map((prop) => ({ ...prop, load: pourbaix_io.load })),
      ...with_plot_controls(`ph_range potential_range title`),
      ...writeback_props({
        temperature: POURBAIX_DEFAULTS.temperature,
        show_water_lines: true,
        show_labels: true,
        heatmap_formula: null,
      }),
      output_prop(`hover_info`, [`object`, `null`], pourbaix_domain),
    ],
  },
  structure_diff: {
    doc: `Compare two geometries of a structure, e.g. before and after relaxation: per-site
      displacement arrows from reference to target, RMSD, the largest displacement and lattice
      changes. Both are pymatgen, ASE or phonopy structures or structure dicts of one composition
      and site count. remove_drift=False keeps the rigid drift, matching pairs sites by "index",
      "nearest" neighbor or "auto". Settings changed in the widget sync back.`,
    data_keys: `reference target`,
    drive: [
      ...drive_props(`reference target`),
      ...writeback_props({
        matching: `auto`,
        remove_drift: true,
        show_ghost: true,
        show_arrows: true,
        arrow_scale: 1,
      }),
      // the inner Structure viewer is a drop zone, off in notebooks like the others
      derived_prop(
        `structure_props`,
        [`structure_props`],
        (model) => ({
          ...no_file_drop,
          ...(get_prop(model, `structure_props`) as Record<string, unknown> | undefined),
        }),
        { structure_props: [`structure_props`] },
      ),
      writeback_prop(`hovered_site_idx`),
    ],
  },
  structure_explorer: {
    data_keys: `structures series`,
    drive: [
      // A list of structures or (smaller) one binary envelope of them all (readme)
      derived_prop(
        `structures`,
        [`structures`],
        (model) => structures_io().read_structures(get_prop(model, `structures`) ?? []),
        { structures: { type: [`object`, `array`] } },
        structures_io.load,
      ),
      series_prop,
      ...drive_props(`titles show_elements`),
      ...writeback_props({ selected_idx: 0, active_elements: [] }),
      picked_prop(
        `plot_props`,
        `${plot_presentation_keys} x_axis x2_axis y_axis y2_axis ref_lines range_padding styles
          show_legend color_scale color_bar size_scale density_contours annotation`,
      ),
      nested_structure_prop,
    ],
  },
  cohp: {
    data_keys: `lobster_files`,
    drive: [
      ...[
        // kind picks COHP, COOP or COBI (default: the first of these the files hold)
        derived_prop(
          `cohp`,
          [`lobster_files`, `kind`],
          (model) => {
            const files = lobster_files(model)
            const kind = get_prop(model, `kind`) as LobsterKind | undefined
            const curves = kind
              ? files?.by_kind.get(kind)
              : files?.by_kind.values().next().value
            if (files && !curves)
              throw new Error(`lobster_files hold no ${kind ?? `COHP/COOP/COBI`}CAR.lobster`)
            return curves?.cohp
          },
          {
            lobster_files: { type: [`object`] },
            kind: { type: [`string`], enum: [`COBI`, `COHP`, `COOP`] },
          },
        ),
        derived_prop(`doses`, [`lobster_files`], (model) => {
          const dos = lobster_files(model)?.dos
          return dos ? { Total: dos.total } : undefined
        }),
      ].map((prop) => ({ ...prop, load: lobster_io.load })),
      ...with_plot_controls(`bonds highlighted_bonds dos_props title x_axis y_axis display
        legend padding`),
      ...writeback_props({
        spin_mode: `overlay`,
        show_integrated: false,
        shift_to_fermi: true,
        show_average: false,
      }),
      // pair (CohpBond.label), orbital pair or `average` under the pointer
      output_prop(`hovered_bond`, [`string`, `null`]),
    ],
  },
  wulff_shape: {
    data_keys: `facets`,
    // facets: WulffFacetInput list, or a Materials Project surface document or pymatgen
    // WulffShape fields ({ lattice, miller_list, e_surf_list }, whose lattice it brings)
    drive: [
      ...imported_props(
        `facets`,
        Array.isArray,
        (raw) => wulff_io().parse_surface_energies(raw),
        `lattice`,
      ).map((prop) => ({ ...prop, load: wulff_io.load })),
      ...drive_props(`show_controls structure delta_mu`),
      ...writeback_props(WULFF_DEFAULTS),
      output_prop(`wulff_data`, [`object`, `null`], wulff_summary),
    ],
  },
  pseudopotentials: {
    data_keys: `files`,
    static_props: no_file_drop,
    drive: [
      // [{ filename, text }], several datasets in the POTCAR of a compound
      derived_prop(
        `pseudopotentials`,
        [`files`],
        (model) =>
          pseudopotential_io().read_pseudopotentials(
            (model.get(`files`) ?? []) as { filename: string; text: string }[],
          ),
        { files: { type: [`array`] } },
        pseudopotential_io.load,
      ),
      ...writeback_props({
        view: `orbitals`,
        channel: ``,
        shape_idx: 0,
        isovalue_percent: 20,
        show_core: true,
        show_all_electron: true,
        length_unit: `Å`,
        energy_unit: `eV`,
      }),
    ],
  },
} satisfies Record<keyof typeof COMPONENTS, WidgetSpec>

// The bundle checks synced keys at runtime. Python generates its classes from their
// targets and metadata at build time. Include traits written only by callbacks.
export const WIDGET_MODEL_KEYS: Record<string, readonly string[]> = {}
export const WIDGET_MODEL_TARGETS: Record<string, Record<string, ModelKeyTarget[]>> = {}
export const WIDGET_MODEL_META: Record<
  string,
  {
    doc?: string
    data_keys: string[]
    defaults: Record<string, unknown>
    outputs: string[]
    preprocessors: string[]
  }
> = {}

for (const [widget_type, spec] of Object.entries(WIDGETS)) {
  const keys = new Set<string>()
  const targets: Record<string, ModelKeyTarget[]> = {}
  const defaults: Record<string, unknown> = {}
  const outputs: string[] = []
  const add_target = (key: string, target: ModelKeyTarget) => {
    keys.add(key)
    targets[key] ??= []
    targets[key].push(target)
  }
  for (const { prop, deps, targets: paths, model_default, to_model } of driven_props(spec)) {
    // A dependency without its own target must still pass the build's schema check.
    for (const key of deps) keys.add(key)
    for (const [key, path] of Object.entries(paths ?? {})) add_target(key, path)
    if (model_default !== undefined) defaults[prop] = model_default
    if (to_model) outputs.push(prop)
  }
  for (const [key, { output, ...schema }] of Object.entries(
    spec.interaction_model_keys ?? {},
  )) {
    add_target(key, schema)
    if (output) outputs.push(key)
  }
  WIDGET_MODEL_KEYS[widget_type] = [...keys].toSorted()
  WIDGET_MODEL_TARGETS[widget_type] = targets
  WIDGET_MODEL_META[widget_type] = {
    ...(spec.doc ? { doc: words(spec.doc).join(` `) } : {}),
    data_keys: words(spec.data_keys),
    defaults,
    outputs,
    preprocessors: Object.entries(PREPROCESSORS).flatMap(([name, { load }]) =>
      spec.drive.some((prop) => prop.load === load) ? [name] : [],
    ),
  }
}

// Hosts list their widget's synced traits in _synced_keys (the anywidget model can't enumerate
// its keys). A trait no spec reads would be silently dropped, so name it rather than render a
// partial widget. Either side can be stale: a Python package newer than the bundle, or a saved
// notebook's state older than the URL-synced bundle it now loads.
const check_synced_keys = (model: AnyModel, widget_type: string): void => {
  const synced_keys = get_prop(model, `_synced_keys`)
  let problem = `_synced_keys must be a list of trait names, got ${typeof synced_keys}`
  if (Array.isArray(synced_keys)) {
    const read_keys = new Set(WIDGET_MODEL_KEYS[widget_type]).add(`widget_type`)
    const unknown = synced_keys.filter((key: string) => !read_keys.has(key))
    if (!unknown.length) return
    problem = `this matterviz-anywidget bundle doesn't read ${widget_type} trait(s) ${unknown.join(`, `)}`
  }
  throw new Error(
    `${problem}. Python wrapper and bundle versions differ: re-run the cell with the Python ` +
      `package version this bundle matches, or load the bundle version matching the Python package.`,
  )
}

// Detect widget type and render; resolves to the disposer. Exported for standalone.ts' static
// models (no kernel)
export const render_widget = async (
  model: AnyModel,
  element: HTMLElement,
): Promise<() => void> => {
  const widget_type = get_prop(model, `widget_type`) as string | undefined
  // anywidget only logs a throwing render or change handler, which leaves a blank or silently
  // stale cell, so a bad widget_type or malformed trait shows its error in place of the widget
  const show_error = (error: unknown): void => {
    const { message } = to_error(error)
    element.textContent = `MatterViz ${widget_type}: ${message}`
    report_error(message)
  }
  // Python reads it as widget.render_error: some inputs only the browser can check (a DOS
  // projection needs site projections, neutron XRD a wavelength), and a script cannot see
  // the cell. null once the widget renders
  const report_error = (message: string | null): void => {
    if ((model.get(`_render_error`) ?? null) === message) return
    model.set(`_render_error`, message)
    model.save_changes()
  }
  // guard with Object.hasOwn so prototype keys (toString, constructor, ...) don't
  // resolve as specs and silently bypass the unknown-widget_type error
  const spec =
    widget_type && Object.hasOwn(WIDGETS, widget_type) ? WIDGETS[widget_type] : undefined

  cleanup_element(element)
  widget_css.style(element)
  // The widget's theme is its own color-scheme, now and as the host's changes: light-dark()
  // tokens, native form controls and svelte-widgets all resolve against it, and setting it on
  // the element (not the host page's root) leaves the notebook's own scheme alone. Started
  // before mount so the first paint already has it; a throwing mount stops it and replaces the
  // partial DOM with the error.
  const stop_theme = watch_theme(element, (theme) => (element.style.colorScheme = theme))
  // titled icons and controls get the styled tooltip, not the browser's slow native one
  const stop_tooltips = tooltip({ delegate: `[title]` })(element)
  // a cleanup while the component loads (the element rendering again) cancels this render
  let cancelled = false
  let unmount_widget = (): void => {}
  const cleanup = (): void => {
    cancelled = true
    rendered_types.delete(element)
    stop_theme()
    stop_tooltips?.()
    unmount_widget()
  }
  cleanups.set(element, cleanup)
  try {
    if (!widget_type || !spec)
      throw new Error(`Unknown or missing widget_type: '${widget_type}'`)
    check_synced_keys(model, widget_type)
    // its own chunks in the split build, already inlined in the single-file one
    const [{ default: component }] = await Promise.all([
      load_component[widget_type](),
      ...spec.drive.map((prop) => prop.load?.()),
    ])
    if (cancelled) return () => {}
    // A malformed update tears the widget down: it no longer reflects the Python state
    unmount_widget = mount_spec(model, element, spec, component, (error) => {
      cleanup_element(element)
      show_error(error)
      console.error(`MatterViz ${widget_type}: trait update failed`, error)
    })
    rendered_types.set(element, widget_type)
    report_error(null)
  } catch (error) {
    if (!cancelled) {
      cleanup_element(element)
      show_error(error)
    }
    throw error
  }
  // a stale disposer (the element since rendered again) leaves the later widget mounted
  return () => {
    if (cleanups.get(element) === cleanup) cleanup_element(element)
  }
}
const render: Render = ({ model, el }) => render_widget(model, el)

// Standalone SVG file content of a rendered widget, through the same serializer as the in-app
// SVG export: HTML figures redrawn as SVG, else the largest <svg> (under 20px: an icon). Throws
// for a chart-sized (50px+) canvas outside that SVG (3D viewers, canvas charts): no vector form.
export async function export_svg(element: HTMLElement, png_dpi?: number): Promise<string> {
  const widget_type = rendered_types.get(element)
  if (!widget_type) throw new Error(`No rendered MatterViz widget to export`)
  const { html_figure } = WIDGETS[widget_type]
  const area = (node: Element, min_px: number): number => {
    const { width, height } = node.getBoundingClientRect()
    return width >= min_px && height >= min_px ? width * height : 0
  }
  const figure = html_figure
    ? element.querySelector(html_figure)
    : ([...element.querySelectorAll(`svg`)]
        .filter((svg) => area(svg, 20))
        .toSorted((svg_a, svg_b) => area(svg_b, 0) - area(svg_a, 0))[0] ?? null)
  // canvases in an SVG's <foreignObject> (canvas markers) export as images, HTML redraws drop them
  const canvas = [...element.querySelectorAll(`canvas`)].find(
    (node) => area(node, 50) && !(figure instanceof SVGElement && figure.contains(node)),
  )
  if (canvas || !figure) {
    const content = canvas ? `canvas content` : `no ${html_figure ?? `<svg>`} figure`
    throw new Error(
      `MatterViz ${widget_type} renders ${content}, which has no vector form: export PNG or PDF instead`,
    )
  }
  // querySelector types it as a bare Element
  if (!(figure instanceof SVGElement || figure instanceof HTMLElement))
    throw new TypeError(
      `MatterViz ${widget_type} figure <${figure.localName}> is neither SVG nor HTML`,
    )
  return (await export_figure(figure, { format: `svg`, dpi: png_dpi })).text()
}

export default { render }
