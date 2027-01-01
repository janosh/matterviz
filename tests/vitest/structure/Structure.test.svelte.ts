import Structure from '#lib/structure/Structure.svelte'
import type { AnyStructure, MeasureMode, Site } from '#lib'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { create_frac_to_cart, type Matrix3x3, type Vec3 } from '#lib/math.ts'
import type {
  IsosurfaceLayer,
  IsosurfaceSettings,
  VolumetricData,
} from '#lib/isosurface/index.ts'
import * as compute from 'matterviz/isosurface/compute'
import { auto_volume_layer, DEFAULT_ISOSURFACE_SETTINGS } from '#lib/isosurface/types.ts'
import { type ColorSchemeName, ELEMENT_COLOR_SCHEMES } from '#lib/colors/index.ts'
import { DEFAULTS } from '#lib/settings.ts'
import { colors } from '#lib/state.svelte.ts'
import {
  clear_structure_view_state,
  create_structure_view_state,
  load_structure_view_state,
  save_structure_view_state,
} from '#lib/settings/viewer-state.ts'
import * as symmetry from '#lib/symmetry/index.ts'
import type {
  StructureBond,
  StructureHandlerData,
  StructurePane,
  SiteTensorSettings,
  StructureView,
} from '#lib/structure/index.ts'
import { get_element_counts } from '#lib/structure/density.ts'
import { OVERLAYS_INPUT_FRAME_NOTE } from '#lib/structure/lattice-planes.ts'
import { get_pbc_image_sites, type Pbc } from '#lib/structure/pbc.ts'
import * as site_table_module from '#lib/structure/site-table.ts'
// imported up front, as the file loads: the sidebar's lazy import of it (a large component
// tree) took seconds on a busy machine, inside whichever test opened the sidebar first
import SiteTable from '#lib/structure/SiteTable.svelte'
import type { AtomColorConfig } from '#lib/structure/atom-properties.ts'
import { DEFAULT_ATOM_COLOR_CONFIG } from '#lib/structure/atom-properties.ts'
import type {
  StructureToolPrediction,
  StructureToolProps,
  StructureToolRun,
  StructureToolViewProps,
} from '#lib/structure/host-tool.svelte.ts'
import { structure_host_tool } from '#lib/structure/host-tool.svelte.ts'
import { prediction_from_json, prediction_to_json } from '#lib/structure/prediction.ts'
import { make_supercell } from '#lib/structure/supercell.ts'
import { order_disordered_structure } from '#lib/structure/order-disorder.ts'
import * as coordination from '#lib/coordination/compute-coordination.ts'
import { compute_bonds, strategy_bonding_options } from '#lib/structure/bonding.ts'
import * as bond_angles from '#lib/bond-angles/compute-bond-angles.ts'
import * as export_funcs from '#lib/structure/export.ts'
import StructureOwnerHarness from './StructureOwnerHarness.svelte'
import StructureViewport from '#lib/structure/StructureViewport.svelte'
import type StructureScene from '#lib/structure/StructureScene.svelte'
import type { VectorScaleMode } from '#lib/settings.ts'
import { structures } from '#site/structures.ts'
import { type ComponentProps, createRawSnippet, flushSync, mount, tick, unmount } from 'svelte'
import { SvelteSet } from 'svelte/reactivity'
import { set_download_handler, type DownloadHandler } from 'svelte-widgets/browser'
import {
  afterEach,
  assert,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vite-plus/test'
import { Matrix4, OrthographicCamera } from 'three/webgpu'
import { rgb } from 'd3-color'
import { DEFAULT_CUTAWAY } from '#lib/structure/cutaway.ts'
import type { AtomColorField } from '#lib/structure/atom-color-field.ts'
import {
  flush_set,
  type_into,
  assertHoverScopedShortcut,
  bind_props,
  create_drop_event,
  deferred_fetch_responses,
  doc_query,
  expect_shortcuts_in_pane,
  fire,
  keydown,
  mock_fullscreen,
  mock_parse_worker,
  mouse,
  press_window_key,
  resize_element,
  set_input,
  set_select,
  settle_imports,
  trigger_resize_observer,
} from '../setup.ts'
import {
  BAD_ROW_CIF,
  cif_with_rows,
  fcc_primitive_matrix,
  IDENTITY_MATRIX3,
  image_options,
  init_moyo_for_tests,
  make_crystal,
  make_grid,
  make_molecule,
  make_position_stream,
  make_srtio3,
  make_volume,
  remote_volume,
} from '../test-fixtures.ts'
import { make_session } from './session-harness.svelte.ts'

// Exercise viewport lifecycle without creating a renderer in happy-dom.
vi.mock(`@threlte/core`, async (import_original) => ({
  ...(await import_original<Record<string, unknown>>()),
  Canvas: (anchor: Node, props: { children: (anchor: Node) => void }) =>
    props.children(anchor),
}))
const scene_stub = vi.hoisted(() => ({
  all: [] as ComponentProps<typeof StructureScene>[],
  get props() {
    return this.all.at(-1)
  },
}))
vi.mock(`#lib/structure/StructureScene.svelte`, () => ({
  default: (_anchor: Node, props: NonNullable<typeof scene_stub.props>) => {
    scene_stub.all.push(props)
    props.camera = new OrthographicCamera()
    return {}
  },
}))

beforeEach(mock_parse_worker)

// Passthrough spy so individual tests can make make_supercell throw
vi.mock(`#lib/structure/supercell.ts`, async (import_original) => {
  const original = await import_original<Record<string, unknown>>()
  return {
    ...original,
    make_supercell: vi.fn(original.make_supercell as typeof make_supercell),
  }
})

const structure = structures[0]
type StructureProps = ComponentProps<typeof Structure>

// Mount Structure into document.body (queries are left to each test via doc_query). Every
// mount is unmounted after its test so component cleanup runs before happy-dom tears down:
// the viewer toast's dismiss timer would otherwise fire into a vanished `document`.
const mounted: Record<string, unknown>[] = []
const original_host_component = structure_host_tool.component
const mount_structure = (props: StructureProps) => {
  const viewer = mount(Structure, { target: document.body, props })
  mounted.push(viewer)
  return viewer.analysis
}
// mount_structure, then let the mount's effects settle
const mount_settled = async (props: StructureProps) => {
  const analysis = mount_structure(props)
  await tick()
  return analysis
}
afterEach(() => {
  scene_stub.all = []
  for (const component of mounted.splice(0)) void unmount(component)
  structure_host_tool.component = original_host_component
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// A controls-pane setting's input, by the setting's key
const setting_input = (key: string, type = `checkbox`) =>
  doc_query<HTMLInputElement>(`[data-key="${key}"] input[type="${type}"]`)

// edit, import and cell-frame notices all land in the viewer's self-hiding toast
const TOAST_MESSAGE = `.viewer-toast .toast-message`

// Open the dropdown menu behind `trigger` and click the option labelled `label`
const pick_menu_option = async (trigger: string, label: string): Promise<void> => {
  await fire(doc_query(trigger))
  const option = [...document.querySelectorAll<HTMLButtonElement>(`.view-mode-option`)].find(
    (button) => button.textContent?.trim() === label,
  )
  if (!option) throw new Error(`Missing menu option: ${label}`)
  option.click()
  flushSync()
  await tick()
}
const select_structure_layout = (label: string): Promise<void> =>
  pick_menu_option(`button[aria-label^="View layout:"]`, label)

const set_aria_input = (aria_label: string, value: string): void => {
  const input = doc_query<HTMLInputElement>(`input[aria-label="${aria_label}"]`)
  set_input(input, value)
}

const click_button = (label: string) => {
  const button = [...document.querySelectorAll(`button`)].find(
    (candidate) => candidate.textContent === label,
  )
  if (!button) throw new Error(`Missing button: ${label}`)
  flushSync(() => button.click())
}

// Keydown on the focused viewer root (the handle_and_prevent path); Ctrl by default for undo/redo
const press = async (key: string, init: KeyboardEventInit = { ctrlKey: true }) => {
  const event = keydown(key, { ...init, cancelable: true })
  doc_query(`.structure`).dispatchEvent(event)
  await tick()
  return event
}

const mock_gpu = () =>
  vi.stubGlobal(`navigator`, {
    gpu: {},
    userAgent: navigator.userAgent,
    platform: navigator.platform,
  })

const mock_viewer_size = (client_width: number, client_height: number): void => {
  vi.spyOn(HTMLElement.prototype, `clientWidth`, `get`).mockReturnValue(client_width)
  vi.spyOn(HTMLElement.prototype, `clientHeight`, `get`).mockReturnValue(client_height)
}

// Drop `content` as a file named `filename` onto a viewer (the first one by default)
const drop_file = (
  content: string,
  filename: string,
  zone: Element = doc_query(`.structure`),
) => zone.dispatchEvent(create_drop_event(new File([content], filename)))

// A primitive fcc Cu cell, whose conventional cell differs (4 sites)
const fcc_cu = (abc: Vec3 = [0, 0, 0]) =>
  make_crystal(fcc_primitive_matrix(3.61), [{ element: `Cu`, abc }])

const SAMPLE_POSCAR_CONTENT = `BaTiO3 tetragonal
1.0
4.0 0.0 0.0
0.0 4.0 0.0
0.0 0.0 4.0
Ba Ti O
1 1 3
Direct
0.0 0.0 0.0
0.5 0.5 0.5
0.5 0.5 0.0
0.5 0.0 0.5
0.0 0.5 0.5`
const SAMPLE_CHGCAR_CONTENT = `test
1.0
1 0 0
0 1 0
0 0 1
H
1
Direct
0 0 0

2 2 2
1 2 3 4 5 6 7 8`

test(`loads strings, URLs and dropped files; caller-owned structures skip fetching`, async () => {
  const fetch_spy = vi.fn().mockResolvedValue(new Response(SAMPLE_POSCAR_CONTENT))
  vi.stubGlobal(`fetch`, fetch_spy)
  const string_load = vi.fn<(data: StructureHandlerData) => void>()
  const url_load = vi.fn<(data: StructureHandlerData) => void>()
  const drop_load = vi.fn<(data: StructureHandlerData) => void>()
  mount_structure({
    source: { data: SAMPLE_POSCAR_CONTENT, filename: `string` },
    on_file_load: string_load,
  })
  mount_structure({ source: `/loaded.poscar`, on_file_load: url_load })
  const drop_state = $state<{ structure?: AnyStructure }>({ structure: undefined })
  mount_structure(bind_props({ on_file_load: drop_load }, drop_state))
  await mount_settled({ source: `/blocked.poscar`, structure })
  drop_file(
    SAMPLE_POSCAR_CONTENT,
    `dropped.poscar`,
    document.querySelectorAll(`.structure`)[2],
  )
  await vi.waitFor(() => {
    expect(string_load).toHaveBeenCalledWith(
      expect.objectContaining({ filename: `string`, total_atoms: 5 }),
    )
    expect(url_load).toHaveBeenCalledWith(
      expect.objectContaining({ filename: `loaded.poscar`, source_url: `/loaded.poscar` }),
    )
    expect(drop_load).toHaveBeenCalledWith(
      expect.objectContaining({ filename: `dropped.poscar`, total_atoms: 5 }),
    )
  })
  expect(drop_state.structure?.sites).toHaveLength(5)
  expect(fetch_spy.mock.calls.map(([url]) => url)).toStrictEqual([`/loaded.poscar`])
})

test(`warns about invalid isotopes before hover and clears the warning on correction`, async () => {
  const overlay = $state({ key: `efg`, unit: `au`, isotopes: { H: 3 } })
  const site_tensor = { key: `shielding`, overlays: [overlay] }
  await mount_settled({ structure, scene_props: { site_tensor } })
  expect(doc_query(`.viewer-notices .tensor-warning`).textContent).toContain(
    `Unknown or invalid quadrupole moment for 3H`,
  )
  overlay.isotopes.H = 2
  await tick()
  expect(document.querySelector(`.tensor-warning`)).toBeNull()
})

test(`a drop selects a known NMR tensor and removes layers absent from the next file`, async () => {
  const scene_props = $state<{ site_tensor?: SiteTensorSettings }>({})
  const on_file_load = vi.fn<(data: StructureHandlerData) => void>()
  await mount_settled({ scene_props, on_file_load })
  const xyz = `1\nProperties=species:S:1:pos:R:3:ms:R:9\nO 0 0 0 1 0 0 0 2 0 0 0 3`
  drop_file(`${xyz.replace(`O 0`, `O 1`)}\n${xyz}`, `shielding.extxyz`)
  await vi.waitFor(() => expect(scene_props.site_tensor).toStrictEqual({ key: `shielding` }))
  expect(on_file_load.mock.calls[0][0].structure?.sites[0].xyz).toStrictEqual([0, 0, 0])
  scene_props.site_tensor = {
    key: `shielding`,
    unit: `ppm`,
    color: `#123456`,
    overlays: [{ key: `electric_field_gradient`, unit: `au`, efg_unit: `V/Å²` }],
  }
  const both = xyz.replace(`ms:R:9`, `ms:R:9:efg:R:9 efg_units="V/A^2"`)
  drop_file(`${both} -4 0 0 0 1 0 0 0 3`, `efg.extxyz`)
  await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledTimes(2))
  expect(scene_props.site_tensor).toStrictEqual({
    key: `shielding`,
    color: `#123456`,
    unit: undefined, // the last file's units are gone
    overlays: [{ key: `electric_field_gradient`, unit: undefined, efg_unit: `V/Å²` }],
  })
  drop_file(xyz, `other.extxyz`)
  await vi.waitFor(() => expect(scene_props.site_tensor?.overlays).toStrictEqual([]))
  drop_file(SAMPLE_POSCAR_CONTENT, `plain.poscar`)
  await vi.waitFor(() => expect(scene_props.site_tensor).toBeUndefined())
})

// Series maxima from Trajectory/NebViewer reach the scene beside the mode that decides on them
test(`series vector maxima and vector_scale_mode reach the scene`, async () => {
  mock_gpu()
  const scene_props = $state<{ vector_scale_mode?: VectorScaleMode }>({})
  await mount_settled({ structure, scene_props, vector_max_magnitudes: { force: 2 } })
  expect(scene_stub.props?.vector_max_magnitudes).toStrictEqual({ force: 2 })
  scene_props.vector_scale_mode = `frame`
  await tick()
  expect(scene_stub.props).toMatchObject({
    vector_max_magnitudes: { force: 2 },
    vector_scale_mode: `frame`,
  })
})

// A played trajectory frame swaps the structure prop. The bundle every viewport prop reads
// must not depend on it (see shared_viewport_props), while the frame-varying inputs, which
// travel as props of their own, still arrive, and unset trail styling falls back to scene_props.
// Coordination colors follow the frame too, so they must not reach the bundle either.
test(`a new frame leaves the shared viewport bundle alone`, async () => {
  mock_gpu()
  let bundle_reads = 0
  const scene_props = {
    trajectory_line_frame_stride: 3,
    get bond_thickness() {
      bundle_reads += 1 // only the bundle's spread reads this key
      return 0.3
    },
  }
  const state = $state<StructureProps>({
    structure,
    render_token: 0,
    trajectory_line_end_frame: 0,
    highlighted_sites: [],
  })
  // a fixed series, as Trajectory passes per run (unset, every structure is a new series)
  const atom_color_config: AtomColorConfig = {
    ...DEFAULT_ATOM_COLOR_CONFIG,
    mode: `coordination`,
  }
  await mount_settled(
    bind_props({ scene_props, structure_series_key: `run`, atom_color_config }, state),
  )
  const reads_at_mount = bundle_reads
  expect(reads_at_mount).toBeGreaterThan(0)
  for (const step of [1, 2, 3]) {
    state.structure = {
      ...structure,
      sites: structure.sites.map((site) => ({
        ...site,
        xyz: site.xyz.map((coord) => coord + 0.01 * step) as Vec3,
      })),
    }
    flush_set(state, { render_token: step, trajectory_line_end_frame: step })
    // as hovering a site table row sets it (a new structure clears highlights)
    flush_set(state, { highlighted_sites: [step] })
    await tick()
    expect(scene_stub.props?.render_token).toBe(step)
    expect(scene_stub.props?.trajectory_line_end_frame).toBe(step)
    expect(scene_stub.props?.active_sites).toStrictEqual([step])
  }
  expect(bundle_reads).toBe(reads_at_mount)
  expect(scene_stub.props?.property_colors?.colors.length).toBeGreaterThan(0)
  expect(scene_stub.props?.show_cell_vectors).toBe(structure.sites.length <= 100)
  expect(scene_stub.props?.bond_thickness).toBe(0.3)
  expect(scene_stub.props?.trajectory_line_frame_stride).toBe(3)
})

// A settings edit marks only the scene props it feeds: a bundle copied on every edit re-ran
// polyhedra, fitting and every other scene derived on a bond-thickness or opacity change, and a
// replaced settings object re-ran every derived reading the structure
test.each([
  [`setting edited in place`, `bond_thickness`, 0.2, 1],
  [`viewer override`, `atom_opacity`, 0.5, 1],
  [`settings object replaced`, `bond_thickness`, 0.3, 2],
] as const)(
  `a %s marks only its own scene props`,
  async (label, key, value, setting_reads) => {
    mock_gpu()
    const props = $state<StructureProps>({
      structure,
      scene_props: { bond_thickness: 0.1 },
      atom_opacity: 1,
    })
    await mount_settled(props)
    const reads = { structure: 0, setting: 0 }
    onTestFinished(
      $effect.root(() => {
        $effect(() => {
          void scene_stub.props?.structure
          reads.structure += 1
        })
        $effect(() => {
          void scene_stub.props?.polyhedra_max_neighbors
          reads.setting += 1
        })
      }),
    )
    flushSync()
    if (label === `settings object replaced`) props.scene_props = { bond_thickness: value }
    else if (key === `bond_thickness` && props.scene_props) props.scene_props[key] = value
    else props.atom_opacity = value
    flushSync()
    expect([scene_stub.props?.[key], reads]).toStrictEqual([
      value,
      { structure: 1, setting: setting_reads },
    ])
  },
)

// StructureViewport is exported on its own: without Structure's frame_scene_props, a direct
// caller's frame inputs in scene_props must reach the scene
test(`a directly mounted StructureViewport keeps frame inputs from scene_props`, async () => {
  const on_rendered = vi.fn()
  // the keys scene_overrides can override come from scene_props where it leaves them unset
  const scene_props = {
    show_trajectory_lines: true,
    on_rendered,
    render_token: 7,
    trajectory_line_end_frame: 4,
    atom_opacity: 0.4,
    sphere_segments: 32,
  }
  // its teardown runs after the shared afterEach has unmounted the viewports
  const { session } = make_session({ structure, apply_supercell_scaling: false })
  const stream = make_position_stream([[[0, 0, 0]], [[1, 0, 0]]], [`H`])
  const shared_props = {
    session,
    view_state: { get_pose_key: () => `` },
    scene_props: { ...scene_props, trajectory_position_stream: stream },
  }
  const mount_viewport = (
    frame_scene_props?: ComponentProps<typeof StructureViewport>[`frame_scene_props`],
    scene_overrides?: ComponentProps<typeof StructureViewport>[`scene_overrides`],
  ) => {
    const props = { ...shared_props, frame_scene_props, scene_overrides }
    mounted.push(mount(StructureViewport, { target: document.body, props }))
    return tick()
  }
  await mount_viewport()
  expect(scene_stub.props).toMatchObject({
    ...scene_props,
    trajectory_position_stream: stream,
  })
  void unmount(mounted.pop() ?? {})
  // an explicit null in frame_scene_props still wins over scene_props' stream (?? would not)
  await mount_viewport({ trajectory_position_stream: null }, { sphere_segments: 12 })
  expect(scene_stub.props?.trajectory_position_stream).toBeNull()
  expect([scene_stub.props?.sphere_segments, scene_stub.props?.atom_opacity]).toStrictEqual([
    12, 0.4,
  ])
})

// OrbitControls.update() sends no event for a new zoom: scenes linked to this one would keep
// theirs and then hand it back
test(`a camera reset that only changes the zoom tells linked scenes`, async () => {
  const { session } = make_session({ structure, apply_supercell_scaling: false })
  const props = $state({ session, view_state: { get_pose_key: () => `` }, reset_token: 0 })
  mounted.push(mount(StructureViewport, { target: document.body, props }))
  await tick()
  const camera = new OrthographicCamera()
  camera.position.set(0, 0, 5)
  const orbit_controls = new OrbitControls(camera, document.createElement(`div`))
  Object.assign(scene_stub.props ?? {}, { camera, orbit_controls, initial_computed_zoom: 3 })
  flushSync()
  const zooms: number[] = []
  orbit_controls.addEventListener(`change`, () => zooms.push(camera.zoom))
  camera.zoom = 9
  props.reset_token += 1
  flushSync()
  expect(zooms).toStrictEqual([3])
  orbit_controls.dispose()
})

test(`CIF picker switches phases, keeps the source and rejects bad blocks without replacing the scene`, async () => {
  const state = $state({
    structure: undefined as AnyStructure | undefined,
    error_msg: undefined as string | undefined,
    parse_warnings: [] as string[],
    loading: false,
  })
  const on_file_load = vi.fn()
  await mount_settled(bind_props({ on_file_load }, state))
  const phases = [
    `data_global\n_audit_note\n;example\ndata_fake\n;`,
    BAD_ROW_CIF,
    cif_with_rows(`Fe1 Fe 0 0 0`, `Fe2 Fe 0.5 0.5 0.5`).replace(`data_t`, `DATA_iron`),
    cif_with_rows(`? ? ? ? ?`),
  ].join(`\n`)
  drop_file(phases, `phases.cif`)
  const selector = `select[aria-label="CIF block"]`
  const select = await vi.waitFor(() => doc_query<HTMLSelectElement>(selector))
  expect([...select.options].map((option) => option.textContent)).toStrictEqual([
    `1 · data_t`,
    `2 · data_iron`,
    `3 · data_t`,
  ])
  expect(state.parse_warnings).toHaveLength(1)
  expect(state.structure?.sites[0].species[0].element).toBe(`Si`)
  set_select(select, `1`)
  await vi.waitFor(() => expect(select.value).toBe(`1`))
  expect(state.structure?.sites.map((site) => site.species[0].element)).toStrictEqual([
    `Fe`,
    `Fe`,
  ])
  expect(state.parse_warnings).toStrictEqual([])
  expect(on_file_load).toHaveBeenLastCalledWith(
    expect.objectContaining({
      filename: `phases.cif`,
      total_atoms: 2,
      file: expect.any(File),
    }),
  )
  const iron = state.structure
  set_select(select, `2`)
  await vi.waitFor(() => expect(state.error_msg).toContain(`No valid atoms`))
  expect(select.value).toBe(`1`)
  expect(state.structure).toBe(iron)
  expect(on_file_load).toHaveBeenCalledTimes(2)
  set_select(select, `0`)
  await vi.waitFor(() => expect(state.parse_warnings).toHaveLength(1))
  expect(state.error_msg).toBeUndefined()
  // The host can replace the document before a selected block finishes parsing.
  set_select(select, `2`)
  expect(state.loading).toBe(true)
  state.structure = structure
  await vi.waitFor(() => expect(state.loading).toBe(false))
  expect(state.error_msg).toBeUndefined()
  expect(document.querySelector(selector)).toBeNull()
})

// Parser warnings (host-supplied or from a dropped file) show as one dismissible notice tied
// to their structure; the next load replaces them
test(`parse warnings render as a dismissible notice and reset on the next load`, async () => {
  const state = $state<{ structure?: AnyStructure; parse_warnings?: string[] }>({
    structure,
    parse_warnings: [`host warning`],
  })
  await mount_settled(bind_props({}, state))
  expect(doc_query(`.viewer-notices .parse-warnings`).textContent).toContain(
    `1 parse warning: host warning`,
  )
  // a host swapping in another structure retires the warnings of the one they came with
  state.structure = structures[1]
  await tick()
  expect(document.querySelector(`.parse-warnings`)).toBeNull()
  drop_file(BAD_ROW_CIF, `bad.cif`)
  await vi.waitFor(() =>
    expect(state.parse_warnings).toStrictEqual([
      expect.stringMatching(/^CIF: skipped 1 atom-site row/),
    ]),
  )
  await tick()
  expect(doc_query(`.parse-warnings`).textContent).toMatch(/1 parse warning: CIF: skipped/)
  await fire(doc_query(`.parse-warnings button`))
  expect(document.querySelector(`.parse-warnings`)).toBeNull()
  drop_file(SAMPLE_POSCAR_CONTENT, `clean.poscar`)
  await vi.waitFor(() => expect(state.parse_warnings).toStrictEqual([]))
})

test(`drag hover state is bindable, respects allow_file_drop, and custom drop handlers get raw content`, async () => {
  const enabled = $state({ dragover: false })
  const disabled = $state({ dragover: false })
  const on_file_drop = vi.fn()
  mount_structure(bind_props({ on_file_drop }, enabled))
  await mount_settled(bind_props({ allow_file_drop: false }, disabled))
  const [enabled_zone, disabled_zone] = document.querySelectorAll(`.structure`)
  enabled_zone?.dispatchEvent(create_drop_event([], { type: `dragenter` }))
  disabled_zone?.dispatchEvent(create_drop_event([], { type: `dragenter` }))
  expect(enabled.dragover).toBe(true)
  expect(enabled_zone?.classList.contains(`dragover`)).toBe(true)
  expect(disabled.dragover).toBe(false)
  expect(disabled_zone?.classList.contains(`dragover`)).toBe(false)
  enabled_zone?.dispatchEvent(new DragEvent(`dragleave`, { bubbles: true }))
  expect(enabled.dragover).toBe(false)
  const file = new File([SAMPLE_POSCAR_CONTENT], `custom.poscar`)
  enabled_zone?.dispatchEvent(create_drop_event(file))
  await vi.waitFor(() =>
    expect(on_file_drop).toHaveBeenCalledWith(SAMPLE_POSCAR_CONTENT, file.name, {
      source_filename: file.name,
      file,
    }),
  )
})

const SAMPLE_CUBE_CONTENT = `title
comment
1 1 0 0
-2 1 0 0
-2 0 1 0
-2 0 0 1
6 0 1.5 0.5 0.5
0 0 0 0 1 1 1 1`

test.each([false, true])(
  `structure changes retain explicit camera target (new pose=%s)`,
  async (new_pose) => {
    mock_gpu()
    const props = $state<StructureProps>({
      structure,
      scene_props: { camera_position: [3, 4, 5], camera_target: [1, 2, 3] },
    })
    await mount_settled(props)
    expect(scene_stub.props?.camera_target).toStrictEqual([1, 2, 3])
    flushSync(() => {
      props.structure = make_crystal(2, [{ element: `H`, abc: [0, 0, 0] }])
      if (new_pose)
        props.scene_props = { camera_position: [6, 7, 8], camera_target: [4, 5, 6] }
    })
    expect(scene_stub.props?.camera_target).toStrictEqual(new_pose ? [4, 5, 6] : [1, 2, 3])
  },
)

// The session's own writes (an edit, a cell-type bake) keep the pose and moved-camera state;
// a file loaded mid-edit is a new series and re-frames
test.each([`edit`, `bake`, `load`] as const)(
  `edit-atoms keeps the camera only for its own writes (%s)`,
  async (change) => {
    mock_gpu()
    // the bake needs live symmetry analysis of a cell whose conventional cell differs
    if (change === `bake`) vi.stubEnv(`VITEST`, ``)
    await init_moyo_for_tests()
    const state = $state<{ structure?: AnyStructure; cell_type: symmetry.CellType }>({
      structure: change === `bake` ? fcc_cu() : structure,
      cell_type: `original`,
    })
    const analysis = mount_structure(
      bind_props({ measure_mode: `edit-atoms` as const, analyze_symmetry: true }, state),
    )
    if (change === `bake`) await vi.waitFor(() => expect(analysis.sym_data).not.toBeNull())
    await tick()
    const scene = scene_stub.props
    if (!scene?.on_add_atom) throw new Error(`scene stub missing on_add_atom`)
    scene.camera_is_moving = true // reports the pane as moved
    flushSync()
    scene.camera_is_moving = false
    scene.camera_position = [9, 9, 9] // the user orbited (bound out of the scene)
    scene.camera_target = [1, 1, 1]
    doc_query<HTMLButtonElement>(`.view-layout-dropdown button`).click() // lists reset-camera
    flushSync()
    expect(document.querySelector(`.reset-camera`)).not.toBeNull()
    if (change === `edit`) scene.on_add_atom([0, 0, 0], `C`)
    else if (change === `bake`) state.cell_type = `conventional`
    else state.structure = make_crystal(2, [{ element: `H`, abc: [0, 0, 0] }])
    flushSync()
    if (change === `bake`)
      expect([state.cell_type, state.structure?.sites.length]).toStrictEqual([`original`, 4])
    const kept = change !== `load`
    const { camera_position, camera_target } = scene_stub.props ?? {}
    expect(camera_position).toStrictEqual(kept ? [9, 9, 9] : undefined)
    expect(camera_target).toStrictEqual(kept ? [1, 1, 1] : undefined)
    expect(document.querySelector(`.reset-camera`) !== null).toBe(kept)
  },
)

// An external supercell (a phonon mode cell) carries unit_cell_idx into a cell the scene never
// sees, while reference-structure displacements index the displayed sites: the scene's own
// unit_cell_idx default folded both copies onto site 1, drawing the wrong arrows
test(`hands the scene the session's base-index rule for an external supercell`, async () => {
  mock_gpu()
  const supercell = make_supercell(
    make_crystal(5, [{ element: `C`, abc: [0, 0, 0] }]),
    `2x1x1`,
  )
  expect(supercell.sites.map((site) => site.provenance?.unit_cell_idx)).toStrictEqual([0, 0])
  await mount_settled({
    structure: supercell,
    reference_structure: supercell,
    show_image_atoms: false,
  })
  const to_base_site_idx = scene_stub.props?.to_base_site_idx
  expect(supercell.sites.map((site, idx) => to_base_site_idx?.(site, idx))).toStrictEqual([
    0, 1,
  ])
})

// the cube with its atom dropped: no atoms anchor its geometry
const ATOMLESS_CUBE = SAMPLE_CUBE_CONTENT.replace(`1 1 0 0`, `0 1 0 0`).replace(/^6 .*\n/m, ``)
test.each([
  [`coordinates`, SAMPLE_CHGCAR_CONTENT, `Direct\n0 0 0`, `Direct\n0.5 0 0`, true],
  [`species`, SAMPLE_CHGCAR_CONTENT, `\nH\n`, `\nHe\n`, true],
  [`cube origin`, SAMPLE_CUBE_CONTENT, `1 1 0 0`, `1 2 0 0`, true],
  [`unanchored cube`, ATOMLESS_CUBE, `0 1 0 0`, `0 2 0 0`, false],
] as const)(
  `volume imports merge anchored geometry and replace changed %s`,
  async (label, content, before, after, has_atoms) => {
    const extension = label.includes(`cube`) ? `cube` : `CHGCAR`
    const state = $state<{ volumetric_data?: VolumetricData[]; structure?: AnyStructure }>({
      volumetric_data: undefined,
      structure: undefined,
    })
    await mount_settled(bind_props({}, state))
    const drop = (text: string, name: string) => drop_file(text, `${name}.${extension}`)
    drop(content, `A`)
    await vi.waitFor(() => expect(state.volumetric_data).toHaveLength(1))
    const original = state.structure
    drop(content, `B`)
    await vi.waitFor(() =>
      expect(
        state.volumetric_data?.map(({ source_filename }) => source_filename),
      ).toStrictEqual((has_atoms ? [`A`, `B`] : [`B`]).map((name) => `${name}.${extension}`)),
    )
    if (has_atoms) {
      expect(doc_query(TOAST_MESSAGE).textContent).toContain(`Added 1 volume from B`)
      expect(state.structure).toBe(original)
    }
    drop(content.replace(before, after), `C`)
    await vi.waitFor(() =>
      expect(
        state.volumetric_data?.map(({ source_filename }) => source_filename),
      ).toStrictEqual([`C.${extension}`]),
    )
    expect(document.body.textContent).not.toContain(`Added 1 volume from B`)
    expect(state.structure).not.toBe(original)
    if (extension === `cube` && has_atoms) {
      expect(original?.sites[0].xyz).toStrictEqual([0.5, 0.5, 0.5])
      expect(state.structure?.sites[0].xyz).toStrictEqual([-0.5, 0.5, 0.5])
      expect(state.volumetric_data?.[0].origin).toStrictEqual([0, 0, 0])
    }
  },
)

// Layers reference the volumes they were made for: a structure in a different frame drops the
// volumes AND their layers, so the next volume gets its own automatic layer instead of
// inheriting one scaled to the previous field (CHGCAR values are hundreds, cube values ~0.01)
test.each([
  [`lattice`, `1 0 0\n0 1 0\n0 0 1`, `2 0 0\n0 2 0\n0 0 2`, false],
  [`coordinates`, `Direct\n0 0 0`, `Direct\n0.5 0 0`, false],
  [`species`, `\nH\n`, `\nHe\n`, false],
  [`lattice serialization`, `1 0 0\n0 1 0\n0 0 1`, `1.000000005 0 0\n0 1 0\n0 0 1`, true],
  [`coordinate serialization`, `Direct\n0 0 0`, `Direct\n0.000000005 0 0`, true],
  [`resolved displacement`, `Direct\n0 0 0`, `Direct\n0.00000002 0 0`, false],
  [`coordinate conversion`, `Cartesian\n0.3 0 0`, `Direct\n0.1 0 0`, true],
] as const)(`volume/layer retention after %s`, async (label, before, after, preserves) => {
  const original_cell =
    label === `coordinate conversion`
      ? SAMPLE_CHGCAR_CONTENT.replace(`1 0 0\n0 1 0\n0 0 1`, `3 0 0\n0 3 0\n0 0 3`).replace(
          `Direct\n0 0 0`,
          `Cartesian\n0.3 0 0`,
        )
      : SAMPLE_CHGCAR_CONTENT
  const other_cell = original_cell.replace(before, after)
  const on_file_load = vi.fn()
  const state = $state<{
    volumetric_data?: VolumetricData[]
    isosurface_settings: IsosurfaceSettings
  }>({
    volumetric_data: undefined,
    isosurface_settings: { ...DEFAULT_ISOSURFACE_SETTINGS, halo: 0.2 },
  })
  await mount_settled(bind_props({ on_file_load }, state))
  drop_file(original_cell, `a.CHGCAR`)
  await vi.waitFor(() => expect(state.isosurface_settings.layers).toHaveLength(1))
  const settings_with_a = state.isosurface_settings
  const volumes_with_a = state.volumetric_data
  drop_file(other_cell.split(`\n\n`)[0], `b.poscar`)
  await vi.waitFor(() =>
    expect(on_file_load).toHaveBeenLastCalledWith(
      expect.objectContaining({ filename: `b.poscar` }),
    ),
  )
  await vi.waitFor(() =>
    expect(state.volumetric_data).toStrictEqual(preserves ? volumes_with_a : []),
  )
  expect(state.isosurface_settings).toStrictEqual(
    preserves ? settings_with_a : { ...settings_with_a, layers: [] },
  )
  drop_file(other_cell, `c.CHGCAR`)
  await vi.waitFor(() => expect(state.volumetric_data).toHaveLength(preserves ? 2 : 1))
  if (preserves)
    expect(state.isosurface_settings.layers[0]).toStrictEqual(settings_with_a.layers[0])
  else
    expect(state.isosurface_settings.layers).toStrictEqual([
      auto_volume_layer(state.volumetric_data?.[0] as VolumetricData),
    ])
})

// partial settings (e.g. from Python) fill in from the defaults instead of crashing on .layers
test.each([{}, { wireframe: true, halo: 0.4 }])(
  `partial isosurface_settings %j keep the defaults through a volume import`,
  async (partial) => {
    const state = $state<{ isosurface_settings: Partial<IsosurfaceSettings> }>({
      isosurface_settings: partial,
    })
    await mount_settled(bind_props({}, state))
    drop_file(SAMPLE_CHGCAR_CONTENT, `a.CHGCAR`)
    await vi.waitFor(() => expect(state.isosurface_settings.layers).toHaveLength(1))
    expect(state.isosurface_settings).toStrictEqual({
      ...DEFAULT_ISOSURFACE_SETTINGS,
      ...partial,
      layers: [expect.objectContaining({ volume_id: expect.any(String) })],
    })
  },
)

test(`multi-file drops continue after failures and report one batch error`, async () => {
  mock_gpu()
  const on_file_load = vi.fn<(data: StructureHandlerData) => void>()
  const state = $state<{ error_msg?: string }>({ error_msg: undefined })
  await mount_settled(bind_props({ on_file_load }, state))
  doc_query(`.structure`).dispatchEvent(
    create_drop_event([
      new File([`garbage`], `bad.poscar`),
      new File([SAMPLE_POSCAR_CONTENT], `good.poscar`),
      new File([`more garbage`], `worse.cif`),
    ]),
  )
  await vi.waitFor(() => expect(state.error_msg).toMatch(/^Failed to load 2 files — /))
  expect(state.error_msg).toMatch(/bad\.poscar: .*; worse\.cif: /)
  expect(on_file_load).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ filename: `good.poscar`, total_atoms: 5 }),
  )
  const viewport = doc_query(`.viewport-stage`)
  const alert = doc_query(`.structure > .viewer-error [role="alert"]`)
  expect(alert.textContent).toContain(state.error_msg)
  await fire(doc_query(`.viewer-error button`))
  expect(state.error_msg).toBeUndefined()
  expect(document.querySelector(`.viewer-error`)).toBeNull()
  expect(doc_query(`.viewport-stage`)).toBe(viewport)
})

const volumetric_data = [
  make_volume(
    make_grid(2, 2, 2, (x_idx, y_idx, z_idx) => 4 * x_idx + 2 * y_idx + z_idx),
    {
      lattice: IDENTITY_MATRIX3,
      data_range: { min: 0, max: 7, abs_max: 7, mean: 3.5 },
      id: `density`,
      label: `Charge density`,
    },
  ),
]

// Capture the registered host API while mounting; the shared cleanup restores registration.
const mount_host_structure = async (
  props: StructureProps,
  mount_view = mount_structure,
): Promise<
  StructureToolRun &
    Pick<StructureToolProps, `start_run` | `set_overlay_visible`> & {
      host_props: StructureToolProps
    }
> => {
  let tool_props: StructureToolProps | undefined
  structure_host_tool.component = (_anchor, host_props) => {
    tool_props = host_props
    return {}
  }
  mount_view(props)
  await tick()
  if (!tool_props) throw new Error(`Host tool did not mount`)
  return {
    ...tool_props.start_run({
      model: `test`,
      version: `1`,
      units: { density: `e/A^3`, charge: `e` },
      settings: {},
    }),
    start_run: tool_props.start_run,
    set_overlay_visible: tool_props.set_overlay_visible,
    host_props: tool_props,
  }
}

const open_controls = async (): Promise<void> => {
  await fire(doc_query(`button.structure-controls-toggle`))
  await settle_imports()
}
const publish_overlay = (
  run: Pick<StructureToolRun, `on_overlay`>,
  overlay: Parameters<StructureToolRun[`on_overlay`]>[0],
) => flushSync(() => run.on_overlay(overlay))

test(`host views fill the main viewer, inherit its camera and cell, and reject stale sources`, async () => {
  let received: StructureToolViewProps | undefined
  const content = createRawSnippet<[StructureToolViewProps]>((get_props) => {
    received = get_props()
    return { render: () => `<div data-testid="live-host-view">Live trajectory</div>` }
  })
  const tool_props = await mount_host_structure({
    structure,
    supercell_scaling: `2x1x1`,
    show_image_atoms: false,
    scene_props: { camera_position: [3, 4, 5], camera_target: [1, 2, 3] },
  })
  const original_input = tool_props.structure
  tool_props.on_view({ content })
  await tick()
  doc_query(`.structure > .host-view > [data-testid="live-host-view"]`)
  expect([received?.supercell_scaling, received?.show_image_atoms]).toStrictEqual([
    `2x1x1`,
    false,
  ])
  expect(received?.scene_props.camera_position).toStrictEqual([3, 4, 5])
  expect(received?.scene_props.camera_target).toStrictEqual([1, 2, 3])
  expect(tool_props.structure).toBe(original_input)
  tool_props.on_view({ content })
  await tick()
  tool_props.on_view(null)
  await tick()
  expect(document.querySelector(`.host-view`)).toBeNull()
  expect(tool_props.structure).toBe(original_input)
})

// A host-built field with a grid of `value`, like a live SCF density frame.
const live_volume = (identifier: string, value: number, label = identifier) =>
  make_volume(
    make_grid(2, 2, 2, (x_idx) => value * (1 + x_idx)),
    { id: identifier, label },
  )
const scene_layer_ids = () =>
  scene_stub.props?.isosurface_settings?.layers.map(
    (layer: IsosurfaceLayer) => layer.volume_id,
  )
const volume_labels = (volumes: VolumetricData[]) => volumes.map(({ label }) => label)
const two_site_crystal = () =>
  make_crystal(4, [
    { element: `H`, abc: [0, 0, 0] },
    { element: `He`, abc: [0.5, 0.5, 0.5] },
  ])
type LiveVolumeState = {
  structure: AnyStructure
  volumetric_data: VolumetricData[]
  isosurface_settings: IsosurfaceSettings
  active_volume_id?: string | undefined
  active_pane?: StructurePane | null
}
// Mount a host-tool viewer bound to `structure` with no volumes or layers, overridden by `extra`
const mount_live = async <Extra extends object = object>(
  extra: Partial<LiveVolumeState> & Extra,
) => {
  const state = $state<LiveVolumeState & Extra>({
    structure,
    volumetric_data: [],
    isosurface_settings: { ...DEFAULT_ISOSURFACE_SETTINGS, layers: [] },
    ...extra,
  })
  return { state, tool: await mount_host_structure(bind_props({}, state)) }
}
// The scene's first `count` sites (the input's, ahead of any image atoms)
const scene_sites = (count = 2): Site[] =>
  scene_stub.props?.structure?.sites.slice(0, count) ?? []
// the one density layer, still carrying the user's isovalue edit
const EDITED_DENSITY_LAYERS = [
  expect.objectContaining({ volume_id: `density`, isovalue: 0.123 }),
]
// a moved pair of two_site_crystal positions
// oxfmt-ignore
const MOVED_POSITIONS: Vec3[] = [[0.1, 0, 0], [2.2, 2.1, 2.3]]

test(`transient overlays render one live surface, carry its edits into the same-ID result and never export`, async () => {
  mock_gpu()
  const { state, tool } = await mount_live({
    active_volume_id: undefined,
    active_pane: `export`,
  })
  const layers = () => state.isosurface_settings.layers
  const export_prediction = `button[title="Download Export prediction"]`
  publish_overlay(tool, {
    transient: true,
    volumes: [live_volume(`density`, 1), live_volume(`spin`, 0.5)],
  })
  await tick()
  expect(volume_labels(state.volumetric_data)).toStrictEqual([`density`, `spin`])
  // One surface: the spin field is listed, but only the first field is drawn by default.
  expect(scene_layer_ids()).toStrictEqual([`density`])
  expect(state.active_volume_id).toBe(`density`)
  // A live preview is not a prediction: hosts, the export pane and its actions never see it.
  expect(tool.host_props.prediction).toBeNull()
  expect(document.querySelector(`button[title^="Download"]`)).not.toBeNull()
  expect(document.querySelector(export_prediction)).toBeNull()
  expect(document.body.textContent).not.toContain(`Reset prediction surfaces`)
  flushSync(() => (layers()[0].isovalue = 0.123))
  publish_overlay(tool, {
    transient: true,
    volumes: [live_volume(`density`, 2, `Live 2`), live_volume(`spin`, 0.7)],
  })
  expect(volume_labels(state.volumetric_data)).toStrictEqual([`Live 2`, `spin`])
  expect(layers()[0]).toMatchObject({ volume_id: `density`, isovalue: 0.123 })
  for (const visible of [false, true]) {
    flushSync(() => tool.set_overlay_visible(visible))
    await tick()
    expect(scene_layer_ids()).toStrictEqual(visible ? [`density`] : [])
  }
  publish_overlay(tool, {
    result: { schema: `test-v1`, energy: -1 },
    volumes: [live_volume(`density`, 3, `Converged`), live_volume(`potential`, 1)],
  })
  expect(volume_labels(state.volumetric_data)).toStrictEqual([`Converged`, `potential`])
  expect(layers()).toStrictEqual(EDITED_DENSITY_LAYERS)
  await tick()
  expect(document.querySelector(export_prediction)).not.toBeNull()
  const { prediction } = tool.host_props
  if (!prediction) throw new Error(`Missing prediction`)
  const exported = JSON.parse(prediction_to_json(prediction))
  expect(
    exported.volumes.map(({ id, values }: VolumetricData) => [id, values[0]]),
  ).toStrictEqual([
    [`density`, 3],
    [`potential`, 1],
  ])
  expect(() => prediction_to_json({ ...prediction, transient: true })).toThrow(
    `prediction.transient: live previews are not predictions`,
  )
  // Previewing an earlier frame over the result swaps only the shown field values on the
  // same layer; the host keeps the result as its prediction and export keeps converged data.
  const site_properties = structure.sites.map((_site, idx) => ({ charge: idx }))
  publish_overlay(tool, {
    result: { schema: `test-v1`, energy: -1 },
    volumes: [live_volume(`density`, 3, `Converged`)],
    site_properties,
  })
  const result = tool.host_props.prediction
  for (const value of [1.5, 2.5]) {
    publish_overlay(tool, {
      transient: true,
      volumes: [live_volume(`density`, value, `Step`)],
    })
    expect(state.volumetric_data.map(({ label, values }) => [label, values[0]])).toStrictEqual(
      [[`Step`, value]],
    )
    expect(layers()).toStrictEqual(EDITED_DENSITY_LAYERS)
    expect(tool.host_props.prediction).toBe(result)
    // The result's site properties stay on the atoms while its fields are previewed.
    expect(
      scene_sites(site_properties.length).map(({ properties }) => properties?.charge),
    ).toStrictEqual(site_properties.map(({ charge }) => charge))
  }
  // A preview without fields (e.g. an earlier relaxation step) hides the density; its surface
  // and settings return with the field instead of a fresh default surface.
  publish_overlay(tool, { transient: true, volumes: [] })
  expect(state.volumetric_data).toStrictEqual([])
  expect(layers()).toStrictEqual([])
  publish_overlay(tool, { transient: true, volumes: [live_volume(`density`, 2.5, `Step`)] })
  expect(layers()).toStrictEqual(EDITED_DENSITY_LAYERS)
  expect(document.querySelector(export_prediction)).not.toBeNull()
  expect(JSON.parse(prediction_to_json(result ?? prediction)).volumes[0].values[0]).toBe(3)
  // Publishing the result again ends the preview.
  publish_overlay(tool, {
    result: { schema: `test-v1`, energy: -1 },
    volumes: [live_volume(`density`, 3, `Converged`)],
    site_properties,
  })
  expect(volume_labels(state.volumetric_data)).toStrictEqual([`Converged`])
  expect(layers()).toHaveLength(1)
  // A new run's live frames never borrow the previous run's result.
  const next = tool.start_run({ model: `test`, version: `2`, units: {}, settings: {} })
  publish_overlay(next, { transient: true, volumes: [live_volume(`density`, 4)] })
  expect(tool.host_props.prediction).toBeNull()
})

test(`host geometry moves drawn atoms and cell, keeps the input, selection and volume frames, and exports only final geometry`, async () => {
  mock_gpu()
  const input = two_site_crystal()
  const { state, tool } = await mount_live<{
    selected_sites: number[]
    prediction?: StructureToolPrediction
  }>({ structure: input, selected_sites: [], prediction: undefined })
  flush_set(state, { selected_sites: [1] })
  const [tool_input, bound_input] = [tool.host_props.structure, state.structure]
  // Drawn sites (images excluded) and cell box.
  const drawn = () => ({
    xyz: scene_sites().map(({ xyz }) => xyz),
    cell:
      scene_stub.props?.base_structure && `lattice` in scene_stub.props.base_structure
        ? scene_stub.props.base_structure.lattice.matrix
        : undefined,
  })
  // oxfmt-ignore
  const step = (shift: number) => ({ positions: [[shift, 0, 0], [2 + shift, 2, 2]] as Vec3[] })
  // oxfmt-ignore
  const relaxed_cell: Matrix3x3 = [[4.4, 0, 0], [0, 4.4, 0], [0, 0, 4.4]]
  // A density on the relaxed cell keeps its own frame rather than the input's.
  const relaxed_density = make_volume(
    make_grid(2, 2, 2, (x_idx) => 1 + x_idx),
    { id: `density`, lattice: relaxed_cell },
  )
  const input_drawn = { xyz: input.sites.map(({ xyz }) => xyz), cell: input.lattice.matrix }
  const final_geometry = { ...step(0.3), lattice: relaxed_cell }
  const publish_final = async () => {
    publish_overlay(tool, {
      result: { schema: `test-v1`, energy: -1 },
      geometry: final_geometry,
      volumes: [relaxed_density],
    })
    await tick()
    expect(drawn()).toStrictEqual({ xyz: final_geometry.positions, cell: relaxed_cell })
  }
  publish_overlay(tool, { transient: true, geometry: step(0.1) })
  await tick()
  expect(drawn()).toStrictEqual({ xyz: step(0.1).positions, cell: input.lattice.matrix })
  expect(tool.host_props.prediction).toBeNull()
  publish_overlay(tool, {
    transient: true,
    geometry: { ...step(0.2), lattice: relaxed_cell },
    volumes: [relaxed_density],
  })
  await tick()
  expect(drawn()).toStrictEqual({ xyz: step(0.2).positions, cell: relaxed_cell })
  expect(scene_stub.props?.volumetric_data?.[0].lattice).toStrictEqual(relaxed_cell)
  // The run, its input and site-indexed state survive every frame.
  expect(tool.host_props.structure).toBe(tool_input)
  expect(state.structure).toBe(bound_input)
  expect(state.selected_sites).toStrictEqual([1])
  expect(tool.signal.aborted).toBe(false)
  flushSync(() => tool.set_overlay_visible(false))
  await tick()
  expect(drawn()).toStrictEqual(input_drawn)
  flushSync(() => tool.set_overlay_visible(true))
  await publish_final()
  const result = tool.host_props.prediction
  if (!result) throw new Error(`Missing prediction`)
  // Previewing an earlier relaxation step over the result moves only the drawn atoms; the
  // result's density and the exported prediction stay final.
  publish_overlay(tool, { transient: true, geometry: step(0.15) })
  await tick()
  expect(drawn()).toStrictEqual({ xyz: step(0.15).positions, cell: input.lattice.matrix })
  expect(state.volumetric_data.map(({ lattice }) => lattice)).toStrictEqual([relaxed_cell])
  expect(tool.host_props.prediction).toBe(result)
  expect(JSON.parse(prediction_to_json(result)).geometry).toStrictEqual(final_geometry)
  await publish_final()
  expect(state.selected_sites).toStrictEqual([1])
  // A reopened prediction shows its relaxed geometry over the original input.
  const reopened = prediction_from_json(prediction_to_json(result))
  publish_overlay(tool, null)
  await tick()
  expect(drawn()).toStrictEqual(input_drawn)
  flush_set(state, { prediction: reopened })
  await tick()
  expect(drawn()).toStrictEqual({ xyz: final_geometry.positions, cell: relaxed_cell })
  expect(state.structure).toStrictEqual(input)
})

test(`replace_input adopts a result's geometry as the input, keeps its prediction and surfaces, undo restores the input and redo the result`, async () => {
  mock_gpu()
  const input = two_site_crystal()
  const { state, tool } = await mount_live<{
    measure_mode: MeasureMode
    selected_sites: number[]
  }>({ structure: input, measure_mode: `distance`, selected_sites: [] })
  // oxfmt-ignore
  const relaxed_cell: Matrix3x3 = [[4.2, 0, 0], [0, 4.3, 0], [0.1, 0, 4.4]]
  const geometry = { positions: MOVED_POSITIONS, lattice: relaxed_cell }
  const site_properties = [{ charge: 0.4 }, { charge: -0.4 }]
  const publish = (energy: number) =>
    publish_overlay(tool, {
      result: { schema: `test-v1`, energy },
      geometry,
      volumes: [live_volume(`density`, 1)],
      site_properties,
    })
  publish(-1)
  flushSync(() => (state.isosurface_settings.layers[0].isovalue = 0.123))
  // Invalid geometry throws before anything is written.
  const bound_input = state.structure
  expect(() => tool.replace_input({ positions: [[0, 0, 0]] })).toThrow(TypeError)
  expect(state.structure).toBe(bound_input)
  flushSync(() => tool.replace_input(geometry))
  await tick()
  // The bound input moved: sites keep order, species and labels, with abc in the new cell.
  const replaced = state.structure
  if (!(`lattice` in replaced)) throw new Error(`Expected a crystal`)
  expect(replaced.lattice.matrix).toStrictEqual(relaxed_cell)
  expect(replaced.sites.map(({ xyz }) => xyz)).toStrictEqual(geometry.positions)
  expect(replaced.sites.map(({ label }) => label)).toStrictEqual(
    input.sites.map(({ label }) => label),
  )
  const to_cart = create_frac_to_cart(relaxed_cell)
  for (const site of replaced.sites)
    to_cart(site.abc).forEach((coord, axis) => expect(coord).toBeCloseTo(site.xyz[axis], 12))
  expect(doc_query(TOAST_MESSAGE).textContent).toContain(`undo`)
  // The run stays current and its prediction now describes the new input, without geometry.
  expect(tool.signal.aborted).toBe(false)
  const { prediction } = tool.host_props
  expect(prediction?.input).toStrictEqual($state.snapshot(tool.host_props.structure))
  expect(prediction?.input.sites.map(({ xyz }) => xyz)).toStrictEqual(geometry.positions)
  expect(prediction?.geometry).toBeUndefined()
  expect(prediction?.site_properties).toStrictEqual(site_properties)
  expect(state.volumetric_data.map(({ id }) => id)).toStrictEqual([`density`])
  expect(state.isosurface_settings.layers).toStrictEqual(EDITED_DENSITY_LAYERS)
  expect(scene_sites().map(({ xyz }) => xyz)).toStrictEqual(geometry.positions)
  // Later publications of the same run still reach the host, carrying the new input.
  publish(-2)
  await tick()
  expect(tool.host_props.prediction?.result?.energy).toBe(-2)
  expect(tool.host_props.prediction?.input).toStrictEqual(prediction?.input)
  const rebased = tool.host_props.prediction
  // Undo in edit-atoms mode restores the original input, which clears the run's output.
  flushSync(() => (state.measure_mode = `edit-atoms`))
  await tick()
  await press(`z`)
  expect(state.structure).toStrictEqual(input)
  expect(tool.host_props.prediction).toBeNull()
  expect(state.volumetric_data).toStrictEqual([])
  expect(tool.signal.aborted).toBe(true)
  // The cancelled run can no longer replace the input.
  const restored = state.structure
  tool.replace_input(geometry)
  expect(state.structure).toBe(restored)
  // Redo brings back the replaced input with the result on it, without a running computation,
  // and undo clears it again; the redo stays available.
  for (let round = 0; round < 2; round++) {
    await press(`y`)
    expect(state.structure).toStrictEqual($state.snapshot(replaced))
    const redone = tool.host_props.prediction
    expect(redone?.input).toStrictEqual($state.snapshot(tool.host_props.structure))
    expect({ ...redone, input: undefined }).toStrictEqual({ ...rebased, input: undefined })
    expect(redone?.site_properties).toStrictEqual(site_properties)
    expect(state.volumetric_data.map(({ id }) => id)).toStrictEqual([`density`])
    await press(`z`)
    expect(state.structure).toStrictEqual(input)
    expect(tool.host_props.prediction).toBeNull()
    expect(state.volumetric_data).toStrictEqual([])
  }
  // A new edit after the undo drops the redo, and with it the result.
  flush_set(state, { selected_sites: [1] })
  await press(`Delete`, {})
  expect(state.structure.sites).toHaveLength(1)
  await press(`y`)
  expect(state.structure.sites).toHaveLength(1)
  expect(tool.host_props.prediction).toBeNull()
  expect(state.volumetric_data).toStrictEqual([])
})

const shifted_trail = (input: AnyStructure) =>
  [0, 0.1, 0.25].map((shift) => ({
    positions: input.sites.map(({ xyz }): Vec3 => [xyz[0] + shift, xyz[1], xyz[2] - shift]),
  }))

// A host run that publishes a trail (a relaxation's path) gets every atom's trail drawn by the
// trajectory trail renderer; one that publishes geometry alone gets none. The trail stays with
// the result through an input replacement, undo clears it with the result, redo restores it,
// and exports leave it out.
test(`a host run's published trail feeds the trail renderer through undo and redo`, async () => {
  mock_gpu()
  const input = two_site_crystal()
  const { state, tool } = await mount_live<{ measure_mode: MeasureMode }>({
    structure: input,
    measure_mode: `distance`,
  })
  const frames = shifted_trail(input)
  const drawn = () => ({
    stream: scene_stub.props?.trajectory_position_stream ?? null,
    shown: scene_stub.props?.show_trajectory_lines,
  })
  publish_overlay(tool, { transient: true, geometry: frames[1] })
  expect(drawn().stream).toBeNull()
  publish_overlay(tool, { transient: true, geometry: frames[2], trail: frames })
  const { stream, shown } = drawn()
  expect(shown).toBe(true)
  // Emphasized, since a relaxation's paths are shorter than an atom's radius, and whole at
  // every step whatever the trajectory trail settings say.
  expect(scene_stub.props).toMatchObject({
    trajectory_lines_emphasis: true,
    trajectory_line_frame_stride: 1,
    trajectory_line_trail_frames: 0,
  })
  // Continuous frames: nothing to unwrap, so no lattices.
  expect(stream).toMatchObject({
    n_frames: 3,
    n_atoms: 2,
    elements: [`H`, `He`],
    coords_unwrapped: true,
    lattice_matrices: null,
  })
  expect(Array.from(stream?.positions ?? [])).toStrictEqual(
    frames.flatMap(({ positions }) => positions.flat()),
  )
  // The finished result keeps its trail on the replaced input.
  publish_overlay(tool, { result: { schema: `test-v1` }, geometry: frames[2], trail: frames })
  flushSync(() => tool.replace_input(frames[2]))
  await tick()
  expect(drawn().stream?.n_frames).toBe(3)
  const { prediction } = tool.host_props
  if (!prediction) throw new Error(`Expected the result`)
  expect(JSON.parse(prediction_to_json(prediction))).not.toHaveProperty(`trail`)
  flushSync(() => (state.measure_mode = `edit-atoms`))
  await tick()
  await press(`z`)
  expect(drawn().stream).toBeNull()
  await press(`y`)
  expect(drawn()).toStrictEqual({
    stream: expect.objectContaining({ n_frames: 3 }),
    shown: true,
  })
})

// The controls' trail toggle hides only the shown run's trail: the next run shows its own, and
// the saved trail setting, which a relaxation must not turn on for later trajectories, stays.
test(`a host run's trail toggle hides that run's trail without saving it`, async () => {
  vi.useFakeTimers({ toFake: [`setTimeout`, `clearTimeout`] })
  mock_gpu()
  clear_structure_view_state()
  const input = two_site_crystal()
  const trail = shifted_trail(input)
  const tool = await mount_host_structure({
    structure: input,
    show_controls: `always`,
    persist_settings: true,
  })
  const publish = (run: StructureToolRun) =>
    publish_overlay(run, { transient: true, geometry: trail[2], trail })
  publish(tool)
  await fire(doc_query(`button.structure-controls-toggle`))
  const toggle = doc_query<HTMLInputElement>(`[data-key="show_trajectory_lines"] input`)
  expect(toggle.checked).toBe(true)
  // The options a host trail ignores stay hidden.
  expect(document.querySelector(`[data-key="trajectory_line_trail_frames"]`)).toBeNull()
  toggle.click()
  await tick()
  expect(scene_stub.props?.show_trajectory_lines).toBe(false)
  expect(scene_stub.props?.trajectory_position_stream?.n_frames).toBe(3)
  publish(tool.start_run({ model: `test`, version: `2`, units: {}, settings: {} }))
  expect(scene_stub.props?.show_trajectory_lines).toBe(true)
  vi.advanceTimersByTime(150) // past the controls' save debounce: a run's toggle saves nothing
  expect(load_structure_view_state()?.settings.structure.show_trajectory_lines ?? false).toBe(
    false,
  )
})

// A host trail addresses the input sites, so a viewer showing another cell draws none, and a
// trajectory's own whole-run stream takes precedence over it.
test.each([`a supercell`, `a conventional cell`, `a trajectory stream`] as const)(
  `%s draws no host trail`,
  async (shown) => {
    mock_gpu()
    await init_moyo_for_tests()
    vi.stubEnv(`VITEST`, ``)
    const prim_fcc_cu = fcc_cu()
    const own_stream = make_position_stream([[[0, 0, 0]], [[1, 0, 0]]], [`Cu`])
    const props = $state<StructureProps>({
      structure: prim_fcc_cu,
      analyze_symmetry: true,
      cell_type: `original`,
      supercell_scaling: `1x1x1`,
      ...(shown === `a trajectory stream` ? { trajectory_position_stream: own_stream } : {}),
    })
    // Live analysis getters, so read sym_data through the mounted object each time
    let sym_data: () => unknown = () => null
    const tool = await mount_host_structure(props, (view_props) => {
      const analysis = mount_structure(view_props)
      sym_data = () => analysis.sym_data
      return analysis
    })
    const trail = shifted_trail(prim_fcc_cu)
    publish_overlay(tool, { transient: true, geometry: trail[2], trail })
    const drawn = () => scene_stub.props?.trajectory_position_stream ?? null
    if (shown === `a trajectory stream`) {
      expect(drawn()?.n_frames).toBe(own_stream.n_frames)
      expect(scene_stub.props?.trajectory_lines_emphasis).toBeUndefined()
      return
    }
    expect(drawn()?.n_frames).toBe(3)
    if (shown === `a supercell`) props.supercell_scaling = `2x1x1`
    else {
      await vi.waitFor(() => expect(sym_data()).not.toBeNull())
      props.cell_type = `conventional`
    }
    flushSync()
    expect(drawn()).toBeNull()
  },
)

test.each([`cancel`, `failure`, `replace input`] as const)(
  `a transient overlay clears on %s and leaves the viewer's own fields`,
  async (reset) => {
    const own_volume = live_volume(`own`, 1, `Own file`)
    const { state, tool } = await mount_live({
      volumetric_data: [own_volume],
      isosurface_settings: {
        ...DEFAULT_ISOSURFACE_SETTINGS,
        layers: [{ ...auto_volume_layer(own_volume), isovalue: 0.9 }],
      },
    })
    publish_overlay(tool, {
      transient: true,
      volumes: [live_volume(`density`, 1, `Live`), live_volume(`spin`, 1)],
    })
    expect(volume_labels(state.volumetric_data)).toStrictEqual([`Own file`, `Live`, `spin`])
    expect(tool.host_props.prediction).toBeNull()
    flushSync(() => {
      if (reset === `cancel`) tool.cancel()
      else if (reset === `failure`) tool.on_overlay(null)
      else state.structure = { ...structure }
    })
    expect(volume_labels(state.volumetric_data)).toStrictEqual([`Own file`])
    expect(state.isosurface_settings.layers).toStrictEqual([
      { ...auto_volume_layer(own_volume), isovalue: 0.9 },
    ])
  },
)

test.each(
  ([`clear`, `replace input`] as const).flatMap((reset) =>
    [true, false].map((visible) => [reset, visible] as const),
  ),
)(
  `host overlays restore atom colors on %s (visible=%s) and preserve adjusted surfaces`,
  async (reset, visible_at_reset) => {
    const original_color: AtomColorConfig = {
      mode: `element`,
      color_scale: `interpolateViridis`,
      scale_type: `categorical`,
    }
    const { state, tool: tool_props } = await mount_live<{
      atom_color_config: AtomColorConfig
    }>({ atom_color_config: { ...original_color } })
    const overlay = {
      site_properties: tool_props.structure.sites.map((_, idx) => ({
        charge: idx,
        magmom: -idx,
      })),
      volumes: [...volumetric_data],
      color_property: `charge`,
    }
    publish_overlay(tool_props, overlay)
    expect(state.atom_color_config).toMatchObject({ mode: `property`, property_key: `charge` })
    expect(state.isosurface_settings.layers).toHaveLength(1)
    flushSync(() => {
      state.isosurface_settings.layers[0].isovalue = 0.123
      state.atom_color_config = {
        ...state.atom_color_config,
        color_scale: `interpolateViridis`,
      }
    })
    publish_overlay(tool_props, { ...overlay, site_properties: [...overlay.site_properties] })
    expect(state.atom_color_config.color_scale).toBe(`interpolateViridis`)
    publish_overlay(tool_props, { ...overlay, color_property: `magmom` })
    expect(state.atom_color_config).toMatchObject({ mode: `property`, property_key: `magmom` })
    expect(state.isosurface_settings.layers[0].isovalue).toBe(0.123)
    // Reusing the array must still publish its changed contents and preserve appearance.
    overlay.volumes[0] = { ...overlay.volumes[0], label: `Updated prediction` }
    publish_overlay(tool_props, overlay)
    expect(state.volumetric_data[0].label).toBe(`Updated prediction`)
    expect(state.isosurface_settings.layers[0].isovalue).toBe(0.123)
    const published_volume = state.volumetric_data[0]
    const saved_layers = state.isosurface_settings.layers
    const predicted_colors = state.atom_color_config
    for (const visible of [false, true]) {
      flushSync(() => tool_props.set_overlay_visible(visible))
      expect(state.volumetric_data[0]).toBe(published_volume)
      expect(state.isosurface_settings.layers).toBe(saved_layers)
      expect(state.atom_color_config).toStrictEqual(
        visible ? predicted_colors : original_color,
      )
      if (!visible)
        flushSync(() => {
          original_color.color_scale = `interpolatePlasma`
          state.atom_color_config = { ...original_color }
        })
    }
    flushSync(() => tool_props.set_overlay_visible(visible_at_reset))
    flushSync(() => {
      if (reset === `clear`) tool_props.on_overlay(null)
      else state.structure = { ...state.structure }
    })
    expect(state.atom_color_config).toStrictEqual(original_color)
    // A later tool cleanup must not restore the saved configuration a second time.
    flush_set(state, { atom_color_config: { ...DEFAULT_ATOM_COLOR_CONFIG } })
    publish_overlay(tool_props, null)
    expect(state.atom_color_config).toStrictEqual(DEFAULT_ATOM_COLOR_CONFIG)
    expect(state.isosurface_settings.layers).toStrictEqual([])
  },
)

test.each([
  [`replace input`, false],
  [`replace tool`, false],
  [`unmount`, false],
  [`replace input`, true],
  [`replace tool`, true],
] as const)(
  `invalidates a mounted host run on %s with immediate restart=%s`,
  async (cause, restart) => {
    const state = $state<StructureProps>({
      structure: make_crystal(1, [{ element: `H`, abc: [0, 0, 0] }]),
      volumetric_data: [],
    })
    let structure_reads = 0
    const run = await mount_host_structure({
      get structure() {
        structure_reads++
        return state.structure
      },
      get volumetric_data() {
        return state.volumetric_data
      },
      set volumetric_data(value) {
        state.volumetric_data = value
      },
    })
    let next_run: StructureToolRun | undefined
    publish_overlay(run, { volumes: volumetric_data })
    if (cause === `unmount`) {
      const component = mounted.pop()
      if (!component) throw new Error(`Missing mounted viewer`)
      // Unmount with the input's deriveds dirty: teardown must not re-run them
      if (state.structure) state.structure = { ...state.structure }
      structure_reads = 0
      await unmount(component)
      expect(structure_reads).toBe(0)
    } else {
      flushSync(() => {
        if (cause === `replace tool`) structure_host_tool.component = () => ({})
        else if (state.structure) state.structure = { ...state.structure }
        // Run guards must reject same-turn stale completions before effects clean up.
        run.on_overlay({ volumes: volumetric_data })
        if (restart) {
          next_run = run.start_run({ model: `test`, version: `2`, units: {}, settings: {} })
        }
      })
    }
    expect([run.signal.aborted, run.structure.sites[0].xyz[0]]).toStrictEqual([true, 0])
    expect(state.volumetric_data).toStrictEqual([])
    publish_overlay(run, { volumes: volumetric_data })
    expect(state.volumetric_data).toStrictEqual([])
    if (next_run) {
      expect(next_run.signal.aborted).toBe(false)
      flushSync(() => next_run?.on_overlay({ volumes: volumetric_data }))
      expect(state.volumetric_data).toHaveLength(1)
    }
  },
)

test(`reruns preserve surface appearance by field ID and explicit reset restores defaults`, async () => {
  const { state, tool: first } = await mount_live({ active_pane: `export` })
  const fields = [
    { ...volumetric_data[0], id: `density`, label: `Density` },
    { ...volumetric_data[0], id: `potential`, label: `Potential` },
  ]
  publish_overlay(first, { volumes: fields })
  flushSync(() => {
    Object.assign(state.isosurface_settings.layers[0], {
      color: `#123456`,
      isovalue: 0.321,
      opacity: 0.4,
      color_volume_id: `potential`,
    })
  })
  const next = first.start_run({ model: `test`, version: `2`, units: {}, settings: {} })
  const reordered = fields.toReversed().map((field) => ({ ...field }))
  publish_overlay(next, { volumes: reordered })
  expect(first.signal.aborted).toBe(true)
  expect(state.isosurface_settings.layers[0]).toMatchObject({
    volume_id: `density`,
    color_volume_id: `potential`,
    color: `#123456`,
    isovalue: 0.321,
    opacity: 0.4,
  })
  flushSync(() => first.clear())
  expect(state.volumetric_data).toHaveLength(2)
  click_button(`Reset prediction surfaces`)
  expect(state.isosurface_settings?.layers).toStrictEqual([auto_volume_layer(reordered[0])])
  click_button(`Clear prediction`)
  publish_overlay(next, { volumes: reordered })
  expect(state.volumetric_data).toStrictEqual([])
  expect(next.signal.aborted).toBe(true)
})

test.each([`Original`, `Prediction`])(
  `removing %s volumes updates their owner across later tool callbacks`,
  async (removed_label) => {
    const base_volume = { ...volumetric_data[0], id: `original`, label: `Original` }
    const prediction_volume = { ...volumetric_data[0], label: `Prediction` }
    const { state, tool: tool_props } = await mount_live({ volumetric_data: [base_volume] })
    const overlay = { volumes: [prediction_volume] }
    publish_overlay(tool_props, overlay)
    await open_controls()
    const remove = doc_query<HTMLButtonElement>(
      `button[aria-label="Remove volume ${removed_label}"]`,
    )
    flushSync(() => remove.click())
    for (const charge of [1, 2])
      publish_overlay(tool_props, {
        ...overlay,
        site_properties: structure.sites.map(() => ({ charge })),
      })
    expect(
      document.querySelector(`button[aria-label="Remove volume ${removed_label}"]`),
    ).toBeNull()
    const retained_label = removed_label === `Original` ? `Prediction` : `Original`
    doc_query(`button[aria-label="Add surface for ${retained_label}"]`)
    expect(volume_labels(state.volumetric_data)).toStrictEqual([retained_label])
    if (removed_label === `Original`)
      expect(state.isosurface_settings.layers).toStrictEqual([
        expect.objectContaining({ volume_id: `density` }),
      ])
    else expect(state.isosurface_settings.layers).toStrictEqual([])
  },
)

test.each([false, true])(
  `same-geometry imports preserve prediction layers with existing base=%s`,
  async (with_base) => {
    const source = make_crystal(1, [{ element: `H`, abc: [0, 0, 0] }])
    const base_volume = { ...volumetric_data[0], id: `original`, label: `Original` }
    const { state, tool: tool_props } = await mount_live<{
      active_volume_id: string | undefined
    }>({
      structure: source,
      volumetric_data: with_base ? [base_volume] : [],
      active_volume_id: `0`,
    })
    const overlay = { volumes: [{ ...volumetric_data[0], label: `Prediction` }] }
    publish_overlay(tool_props, overlay)
    flushSync(() => (state.isosurface_settings.layers[0].isovalue = 0.321))
    drop_file(SAMPLE_CHGCAR_CONTENT, `added.CHGCAR`)
    await vi.waitFor(() =>
      expect(volume_labels(state.volumetric_data)).toContain(`added.CHGCAR`),
    )
    const label_of = (volume_id?: string) =>
      state.volumetric_data.find(({ id }) => id === volume_id)?.label
    expect(state.active_volume_id).toBe(`density`)
    state.active_volume_id = state.volumetric_data.find(
      ({ label }) => label === `added.CHGCAR`,
    )?.id
    publish_overlay(tool_props, { ...overlay, site_properties: [{ charge: 1 }] })
    expect(label_of(state.active_volume_id)).toBe(`added.CHGCAR`)
    const predicted_layer = state.isosurface_settings.layers.find(
      ({ isovalue }) => isovalue === 0.321,
    )
    expect(label_of(predicted_layer?.volume_id)).toBe(`Prediction`)
    // A selected prediction field should return to the imported volume on clear.
    flushSync(() => {
      tool_props.on_overlay({ ...overlay, volumes: [{ ...overlay.volumes[0] }] })
      state.active_volume_id = `density`
    })
    publish_overlay(tool_props, null)
    expect(volume_labels(state.volumetric_data)).toStrictEqual(
      with_base ? [`Original`, `added.CHGCAR`] : [`added.CHGCAR`],
    )
    expect(label_of(state.active_volume_id)).toBe(`added.CHGCAR`)
  },
)

test.each([false, true])(
  `host density respects each field's coordinate frame with finite volume removed=%s`,
  async (remove_finite) => {
    await init_moyo_for_tests()
    const crystal = fcc_cu([0.13, 0.27, 0.41])
    const body = () => document.body.textContent ?? ``
    const partial_note = `partially periodic prediction density is shown only in the input cell`
    const state = $state<StructureProps>({
      structure: crystal,
      cell_type: `original`,
      display_mode: `structure`,
      active_volume_id: `0`,
      slice_settings: { resolution: 2 },
      supercell_scaling: `1x1x1`,
    })
    vi.stubEnv(`VITEST`, ``)
    const tool_props = await mount_host_structure(bind_props({}, state))
    await vi.waitFor(() => expect(document.querySelector(`.cell-select`)).not.toBeNull())
    await open_controls()
    // the viewer's own main-thread analysis settles within this task's microtasks
    await new Promise((resolve) => setTimeout(resolve, 0))
    const overlay = {
      volumes: [{ ...volumetric_data[0], label: `Prediction`, periodic: true }],
    }
    publish_overlay(tool_props, overlay)
    flushSync(() => {
      state.cell_type = `conventional`
      state.supercell_scaling = `2x1x1`
    })
    expect(body()).toContain(`Prediction density is hidden in standardized cells`)
    expect(body()).not.toContain(`Reset supercell to 1×1×1`)
    // Host geometry follows only the input cell too.
    const geometry = { positions: crystal.sites.map(({ xyz }) => xyz) }
    publish_overlay(tool_props, { ...overlay, geometry })
    expect(body()).toContain(`Predicted geometry is hidden in standardized cells`)
    flushSync(() => tool_props.set_overlay_visible(false))
    expect(body()).not.toContain(`hidden in standardized cells`)
    flushSync(() => tool_props.set_overlay_visible(true))
    publish_overlay(tool_props, overlay)
    flushSync(() => (state.display_mode = `slice`))
    expect(body()).toContain(`No volumetric data available`)
    click_button(`Use original cell`)
    flushSync(() => (state.display_mode = `structure`))
    await settle_imports()
    doc_query(`button[aria-label="Add surface for Prediction"]`)
    publish_overlay(tool_props, {
      ...overlay,
      volumes: [{ ...overlay.volumes[0], periodic: false }],
    })
    flushSync(() => {
      state.supercell_scaling = `2x1x1`
      state.cell_type = `conventional`
    })
    expect(body()).toContain(`Reset supercell to 1×1×1`)
    click_button(`Use original cell`)
    expect(state.supercell_scaling).toBe(`2x1x1`)
    expect(body()).toContain(partial_note)
    doc_query(`button[aria-label="Add surface for Prediction"]`)
    publish_overlay(tool_props, {
      ...overlay,
      volumes: [
        { ...overlay.volumes[0], periodic: false },
        { ...overlay.volumes[0], label: `Periodic prediction`, id: `periodic-density` },
      ],
    })
    if (remove_finite) {
      flushSync(() =>
        doc_query<HTMLButtonElement>(`button[aria-label="Remove volume Prediction"]`).click(),
      )
    }
    flushSync(() => {
      state.active_volume_id = `periodic-density`
      state.display_mode = `slice`
    })
    expect(body().includes(partial_note)).toBe(!remove_finite)
    doc_query(`input[aria-label="Slice position on canvas"]`)
    if (!remove_finite) {
      click_button(`Reset supercell to 1×1×1`)
      expect(state.supercell_scaling).toBe(`1x1x1`)
      expect(body()).not.toContain(`partially periodic prediction density is shown only`)
    }
  },
)

const mount_volumetric = async (overrides: Partial<StructureProps>) => {
  const props = $state<StructureProps>({ structure, volumetric_data, ...overrides })
  await mount_settled(props)
  return props
}

// Stub the Fullscreen API on the mounted viewer's fullscreen root (the row around the viewer
// and its docked sidebars); `set_fullscreen_element` plays the browser entering/leaving
const stub_fullscreen_api = () => {
  mock_fullscreen()
  const request_fullscreen = vi.fn().mockResolvedValue(undefined)
  const exit_fullscreen = vi.fn().mockResolvedValue(undefined)
  const wrapper = doc_query(`.structure`)
  const root = doc_query(`.structure-fullscreen-root`)
  root.requestFullscreen = request_fullscreen
  document.exitFullscreen = exit_fullscreen
  const set_fullscreen_element = async (value: Element | null) => {
    Object.defineProperty(document, `fullscreenElement`, { value, configurable: true })
    await fire(document, new Event(`fullscreenchange`))
  }
  return { wrapper, root, request_fullscreen, exit_fullscreen, set_fullscreen_element }
}

// A legend remap (VASP 4 placeholder H -> Fe) is what the info pane describes and the text
// exports write: both read the unmapped input, so POSCAR still said H at a 56x lower density
test(`element remapping reaches the info pane's formula and density and the text exports`, async () => {
  const poscar_reason = vi.spyOn(export_funcs.STRUCT_TEXT_FORMATS.poscar, `unavailable_reason`)
  const crystal = make_crystal(3, [{ element: `H`, abc: [0, 0, 0] }])
  const state = $state<StructureProps>({ structure: crystal, active_pane: `info` })
  await mount_settled(state)
  const density = () =>
    Number(
      /(?<density>[\d.]+) g\/cm³/.exec(
        document.querySelector(`.structure-info`)?.textContent ?? ``,
      )?.groups?.density,
    )
  const h_density = density()
  doc_query(`.element-legend label`).dispatchEvent(
    new MouseEvent(`contextmenu`, { bubbles: true }),
  )
  await tick()
  const search = doc_query<HTMLInputElement>(`.remap-search`)
  set_input(search, `Fe`)
  search.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }))
  await tick()
  expect(document.querySelector(`.structure-info`)?.textContent).toContain(`Fe`)
  // the ratio of the atomic masses (Fe 55.845, H 1.008) at 3 significant digits of density
  expect(density() / h_density).toBeCloseTo(55.845 / 1.008, 0)
  state.active_pane = `export`
  await tick()
  const exported = poscar_reason.mock.lastCall?.[0]
  expect(exported?.sites.map(({ species }) => species[0].element)).toStrictEqual([`Fe`])
})

// Any CSS color takes the opacity, multiplied into its own alpha: `white` + an alpha byte was
// invalid CSS (the viewer went transparent) and add_alpha replaced a color's own alpha
test.each([
  [`#ff0000`, 0.1, 0.1],
  [`white`, 0.5, 0.5],
  [`rgba(0, 0, 255, 0.5)`, 0.5, 0.25],
  [`#0f0`, 1, 1],
  // a color only the browser resolves keeps its var() and mixes in the opacity
  [`var(--brand)`, 0.4, `color-mix(in srgb, var(--brand) 40%, transparent)`],
])(`background_color %s at opacity %f gives %s`, (color, opacity, expected) => {
  mount_structure({ background_color: color, background_opacity: opacity })
  const css = doc_query(`.structure`).style.getPropertyValue(`--scene-bg`)
  if (typeof expected === `string`) expect(css).toBe(expected)
  else {
    const parsed = rgb(css)
    expect(parsed.displayable()).toBe(true)
    expect(parsed.opacity).toBeCloseTo(expected, 12)
  }
})

test(`each viewer keeps its own color_scheme and picked colors, page colors untouched`, async () => {
  const page_colors = { ...colors.element }
  const oxide = make_crystal(4, [{ element: `O`, abc: [0, 0, 0] }])
  for (const color_scheme of [`Jmol`, `Vesta`] as const) {
    mount_structure({ structure: oxide, color_scheme })
  }
  const swatches = () =>
    [...document.querySelectorAll<HTMLElement>(`.element-legend label`)].map(
      (label) => label.style.backgroundColor,
    )
  await vi.waitFor(() =>
    expect(swatches()).toStrictEqual([
      ELEMENT_COLOR_SCHEMES.Jmol.O,
      ELEMENT_COLOR_SCHEMES.Vesta.O,
    ]),
  )
  const picker = doc_query<HTMLInputElement>(`.element-legend input[type="color"]`)
  set_input(picker, `#123456`)
  await vi.waitFor(() =>
    expect(swatches()).toStrictEqual([`#123456`, ELEMENT_COLOR_SCHEMES.Vesta.O]),
  )
  expect(() =>
    mount_structure({ structure: oxide, color_scheme: `vesta` as ColorSchemeName }),
  ).toThrow(`Unknown color_scheme 'vesta', expected one of Vesta, Jmol`)
  expect(colors.element).toStrictEqual(page_colors)
})

// a $state input's sites are proxies, which reading again to post to the analysis worker
// blocked the first press on a 47k-atom cell; the session's plain copy goes instead
test(`analyzes the symmetry of a plain copy of a $state structure`, async () => {
  vi.stubEnv(`VITEST`, ``)
  const analyze = vi
    .spyOn(symmetry, `analyze_structure_symmetry`)
    .mockReturnValue(new Promise(() => {}))
  const state = $state({ structure: structuredClone(structure) })
  mount_structure({ structure: state.structure, analyze_symmetry: true })
  await vi.waitFor(() => expect(analyze).toHaveBeenCalledOnce())
  const [analyzed] = analyze.mock.calls[0]
  expect(() => structuredClone(analyzed)).not.toThrow()
  expect(analyzed.sites.map(({ xyz }) => xyz)).toStrictEqual(
    structure.sites.map(({ xyz }) => xyz),
  )
})

test(`shows a dismissible symmetry warning when analysis fails`, async () => {
  vi.stubEnv(`VITEST`, ``)
  vi.spyOn(symmetry, `analyze_structure_symmetry`).mockRejectedValueOnce(
    new Error(`WASM unavailable`),
  )
  vi.spyOn(console, `error`).mockImplementation(() => undefined)
  mount_structure({ structure, analyze_symmetry: true })
  await vi.waitFor(() =>
    expect(document.querySelector(`.symmetry-error`)).toBeInstanceOf(HTMLElement),
  )
  // stacked top-center with the other notices, clear of the bottom-right atom legend
  const warning = doc_query(`.viewer-notices .symmetry-error`)
  expect(warning.textContent).toContain(`Symmetry analysis failed: WASM unavailable`)
  expect(warning.closest(`[role]`)?.getAttribute(`role`)).toBe(`status`)
  await fire(doc_query(`.symmetry-error button`))
  expect(document.querySelector(`.symmetry-error`)).toBeNull()
})

test.each([`disabled`, `molecule`, `empty`, `vacant`, `unmounted`] as const)(
  `ignores a pending symmetry failure after becoming %s`,
  async (transition) => {
    vi.stubEnv(`VITEST`, ``)
    const pending = Promise.withResolvers<never>()
    const analyze = vi
      .spyOn(symmetry, `analyze_structure_symmetry`)
      .mockReturnValue(pending.promise)
    const error = vi.spyOn(console, `error`).mockImplementation(() => {})
    const props = $state<StructureProps>({ structure, analyze_symmetry: true })
    const analysis = mount_structure(props)
    await vi.waitFor(() => expect(analyze).toHaveBeenCalled())
    if (transition === `disabled`) props.analyze_symmetry = false
    else if (transition === `molecule`) props.structure = { sites: structure.sites }
    else if (transition === `empty`) props.structure = undefined
    else if (transition === `vacant`) props.structure = { ...structure, sites: [] }
    else for (const component of mounted.splice(0)) await unmount(component)
    flushSync()
    pending.reject(new Error(`stale symmetry result`))
    await tick()
    await tick()
    expect(error).not.toHaveBeenCalled()
    expect(analyze).toHaveBeenCalledOnce()
    expect(analysis.sym_data).toBeNull()
    expect(document.querySelector(`.symmetry-error`)).toBeNull()
  },
)

// Symmetry analysis (moyo's ~0.75 MB WASM) starts once the viewer is used (the pointer moves
// over it, a press, focus) or something shows its result: a pane or menu with
// symmetry-dependent options, a non-original cell or Wyckoff coloring. Not when content merely
// scrolls under a resting cursor. A demand sticks: closing the pane or going back to the
// original cell keeps the data
const wyckoff_colors: AtomColorConfig = { ...DEFAULT_ATOM_COLOR_CONFIG, mode: `wyckoff` }
const cell_menu = `.cell-select .toggle-btn`
const pointer = (type: string, movement = 0) =>
  new MouseEvent(type, { bubbles: true, movementX: movement })
// what happens to the viewer: clicks on the button a selector (leading dot) names, else events
const hover = pointer(`pointermove`, 4)
const triggers: Record<string, (string | Event)[]> = {
  none: [],
  scrolled_under_cursor: [pointer(`pointerenter`), pointer(`pointermove`)],
  hover: [hover],
  press: [pointer(`pointerdown`)],
  focus: [new Event(`focusin`, { bubbles: true })],
  cell_menu: [cell_menu],
  color_menu: [`.mode-toggle`],
}
test.each<[string, Partial<StructureProps>, keyof typeof triggers, boolean]>([
  [`disabled, even with the cell menu open`, { analyze_symmetry: false }, `cell_menu`, false],
  [`on demand, untouched`, {}, `none`, false],
  [`on demand, not under a resting cursor`, {}, `scrolled_under_cursor`, false],
  [`on demand, not for the flight planner`, { active_pane: `flight` }, `none`, false],
  [`on demand, on hover`, { onpointermove: vi.fn() }, `hover`, true],
  [`on demand, on press`, { onpointerdown: vi.fn() }, `press`, true],
  [`on demand, on focus`, { onfocusin: vi.fn() }, `focus`, true],
  [`on demand, for the cell menu`, {}, `cell_menu`, true],
  [`on demand, for the atom coloring menu`, {}, `color_menu`, true],
  [`on demand, for a conventional cell`, { cell_type: `conventional` }, `none`, true],
  [`on demand, for Wyckoff coloring`, { atom_color_config: wyckoff_colors }, `none`, true],
  [`on demand, for an open pane`, { active_pane: `info` }, `none`, true],
  [`on demand, for a pinned pane`, { pinned_panes: new SvelteSet([`export`]) }, `none`, true],
])(`symmetry analysis %s`, async (_label, props, trigger, expected) => {
  vi.stubEnv(`VITEST`, ``)
  // never lands: only whether (and how often) analysis starts matters here
  const analyze_spy = vi
    .spyOn(symmetry, `analyze_structure_symmetry`)
    .mockReturnValue(Promise.withResolvers<never>().promise)
  const state = $state<StructureProps>({ structure, ...props })
  mount_structure(state)
  flushSync()
  const act = async () => {
    for (const step of triggers[trigger]) {
      if (typeof step === `string`) await fire(doc_query(step))
      else await fire(doc_query(`.structure`), step)
    }
    await tick()
  }
  await act()
  expect(analyze_spy).toHaveBeenCalledTimes(expected ? 1 : 0)
  // the viewer's own handlers compose with the host's instead of replacing them
  const host_handler = props.onpointermove ?? props.onpointerdown ?? props.onfocusin
  if (host_handler) expect(host_handler).toHaveBeenCalledOnce()
  // opening the cell menu starts the analysis unless disabled or under way (a prefetch is
  // not restarted), and while it runs the menu says Prim/Conv are coming, not unavailable
  if (!document.querySelector(`.cell-type-btn`)) await fire(doc_query(cell_menu))
  const enabled = props.analyze_symmetry !== false
  expect(doc_query(`.cell-type-btn:nth-child(2)`).getAttribute(`aria-label`)).toContain(
    enabled ? `analyzing symmetry…` : `requires symmetry data`,
  )
  expect(analyze_spy).toHaveBeenCalledTimes(enabled ? 1 : 0)
  if (!enabled) return
  // the demand outlives what raised it: dropping and re-raising the need neither clears the
  // data (which would re-analyze on the way back) nor analyzes again
  Object.assign(state, {
    active_pane: null,
    cell_type: `original`,
    atom_color_config: { ...DEFAULT_ATOM_COLOR_CONFIG },
  })
  flushSync()
  Object.assign(state, props)
  await act()
  expect(analyze_spy).toHaveBeenCalledTimes(1)
  expect(document.querySelector(`.symmetry-error`)).toBeNull()
})

// e.g. a blocked or offline CDN: hovering must not warn about an analysis nobody asked to see
test(`a failed symmetry prefetch stays quiet until something shows the result`, async () => {
  vi.stubEnv(`VITEST`, ``)
  const analyze_spy = vi
    .spyOn(symmetry, `analyze_structure_symmetry`)
    .mockRejectedValue(new Error(`Failed to fetch`))
  const error_spy = vi.spyOn(console, `error`).mockImplementation(() => undefined)
  const props = $state<StructureProps>({ structure })
  mount_structure(props)
  flushSync()
  const rejection_lands = () => new Promise((resolve) => setTimeout(resolve, 0))
  // twice: a failed prefetch is not repeated on every further move
  for (const _ of [1, 2]) {
    await fire(doc_query(`.structure`), hover)
    await rejection_lands()
  }
  expect(analyze_spy).toHaveBeenCalledTimes(1)
  // the latch is per structure: a replacement is prefetched again, and fails quietly too
  flush_set(props, { structure: structuredClone(structure) })
  await rejection_lands()
  await fire(doc_query(`.structure`), hover)
  expect(analyze_spy).toHaveBeenCalledTimes(2)
  expect(document.querySelector(`.symmetry-error`)).toBeNull()
  expect(error_spy).not.toHaveBeenCalled()
  // the cell menu needs the result: analyze again, and say so when that fails too
  await fire(doc_query(cell_menu))
  await vi.waitFor(() =>
    expect(doc_query(`.symmetry-error`).textContent).toContain(`Failed to fetch`),
  )
  expect(analyze_spy).toHaveBeenCalledTimes(3)
  expect(doc_query(`.cell-type-btn:nth-child(2)`).getAttribute(`aria-label`)).toContain(
    `requires symmetry data`,
  )
})

// the quiet-failure latch outlived a retry that landed: closing the pane dropped its result
test(`a symmetry retry after a quiet failure outlives the pane that asked for it`, async () => {
  vi.stubEnv(`VITEST`, ``)
  await init_moyo_for_tests()
  const analyze_spy = vi
    .spyOn(symmetry, `analyze_structure_symmetry`)
    .mockRejectedValueOnce(new Error(`Failed to fetch`))
  const props = $state<StructureProps>({ structure: fcc_cu() })
  const analysis = mount_structure(props)
  flushSync()
  await fire(doc_query(`.structure`), hover)
  await new Promise((resolve) => setTimeout(resolve, 0)) // the prefetch fails quietly
  props.active_pane = `info`
  await vi.waitFor(() => expect(analysis.sym_data).not.toBeNull())
  flush_set(props, { active_pane: null })
  expect(analysis.sym_data).not.toBeNull()
  expect(analyze_spy).toHaveBeenCalledTimes(2)
})

const slice_heights = () => scene_stub.props?.slice_polygon?.map((corner: Vec3) => corner[2])
const [local] = volumetric_data
const remote_grid = { ...local, id: `remote` }
const remote = remote_volume(remote_grid)
const mixed_volumes = { volumetric_data: [remote, local], active_volume_id: remote.id }

test.each([`slice`, `split`] as const)(
  `remote-only data without a slice provider cannot enter %s mode`,
  async (display_mode) => {
    mock_gpu()
    const props = await mount_volumetric({
      show_controls: `always`,
      display_mode,
      volumetric_data: [remote],
      active_volume_id: remote.id,
    })
    expect(props.display_mode).toBe(`structure`)
    await fire(doc_query(`button.structure-controls-toggle`))
    expect(document.querySelector(`select[aria-label="Slice plane mode"]`)).toBeNull()
    expect(props.active_volume_id).toBe(remote.id)
  },
)

test(`a slice-only host keeps the preview but hides stale image exports and unsupported surfaces`, async () => {
  mock_gpu()
  const pending = Promise.withResolvers<Float32Array>()
  const slice = vi.fn<compute.SliceProvider>(async (request) =>
    compute.sample_remote_slice(remote_grid, request),
  )
  const props = await mount_volumetric({
    volumetric_data: [remote],
    volume_provider: { slice },
    display_mode: `split`,
    show_controls: `always`,
    slice_settings: { resolution: 4, position: 0.25 },
  })
  const canvas = await vi.waitFor(() => doc_query(`.viewport-stage.split canvas[width="4"]`))
  await open_controls()
  expect(document.querySelector(`button[aria-label^="Add surface for"]`)).toBeNull()
  await fire(doc_query(`button.structure-export-toggle`))
  const png = () => document.querySelector(`[aria-label="Download PNG"]`)
  expect(png()).not.toBeNull()
  slice.mockReturnValueOnce(pending.promise)
  props.slice_settings = { resolution: 6, position: 0.75 }
  await tick()
  expect(canvas.isConnected).toBe(true)
  expect(png()).toBeNull()
  expect(doc_query<HTMLButtonElement>(`[aria-label="Download XYZ"]`).disabled).toBe(false)
  pending.resolve(new Float32Array(36))
  await vi.waitFor(() => expect(png()).not.toBeNull())
  expect(canvas.getAttribute(`width`)).toBe(`6`)
})

test(`split mode marks the requested remote plane and keeps local selection independent`, async () => {
  mock_gpu()
  const slice = vi.fn<compute.SliceProvider>(async (request) =>
    compute.sample_remote_slice(remote_grid, request),
  )
  const volume_provider = { geometry: vi.fn(), scalars: vi.fn(), slice }
  const props = await mount_volumetric({
    ...mixed_volumes,
    volume_provider,
    show_controls: `always`,
    slice_settings: { resolution: 4, position: 0.25 },
  })
  await select_structure_layout(`3D + 2D cross-section`)
  const slice_canvas = `canvas[aria-label="Volumetric scalar-field slice"]`
  await vi.waitFor(() => doc_query(`.viewport-stage.split ${slice_canvas}[width="4"]`))
  expect(scene_stub.props).toMatchObject({ volume_provider })
  expect(slice_heights()).toStrictEqual([0.25, 0.25, 0.25, 0.25])
  await open_controls()
  const picker = doc_query<HTMLSelectElement>(`select[aria-label="Slice volume"]`)
  expect([...picker.options].map((option) => option.value)).toStrictEqual([
    remote.id,
    local.id,
  ])
  expect(picker.value).toBe(remote.id)
  props.active_volume_id = local.id
  await tick()
  expect(picker.value).toBe(local.id)
  expect(slice).toHaveBeenCalledExactlyOnceWith({
    volume_id: remote.id,
    resolution: [4, 4],
    plane: { point: [0, 0, 0.25], normal: [0, 0, 1] },
    signal: expect.any(AbortSignal),
  })
})

test(`switches a volumetric structure between shared 3D and slice views`, async () => {
  const props = await mount_volumetric({
    show_controls: `always`,
    display_mode: `structure`,
    slice_settings: { plane_mode: `hkl`, resolution: 2 },
  })
  expect(document.querySelector(`[data-testid="volume-slice"]`)).toBeNull()
  await select_structure_layout(`2D cross-section`)
  expect(props.display_mode).toBe(`slice`)
  // the viewer's export covers the slice, which shows no export button of its own, and
  // names its files after the sliced volume
  expect(doc_query(`[data-testid="volume-slice"]`).querySelector(`.export-toggle`)).toBeNull()
  const export_toggle = doc_query(`button.structure-export-toggle`)
  await fire(export_toggle)
  const name_input = `input[title^="Base file name"]`
  expect(doc_query<HTMLInputElement>(name_input).value).toBe(`charge-density-slice`)
  await fire(export_toggle)
  expect(document.querySelector(`button[title="Measure / Edit"]`)).toBeNull()
  set_aria_input(`Slice position on canvas`, `0.75`)
  await tick()
  expect(props.slice_settings?.position).toBe(0.75)
  await open_controls()
  expect(document.querySelector(`.controls-pane`)).toBeInstanceOf(HTMLElement)
  const plane_select = doc_query<HTMLSelectElement>(`select[aria-label="Slice plane mode"]`)
  expect(plane_select.value).toBe(`hkl`)
  set_aria_input(`Slice resolution`, `3`)
  await tick()
  expect(props.slice_settings).toStrictEqual(
    expect.objectContaining({ plane_mode: `hkl`, resolution: 3 }),
  )
  // one bound pins only itself, the other staying auto (not the volume's data range)
  for (const [label, value, value_range] of [
    [`minimum`, `1`, [1, null]],
    [`maximum`, `5`, [1, 5]],
    [`minimum`, ``, [null, 5]],
    [`maximum`, ``, undefined],
  ] as const) {
    set_aria_input(`Slice color ${label}`, value)
    await tick()
    expect(props.slice_settings?.color_scale).toStrictEqual({
      scheme: `interpolateRdBu`,
      value_range,
    })
  }
})

test(`split layout shows 3D beside the slice and marks the slice plane in 3D`, async () => {
  mock_gpu()
  const props = await mount_volumetric({
    show_controls: `always`,
    display_mode: `structure`,
    slice_settings: { plane_mode: `hkl`, miller_indices: [0, 0, 1], position: 0.3 },
  })
  expect(scene_stub.props?.slice_polygon).toStrictEqual([])
  await select_structure_layout(`3D + 2D cross-section`)
  expect(props.display_mode).toBe(`split`)
  // the cross-section sits in the 3D stage and 3D chrome stays available
  const slice_view = doc_query(`.viewport-stage.split [data-testid="volume-slice"]`)
  doc_query(`button[aria-label="Measure / Edit"]`)
  // (001) at 30% of the unit cell's height: the square z = 0.3
  expect(slice_heights()).toStrictEqual(Array(4).fill(expect.closeTo(0.3, 12)))
  // both volume panes in the controls, plus the plane toggle that hides it from the scene
  await open_controls()
  doc_query(`select[aria-label="Slice plane mode"]`)
  expect(doc_query(`.controls-pane`).textContent).toContain(`isosurface + cross-section`)
  const plane_toggle = `input[aria-label="Show slice plane in 3D"]`
  flushSync(() => doc_query<HTMLInputElement>(plane_toggle).click())
  expect(props.slice_settings?.show_plane).toBe(false)
  expect(scene_stub.props?.slice_polygon).toStrictEqual([])
  await select_structure_layout(`2D cross-section`)
  expect(document.querySelector(plane_toggle)).toBeNull()
  // the cross-section stays mounted when the 3D half goes, and the scene when it comes back
  expect(doc_query(`[data-testid="volume-slice"]`)).toBe(slice_view)
  const stage = doc_query(`.viewport-stage`)
  await select_structure_layout(`3D + 2D cross-section`)
  expect(doc_query(`[data-testid="volume-slice"]`)).toBe(slice_view)
  expect(doc_query(`.viewport-stage`)).toBe(stage)
})

// volume-only data has no sites to show, and a stale volume ID falls back to the first one
test.each([
  [`volume-only data with no atomic sites`, { structure: { ...structure, sites: [] } }],
  [`a missing selected volume ID with controls closed`, { active_volume_id: `9` }],
  [`a remote selection without a provider and controls closed`, mixed_volumes],
])(`renders slice mode for %s`, async (_label, overrides) => {
  const props = await mount_volumetric({
    display_mode: `slice`,
    slice_settings: { plane_mode: `hkl`, resolution: 2 },
    ...overrides,
  })
  if (`active_volume_id` in overrides) expect(props.active_volume_id).toBe(`density`)
  expect(document.querySelector(`[data-testid="volume-slice"]`)).toBeInstanceOf(HTMLElement)
  expect(document.body.textContent).not.toContain(`No sites found in structure`)
})

test(`keeps a 3D escape when volumes clear with the view control hidden`, async () => {
  const props = await mount_volumetric({
    display_mode: `slice`,
    slice_settings: { resolution: 2 },
    show_controls: { mode: `always`, hidden: [`view-mode`] },
  })
  props.volumetric_data = []
  await tick()
  await select_structure_layout(`3D single view`)
  expect(props.display_mode).toBe(`structure`)
  expect(document.querySelector(`[data-testid="volume-slice"]`)).toBeNull()
})

test.each([
  [undefined, 1],
  [true, 1],
  [false, 0],
])(`show_legend=%s draws %i atom legends`, async (show_legend, n_legends) => {
  await mount_settled({ structure, show_legend })
  expect(document.querySelectorAll(`.atom-legend`)).toHaveLength(n_legends)
})

test(`reveals atom color mode toggle while viewer is hovered or focused`, async () => {
  await mount_settled({ structure })
  const viewer = doc_query(`.structure`)
  const mode_toggle = doc_query<HTMLButtonElement>(`.atom-legend .mode-toggle`)
  const expect_shown = (shown: boolean) =>
    expect([getComputedStyle(mode_toggle).opacity, mode_toggle.tabIndex]).toStrictEqual(
      shown ? [`1`, 0] : [`0`, -1],
    )
  expect_shown(false)
  viewer.focus()
  await tick()
  expect_shown(true)
  mode_toggle.focus()
  await tick()
  expect(document.activeElement).toBe(mode_toggle)
  expect_shown(true)
  mode_toggle.blur()
  await tick()
  expect_shown(false)
  // second hover cycle: the unbound $bindable hovered prop must keep driving the toggle
  for (const _cycle of [1, 2]) {
    await fire(viewer, new PointerEvent(`pointerenter`))
    expect_shown(true)
    await fire(viewer, new PointerEvent(`pointerleave`))
    expect_shown(false)
  }
})

test(`window keydown shortcuts are scoped to the hovered viewer`, async () => {
  vi.useFakeTimers({ toFake: [`setTimeout`, `clearTimeout`] })
  const state = $state({ active_pane: null as StructurePane | null })
  await mount_settled(bind_props({ structure }, state))
  await assertHoverScopedShortcut({
    viewer: doc_query(`.structure`),
    trigger: () => press_window_key({ key: `i` }),
    read_state: () => state.active_pane === `info`,
  })
  await fire(doc_query(`.structure`), keydown(`i`))
  expect(state.active_pane).toBe(`info`)
  expect(doc_query(`.structure-info-toggle`).style.boxShadow).toContain(`1px`)
  vi.advanceTimersByTime(400)
  // the open pane's own Escape layer closes it (Structure has no pane binding of its own)
  expect(doc_query(`.structure-info-pane`).classList).toContain(`viewer-pane-open`)
  await fire(doc_query(`.structure`), keydown(`Escape`))
  expect(state.active_pane).toBeNull()
  expect(doc_query(`.structure-info-toggle`).style.boxShadow).toBe(``)
})

// hiding the info pane's control also drops its `i` shortcut, and no formats the export pane
test(`show_controls hidden info-pane disables the i shortcut`, async () => {
  const state = $state({ active_pane: null as StructurePane | null })
  const props = { structure, show_controls: { hidden: [`info-pane` as const] } }
  await mount_settled(bind_props(props, state))
  await fire(doc_query(`.structure`), keydown(`i`))
  expect(state.active_pane).toBeNull()
  expect(document.querySelector(`.structure-info-toggle`)).toBeNull()
  await mount_settled({ structure, export_formats: [] })
  expect(document.querySelectorAll(`.structure-export-toggle`)).toHaveLength(1)
})

// Each layer key flips its layer off then back on, restoring the mode it had (polyhedra's
// default `crystals`, a chosen `crystals` for bonds) when it covers the structure, else
// `always` (polyhedra on a molecule)
const { lattice: _cell, ...lattice_free } = structure
// oxfmt-ignore
test.each([
  [`a`, `show_atoms`, structure, {}, [true, false, true]],
  [`A`, `show_image_atoms`, structure, {}, [true, false, true]],
  [`b`, `show_bonds`, structure, {}, [`always`, `never`, `always`]],
  [`b`, `show_bonds`, structure, { show_bonds: `crystals` }, [`crystals`, `never`, `crystals`]],
  [`p`, `show_polyhedra`, structure, {}, [`crystals`, `never`, `crystals`]],
  [`p`, `show_polyhedra`, lattice_free, {}, [`crystals`, `always`, `never`]],
] as const)(`key %s toggles %s`, async (key, layer, target, initial, expected) => {
  const scene_props = { ...DEFAULTS.structure, ...initial }
  const state = $state({ scene_props, show_image_atoms: true })
  await mount_settled(bind_props({ structure: target }, state))
  const read = () =>
    layer === `show_image_atoms` ? state.show_image_atoms : state.scene_props[layer]
  const values: unknown[] = [read()]
  for (const _press of [1, 2]) {
    await fire(doc_query(`.structure`), keydown(key, { shiftKey: key === `A` }))
    values.push(read())
  }
  expect(values).toStrictEqual(expected)
})

// Edit modes keep B/P off (they would hide what is being edited), and Shift+B/P toggle
// nothing in any mode
test.each([`edit-atoms`, `edit-bonds`, `distance`] as const)(
  `layer keys in %s mode`,
  async (measure_mode) => {
    const state = $state({ scene_props: { ...DEFAULTS.structure }, measure_mode })
    await mount_settled(bind_props({ structure }, state))
    for (const [key, shiftKey] of [
      [`b`, true],
      [`p`, true],
      [`b`, false],
      [`p`, false],
    ] as const)
      await fire(doc_query(`.structure`), keydown(key, { shiftKey }))
    const { show_bonds, show_polyhedra } = state.scene_props
    expect([state.measure_mode, show_bonds, show_polyhedra]).toStrictEqual(
      measure_mode === `distance`
        ? [measure_mode, `never`, `never`]
        : [measure_mode, `always`, `crystals`],
    )
  },
)

test(`hover keydown path bails in edit modes so destructive keys need focus`, async () => {
  const state = {
    active_pane: null as StructurePane | null,
    measure_mode: `edit-atoms` as MeasureMode,
  }
  await mount_settled(bind_props({ structure }, state))
  expect(state.measure_mode, `edit-atoms should stick for a plain structure`).toBe(
    `edit-atoms`,
  )
  expect_shortcuts_in_pane(document, `.structure-info-pane`, [
    `viewer`,
    `structure`,
    `camera`,
    `structure-edit-atoms`,
  ])
  await fire(doc_query(`.structure`), new PointerEvent(`pointerenter`))
  // hovered (not focused) + edit mode → window forwarder ignores the key
  press_window_key({ key: `i` })
  expect(state.active_pane, `hover path ignored in edit mode`).toBeNull()
})

test.each([
  [`a`, true, `Escape`],
  [`a`, false, `Escape`],
  [`e`, true, `Escape`],
  [`e`, false, `Escape`],
  [`e`, true, `Enter`],
] as const)(
  `edit-atoms %s opens a field (from input: %s); %s closes quietly`,
  async (key, from_input, dismiss_key) => {
    vi.useFakeTimers({ toFake: [`setTimeout`, `clearTimeout`] })
    const state = $state<{
      structure: AnyStructure
      measure_mode: MeasureMode
      selected_sites: number[]
    }>({ structure, measure_mode: `edit-atoms`, selected_sites: [] })
    await mount_settled(state)
    state.selected_sites = [0]
    const viewer = doc_query(`.structure`)
    await fire(viewer, keydown(key, { isComposing: true }))
    expect(document.querySelector(`.add-atom-input`)).toBeNull()
    await fire(viewer, keydown(key, { cancelable: true }))
    const toggle = doc_query(`.measure-mode-dropdown > button`)
    expect(toggle.style.boxShadow).toContain(`1px`)
    // Let the opening flash expire so it cannot hide a new flash on Escape.
    vi.advanceTimersByTime(400)
    const input = doc_query<HTMLInputElement>(`.add-atom-input input`)
    input.value = `H`
    await fire(input, new Event(`input`, { bubbles: true }))
    const dismiss_target = from_input ? input : viewer
    for (const is_composing of [true, false]) {
      const ignored = keydown(dismiss_key, { isComposing: is_composing, cancelable: true })
      if (!is_composing) ignored.preventDefault()
      await fire(dismiss_target, ignored)
      expect(document.querySelector(`.add-atom-input input`)).toBe(input)
      expect(state.selected_sites).toStrictEqual([0])
      expect(state.structure.sites[0].species).toStrictEqual(structure.sites[0].species)
    }
    // Other editable fields own Escape, even while atom placement is active.
    const other_input = document.createElement(`input`)
    viewer.append(other_input)
    other_input.focus()
    const escape = keydown(`Escape`, { cancelable: true })
    await fire(other_input, escape)
    expect(escape.defaultPrevented).toBe(false)
    expect(document.querySelector(`.add-atom-input input`)).toBe(input)
    expect(state.selected_sites).toStrictEqual([0])
    other_input.remove()
    const dismiss = keydown(dismiss_key, { cancelable: true })
    await fire(dismiss_target, dismiss)
    expect(dismiss.defaultPrevented).toBe(key === `a` || !from_input)
    expect(document.querySelector(`.add-atom-input`)).toBeNull()
    expect(toggle.style.boxShadow).toBe(``)
    expect(state.selected_sites).toStrictEqual([0])
    expect(state.structure.sites[0].species[0].element).toBe(
      dismiss_key === `Enter` ? `H` : structure.sites[0].species[0].element,
    )
    // Selection clears before edit mode exits.
    for (const mode of [`edit-atoms`, `distance`]) {
      await fire(viewer, keydown(`Escape`, { cancelable: true }))
      expect(state.selected_sites).toStrictEqual([])
      expect(state.measure_mode).toBe(mode)
      expect(toggle.style.boxShadow).toBe(``)
    }
  },
)

test.each([0.75, 0.01])(
  `copies the ordering report for occupancy %s through undo and redo`,
  async (occu) => {
    const input = make_crystal(4, [{ element: `Cu`, abc: [0, 0, 0], occu }])
    await mount_settled({
      structure: input,
      active_pane: `controls`,
      measure_mode: `edit-atoms`,
    })
    const copy = `button[aria-label="Copy ordering report"]`
    expect(document.querySelector(copy)).toBeNull()
    const scaling = `2x1x2`
    const seed = 7
    set_aria_input(`Ordering supercell`, scaling)
    set_aria_input(`Ordering seed`, String(seed))
    await fire(doc_query(`[data-key="order_disorder"] button`))
    expect(document.querySelector(`[data-key="order_disorder"] button`)).toBeNull()
    const clipboard = vi.spyOn(navigator.clipboard, `writeText`).mockResolvedValue()
    await fire(doc_query(copy))
    const { report } = order_disordered_structure(input, scaling, seed)
    const [[text]] = clipboard.mock.calls
    expect(JSON.parse(text)).toStrictEqual({ seed, scaling, ...report })
    await press(`z`)
    expect(document.querySelector(copy)).toBeNull()
    await press(`z`, { ctrlKey: true, shiftKey: true })
    await fire(doc_query(copy))
    expect(clipboard.mock.calls).toStrictEqual([[text], [text]])
  },
)

test.each([`supplied`, `added`, `deleted`, `boundary-split`])(
  `ordering remaps %s bonds through undo and redo`,
  async (mode) => {
    mock_gpu()
    const split = mode === `boundary-split`
    const input = make_crystal(4, [
      { element: `Cu`, abc: [0, 0, 0], occu: 0.01 },
      { element: `O`, abc: [split ? 1 - 1e-9 : 1.5, 0, 0], occu: split ? 0.99 : 1 },
      [`N`, [0.75, 0, 0]],
    ])
    const bond = (site_idx_1: number, site_idx_2: number): StructureBond => ({
      site_idx_1,
      site_idx_2,
      order: 2,
    })
    input.properties = { bonds: [{ ...bond(1, 2), order: 1 }] }
    const source = [bond(1, 2)]
    const state = $state<StructureProps>({
      structure: input,
      bonds: mode === `added` ? [] : source,
      active_pane: `controls`,
      measure_mode: `edit-bonds`,
    })
    await mount_settled(bind_props({}, state))
    if (mode === `added` || mode === `deleted`) {
      const scene = scene_stub.props
      if (!scene?.on_bond_edit_start) throw new Error(`Missing bond-edit callback`)
      scene.on_bond_edit_start()
      if (mode === `added`) scene.added_bonds = source
      else scene.removed_bonds = source
      await tick()
    }
    const before = mode === `deleted` ? [] : source
    const after = split ? [bond(0, 1)] : mode === `deleted` ? [] : [bond(0, 1), bond(2, 3)]
    const stored = split ? [{ ...bond(0, 1), cell_shift: [-1, 0, 0] }] : after
    expect(state.bonds).toStrictEqual(before)
    set_aria_input(`Ordering supercell`, split ? `1x1x1` : `2x1x1`)
    await fire(doc_query(`[data-key="order_disorder"] button`))
    expect([state.structure?.properties?.bonds, state.bonds]).toStrictEqual([stored, after])
    state.measure_mode = `edit-atoms`
    await tick()
    await press(`z`)
    expect([state.structure, state.bonds]).toStrictEqual([input, before])
    await press(`z`, { ctrlKey: true, shiftKey: true })
    expect([state.structure?.properties?.bonds, state.bonds]).toStrictEqual([stored, after])
  },
)

test(`edit-atoms Delete removes selected atom + remaps bonds, undo restores both`, async () => {
  // Deleting site 0 drops its bond and shifts the 1-2 bond down to 0-1; undo
  // must restore both structure sites and the remapped bindable bonds prop
  const orig_bonds: StructureBond[] = [
    { site_idx_1: 0, site_idx_2: 1, order: 1 },
    { site_idx_1: 1, site_idx_2: 2, order: 2 },
  ]
  const state = {
    structure,
    bonds: structuredClone(orig_bonds),
    selected_sites: [] as number[],
  }
  const edit_props: { measure_mode: MeasureMode } = { measure_mode: `edit-atoms` }
  await mount_settled(bind_props(edit_props, state))
  state.selected_sites = [0] // select after mount (on-load effect clears selection)
  const n_before = state.structure.sites.length
  const delete_event = await press(`Delete`, {})
  expect(delete_event.defaultPrevented, `Delete should be handled`).toBe(true)
  expect(state.structure.sites).toHaveLength(n_before - 1)
  expect(state.bonds).toStrictEqual([{ site_idx_1: 0, site_idx_2: 1, order: 2 }])
  await press(`z`)
  expect(state.structure.sites).toHaveLength(n_before)
  expect(state.bonds).toStrictEqual(orig_bonds)
  expect(doc_query(`button[aria-label="Undo (Cmd/Ctrl+Z)"]`).style.boxShadow).toContain(`1px`)
})

test.each([`add`, `delete`] as const)(
  `bond shortcut highlights the %s toggle`,
  async (mode) => {
    vi.useFakeTimers({ toFake: [`setTimeout`, `clearTimeout`] })
    mount_structure({
      structure,
      measure_mode: `edit-bonds`,
      bond_edit_mode: mode === `add` ? `delete` : `add`,
    })
    await tick() // the root's key listener attaches in an effect
    await fire(doc_query(`.structure`), keydown(mode === `add` ? `a` : `d`))
    const selected = doc_query(`.bond-edit-mode-toggle [aria-pressed="true"]`)
    expect(selected.textContent?.trim().toLowerCase()).toBe(mode)
    expect(selected.style.boxShadow).toContain(`1px`)
    vi.advanceTimersByTime(400)
    await fire(doc_query(`.structure`), keydown(`Escape`))
    expect(document.querySelector(`.bond-edit-toolbar`)).toBeNull()
    expect(doc_query(`.measure-mode-dropdown > button`).style.boxShadow).toBe(``)
  },
)

test.each([
  [{ supercell_scaling: `2x1x1` }, true],
  [{ supercell_scaling: `2x1x1`, apply_supercell_scaling: false }, true],
  [{ supercell_scaling: `invalid` }, false],
  [{ supercell_scaling: `1×1×1` }, false],
  [{ cell_type: `conventional` }, true],
] as const)(`sets edit-bonds availability for %o to disabled=%s`, async (props, disabled) => {
  const state = { measure_mode: `distance` as MeasureMode }
  mount_structure(bind_props({ structure, show_controls: true, ...props }, state))
  const measure_btn = doc_query<HTMLButtonElement>(`button[title="Measure / Edit"]`)
  // icon-only button needs an accessible name (title alone is unreliable for AT)
  expect(measure_btn.getAttribute(`aria-label`)).toBe(`Measure / Edit`)
  await fire(measure_btn)
  const edit_bonds_button = [
    ...document.querySelectorAll<HTMLButtonElement>(`.view-mode-option`),
  ].find((button) => button.textContent?.includes(`Edit Bonds`))
  expect(edit_bonds_button?.disabled).toBe(disabled)
  edit_bonds_button?.click()
  await tick()
  expect(state.measure_mode).toBe(disabled ? `distance` : `edit-bonds`)
})

// Aperiodic boxes still support supercell repetition; molecules have no cell to repeat.
test.each([
  [`fully periodic crystal`, [true, true, true], true],
  [`slab periodic along two axes`, [true, true, false], true],
  [`cluster in a vacuum box`, [false, false, false], true],
  [`molecule without a lattice`, null, false],
] satisfies [string, Pbc | null, boolean][])(
  `cell select shown for a %s: %s`,
  async (_name, pbc, shown) => {
    if (!(`lattice` in structure)) throw new Error(`Expected a crystal fixture`)
    const { lattice: _lattice, ...molecule } = structure
    await mount_settled({
      structure: pbc ? { ...structure, lattice: { ...structure.lattice, pbc } } : molecule,
    })
    expect(document.querySelector(`.cell-select`) !== null).toBe(shown)
  },
)

test(`shows an already-materialized supercell without expanding it again`, async () => {
  vi.mocked(make_supercell).mockClear()
  const state = mount_structure({
    structure,
    supercell_scaling: `3x3x3`,
    apply_supercell_scaling: false,
    show_image_atoms: false,
  })
  await vi.waitFor(() =>
    expect(state.displayed_structure?.sites).toHaveLength(structure.sites.length),
  )
  expect(vi.mocked(make_supercell)).not.toHaveBeenCalled()
  expect(doc_query(`.cell-select .toggle-btn`).textContent?.replaceAll(/\s/g, ``)).toBe(
    `3x3x3`,
  )
})

test(`displayed_structure keeps its identity across unrelated prop changes`, async () => {
  const props = $state<StructureProps>({
    structure,
    active_volume_id: `0`,
    volumetric_data: undefined,
  })
  const analysis = mount_structure(props)
  let runs = 0
  const destroy = $effect.root(() => {
    $effect(() => {
      void analysis.displayed_structure
      runs += 1
    })
  })
  await tick()
  const [displayed, runs_before] = [analysis.displayed_structure, runs]
  expect(displayed?.sites.length).toBeGreaterThan(0)
  // every displayed site, image atoms included, names its source in the base cell
  const base_sites = analysis.base_structure?.sites ?? []
  expect(base_sites).toHaveLength(structure.sites.length)
  const sources = displayed?.sites.map((_site, scene_idx) => analysis.base_site_idx(scene_idx))
  expect(new Set(sources)).toStrictEqual(new Set(base_sites.keys()))
  for (const [scene_idx, site] of displayed?.sites.entries() ?? [])
    expect(base_sites[sources?.[scene_idx] ?? -1]?.species).toStrictEqual(site.species)
  expect(analysis.base_site_idx(displayed?.sites.length ?? 0)).toBeUndefined()
  props.active_volume_id = `3`
  await tick()
  expect(analysis.displayed_structure).toBe(displayed)
  expect(runs).toBe(runs_before)
  destroy()
})

test.each([
  [`aperiodic`, [false, false, false], [-0.1, 1.2, 2.1]],
  [`partially periodic`, [true, false, true], [0.9, 1.2, 0.1]],
] satisfies [string, Pbc, Vec3][])(
  `wraps displayed coordinates only on %s axes`,
  async (_name, pbc, expected) => {
    if (!(`lattice` in structure)) throw new Error(`Expected a crystal fixture`)
    const abc: Vec3 = [-0.1, 1.2, 2.1]
    const frac_to_cart = create_frac_to_cart(structure.lattice.matrix)
    const out_of_cell = {
      ...structure,
      lattice: { ...structure.lattice, pbc },
      sites: [{ ...structure.sites[0], abc, xyz: frac_to_cart(abc) }],
    }
    const state = mount_structure({ structure: out_of_cell, show_image_atoms: false })
    await vi.waitFor(() => expect(state.displayed_structure).toBeDefined())
    const displayed_site = state.displayed_structure?.sites[0]
    expect(displayed_site?.abc).toStrictEqual(expected)
    expect(displayed_site?.xyz).toStrictEqual(frac_to_cart(expected))
  },
)

test(`falls back to untransformed structure when make_supercell throws`, async () => {
  const error_spy = vi.spyOn(console, `error`).mockImplementation(() => {})
  vi.mocked(make_supercell).mockImplementationOnce(() => {
    throw new Error(`malformed scaling matrix`)
  })
  const state = { measure_mode: `edit-bonds` as MeasureMode }
  mount_structure(bind_props({ structure, supercell_scaling: `2x2x2` }, state))
  await vi.waitFor(() => {
    expect(error_spy).toHaveBeenCalledWith(`Failed to create supercell:`, expect.any(Error))
    // legend reflects the untransformed base structure, not 8x supercell counts
    const legend_total = [
      ...document.querySelectorAll(`.element-legend .legend-item sub`),
    ].reduce((total, sub) => total + Number(sub.textContent), 0)
    const base_total = Object.values(get_element_counts(structure)).reduce(
      (total, amt) => total + amt,
      0,
    )
    expect(legend_total).toBe(base_total)
  })
  expect(state.measure_mode).toBe(`edit-bonds`)
  // a build that already fails at mount is reported, not only one that starts failing
  expect(doc_query(TOAST_MESSAGE).textContent).toBe(
    `Failed to create supercell: malformed scaling matrix`,
  )
})

// `wyckoff_positions` is the viewer's own mapped Wyckoff table (site indices on the displayed
// cell), so consumers such as the symmetry demo need not re-run map_wyckoff_to_all_atoms
test(`exposes read-only wyckoff_positions once symmetry analysis lands and remaps them per cell type`, async () => {
  vi.stubEnv(`VITEST`, ``)
  await init_moyo_for_tests()
  const state = $state<{ cell_type: symmetry.CellType }>({ cell_type: `original` })
  // no image atoms so site_indices are exactly the cell's own sites
  const analysis = mount_structure(
    bind_props(
      { structure: fcc_cu(), show_image_atoms: false, analyze_symmetry: true },
      state,
    ),
  )
  flushSync()
  expect(analysis.wyckoff_positions).toStrictEqual([])
  await vi.waitFor(() => expect(analysis.sym_data).not.toBeNull())
  // plain data, not a $state proxy (which structuredClone rejects): per-site Wyckoff mapping
  // through proxy traps took twice as long
  expect(() => structuredClone(analysis.sym_data)).not.toThrow()
  flushSync()
  expect(analysis.wyckoff_positions).toStrictEqual([
    expect.objectContaining({ wyckoff: `4a`, elem: `Cu`, site_indices: [0] }),
  ])
  // the conventional fcc cell holds four copies of the lone 4a site
  flush_set(state, { cell_type: `conventional` })
  expect(analysis.wyckoff_positions).toHaveLength(1)
  expect(analysis.wyckoff_positions[0].site_indices).toStrictEqual([0, 1, 2, 3])
})

// Cell-aligned overlays only exist in the analyzed (input) cell and
// are blanked for conventional/primitive views; that must be said (toast), not happen silently
test.each([`symmetry`, `lattice planes`, `thermal`])(
  `toasts why the %s overlay vanishes when the cell leaves the input frame`,
  async (overlay) => {
    mock_gpu()
    await init_moyo_for_tests()
    const prim_fcc_cu = fcc_cu()
    const sym_data = await symmetry.analyze_structure_symmetry(prim_fcc_cu)
    const symmetry_elements = symmetry.symmetry_elements_from_ops(sym_data)
    expect(symmetry.has_visible_symmetry_overlay(symmetry_elements)).toBe(true)
    const field: AtomColorField = {
      dims: [1, 1, 1],
      colors: new Float32Array([1, 0, 0, 1]),
      pbc: [true, true, true],
      cartesian_to_fractional: new Matrix4(),
    }
    const thermal = overlay === `thermal`
    const props = $state<StructureProps>({
      structure: prim_fcc_cu,
      analyze_symmetry: true,
      ...(thermal && {
        atom_color_field: field,
        volume_color_field: field,
        atom_opacity: 0,
        cutaway: { ...DEFAULT_CUTAWAY, mode: `plane`, cartesian_to_fractional: new Matrix4() },
      }),
      scene_props:
        overlay === `symmetry`
          ? { symmetry_elements }
          : overlay === `lattice planes`
            ? { lattice_planes: [{ hkl: [1, 1, 1] }] }
            : {},
      cell_type: `original`,
    })
    vi.stubEnv(`VITEST`, ``)
    const analysis = mount_structure(props)
    await vi.waitFor(() => expect(analysis.sym_data).not.toBeNull())
    flushSync()
    expect(document.querySelector(TOAST_MESSAGE)).toBeNull()
    for (const cell_type of [`original`, `conventional`, `original`] as const) {
      flush_set(props, { cell_type })
      const show_thermal = thermal && cell_type === `original`
      for (const prop of [`atom_color_field`, `volume_color_field`, `cutaway`] as const) {
        expect(scene_stub.props?.[prop], `${cell_type}: ${prop}`).toBe(
          show_thermal ? props[prop] : undefined,
        )
      }
      expect(scene_stub.props?.atom_opacity, cell_type).toBe(show_thermal ? 0 : 1)
      if (cell_type === `conventional`)
        expect(doc_query(TOAST_MESSAGE).textContent).toBe(OVERLAYS_INPUT_FRAME_NOTE)
    }
  },
)

test(`shows safe bond editing controls by default`, async () => {
  mock_gpu()
  await mount_settled({ structure, measure_mode: `edit-bonds`, show_controls: true })
  const selector = `.bond-edit-mode-toggle button[aria-pressed="true"]`
  expect(doc_query(selector).textContent).toContain(`Add`)
  expect(doc_query<HTMLSelectElement>(`.bond-edit-toolbar select`).value).toBe(`1`)
  await fire(doc_query(`.bond-edit-mode-toggle button[title^="Delete"]`))
  expect(doc_query<HTMLButtonElement>(selector).textContent).toContain(`Delete`)
  expect(document.querySelector(`.bond-edit-toolbar select`)).toBeNull()
  const undo_button = doc_query<HTMLButtonElement>(
    `button[aria-label="Undo bond edit (Cmd/Ctrl+Z)"]`,
  )
  expect(undo_button.disabled).toBe(true)
  const scene = scene_stub.props
  if (!scene?.on_bond_edit_start) throw new Error(`Missing bond-edit callback`)
  scene.on_bond_edit_start()
  scene.added_bonds = [{ site_idx_1: 0, site_idx_2: 1, order: 1 }]
  await tick()
  for (const label of [`Undo`, `Redo`]) {
    const button = doc_query<HTMLButtonElement>(`button[aria-label^="${label} bond edit"]`)
    expect([button.disabled, button.textContent?.trim()]).toStrictEqual([false, `1`])
    await fire(button)
    expect(scene.added_bonds).toHaveLength(label === `Undo` ? 0 : 1)
    expect(button.disabled).toBe(true)
  }
})

// Only distance refuses picks at MAX_SELECTED_SITES. Angle and dihedral take a fixed
// ordered tuple and roll the oldest pick out, so they never hit a wall worth badging.
test.each([
  [`distance`, [], true, true],
  [`angle`, [], false, true],
  [`dihedral`, [], false, true],
  [`edit-bonds`, [0], false, false],
  [`edit-atoms`, [], false, false],
] satisfies [MeasureMode, number[], boolean, boolean][])(
  `%s mode with selected=%o: limit badge=%s, reset button=%s`,
  async (mode, selected_sites, shows_limit, shows_reset) => {
    const measured_sites = [0, 1, 2, 3, 4, 5, 6, 7]
    await mount_settled({
      structure,
      measured_sites,
      selected_sites,
      measure_mode: mode,
      show_controls: true,
    })
    expect(document.querySelector(`.selection-limit-text`) !== null).toBe(shows_limit)
    expect(
      document.querySelector(`button[aria-label="Reset selection and bond edits"]`) !== null,
    ).toBe(shows_reset)
  },
)

test(`site-indexed state survives coordinate updates, clears on topology or series changes`, async () => {
  const props = $state<StructureProps>({
    structure,
    structure_series_key: {},
    selected_sites: [],
    measured_sites: [],
    highlighted_sites: [],
    hovered_site_idx: null,
  })
  await mount_settled(props)
  props.selected_sites = [0]
  props.structure = {
    ...structure,
    sites: structure.sites.map((site, site_idx): typeof site =>
      site_idx === 0 ? { ...site, xyz: [site.xyz[0] + 0.1, site.xyz[1], site.xyz[2]] } : site,
    ),
  }
  await tick()
  expect(props.selected_sites).toStrictEqual([0])
  props.structure_series_key = {}
  await tick()
  expect(props.selected_sites).toStrictEqual([])
  props.selected_sites = [0]
  props.measured_sites = [0]
  props.highlighted_sites = [0]
  props.hovered_site_idx = 0
  await tick() // state of the old atoms (highlights sent with a structure stay)
  props.structure = { ...structure, sites: structure.sites.slice(1) }
  await tick()
  expect(props.selected_sites).toStrictEqual([])
  expect(props.measured_sites).toStrictEqual([])
  expect(props.highlighted_sites).toStrictEqual([])
  expect(props.hovered_site_idx).toBeNull()
})

// Completion adds what the scene draws: the 24 O copies cornering the corner Ti octahedra go
// when the octahedra do, through hidden polyhedra (P key, `never`), bonding options or a
// strategy that drop the Ti-O bonds, or Ti hidden in the legend. Each would otherwise leave
// O copies ending drawn bonds, floating beyond the faces.
const polyhedra_with = (scene_props: StructureProps[`scene_props`]) => ({
  scene_props: { show_polyhedra: `always` as const, ...scene_props },
})
test.each([
  [`hidden polyhedra`, { scene_props: { show_polyhedra: `never` } }],
  [`polyhedra only for molecules`, { scene_props: { show_polyhedra: `molecules` } }],
  [
    `a bond strength threshold`,
    polyhedra_with({ bonding_options: { electroneg_ratio: { strength_threshold: 100 } } }),
  ],
  [`explicit_only bonding`, polyhedra_with({ bonding_strategy: `explicit_only` })],
  [`Ti hidden in the legend`, { hidden_elements: new Set([`Ti`]) }],
] as const)(`image completion follows the scene with %s`, async (_label, change) => {
  const props = $state<StructureProps>({
    structure: make_srtio3(`corner`),
    show_image_atoms: true,
    scene_props: { show_polyhedra: `always` },
  })
  const analysis = await mount_settled(props)
  const completion_count = () =>
    analysis.displayed_structure?.sites.filter((site: Site) => site.provenance?.completion)
      .length
  expect(completion_count()).toBe(24)
  Object.assign(props, change)
  await tick()
  expect(completion_count()).toBe(0)
})

// Invalid bonding settings are checked once, before any search: the scene's bonds and
// polyhedra, image completion and whole molecules all bond with the strategy's defaults
// instead of throwing mid-flush, and one notice says why until a valid value replaces them
test(`invalid pair cutoffs keep the viewer usable with one notice until fixed`, async () => {
  mock_gpu()
  const bonding = (range: [number, number]) => ({
    pair_cutoffs: { pair_cutoffs: { 'O-Ti': range } },
  })
  const props = $state<StructureProps>({
    structure: make_srtio3(`corner`),
    show_image_atoms: true,
    image_atom_completion: `boundary`,
    keep_molecules_whole: true,
    scene_props: {
      show_bonds: `always`,
      bonding_strategy: `pair_cutoffs`,
      bonding_options: bonding([2, 1]),
    },
  })
  const analysis = await mount_settled(props)
  const toast = () => document.querySelector(TOAST_MESSAGE)?.textContent ?? null
  expect(toast()).toContain(`Invalid pair_cutoffs bonding option pair_cutoffs: 'O-Ti'`)
  expect(analysis.displayed_structure?.sites.length).toBeGreaterThan(5)
  expect(scene_stub.props?.bonding_options).toStrictEqual({ pair_cutoffs: {} })
  expect(analysis.bonding).toStrictEqual({ strategy: `pair_cutoffs`, bonding_options: {} })
  // the controls stay usable: raising the max past the min in the cutoff row fixes the range
  await fire(doc_query(`button.structure-controls-toggle`))
  const max_input = doc_query<HTMLInputElement>(`input[aria-label="O-Ti max (Å)"]`)
  max_input.value = `2.5`
  max_input.dispatchEvent(new Event(`change`, { bubbles: true }))
  await tick()
  expect(toast()).toBeNull()
  expect(scene_stub.props?.bonding_options).toStrictEqual(bonding([2, 2.5]))
  expect(analysis.bonding).toStrictEqual({
    strategy: `pair_cutoffs`,
    bonding_options: bonding([2, 2.5]).pair_cutoffs,
  })
  if (!props.scene_props) throw new Error(`scene_props missing`)
  // an unknown strategy name gets the same single notice, naming what bonds instead
  props.scene_props.bonding_strategy = `nope` as `pair_cutoffs`
  await tick()
  expect(toast()).toContain(
    `Unknown bonding strategy 'nope', expected one of electroneg_ratio, pair_cutoffs, explicit_only (bonding with the electroneg_ratio defaults)`,
  )
  expect(scene_stub.props?.bonding_strategy).toBe(`electroneg_ratio`)
  expect(analysis.bonding.strategy).toBe(`electroneg_ratio`)
  expect(analysis.displayed_structure?.sites.length).toBeGreaterThan(5)
})

// the info pane's coordination and angle plots bond with the same validated strategy and
// options as the scene, so an unknown name falls back there too instead of failing inside
// the pane, and pair cutoffs count the bonds the scene draws (a molecule, so the pane's
// analysis opens on coordination numbers)
test(`info pane analysis bonds with the scene's validated strategy and options`, async () => {
  mock_gpu()
  const cn_spy = vi.spyOn(coordination, `compute_coordination_nums`)
  const angle_spy = vi.spyOn(bond_angles, `compute_bond_angles`)
  // CH4: C-H 1.09 Å, H-H 1.78 Å
  const arm = 1.09 / Math.sqrt(3)
  const methane = make_molecule([
    [`C`, [0, 0, 0]],
    ...[
      [1, 1, 1],
      [1, -1, -1],
      [-1, 1, -1],
      [-1, -1, 1],
    ].map(([x, y, z]): [string, Vec3] => [`H`, [x * arm, y * arm, z * arm]]),
  ])
  const state = $state<{
    active_pane: StructurePane | null
    scene_props: StructureProps[`scene_props`]
  }>({ active_pane: `info`, scene_props: { bonding_strategy: `nope` as `pair_cutoffs` } })
  await mount_settled(bind_props({ structure: methane }, state))
  const details = doc_query<HTMLDetailsElement>(`.structure-info-pane details.analysis`)
  details.open = true
  details.dispatchEvent(new Event(`toggle`))
  // the analysis plots load on opening
  await vi.waitFor(() => expect(details.textContent).toContain(`Coordination Number`), {
    timeout: 8000, // first import compiles three plot modules: slow on CI, under testTimeout
  })
  expect(details.textContent).not.toContain(`Unknown bonding strategy`)
  // Pair cutoffs bond only H-H (each H to its 3 H neighbors, C to none), then only C-H; the
  // strategy's empty default cutoffs (what the pane bonded with before it got the options)
  // bond nothing. Each set reaches the plots past their per-structure caches.
  const cases = [
    [`H-H`, [0, 3, 3, 3, 3], Array(12).fill(60)], // an H's 3 H neighbors span equilateral faces
    [`C-H`, [4, 1, 1, 1, 1], Array(6).fill(109)], // the tetrahedral angle, 109.47°
  ] as const
  const bond_only = async (pair: string) => {
    state.scene_props = {
      bonding_strategy: `pair_cutoffs`,
      bonding_options: { pair_cutoffs: { pair_cutoffs: { [pair]: [0, 2] } } },
    }
    await tick()
  }
  for (const [pair, counts] of cases) {
    await bond_only(pair)
    // the bonds the scene draws, per site
    const { bonding_strategy = `electroneg_ratio`, bonding_options } = scene_stub.props ?? {}
    const scene_bonds = compute_bonds(
      methane,
      bonding_strategy,
      strategy_bonding_options(bonding_options, bonding_strategy),
    )
    const scene_counts = methane.sites.map(
      (_, idx) =>
        scene_bonds.filter(({ site_idx_1, site_idx_2 }) =>
          [site_idx_1, site_idx_2].includes(idx),
        ).length,
    )
    expect(scene_counts).toStrictEqual(counts)
    expect(cn_spy.mock.results.at(-1)?.value.coordination_nums).toStrictEqual(scene_counts)
  }
  const selector = doc_query<HTMLSelectElement>(`select[aria-label="Structure analysis plot"]`)
  selector.value = `angles`
  // happy-dom does not match selected options with :checked; supply the native DOM result
  vi.spyOn(selector, `querySelector`).mockReturnValue(selector.options[1])
  selector.dispatchEvent(new Event(`change`, { bubbles: true }))
  for (const [pair, _counts, angles] of cases.toReversed()) {
    await bond_only(pair)
    const pane_angles = angle_spy.mock.results.at(-1)?.value.angles
    expect([...(pane_angles ?? [])].map(Math.round)).toStrictEqual(angles)
  }
})

test(`clears stale picks in the same flush that shrinks the displayed structure`, async () => {
  // What StructureScene's overlays index sites with is the session's validated selection,
  // so a pick is never visible next to a displayed structure that lacks that site. Here the
  // bound props are observed after a synchronous flush: both have already moved together.
  const props = $state<StructureProps>({
    structure,
    measured_sites: [],
    measure_mode: `distance`,
    show_image_atoms: true,
    supercell_scaling: `1x1x1`,
  })
  const analysis = await mount_settled(props)
  const displayed_count = () => analysis.displayed_structure?.sites.length ?? 0
  const pick_last_displayed = () => {
    flush_set(props, { measured_sites: [0, 1, displayed_count() - 1] })
    expect(props.measured_sites).toHaveLength(3)
  }
  // image atoms: the last displayed site is an image that vanishes when they're hidden
  expect(displayed_count()).toBeGreaterThan(structure.sites.length)
  pick_last_displayed()
  flush_set(props, { show_image_atoms: false })
  expect(props.measured_sites).toStrictEqual([])
  expect(displayed_count()).toBe(structure.sites.length)
  // supercell: grow, pick a site that only exists in the 2x2x2 cell, shrink back
  flush_set(props, { supercell_scaling: `2x2x2` })
  expect(displayed_count()).toBe(8 * structure.sites.length)
  pick_last_displayed()
  flush_set(props, { supercell_scaling: `1x1x1` })
  expect(props.measured_sites).toStrictEqual([])
  expect(displayed_count()).toBe(structure.sites.length)
})

test(`discovers new vector keys within one structure series`, async () => {
  const with_vectors = (include_magmom: boolean): AnyStructure => ({
    ...structure,
    sites: structure.sites.map((site, site_idx) => ({
      ...site,
      properties: {
        ...site.properties,
        ...(site_idx === 0 && {
          force: [1, 0, 0],
          ...(include_magmom && { magmom: [0, 1, 0] }),
        }),
      },
    })),
  })
  const props = $state({
    structure: with_vectors(false),
    structure_series_key: {},
    active_pane: `controls` as const,
  })
  await mount_settled(props)
  const vector_color = (key: string) =>
    document.querySelector(`[data-key="vector_config:${key}"] input[type="color"]`)
  expect(vector_color(`force`)).not.toBeNull()
  expect(vector_color(`magmom`)).toBeNull()
  props.structure = with_vectors(true)
  await tick()
  expect(vector_color(`force`)).not.toBeNull()
  expect(vector_color(`magmom`)).not.toBeNull()
})

// A host that holds a deep-$state structure and fills it in place (same object, so no new
// input) still gets its vector layers once the sites arrive
test.each<[string, (host: AnyStructure, sites: Site[]) => unknown]>([
  [`pushed onto`, (host, sites) => host.sites.push(...sites)],
  [`assigned to`, (host, sites) => Object.assign(host, { sites })],
])(
  `auto-populates vector configs for sites %s an empty structure in place`,
  async (_label, fill) => {
    const state = $state<StructureProps>({
      structure: { ...structure, sites: [] },
      scene_props: {},
    })
    await mount_settled(bind_props({}, state))
    expect(state.scene_props?.vector_configs ?? {}).toStrictEqual({})
    if (state.structure) fill(state.structure, with_forces.sites)
    await tick()
    expect(Object.keys(state.scene_props?.vector_configs ?? {})).toStrictEqual([`force`])
  },
)

// `fullscreen` is bindable: the parent's value follows the browser's fullscreen element, and
// setting it from the parent requests/exits fullscreen like the button does
test(`preserves control chrome overrides and fits the requested grid in portrait fullscreen`, async () => {
  mock_gpu()
  mock_viewer_size(390, 844)
  const on_fullscreen_change = vi.fn()
  vi.spyOn(console, `error`).mockImplementation(() => undefined)
  const props = $state({ fullscreen: false })
  const chrome = { style: `--ctrl-btn-icon-size: 32px`, show_controls: `always` as const }
  const views = Array.from({ length: 6 }, () => ({}))
  mount_structure(
    bind_props({ structure, multi_view: true, views, ...chrome, on_fullscreen_change }, props),
  )
  const { wrapper, root, request_fullscreen, exit_fullscreen, set_fullscreen_element } =
    stub_fullscreen_api()
  request_fullscreen.mockRejectedValueOnce(new Error(`fullscreen denied`))
  await tick()
  expect(wrapper.style.getPropertyValue(`--ctrl-btn-icon-size`)).toBe(`32px`)
  const fullscreen_button = doc_query<HTMLButtonElement>(
    `.structure > section.control-buttons > .fullscreen-btn`,
  )
  expect(fullscreen_button.parentElement?.lastElementChild).toBe(fullscreen_button)
  fullscreen_button.click()
  // the flag flips on click and reverts once the browser rejects the request
  await vi.waitFor(() => expect(request_fullscreen).toHaveBeenCalledOnce())
  await vi.waitFor(() => expect(fullscreen_button.getAttribute(`aria-pressed`)).toBe(`false`))
  expect(on_fullscreen_change).not.toHaveBeenCalled()
  fullscreen_button.click()
  await vi.waitFor(() => expect(request_fullscreen).toHaveBeenCalledTimes(2))
  await set_fullscreen_element(root)
  expect(fullscreen_button.getAttribute(`aria-pressed`)).toBe(`true`)
  // fullscreen, the viewer fills the row and the caller's style moves to the row
  expect(wrapper.style.height).toBe(`100%`)
  expect(
    doc_query(`.structure-site-layout`).style.getPropertyValue(`--ctrl-btn-icon-size`),
  ).toBe(`32px`)
  expect(wrapper.classList.contains(`multi-view`)).toBe(true)
  expect(
    doc_query(`.viewport-stage.multi`).style.getPropertyValue(`--struct-grid-columns`),
  ).toBe(`2`)
  expect(props.fullscreen).toBe(true)
  expect(on_fullscreen_change).toHaveBeenLastCalledWith({ structure, fullscreen: true })
  props.fullscreen = false
  await vi.waitFor(() => expect(exit_fullscreen).toHaveBeenCalledOnce())
  await set_fullscreen_element(null)
  expect(fullscreen_button.getAttribute(`aria-pressed`)).toBe(`false`)
  expect(props.fullscreen).toBe(false)
  expect(wrapper.matches(`.fullscreen, .multi-view`)).toBe(false)
  expect(on_fullscreen_change).toHaveBeenLastCalledWith({ structure, fullscreen: false })
  expect(on_fullscreen_change).toHaveBeenCalledTimes(2)
})

// `width`/`height` are bindable read-outs of the wrapper's content box, kept current through
// the ResizeObserver behind bind:contentRect (the 2x2 grid and the panes size
// themselves from these)
test(`bind:width/height report the wrapper size and follow resizes`, async () => {
  mock_viewer_size(640, 480)
  const props = $state({ width: 0, height: 0 })
  await mount_settled(bind_props({ structure }, props))
  expect([props.width, props.height]).toStrictEqual([640, 480])
  mock_viewer_size(1024, 768)
  trigger_resize_observer(doc_query(`.structure`))
  await tick()
  expect([props.width, props.height]).toStrictEqual([1024, 768])
})

// `persist_settings` reaches the controls pane: a saved browser view state is restored into
// the viewer's bound settings only when opted in
test.each([true, false])(`persist_settings=%s restores saved view state`, async (persist) => {
  save_structure_view_state(
    create_structure_view_state({
      color_scheme: `Jmol`,
      show_image_atoms: false,
      supercell_scaling: `2x2x1`,
      scene_props: { atom_radius: 1.35 },
    }),
  )
  const defaults = {
    color_scheme: DEFAULTS.color_scheme,
    show_image_atoms: true,
    supercell_scaling: `1x1x1`,
  }
  const props = $state({ ...defaults })
  await mount_settled(
    bind_props(
      { structure, show_controls: `always` as const, persist_settings: persist },
      props,
    ),
  )
  expect(props).toStrictEqual(
    persist
      ? { color_scheme: `Jmol`, show_image_atoms: false, supercell_scaling: `2x2x1` }
      : defaults,
  )
  // the scene settings land in the controls pane (atom radius slider)
  await fire(doc_query(`button.structure-controls-toggle`))
  const radius_input = setting_input(`atom_radius`, `number`)
  expect(Number(radius_input.value)).toBe(persist ? 1.35 : DEFAULTS.structure.atom_radius)
})

test(`export, flight and controls panes exclude each other unless pinned, keeping edits`, async () => {
  const props = $state<{ active_pane: StructurePane | null }>({ active_pane: null })
  await mount_settled(bind_props({ structure, show_controls: `always` as const }, props))
  const toggle_pane = async (pane: `export` | `controls` | `flight`): Promise<void> => {
    await fire(doc_query(`.structure-${pane}-toggle`))
  }
  const dpi_selector = `label[title*="dots per inch"] input`
  await toggle_pane(`export`)
  expect(props.active_pane).toBe(`export`)
  const dpi_input = doc_query<HTMLInputElement>(dpi_selector)
  dpi_input.value = `250`
  await fire(dpi_input, new Event(`input`, { bubbles: true }))
  await toggle_pane(`controls`)
  expect(props.active_pane).toBe(`controls`)
  expect(doc_query(`.export-pane`).style.display).toBe(`none`)
  expect(doc_query(`.controls-pane`).style.display).toBe(`grid`)
  await toggle_pane(`export`)
  expect(props.active_pane).toBe(`export`)
  expect(doc_query(`.controls-pane`).style.display).toBe(`none`)
  expect(doc_query(`.export-pane`).style.display).toBe(`grid`)
  expect(doc_query<HTMLInputElement>(dpi_selector).value).toBe(`250`)
  await toggle_pane(`export`)
  expect(props.active_pane).toBeNull()
  expect(doc_query(`.export-pane`).style.display).toBe(`none`)
  await toggle_pane(`export`)
  expect(doc_query<HTMLInputElement>(dpi_selector).value).toBe(`250`)
  await toggle_pane(`flight`)
  expect(props.active_pane).toBe(`flight`)
  expect(doc_query(`.export-pane`).style.display).toBe(`none`)
  // Viewer sizing must not replace the planner's manually written insets.
  const planner = doc_query(`.structure-flight-pane`)
  const motion = doc_query<HTMLSelectElement>(`[aria-label="Camera interpolation"]`)
  expect(motion.closest(`details`)).toBeNull()
  motion.value = `linear`
  await fire(motion, new Event(`change`, { bubbles: true }))
  planner.style.left = `123px`
  planner.style.top = `234px`
  const viewer = doc_query(`.structure`)
  await resize_element(viewer, 1000, 600)
  trigger_resize_observer(viewer)
  await tick()
  expect(viewer.style.getPropertyValue(`--struct-pane-max-height`)).toBe(`calc(600px - 50px)`)
  expect([planner.style.left, planner.style.top]).toStrictEqual([`123px`, `234px`])
  const duration = doc_query<HTMLInputElement>(`[aria-label="Flight duration"]`)
  duration.value = `12`
  await fire(duration, new Event(`change`, { bubbles: true }))
  // the planner opens pinned, so the controls open beside it
  await toggle_pane(`controls`)
  expect(planner.style.display).toBe(`grid`)
  // like the export pane, the controls stay inside the viewer (a fixed 70vh ran a long Local
  // order group past a 600px trajectory viewer into the next page section)
  expect(doc_query(`.controls-pane`).style.getPropertyValue(`--pane-max-height`)).toBe(
    `var(--struct-pane-max-height, 70vh)`,
  )
  await toggle_pane(`flight`)
  expect(planner.style.display).toBe(`none`)
  await toggle_pane(`flight`)
  expect([duration.value, motion.value]).toStrictEqual([`12`, `linear`])
  // unpinned, the planner stays open as the focused pane and the next one replaces it
  await toggle_pane(`controls`)
  await fire(doc_query(`.structure-flight-pane button.pin-button`))
  expect([props.active_pane, planner.style.display]).toStrictEqual([`flight`, `grid`])
  await toggle_pane(`export`)
  expect(planner.style.display).toBe(`none`)
  // a pinned export pane stays open beside the controls
  await fire(doc_query(`.export-pane button.pin-button`))
  await toggle_pane(`controls`)
  expect(doc_query(`.export-pane`).style.display).toBe(`grid`)
})

test(`info pane search selects a site and its card updates highlighted sites`, async () => {
  const state = $state({
    highlighted_sites: [] as number[],
    hovered_site_idx: null as number | null,
    selected_sites: [] as number[],
  })
  await mount_settled(
    bind_props({ structure, active_pane: `info` as const, show_controls: true }, state),
  )
  const search = doc_query<HTMLInputElement>(`input[aria-label="Find site"]`)
  search.value = `${structure.sites[0].species[0].element}1`
  await fire(search, new Event(`input`, { bubbles: true }))
  await fire(doc_query(`.site-matches button`))
  expect(state.selected_sites).toStrictEqual([0])
  const first_site_row = doc_query(
    `.site-card[title^="Click to select ${structure.sites[0].species[0].element}1"]`,
  )
  first_site_row.dispatchEvent(mouse(`mouseenter`))
  expect(state.highlighted_sites).toStrictEqual([0])
  expect(state.hovered_site_idx).toBe(0)
  first_site_row.dispatchEvent(mouse(`mouseleave`))
  expect(state.highlighted_sites).toStrictEqual([])
  expect(state.hovered_site_idx).toBeNull()
  first_site_row.click()
  expect(state.selected_sites).toStrictEqual([])
})

test.each([
  // a viewer that takes files asks for one, one that doesn't says what's missing
  [`undefined structure`, undefined, false, `Drop a structure file`],
  [
    `undefined structure without file drop`,
    undefined,
    false,
    `No structure to display`,
    ``,
    false,
  ],
  [`structure without sites`, {}, false, `No sites found in structure`],
  [`structure with null sites`, { sites: null }, false, `No sites found in structure`],
  [`structure with empty sites`, { sites: [] }, false, `No sites found in structure`],
  // the loading overlay replaces both messages, which its label would overlap
  [`undefined structure while loading`, undefined, true, null],
  [`empty sites while loading`, { sites: [] }, true, null],
  // so does an error card, whose blurred backdrop showed the empty-state text as a smudge
  [`undefined structure with an error`, undefined, false, null, `Failed to fetch`],
])(
  `shows the expected message for %s`,
  (_description, test_structure, loading, message, error_msg = ``, allow_file_drop = true) => {
    mount_structure({
      structure: test_structure as AnyStructure,
      loading,
      error_msg: error_msg || undefined,
      allow_file_drop,
    })
    if (error_msg) expect(doc_query(`.viewer-error`).textContent).toContain(error_msg)
    const text = document.body.textContent ?? ``
    if (message)
      expect(
        document.querySelector(`.empty-state.overlay[role="status"]`)?.textContent,
      ).toContain(message)
    else
      for (const empty of [
        `Drop a structure file`,
        `No structure to display`,
        `No sites found`,
      ])
        expect(text).not.toContain(empty)
  },
)

// Each viewer's auto-rotate speed input, by label, not by `[max="2"]`: several sliders share
// that bound, so a positional match follows whichever section the pane renders first
const auto_rotate_inputs = (): HTMLInputElement[] =>
  [...document.querySelectorAll(`.controls-pane label`)]
    .filter((label) => label.textContent?.includes(`Auto-rotate speed`))
    .flatMap((label) => label.querySelector<HTMLInputElement>(`input[type="number"]`) ?? [])

test(`camera projection and auto-rotate controls reflect scene_props`, async () => {
  mock_gpu()
  const camera = { camera_direction: [1, 2, 3] as Vec3, camera_up: [0, 3, -2] as Vec3 }
  const scene_props = {
    camera_projection: `perspective` as const,
    auto_rotate: 0.5,
    ...camera,
  }
  await mount_settled({ structure, active_pane: `controls`, show_controls: true, scene_props })
  const projection_label = [...document.querySelectorAll(`label`)].find((label) =>
    label.textContent?.includes(`Projection`),
  )
  const projection_select = projection_label?.querySelector(`select`) as HTMLSelectElement
  expect(projection_select.value).toBe(`perspective`)
  expect([...projection_select.options].map((option) => option.value)).toStrictEqual([
    `perspective`,
    `orthographic`,
  ])
  const [auto_rotate_input] = auto_rotate_inputs()
  expect(Number(auto_rotate_input?.value)).toBeCloseTo(0.5, 1)
  expect(scene_stub.props?.auto_rotate).toBe(0.5)
  // the single-pane view has no view direction of its own, so the caller's one (and roll) apply
  expect(scene_stub.props).toMatchObject(camera)
  if (!auto_rotate_input) throw new Error(`Missing auto-rotate input`)
  await type_into(auto_rotate_input, `1.5`)
  expect(scene_stub.props?.auto_rotate).toBe(1.5)
})

test.each([100, 101])(
  `defaults lattice arrows by input atom count (%s), with working overrides`,
  async (atom_count) => {
    mock_gpu()
    const sites = Array.from({ length: 101 }, (_, idx): [string, Vec3] => [
      `Si`,
      [idx / 101, 0.3, 0.3],
    ])
    const props = $state<StructureProps>({
      structure: make_crystal(30, sites.slice(0, atom_count)),
      active_pane: `controls`,
      show_controls: true,
      analyze_symmetry: false,
      scene_props: {},
    })
    await mount_settled(bind_props({}, props))
    const toggle = setting_input(`show_cell_vectors`)
    const visible = atom_count <= 100
    const expect_arrows = (shown: boolean) =>
      expect([toggle.checked, scene_stub.props?.show_cell_vectors]).toStrictEqual([
        shown,
        shown,
      ])
    expect_arrows(visible)
    toggle.click()
    flushSync()
    expect_arrows(!visible)
    // Frame/source updates keep the explicit choice; clearing it restores automatic sizing.
    props.structure = make_crystal(fcc_primitive_matrix(30), sites)
    await tick()
    expect(scene_stub.props?.show_cell_vectors).toBe(!visible)
    props.scene_props = { show_cell_vectors: undefined }
    await tick()
    expect_arrows(false)
    toggle.click()
    flushSync()
    expect(scene_stub.props?.show_cell_vectors).toBe(true)
    doc_query<HTMLButtonElement>(
      `[aria-label="Reset all viewer settings to defaults"]`,
    ).click()
    flushSync()
    expect_arrows(false)
  },
)

test(`scene_props owns the trail toggle in both directions`, async () => {
  const trajectory_position_stream = make_position_stream(
    Array.from({ length: 3 }, () => [[0, 0, 0]]),
    [`H`],
    {
      lattice_matrices: Array.from({ length: 3 }, () => IDENTITY_MATRIX3),
      pbc: [false, false, false],
      coords_unwrapped: true,
    },
  )
  const scene_props = $state({ show_trajectory_lines: true })
  await mount_settled({
    structure,
    active_pane: `controls`,
    show_controls: true,
    scene_props,
    trajectory_position_stream,
  })
  const toggle = setting_input(`show_trajectory_lines`)
  expect(toggle.checked).toBe(true)
  toggle.click()
  flushSync()
  expect(scene_props.show_trajectory_lines).toBe(false)
  flush_set(scene_props, { show_trajectory_lines: true })
  expect(toggle.checked).toBe(true)
})

// Also a regression for bond-edit identity tokens (structure_identity) stored in deeply-proxied
// $state: comparing them against the raw `structure` prop warned state_proxy_equality_mismatch.
test.each([`literal`, `bound`] as const)(
  `control edits reach %s scene_props in place without ownership or proxy warnings`,
  async (mode) => {
    mock_gpu()
    const warn_spy = vi.spyOn(console, `warn`)
    const state = $state({ bound_scene_props: { show_site_labels: false } })
    const harness = mount(StructureOwnerHarness, {
      target: document.body,
      props: mode === `bound` ? bind_props({ structure }, state) : { structure },
    })
    mounted.push(harness)
    await tick()
    const settings = state.bound_scene_props
    const toggle = setting_input(`show_site_labels`)
    expect(toggle.checked).toBe(false)
    toggle.click()
    flushSync()
    expect([toggle.checked, scene_stub.props?.show_site_labels]).toStrictEqual([true, true])
    // the parent's bound object is edited, not swapped for a copy on every change
    expect(state.bound_scene_props).toBe(settings)
    expect(settings.show_site_labels).toBe(mode === `bound`)
    const svelte_warnings = warn_spy.mock.calls.filter((args) =>
      args.some((arg) =>
        /ownership_invalid|state_proxy_equality_mismatch|effect_update_depth/i.test(
          String(arg),
        ),
      ),
    )
    expect(svelte_warnings).toStrictEqual([])
  },
)

test(`viewer-local setting changes do not mutate defaults or another viewer`, async () => {
  const default_auto_rotate = DEFAULTS.structure.auto_rotate
  await mount_settled({ structure, active_pane: `controls`, show_controls: true })
  const [first_auto_rotate] = auto_rotate_inputs()
  if (!first_auto_rotate) throw new Error(`First viewer is missing its auto-rotate input`)
  set_input(first_auto_rotate, `1.5`)
  flushSync()
  expect(DEFAULTS.structure.auto_rotate).toBe(default_auto_rotate)
  await mount_settled({ structure, active_pane: `controls`, show_controls: true })
  const inputs = auto_rotate_inputs()
  expect(inputs).toHaveLength(2)
  expect(Number(inputs[0].value)).toBe(1.5)
  expect(Number(inputs[1].value)).toBe(default_auto_rotate)
})

// === Multi-side view ===
// Grid layout and viewport lifecycle; rendered camera interactions are covered by Playwright.

test(`toggle button is hidden when 'multi-view' control is in hidden list`, async () => {
  await mount_settled({
    structure,
    active_pane: `controls` as const,
    show_controls: { mode: `always`, hidden: [`multi-view`] },
  })
  expect(document.querySelector(`button[aria-label^="View layout:"]`)).toBeNull()
})

// Inline panes need 300×200 px with 1 px shared dividers and an outer outline. Fullscreen fits the entire grid.
test.each([
  [301, 1207, 6, 1, false],
  [302, 1207, 6, 1, true],
  [602, 403, 4, 1, false],
  [603, 402, 4, 2, false],
  [603, 403, 4, 2, true],
  [603, 202, 2, 2, true],
  [903, 604, 6, 2, true],
  [904, 403, 6, 3, true],
  [904, 603, 7, 3, false],
  [904, 604, 7, 3, true],
] as const)(
  `%d×%d viewer, %d views: %d columns, grid active=%s`,
  async (client_width, client_height, count, columns, active) => {
    mock_gpu()
    mock_viewer_size(client_width, client_height)
    const views = Array.from({ length: count }, () => ({}))
    await mount_settled({ structure, multi_view: true, show_controls: `always`, views })
    expect(Boolean(document.querySelector(`button[aria-label^="View layout:"]`))).toBe(active)
    const stage = doc_query(`.viewport-stage`)
    expect(stage.querySelectorAll(`.viewport-cell`)).toHaveLength(active ? count : 1)
    expect(stage.style.getPropertyValue(`--struct-grid-columns`)).toBe(
      active ? `${columns}` : ``,
    )
  },
)

test(`per-pane settings inherit viewer defaults, respect hidden volumes and survive collapse`, async () => {
  mock_gpu()
  mock_viewer_size(603, 202)
  const density = live_volume(`density`, 1)
  const layers = [{ ...auto_volume_layer(density), opacity: 0.4 }]
  const views: StructureView[] = [
    {
      scene_props: { depth_cue: 0 },
      isosurface_settings: { surface_finish: `unlit`, layers },
    },
    { isosurface_settings: { wireframe: true } },
  ]
  const tool = await mount_host_structure({
    structure,
    multi_view: true,
    views,
    scene_props: { depth_cue: 0.5, bond_thickness: 0.3 },
  })
  publish_overlay(tool, { transient: true, volumes: [density] })
  const [first, second] = scene_stub.all
  expect(first).toMatchObject({
    depth_cue: 0,
    bond_thickness: 0.3,
    isosurface_settings: { surface_finish: `unlit`, layers },
  })
  expect(second).toMatchObject({
    depth_cue: 0.5,
    bond_thickness: 0.3,
    isosurface_settings: { surface_finish: `satin`, wireframe: true },
  })
  expect(second.isosurface_settings?.layers?.[0].opacity).toBe(
    auto_volume_layer(density).opacity,
  )
  flushSync(() => tool.set_overlay_visible(false))
  expect(first.isosurface_settings?.layers).toStrictEqual([])
  mock_viewer_size(390, 300)
  trigger_resize_observer(doc_query(`.structure`))
  await tick()
  expect(document.querySelectorAll(`.viewport-cell`)).toHaveLength(1)
  expect(first.depth_cue).toBe(0)
})

test(`collapsed multi-view preference can be cleared with its keyboard shortcut`, async () => {
  mock_viewer_size(599, 399)
  const state = { multi_view: true }
  await mount_settled(bind_props({ structure, show_controls: `always` as const }, state))
  await tick()
  expect(doc_query(`.structure`).classList.contains(`multi-view`)).toBe(false)
  await fire(doc_query(`.structure`), keydown(`g`))
  expect(state.multi_view).toBe(false)
})

// Camera target reset on supercell change and structure reload requires WebGL +
// OrbitControls — tested via Playwright E2E (tests/playwright/structure/).

// === Source acquisition ===
const mock_fetch_response = (content: string, headers?: HeadersInit): void => {
  vi.stubGlobal(`fetch`, vi.fn().mockResolvedValue(new Response(content, { headers })))
}
const structure_json = (element: string, count = 1) =>
  JSON.stringify({
    sites: Array.from({ length: count }, (_, idx) => ({
      species: [{ element, occu: 1 }],
      abc: [0, 0, 0],
      xyz: [idx, 0, 0],
      label: `${element}${idx + 1}`,
      properties: {},
    })),
  })
const request_url = (url: string | URL | Request) =>
  typeof url === `string` ? url : url instanceof URL ? url.href : url.url

test.each([
  {
    name: `invalid inline source`,
    source: { data: `not parseable`, filename: `string` },
    filename: `string`,
    error: /^Failed to parse string: /,
    on_error: vi.fn(),
  },
  {
    name: `HTTP 404 source`,
    source: `/missing-structure.json`,
    filename: `missing-structure.json`,
    error: /Failed to fetch \/missing-structure\.json: HTTP 404/,
    on_error: undefined,
  },
])(
  `reports $name errors with an optional callback`,
  async ({ source, filename, error, on_error }) => {
    vi.stubGlobal(`fetch`, vi.fn().mockResolvedValue(new Response(``, { status: 404 })))
    mount_structure({ source, on_error })
    await vi.waitFor(() =>
      expect(document.querySelector(`.status-message.error`)?.textContent).toMatch(error),
    )
    if (on_error)
      expect(on_error).toHaveBeenCalledWith(
        expect.objectContaining({ error_msg: expect.stringMatching(error), filename }),
      )
    const status_msg = doc_query(`.status-message.error`)
    expect(status_msg.closest(`[role]`)?.getAttribute(`role`)).toBe(`alert`)
  },
)

// A host handler's failure is reported in its own words
test.each([false, true])(
  `keeps loading active until an async source handler settles (fails=%s)`,
  async (fails) => {
    mock_fetch_response(SAMPLE_POSCAR_CONTENT)
    const { promise, resolve, reject } = Promise.withResolvers<undefined>()
    const on_file_drop = vi.fn(() => promise)
    const on_error = vi.fn()
    const state = $state({ loading: false })
    mount_structure(bind_props({ source: `/test.poscar`, on_file_drop, on_error }, state))
    await vi.waitFor(() => expect(on_file_drop).toHaveBeenCalledOnce())
    expect(state.loading).toBe(true)
    expect(doc_query(`.task-status.overlay [role="status"]`).textContent?.trim()).toBe(
      `Loading structure...`,
    )
    // the empty-state text would be drawn right under the spinner's label
    expect(document.body.textContent).not.toContain(`Drop a structure file`)
    if (fails) reject(new Error(`handler failed`))
    else resolve(undefined)
    await vi.waitFor(() => expect(state.loading).toBe(false))
    expect(on_error.mock.calls).toStrictEqual(
      fails ? [[expect.objectContaining({ error_msg: `handler failed` })]] : [],
    )
  },
)

test.each([
  [`test.poscar`, SAMPLE_POSCAR_CONTENT],
  [`density.CHGCAR`, SAMPLE_CHGCAR_CONTENT],
])(
  `keeps compressed %s identity separate from filename and volume dedupe key`,
  async (filename, content) => {
    mock_fetch_response(content, { 'content-encoding': `gzip` })
    const on_file_load = vi.fn()
    const state = { volumetric_data: undefined as VolumetricData[] | undefined }
    mount_structure(bind_props({ source: `/${filename}.gz`, on_file_load }, state))
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
    expect(on_file_load.mock.calls[0][0]).toMatchObject({
      filename,
      source_filename: `${filename}.gz`,
      source_url: `/${filename}.gz`,
    })
    if (filename.endsWith(`CHGCAR`))
      expect(state.volumetric_data).toStrictEqual([
        expect.objectContaining({ source: filename, source_filename: `${filename}.gz` }),
      ])
  },
)

// A host that passes isosurface_settings alongside source (the Python package) wants its layers on
// the loaded volume, not the automatic 20 %-of-|max| layer
const caller_layer = {
  volume_id: JSON.stringify([`density.CHGCAR`, `charge density`]),
  isovalue: 0.05,
  color: `#3b82f6`,
  opacity: 0.6,
  visible: true,
  show_negative: false,
  negative_color: `#ef4444`,
}
test.each<[string, IsosurfaceLayer[], (volumes: VolumetricData[]) => IsosurfaceLayer[]]>([
  [`caller layers`, [caller_layer], () => [caller_layer]],
  [`no layers`, [], (volumes) => [auto_volume_layer(volumes[0])]],
])(
  `a source volume keeps %s supplied before it loaded`,
  async (_label, layers, expected_layers) => {
    mock_fetch_response(SAMPLE_CHGCAR_CONTENT)
    const state = {
      volumetric_data: undefined as VolumetricData[] | undefined,
      isosurface_settings: { ...DEFAULT_ISOSURFACE_SETTINGS, layers },
    }
    mount_structure(bind_props({ source: `/density.CHGCAR` }, state))
    await vi.waitFor(() => expect(state.volumetric_data).toHaveLength(1))
    expect(state.isosurface_settings.layers).toStrictEqual(
      expected_layers(state.volumetric_data ?? []),
    )
  },
)

// Mount with `/a.json` as a pending (deferred) fetch and wait for the request to be issued
const mount_pending_url = async (extra: StructureProps = {}) => {
  const responses = deferred_fetch_responses()
  const props = $state<StructureProps>({ source: `/a.json`, ...extra })
  mount_structure(props)
  await vi.waitFor(() => expect(responses.has(`/a.json`)).toBe(true))
  return { responses, props }
}

// on_file_load/on_error report the requested URL, never a superseded source's completion.
// Mounts /a.json, switches to /b.json and waits until both requests are pending.
const supersede_source_url = async () => {
  const [on_file_load, on_error] = [vi.fn(), vi.fn()]
  const { responses, props } = await mount_pending_url({ on_file_load, on_error })
  props.source = `/b.json`
  await vi.waitFor(() => expect(responses.has(`/b.json`)).toBe(true))
  const pending = (url: string) => responses.get(url)?.shift()
  return { on_file_load, on_error, pending }
}

test.each([
  [`success landing after the new source loaded`, true],
  [`failure landing while the new source is pending`, false],
])(`ignores a superseded source URL's %s`, async (_label, succeeds) => {
  const { on_file_load, on_error, pending } = await supersede_source_url()
  if (succeeds) {
    pending(`/b.json`)?.resolve(new Response(structure_json(`He`)))
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledTimes(1))
    pending(`/a.json`)?.resolve(new Response(structure_json(`H`)))
  } else {
    pending(`/a.json`)?.reject(new Error(`/a.json failed`))
    pending(`/b.json`)?.reject(new Error(`/b.json failed`))
    await vi.waitFor(() => expect(on_error).toHaveBeenCalledTimes(1))
  }
  await tick()
  expect([on_file_load.mock.calls.length, on_error.mock.calls.length]).toStrictEqual(
    succeeds ? [1, 0] : [0, 1],
  )
  if (succeeds)
    expect(on_file_load.mock.calls[0][0].structure?.sites[0]?.species[0]?.element).toBe(`He`)
  else expect(on_error.mock.calls[0][0].filename).toBe(`b.json`)
})

test(`an unrelated prop change does not abort and restart an in-flight source fetch`, async () => {
  const { responses, props } = await mount_pending_url({
    isosurface_settings: { ...DEFAULT_ISOSURFACE_SETTINGS },
    active_volume_id: `0`,
  })
  props.isosurface_settings = { ...DEFAULT_ISOSURFACE_SETTINGS }
  props.active_volume_id = `2`
  await tick()
  await tick()
  expect(responses.get(`/a.json`), `the first request is still the only one`).toHaveLength(1)
})

// Deleting an atom writes a new structure object through the binding. Without re-claiming it
// for the URL the loader reads it as caller-supplied and never fetches the next source.
test(`an edited URL-loaded structure still follows a source change`, async () => {
  const fetch_mock = vi.fn((url: string | URL | Request) => {
    const element = request_url(url).includes(`b.json`) ? `He` : `H`
    return Promise.resolve(new Response(structure_json(element, 3)))
  })
  vi.stubGlobal(`fetch`, fetch_mock)
  const on_file_load = vi.fn<(data: StructureHandlerData) => void>()
  const props = $state<StructureProps>({
    source: `/a.json`,
    structure: undefined,
    selected_sites: [],
    measure_mode: `edit-atoms`,
    on_file_load,
  })
  mount_structure(props)
  await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledTimes(1))
  await tick()
  props.selected_sites = [0]
  await fire(doc_query(`.structure`), keydown(`Delete`, { cancelable: true }))
  expect(props.structure?.sites).toHaveLength(2)
  props.source = `/b.json`
  await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledTimes(2))
  expect(props.structure?.sites[0]?.species[0]?.element).toBe(`He`)
})

const mock_prediction_export = () => {
  const download = vi.fn<DownloadHandler>()
  onTestFinished(set_download_handler(download))
  // The viewer gives an import a fresh `run_id`, so the export carries that one.
  return async (prediction: StructureProps[`prediction`], run_id: number) => {
    // Export rows are created on opening; exercise the same control as the user.
    expect(document.querySelector(`[title="Download Export prediction"]`)).toBeNull()
    await fire(doc_query(`.structure-export-toggle`))
    const filename = doc_query<HTMLInputElement>(`.export-destination input[type="text"]`)
    filename.value = `restored-structure`
    await fire(filename, new Event(`input`, { bubbles: true }))
    const export_button = doc_query<HTMLButtonElement>(`[title="Download Export prediction"]`)
    expect(export_button.disabled).toBe(false)
    export_button.click()
    await vi.waitFor(() =>
      expect(download).toHaveBeenCalledExactlyOnceWith(
        expect.any(String),
        `restored-structure-prediction.json`,
        `application/json`,
      ),
    )
    const [json] = download.mock.calls[0]
    assert(typeof json === `string`)
    expect(prediction_from_json(json)).toStrictEqual({ ...prediction, run_id })
  }
}

test.each([`replace`, `restart`] as const)(
  `imported prediction ownership after %s`,
  async (action) => {
    const check_export = mock_prediction_export()
    let host: StructureToolProps | undefined
    if (action === `restart`)
      structure_host_tool.component = (_anchor, props) => {
        host = props
        return {}
      }
    const input = make_crystal(1, [{ element: `Cu`, abc: [0.1, 0.2, 0.3] }])
    const saved_volume = { ...make_volume(make_grid(2, 2, 2, () => 1)), id: `density` }
    const state = $state<StructureProps>({
      structure: undefined,
      volumetric_data: [],
      cell_type: `primitive`,
      supercell_scaling: `2x2x2`,
      show_host_tool: action === `restart`,
      show_controls: `always`,
      prediction: {
        input,
        run_id: 7,
        provenance: {
          model: `saved model`,
          version: `1`,
          units: { charge: `e` },
          settings: {},
        },
        site_properties: [{ charge: 1 }],
        color_property: `charge`,
        volumes: [saved_volume],
      },
    })
    await mount_settled(state)
    expect(state.structure).toStrictEqual(input)
    expect(state.structure).not.toBe(input)
    expect(state.volumetric_data).toHaveLength(1)
    expect([state.cell_type, state.supercell_scaling]).toStrictEqual([`original`, `1x1x1`])
    await check_export(state.prediction, 1)
    state.structure = make_crystal(2, [{ element: `H`, abc: [0, 0, 0] }])
    const run = host?.start_run({ model: `new`, version: `1`, units: {}, settings: {} })
    if (run) expect(state.volumetric_data).toStrictEqual([])
    await tick()
    expect(state.volumetric_data).toStrictEqual([])
    expect(document.querySelector(`[title="Download Export prediction"]`)).toBeNull()
    if (run) {
      expect(run.signal.aborted).toBe(false)
      run.on_overlay({ site_properties: [{ charge: 2 }] })
      await tick()
      expect(document.querySelector(`[title="Download Export prediction"]`)).not.toBeNull()
    }
  },
)

test(`import survives a synchronous restart from the previous run's abort listener`, async () => {
  const check_export = mock_prediction_export()
  const props = $state<StructureProps>({
    structure: make_crystal(1, [{ element: `Cu`, abc: [0, 0, 0] }]),
    show_controls: `always`,
    volumetric_data: [],
  })
  const run = await mount_host_structure(props)
  let restarted: StructureToolRun | undefined
  run.signal.addEventListener(
    `abort`,
    () => {
      restarted = run.start_run({ model: `restart`, version: `1`, units: {}, settings: {} })
    },
    { once: true },
  )
  const input = make_crystal(2, [{ element: `H`, abc: [0, 0, 0] }])
  props.prediction = {
    input,
    run_id: 7,
    provenance: { model: `saved`, version: `1`, units: {}, settings: {} },
    volumes: [{ ...make_volume(make_grid(2, 2, 2, () => 1)), id: `density` }],
  }
  await tick()
  expect(props.volumetric_data).toHaveLength(1)
  // The mounted run took 1 and its abort listener's restart 2.
  await check_export(props.prediction, 3)
  if (!restarted) throw new Error(`Abort listener did not restart`)
  expect(restarted.structure).toStrictEqual(input)
  expect(restarted.signal.aborted).toBe(false)
  restarted.on_overlay({ site_properties: [{ charge: 2 }] })
  await tick()
  expect(props.volumetric_data).toStrictEqual([])
  expect(document.querySelector(`[title="Download Export prediction"]`)).not.toBeNull()
})

// A file's run_id comes from another session, here the id the next run takes: either a run
// started after the import or one restarted by the import's abort of the previous run.
test.each([
  [`after`, `transient preview`],
  [`after`, `replace input`],
  [`during`, `transient preview`],
  [`during`, `replace input`],
] as const)(
  `a run started %s an import with its run_id never adopts the import on %s`,
  async (started, action) => {
    mock_gpu()
    const { state, tool } = await mount_live<{ prediction?: StructureToolPrediction }>({
      structure: make_crystal(1, [{ element: `Cu`, abc: [0, 0, 0] }]),
      prediction: undefined,
    })
    const provenance = { model: `new`, version: `1`, units: {}, settings: {} }
    let restarted: StructureToolRun | undefined
    if (started === `during`)
      tool.signal.addEventListener(`abort`, () => (restarted = tool.start_run(provenance)), {
        once: true,
      })
    const input = two_site_crystal()
    const imported: StructureToolPrediction = {
      input,
      run_id: tool.id + 1,
      provenance: { model: `saved`, version: `1`, units: { charge: `e` }, settings: {} },
      site_properties: [{ charge: 1 }, { charge: -1 }],
      color_property: `charge`,
      volumes: [live_volume(`density`, 1, `Saved`)],
    }
    const imported_snapshot = structuredClone(imported)
    flush_set(state, { prediction: imported })
    await tick()
    expect(volume_labels(state.volumetric_data)).toStrictEqual([`Saved`])
    const shown_import = tool.host_props.prediction
    if (!shown_import) throw new Error(`Import is not shown`)
    const run = restarted ?? tool.start_run(provenance)
    // Hosts match predictions to runs by id, so an import must never share one with a run.
    expect(shown_import.run_id).not.toBe(run.id)
    expect(run.signal.aborted).toBe(false)
    const geometry = { positions: MOVED_POSITIONS }
    if (action === `transient preview`) {
      publish_overlay(run, { transient: true, volumes: [live_volume(`density`, 4, `Live`)] })
      await tick()
      // The preview neither keeps the import as its run's result nor borrows its atom data.
      expect(tool.host_props.prediction).toBeNull()
      expect(volume_labels(state.volumetric_data)).toStrictEqual([`Live`])
      expect(scene_sites().map(({ properties }) => properties?.charge)).toStrictEqual([
        undefined,
        undefined,
      ])
    } else {
      flushSync(() => run.replace_input(geometry))
      await tick()
      // The import describes the replaced input, so it clears rather than being rebased.
      expect(state.structure.sites.map(({ xyz }) => xyz)).toStrictEqual(geometry.positions)
      expect(tool.host_props.prediction).toBeNull()
      expect(state.volumetric_data).toStrictEqual([])
    }
    expect(state.prediction).toStrictEqual(imported_snapshot)
    // The run stays current and publishes under its own id.
    expect(run.signal.aborted).toBe(false)
    publish_overlay(run, { site_properties: [{ charge: 2 }, { charge: -2 }] })
    await tick()
    expect(tool.host_props.prediction?.run_id).toBe(run.id)
    expect(tool.host_props.prediction?.site_properties).toStrictEqual([
      { charge: 2 },
      { charge: -2 },
    ])
  },
)

test.each([`quality`, `speed`] as const)(
  `%s detail uses the expanded supercell size`,
  async (performance_mode) => {
    mock_gpu()
    mount_structure({
      structure: make_crystal(3, [{ element: `Cu`, xyz: [0, 0, 0] }]),
      supercell_scaling: `6x6x6`,
      show_image_atoms: false,
      analyze_symmetry: false,
      performance_mode,
      scene_props: { sphere_segments: 20 },
    })
    await vi.waitFor(() => {
      flushSync()
      expect(scene_stub.props?.sphere_segments).toBe(performance_mode === `speed` ? 12 : 20)
    })
  },
)

// === Site sidebar ===
// The site table docks beside the 3D view only for sites carrying numbers worth reading, and
// stays linked to it: a row click selects its site, a row hover highlights it.
const with_forces = {
  ...structure,
  sites: structure.sites.map((site, site_idx) => ({
    ...site,
    properties: { ...site.properties, force: [0.1 * site_idx, 0, 0] as Vec3 },
  })),
}
const sidebar = () => document.querySelector(`.structure-site-sidebar`)
const reopen_button = () =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="Show the site table"]`)
const resize = async (selector: string, width: number) => {
  const element = doc_query(selector)
  await resize_element(element, width, 500)
  trigger_resize_observer(element)
  await tick()
}

// Below 900 px auto leaves the table undocked behind a reopen button, unless the host hides
// that button because it shows the sites itself (Trajectory's data inspector)
// oxfmt-ignore
test.each([
  [`forces, forced on`, with_forces, true, undefined, true, false],
  [`forces, auto, narrow`, with_forces, `auto`, undefined, false, true],
  [`forces, auto, button hidden`, with_forces, `auto`, { hidden: [`site-table`] }, false, false],
  [`no site numbers, auto`, structure, `auto`, undefined, false, false],
  [`no site numbers, forced on`, structure, true, undefined, false, false],
] as const)(
  `%s: sidebar %s, reopen button %s`,
  async (_label, input, site_sidebar, show_controls, shown, button) => {
    await mount_settled({ structure: input, site_sidebar, show_controls })
    expect(sidebar() !== null).toBe(shown)
    expect(
      document
        .querySelector(`.structure-site-layout`)
        ?.classList.contains(`docked-sidebar-row`),
    ).toBe(shown)
    expect(reopen_button() !== null).toBe(button)
  },
)

// Auto docks from 900 px of viewer plus sidebar. Once undocked the sidebar's last width
// must not count any more, or the viewer re-docks and flip-flops below the threshold.
test(`auto docks by the width it would share and stays undocked below it`, async () => {
  await mount_settled({ structure: with_forces, site_sidebar: `auto` })
  // the test environment lays every element out 800 px wide
  expect(sidebar()).toBeNull()
  await resize(`.structure`, 900)
  expect(sidebar()).not.toBeNull()
  // docked: the viewer and the sidebar split 900 px
  await resize(`.structure-site-sidebar`, 288)
  await resize(`.structure`, 612)
  expect(sidebar()).not.toBeNull()
  // the container narrows to 848 px: undock, and the viewer takes all of it
  await resize(`.structure`, 560)
  expect(sidebar()).toBeNull()
  for (const width of [848, 899]) {
    await resize(`.structure`, width)
    expect(sidebar(), `${width} px`).toBeNull()
  }
  await resize(`.structure`, 900)
  expect(sidebar()).not.toBeNull()
})

// A content-fit sidebar keeps its width while the row around it resizes; the divider's share
// (what its arrow keys step from and announce) must follow the row anyway
test(`content-fit divider follows the row's width`, async () => {
  await mount_settled({ structure: with_forces, site_sidebar: true })
  const divider = doc_query(`.structure-site-layout > .pane-divider`)
  await resize(`.structure-site-sidebar`, 300)
  // the share follows the row while the divider has focus (see DockedSidebar)
  divider.dispatchEvent(new FocusEvent(`focus`))
  await tick()
  for (const [row_width, viewer_pct] of [
    [1000, `70`],
    [1200, `75`],
  ] as const) {
    await resize(`.structure-site-layout`, row_width)
    expect(divider.getAttribute(`aria-valuenow`), `${row_width} px row`).toBe(viewer_pct)
  }
})

// Structure imports the site table when its sidebar first shows
const site_table_loaded = () =>
  vi.waitFor(() => expect(sidebar()?.querySelector(`table`)).not.toBeNull())

// until the import resolves, the sidebar says so instead of showing a count over nothing
test(`shows a loading status in the site sidebar until its table arrives`, async () => {
  const table_gate = Promise.withResolvers<typeof SiteTable>()
  vi.spyOn(site_table_module, `load_site_table`).mockReturnValueOnce(table_gate.promise)
  await mount_settled({ structure: with_forces, site_sidebar: true })
  expect(sidebar()?.textContent).toContain(`Loading site table`)
  table_gate.resolve(SiteTable)
  await site_table_loaded()
  expect(sidebar()?.textContent).not.toContain(`Loading site table`)
})

// A failed import (offline, a stale chunk after a deploy) closes the sidebar and reports why
test(`closes the site sidebar and reports the error when its table fails to load`, async () => {
  vi.spyOn(site_table_module, `load_site_table`).mockRejectedValueOnce(new Error(`chunk gone`))
  const on_error = vi.fn()
  const props = $state<StructureProps>({
    structure: with_forces,
    site_sidebar: true,
    on_error,
  })
  await mount_settled(props)
  await vi.waitFor(() => expect(props.site_sidebar).toBe(false))
  expect(sidebar()).toBeNull()
  expect(on_error).toHaveBeenCalledExactlyOnceWith({
    error_msg: `Site table failed to load: chunk gone`,
  })
})

// PBC image atoms repeat the sites they copy: one row per site of the structure
test(`lists each site once, not its periodic images`, async () => {
  const corner_atom: AnyStructure = {
    lattice: structure.lattice,
    sites: [
      {
        ...structure.sites[0],
        abc: [0, 0, 0] as Vec3,
        xyz: [0, 0, 0] as Vec3,
        properties: { force: [0.1, 0, 0] as Vec3 },
      },
    ],
  }
  // the corner atom has 7 images, so the filter is what keeps the table at one row
  expect(get_pbc_image_sites(corner_atom, image_options()).sites).toHaveLength(8)
  mock_gpu()
  const state = $state<StructureProps>({ structure: corner_atom })
  // a series key, so the next frame keeps the drag going
  const props = { site_sidebar: true, show_image_atoms: true, structure_series_key: `run` }
  await mount_settled(bind_props(props, state))
  await site_table_loaded()
  expect(
    document.querySelectorAll(`.structure-site-sidebar tbody tr[data-row-idx]`),
  ).toHaveLength(1)
  expect(sidebar()?.textContent).toContain(`Sites (1)`)
  // A drag only moves atoms: the table keeps its site-data check until the release rescans
  const scene = scene_stub.props
  if (!scene) throw new Error(`Missing scene`)
  flush_set(scene, { dragging_atoms: true })
  const [site] = corner_atom.sites
  flush_set(state, { structure: { ...corner_atom, sites: [{ ...site, properties: {} }] } })
  expect(sidebar()).not.toBeNull()
  flush_set(scene, { dragging_atoms: false })
  expect(sidebar()).toBeNull()
})

test(`closes from its header, reopens from the controls, and links rows to sites`, async () => {
  const props = $state<StructureProps>({
    structure: with_forces,
    site_sidebar: true,
    selected_sites: [],
    hovered_site_idx: null,
  })
  await mount_settled(props)
  await site_table_loaded()
  const rows = () => [
    ...(sidebar()?.querySelectorAll<HTMLElement>(`tbody tr[data-row-idx]`) ?? []),
  ]
  expect(sidebar()?.querySelector(`th`)?.closest(`table`)?.textContent).toContain(`|force|`)
  // as wide as its content until the divider moves, which then hands the width to the ratio
  const divider = doc_query(`.structure-site-layout > .pane-divider`)
  expect(sidebar()?.classList.contains(`fit-content`)).toBe(true)
  expect(divider.style.getPropertyValue(`--docked-sidebar-width`)).toMatch(/^\d+px$/)
  divider.dispatchEvent(new KeyboardEvent(`keydown`, { key: `ArrowLeft`, bubbles: true }))
  await tick()
  expect(sidebar()?.classList.contains(`fit-content`)).toBe(false)
  rows()[1].click()
  await tick()
  expect(props.selected_sites).toStrictEqual([1])
  // a hovered row is the 3D hover, and an atom hovered in 3D shades its row
  rows()[0].dispatchEvent(new PointerEvent(`pointerover`, { bubbles: true }))
  await tick()
  expect(props.hovered_site_idx).toBe(0)
  doc_query(`.structure-site-sidebar tbody`).dispatchEvent(new PointerEvent(`pointerleave`))
  await tick()
  expect(props.hovered_site_idx).toBeNull()
  props.hovered_site_idx = 1
  await tick()
  expect(rows().map((row) => row.classList.contains(`hovered`))).toStrictEqual([false, true])
  // an image atom (appended after the real sites) shades the row of the site it copies
  props.hovered_site_idx = with_forces.sites.length
  await tick()
  expect(rows().filter((row) => row.classList.contains(`hovered`))).toHaveLength(1)
  document
    .querySelector<HTMLButtonElement>(`button[aria-label="Close the site table"]`)
    ?.click()
  await tick()
  expect(sidebar()).toBeNull()
  expect(props.site_sidebar).toBe(false)
  reopen_button()?.click()
  await tick()
  expect(sidebar()).not.toBeNull()
})
